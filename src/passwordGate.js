import { meetsMinimumViewport } from './passwordGateCore.js';
import { bindUserGuidePopup } from './userGuidePopup.js';
import { accessFetch, signOut } from './auth/client.js';
import { maintainSession } from './auth/session.js';

const loadingScreen = document.getElementById('loading-screen');
const status = document.getElementById('access-gate-status');
const notice = document.getElementById('access-gate-viewport-notice');
function updateViewportNotice() {
  if (notice)
    notice.hidden = meetsMinimumViewport(window.innerWidth, window.innerHeight);
}
// The Vue shell mounts after authentication; delegate the logout click.
document.addEventListener('click', (event) => {
  if (!event.target.closest?.('#logout-button')) return;
  void signOut().catch((error) => alert(error.message));
});
window.addEventListener('resize', updateViewportNotice, { passive: true });
updateViewportNotice();
async function start() {
  try {
    await accessFetch('/api/access/status');
    loadingScreen?.classList.remove('access-gate');
    loadingScreen?.classList.add('application-starting');
    // i18n-ignore: NorSaga-specific controls retain the existing English terminology.
    if (status) status.textContent = 'Starting NorSaga …';
    const { application } = await import('./main.js');
    await application;
    bindUserGuidePopup();
    maintainSession();
  } catch (error) {
    if (error.status === 401) location.replace('/login.html');
    else if (status)
      status.textContent =
        // i18n-ignore: NorSaga-specific controls retain the existing English terminology.
        'Unable to start the app. Reload the page or contact your administrator.';
  }
}
void start();
