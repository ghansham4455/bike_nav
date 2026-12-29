// Plays one whole ride into both the C UI and the preview, and compares every frame.
//   node tools/parity.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// The app's files are ES modules without a package.json, so test a copy that has one.
const work = mkdtempSync(join(tmpdir(), 'bikenav-'));
cpSync(join(root, 'app/js'), work, { recursive: true });
writeFileSync(join(work, 'package.json'), '{"type":"module"}');
const mod = (name) => import(pathToFileURL(join(work, name)));
const { Device, MODE } = await mod('device.js');
const proto = await mod('protocol.js');
const nav = await mod('nav.js');
const demo = (await mod('demo-route.js')).default;

const bin = join(work, 'host');
execFileSync('gcc', ['-O1', '-Wall', '-Wextra', '-Werror', '-fsanitize=address,undefined',
  `-I${join(root, 'firmware/main')}`, join(root, 'tools/host.c'),
  join(root, 'firmware/main/ui.c'), join(root, 'firmware/main/gfx.c'), '-o', bin]);

const device = new Device();
const script = [];
const frames = [];
let now = 0;
const hex = (b) => Buffer.from(b).toString('hex');
const send = (p) => { script.push(`p ${now} ${hex(p)}`); device.packet(p, now); };
const link = (on) => { script.push(`c ${now} ${+on}`); device.connected(on, now); };
const press = (long) => { script.push(`b ${now} ${+long}`); device.button(long, now); };
const run = (ms) => {
  for (const end = now + ms; now < end; now += 33) {
    script.push(`f ${now}`);
    frames.push(hex(device.render(now)));
  }
};

const route = nav.buildRoute(demo);
let win = null;
let id = 0;
const ride = (along, mode = MODE.RIDE, speed = 12, name, noGps = false) => {
  if (!win || proto.needsNewWindow(route, win, along)) {
    win = proto.routeWindow(route, along, ++id);
    win.packets.forEach(send);
  }
  const p = nav.progress(route, along);
  const at = proto.windowAlong(route, win, along);
  send(proto.statePacket({
    routeId: win.id, mode, turn: proto.turnKind(p.turn), isEnd: win.isEnd,
    eta: new Date(2026, 0, 1, 18, 5), name: name ?? p.turn.name, along: at,
    turnAt: at + p.toTurn * 10, remaining: p.remaining, total: route.length, speed, minutes: 7, noGps,
  }));
};

run(2500);                       // splash, waiting
link(true); run(600);            // ready
for (let a = 0; a < route.length - 20; a += 12) {
  ride(a); run(1000);
  if (a === 240) press(false);
  if (a === 360) press(false);
  if (a === 480) { press(false); press(true); }
}
ride(900, MODE.RIDE, 0, 'A VERY LONG ROAD NAME');
ride(route.turns.at(-2).along - 10, MODE.RIDE, 0, 'A VERY LONG ROAD NAME'); run(3000);
ride(800, MODE.RIDE, 0, undefined, true); run(2000);   // GPS lost
ride(600); run(7000);            // phone goes quiet: signal lost
link(false); run(2000); link(true);
ride(700, MODE.OFF_ROUTE); run(2000);
ride(route.length, MODE.ARRIVED); run(2000);
link(false); run(62000);         // forgotten: back to waiting

const out = execFileSync(bin, { input: script.join('\n'), maxBuffer: 1 << 28 }).toString().trim().split('\n');
rmSync(work, { recursive: true, force: true });
const bad = frames.findIndex((f, i) => f !== out[i]);
if (out.length !== frames.length || bad >= 0) {
  console.error(`MISMATCH at frame ${bad} (C ${out.length} frames, preview ${frames.length})`);
  process.exit(1);
}
console.log(`OK: ${frames.length} frames identical in C and preview, ${id} route windows`);
