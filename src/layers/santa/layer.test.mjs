import test from 'node:test';
import assert from 'node:assert/strict';
import { bindRenderer } from '../../render/rendererOf.js';
import { createSantaTrackerLayer } from './index.js';

test('Santa owns its drawing sets and releases them when switched off or destroyed', () => {
  const sets = [];
  const make = (spec) => {
    const set = {
      spec,
      items: [],
      disposed: false,
      set(items) {
        this.items = items;
      },
      setOptions(options) {
        Object.assign(this.spec, options);
      },
      dispose() {
        this.disposed = true;
      },
    };
    sets.push(set);
    return set;
  };
  const viewer = {};
  let cameraFlight = null;
  const camera = {
    flyTo(destination) {
      cameraFlight = destination;
    },
    followed: null,
  };
  const release = bindRenderer(viewer, {
    camera,
    draw: { lines: make, points: make, models: make },
    frame: { requestRender() {} },
  });
  const layer = createSantaTrackerLayer({ now: () => Date.UTC(2026, 11, 26) });
  try {
    layer.init(viewer, { panel: { invalidate() {} } });
    layer.enable();
    assert.equal(sets.length, 3);
    assert.ok(sets.every((s) => s.spec.show));
    assert.equal(sets[0].items[0].mode, '3d');
    assert.equal(sets[2].items[0].url, '/norsaga/santa-sleigh.glb');
    layer
      .getRowControls()
      .chips.find((chip) => chip.id === 'oslo')
      .onClick();
    assert.ok(Math.abs(cameraFlight.lat - 59.91) < 0.001);
    layer.disable();
    assert.ok(sets.every((s) => !s.spec.show));
  } finally {
    layer.destroy();
    release();
  }
  assert.ok(sets.every((s) => s.disposed));
});
