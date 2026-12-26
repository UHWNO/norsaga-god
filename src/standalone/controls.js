import { createApplicationControls } from '../app/controls.js';
import { applicationServices } from '../services/application.js';
import { getStandaloneCatalog } from './catalog.js';
import { getRegion } from '../norsaga/profile.js';
export function createStandaloneControls(options) {
  return createApplicationControls({
    catalog: options?.catalog ?? getStandaloneCatalog(),
    // The planet over the visitor's country; the title's logo goes back here.
    startView: {
      lon: getRegion('global').longitude,
      lat: getRegion('global').latitude,
      height: getRegion('global').height,
    },
    spotWeatherService: applicationServices.weather,
    ...options,
  });
}
