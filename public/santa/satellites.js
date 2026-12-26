import { eciToEcf, gstime, json2satrec, propagate } from './satellite.es.js';
import { SATELLITE_ELEMENTS } from './satellite-elements.js';

const ORBIT_STEPS = 128;
const ORBIT_REFRESH_MS = 15 * 60 * 1000;

function inertialPosition(record, time) {
  const position = propagate(record, time)?.position;
  if (!position || ![position.x, position.y, position.z].every(Number.isFinite))
    return null;
  return position;
}

function toCartesian(C, position) {
  return new C.Cartesian3(
    position.x * 1000,
    position.y * 1000,
    position.z * 1000,
  );
}

/** Estimated satellite positions and orbital rings, synchronized with the replay. */
export function createReplaySatellites(C, viewer) {
  const primitives = new C.PrimitiveCollection();
  const points = primitives.add(new C.PointPrimitiveCollection());
  const labels = primitives.add(new C.LabelCollection());
  const paths = primitives.add(new C.PolylineCollection());
  const items = SATELLITE_ELEMENTS.map(({ label, color, elements }) => {
    const tint = C.Color.fromCssColorString(color);
    const record = json2satrec(elements);
    return {
      record,
      periodMs: (2 * Math.PI * 60000) / record.no,
      point: points.add({
        id: label,
        show: false,
        pixelSize: 8,
        color: tint,
        outlineColor: C.Color.BLACK,
        outlineWidth: 1,
      }),
      label: labels.add({
        show: false,
        text: label,
        font: '12px sans-serif',
        fillColor: tint,
        outlineColor: C.Color.BLACK,
        outlineWidth: 2,
        style: C.LabelStyle.FILL_AND_OUTLINE,
        horizontalOrigin: C.HorizontalOrigin.LEFT,
        pixelOffset: new C.Cartesian2(9, 0),
      }),
      path: paths.add({
        show: false,
        width: 1.5,
        material: C.Material.fromType('Color', { color: tint.withAlpha(0.65) }),
      }),
    };
  });
  let orbitTime = -Infinity;
  viewer.scene.primitives.add(primitives);

  return {
    destroy() {
      viewer.scene.primitives.remove(primitives);
    },
    update(time, visible, mode) {
      points.show = visible;
      labels.show = paths.show = visible && mode === 'orbit';
      if (!visible) return;

      const date = new Date(time);
      const gmst = gstime(date);
      const refreshPaths =
        paths.show && Math.abs(time - orbitTime) >= ORBIT_REFRESH_MS;
      // Sample the orbit in inertial space, then rotate the entire ring with
      // the Earth-fixed frame at the current replay timestamp.
      if (paths.show) {
        C.Matrix4.fromRotationTranslation(
          C.Matrix3.fromRotationZ(-gmst),
          C.Cartesian3.ZERO,
          paths.modelMatrix,
        );
      }
      for (const item of items) {
        const position = inertialPosition(item.record, date);
        item.point.show = item.label.show = Boolean(position);
        if (position) {
          const fixed = toCartesian(C, eciToEcf(position, gmst));
          item.point.position = fixed;
          item.label.position = fixed;
        }
        if (refreshPaths) {
          const vertices = [];
          for (let i = 0; i <= ORBIT_STEPS; i++) {
            const sample = new Date(
              time + (i / ORBIT_STEPS - 0.5) * item.periodMs,
            );
            const vertex = inertialPosition(item.record, sample);
            if (vertex) vertices.push(toCartesian(C, vertex));
          }
          item.path.show = vertices.length === ORBIT_STEPS + 1;
          if (item.path.show) item.path.positions = [...vertices, vertices[0]];
        }
      }
      if (refreshPaths) orbitTime = time;
    },
  };
}
