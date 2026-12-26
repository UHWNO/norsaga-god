import { toLonLatH } from '../../geo/ellipsoid.js';

/** Index the published one-degree values, including zero; missing cells stay missing. */
export function createAuroraGrid(cells) {
  const values = new Int16Array(360 * 181).fill(-1);
  for (const [lon, lat, value] of cells)
    values[(lon + 180) * 181 + lat + 90] = value;
  return {
    sample(longitude, latitude) {
      if (
        !Number.isFinite(longitude) ||
        !Number.isFinite(latitude) ||
        Math.abs(latitude) > 90
      )
        return null;
      const lon = ((((Math.round(longitude) + 180) % 360) + 360) % 360) - 180;
      const lat = Math.round(latitude);
      const value = values[(lon + 180) * 181 + lat + 90];
      return value < 0 ? null : { longitude: lon, latitude: lat, value };
    },
  };
}

/** Explicit map-center inspection; no pointer listeners or selection ownership. */
export function inspectAuroraAtCenter(grid, { query, canvas } = {}) {
  const position =
    canvas &&
    query?.pickEllipsoid(canvas.clientWidth / 2, canvas.clientHeight / 2);
  if (!position || !grid)
    return {
      value: null,
      coordinates: 'Aim the center of the map at Earth',
      cell: null,
    };
  const { lon: longitude, lat: latitude } = toLonLatH(position);
  const cell = grid.sample(longitude, latitude);
  return {
    value: cell?.value ?? null,
    coordinates: `${Math.abs(latitude).toFixed(2)}°${latitude < 0 ? 'S' : 'N'} · ${Math.abs(longitude).toFixed(2)}°${longitude < 0 ? 'W' : 'E'}`,
    cell,
  };
}
