// A virtual handlebar unit: same logic as firmware/main/ui.c, fed with the same packets.
import * as g from './gfx.js';

const { BLACK, WHITE, INVERT, div } = g;
const SPLASH_MS = 1800;
const LOST_MS = 5000;
const FORGET_MS = 60000;
const SLIDE_MS = 240;
const TURN_NOW_M = 40;
const MAX_POINTS = 256;

const SCR = { SPLASH: 0, WAITING: 1, READY: 2, RIDE: 3, TURN: 4, OFF: 5, ARRIVED: 6 };
export const SCREEN_NAMES = ['Starting up', 'Waiting for phone', 'Connected', 'Ride', 'Turn now', 'Off route', 'Arrived'];
export const MODE = { READY: 0, RIDE: 1, OFF_ROUTE: 2, ARRIVED: 3 };
export const TURN = {
  STRAIGHT: 0, RIGHT: 1, SLIGHT_RIGHT: 2, SHARP_RIGHT: 3, LEFT: 4,
  SLIGHT_LEFT: 5, SHARP_LEFT: 6, UTURN: 7, ROUNDABOUT: 8, ARRIVE: 9,
};

// Arrow paths in a 24x24 box; the last point is the tip.
export const PATHS = {
  [TURN.STRAIGHT]: [[12, 23], [12, 1]],
  [TURN.RIGHT]: [[6, 23], [6, 9], [22, 9]],
  [TURN.SLIGHT_RIGHT]: [[7, 23], [7, 14], [19, 2]],
  [TURN.SHARP_RIGHT]: [[6, 23], [6, 6], [20, 20]],
  [TURN.UTURN]: [[5, 23], [5, 6], [9, 3], [14, 3], [18, 6], [18, 21]],
  [TURN.ROUNDABOUT]: [[12, 6], [12, 0]],
};

const MAP_X = 45;
const MAP_H = 53;
const RIDER_X = 86;
const RIDER_Y = 40;

function flagIcon(x, y, size) {
  const cell = div(size, 6);
  g.rect(x + div(size, 8), y, 2, size, WHITE);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 3; j++) {
      if ((i + j) % 2 === 0) g.rect(x + div(size, 8) + 2 + i * cell, y + 1 + j * cell, cell, cell, WHITE);
    }
  }
}

function arrow(x, y, size, turn) {
  if (turn === TURN.ARRIVE) { flagIcon(x + div(size, 12), y + 1, size - 2); return; }
  let mirror = false;
  let kind = turn;
  if (turn === TURN.LEFT) { kind = TURN.RIGHT; mirror = true; }
  else if (turn === TURN.SLIGHT_LEFT) { kind = TURN.SLIGHT_RIGHT; mirror = true; }
  else if (turn === TURN.SHARP_LEFT) { kind = TURN.SHARP_RIGHT; mirror = true; }
  else if (turn > TURN.ARRIVE) kind = TURN.STRAIGHT;
  const width = div(size, 6) < 3 ? 3 : div(size, 6);

  if (kind === TURN.ROUNDABOUT) {
    const r = div(size * 6, 24);
    for (let i = 0; i < 3; i++) g.ring(x + div(size, 2), y + div(size, 2), r + i, WHITE);
    g.line(x + div(size, 2), y + div(size * 23, 24), x + div(size, 2), y + div(size * 19, 24), width, WHITE);
  }

  const path = PATHS[kind];
  const sx = path.map(([ux]) => x + div((mirror ? 24 - ux : ux) * size, 24));
  const sy = path.map(([, uy]) => y + div(uy * size, 24));
  const n = path.length;
  const tx = sx[n - 1];
  const ty = sy[n - 1];
  const dx = tx - sx[n - 2];
  const dy = ty - sy[n - 2];
  const len = g.isqrt(dx * dx + dy * dy);
  if (len === 0) return;
  const head = div(size * 8, 24);
  const half = div(size * 7, 24);
  const bx = tx - div(dx * head, len);
  const by = ty - div(dy * head, len);
  for (let i = 0; i + 2 < n; i++) g.line(sx[i], sy[i], sx[i + 1], sy[i + 1], width, WHITE);
  g.line(sx[n - 2], sy[n - 2], bx, by, width, WHITE);
  g.tri(tx, ty, bx - div(dy * half, len), by + div(dx * half, len), bx + div(dy * half, len), by - div(dx * half, len), WHITE);
}

// Short enough to print large: [number, unit].
export function distanceParts(m) {
  if (m >= 9950) return [String(div(m + 500, 1000) % 1000), 'km'];
  if (m >= 1000) {
    const tenth = div(m + 50, 100);
    return [`${div(tenth, 10)}.${tenth % 10}`, 'km'];
  }
  if (m >= 100) return [String(div(m + 5, 10) * 10), 'm'];
  return [String(div(m + 2, 5) * 5), 'm'];
}

function logo(cx, cy, size) {
  const w = div(size * 3, 4);
  g.tri(cx, cy - size, cx - w, cy + w, cx, cy + div(size, 4), WHITE);
  g.tri(cx, cy - size, cx + w, cy + w, cx, cy + div(size, 4), WHITE);
}

export class Device {
  px = new Int32Array(MAX_POINTS);
  py = new Int32Array(MAX_POINTS);
  cum = new Int32Array(MAX_POINTS);
  points = 0;
  routeId = 0;
  stage = new Uint8Array(MAX_POINTS * 4);
  stageLen = 0;
  stageNext = 0;
  stageId = 0;
  st = { valid: false, routeId: 0, mode: 0, turn: 0, flags: 0, etaH: 0, etaM: 0, name: '', along: 0, turnAt: 0, remaining: 0, total: 0, rx: 0, speed: 0, minutes: 0 };
  linked = false;
  unlinkedAt = 0;
  zoom = 0;
  night = false;
  toastUntil = 0;
  toast = '';
  shownAlong = 0;
  heading16 = 0;
  scale16 = 640;
  lastFrame = 0;
  screen = SCR.SPLASH;
  screenSince = 0;
  slideSince = 0;
  sliding = false;
  lastOut = new Uint8Array(1024);
  slideFrom = new Uint8Array(1024);
  out = new Uint8Array(1024);

  /* ---------- input ---------- */

  loadRoute() {
    const n = div(this.stageLen, 4);
    if (n < 2) return;
    const view = new DataView(this.stage.buffer);
    for (let i = 0; i < n; i++) {
      this.px[i] = view.getInt16(i * 4, true) * 10;
      this.py[i] = view.getInt16(i * 4 + 2, true) * 10;
      if (i) {
        const dx = this.px[i] - this.px[i - 1];
        const dy = this.py[i] - this.py[i - 1];
        this.cum[i] = this.cum[i - 1] + g.isqrt(dx * dx + dy * dy);
      }
    }
    this.points = n;
    this.routeId = this.stageId;
  }

  routePacket(d) {
    if (d.length < 4) return;
    const chunk = d[2];
    const size = d.length - 4;
    if (chunk === 0) { this.stageLen = 0; this.stageNext = 0; this.stageId = d[1]; }
    if (d[1] !== this.stageId || chunk !== this.stageNext || this.stageLen + size > this.stage.length) return;
    this.stage.set(d.subarray(4), this.stageLen);
    this.stageLen += size;
    this.stageNext++;
    if (this.stageNext === d[3]) this.loadRoute();
  }

  statePacket(d, now) {
    if (d.length < 28 || d.length < 28 + d[7]) return;
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    const st = this.st;
    const jumped = !st.valid || st.routeId !== d[1];
    const name = String.fromCharCode(...d.subarray(28, 28 + Math.min(d[7], 22))).split('\0')[0];
    Object.assign(st, {
      valid: true, routeId: d[1], mode: d[2], turn: d[3], flags: d[4], etaH: d[5], etaM: d[6], name,
      along: v.getInt32(8, true), turnAt: v.getInt32(12, true), remaining: v.getUint32(16, true),
      total: v.getUint32(20, true), speed: v.getUint16(24, true), minutes: v.getUint16(26, true), rx: now,
    });
    if (jumped || Math.abs(st.along - this.shownAlong) > 1000) {
      this.shownAlong = st.along;
      this.heading16 = -1;
    }
  }

  packet(data, now) {
    if (data[0] === 1) this.routePacket(data);
    else if (data[0] === 2) this.statePacket(data, now);
  }

  connected(on, now) {
    if (this.linked && !on) this.unlinkedAt = now;
    this.linked = on;
  }

  button(long, now) {
    if (long) {
      this.night = !this.night;
      this.toast = this.night ? 'NIGHT MODE' : 'DAY MODE';
    } else {
      this.zoom = (this.zoom + 1) % 3;
      this.toast = ['ZOOM AUTO', 'ZOOM NEAR', 'ZOOM FAR'][this.zoom];
    }
    this.toastUntil = now + 1200;
  }

  contrast(now) {
    if (this.screen === SCR.WAITING && now - this.screenSince > FORGET_MS) return 0x08;
    return this.night ? 0x10 : 0xcf;
  }

  toTurn() {
    const d = div(this.st.turnAt - this.shownAlong, 10);
    return d > 0 ? d : 0;
  }

  remaining() {
    const left = this.st.remaining - div(this.shownAlong - this.st.along, 10);
    return left > 0 ? left : 0;
  }

  /* ---------- map ---------- */

  atDistance(along) {
    const { px, py, cum, points } = this;
    if (along < 0) along = 0;
    if (along > cum[points - 1]) along = cum[points - 1];
    let i = 1;
    while (i < points - 1 && cum[i] < along) i++;
    const span = cum[i] - cum[i - 1];
    const t = along - cum[i - 1];
    return [
      px[i - 1] + (span ? div((px[i] - px[i - 1]) * t, span) : 0),
      py[i - 1] + (span ? div((py[i] - py[i - 1]) * t, span) : 0),
    ];
  }

  toScreen(x, y) {
    const dx = x - this.hereX;
    const dy = y - this.hereY;
    const right = Math.floor((dx * this.cosH - dy * this.sinH) / 16384);
    const up = Math.floor((dx * this.sinH + dy * this.cosH) / 16384);
    return [RIDER_X + div(right * 16, this.scale16), RIDER_Y - div(up * 16, this.scale16)];
  }

  grid() {
    const step = this.scale16 >= 960 ? 1000 : 500;
    const reach = div(100 * this.scale16, 16);
    const gx0 = div(this.hereX - reach, step) * step;
    const gy0 = div(this.hereY - reach, step) * step;
    for (let gx = gx0; gx <= this.hereX + reach; gx += step) {
      for (let gy = gy0; gy <= this.hereY + reach; gy += step) g.px(...this.toScreen(gx, gy), WHITE);
    }
  }

  map(now) {
    const { st, points, cum, px, py } = this;
    if (points < 2 || st.routeId !== this.routeId) {
      g.center(RIDER_X, 24, 'LOADING MAP', 1, WHITE);
      return;
    }
    [this.hereX, this.hereY] = this.atDistance(this.shownAlong);
    const angle = this.heading16 >> 4;
    this.sinH = g.sin(angle);
    this.cosH = g.cos(angle);

    g.clip(MAP_X, 0, g.W - MAP_X, MAP_H);
    this.grid();

    let ahead = 1;
    while (ahead < points && cum[ahead] <= this.shownAlong) ahead++;

    let [ax, ay] = this.toScreen(px[0], py[0]);
    let bx;
    let by;
    let run = { n: 0 };
    for (let i = 1; i < ahead && i < points; i++, ax = bx, ay = by) {
      [bx, by] = this.toScreen(px[i], py[i]);
      g.dots(ax, ay, bx, by, 4, 1, WHITE, run);
    }
    if (ahead < points) {
      g.dots(ax, ay, RIDER_X, RIDER_Y, 4, 1, WHITE, run);
      ax = RIDER_X;
      ay = RIDER_Y;
      for (let i = ahead; i < points; i++, ax = bx, ay = by) {
        [bx, by] = this.toScreen(px[i], py[i]);
        g.line(ax, ay, bx, by, 5, WHITE);
      }
      ax = RIDER_X;
      ay = RIDER_Y;
      run = { n: 9 - (div(now, 70) % 9) };
      for (let i = ahead; i < points; i++, ax = bx, ay = by) {
        [bx, by] = this.toScreen(px[i], py[i]);
        g.dots(ax, ay, bx, by, 9, 1, BLACK, run);
      }
    }

    if (st.turn !== TURN.ARRIVE && st.turnAt >= this.shownAlong && st.turnAt <= cum[points - 1]) {
      const [sx, sy] = this.toScreen(...this.atDistance(st.turnAt));
      g.disc(sx, sy, 4, WHITE);
      g.disc(sx, sy, 2, BLACK);
      g.ring(sx, sy, 6 + (div(now, 160) % 4), WHITE);
    }
    if (st.flags & 1) {
      const [sx, sy] = this.toScreen(px[points - 1], py[points - 1]);
      g.disc(sx, sy, 2, WHITE);
      flagIcon(sx - 1, sy - 13, 13);
    }

    g.tri(RIDER_X, RIDER_Y - 9, RIDER_X - 8, RIDER_Y + 8, RIDER_X, RIDER_Y + 4, BLACK);
    g.tri(RIDER_X, RIDER_Y - 9, RIDER_X + 8, RIDER_Y + 8, RIDER_X, RIDER_Y + 4, BLACK);
    g.tri(RIDER_X, RIDER_Y - 6, RIDER_X - 5, RIDER_Y + 5, RIDER_X, RIDER_Y + 2, WHITE);
    g.tri(RIDER_X, RIDER_Y - 6, RIDER_X + 5, RIDER_Y + 5, RIDER_X, RIDER_Y + 2, WHITE);

    g.disc(120, 7, 7, BLACK);
    g.ring(120, 7, 6, WHITE);
    const nx = 120 - ((this.sinH * 5) >> 14);
    const ny = 7 - ((this.cosH * 5) >> 14);
    const wx = (this.cosH * 2) >> 14;
    const wy = (-this.sinH * 2) >> 14;
    g.tri(nx, ny, 120 + wx, 7 + wy, 120 - wx, 7 - wy, WHITE);
    g.unclip();
  }

  /* ---------- screens ---------- */

  drawRide(now) {
    const { st } = this;
    this.map(now);
    arrow(10, 0, 23, st.turn);
    let [num, unit] = distanceParts(this.toTurn());
    g.big(22 - div(g.bigW(num, 1), 2), 26, num, 1, WHITE);
    g.center(22, 45, unit, 1, WHITE);
    for (let y = 0; y < MAP_H; y += 2) g.px(44, y, WHITE);

    const left = this.remaining();
    const done = st.total > left ? div((st.total - left) * 128, st.total) : 0;
    for (let x = 0; x < 128; x += 3) g.px(x, 54, WHITE);
    g.rect(0, 53, done, 3, WHITE);

    [num, unit] = distanceParts(left);
    g.text(0, 57, `${num}${unit}`, 1, WHITE);
    g.center(64, 57, `${div(st.speed * 36 + 500, 1000)}km/h`, 1, WHITE);
    const eta = `${st.etaH % 24}:${String(st.etaM % 60).padStart(2, '0')}`;
    g.text(128 - g.textW(eta, 1), 57, eta, 1, WHITE);
  }

  drawTurn(now, age) {
    const m = this.toTurn();
    let bob = div(now, 120) % 4;
    if (bob === 3) bob = 1;
    arrow(3, 2 + bob, 44, this.st.turn);

    const [num] = distanceParts(m);
    g.big(90 - div(g.bigW(num, 2), 2), 1, num, 2, WHITE);
    g.center(90, 37, 'METRES', 1, WHITE);

    const fill = m < TURN_NOW_M ? div((TURN_NOW_M - m) * 128, TURN_NOW_M) : 0;
    g.rect(0, 48, fill, 2, WHITE);

    g.rect(0, 52, 128, 12, WHITE);
    const name = this.st.name || 'TURN NOW';
    const w = g.textW(name, 1);
    if (w <= 124) {
      g.center(64, 54, name, 1, BLACK);
    } else {
      const off = div(age, 40) % (w + 32);
      g.text(2 - off, 54, name, 1, BLACK);
      g.text(2 - off + w + 32, 54, name, 1, BLACK);
    }
    if (age < 900 && div(age, 150) % 2 === 1) g.rect(0, 0, 128, 64, INVERT);
  }

  drawOff(now) {
    let grow = div(now, 150) % 6;
    if (grow > 3) grow = 6 - grow;
    g.tri(64, 3 - grow, 42 - grow, 37, 86 + grow, 37, WHITE);
    g.rect(62, 13, 5, 13, BLACK);
    g.rect(62, 29, 5, 5, BLACK);
    g.center(64, 42, 'OFF ROUTE', 1, WHITE);
    g.text(31, 54, `REROUTING${'.'.repeat(div(now, 300) % 4)}`, 1, WHITE);
  }

  drawArrived(now) {
    g.rect(5, 4, 2, 44, WHITE);
    for (let i = 0; i < 30; i++) {
      const wave = div(div(g.sin(i * 40 - (now % 100000)) * 3, 16384) * i, 30);
      for (let j = 0; j < 20; j++) {
        if ((div(i, 5) + div(j, 5)) % 2 === 0 || j === 0 || j === 19 || i === 29) g.px(7 + i, 6 + j + wave, WHITE);
      }
    }
    g.text(44, 3, 'ARRIVED', 2, WHITE);
    const [num, unit] = distanceParts(this.st.total);
    g.big(44, 23, num, 1, WHITE);
    g.text(47 + g.bigW(num, 1), 32, unit, 1, WHITE);
    g.text(44, 42, `${this.st.minutes} MIN`, 1, WHITE);
    g.rect(0, 52, 128, 12, WHITE);
    g.center(64, 54, 'RIDE SAFE', 1, BLACK);
  }

  drawSplash(now) {
    const t = now < 600 ? now : 600;
    const left = 600 - t;
    logo(64, 18 + div(left * left, 7200), 14);
    if (now > 500) {
      const w = div((now - 500) * 128, 500);
      g.clip(0, 36, w > 128 ? 128 : w, 28);
      g.center(64, 38, 'BIKENAV', 2, WHITE);
      g.center(64, 55, 'RIDE SMART', 1, WHITE);
      g.unclip();
    }
  }

  drawWaiting(now) {
    g.clip(0, 0, 128, 33);
    for (let k = 0; k < 3; k++) {
      let r = (div(now, 50) % 36) + k * 12;
      if (r >= 36) r -= 36;
      if (r > 10) g.ring(64, 16, r, WHITE);
    }
    g.disc(64, 16, 10, BLACK);
    g.line(64, 8, 64, 24, 1, WHITE);
    g.line(64, 8, 68, 12, 1, WHITE);
    g.line(68, 12, 60, 20, 1, WHITE);
    g.line(64, 24, 68, 20, 1, WHITE);
    g.line(68, 20, 60, 12, 1, WHITE);
    g.unclip();
    g.center(64, 36, 'BIKENAV', 2, WHITE);
    g.center(64, 55, 'OPEN APP TO CONNECT', 1, WHITE);
  }

  drawReady(now) {
    let bob = div(now, 200) % 6;
    if (bob > 3) bob = 6 - bob;
    logo(64, 14 + bob, 11);
    g.center(64, 33, 'CONNECTED', 2, WHITE);
    g.center(64, 54, 'PICK A ROUTE', 1, WHITE);
  }

  /* ---------- frame ---------- */

  pickScreen(now) {
    if (now < SPLASH_MS) return SCR.SPLASH;
    const { st } = this;
    const idle = !st.valid || st.mode === MODE.READY;
    if (!this.linked && (idle || now - this.unlinkedAt > FORGET_MS)) return SCR.WAITING;
    if (idle) return SCR.READY;
    if (st.mode === MODE.OFF_ROUTE) return SCR.OFF;
    if (st.mode === MODE.ARRIVED) return SCR.ARRIVED;
    if (this.toTurn() <= TURN_NOW_M && st.turn !== TURN.ARRIVE) return SCR.TURN;
    return SCR.RIDE;
  }

  animate(now) {
    let dt = now - this.lastFrame;
    this.lastFrame = now;
    if (dt > 250) dt = 250;
    const { st, cum } = this;
    if (!st.valid) return;
    const ease = (value, target, alpha) => value + div((target - value) * alpha, 256);

    let age = now - st.rx;
    if (age > 3000) age = 3000;
    let target = st.along + div(st.speed * age, 10000);
    const mapped = this.points >= 2 && st.routeId === this.routeId;
    if (mapped && target > cum[this.points - 1]) target = cum[this.points - 1];
    this.shownAlong = ease(this.shownAlong, target, div(dt * 256, 300));

    if (mapped) {
      const end = cum[this.points - 1];
      const from = this.shownAlong > end - 250 ? end - 250 : this.shownAlong;
      const [ax, ay] = this.atDistance(from);
      const [bx, by] = this.atDistance(from + 250);
      const want = g.heading(bx - ax, by - ay) * 16;
      if (this.heading16 < 0) {
        this.heading16 = want;
      } else {
        const diff = ((want - this.heading16 + 8192) & 16383) - 8192;
        this.heading16 = (this.heading16 + div(diff * dt, 350)) & 16383;
      }
    }

    const want = this.zoom === 1 ? 320 : this.zoom === 2 ? 1280 : this.toTurn() < 140 ? 320 : 640;
    this.scale16 = ease(this.scale16, want, div(dt * 256, 500));
  }

  render(now) {
    this.animate(now);
    const next = this.pickScreen(now);
    if (next !== this.screen) {
      this.sliding = this.screen !== SCR.SPLASH;
      this.slideFrom.set(this.lastOut);
      this.slideSince = now;
      this.screenSince = now;
      this.screen = next;
    }

    g.clear();
    const age = now - this.screenSince;
    switch (this.screen) {
      case SCR.SPLASH: this.drawSplash(now); break;
      case SCR.WAITING: this.drawWaiting(now); break;
      case SCR.READY: this.drawReady(now); break;
      case SCR.RIDE: this.drawRide(now); break;
      case SCR.TURN: this.drawTurn(now, age); break;
      case SCR.OFF: this.drawOff(now); break;
      default: this.drawArrived(now); break;
    }

    const lost = !this.linked || now - this.st.rx > LOST_MS;
    if (this.screen >= SCR.RIDE && this.screen !== SCR.ARRIVED && (lost || (this.st.flags & 2))) {
      const cx = this.screen === SCR.RIDE ? RIDER_X : 64;
      g.rect(cx - 37, 17, 74, 17, BLACK);
      g.rect(cx - 36, 18, 72, 15, WHITE);
      if (div(now, 500) % 2) g.rect(cx - 35, 19, 70, 13, BLACK);
      g.center(cx, 22, lost ? 'SIGNAL LOST' : 'GPS LOST', 1, INVERT);
    }
    if (now < this.toastUntil) {
      const w = g.textW(this.toast, 1) + 10;
      g.rect(64 - div(w, 2) - 1, 1, w + 2, 13, BLACK);
      g.rect(64 - div(w, 2), 2, w, 11, WHITE);
      g.center(64, 4, this.toast, 1, BLACK);
    }

    this.out.set(g.fb);
    if (this.sliding) {
      const t = now - this.slideSince;
      if (t >= SLIDE_MS) {
        this.sliding = false;
      } else {
        const rest = SLIDE_MS - t;
        const shift = 128 - div(rest * rest * 128, SLIDE_MS * SLIDE_MS);
        for (let page = 0; page < 8; page++) {
          for (let x = 0; x < 128; x++) {
            this.out[page * 128 + x] = x < 128 - shift
              ? this.slideFrom[page * 128 + x + shift]
              : g.fb[page * 128 + x - (128 - shift)];
          }
        }
      }
    }
    this.lastOut.set(this.out);
    return this.out;
  }
}

// Draw a frame onto a canvas as separate lit dots, like the real panel.
const backgrounds = new WeakMap();
export function paint(canvas, frame, color = '#eaf6ff') {
  const ctx = canvas.getContext('2d');
  const s = canvas.width / g.W;
  let back = backgrounds.get(canvas);
  if (!back) {
    back = document.createElement('canvas');
    back.width = canvas.width;
    back.height = canvas.height;
    const b = back.getContext('2d');
    b.fillStyle = '#020305';
    b.fillRect(0, 0, back.width, back.height);
    b.fillStyle = '#0a0d12';
    for (let y = 0; y < g.H; y++) for (let x = 0; x < g.W; x++) b.fillRect(x * s, y * s, s - 1, s - 1);
    backgrounds.set(canvas, back);
  }
  ctx.drawImage(back, 0, 0);
  ctx.fillStyle = color;
  for (let y = 0; y < g.H; y++) {
    for (let x = 0; x < g.W; x++) {
      if ((frame[x + (y >> 3) * g.W] >> (y & 7)) & 1) ctx.fillRect(x * s, y * s, s - 1, s - 1);
    }
  }
}
