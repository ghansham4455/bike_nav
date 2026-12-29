// Finding places and routes. OpenStreetMap needs no key; Google needs the rider's own key.

const OSRM = {
  moto: 'https://routing.openstreetmap.de/routed-car/route/v1/driving/',
  cycle: 'https://routing.openstreetmap.de/routed-bike/route/v1/driving/',
};

async function getJson(url, options = {}) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 12000);
  let res;
  try {
    res = await fetch(url, { ...options, signal: abort.signal });
  } catch {
    throw new Error('No internet. Try again when you have signal.');
  } finally {
    clearTimeout(timer);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error?.message || `Map server error ${res.status}. Try again in a moment.`);
  return body;
}

// Coordinates, or a full Google Maps address-bar link, pasted into the search box.
export function parsePlace(text) {
  const number = '(-?\\d{1,3}(?:\\.\\d+)?)';
  const forms = [
    new RegExp(`!3d${number}!4d${number}`), // the pinned place inside a link
    new RegExp(`[?&](?:q|query|destination|daddr)=${number}(?:,|%2C)\\s*${number}`, 'i'),
    new RegExp(`@${number},${number}`), // the map centre inside a link
    /^\s*(-?\d{1,2}\.\d{3,})\s*[, ]\s*(-?\d{1,3}\.\d{3,})\s*$/, // copied coordinates
  ];
  for (const form of forms) {
    const hit = text.match(form);
    if (hit && Math.abs(hit[1]) <= 90 && Math.abs(hit[2]) <= 180) return { lat: Number(hit[1]), lon: Number(hit[2]) };
  }
  return null;
}

// The phone's "Share" button gives a short link, which a web page is not allowed to open.
export const isShortLink = (text) => /maps\.app\.goo\.gl|goo\.gl\/maps/.test(text);

export const osm = {
  name: 'OpenStreetMap',

  async search(q, area) {
    const box = area ? `&viewbox=${area.west},${area.south},${area.east},${area.north}` : '';
    const places = await getJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5${box}&q=${encodeURIComponent(q)}`);
    return places.map((p) => {
      const [name, ...rest] = p.display_name.split(', ');
      return { name, address: rest.join(', '), lat: Number(p.lat), lon: Number(p.lon) };
    });
  },

  async route(from, to, vehicle) {
    const path = `${from.longitude},${from.latitude};${to.lon},${to.lat}`;
    const data = await getJson(`${OSRM[vehicle]}${path}?overview=full&geometries=geojson&steps=true`);
    if (data.code !== 'Ok') throw new Error('No route found.');
    return data.routes[0];
  },
};

const MANEUVERS = {
  TURN_LEFT: ['turn', 'left'], TURN_RIGHT: ['turn', 'right'],
  TURN_SLIGHT_LEFT: ['turn', 'slight left'], TURN_SLIGHT_RIGHT: ['turn', 'slight right'],
  TURN_SHARP_LEFT: ['turn', 'sharp left'], TURN_SHARP_RIGHT: ['turn', 'sharp right'],
  UTURN_LEFT: ['turn', 'uturn'], UTURN_RIGHT: ['turn', 'uturn'],
  RAMP_LEFT: ['off ramp', 'slight left'], RAMP_RIGHT: ['off ramp', 'slight right'],
  FORK_LEFT: ['fork', 'slight left'], FORK_RIGHT: ['fork', 'slight right'],
  ROUNDABOUT_LEFT: ['roundabout', 'left'], ROUNDABOUT_RIGHT: ['roundabout', 'right'],
};

// Google's route in the shape the rest of the app already reads.
export function fromGoogle(route) {
  const coordinates = route.polyline.geoJsonLinestring.coordinates;
  const steps = [];
  for (const step of route.legs.flatMap((leg) => leg.steps || [])) {
    const info = step.navigationInstruction;
    const known = MANEUVERS[info?.maneuver];
    if (!known || !step.startLocation) continue; // straight on, merges and the like
    const road = info.instructions?.split('\n')[0].match(/\b(?:onto|on to|on)\s+(.+)$/i);
    const { latitude, longitude } = step.startLocation.latLng;
    steps.push({ name: road?.[1] || '', maneuver: { type: known[0], modifier: known[1], location: [longitude, latitude] } });
  }
  steps.push({ name: '', maneuver: { type: 'arrive', location: coordinates.at(-1) } });
  return {
    geometry: { coordinates },
    duration: parseFloat(route.duration),
    legs: [{ steps }],
    warnings: route.warnings || [],
  };
}

export function google(key) {
  const post = (url, fields, body) => getJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': fields },
    body: JSON.stringify(body),
  });
  const point = (latitude, longitude) => ({ location: { latLng: { latitude, longitude } } });

  return {
    name: 'Google Maps',

    async search(q, area) {
      const body = { textQuery: q, pageSize: 5 };
      if (area) {
        body.locationBias = { rectangle: {
          low: { latitude: area.south, longitude: area.west },
          high: { latitude: area.north, longitude: area.east },
        } };
      }
      const data = await post('https://places.googleapis.com/v1/places:searchText',
        'places.displayName,places.formattedAddress,places.location', body);
      return (data.places || []).map((p) => ({
        name: p.displayName.text,
        address: p.formattedAddress,
        lat: p.location.latitude,
        lon: p.location.longitude,
      }));
    },

    async route(from, to, vehicle) {
      const data = await post('https://routes.googleapis.com/directions/v2:computeRoutes',
        'routes.duration,routes.polyline.geoJsonLinestring,routes.legs.steps.navigationInstruction,routes.legs.steps.startLocation,routes.warnings',
        {
          origin: point(from.latitude, from.longitude),
          destination: point(to.lat, to.lon),
          travelMode: vehicle === 'moto' ? 'TWO_WHEELER' : 'BICYCLE',
          polylineEncoding: 'GEO_JSON_LINESTRING',
          polylineQuality: 'HIGH_QUALITY',
          languageCode: 'en',
        });
      if (!data.routes?.length) throw new Error('No route found.');
      return fromGoogle(data.routes[0]);
    },
  };
}
