import { startApplicationChrome } from '../app/startupChrome.js';
import { playOpeningIntro } from '../app/openingIntro.js';
import { initKeySetup } from '../keySetup.js';
import { initNorSagaExperience } from '../norsaga/experience.js';
import { streetLevelFromParams } from '../view/index.js';
/** The protected hosted app never initializes local credential setup. */
export function removeLocalKeySetup({
  documentRef = globalThis.document,
} = {}) {
  documentRef?.getElementById?.('key-setup-chip')?.remove?.();
  documentRef?.getElementById?.('key-setup')?.remove?.();
  return null;
}

export function startStandaloneChrome(options) {
  // A Street Level link opens its photos at its view, so it plays no
  // opening. Read now: the address is rewritten once the link restores.
  const streetLevel = streetLevelFromParams(
    new URLSearchParams(globalThis.location?.hash.slice(1) ?? ''),
  );
  return startApplicationChrome({
    initializeSettings:
      options.enableLocalKeySetup === false
        ? removeLocalKeySetup
        : initKeySetup,
    initializeWelcome: (context) =>
      initNorSagaExperience({
        ...context,
        viewer: options.viewer,
        signal: options.signal,
      }),
    playOpening: streetLevel ? null : playOpeningIntro,
    ...options,
  });
}
