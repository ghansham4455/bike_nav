// The packets the phone sends (layout in PLAN.md). Used by the app and by the tests.
import { MODE, TURN } from './device.js';

const CHUNK = 180;
const AHEAD = 1500;   // metres of road sent ahead of the rider
const BEHIND = 100;

const clamp16 = (v) => Math.max(-32768, Math.min(32767, Math.round(v)));

// The ESP32 only holds a stretch of the route, so any trip length fits.
export function routeWindow(route, along, id) {
  const last = route.track.length - 1;
  let i0 = 0;
  while (i0 < last - 1 && route.cum[i0 + 1] <= along - BEHIND) i0++;
  let i1 = i0 + 1;
  while (i1 < last && i1 - i0 < 255 && route.cum[i1] < along + AHEAD) i1++;

  const [ox, oy] = route.track[i0];
  const points = [];
  const cum = [0];
  for (let i = i0; i <= i1; i++) {
    points.push([clamp16(route.track[i][0] - ox), clamp16(route.track[i][1] - oy)]);
    if (i > i0) {
      const [ax, ay] = points[points.length - 2];
      const [bx, by] = points[points.length - 1];
      cum.push(cum[cum.length - 1] + Math.floor(Math.hypot((bx - ax) * 10, (by - ay) * 10)));
    }
  }

  const bytes = new Uint8Array(points.length * 4);
  const view = new DataView(bytes.buffer);
  points.forEach(([x, y], i) => {
    view.setInt16(i * 4, x, true);
    view.setInt16(i * 4 + 2, y, true);
  });
  const count = Math.ceil(bytes.length / CHUNK);
  const packets = Array.from({ length: count }, (_, k) =>
    new Uint8Array([1, id, k, count, ...bytes.subarray(k * CHUNK, (k + 1) * CHUNK)]));

  return { id, i0, i1, cum, packets, isEnd: i1 === last };
}

export function needsNewWindow(route, win, along) {
  if (along < route.cum[win.i0]) return true;
  if (win.isEnd) return false;
  return along - route.cum[win.i0] > 600 || route.cum[win.i1] - along < 400;
}

// Metres along the whole route -> decimetres along the window.
export function windowAlong(route, win, along) {
  if (along >= route.cum[win.i1]) {
    return Math.round(win.cum[win.cum.length - 1] + (along - route.cum[win.i1]) * 10);
  }
  let k = win.i0;
  while (k < win.i1 - 1 && route.cum[k + 1] < along) k++;
  const span = route.cum[k + 1] - route.cum[k];
  const t = span ? (along - route.cum[k]) / span : 0;
  const a = win.cum[k - win.i0];
  return Math.round(a + (win.cum[k - win.i0 + 1] - a) * t);
}

export function turnKind({ type, modifier }) {
  if (type === 'arrive') return TURN.ARRIVE;
  if (type === 'roundabout' || type === 'rotary') return TURN.ROUNDABOUT;
  return {
    right: TURN.RIGHT, 'slight right': TURN.SLIGHT_RIGHT, 'sharp right': TURN.SHARP_RIGHT,
    left: TURN.LEFT, 'slight left': TURN.SLIGHT_LEFT, 'sharp left': TURN.SHARP_LEFT,
    uturn: TURN.UTURN,
  }[modifier] ?? TURN.STRAIGHT;
}

// The OLED font is plain ASCII: drop accents and anything it cannot draw.
export const plainName = (s) => (s || '').normalize('NFD').toUpperCase()
  .replace(/[^ A-Z0-9!%'(),\-./:>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 22);

export function statePacket({
  routeId = 0, mode = MODE.READY, turn = 0, isEnd = false, eta = new Date(), name = '',
  along = 0, turnAt = 0, remaining = 0, total = 0, speed = 0, minutes = 0, noGps = false,
}) {
  const label = plainName(name);
  const out = new Uint8Array(28 + label.length);
  const view = new DataView(out.buffer);
  out.set([2, routeId, mode, turn, (isEnd ? 1 : 0) | (noGps ? 2 : 0), eta.getHours(), eta.getMinutes(), label.length]);
  view.setInt32(8, Math.round(along), true);
  view.setInt32(12, Math.round(turnAt), true);
  view.setUint32(16, Math.max(0, Math.round(remaining)), true);
  view.setUint32(20, Math.max(0, Math.round(total)), true);
  view.setUint16(24, Math.max(0, Math.min(65535, Math.round(speed * 100))), true);
  view.setUint16(26, Math.min(65535, minutes), true);
  for (let i = 0; i < label.length; i++) out[28 + i] = label.charCodeAt(i);
  return out;
}
