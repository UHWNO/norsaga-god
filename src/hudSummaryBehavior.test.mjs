import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

// mgrs is CommonJS; stub only that import so Node can exercise the real HUD.
registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'mgrs'
      ? { url: 'hud-summary-test:mgrs', shortCircuit: true }
      : next(specifier, context);
  },
  load(url, context, next) {
    return url === 'hud-summary-test:mgrs'
      ? {
          format: 'module',
          source: 'export function forward() { return ""; }',
          shortCircuit: true,
        }
      : next(url, context);
  },
});
const { IntelHUD } = await import('./hud.js');

// The v0.4 HUD has an offline place line and a separate factual feed line.
// Exercise those production paths instead of the retired AI-summary request.
function fixture(t, layers = []) {
  const previousDocument = globalThis.document;
  globalThis.document = {
    body: { classList: { contains: (name) => name === 'norsaga' } },
  };
  const output = {};
  const hud = Object.assign(Object.create(IntelHUD.prototype), {
    viewer: {},
    _dataManager: { getAll: () => layers },
    _view: {},
    _displayed: true,
    _visible: true,
    _moving: false,
    _whereCellKey: null,
    _whereSeq: 0,
    _whereCity: null,
    _present: (patch) => Object.assign(output, patch),
    _cityLookup: async () => null,
  });
  t.after(() => {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });
  return { hud, output };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('an empty Arctic and Antarctic view displays factual regional and layer telemetry', (t) => {
  const { hud } = fixture(t);
  assert.equal(hud._resolveWhere(89, 0, 6_500_000).primary, 'ARCTIC');
  assert.equal(hud._resolveWhere(-80, 0, 6_500_000).primary, 'ANTARCTIC');
  assert.equal(hud._composeStatusLine(), 'No data layers enabled');
});

test('a labelled view uses the bundled city lookup for a useful place description', async (t) => {
  const { hud, output } = fixture(t);
  hud._cityLookup = async () => ({
    name: 'Tromsø',
    country: 'NO',
    distanceKm: 0,
  });
  hud._resolveWhere(69.65, 18.95, 3000);
  await settle();
  assert.match(output.wherePrimary, /TROMSØ, NO/i);
  assert.equal(output.whereSecondary, 'ARCTIC');
});

test('nominal AIS presents its name without inventing unavailability', (t) => {
  const { hud } = fixture(t, [
    {
      id: 'ais-live-vessels',
      name: 'Live Vessels',
      enabled: true,
      stats: { count: 12, lastUpdate: Date.now() },
    },
  ]);
  assert.equal(hud._composeStatusLine(), 'Live Vessels');
});

test('a real unavailable layer remains visible in the feed line', (t) => {
  const { hud } = fixture(t, [
    {
      id: 'aurora',
      name: 'Aurora Forecast',
      enabled: true,
      stats: { unavailable: true, count: 0 },
    },
  ]);
  assert.match(hud._composeStatusLine(), /UNAVAILABLE.*Aurora Forecast/);
});

test('a pending low-altitude city lookup cannot overwrite the newer orbital view', async (t) => {
  const { hud, output } = fixture(t);
  let finish;
  hud._cityLookup = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  hud._resolveWhere(69.65, 18.95, 3000);
  await Promise.resolve();
  assert.equal(typeof finish, 'function');
  hud._latestMetrics = { altM: 6_500_000 };
  const region = hud._resolveWhere(-80, 0, 6_500_000);
  hud._present({
    wherePrimary: region.primary,
    whereSecondary: region.secondary,
  });
  finish({ name: 'Tromsø', country: 'NO', distanceKm: 0 });
  await settle();
  assert.equal(output.wherePrimary, 'ANTARCTIC');
  assert.equal(hud._whereCity, null);
});

test('changing views before an older city lookup finishes keeps the latest city', async (t) => {
  const { hud, output } = fixture(t);
  const pending = [];
  hud._cityLookup = () => new Promise((resolve) => pending.push(resolve));
  hud._resolveWhere(69.65, 18.95, 3000);
  hud._resolveWhere(59.91, 10.75, 3000);
  await Promise.resolve();
  pending[1]({ name: 'Oslo', country: 'NO', distanceKm: 0 });
  await settle();
  pending[0]({ name: 'Tromsø', country: 'NO', distanceKm: 0 });
  await settle();
  assert.match(output.wherePrimary, /OSLO, NO/i);
});
