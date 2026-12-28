// Bluetooth link to the ESP32. Needs HTTPS or localhost, in Chrome, or Bluefy on iPhone.
const SERVICE = '6e1d0001-9b1a-4c6e-9d5a-b1ce0a7e0001';
const DATA = '6e1d0002-9b1a-4c6e-9d5a-b1ce0a7e0001';

let device = null;
let channel = null;
let routeQueue = [];
let latest = null;
let busy = false;

export const connected = () => channel !== null;

export async function connect(onChange) {
  if (!navigator.bluetooth) throw new Error('This browser has no Bluetooth. Use Chrome on Android, or the Bluefy app on iPhone.');
  device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
  device.addEventListener('gattserverdisconnected', () => {
    channel = null;
    routeQueue = [];
    latest = null;
    onChange(false);
  }, { once: true });
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(SERVICE);
  channel = await service.getCharacteristic(DATA);
  onChange(true);
}

export function disconnect() {
  device?.gatt.disconnect();
}

// Route pieces go in order; of the state packets only the newest matters.
export async function send(state, route, onFail) {
  if (!channel) return;
  if (route) routeQueue = [...route];
  latest = state;
  if (busy) return;
  busy = true;
  try {
    while (channel && (routeQueue.length || latest)) {
      let packet = routeQueue.shift();
      if (!packet) {
        packet = latest;
        latest = null;
      }
      // Older Web Bluetooth browsers only have writeValue.
      await (channel.writeValueWithResponse ?? channel.writeValue).call(channel, packet);
    }
  } catch (err) {
    console.warn('Not sent', err);
    routeQueue = [];
    onFail?.();
  } finally {
    busy = false;
  }
}
