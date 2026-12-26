import { cameraOf } from '../render/rendererOf.js';
import { getRegion } from './profile.js';

function cameraOptions(id) {
  const region = getRegion(id);
  return {
    destination: {
      lon: region.longitude,
      lat: region.latitude,
      height: region.height,
    },
    orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
  };
}

/** No delayed flight: a returning shared view must never be overwritten later. */
export function startMaritimeCamera(viewer) {
  cameraOf(viewer).setView(cameraOptions('global'));
  return () => {};
}

/** Use the existing ownership handoff, rather than competing with tracking. */
export function navigateRegion(styleManager, viewer, id) {
  const { destination, orientation } = cameraOptions(id);
  if (typeof styleManager._runExplicitNavigation !== 'function')
    throw new Error('The application navigation handoff is unavailable');
  return styleManager._runExplicitNavigation(
    'operating area',
    () => {
      cameraOf(viewer).flyTo(destination, {
        orientation,
        durationS: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
          .matches
          ? 0
          : 1.2,
      });
      return true;
    },
    { preserveVesselSelection: false },
  );
}
