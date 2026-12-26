import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SANTA_STOPS,
  SANTA_GIFT_TOTAL,
  christmasWindow,
  progressAt,
  santaAt,
  interpolateStop,
} from './route.js';

test('Christmas tracker starts and ends at the North Pole, with a monotonically increasing simulated counter', () => {
  assert.equal(santaAt(0).current, 'North Pole');
  assert.equal(santaAt(1).current, 'North Pole');
  assert.equal(santaAt(0).delivered, 0);
  assert.equal(santaAt(1).delivered, SANTA_GIFT_TOTAL);
  for (let i = 1; i <= 1000; i++) {
    const a = santaAt((i - 1) / 1000),
      b = santaAt(i / 1000);
    assert.ok(b.delivered >= a.delivered);
    assert.ok(Number.isFinite(b.lat) && Number.isFinite(b.lon));
  }
});
test('the Christmas clock clamps before and after the fictional route', () => {
  const { start, end } = christmasWindow(2026);
  assert.equal(progressAt(start - 1000, 2026), 0);
  assert.equal(progressAt((start + end) / 2, 2026), 0.5);
  assert.equal(progressAt(end + 1000, 2026), 1);
});
test('the route crosses the date line by the short arc and can jump to Oslo', () => {
  assert.ok(
    Math.abs(
      interpolateStop({ lat: 0, lon: 179 }, { lat: 0, lon: -179 }, 0.5).lon,
    ) > 179,
  );
  const i = SANTA_STOPS.findIndex((stop) => stop.name === 'Oslo');
  const p = santaAt(i / (SANTA_STOPS.length - 1));
  assert.equal(p.current, 'Oslo');
  assert.ok(Math.abs(p.lat - 59.91) < 1e-6);
});
