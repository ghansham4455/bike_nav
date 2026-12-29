// The map behind the panels: Google's when there is a key, otherwise OpenStreetMap.
// Google's content must only be shown on Google's map, so the two never mix.

const ARROW = 'M12 2 20 21 12 16.5 4 21Z';

export const noMap = { show() {}, follow() {}, clear() {}, area: () => null };

export function leafletMap(el) {
  const L = window.L;
  if (!L) return noMap;
  const map = L.map(el, { zoomControl: false, attributionControl: false }).setView([12.9752, 77.6015], 15);
  L.control.attribution({ position: 'topright' }).addTo(map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
  const layers = L.layerGroup().addTo(map);
  let rider = null;

  return {
    show(latlngs, insets) {
      layers.clearLayers();
      L.polyline(latlngs, { color: '#000', weight: 11, opacity: 0.55 }).addTo(layers);
      L.polyline(latlngs, { color: '#ff7a1a', weight: 6 }).addTo(layers);
      L.circleMarker(latlngs.at(-1), { radius: 8, color: '#fff', weight: 3, fillColor: '#0a0c10', fillOpacity: 1 }).addTo(layers);
      rider = L.marker(latlngs[0], {
        icon: L.divIcon({ className: 'rider', html: `<svg viewBox="0 0 24 24"><path d="${ARROW}"/></svg>`, iconSize: [34, 34] }),
      }).addTo(layers);
      map.fitBounds(L.latLngBounds(latlngs), {
        paddingTopLeft: [insets.left, insets.top], paddingBottomRight: [insets.right, insets.bottom], animate: false,
      });
    },

    follow(latlng, heading, centre, i) {
      if (!rider) return;
      rider.setLatLng(latlng);
      const svg = rider.getElement()?.firstChild;
      if (svg) svg.style.transform = `rotate(${heading}rad)`;
      if (!centre) return;
      const offset = L.point((i.left - i.right) / 2, (i.top - i.bottom) / 2);
      map.setView(map.unproject(map.project(latlng, 17).subtract(offset), 17), 17, { animate: true });
    },

    clear() {
      layers.clearLayers();
      rider = null;
    },

    area() {
      const b = map.getBounds();
      return { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
    },
  };
}

export async function googleMap(el, key, onBadKey) {
  window.gm_authFailure = onBadKey;
  await new Promise((resolve, reject) => {
    window.gmapsReady = resolve;
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&loading=async&v=weekly&callback=gmapsReady`;
    script.onerror = () => reject(new Error('Google Maps did not load. Check your internet.'));
    document.head.append(script);
  });
  const { Map } = await google.maps.importLibrary('maps');
  const map = new Map(el, {
    center: { lat: 12.9752, lng: 77.6015 }, zoom: 15, disableDefaultUI: true,
    gestureHandling: 'greedy', clickableIcons: false, colorScheme: 'DARK',
  });
  let drawn = [];
  let rider = null;
  const point = ([lat, lng]) => ({ lat, lng });
  const arrow = (rotation) => ({
    path: ARROW, rotation, anchor: new google.maps.Point(12, 12), scale: 1.4,
    fillColor: '#ff7a1a', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2,
  });
  const clear = () => {
    drawn.forEach((item) => item.setMap(null));
    drawn = [];
    rider = null;
  };

  return {
    show(latlngs, insets) {
      clear();
      const path = latlngs.map(point);
      rider = new google.maps.Marker({ map, position: path[0], icon: arrow(0), zIndex: 3 });
      drawn = [
        new google.maps.Polyline({ map, path, strokeColor: '#000', strokeOpacity: 0.55, strokeWeight: 11 }),
        new google.maps.Polyline({ map, path, strokeColor: '#ff7a1a', strokeWeight: 6, zIndex: 1 }),
        new google.maps.Marker({ map, position: path.at(-1) }),
        rider,
      ];
      const bounds = new google.maps.LatLngBounds();
      path.forEach((p) => bounds.extend(p));
      map.fitBounds(bounds, insets);
    },

    follow(latlng, heading, centre, i) {
      if (!rider) return;
      rider.setPosition(point(latlng));
      rider.setIcon(arrow((heading * 180) / Math.PI));
      if (!centre) return;
      map.setZoom(17);
      map.setCenter(point(latlng));
      map.panBy((i.right - i.left) / 2, (i.bottom - i.top) / 2);
    },

    clear,

    area() {
      const b = map.getBounds()?.toJSON();
      return b || null;
    },
  };
}
