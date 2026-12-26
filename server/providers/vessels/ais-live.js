import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createAisStreamAdapter } from './ais-stream-adapter.js';
import { parseSilenceTimeoutEnv } from './ais-watchdog.js';
import { clampInt } from '../common/query.js';
import {
  AISSTREAM_CACHE_MAX,
  AISSTREAM_STALE_MS,
  ingestAisStreamEnvelope,
  readAisTrack,
  aisStreamRows,
  newestAisPositionAt,
  aisStreamVesselCount,
  pruneAisStreamCache,
} from './ais-store.js';
import {
  barentsWatchRows,
  barentsWatchStatusSnapshot,
  ensureBarentsWatchSnapshot,
  fetchBarentsWatchTrack,
  hasBarentsWatchCredentials,
} from './barentswatch.js';
import {
  fetchGlobalFishingWatchIntelligence,
  hasGlobalFishingWatchToken,
} from './global-fishing-watch.js';
// ---------------------------------------------------------------------------
// AISStream live vessel cache state
// ---------------------------------------------------------------------------
const AISSTREAM_URL = 'wss://stream.aisstream.io/v0/stream';
const AISSTREAM_DEFAULT_BBOXES = [
  [
    [-90, -180],
    [90, 180],
  ],
];
const AISSTREAM_DEFAULT_MESSAGE_TYPES = [
  'PositionReport',
  'StandardClassBPositionReport',
  'ExtendedClassBPositionReport',
  'ShipStaticData',
  'StaticDataReport',
  // Buoys, beacons and other aids to navigation (AIS message 21).
  'AidsToNavigationReport',
  // Coast and AIS base stations (message 4) and search-and-rescue aircraft (message 9).
  'BaseStationReport',
  'StandardSearchAndRescueAircraftReport',
];
// Watchdog budgets (policy lives in ais-watchdog.js). Silence is
// REPORTED quickly and ACTED ON slowly: a dead feed must read as dead within
// ~2 min, but recycling the socket is throttled so recovery can never become a
// reconnect cycle against AISStream's one-connection-per-key limit.
const AISSTREAM_SILENCE_REPORT_MS = 120_000;
/** Recycle threshold as a multiple of the report threshold. */
const AISSTREAM_RECYCLE_RATIO = 2.5;
const AISSTREAM_BACKOFF_MS = Object.freeze([5_000, 15_000, 60_000, 300_000]);
/** Slow retry cadence once the ladder is spent and the feed reads DOWN. */
const AISSTREAM_DOWN_RETRY_MS = 900_000;
/**
 * Probe cadence while AISStream is rejecting the key. Retrying cannot fix a
 * bad credential, so this exists only to recover from an upstream-side
 * mistake — it must never approach the ladder's pace.
 */
const AISSTREAM_AUTH_PROBE_MS = 3_600_000;
/** How often the watchdog re-evaluates without request traffic. */
const AISSTREAM_TICK_MS = 15_000;

/**
 * @type {ReturnType<typeof createAisStreamAdapter>|null}
 * Module-lifetime: it owns the socket-generation namespace, which must never
 * restart across a dev-server reload (see ais-stream-adapter.js ownership rules).
 */
let _aisAdapter = null;
/** Whether the subscription in use is the default world box. */
let _aisSubscriptionWorldwide = false;
/** When the subscription in use was sent (ms); a reconnect sends it again. */
let _aisSubscribedAt = null;
/** @type {{silenceWatch:boolean,reportMs:number,recycleMs:number,url:string}|null} */
let _aisWatchdogPolicy = null;
/** @type {number|null} */
let _aisStreamTickTimer = null;
/** Set by dispose so the next ensure() re-derives budgets from a reloaded .env. */
let _aisNeedsRearm = false;
/** @type {Function|null|undefined} `ws` constructor; null = unavailable, undefined = not yet probed. */
let _aisWebSocketImpl;

/**
 * The `countScope` of a vessels response. A count is certified only for the
 * default world box, heard for the store's whole retention window (the store
 * keeps AISSTREAM_STALE_MS of rows, so only that much listening fills it), and
 * a response nothing was cut from.
 * @param {{worldwide: boolean, truncated: boolean, listeningMs: number}} scope
 * @returns {'worldwide'|'truncated'|'configured-region'|'warming-up'}
 */
export function aisCountScope({ worldwide, truncated, listeningMs }) {
  if (!worldwide) return 'configured-region';
  if (!(listeningMs >= AISSTREAM_STALE_MS)) return 'warming-up';
  return truncated ? 'truncated' : 'worldwide';
}

/**
 * Vite plugin: AISStream live vessel cache.
 *
 * AISStream does not support browser CORS and requires a private API key, so
 * the Vite server keeps one backend websocket open and exposes a same-origin
 * JSON snapshot to the Cesium layer.
 */
export function aisLiveProxy() {
  function install(middlewares) {
    const handleRequest = async (req, res) => {
      try {
        res.setHeader('X-Feed-Source', 'AISStream');
        ensureAisStreamConnection();
        const incoming = new URL(req.url || '', 'http://localhost');

        // Track sub-route MUST be handled before the rows snapshot — this
        // mount prefix-matches every subpath, so without this branch
        // /api/vessels/track would be silently answered with vessel rows.
        if (
          incoming.pathname === '/intelligence' ||
          incoming.pathname.startsWith('/intelligence/')
        ) {
          const mmsi = String(incoming.searchParams.get('mmsi') || '').trim();
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          if (!/^\d{5,10}$/.test(mmsi)) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'mmsi query param required' }));
            return;
          }
          if (!hasGlobalFishingWatchToken()) {
            res.statusCode = 503;
            res.end(
              JSON.stringify({
                status: 'missing-key',
                error: 'Global Fishing Watch API token is not configured',
              }),
            );
            return;
          }
          const intelligence = await fetchGlobalFishingWatchIntelligence(mmsi);
          res.statusCode = 200;
          res.end(JSON.stringify(intelligence));
          return;
        }

        if (
          incoming.pathname === '/track' ||
          incoming.pathname.startsWith('/track/')
        ) {
          const mmsi = String(incoming.searchParams.get('mmsi') || '').trim();
          res.statusCode = /^\d{5,10}$/.test(mmsi) ? 200 : 400;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          if (res.statusCode !== 200) {
            res.end(
              JSON.stringify({
                error: 'mmsi query param required',
                samples: [],
              }),
            );
            return;
          }
          const localSamples = readAisTrack(mmsi);
          let barentsWatchSamples = [];
          let warning = null;
          if (hasBarentsWatchCredentials()) {
            try {
              barentsWatchSamples = await fetchBarentsWatchTrack(mmsi);
            } catch (error) {
              warning =
                error?.message || 'BarentsWatch historic AIS unavailable';
            }
          }
          const samples = mergeAisTrackSamples(
            localSamples,
            barentsWatchSamples,
          );
          res.end(
            JSON.stringify({
              mmsi,
              samples,
              source: barentsWatchSamples.length
                ? localSamples.length
                  ? 'AISStream + BarentsWatch'
                  : 'BarentsWatch historic AIS'
                : 'AISStream (accumulated since server start)',
              retainedSec: barentsWatchSamples.length
                ? 24 * 60 * 60
                : Math.floor(AISSTREAM_STALE_MS / 1000),
              warning,
            }),
          );
          return;
        }

        const maxRows = clampInt(
          incoming.searchParams.get('maxRows'),
          1,
          AISSTREAM_CACHE_MAX,
          AISSTREAM_CACHE_MAX,
        );
        const now = Date.now();
        await ensureBarentsWatchSnapshot();
        const aisStreamFeed = aisStreamStatusSnapshot();
        const barentsWatchFeed = barentsWatchStatusSnapshot();
        const direct = aisStreamRows(maxRows);
        const all = aisStreamRows(AISSTREAM_CACHE_MAX);
        const viewportBounds = parseAisViewportBounds(incoming.searchParams);
        const combined = mergeAisProviderRows(
          all.rows,
          barentsWatchRows(AISSTREAM_CACHE_MAX),
          AISSTREAM_CACHE_MAX,
        );
        const rows =
          !hasBarentsWatchCredentials() && !viewportBounds
            ? direct.rows
            : mergeAisProviderRows(
                all.rows,
                barentsWatchRows(AISSTREAM_CACHE_MAX),
                maxRows,
                viewportBounds,
              );
        const truncated = direct.truncated || combined.length > maxRows;
        const configured = Boolean(
          process.env.AISSTREAM_API_KEY || hasBarentsWatchCredentials(),
        );
        const feed = combinedAisStatus(aisStreamFeed, barentsWatchFeed, rows);
        const totalCount =
          truncated &&
          _aisSubscriptionWorldwide &&
          !hasBarentsWatchCredentials()
            ? direct.worldwideVesselCount
            : null;
        res.setHeader('X-Feed-Source', feed.source);
        res.statusCode = configured ? 200 : 503;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(
          JSON.stringify({
            rows,
            source: feed.source,
            truncated,
            totalCount,
            totalCountAt: totalCount ? direct.worldwideVesselCountAt : null,
            now,
            countScope: aisCountScope({
              worldwide:
                _aisSubscriptionWorldwide && !hasBarentsWatchCredentials(),
              truncated,
              listeningMs:
                _aisSubscribedAt === null ? 0 : now - _aisSubscribedAt,
            }),
            status: feed.status,
            error: feed.error,
            refreshing: feed.status !== 'live',
            newestPositionAt: newestAisPositionAt(rows),
            lastMessageAt: feed.lastMessageAt,
            // Honest-failure metadata: how long the feed has been quiet, which
            // recovery attempt we are on, and when the next one lands.
            silentForMs: feed.silentForMs,
            reconnectAttempt: feed.reconnectAttempt,
            nextAttemptAt: feed.nextAttemptAt,
            staleAfterMs: feed.staleAfterMs,
            watchdog: feed.watchdog,
            providers: {
              aisstream: aisStreamFeed,
              barentswatch: barentsWatchFeed,
            },
          }),
        );
      } catch (error) {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(
          JSON.stringify({
            error: error?.message || 'AIS live stream error',
            rows: [],
          }),
        );
      }
    };
    middlewares.use('/api/vessels', handleRequest);
    // Preserve the existing NorSaga API, including tracks and GFW research.
    middlewares.use('/api/ais-live', handleRequest);
  }

  return {
    name: 'ais-live-proxy',
    api: {
      // Counts only what the store already holds, without opening or resubscribing the stream.
      readLayerCount: () =>
        process.env.AISSTREAM_API_KEY ? aisStreamVesselCount() : null,
    },
    configureServer(server) {
      install(server.middlewares);
      startAisStreamWatchdogTick();
      // Vite restarts the server in-process on a config change while this
      // module's state survives; without teardown each reload stacks another
      // interval and another socket.
      server.httpServer?.on('close', disposeAisStream);
    },
    configurePreviewServer(server) {
      install(server.middlewares);
      startAisStreamWatchdogTick();
      server.httpServer?.on('close', disposeAisStream);
    },
    // Middleware-mode backstop: there is no httpServer to hang 'close' on.
    closeBundle() {
      disposeAisStream();
    },
  };
}

function rowEpoch(row) {
  const explicit = Number(row?.last_position_epoch);
  if (Number.isFinite(explicit)) return explicit;
  const parsed = Date.parse(String(row?.last_position_UTC || ''));
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

function providerRow(row, provider) {
  const sources = new Set(
    Array.isArray(row?.sources) ? row.sources : [row?.provider || provider],
  );
  sources.add(provider);
  return { ...row, provider: row?.provider || provider, sources: [...sources] };
}

function mergeFields(primary, secondary) {
  const merged = { ...secondary, ...primary };
  for (const key of ['name', 'imo', 'type', 'destination']) {
    if (
      !String(primary?.[key] || '').trim() &&
      String(secondary?.[key] || '').trim()
    )
      merged[key] = secondary[key];
  }
  merged.sources = [
    ...new Set([...(secondary?.sources || []), ...(primary?.sources || [])]),
  ];
  return merged;
}

/** Merge provider snapshots by MMSI; the newest position wins and richer static fields survive. */
export function mergeAisProviderRows(
  aisRows,
  barentsRows,
  maxRows,
  viewportBounds = null,
) {
  const merged = new Map();
  for (const [provider, providerRows] of [
    ['AISStream', aisRows],
    ['BarentsWatch', barentsRows],
  ]) {
    for (const raw of providerRows || []) {
      const row = providerRow(raw, provider);
      const mmsi = String(row.mmsi || '').trim();
      if (!mmsi) continue;
      const existing = merged.get(mmsi);
      if (!existing) {
        merged.set(mmsi, row);
        continue;
      }
      const newer = rowEpoch(row) >= rowEpoch(existing) ? row : existing;
      const older = newer === row ? existing : row;
      merged.set(mmsi, mergeFields(newer, older));
    }
  }
  const ordered = [...merged.values()].sort(
    (a, b) => rowEpoch(b) - rowEpoch(a),
  );
  if (!viewportBounds) return ordered.slice(0, maxRows);

  const visible = [];
  const elsewhere = [];
  for (const row of ordered) {
    (aisRowInViewport(row, viewportBounds) ? visible : elsewhere).push(row);
  }
  const selectedVisible =
    visible.length > maxRows
      ? spatiallyBalancedAisRows(visible, maxRows, viewportBounds)
      : visible;
  if (selectedVisible.length >= maxRows) return selectedVisible;
  return [
    ...selectedVisible,
    ...spatiallyBalancedAisRows(elsewhere, maxRows - selectedVisible.length),
  ];
}

/** Parse a complete, valid viewport query; partial or malformed boxes are ignored. */
export function parseAisViewportBounds(searchParams) {
  const entries = ['west', 'south', 'east', 'north'].map((key) => {
    const raw = searchParams?.get?.(key);
    return [key, raw == null || raw === '' ? NaN : Number(raw)];
  });
  const bounds = Object.fromEntries(entries);
  if (!Object.values(bounds).every(Number.isFinite)) return null;
  if (
    bounds.west < -180 ||
    bounds.west > 180 ||
    bounds.east < -180 ||
    bounds.east > 180 ||
    bounds.south < -90 ||
    bounds.south > 90 ||
    bounds.north < -90 ||
    bounds.north > 90 ||
    bounds.south > bounds.north
  ) {
    return null;
  }
  return bounds;
}

function aisRowInViewport(row, bounds) {
  const lat = Number(row?.lat);
  const lon = Number(row?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  const longitudeMatches =
    bounds.west <= bounds.east
      ? lon >= bounds.west && lon <= bounds.east
      : lon >= bounds.west || lon <= bounds.east;
  return lat >= bounds.south && lat <= bounds.north && longitudeMatches;
}

/** Round-robin newest positions across geographic cells instead of dense ports winning every slot. */
export function spatiallyBalancedAisRows(rows, limit, bounds = null) {
  const cap = Math.max(0, Math.floor(Number(limit) || 0));
  if (!cap || !rows?.length) return [];
  const south = bounds?.south ?? -90;
  const north = bounds?.north ?? 90;
  const west = bounds?.west ?? -180;
  const longitudeSpan = bounds
    ? bounds.east >= west
      ? bounds.east - west
      : 360 - west + bounds.east
    : 360;
  const latitudeSpan = Math.max(0.000001, north - south);
  const usableLongitudeSpan = Math.max(0.000001, longitudeSpan);
  const columns = bounds ? 24 : 36;
  const rowCount = bounds ? 16 : 18;
  const buckets = new Map();

  for (const row of rows) {
    const latitude = Number(row?.lat);
    const longitude = Number(row?.lon);
    let key = 'invalid';
    if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
      const longitudeOffset = bounds
        ? (longitude - west + 360) % 360
        : longitude + 180;
      const x = Math.min(
        columns - 1,
        Math.max(
          0,
          Math.floor((longitudeOffset / usableLongitudeSpan) * columns),
        ),
      );
      const y = Math.min(
        rowCount - 1,
        Math.max(0, Math.floor(((latitude - south) / latitudeSpan) * rowCount)),
      );
      key = `${y}:${x}`;
    }
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(row);
  }

  const orderedBuckets = [...buckets.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, bucket]) => bucket);
  const selected = [];
  for (let depth = 0; selected.length < cap; depth++) {
    let added = false;
    for (const bucket of orderedBuckets) {
      if (depth >= bucket.length) continue;
      selected.push(bucket[depth]);
      added = true;
      if (selected.length >= cap) break;
    }
    if (!added) break;
  }
  return selected;
}

export function mergeAisTrackSamples(...sets) {
  const samples = new Map();
  for (const set of sets) {
    for (const sample of set || []) {
      const lat = Number(sample?.lat);
      const lon = Number(sample?.lon);
      const t = Number(sample?.t);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(t))
        continue;
      samples.set(`${t}:${lat.toFixed(5)}:${lon.toFixed(5)}`, { lat, lon, t });
    }
  }
  return [...samples.values()].sort((a, b) => a.t - b.t);
}

function combinedAisStatus(aisStream, barentsWatch, rows) {
  const active = [];
  if (aisStream.status === 'live') active.push('AISStream');
  if (barentsWatch.status === 'live') active.push('BarentsWatch');
  const configured = [];
  if (process.env.AISSTREAM_API_KEY) configured.push('AISStream');
  if (hasBarentsWatchCredentials()) configured.push('BarentsWatch');
  const live = rows.length > 0 && active.length > 0;
  return {
    ...aisStream,
    source: active.join(' + ') || configured.join(' + ') || 'AIS',
    status: live
      ? 'live'
      : rows.length
        ? 'stale'
        : configured.length
          ? 'connecting'
          : 'missing-key',
    error: live
      ? null
      : barentsWatch.error || aisStream.error || 'AIS providers unavailable',
    lastMessageAt:
      newestAisPositionAt(rows) ||
      barentsWatch.lastMessageAt ||
      aisStream.lastMessageAt,
  };
}

/**
 * Load the `ws` constructor once.
 *
 * Node's built-in WebSocket cannot be used here: it has no terminate(), and
 * its close() waits forever for a close frame a black-holed peer never sends
 * (verified in ais-watchdog-transport.test.mjs). A socket parked in
 * CLOSING keeps holding AISStream's single per-key connection, which is how
 * the reverted watchdog wedged.
 *
 * Loaded lazily rather than imported at the top of this file so a missing
 * optional dependency degrades the vessel feed honestly instead of breaking
 * the whole dev server and build.
 *
 * @returns {Function|null}
 */
function aisWebSocketImpl() {
  if (_aisWebSocketImpl !== undefined) return _aisWebSocketImpl;
  try {
    _aisWebSocketImpl = createRequire(import.meta.url)('ws');
  } catch (error) {
    _aisWebSocketImpl = null;
    console.warn(
      '[AISStream] `ws` is unavailable; the live vessel feed is off.',
      error?.message || '',
    );
  }
  return _aisWebSocketImpl;
}

/**
 * Resolve the watchdog policy from the environment, once.
 *
 * Read lazily because module evaluation happens before Vite's loadEnv() copies
 * .env into process.env — the reverted watchdog read these at import time and
 * silently ignored every .env value, including its own kill switch.
 *
 * A custom subscription (one harbor, one message type) can be legitimately
 * silent for minutes, so the silence watch only self-arms for the default
 * worldwide subscription. An operator with a narrow filter opts back in by
 * setting AISSTREAM_SILENCE_TIMEOUT_MS to a value sized for that filter; 0 is
 * an explicit kill switch.
 */
function aisWatchdogPolicy() {
  if (_aisWatchdogPolicy) return _aisWatchdogPolicy;
  const customSubscription = Boolean(
    process.env.AISSTREAM_BOUNDING_BOXES || process.env.AISSTREAM_MESSAGE_TYPES,
  );
  const override = parseSilenceTimeoutEnv(
    process.env.AISSTREAM_SILENCE_TIMEOUT_MS,
    (message) => console.warn(message),
  );
  const reportMs =
    override.kind === 'timeout' ? override.value : AISSTREAM_SILENCE_REPORT_MS;
  _aisWatchdogPolicy = {
    silenceWatch:
      override.kind === 'off'
        ? false
        : override.kind === 'timeout' || !customSubscription,
    reportMs,
    recycleMs: Math.round(reportMs * AISSTREAM_RECYCLE_RATIO),
    // Overridable so the watchdog can be exercised end-to-end against a local
    // stand-in upstream without opening a connection to AISStream (which
    // allows only one per key).
    url: process.env.AISSTREAM_URL || AISSTREAM_URL,
  };
  return _aisWatchdogPolicy;
}

/**
 * The transport adapter, built on first use and kept for the module lifetime.
 *
 * Never rebuilt: it owns the socket-generation namespace, and a restarted
 * namespace would let a pre-disposal handler act on its successor's socket.
 */
function aisAdapter() {
  if (_aisAdapter) return _aisAdapter;
  _aisAdapter = createAisStreamAdapter({
    createSocket: (url) => {
      const WebSocketCtor = aisWebSocketImpl();
      if (!WebSocketCtor) throw new Error('ws transport unavailable');
      return new WebSocketCtor(url);
    },
    resolveUrl: () => aisWatchdogPolicy().url,
    buildSubscription: () => {
      const subscription = aisStreamSubscription();
      // A reload may change the box while earlier positions remain in the store.
      _aisSubscriptionWorldwide = aisSubscriptionIsWorldwide(
        subscription.BoundingBoxes,
      );
      _aisSubscribedAt = Date.now();
      return subscription;
    },
    ingestEnvelope: (envelope) =>
      ingestAisStreamEnvelope(envelope, _aisSubscriptionWorldwide),
    warn: (message) => console.warn(message),
  });
  _aisAdapter.setWatchdogOptions(aisWatchdogBudgets());
  return _aisAdapter;
}

/** Watchdog budgets derived from the resolved environment policy. */
function aisWatchdogBudgets() {
  const policy = aisWatchdogPolicy();
  return {
    staleMs: policy.reportMs,
    recycleAfterMs: policy.recycleMs,
    backoffMs: [...AISSTREAM_BACKOFF_MS],
    downRetryMs: AISSTREAM_DOWN_RETRY_MS,
    authProbeMs: AISSTREAM_AUTH_PROBE_MS,
  };
}

/**
 * Fingerprint the credential so a key change can clear the terminal
 * auth-failed state. Only a truncated digest is kept — never the key.
 */
function aisKeyFingerprint() {
  const key = process.env.AISSTREAM_API_KEY;
  if (!key) return null;
  return createHash('sha256').update(String(key)).digest('hex').slice(0, 12);
}

/**
 * Drive the watchdog once. Called on every /api/vessels request and on the
 * background interval, so recovery does not depend on browser traffic.
 */
function ensureAisStreamConnection() {
  const adapter = aisAdapter();
  if (_aisNeedsRearm) {
    // Post-dispose re-arm, now that the restarted server's .env is loaded. The
    // adapter keeps its generation namespace across this.
    _aisNeedsRearm = false;
    adapter.setWatchdogOptions(aisWatchdogBudgets());
  }
  const policy = aisWatchdogPolicy();
  adapter.ensure({
    hasKey: Boolean(process.env.AISSTREAM_API_KEY),
    hasTransport: Boolean(aisWebSocketImpl()),
    silenceWatch: policy.silenceWatch,
    keyFingerprint: aisKeyFingerprint(),
  });
}
/** Status metadata for /api/vessels, safe to call before the first connect. */
function aisStreamStatusSnapshot() {
  const snapshot = _aisAdapter ? _aisAdapter.snapshot() : null;
  if (snapshot) return snapshot;
  return {
    status: process.env.AISSTREAM_API_KEY ? 'idle' : 'missing-key',
    error: process.env.AISSTREAM_API_KEY
      ? null
      : 'AISSTREAM_API_KEY is not set',
    lastMessageAt: null,
    silentForMs: null,
    reconnectAttempt: 0,
    nextAttemptAt: null,
    watchdog: 'armed',
    staleAfterMs: AISSTREAM_SILENCE_REPORT_MS,
  };
}

/**
 * Start the background watchdog tick. Unref'd so it never holds the dev server
 * open, and idempotent so a Vite in-process restart cannot stack intervals.
 */
function startAisStreamWatchdogTick() {
  if (_aisStreamTickTimer) return;
  _aisStreamTickTimer = setInterval(() => {
    try {
      ensureAisStreamConnection();
    } catch (error) {
      console.warn('[AISStream] watchdog tick failed', error?.message || '');
    }
    // The store's expiry runs here, so a silent feed still frees its vessels.
    pruneAisStreamCache();
  }, AISSTREAM_TICK_MS);
  _aisStreamTickTimer.unref?.();
}

/**
 * Tear down every timer and socket this module owns.
 *
 * Vite restarts the dev server in-process on a config change while module
 * state survives, so without this each reload stacked another interval and
 * another reconnect chain. The cached policy is dropped too, so a restart
 * re-reads .env.
 *
 * The adapter instance itself is deliberately KEPT: it owns the socket
 * generation namespace, which must stay monotonic across restarts so a
 * pre-disposal handler can never collide with a post-disposal socket.
 */
function disposeAisStream() {
  if (_aisStreamTickTimer) {
    clearInterval(_aisStreamTickTimer);
    _aisStreamTickTimer = null;
  }
  if (_aisAdapter) _aisAdapter.dispose();
  _aisSubscriptionWorldwide = false;
  _aisSubscribedAt = null;
  // Drop the cached policy and re-arm LAZILY. Re-deriving budgets here would
  // read process.env before the restarted server's loadEnv() has repopulated
  // it, caching the outgoing configuration; the next ensure() runs after that.
  _aisWatchdogPolicy = null;
  _aisNeedsRearm = true;
}

function aisStreamSubscription() {
  return {
    APIKey: process.env.AISSTREAM_API_KEY,
    BoundingBoxes: parseJsonEnv(
      'AISSTREAM_BOUNDING_BOXES',
      AISSTREAM_DEFAULT_BBOXES,
    ),
    FilterMessageTypes: parseCsvOrJsonEnv(
      'AISSTREAM_MESSAGE_TYPES',
      AISSTREAM_DEFAULT_MESSAGE_TYPES,
    ),
  };
}

/**
 * Whether the stream subscribes to the default worldwide box. Unset or
 * unreadable AISSTREAM_BOUNDING_BOXES falls back to that box.
 */
function aisSubscriptionIsWorldwide(boxes) {
  return JSON.stringify(boxes) === JSON.stringify(AISSTREAM_DEFAULT_BBOXES);
}

function parseJsonEnv(key, fallback, { warn = true } = {}) {
  const value = process.env[key];
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    if (warn) console.warn(`[AISStream] Invalid ${key}; using default.`);
    return fallback;
  }
}

function parseCsvOrJsonEnv(key, fallback) {
  const value = process.env[key];
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return value
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
  }
}
