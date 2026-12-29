// Bluetooth link to the ESP32. Needs HTTPS or localhost, in Chrome, or Bluefy on iPhone.
// A dropped link is rebuilt by itself until the rider presses disconnect.
const SERVICE = '6e1d0001-9b1a-4c6e-9d5a-b1ce0a7e0001';
const DATA = '6e1d0002-9b1a-4c6e-9d5a-b1ce0a7e0001';

let device = null;
let channel = null;
let wanted = false;
let retrying = false;
let report = () => {}; // 'on' | 'retry' | 'off'
let wake = () => {};
let routeQueue = [];
let latest = null;
let busy = false;

export const connected = () => channel !== null;
export const active = () => wanted;
export const retryNow = () => wake();

const sleep = (ms) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  wake = () => { clearTimeout(timer); resolve(); };
});

const within = (ms, promise) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Bluetooth timed out')), ms);
  promise.then(resolve, reject).finally(() => clearTimeout(timer));
});

async function open() {
  const server = await within(10000, device.gatt.connect());
  const service = await within(10000, server.getPrimaryService(SERVICE));
  channel = await within(10000, service.getCharacteristic(DATA));
}

async function retry() {
  if (retrying) return;
  retrying = true;
  report('retry');
  for (let wait = 1000; wanted && !channel; wait = Math.min(wait * 2, 8000)) {
    await sleep(wait);
    if (!wanted) break;
    try {
      await open();
      if (wanted) report('on');
      else device.gatt.disconnect(); // the rider pressed disconnect meanwhile
    } catch {
      device.gatt.disconnect(); // abandon the half-made attempt
    }
  }
  retrying = false;
}

function lost() {
  channel = null;
  routeQueue = [];
  latest = null;
  if (wanted) retry();
  else report('off');
}

export async function connect(onChange) {
  if (!navigator.bluetooth) throw new Error('This browser has no Bluetooth. Use Chrome on Android, or the Bluefy app on iPhone.');
  report = onChange;
  device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
  device.addEventListener('gattserverdisconnected', lost);
  await open();
  wanted = true;
  report('on');
}

export function disconnect() {
  wanted = false;
  wake();
  const wasOpen = device?.gatt.connected;
  device?.gatt.disconnect();
  if (!wasOpen) {
    channel = null;
    report('off');
  }
}

// Route pieces go in order; of the state packets only the newest matters.
export async function send(state, route, onFail) {
  if (!channel) return;
  if (route) routeQueue = [...route];
  latest = state;
  if (busy) return;
  busy = true;
  const link = channel;
  try {
    while (channel && (routeQueue.length || latest)) {
      let packet = routeQueue.shift();
      if (!packet) {
        packet = latest;
        latest = null;
      }
      // Older Web Bluetooth browsers only have writeValue.
      await within(5000, (channel.writeValueWithResponse ?? channel.writeValue).call(channel, packet));
    }
  } catch (err) {
    console.warn('Not sent', err);
    routeQueue = [];
    onFail?.();
    // A stuck write never recovers on the same link, so start a new one.
    if (channel === link) device.gatt.disconnect();
  } finally {
    busy = false;
  }
}
