import { drawOf, findCamera, findFrame } from '../../render/rendererOf.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { inputFor } from '../../input/dispatcher.js';
import { isTrackingSelectionGesture } from '../../data/trackingClickGesture.js';

export const ENERGY_LAYER_IDS = ['offshore-oil-gas', 'offshore-wind'];
export const ENERGY_STATUSES = ['operational', 'planned', 'retired', 'all'];
export function matchesEnergy(record, params, query = '') {
  return (
    (params.status === 'all' || record.status === params.status) &&
    (params.subsea || !record.subsea) &&
    `${record.name} ${record.country} ${record.operator || ''}`
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  );
}

/** Static assets share the normal layer lifecycle; no animation or polling loop. */
export function createOffshoreEnergyLayer({
  kind,
  feed,
  picking,
  input = inputFor,
} = {}) {
  if (!['oil', 'wind'].includes(kind) || !feed?.getSnapshot)
    throw new TypeError('Offshore energy requires a kind and source');
  const id = kind === 'oil' ? ENERGY_LAYER_IDS[0] : ENERGY_LAYER_IDS[1];
  const prefix = `${id}/`;
  let viewer,
    points,
    shapes,
    camera,
    frame,
    handler,
    request,
    snapshot,
    error = null,
    selected = null;
  let enabled = false,
    destroyed = false,
    loading = false,
    count = 0,
    rowListener;
  let params = { status: 'operational', subsea: false };
  const listeners = new Set(),
    entityRecords = new Map();
  const notify = () => {
    rowListener?.();
    for (const fn of listeners) fn();
  };
  const render = () => frame?.requestRender('Offshore energy');
  const visible = () =>
    (snapshot?.records || []).filter((r) => matchesEnergy(r, params));
  function rebuild() {
    entityRecords.clear();
    const records = enabled ? visible() : [];
    count = records.length;
    if (selected && !records.some((r) => r.id === selected.id)) selected = null;
    if (!points || !shapes) return;
    const color = kind === 'oil' ? '#ffbf66' : '#61e4cf';
    const markers = [],
      areas = [];
    for (const record of records) {
      const entityId = `${prefix}${record.id}`;
      entityRecords.set(entityId, record.id);
      markers.push({
        id: entityId,
        pos: fromDegrees(record.lon, record.lat, 60),
        color,
        pixelSize: selected?.id === record.id ? 13 : 7,
        outlineColor: '#000000',
        outlineWidth: 1,
        disableDepthTest: 3_000_000,
      });
      if (kind !== 'wind' || record.geometry.type === 'Point') continue;
      const polygons =
        record.geometry.type === 'Polygon'
          ? [record.geometry.coordinates]
          : record.geometry.coordinates;
      for (let i = 0; i < polygons.length; i++) {
        const rings = polygons[i];
        if (!rings[0] || rings[0].length < 4) continue;
        const id = `${entityId}::area:${i}`;
        entityRecords.set(id, record.id);
        areas.push({
          id,
          geometry: {
            kind: 'polygon',
            perPositionHeight: true,
            rings: rings.map((ring) =>
              ring.map(([lon, lat]) => fromDegrees(lon, lat, 25)),
            ),
          },
          fill: [97 / 255, 228 / 255, 207 / 255, 0.18],
          height: 'absolute',
        });
      }
    }
    points.set(markers);
    shapes.set(areas);
    render();
  }
  const layer = {
    id,
    name: kind === 'oil' ? 'Oil & Gas Installations' : 'Offshore Wind Farms',
    icon: kind === 'oil' ? '◆' : '✣',
    source: kind === 'oil' ? 'SODIR · NSTA · EMODnet' : 'EMODnet · CETMAR',
    updateInterval: 6 * 3600_000,
    init(nextViewer, { panel = null } = {}) {
      rowListener = panel?.invalidate;
      viewer = nextViewer;
      const draw = drawOf(viewer);
      camera = findCamera(viewer);
      frame = findFrame(viewer);
      points = draw.points({ id: `${id}:points`, show: false });
      shapes = draw.shapes({ id: `${id}:areas`, show: false });
    },
    enable() {
      if (enabled || destroyed) return;
      enabled = true;
      points.setOptions({ show: true });
      shapes.setOptions({ show: true });
      picking?.registerPickOwner(id, (value) => value.startsWith(prefix));
      handler = input(viewer).onClick((event) => {
        if (
          !isTrackingSelectionGesture(event.gesture) ||
          picking?.clickCard?.(event)
        )
          return;
        const recordId = entityRecords.get(picking?.resolvePickId(event.hit));
        if (recordId) layer.select(recordId, { fly: false });
      });
      rebuild();
      notify();
    },
    disable() {
      enabled = false;
      request?.abort();
      request = null;
      loading = false;
      handler?.();
      handler = null;
      picking?.unregisterPickOwner(id);
      selected = null;
      snapshot = null;
      error = null;
      count = 0;
      for (const set of [points, shapes]) {
        set?.setOptions({ show: false });
        set?.clear();
      }
      entityRecords.clear();
      render();
      notify();
    },
    async update(_viewer, { signal } = {}) {
      if (!enabled || destroyed) return false;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const abort = () => controller.abort(signal.reason);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      loading = true;
      notify();
      try {
        controller.signal.throwIfAborted();
        const next = await feed.getSnapshot(kind, {
          signal: controller.signal,
        });
        if (!enabled || controller.signal.aborted || request !== controller)
          return false;
        snapshot = next;
        // i18n-ignore: NorSaga-specific controls retain the existing English terminology.
        error = next.unavailable
          ? 'All offshore sources are unavailable.'
          : null;
        // Replace a selected record after refresh, preserving no stale detail.
        selected = next.records.find((r) => r.id === selected?.id) || null;
        rebuild();
        return true;
      } catch (cause) {
        if (controller.signal.aborted || request !== controller) return false;
        snapshot = null;
        selected = null;
        // i18n-ignore: NorSaga-specific controls retain the existing English terminology.
        error = cause.message || 'Offshore energy unavailable.';
        rebuild();
        return true;
      } finally {
        signal?.removeEventListener('abort', abort);
        if (request === controller) {
          request = null;
          loading = false;
          notify();
        }
      }
    },
    getParams: () => ({ ...params }),
    setParams(next = {}) {
      if (ENERGY_STATUSES.includes(next.status)) params.status = next.status;
      if (typeof next.subsea === 'boolean') params.subsea = next.subsea;
      rebuild();
      notify();
    },
    search: (query) =>
      visible()
        .filter((r) => matchesEnergy(r, params, query))
        .slice(0, 30),
    select(recordId, { fly = true } = {}) {
      const record = visible().find((r) => r.id === recordId);
      if (!record || destroyed || !enabled) return false;
      selected = record;
      rebuild();
      notify();
      if (fly)
        camera?.flyTo(
          {
            lon: record.lon,
            lat: record.lat,
            height: kind === 'wind' ? 100000 : 65000,
          },
          { durationS: 1.2 },
        );
      return true;
    },
    subscribeReadout(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getReadout() {
      return {
        enabled,
        loading,
        error,
        selected,
        count,
        sources: snapshot?.sources || [],
        fetchedAt: snapshot?.fetchedAt || null,
        partial: snapshot?.partial || false,
        stale: snapshot?.stale || false,
        params: { ...params },
      };
    },
    getStats() {
      return {
        count,
        loading,
        error,
        lastUpdate: snapshot?.fetchedAt || null,
        unavailable: !!error,
        partial: snapshot?.partial,
        stale: snapshot?.stale,
        source: layer.source,
      };
    },
    getRowControls() {
      return {
        chips: [
          ...ENERGY_STATUSES.map((status) => ({
            id: `status-${status}`,
            // i18n-ignore: NorSaga-specific controls retain the existing English terminology.
            label: {
              operational: 'Operating',
              planned: 'Planned / Building',
              retired: 'Retired',
              all: 'All Statuses',
            }[status],
            active: params.status === status,
            params: { status },
          })),
          ...(kind === 'oil'
            ? [
                {
                  id: 'subsea',
                  // i18n-ignore: NorSaga-specific controls retain the existing English terminology.
                  label: 'Include Subsea',
                  active: params.subsea,
                  params: { subsea: !params.subsea },
                },
              ]
            : []),
        ],
        info: `${count} visible · ${loading ? 'Loading registers…' : error || (snapshot?.partial ? 'Some sources unavailable' : snapshot?.stale ? 'Cached data · refresh failed' : 'Asset register, not live activity')}. Search and details: Maritime layers → Offshore energy.`,
      };
    },
    getDiagnostics() {
      return {
        ...layer.getReadout(),
        entities: entityRecords.size,
        handlerActive: !!handler,
        requestPending: !!request,
      };
    },
    destroy() {
      if (destroyed) return;
      layer.disable();
      destroyed = true;
      points?.dispose();
      shapes?.dispose();
      points = shapes = null;
      viewer = null;
      rowListener = null;
      listeners.clear();
    },
  };
  return layer;
}
