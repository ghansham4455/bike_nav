// Route geometry: where the rider is, what comes next. No DOM.

// OSRM route object -> track in local metres plus the turns that matter.
export function buildRoute(osrm) {
  const latlngs = osrm.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
  const [lat0, lon0] = latlngs[0];
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110540;
  const toXY = (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky];
  const track = latlngs.map(([lat, lon]) => toXY(lat, lon));
  const cum = [0];
  for (let i = 1; i < track.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(track[i][0] - track[i - 1][0], track[i][1] - track[i - 1][1]));
  }
  const route = {
    latlngs, track, cum, toXY,
    length: cum[cum.length - 1],
    duration: osrm.duration,
    turns: [],
  };

  let from = 0;
  for (const step of osrm.legs.flatMap((l) => l.steps)) {
    const m = step.maneuver;
    const modifier = m.modifier || 'straight';
    const quiet = m.type === 'depart' || m.type === 'new name' || m.type === 'notification'
      || (m.type === 'continue' && modifier === 'straight');
    if (quiet) continue;
    const point = toXY(m.location[1], m.location[0]);
    // Turns come in riding order, so only look forward along the track.
    const hit = nearest(route, point, from, track.length - 1);
    from = hit.seg;
    route.turns.push({ type: m.type, modifier, name: step.name, along: hit.along, point });
  }
  return route;
}

function nearest({ track, cum }, [px, py], first, last) {
  let best = { off: Infinity, seg: first, along: cum[first] };
  for (let i = first; i < last; i++) {
    const [ax, ay] = track[i];
    const dx = track[i + 1][0] - ax;
    const dy = track[i + 1][1] - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const off = Math.hypot(px - ax - dx * t, py - ay - dy * t);
    if (off < best.off) best = { off, seg: i, along: cum[i] + Math.sqrt(len2) * t };
  }
  return best;
}

// Snap a position to the route, preferring the stretch just ahead of the last fix.
export function snap(route, point, lastSeg = 0) {
  const end = route.track.length - 1;
  const near = nearest(route, point, Math.max(0, lastSeg - 3), Math.min(end, lastSeg + 40));
  return near.off <= 40 ? near : nearest(route, point, 0, end);
}

export function pointAt({ track, cum }, along) {
  const a = Math.max(0, Math.min(along, cum[cum.length - 1]));
  let i = 1;
  while (i < cum.length - 1 && cum[i] < a) i++;
  const span = cum[i] - cum[i - 1];
  const t = span ? (a - cum[i - 1]) / span : 0;
  return [
    track[i - 1][0] + (track[i][0] - track[i - 1][0]) * t,
    track[i - 1][1] + (track[i][1] - track[i - 1][1]) * t,
  ];
}

// Direction of travel in radians clockwise from north, taken from the road ahead
// because phone compass and GPS heading jitter at low speed.
export function headingAt(route, along) {
  const start = Math.min(along, route.length - 25);
  const a = pointAt(route, start);
  const b = pointAt(route, start + 25);
  return Math.atan2(b[0] - a[0], b[1] - a[1]);
}

export function progress(route, along) {
  const turn = route.turns.find((t) => t.along > along + 3) || route.turns[route.turns.length - 1];
  return {
    turn,
    toTurn: Math.max(0, turn.along - along),
    remaining: Math.max(0, route.length - along),
  };
}
