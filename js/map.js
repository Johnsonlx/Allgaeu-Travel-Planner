// Karte (Leaflet + OpenStreetMap) und Geocoding (Nominatim, Ergebnisse werden im Browser zwischengespeichert)
import { esc, fmtTime } from './util.js';

const GEO_KEY = 'atp-geo-v1';
let geo = {};
try { geo = JSON.parse(localStorage.getItem(GEO_KEY)) || {}; } catch { geo = {}; }
const saveGeo = () => { try { localStorage.setItem(GEO_KEY, JSON.stringify(geo)); } catch {} };

export const navUrl = address => 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(address);

export function coordOf(act) {
  if (act.lat != null && act.lng != null) return { lat: act.lat, lng: act.lng };
  const g = act.address && geo[act.address];
  return g && g.lat != null ? g : null;
}
export const hotelCoord = () => (geo.__hotel && geo.__hotel.lat != null ? geo.__hotel : null);

const rad = d => (d * Math.PI) / 180;
export function km(a, b) {
  const R = 6371, dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
export function distFromHotel(act) {
  const h = hotelCoord(), c = coordOf(act);
  if (!h || !c) return null;
  return km(h, c);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function geocode(q) {
  const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=de,at&q=' + encodeURIComponent(q),
    { headers: { 'Accept-Language': 'de' } });
  if (!r.ok) throw new Error('geocode ' + r.status);
  const j = await r.json();
  return j[0] ? { lat: +j[0].lat, lng: +j[0].lon } : null;
}

// Fehlende Koordinaten nacheinander auflösen (max. 1 Anfrage pro Sekunde, wie von Nominatim verlangt)
let geoRunning = false;
export async function ensureGeo(addresses, hotel, onProgress) {
  if (geoRunning) return;
  geoRunning = true;
  try {
    const todo = [['__hotel', [hotel.address, hotel.name + ', Schwangau']], ...[...new Set(addresses)].map(a => [a, [a]])]
      .filter(([k]) => !(geo[k] && (geo[k].lat != null || (geo[k].failedAt && Date.now() - geo[k].failedAt < 864e5))));
    for (const [k, queries] of todo) {
      let found = null;
      for (const q of queries) {
        try { found = await geocode(q); } catch { found = undefined; break; }
        await sleep(1100);
        if (found) break;
      }
      if (found === undefined) break; // Netzwerkfehler: später erneut versuchen
      geo[k] = found || { failedAt: Date.now() };
      saveGeo();
      onProgress && onProgress();
    }
  } finally { geoRunning = false; }
}

let L = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (L) return L;
  L = new Promise((res, rej) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css';
    document.head.appendChild(css);
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js';
    s.onload = () => res(window.L);
    s.onerror = () => rej(new Error('Karte konnte nicht geladen werden (offline?)'));
    document.head.appendChild(s);
  });
  return L;
}

let map = null, layer = null;
// points: [{label, act, time?, order?}]
export async function drawMap(el, points, hotel) {
  const Lf = await loadLeaflet();
  if (map && map.getContainer() !== el) { map.remove(); map = null; }
  if (!map) {
    map = Lf.map(el, { zoomControl: true }).setView([47.557, 10.737], 12);
    Lf.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18, attribution: '© OpenStreetMap-Mitwirkende'
    }).addTo(map);
  }
  if (layer) layer.remove();
  layer = Lf.layerGroup().addTo(map);
  const bounds = [];
  const h = hotelCoord();
  if (h) {
    Lf.marker([h.lat, h.lng], { icon: Lf.divIcon({ className: 'pin pin-hotel', html: '🏨', iconSize: [30, 30] }) })
      .bindPopup(`<b>${esc(hotel.name)}</b><br>${esc(hotel.address)}<br><a target="_blank" rel="noopener" href="${navUrl(hotel.address)}">Navigation</a>`)
      .addTo(layer);
    bounds.push([h.lat, h.lng]);
  }
  for (const p of points) {
    const c = coordOf(p.act);
    if (!c) continue;
    const d = h ? km(h, c) : null;
    Lf.marker([c.lat, c.lng], { icon: Lf.divIcon({ className: 'pin', html: esc(p.order ?? '•'), iconSize: [28, 28] }) })
      .bindPopup(`<b>${esc(p.act.name)}</b>${p.time != null ? '<br>' + fmtTime(p.time) + ' Uhr' : ''}` +
        `${p.act.address ? '<br>' + esc(p.act.address) : ''}` +
        `${d != null ? '<br>' + d.toFixed(1).replace('.', ',') + ' km vom Hotel (Luftlinie)' : ''}` +
        `${p.act.address ? '<br><a target="_blank" rel="noopener" href="' + navUrl(p.act.address) + '">Navigation (Google Maps)</a>' : ''}`)
      .addTo(layer);
    bounds.push([c.lat, c.lng]);
  }
  setTimeout(() => {
    map.invalidateSize();
    if (bounds.length > 1) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 14 });
    else if (bounds.length === 1) map.setView(bounds[0], 13);
  }, 60);
  return bounds.length;
}
