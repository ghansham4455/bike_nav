import * as ble from './ble.js';
import * as places from './places.js';
import { googleMap, leafletMap, noMap } from './maps.js';
import * as nav from './nav.js';
import * as proto from './protocol.js';
import { Device, MODE, PATHS, TURN, SCREEN_NAMES, distanceParts, paint } from './device.js';
import demoRoute from './demo-route.js';

const $ = (id) => document.getElementById(id);
const DEMO_SPEED = 12; // m/s
const GPS_LOST_MS = 10000;
const GPS_RESTART_MS = 15000;
const REROUTE_WAIT_MS = 15000;
// Kept only in this browser. Never put a key into the code: the site is public.
const KEY_STORE = 'bikenav.googleKey';
const RIDE_STORE = 'bikenav.ride';

const stored = (name) => { try { return localStorage.getItem(name); } catch { return null; } };
const store = (name, value) => {
  try {
    if (value === null) localStorage.removeItem(name);
    else localStorage.setItem(name, value);
  } catch { /* private browsing: nothing to remember */ }
};

const googleKey = stored(KEY_STORE);
const provider = googleKey ? places.google(googleKey) : places.osm;

const ride = {
  route: null, destination: null, vehicle: 'moto', isDemo: false,
  along: 0, speed: 0, fixAt: 0, seg: 0, offRoute: false, offCount: 0,
  ridden: 0, started: 0, win: null, winId: 0, routeDirty: true,
  goodFixAt: 0, watchAt: 0, gpsLost: false, rerouteAfter: 0,
};
let phase = 'idle'; // idle | ready | riding | arrived
let timer = null;
let watchId = null;
let wakeLock = null;

const clock = () => Math.floor(performance.now());
const hhmm = (d) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;

/* ---------- virtual handlebar unit ---------- */

const view = new Device();
let color = '#eaf6ff';
let drawnAt = 0;
function frame(t) {
  requestAnimationFrame(frame);
  if (t - drawnAt < 32) return;
  drawnAt = t;
  const now = clock();
  paint($('oled'), view.render(now), color);
  $('oled').classList.toggle('night', view.night);
  $('screenName').textContent = SCREEN_NAMES[view.screen];
}
requestAnimationFrame(frame);

/* ---------- what gets sent ---------- */

// Between GPS fixes, carry on at the last speed for a moment.
function estimate() {
  const age = Math.max(0, (clock() - ride.fixAt) / 1000);
  const moving = phase === 'riding' && !ride.offRoute && !ride.gpsLost;
  const along = moving ? ride.along + ride.speed * Math.min(age, 3) : ride.along;
  return {
    along: Math.min(along, ride.route.length),
    speed: moving && age < 3 ? ride.speed : 0,
  };
}

const secondsLeft = (along) => ride.route.duration * ((ride.route.length - along) / ride.route.length);

function push() {
  const now = clock();
  const { route } = ride;
  view.connected(ble.connected() || !!route, now);

  let pieces = null;
  let state = proto.statePacket({});
  if (route) {
    const { along, speed } = estimate();
    if (ride.routeDirty || !ride.win || proto.needsNewWindow(route, ride.win, along)) {
      ride.winId = (ride.winId + 1) & 255;
      ride.win = proto.routeWindow(route, along, ride.winId);
      ride.routeDirty = false;
      pieces = ride.win.packets;
    }
    const p = nav.progress(route, along);
    const at = proto.windowAlong(route, ride.win, along);
    const arrived = phase === 'arrived';
    state = proto.statePacket({
      routeId: ride.win.id,
      mode: arrived ? MODE.ARRIVED : ride.offRoute ? MODE.OFF_ROUTE : MODE.RIDE,
      turn: proto.turnKind(p.turn),
      isEnd: ride.win.isEnd,
      eta: new Date(Date.now() + secondsLeft(along) * 1000),
      name: p.turn.name,
      along: at,
      turnAt: at + p.toTurn * 10,
      remaining: p.remaining,
      total: arrived ? ride.ridden + route.length : route.length,
      speed,
      noGps: ride.gpsLost,
      minutes: Math.max(1, Math.round((Date.now() - ride.started) / 60000)),
    });
    showStats(along, speed, p);
  }
  pieces?.forEach((piece) => view.packet(piece, now));
  view.packet(state, now);
  ble.send(state, pieces, () => { ride.routeDirty = true; });
}

/* ---------- panel ---------- */

function setPhase(next) {
  phase = next;
  document.body.dataset.phase = next;
}

function note(text, isError = false) {
  $('note').textContent = text;
  $('note').classList.toggle('error', isError);
}

function turnSvg(kind) {
  if (kind === TURN.ARRIVE) return '<path d="M6 23V2h13l-3 5 3 5H6"/>';
  const mirrorOf = { [TURN.LEFT]: TURN.RIGHT, [TURN.SLIGHT_LEFT]: TURN.SLIGHT_RIGHT, [TURN.SHARP_LEFT]: TURN.SHARP_RIGHT };
  const pts = PATHS[mirrorOf[kind] ?? kind].map(([x, y]) => (kind in mirrorOf ? [24 - x, y] : [x, y]));
  const [tx, ty] = pts.at(-1);
  const [px, py] = pts.at(-2);
  const len = Math.hypot(tx - px, ty - py);
  const [dx, dy] = [(tx - px) / len, (ty - py) / len];
  const head = [[-dx * 6 - dy * 5, -dy * 6 + dx * 5], [0, 0], [-dx * 6 + dy * 5, -dy * 6 - dx * 5]]
    .map(([x, y]) => `${tx + x} ${ty + y}`).join(' L');
  const ring = kind === TURN.ROUNDABOUT ? '<circle cx="12" cy="12" r="6"/><path d="M12 23v-5"/>' : '';
  return `${ring}<path d="M${pts.map((p) => p.join(' ')).join(' L')}"/><path d="M${head}"/>`;
}

let shownTurn = null;
function showStats(along, speed, p) {
  const left = ride.route.length - along;
  const eta = hhmm(new Date(Date.now() + secondsLeft(along) * 1000));
  const kind = proto.turnKind(p.turn);
  if (kind !== shownTurn) {
    shownTurn = kind;
    $('turnIcon').innerHTML = turnSvg(kind);
  }
  $('turnDistance').textContent = distanceParts(Math.round(p.toTurn)).join(' ');
  $('turnRoad').textContent = ride.gpsLost ? 'GPS signal lost. Waiting…'
    : ride.offRoute ? 'Finding a new route…'
    : p.turn.name || (p.turn.type === 'arrive' ? 'Destination' : p.turn.modifier);
  $('speed').textContent = Math.round(speed * 3.6);
  $('left').textContent = (left / 1000).toFixed(1);
  $('eta').textContent = eta;
  $('progress').style.width = `${(along / ride.route.length) * 100}%`;
  $('routeTime').textContent = Math.ceil(ride.route.duration / 60);
  $('routeKm').textContent = (ride.route.length / 1000).toFixed(1);
  $('routeEta').textContent = eta;
}

/* ---------- map ---------- */

let map = noMap;

// The part of the map not covered by the panels.
function insets() {
  // Google's map is sized to stay clear of them, so that its logo is never hidden.
  if (document.body.classList.contains('google')) return { left: 24, top: 90, right: 24, bottom: 24 };
  if (window.innerWidth >= 900) return { left: 452, top: 24, right: 24, bottom: 24 };
  return { left: 24, top: 90, right: 24, bottom: document.querySelector('.sheet').offsetHeight + 16 };
}

function showRoute() {
  map.show(ride.route.latlngs, insets());
}

function followRider(latlng, along) {
  map.follow(latlng, nav.headingAt(ride.route, along), phase === 'riding', insets());
}

// Inverse of the route's local projection.
function toLatLng([x, y]) {
  const [lat0, lon0] = ride.route.latlngs[0];
  const [ux] = ride.route.toXY(lat0, lon0 + 1);
  const [, uy] = ride.route.toXY(lat0 + 1, lon0);
  return [lat0 + y / uy, lon0 + x / ux];
}

/* ---------- riding ---------- */

function setRoute(osrm) {
  ride.route = nav.buildRoute(osrm);
  Object.assign(ride, { along: 0, speed: 0, seg: 0, fixAt: clock(), offRoute: false, offCount: 0, gpsLost: false, win: null, routeDirty: true });
  showRoute();
}

function moveTo(along, speed, latlng) {
  Object.assign(ride, { along, speed, fixAt: clock() });
  followRider(latlng || toLatLng(nav.pointAt(ride.route, along)), along);
  if (ride.route.length - along < 20) arrive();
}

function stopSources() {
  clearInterval(timer);
  timer = null;
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

function tick() {
  if (ride.isDemo && phase === 'riding') {
    moveTo(Math.min(ride.route.length, ride.along + DEMO_SPEED), DEMO_SPEED);
  } else if (phase === 'riding') {
    watchGps();
  }
  push();
}

// Phones sometimes stop reporting positions; asking again usually brings them back.
function watchGps() {
  const now = clock();
  if (now - ride.goodFixAt <= GPS_LOST_MS) return;
  ride.gpsLost = true;
  note('GPS signal lost. Waiting for it to come back…', true);
  if (now - ride.watchAt > GPS_RESTART_MS) startWatch();
}

function startWatch() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  ride.watchAt = clock();
  watchId = navigator.geolocation.watchPosition(onFix, (err) => {
    note(`GPS: ${err.message}`, true);
    if (err.code === err.PERMISSION_DENIED) endRide();
  }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
}

function arrive() {
  stopSources();
  store(RIDE_STORE, null);
  setPhase('arrived');
  const km = ((ride.ridden + ride.route.length) / 1000).toFixed(1);
  const minutes = Math.max(1, Math.round((Date.now() - ride.started) / 60000));
  $('summary').textContent = `${km} km in ${minutes} min`;
  note('');
  push();
}

function startDemo() {
  stopSources();
  ride.isDemo = true;
  setRoute(demoRoute);
  ride.ridden = 0;
  ride.started = Date.now();
  setPhase('riding');
  note('');
  followRider(ride.route.latlngs[0], 0);
  push();
  timer = setInterval(tick, 1000);
}

function startGps() {
  if (!navigator.geolocation) return note('This browser has no GPS access.', true);
  stopSources();
  Object.assign(ride, { ridden: 0, started: Date.now(), fixAt: clock(), goodFixAt: clock(), gpsLost: false, rerouteAfter: 0 });
  // So the ride can be picked up again if the phone closes the page.
  store(RIDE_STORE, JSON.stringify({ destination: ride.destination, vehicle: ride.vehicle, at: Date.now() }));
  setPhase('riding');
  note('');
  keepAwake();
  startWatch();
  push();
  timer = setInterval(tick, 1000);
}

function onFix({ coords }) {
  if (coords.accuracy > 60) return;
  ride.goodFixAt = clock();
  if (ride.gpsLost) {
    ride.gpsLost = false;
    note('');
  }
  if (ride.offRoute) return;
  const point = ride.route.toXY(coords.latitude, coords.longitude);
  const hit = nav.snap(ride.route, point, ride.seg);
  if (hit.off > 40) {
    if (++ride.offCount >= 3 && clock() >= ride.rerouteAfter) reroute(coords);
    return;
  }
  ride.offCount = 0;
  ride.seg = hit.seg;
  const seconds = Math.max(0.5, (clock() - ride.fixAt) / 1000);
  const speed = coords.speed ?? Math.max(0, Math.min(40, (hit.along - ride.along) / seconds));
  moveTo(hit.along, speed);
  if (phase === 'riding') push();
}

async function reroute(coords) {
  Object.assign(ride, { offRoute: true, speed: 0 });
  push();
  try {
    // Hold the warning long enough for the rider to notice it.
    const [osrm] = await Promise.all([
      fetchRoute(coords, ride.destination),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
    if (phase !== 'riding') return;
    ride.ridden += ride.along;
    setRoute(osrm);
    note('');
  } catch (err) {
    // Keep showing the old route and try again later.
    note(err.message, true);
    ride.offRoute = false;
    ride.offCount = 0;
    ride.rerouteAfter = clock() + REROUTE_WAIT_MS;
  }
  push();
}

function endRide() {
  stopSources();
  store(RIDE_STORE, null);
  if (ride.isDemo) return clearRoute();
  Object.assign(ride, { offRoute: false, speed: 0 });
  setPhase('ready');
  note('');
  showRoute();
  push();
}

function clearRoute() {
  stopSources();
  Object.assign(ride, { route: null, destination: null, isDemo: false, win: null });
  map.clear();
  setPhase('idle');
  note('');
  push();
}

async function keepAwake() {
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    // Also reached when the browser has no wake lock at all.
    note('Set your screen to never lock while riding.', true);
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  ble.retryNow();
  if (phase === 'riding' && !ride.isDemo) {
    keepAwake();
    startWatch();
  }
});
window.addEventListener('online', () => { ride.rerouteAfter = 0; });

/* ---------- search and routing ---------- */

const currentPosition = () => new Promise((resolve, reject) => {
  navigator.geolocation.getCurrentPosition(
    (p) => resolve(p.coords),
    () => reject(new Error('Allow location access so the route can start where you are.')),
    { enableHighAccuracy: true, timeout: 15000 },
  );
});

function listResult(place) {
  const button = document.createElement('button');
  button.type = 'button';
  const strong = document.createElement('strong');
  strong.textContent = place.name;
  const small = document.createElement('span');
  small.textContent = place.address;
  button.append(strong, small);
  button.addEventListener('click', () => choose(place));
  $('results').append(button);
}

async function search(event) {
  event.preventDefault();
  const q = $('query').value.trim();
  if (!q) return;
  $('results').replaceChildren();
  const pasted = places.parsePlace(q);
  if (pasted) return choose({ ...pasted, name: 'Pasted location' });
  if (places.isShortLink(q)) {
    return note('Short links cannot be opened here. In Google Maps, press and hold the place, copy the numbers shown, and paste them.', true);
  }
  note('Searching…');
  try {
    const found = await provider.search(q, map.area());
    note(found.length ? '' : 'Nothing found. Add the area or city name.', !found.length);
    found.forEach(listResult);
  } catch (err) {
    note(err.message, true);
  }
}

async function choose(place) {
  $('results').replaceChildren();
  $('query').blur();
  stopSources();
  note('Getting your route…');
  try {
    const destination = { lat: place.lat, lon: place.lon };
    const osrm = await fetchRoute(await currentPosition(), destination);
    Object.assign(ride, { destination, isDemo: false });
    $('destName').textContent = place.name;
    $('resume').hidden = true;
    setPhase('ready');
    setRoute(osrm);
    // Google asks apps to show this for two-wheeler and bicycle routes.
    const beta = provider.name === 'Google Maps' ? 'Two-wheeler and bicycle routes are in beta. Watch the road. ' : '';
    note(beta + (osrm.warnings || []).join(' '));
    push();
  } catch (err) {
    note(err.message, true);
  }
}

const fetchRoute = (from, to) => provider.route(from, to, ride.vehicle);

/* ---------- controls ---------- */

$('search').addEventListener('submit', search);
$('demo').addEventListener('click', startDemo);
$('start').addEventListener('click', startGps);
$('stop').addEventListener('click', endRide);
$('clear').addEventListener('click', clearRoute);
$('done').addEventListener('click', clearRoute);
$('handle').addEventListener('click', () => document.querySelector('.sheet').classList.toggle('small'));

$('resume').addEventListener('click', () => {
  const last = JSON.parse(stored(RIDE_STORE));
  ride.vehicle = last.vehicle;
  choose({ ...last.destination, name: 'Your last ride' });
});

$('keySave').addEventListener('click', () => {
  const key = $('key').value.trim();
  if (!key) return note('Paste your Google Maps key first.', true);
  store(KEY_STORE, key);
  location.reload();
});
$('keyRemove').addEventListener('click', () => {
  store(KEY_STORE, null);
  location.reload();
});

$('mode').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  ride.vehicle = button.dataset.value;
  for (const b of $('mode').children) b.setAttribute('aria-pressed', String(b === button));
});

for (const swatch of document.querySelectorAll('.swatches button')) {
  swatch.addEventListener('click', () => {
    color = swatch.dataset.color;
    for (const b of document.querySelectorAll('.swatches button')) b.setAttribute('aria-pressed', String(b === swatch));
  });
}

// The orange button on the preview behaves like the BOOT button on the board.
let held = null;
$('boot').addEventListener('pointerdown', () => {
  held = setTimeout(() => { held = null; view.button(true, clock()); }, 700);
});
$('boot').addEventListener('pointerup', () => {
  if (held === null) return;
  clearTimeout(held);
  held = null;
  view.button(false, clock());
});

$('connect').addEventListener('click', async () => {
  if (ble.active()) return ble.disconnect();
  try {
    await ble.connect((status) => {
      $('connect').classList.toggle('on', status === 'on');
      $('connect').classList.toggle('retry', status === 'retry');
      $('connectLabel').textContent = { on: 'Connected', retry: 'Reconnecting…', off: 'Connect' }[status];
      ride.routeDirty = true;
      push();
    });
  } catch (err) {
    if (err.name !== 'NotFoundError') note(err.message, true);
  }
});

/* ---------- start-up ---------- */

async function startMap() {
  if (!googleKey) {
    map = leafletMap($('map'));
    return;
  }
  document.body.classList.add('google');
  $('provider').textContent = 'Google Maps';
  $('key').placeholder = 'A key is saved. Paste to replace it.';
  // Keep the map, and so Google's logo, clear of the panel on a phone.
  new ResizeObserver(() => {
    document.body.style.setProperty('--sheet', `${document.querySelector('.sheet').offsetHeight}px`);
  }).observe(document.querySelector('.sheet'));
  try {
    map = await googleMap($('map'), googleKey, () => note('Google rejected the key. Check it under Search and maps.', true));
    if (ride.route) showRoute();
  } catch (err) {
    note(err.message, true);
  }
}

function offerResume() {
  try {
    const last = JSON.parse(stored(RIDE_STORE));
    $('resume').hidden = !(last && Date.now() - last.at < 6 * 3600 * 1000);
  } catch {
    store(RIDE_STORE, null);
  }
}

startMap();
offerResume();

// Keep talking when parked, so the handlebar unit knows the phone is still there.
setInterval(() => { if (!timer) push(); }, 1000);
push();
