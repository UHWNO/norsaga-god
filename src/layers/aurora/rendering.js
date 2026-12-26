const WIDTH = 720,
  HEIGHT = 360;
export const AURORA_MIN_VALUE = 5;
// Presentation offset above coarse photorealistic tiles and weather shells;
// this is not a forecast of auroral altitude.
export const AURORA_DISPLAY_HEIGHT = 80_000;

/** NOAA-style green/yellow/red ramp with enough contrast over satellite imagery. */
export function auroraColor(value) {
  if (value < AURORA_MIN_VALUE) return [0, 0, 0, 0];
  const stops = [
    [5, [40, 215, 20, 90]],
    [20, [30, 255, 0, 160]],
    [50, [235, 255, 0, 195]],
    [75, [255, 150, 0, 205]],
    [100, [255, 25, 0, 210]],
  ];
  const upper = stops.findIndex(([at]) => at >= value);
  if (upper <= 0) return [...stops[0][1]];
  const [low, a] = stops[upper - 1],
    [high, b] = stops[upper];
  const t = (value - low) / (high - low);
  return a.map((channel, i) => Math.round(channel + t * (b[i] - channel)));
}

/** Rasterize the one-degree samples with dateline wrapping and polar clipping. */
export function auroraPixels(cells) {
  const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  let count = 0,
    north = 0,
    south = 0;
  for (const [lon, lat, value] of cells) {
    if (value < AURORA_MIN_VALUE) continue;
    count++;
    if (lat >= 0) north++;
    else south++;
    const color = auroraColor(value);
    const x = 2 * (lon + 180),
      y = 2 * (90 - lat);
    for (let dy = -1; dy <= 0; dy++) {
      if (y + dy < 0 || y + dy >= HEIGHT) continue;
      for (let dx = -1; dx <= 0; dx++) {
        const wrappedX = (x + dx + WIDTH) % WIDTH;
        pixels.set(color, ((y + dy) * WIDTH + wrappedX) * 4);
      }
    }
  }
  return { pixels, count, north, south, width: WIDTH, height: HEIGHT };
}

/** One raised, unlit raster field; the renderer owns its texture lifecycle. */
export function createAuroraRendering({
  draw,
  createCanvas = () => document.createElement('canvas'),
}) {
  let field = null,
    canvas = null,
    destroyed = false,
    revision = 0;
  let counts = { count: 0, north: 0, south: 0 };
  let opacity = 0.9;
  function clear() {
    field?.dispose();
    field = null;
    canvas = null;
    counts = { count: 0, north: 0, south: 0 };
  }
  return {
    setSnapshot(snapshot, { signal } = {}) {
      if (destroyed || signal?.aborted) return false;
      const raster = auroraPixels(snapshot.cells);
      if (!raster.count) {
        clear();
        return true;
      }
      if (!draw?.field) throw new Error('Aurora needs a raster field renderer');
      const nextCanvas = createCanvas();
      nextCanvas.width = WIDTH;
      nextCanvas.height = HEIGHT;
      const context = nextCanvas.getContext('2d');
      if (!context) throw new Error('Aurora raster unavailable');
      const imageData = context.createImageData(WIDTH, HEIGHT);
      imageData.data.set(raster.pixels);
      context.putImageData(imageData, 0, 0);
      if (signal?.aborted) return false;
      const image = { canvas: nextCanvas, key: `aurora:${++revision}` };
      if (field) field.update({ image });
      else
        field = draw.field({
          id: 'aurora:forecast',
          kind: 'rasterShell',
          image,
          rectangle: { west: -180, south: -90, east: 180, north: 90 },
          heightM: AURORA_DISPLAY_HEIGHT,
          alpha: opacity,
        });
      canvas = nextCanvas;
      counts = {
        count: raster.count,
        north: raster.north,
        south: raster.south,
      };
      return true;
    },
    clear,
    setOpacity(value) {
      opacity = value;
      field?.update({ alpha: value });
    },
    getDiagnostics() {
      return {
        ...counts,
        primitiveCount: field ? 1 : 0,
        canvasBytes: canvas ? WIDTH * HEIGHT * 4 : 0,
        displayHeight: AURORA_DISPLAY_HEIGHT,
        opacity,
        timerActive: false,
      };
    },
    destroy() {
      if (destroyed) return;
      clear();
      destroyed = true;
    },
  };
}
