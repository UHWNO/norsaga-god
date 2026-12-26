/** A fictional westbound Christmas flight, authored for NorSaga. */
export const SANTA_STOPS = Object.freeze(
  [
    ['North Pole', 89.8, 0],
    ['Kiritimati', 1.87, -157.4],
    ['Auckland', -36.85, 174.76],
    ['Suva', -18.14, 178.44],
    ['Sydney', -33.87, 151.21],
    ['Tokyo', 35.68, 139.69],
    ['Seoul', 37.57, 126.98],
    ['Manila', 14.6, 120.98],
    ['Singapore', 1.35, 103.82],
    ['Bangkok', 13.76, 100.5],
    ['Dhaka', 23.81, 90.41],
    ['New Delhi', 28.61, 77.21],
    ['Dubai', 25.2, 55.27],
    ['Nairobi', -1.29, 36.82],
    ['Cape Town', -33.92, 18.42],
    ['Cairo', 30.04, 31.24],
    ['Helsinki', 60.17, 24.94],
    ['Stockholm', 59.33, 18.07],
    ['Oslo', 59.91, 10.75],
    ['Bergen', 60.39, 5.32],
    ['Copenhagen', 55.68, 12.57],
    ['Berlin', 52.52, 13.41],
    ['Rome', 41.9, 12.5],
    ['Paris', 48.86, 2.35],
    ['London', 51.51, -0.13],
    ['Reykjavík', 64.15, -21.94],
    ['São Paulo', -23.55, -46.63],
    ['Buenos Aires', -34.6, -58.38],
    ['Santiago', -33.45, -70.67],
    ['New York', 40.71, -74.01],
    ['Toronto', 43.65, -79.38],
    ['Chicago', 41.88, -87.63],
    ['Mexico City', 19.43, -99.13],
    ['Los Angeles', 34.05, -118.24],
    ['Vancouver', 49.28, -123.12],
    ['Honolulu', 21.31, -157.86],
    ['Anchorage', 61.22, -149.9],
    ['North Pole', 89.8, 0],
  ].map(([name, lat, lon]) => Object.freeze({ name, lat, lon })),
);
export const SANTA_GIFT_TOTAL = 2_400_000_000;
const RAD = Math.PI / 180;
const vector = ({ lat, lon }) => [
  Math.cos(lat * RAD) * Math.cos(lon * RAD),
  Math.cos(lat * RAD) * Math.sin(lon * RAD),
  Math.sin(lat * RAD),
];
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/** Great-circle interpolation avoids jumping across the antimeridian. */
export function interpolateStop(a, b, fraction) {
  const u = vector(a),
    v = vector(b);
  const angle = Math.acos(
    clamp(
      u.reduce((sum, x, i) => sum + x * v[i], 0),
      -1,
      1,
    ),
  );
  const t = clamp(fraction, 0, 1);
  const sin = Math.sin(angle);
  const w =
    angle < 1e-8
      ? u
      : u.map(
          (x, i) =>
            (Math.sin((1 - t) * angle) * x + Math.sin(t * angle) * v[i]) / sin,
        );
  return {
    lat: Math.atan2(w[2], Math.hypot(w[0], w[1])) / RAD,
    lon: Math.atan2(w[1], w[0]) / RAD,
  };
}
export function christmasWindow(year) {
  return { start: Date.UTC(year, 11, 24, 10), end: Date.UTC(year, 11, 25, 10) };
}
export function progressAt(now, year) {
  const { start, end } = christmasWindow(year);
  return clamp((now - start) / (end - start), 0, 1);
}
export function santaAt(progress) {
  const p = clamp(progress, 0, 1);
  const leg = p * (SANTA_STOPS.length - 1);
  const index = Math.min(SANTA_STOPS.length - 2, Math.floor(leg));
  const point = interpolateStop(
    SANTA_STOPS[index],
    SANTA_STOPS[index + 1],
    leg - index,
  );
  const ahead = interpolateStop(
    SANTA_STOPS[index],
    SANTA_STOPS[index + 1],
    Math.min(1, leg - index + 0.001),
  );
  const deltaLon = (ahead.lon - point.lon) * RAD;
  const heading = Math.atan2(
    Math.sin(deltaLon) * Math.cos(ahead.lat * RAD),
    Math.cos(point.lat * RAD) * Math.sin(ahead.lat * RAD) -
      Math.sin(point.lat * RAD) *
        Math.cos(ahead.lat * RAD) *
        Math.cos(deltaLon),
  );
  return {
    ...point,
    heading,
    delivered: Math.round(p * SANTA_GIFT_TOTAL),
    reached: Math.floor(leg),
    next: SANTA_STOPS[index + 1].name,
    current: SANTA_STOPS[Math.floor(leg)].name,
  };
}
