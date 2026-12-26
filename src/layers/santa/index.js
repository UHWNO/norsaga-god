import { drawOf, findCamera, findFrame } from '../../render/rendererOf.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { SANTA_STOPS, christmasWindow, progressAt, santaAt } from './route.js';

const ID = 'santa-tracker';
const HEIGHT = 4500;
const DAY_MS = 24 * 60 * 60 * 1000;
const SPEEDS = [60, 300, 900];
const SOURCE = 'NorSaga · fictional Christmas flight';

/** An isolated, opt-in fictional flight; it never enters flight or AIS feeds. */
export function createSantaTrackerLayer({ now = () => Date.now() } = {}) {
  let host, pathSet, pointSet, modelSet, timer, listener, camera, frame;
  let enabled = false,
    playing = false,
    live = false;
  let year = new Date(now()).getUTCFullYear();
  if (now() < christmasWindow(year).start) year--;
  let progress = progressAt(now(), year);
  let speed = 300,
    lastTick = 0,
    mode = 'free';
  const notify = () => listener?.();
  const position = (p) => fromDegrees(p.lon, p.lat, HEIGHT);
  function stopFollowing() {
    if (camera?.followed?.key === ID) camera.follow(null);
    mode = 'free';
  }
  function draw() {
    if (!pointSet) return;
    const point = santaAt(progress);
    const pos = position(point);
    pointSet.set([
      {
        id: 'sleigh',
        pos,
        color: '#e54343',
        pixelSize: 7,
        outlineColor: '#ffffff',
        outlineWidth: 1,
      },
    ]);
    modelSet?.set([
      {
        id: 'sleigh',
        pos,
        url: '/norsaga/santa-sleigh.glb',
        orientation: {
          heading: point.heading - Math.PI / 2,
          pitch: 0,
          roll: 0,
        },
        minPixelSize: 36,
        maxScale: 2000,
      },
    ]);
    if (mode === 'chase' || mode === 'cockpit') {
      const distance = mode === 'chase' ? 35 : -4;
      const lonScale =
        111320 * Math.max(0.005, Math.cos((point.lat * Math.PI) / 180));
      camera.setView({
        destination: {
          lon: point.lon - (distance * Math.sin(point.heading)) / lonScale,
          lat: point.lat - (distance * Math.cos(point.heading)) / 111320,
          height: HEIGHT + (mode === 'chase' ? 12 : 2),
        },
        orientation: {
          heading: point.heading,
          pitch: mode === 'chase' ? -0.28 : -0.05,
          roll: 0,
        },
      });
    }
    frame?.requestRender('Santa replay');
    notify();
  }
  function seek(next) {
    if (!Number.isFinite(next)) return;
    progress = Math.max(0, Math.min(1, next));
    live = false;
    lastTick = now();
    draw();
  }
  function tick() {
    const time = now();
    if (live) progress = progressAt(time, year);
    else if (playing)
      progress = Math.min(
        1,
        progress + (Math.max(0, time - lastTick) * speed) / DAY_MS,
      );
    lastTick = time;
    if (progress >= 1) {
      playing = false;
      live = false;
    }
    draw();
  }
  function focus() {
    stopFollowing();
    const p = santaAt(progress);
    camera?.flyTo(
      { lon: p.lon, lat: p.lat, height: HEIGHT + 18000 },
      { durationS: 1 },
    );
  }
  function play() {
    if (playing || live) {
      playing = live = false;
      notify();
      return;
    }
    if (progress >= 1) seek(0);
    lastTick = now();
    playing = true;
    notify();
  }
  function startLive() {
    year = new Date(now()).getUTCFullYear();
    progress = progressAt(now(), year);
    playing = false;
    live = true;
    draw();
  }
  const layer = {
    id: ID,
    name: 'Santa Tracker',
    icon: '★',
    source: SOURCE,
    updateInterval: 0,
    init(scene, { panel = null } = {}) {
      listener = panel?.invalidate;
      host = scene;
      const port = drawOf(host);
      camera = findCamera(host);
      frame = findFrame(host);
      if (!port || !camera) return false;
      pathSet = port.lines({ id: `${ID}:route`, show: false, pickable: false });
      pointSet = port.points({ id: `${ID}:position`, show: false });
      modelSet = port.models?.({ id: `${ID}:models`, show: false });
      const route = [];
      const steps = (SANTA_STOPS.length - 1) * 20;
      for (let i = 0; i <= steps; i++) route.push(position(santaAt(i / steps)));
      pathSet.set([
        {
          id: 'route',
          positions: route,
          widthPx: 2,
          mode: '3d',
          style: { kind: 'solid', color: '#e4c184' },
        },
      ]);
    },
    enable() {
      if (!pointSet) return false;
      if (enabled) return;
      enabled = true;
      for (const set of [pathSet, pointSet, modelSet])
        set?.setOptions({ show: true });
      lastTick = now();
      const window = christmasWindow(year);
      live = now() >= window.start && now() < window.end;
      timer = setInterval(() => {
        if (live || playing) tick();
      }, 100);
      draw();
    },
    disable() {
      clearInterval(timer);
      timer = null;
      playing = live = false;
      enabled = false;
      stopFollowing();
      for (const set of [pathSet, pointSet, modelSet])
        set?.setOptions({ show: false });
      frame?.requestRender('Santa replay disabled');
      notify();
    },
    update() {
      return true;
    },
    setParams(params = {}) {
      if (Number.isFinite(params.progress)) seek(params.progress / 1000);
      if (Number.isInteger(params.city) && SANTA_STOPS[params.city]) {
        seek(params.city / (SANTA_STOPS.length - 1));
        focus();
      }
      return true;
    },
    getStats() {
      return {
        count: enabled ? 1 : 0,
        source: SOURCE,
        unavailable: !pointSet,
        error: !pointSet ? 'Santa Tracker needs a globe renderer' : null,
      };
    },
    getRowControls() {
      const p = santaAt(progress),
        date = new Date(christmasWindow(year).start + progress * DAY_MS);
      const chip = (id, label, onClick, active = false) => ({
        id,
        label,
        onClick,
        active,
      });
      return {
        chips: [
          chip(
            'play',
            playing || live ? 'Pause' : 'Replay',
            play,
            playing || live,
          ),
          chip('live', 'Christmas clock', startLive, live),
          chip('speed', `${speed}×`, () => {
            speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
            notify();
          }),
          chip('previous', 'Previous stop', () => {
            seek(Math.max(0, p.reached - 1) / (SANTA_STOPS.length - 1));
          }),
          chip('next', 'Next stop', () =>
            seek(
              Math.min(SANTA_STOPS.length - 1, p.reached + 1) /
                (SANTA_STOPS.length - 1),
            ),
          ),
          chip('focus', 'Find sleigh', focus),
          chip(
            'orbit',
            'Follow',
            () => {
              if (camera) {
                stopFollowing();
                camera.follow({
                  key: ID,
                  position: () => {
                    const p = position(santaAt(progress));
                    return { x: p.x, y: p.y, z: p.z };
                  },
                  frame: 'enu',
                  viewFrom: { x: 0, y: -150, z: 60 },
                  minRange: 15,
                  transitionS: 1,
                });
                mode = 'follow';
                notify();
              }
            },
            mode === 'follow',
          ),
          chip(
            'chase',
            'Chase',
            () => {
              stopFollowing();
              mode = 'chase';
              draw();
            },
            mode === 'chase',
          ),
          chip(
            'cockpit',
            'Sleigh view',
            () => {
              stopFollowing();
              mode = 'cockpit';
              draw();
            },
            mode === 'cockpit',
          ),
          chip(
            'free',
            'Free camera',
            () => {
              stopFollowing();
              notify();
            },
            mode === 'free',
          ),
          chip('oslo', 'Oslo', () => {
            seek(
              SANTA_STOPS.findIndex((s) => s.name === 'Oslo') /
                (SANTA_STOPS.length - 1),
            );
            focus();
          }),
          chip('year', `${year}`, () => {
            year =
              year === new Date(now()).getUTCFullYear() ? year - 1 : year + 1;
            seek(0);
          }),
        ],
        slider: {
          id: 'santa-timeline',
          // i18n-ignore: NorSaga-specific controls retain the existing English terminology.
          label: 'Christmas flight timeline',
          min: 0,
          max: 1000,
          step: 1,
          value: Math.round(progress * 1000),
          valueText: date.toISOString().slice(5, 16).replace('T', ' ') + ' UTC',
          params: (value) => ({ progress: value }),
        },
        list: {
          items: SANTA_STOPS.map((stop, i) => ({
            id: `city-${i}`,
            label: stop.name,
            params: { city: i },
          })),
        },
        info: `FICTIONAL REPLAY · ${p.current} → ${p.next} · ${p.reached} / ${SANTA_STOPS.length - 1} legs · ${p.delivered.toLocaleString('en-US')} imagined gifts`,
        infoTitle:
          'Original NorSaga Christmas simulation. Positions, deliveries and route are fictional.',
      };
    },
    destroy() {
      layer.disable();
      for (const set of [pathSet, pointSet, modelSet]) set?.dispose();
      pathSet = pointSet = modelSet = null;
      listener = null;
    },
  };
  return layer;
}
