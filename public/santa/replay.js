import { SANTA_STOPS, christmasWindow, santaAt } from './route.js';
const C = window.Cesium;
const year = 2026;
const windowTime = christmasWindow(year);
const duration = windowTime.end - windowTime.start;
const height = 4500;
const speeds = [60, 300, 900, 1800];
const $ = (id) => document.getElementById(id);
let progress = 0,
  playing = false,
  speed = 300,
  mode = 'orbit',
  lastFrame = 0;
let viewer, sleigh, routeLine, satellites;
let showSatellites = true;
const pos = (p, altitude = height) =>
  C.Cartesian3.fromDegrees(p.lon, p.lat, altitude);
const cities = $('city-select');
SANTA_STOPS.forEach((stop, i) =>
  cities.add(new Option(`${i + 1}. ${stop.name}`, i)),
);
function updatePanel() {
  const p = santaAt(progress);
  $('gifts').textContent = p.delivered.toLocaleString('en-US');
  $('stops').textContent = `${p.reached} / ${SANTA_STOPS.length - 1}`;
  $('city').textContent =
    progress >= 1 ? 'Back at the North Pole' : `${p.current} → ${p.next}`;
  cities.value = String(p.reached);
  $('scrub').value = Math.round(progress * 1000);
  $('clock').textContent =
    new Date(windowTime.start + progress * duration)
      .toLocaleString('en-GB', {
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: 'UTC',
      })
      .toUpperCase() + ' UTC';
  $('play').textContent = playing ? 'Ⅱ' : '▶';
  $('play').setAttribute(
    'aria-label',
    playing ? 'Pause replay' : 'Play replay',
  );
  $('start').firstChild.textContent = playing
    ? 'Pause replay '
    : progress === 0 || progress >= 1
      ? 'Watch 2026 replay '
      : 'Resume replay ';
}
function cameraFor(p, position) {
  if (mode === 'orbit') return;
  const frame = C.Transforms.eastNorthUpToFixedFrame(position);
  const sin = Math.sin(p.heading);
  const cos = Math.cos(p.heading);
  // The model is about ten metres long; its reindeer extend in front of Santa.
  // Place the sleigh camera in the passenger area, above and behind the team.
  const chase = mode === 'chase';
  const worldPoint = (forward, right, up) =>
    C.Matrix4.multiplyByPoint(
      frame,
      new C.Cartesian3(
        forward * sin + right * cos,
        forward * cos - right * sin,
        up,
      ),
      new C.Cartesian3(),
    );
  const eye = chase ? worldPoint(-18, 7, 8) : worldPoint(-2.7, 0, 2.6);
  const target = chase ? worldPoint(0.5, 0, 0.9) : worldPoint(9, 0, 0.2);
  const direction = C.Cartesian3.normalize(
    C.Cartesian3.subtract(target, eye, new C.Cartesian3()),
    new C.Cartesian3(),
  );
  const vertical = C.Matrix4.multiplyByPointAsVector(
    frame,
    C.Cartesian3.UNIT_Z,
    new C.Cartesian3(),
  );
  const right = C.Cartesian3.cross(direction, vertical, new C.Cartesian3());
  const up = C.Cartesian3.normalize(
    C.Cartesian3.cross(right, direction, new C.Cartesian3()),
    new C.Cartesian3(),
  );
  viewer.camera.setView({ destination: eye, orientation: { direction, up } });
}
function applyMode() {
  document.querySelectorAll('[data-mode]').forEach((button) => {
    const selected = button.dataset.mode === mode;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', selected);
  });
  if (!viewer) return;
  viewer.camera.cancelFlight();
  viewer.scene.screenSpaceCameraController.enableInputs = mode === 'orbit';
  viewer.camera.frustum.near = mode === 'sleigh' ? 0.1 : 1;
  if (sleigh) {
    sleigh.model.minimumPixelSize = mode === 'orbit' ? 48 : 0;
    routeLine.show = mode === 'orbit';
  }
}
function selectMode(next, global = false) {
  mode = next;
  applyMode();
  draw();
  if (mode === 'orbit') focus(global);
}
function draw() {
  const p = santaAt(progress);
  updatePanel();
  if (!sleigh) return;
  const position = pos(p);
  sleigh.position = position;
  sleigh.orientation = C.Transforms.headingPitchRollQuaternion(
    position,
    new C.HeadingPitchRoll(p.heading - Math.PI / 2, 0, 0),
  );
  cameraFor(p, position);
  satellites?.update(
    windowTime.start + progress * duration,
    showSatellites,
    mode,
  );
  viewer.scene.requestRender();
}
function focus(global = false) {
  if (!viewer) return;
  const p = santaAt(progress);
  viewer.camera.cancelFlight();
  viewer.camera.flyTo({
    destination: pos(p, global ? 23000000 : 240000),
    orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
    duration: 1.2,
  });
}
function seek(value) {
  progress = Math.max(0, Math.min(1, value));
  lastFrame = performance.now();
  draw();
  if (mode === 'orbit') focus();
}
function togglePlay() {
  if (!playing && progress >= 1) seek(0);
  playing = !playing;
  lastFrame = performance.now();
  updatePanel();
}
$('start').addEventListener('click', () => {
  if (!playing && progress === 0 && mode === 'orbit') focus(true);
  togglePlay();
});
$('play').addEventListener('click', togglePlay);
$('scrub').addEventListener('input', (e) =>
  seek(Number(e.target.value) / 1000),
);
$('prev').addEventListener('click', () =>
  seek(Math.max(0, santaAt(progress).reached - 1) / (SANTA_STOPS.length - 1)),
);
$('next').addEventListener('click', () =>
  seek(
    Math.min(SANTA_STOPS.length - 1, santaAt(progress).reached + 1) /
      (SANTA_STOPS.length - 1),
  ),
);
$('speed').addEventListener('click', () => {
  speed = speeds[(speeds.indexOf(speed) + 1) % speeds.length];
  $('speed').textContent = `${speed}×`;
});
$('reset').addEventListener('click', () => selectMode('orbit', true));
cities.addEventListener('change', () =>
  seek(Number(cities.value) / (SANTA_STOPS.length - 1)),
);
document
  .querySelectorAll('[data-mode]')
  .forEach((button) =>
    button.addEventListener('click', () => selectMode(button.dataset.mode)),
  );
$('satellites').addEventListener('click', () => {
  showSatellites = !showSatellites;
  $('satellites').classList.toggle('selected', showSatellites);
  $('satellites').setAttribute('aria-pressed', showSatellites);
  draw();
});
function tick(time) {
  if (playing && lastFrame) {
    progress = Math.min(
      1,
      progress + (Math.min(250, time - lastFrame) * speed) / duration,
    );
    if (progress >= 1) playing = false;
    draw();
  }
  lastFrame = time;
  requestAnimationFrame(tick);
}
async function startGlobe() {
  try {
    if (!C) throw new Error('3D library could not load');
    C.Ion.defaultAccessToken = '';
    window.CESIUM_BASE_URL = './cesium/';
    viewer = new C.Viewer('globe', {
      baseLayer: false,
      terrainProvider: new C.EllipsoidTerrainProvider(),
      animation: false,
      timeline: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      baseLayerPicker: false,
      navigationHelpButton: false,
      infoBox: false,
      selectionIndicator: false,
      fullscreenButton: false,
      requestRenderMode: true,
    });
    const imagery = await C.TileMapServiceImageryProvider.fromUrl(
      './cesium/Assets/Textures/NaturalEarthII',
    );
    viewer.imageryLayers.addImageryProvider(imagery);
    viewer.scene.globe.enableLighting = false;
    viewer.scene.globe.depthTestAgainstTerrain = true;
    viewer.scene.skyAtmosphere.show = true;
    const route = [];
    for (let i = 0; i < 1000; i++) route.push(pos(santaAt(i / 999), height));
    routeLine = viewer.entities.add({
      polyline: {
        positions: route,
        width: 2,
        material: new C.PolylineDashMaterialProperty({
          color: C.Color.GOLD.withAlpha(0.85),
        }),
        arcType: C.ArcType.NONE,
      },
    });
    sleigh = viewer.entities.add({
      name: 'Santa — fictional flight',
      position: pos(santaAt(0)),
      model: {
        uri: './santa-sleigh.glb',
        minimumPixelSize: 48,
        maximumScale: 2200,
      },
      point: {
        pixelSize: 9,
        color: C.Color.RED,
        outlineColor: C.Color.WHITE,
        outlineWidth: 2,
        distanceDisplayCondition: new C.DistanceDisplayCondition(200000, 1e9),
      },
      label: {
        text: 'SANTA · SIMULATION',
        font: '15px sans-serif',
        fillColor: C.Color.GOLD,
        showBackground: true,
        pixelOffset: new C.Cartesian2(0, -42),
        distanceDisplayCondition: new C.DistanceDisplayCondition(100, 1e9),
      },
    });
    viewer.camera.setView({
      destination: C.Cartesian3.fromDegrees(15, 55, 23000000),
    });
    applyMode();
    $('load-status').textContent = '3D globe ready · fictional replay';
    draw();
    void startSatellites();
  } catch (error) {
    $('load-status').textContent =
      '3D globe unavailable on this device. Replay controls still show the fictional route.';
    console.error('Santa globe startup:', error);
  }
}
async function startSatellites() {
  try {
    const { createReplaySatellites } = await import('./satellites.js');
    satellites = createReplaySatellites(C, viewer);
    $('satellites').disabled = false;
    draw();
  } catch (error) {
    satellites?.destroy();
    satellites = undefined;
    $('satellites').disabled = true;
    $('satellites').classList.remove('selected');
    $('satellites').setAttribute('aria-pressed', 'false');
    $('satellite-credit').textContent = 'Satellite orbits unavailable';
    console.error('Santa satellite startup:', error);
  }
}
updatePanel();
requestAnimationFrame(tick);
void startGlobe();
