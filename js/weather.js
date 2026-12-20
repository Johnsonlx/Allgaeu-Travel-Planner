// Wettervorhersage für Schwangau über Open-Meteo (kostenlos, ohne API-Key)
const LAT = 47.557, LON = 10.737;
const KEY = 'atp-weather-v1';
let cache = null;

export async function loadWeather() {
  try {
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + LAT + '&longitude=' + LON +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,snowfall_sum,wind_gusts_10m_max' +
      '&timezone=Europe%2FBerlin&forecast_days=16';
    const r = await fetch(url);
    if (!r.ok) throw new Error('weather ' + r.status);
    const j = await r.json();
    cache = { t: Date.now(), daily: j.daily };
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    try { cache = JSON.parse(localStorage.getItem(KEY)); } catch { cache = null; }
  }
  return cache;
}

export function weatherFor(date) {
  if (!cache || !cache.daily) return null;
  const d = cache.daily, i = d.time.indexOf(date);
  if (i < 0) return null;
  return {
    code: d.weather_code[i], tmax: d.temperature_2m_max[i], tmin: d.temperature_2m_min[i],
    pop: d.precipitation_probability_max[i], snow: d.snowfall_sum[i], gust: d.wind_gusts_10m_max[i]
  };
}

export function wxIcon(c) {
  if (c === 0) return '☀️';
  if (c <= 2) return '🌤️';
  if (c === 3) return '☁️';
  if (c === 45 || c === 48) return '🌫️';
  if (c >= 51 && c <= 57) return '🌦️';
  if (c >= 61 && c <= 67) return '🌧️';
  if (c >= 71 && c <= 77) return '🌨️';
  if (c >= 80 && c <= 82) return '🌦️';
  if (c === 85 || c === 86) return '🌨️';
  if (c >= 95) return '⛈️';
  return '🌡️';
}
export function wxText(c) {
  if (c === 0) return 'Klar';
  if (c <= 2) return 'Heiter';
  if (c === 3) return 'Bewölkt';
  if (c === 45 || c === 48) return 'Nebel';
  if (c >= 51 && c <= 57) return 'Nieselregen';
  if (c >= 61 && c <= 67) return 'Regen';
  if (c >= 71 && c <= 77) return 'Schnee';
  if (c >= 80 && c <= 82) return 'Schauer';
  if (c === 85 || c === 86) return 'Schneeschauer';
  if (c >= 95) return 'Gewitter';
  return '';
}
// Draußen-Aktivitäten sind bei Niederschlag oder starkem Wind "schlecht"
export const isBad = w => !!w && (w.code >= 61 || (w.pop ?? 0) >= 60 || (w.gust ?? 0) >= 55);
