import { $, $$, esc, uid, fmtTime, parseTime, fmtDur, money, addDays, dayShort, dayLong, clamp, ago, safeUrl, toast, debounce } from './util.js';
import { store } from './store.js';
import { CATS, catOf, EFFORTS, INFO, buildSeed } from './seed.js';
import { loadWeather, weatherFor, wxIcon, wxText, isBad } from './weather.js';
import { drawMap, ensureGeo, coordOf, distFromHotel, navUrl } from './map.js';

const PPM = 1.5;            // Pixel pro Minute (muss zu --ppm in styles.css passen)
const MIN_VIS = 14;         // Mindestlänge (Minuten) für die Überlappungsberechnung
const TRIP_START = '2026-12-21';

const ui = {
  tab: 'plan', day: null, cat: 'all', q: '',
  persons: +localStorage.getItem('atp-persons') || 4,
  mapDay: 'all'
};
let dragging = false, pendingRender = false;
const dlg = $('#sheet');

/* =====================================================================
   Hilfsfunktionen für Daten
   ===================================================================== */
const S = () => store.state;
const days = () => Array.from({ length: S().trip.num_days }, (_, i) => addDays(S().trip.start_date, i));
const actOf = it => S().activities.find(a => a.id === it.activity_id) || { id: '', name: '(gelöschte Aktivität)', category: 'sonstiges', duration_min: it.duration_min, effort: 'leicht' };
const dayItems = d => S().items.filter(i => i.day_date === d).sort((a, b) => a.start_min - b.start_min || a.duration_min - b.duration_min);
const metaOf = d => S().meta.find(m => m.day_date === d);
const endOf = it => it.start_min + it.duration_min;
const snap = (m, s = 5) => Math.round(m / s) * s;

function windowOf(date) {
  const m = metaOf(date), its = dayItems(date);
  let s, e;
  if (m) { s = m.start_min; e = m.end_min; }
  else if (its.length) {
    // ohne eigenes Tagesfenster: automatisch an die Aktivitäten anpassen (1 h Luft davor/danach)
    s = Math.floor((Math.min(...its.map(i => i.start_min)) - 60) / 60) * 60;
    e = Math.ceil((Math.max(...its.map(i => Math.min(1440, endOf(i)))) + 60) / 60) * 60;
    s = clamp(s, 0, 480); e = Math.max(e, 1080);
  } else { s = 480; e = 1200; }
  for (const i of its) {
    s = Math.min(s, Math.floor(i.start_min / 60) * 60);
    e = Math.max(e, Math.ceil(Math.min(1440, endOf(i)) / 60) * 60);
  }
  return { s: Math.max(0, s), e: Math.min(1440, Math.max(e, s + 60)) };
}
function union(items) {
  const iv = items.filter(i => i.enabled).map(i => [i.start_min, Math.min(1440, endOf(i))]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [s, e] of iv) {
    const l = out[out.length - 1];
    if (l && s <= l[1]) l[1] = Math.max(l[1], e); else out.push([s, e]);
  }
  return out;
}
function freeGaps(items, win) {
  const gaps = []; let cur = win.s;
  for (const [s, e] of union(items)) {
    if (s > cur) gaps.push([cur, Math.min(s, win.e)]);
    cur = Math.max(cur, e);
  }
  if (cur < win.e) gaps.push([cur, win.e]);
  return gaps.filter(([a, b]) => b - a >= 30);
}
function findFreeStart(date, dur) {
  const u = union(dayItems(date));
  for (let t = 540; t + dur <= 1440; t += 15) {
    if (!u.some(([s, e]) => t < e && t + dur > s)) return t;
  }
  return windowOf(date).s;
}
function layout(items) {
  const out = new Map(); let cluster = [], cEnd = -1;
  const flush = () => {
    if (!cluster.length) return;
    const lanes = [];
    for (const it of cluster) {
      let l = lanes.findIndex(end => end <= it.start_min);
      if (l < 0) { l = lanes.length; lanes.push(0); }
      lanes[l] = it.start_min + Math.max(it.duration_min, MIN_VIS);
      out.set(it.id, { lane: l });
    }
    cluster.forEach(it => (out.get(it.id).lanes = lanes.length));
    cluster = [];
  };
  for (const it of items) {
    if (cluster.length && it.start_min >= cEnd) { flush(); cEnd = -1; }
    cluster.push(it);
    cEnd = Math.max(cEnd, it.start_min + Math.max(it.duration_min, MIN_VIS));
  }
  flush();
  return out;
}
/* ---------- Status einer Aktivität im Plan ----------
   Geplant  = vorgesehen, noch nicht erledigt (zählt zu Zeit und Kosten)
   Pausiert = zurückgestellt: bleibt gespeichert und sichtbar, zählt aber NICHT zu Zeit/Kosten und blockiert keine Zeit
   Fertig   = erledigt (bleibt im Plan, zählt weiter)
   Technisch: Spalte "status" (v2); "enabled" bleibt als Spiegel (false nur bei Pausiert) für alle bestehenden Auswertungen. */
const STATUS = {
  planned: { label: 'Geplant', icon: '', help: 'Vorgesehen, aber noch nicht erledigt. Zählt zu Zeit und Kosten.' },
  paused:  { label: 'Pausiert', icon: '⏸', help: 'Vorübergehend zurückgestellt. Bleibt gespeichert und sichtbar (gestrichelt), zählt aber nicht zu Zeit und Kosten. Jederzeit wieder auf „Geplant“ stellbar.' },
  done:    { label: 'Fertig', icon: '✓', help: 'Erledigt. Bleibt im Plan (mit Häkchen) und zählt weiter zu Zeit und Kosten.' }
};
const statusOf = it => (it.status === 'paused' || it.enabled === false) ? 'paused' : it.status === 'done' ? 'done' : 'planned';
const statusPatch = st => (store.caps.v2 ? { status: st, enabled: st !== 'paused' } : { enabled: st !== 'paused' });

/* ---------- Tage ---------- */
const ORIGINAL_DAYS = 3;       // 21.–23.12. sind fest vorgegeben und geschützt (zusätzlich in der Datenbank erzwungen)
const dayIdx = d => days().indexOf(d);
const canDeleteDay = d => store.caps.v2 && dayIdx(d) >= ORIGINAL_DAYS && dayIdx(d) === S().trip.num_days - 1;
const dayProtectedWhy = d => dayIdx(d) < ORIGINAL_DAYS ? 'Die ersten drei Tage (21.–23.12.) sind geschützt und können nicht gelöscht werden.'
  : !store.caps.v2 ? 'Dafür ist das Datenbank-Update v2 nötig (siehe README).'
  : 'Es kann nur der letzte zusätzliche Tag gelöscht werden. Lösche zuerst die späteren Tage.';

/* ---------- Ersteller / letzte Bearbeitung ---------- */
const stamp = iso => iso ? new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' Uhr' : '';
function authorBox(c, ...rows) {      // c = Zeile mit created_*; rows = Zeilen, aus denen die letzte Änderung stammt
  const last = rows.filter(Boolean).sort((a, b) => (b.updated_at || '') < (a.updated_at || '') ? -1 : 1)[0] || {};
  const line = (label, name, at) => `<div><b>${label}</b>${name ? esc(name) : '<span class="na">Nicht verfügbar</span>'}${at ? ' – ' + stamp(at) : ''}</div>`;
  return `<div class="author">${line('Erstellt:', c.created_by, c.created_at)}${line('Zuletzt bearbeitet:', last.updated_by, last.updated_at)}</div>`;
}

const priceLabel = a => {
  if (a.price == null || a.price === '') return '';
  if (+a.price === 0) return 'kostenlos';
  return money(+a.price) + (a.price_flat ? ' pauschal' : ' p. P.');
};
const itemCost = (it, persons = ui.persons) => {
  const a = actOf(it);
  if (a.price == null || a.price === '') return 0;
  return a.price_flat ? +a.price : +a.price * persons;
};
const imgOk = u => u && (/^https?:\/\//i.test(u) || /^data:image\//i.test(u));
/* ---------- Rollen (serverseitig erzwungen; hier nur Oberfläche und Frühwarnung) ---------- */
const APP_VERSION = '3.1 (Rollen)';
const ROLE = { admin: 'Ersteller', editor: 'Bearbeiter', viewer: 'Beobachter' };
const RO = () => !store.canEdit;
const canManage = () => store.canEdit;      // Links/Teilnehmer verwalten darf jeder Bearbeiter, nie ein Beobachter
const can = () => { if (store.canEdit) return true; toast('Nur Lesen: Mit diesem Zugang kannst du nichts ändern.', 'err'); return false; };
const fail = e => toast(e && e.message ? e.message : String(e), 'err');

/* =====================================================================
   Verlauf: Rückgängig / Wiederherstellen (wie Word/Excel)
   Jede Aktion legt einen Befehl {label, undo(), redo(), days} auf den Stapel.
   Der Stapel gilt pro Gerät/Sitzung; die Daten selbst werden sofort gespeichert und synchronisiert.
   Rückgängig/Wiederherstellen schreibt nur die betroffenen Felder zurück,
   Änderungen anderer Mitreisender an anderen Feldern bleiben dadurch erhalten.
   ===================================================================== */
const hist = { undo: [], redo: [], chain: Promise.resolve(), gen: 0, max: 100 };
const MOD = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Strg';
const plain = o => JSON.parse(JSON.stringify(o));

function record(cmd) {
  hist.undo.push(cmd);
  if (hist.undo.length > hist.max) hist.undo.shift();
  hist.redo.length = 0; hist.gen++;
  renderHistory();
}
function renderHistory() {
  const u = $('#btn-undo'), r = $('#btn-redo'); if (!u || !r) return;
  const lu = hist.undo[hist.undo.length - 1], lr = hist.redo[hist.redo.length - 1];
  u.disabled = !lu; r.disabled = !lr;
  const tu = lu ? `Rückgängig: ${lu.label} (${MOD}+Z)` : 'Nichts zum Rückgängigmachen';
  const tr = lr ? `Wiederherstellen: ${lr.label} (${MOD}+${MOD === '⌘' ? 'Umschalt+Z' : 'Y'})` : 'Nichts zum Wiederherstellen';
  u.title = tu; u.setAttribute('aria-label', tu); r.title = tr; r.setAttribute('aria-label', tr);
}
// Befehle nacheinander abarbeiten (schnelles Mehrfachklicken / Strg+Z gedrückt halten bleibt konsistent)
function stepHistory(dir) {
  if (RO()) return hist.chain;
  hist.chain = hist.chain.then(async () => {
    const from = dir === 'undo' ? hist.undo : hist.redo, to = dir === 'undo' ? hist.redo : hist.undo;
    const cmd = from.pop(); if (!cmd) return;
    renderHistory();
    const gen = hist.gen;
    try {
      await cmd[dir]();
      if (gen === hist.gen) to.push(cmd);
      store.log(`hat ${dir === 'undo' ? 'rückgängig gemacht' : 'wiederhergestellt'}: ${cmd.label}`);
      const d = cmd.days && cmd.days[dir];
      if (d && days().includes(d)) ui.day = d;      // Tag anzeigen, aber nicht scrollen
      render();
      toast(`${dir === 'undo' ? 'Rückgängig' : 'Wiederhergestellt'}: ${cmd.label}`);
    } catch (e) {
      render();
      toast(`${dir === 'undo' ? 'Rückgängig machen' : 'Wiederherstellen'} nicht möglich: ${e && e.message ? e.message : e}`, 'err');
    }
    renderHistory();
  });
  return hist.chain;
}

// Zeilen ändern (nur die angegebenen Felder) und als EIN Schritt im Verlauf festhalten
async function editRows(label, ops, days) {
  const done = [];
  try {
    for (const [table, id, patch] of ops) {
      const cur = store.find(table, id);
      if (!cur) throw new Error('Eintrag existiert nicht mehr.');
      const before = {}; for (const k of Object.keys(patch)) before[k] = cur[k] ?? null;
      await store.update(table, id, patch);
      done.push({ table, id, before, patch });
    }
  } catch (e) {
    for (const o of done.reverse()) { try { await store.update(o.table, o.id, o.before); } catch {} }
    throw e;
  }
  record({
    label, days,
    undo: async () => { for (const o of [...done].reverse()) await store.update(o.table, o.id, o.before); },
    redo: async () => { for (const o of done) await store.update(o.table, o.id, o.patch); }
  });
}
const diff = (obj, base) => Object.fromEntries(Object.entries(obj).filter(([k, v]) => (base[k] ?? null) !== (v ?? null)));

/* =====================================================================
   Start / Gate
   ===================================================================== */
async function boot() {
  try { await store.init(); }
  catch (e) {
    $('#boot').hidden = true;
    const g = $('#gate'); g.hidden = false;
    g.innerHTML = `<div class="gate-card"><div class="hero">⚠️</div><h1>Verbindung fehlgeschlagen</h1>
      <p class="banner warn">${esc(e.message)}</p>
      <p class="small muted">Prüfe <code>config.js</code> (URL und anon-Key) und die Supabase-Einstellungen laut README.</p>
      <button class="btn wide" type="button" onclick="location.reload()">Erneut versuchen</button></div>`;
    return;
  }
  store.user = localStorage.getItem('atp-name') || '';
  const urlCode = new URLSearchParams(location.search).get('trip');
  const saved = localStorage.getItem('atp-trip');
  const isId = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v || '');
  if (store.user && (urlCode || saved)) {
    // 1) Einladungslink (falls vorhanden), 2) sonst gespeicherte Reise über die bestehende Mitgliedschaft
    if (urlCode) {
      try { await store.joinTrip(urlCode); return enter(true); }
      catch (e) {
        if (isId(saved)) { try { await store.openById(saved); return enter(); } catch {} }
        return showGate(urlCode, e.message);
      }
    }
    try { if (isId(saved)) await store.openById(saved); else await store.joinTrip(saved); return enter(); }
    catch { localStorage.removeItem('atp-trip'); }
  }
  showGate(urlCode || '');
}

function showGate(code = '', err = '') {
  $('#boot').hidden = true;
  const g = $('#gate'); g.hidden = false;
  g.innerHTML = `
    <div class="gate-card">
      <div class="hero">🏔️</div>
      <h1>Allgäu Travel Planner</h1>
      <p class="muted">Gemeinsam planen, verschieben und ergänzen. Alle sehen sofort denselben Plan.</p>
      ${err ? `<p class="banner warn">${esc(err)}</p>` : ''}
      <label class="f">Dein Name (sehen die anderen bei Änderungen)
        <input id="g-name" autocomplete="given-name" value="${esc(store.user)}" placeholder="z. B. Oliver" maxlength="30"></label>
      ${code ? `
        <button class="btn wide" id="g-join" type="button">Reise beitreten</button>
        <p class="sep">oder</p>
        <button class="btn secondary wide" id="g-new" type="button">Neue Reise starten</button>`
      : `
        <button class="btn wide" id="g-new" type="button">Allgäu-Reise starten (21.–23.12.2026)</button>
        <p class="small muted">Wird mit Hotel, Anreise, Schlössern und einem entspannten Vorschlag vorbefüllt.</p>
        <p class="sep">oder mit Einladungscode beitreten</p>
        <div class="row"><input class="input grow" id="g-code" placeholder="Einladungscode" autocapitalize="off" autocomplete="off">
        <button class="btn secondary" id="g-join" type="button">Beitreten</button></div>`}
      ${store.mode === 'local' ? '<p class="banner warn small" style="margin-top:14px">Lokaler Testmodus: Supabase ist noch nicht in <code>config.js</code> eingetragen.</p>' : ''}
    </div>`;
  const name = () => {
    const n = $('#g-name').value.trim();
    if (!n) { $('#g-name').focus(); toast('Bitte einen Namen eingeben.', 'err'); return null; }
    localStorage.setItem('atp-name', n); store.user = n; return n;
  };
  const busy = (b, on) => { b.disabled = on; };
  $('#g-new').onclick = async e => {
    if (!name()) return;
    busy(e.target, true);
    try {
      await store.createTrip('Allgäu Dezember 2026', TRIP_START, buildSeed(TRIP_START));
      enter();
    } catch (er) { busy(e.target, false); fail(er); }
  };
  $('#g-join').onclick = async e => {
    if (!name()) return;
    const c = code || ($('#g-code') && $('#g-code').value.trim());
    if (!c) return toast('Bitte Einladungscode eingeben.', 'err');
    busy(e.target, true);
    try { await store.joinTrip(c); enter(); } catch (er) { busy(e.target, false); fail(er); }
  };
}

function enter(viaLink) {
  localStorage.setItem('atp-trip', S().trip.id);
  history.replaceState(null, '', location.pathname);       // kein Einladungscode in der Adresszeile (Weitergabe versehentlich verhindern)
  store.onRevoked = () => {
    localStorage.removeItem('atp-trip');
    $('#app').hidden = true;
    showGate('', 'Dein Zugang wurde beendet oder geändert. Mit einem gültigen Einladungslink kannst du erneut beitreten.');
  };
  $('#boot').hidden = true; $('#gate').hidden = true; $('#app').hidden = false;
  const ds = days(), today = new Date().toISOString().slice(0, 10);
  ui.day = ds.includes(today) ? today : ds[0];
  store.on(scheduleRender);
  store.setName(store.user);           // Anzeigename dem angemeldeten Mitreisenden zuordnen (Ersteller/Bearbeiter)
  store.onConflict = () => toast('Gleichzeitige Änderung wurde automatisch zusammengeführt.');
  if (viaLink && RO()) toast('Du bist als Beobachter dabei: Du kannst den Plan ansehen, aber nichts ändern.');
  bind();
  render();
  loadWeather().then(render);
  ensureGeoSoon();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

/* =====================================================================
   Rendern
   ===================================================================== */
const inputFocused = () => {
  const a = document.activeElement;
  return !!(a && a.closest && a.closest('#view') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
};
function scheduleRender() {
  if (dragging || inputFocused()) { pendingRender = true; return; }
  render();
}
function render() {
  pendingRender = false;
  const y = window.scrollY;                       // Scrollposition beim Neuzeichnen beibehalten
  try {
    renderHeader(); renderPlan(); renderLib();
    if (ui.tab === 'cost') renderCost();
    if (ui.tab === 'info') renderInfo();
    if (ui.tab === 'map') updateMap();
  } catch (e) { console.error(e); toast('Anzeigefehler: ' + e.message, 'err'); }
  if (Math.abs(window.scrollY - y) > 1) window.scrollTo({ top: y, behavior: 'instant' });
}

function renderHeader() {
  $('#trip-name').textContent = S().trip.name;
  $('#user-name').textContent = store.user;
  const st = store.status, el = $('#sync');
  el.className = 'sync ' + st;
  $('#sync-text').textContent = st === 'live' ? 'Live synchronisiert' : st === 'local' ? 'Lokaler Testmodus' : 'Offline, verbinde neu …';
  document.body.classList.toggle('ro', RO());
  const rb = $('#role-badge'); rb.hidden = store.role !== 'viewer'; rb.textContent = store.role === 'viewer' ? '👁 Nur Lesen' : '';
  $('#btn-invite').hidden = !canManage();
  $('#btn-invite').textContent = store.caps.roles ? '🔗 Zugang' : '🔗 Einladen';
  $('#local-banner').hidden = store.mode !== 'local';
  $('#roles-banner').hidden = !(store.mode === 'supabase' && store.caps.v2 && !store.caps.roles);
  $('#db-banner').hidden = !(store.mode === 'supabase' && !store.caps.v2);
  renderHistory();
}

function setTab(t) {
  ui.tab = t;
  document.body.className = 'tab-' + t;
  window.scrollTo({ top: 0 });
  render();
}

/* ---------- Plan ---------- */
function renderPlan() {
  const el = $('#pane-plan');
  const date = ui.day, items = dayItems(date), win = windowOf(date);
  const enabled = items.filter(i => i.enabled);
  const planned = union(items).reduce((s, [a, b]) => s + (b - a), 0);
  const free = Math.max(0, (win.e - win.s) - union(items).reduce((s, [a, b]) => s + Math.max(0, Math.min(b, win.e) - Math.max(a, win.s)), 0));
  const cost = enabled.reduce((s, i) => s + itemCost(i), 0);
  const w = weatherFor(date), bad = isBad(w);
  const m = metaOf(date);

  const trash = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/><path d="M10 10v6M14 10v6"/></svg>';
  const chips = days().map((d, i) => {
    const n = S().items.filter(i2 => i2.day_date === d && i2.enabled).length;
    const extra = i >= ORIGINAL_DAYS && store.caps.v2 && !RO();
    const del = !extra ? '' : canDeleteDay(d)
      ? `<button type="button" class="chip-del" data-del-day="${d}" aria-label="${dayShort(d)} löschen" title="Zusätzlichen Tag löschen">${trash}</button>`
      : `<button type="button" class="chip-del off" data-del-day="${d}" aria-label="${dayShort(d)} kann noch nicht gelöscht werden" title="Zuerst die späteren Tage löschen">${trash}</button>`;
    return `<span class="chip-wrap ${del ? 'has-del' : ''}"><button type="button" class="day-chip ${d === date ? 'active' : ''}" data-day="${d}">${dayShort(d)}<small>${n} geplant</small></button>${del}</span>`;
  }).join('') + (S().trip.num_days < 30 && !RO() ? '<button type="button" class="day-chip add" data-act="add-day" aria-label="Tag hinzufügen">＋</button>' : '');

  let wxHtml = '';
  if (w) {
    const dep = enabled.filter(i => actOf(i).weather_dep).map(i => actOf(i).name);
    const indoor = S().activities.filter(a => a.indoor && !['reise'].includes(a.category) && !items.some(i => i.activity_id === a.id)).slice(0, 4);
    wxHtml = `<div class="wx ${bad ? 'bad' : ''}"><span class="ico">${wxIcon(w.code)}</span>
      <div><b>${Math.round(w.tmax)}° / ${Math.round(w.tmin)}°</b> · ${wxText(w.code)}<br>
      <span class="small muted">Niederschlag ${w.pop ?? '–'} % · Böen ${Math.round(w.gust ?? 0)} km/h · Schwangau</span></div></div>`;
    if (bad) {
      wxHtml += `<div class="wx-alt"><b>Schlechtes Wetter erwartet.</b>${dep.length ? ` Wetterabhängig geplant: ${esc(dep.join(', '))}.` : ''}
        ${indoor.length && !RO() ? `<div>Indoor-Ideen zum Einplanen:</div><div class="row">${indoor.map(a => `<button type="button" class="btn sm secondary" data-quick="${a.id}">${catOf(a.category).icon} ${esc(a.name)}</button>`).join('')}</div>` : ''}</div>`;
    }
  } else {
    wxHtml = '<div class="wx"><span class="ico">🌡️</span><span class="small muted">Keine Vorhersage verfügbar (Open-Meteo liefert bis zu 16 Tage im Voraus).</span></div>';
  }

  el.innerHTML = `
    <div class="daybar" id="daybar">${chips}</div>
    <div class="summary">
      <div class="sum"><b>${fmtDur(planned)}</b><span>Geplant</span></div>
      <div class="sum"><b>${fmtDur(free)}</b><span>Freie Zeit</span></div>
      <div class="sum"><b>${money(cost)}</b><span>für ${ui.persons} Pers.</span></div>
    </div>
    ${wxHtml}
    <div class="day-tools">
      <span class="small">${RO() ? 'Nur Lesen: Tippe auf einen Block, um die Details zu sehen.' : 'Tippe auf einen Block zum Bearbeiten oder Verschieben. Griff ⠿ ziehen = verschieben (auch auf einen anderen Tag oben).'}</span>
    </div>
    ${timelineHTML(date, items, win, bad)}
    <div class="card"><h2>Tagesfenster</h2>
      <div class="grid2">
        <label class="f">Tagesstart<input type="time" id="win-s" step="900" value="${fmtTime(win.s)}" ${RO() ? 'disabled' : ''}></label>
        <label class="f">Tagesende<input type="time" id="win-e" step="900" value="${fmtTime(win.e)}" ${RO() ? 'disabled' : ''}></label>
      </div></div>
    <div class="card day-note"><h2>Notizen für ${dayLong(date)}</h2>
      <textarea id="day-note" placeholder="${RO() ? '' : 'Reservierungen, Buchungsnummern, Ideen …'}" ${RO() ? 'readonly' : ''}>${esc(m ? m.note : '')}</textarea>
      <div class="small muted">${m && m.updated_by ? `Zuletzt von ${esc(m.updated_by)} ${ago(m.updated_at)}` : 'Wird automatisch gespeichert und mit allen geteilt.'}</div>
    </div>
    ${RO() ? '' : '<button type="button" class="fab" id="fab" aria-label="Aktivität hinzufügen">＋</button>'}`;
  fitBlocks();
}
// Blöcke nach ihrer tatsächlichen Breite anpassen, damit Texte und Griff sich nie überlagern
function fitBlocks() {
  document.querySelectorAll('#pane-plan .block').forEach(b => {
    const w = b.clientWidth;
    b.classList.toggle('w-sm', w < 190); b.classList.toggle('w-xs', w < 130); b.classList.toggle('w-xxs', w < 80);
  });
}
window.addEventListener('resize', debounce(fitBlocks, 80));

function timelineHTML(date, items, win, bad) {
  const H = (win.e - win.s) * PPM, lay = layout(items);
  let h = `<div class="tl"><div class="tl-body" style="height:${H}px">`;
  for (let m = Math.ceil(win.s / 60) * 60; m <= win.e; m += 60)
    h += `<div class="hline" style="top:${(m - win.s) * PPM}px"><span>${fmtTime(m)}</span></div>`;
  h += `<div class="tl-lanes" data-date="${date}" data-s="${win.s}">`;
  for (const [a, b] of freeGaps(items, win)) {
    h += `<div class="free" style="top:${(a - win.s) * PPM + 2}px;height:${(b - a) * PPM - 4}px">${RO() ? '' : '＋ '}Frei · ${fmtDur(b - a)}</div>`;
  }
  for (const it of items) {
    const act = actOf(it), cat = catOf(act.category), l = lay.get(it.id), stt = statusOf(it);
    const st = Math.max(it.start_min, win.s);
    const top = (st - win.s) * PPM;
    const hgt = Math.max(20, (Math.min(endOf(it), win.e) - st) * PPM - 2);   // Mindesthöhe in Pixeln
    const wpc = 100 / l.lanes;
    const dens = hgt < 50 ? 'short' : hgt < 66 ? 'compact' : '';          // je nach Höhe weniger Zeilen, nie überlappende Texte
    const tags = [];
    if (stt === 'paused') tags.push('<span class="tag">Pausiert</span>');
    if (stt === 'done') tags.push('<span class="tag done">✓ Fertig</span>');
    if (act.effort && act.effort !== 'leicht') tags.push(`<span class="tag ${EFFORTS[act.effort].cls}">${EFFORTS[act.effort].short}</span>`);
    if (act.weather_dep) tags.push(`<span class="tag ${bad ? 'bad' : 'wx'}">${bad ? '⚠︎' : '☂︎'} Wetter</span>`);
    if (act.optional) tags.push('<span class="tag opt">Optional</span>');
    const ico = stt === 'paused' ? '<span class="st st-p" title="Pausiert">⏸</span>' : stt === 'done' ? '<span class="st st-d" title="Fertig">✓</span>' : '';
    h += `<div class="block cat-${esc(act.category)} ${stt === 'paused' ? 'off' : ''} ${stt === 'done' ? 'done' : ''} ${dens}" data-id="${it.id}" data-status="${stt}"
      style="top:${top}px;height:${hgt}px;left:calc(${l.lane * wpc}% + 1px);width:calc(${wpc}% - 3px)">
      <div class="b-title">${ico}${cat.icon} ${esc(act.name)}</div>
      <div class="b-time">${fmtTime(it.start_min)}–${fmtTime(endOf(it))}${dens === 'short' ? '' : `<span class="dur"> · ${fmtDur(it.duration_min)}</span>`}</div>
      <div class="b-tags">${tags.join('')}</div>
      ${RO() ? '' : '<button type="button" class="grip" aria-label="Verschieben">⠿</button>'}</div>`;
  }
  const now = new Date();
  if (now.toISOString().slice(0, 10) === date) {
    const nm = now.getHours() * 60 + now.getMinutes();
    if (nm >= win.s && nm <= win.e) h += `<div class="now-line" style="top:${(nm - win.s) * PPM}px"></div>`;
  }
  return h + '</div></div></div>';
}

/* ---------- Bibliothek ---------- */
function renderLib() {
  const el = $('#pane-lib');
  const counts = id => S().activities.filter(a => a.category === id).length;
  const chip = (id, label) => `<button type="button" class="cat-chip ${ui.cat === id ? 'active' : ''}" data-cat="${id}">${label}</button>`;
  el.innerHTML = `
    <div class="lib-tools">
      <div class="search"><input class="input" id="lib-q" type="search" placeholder="Aktivitäten suchen …" value="${esc(ui.q)}"></div>
      <div class="cats">${chip('all', 'Alle')}${chip('f:unplanned', '✓ Noch nicht geplant')}${chip('f:indoor', '🛋️ Indoor')}${chip('f:easy', '🟢 Leicht')}
        ${CATS.filter(c => counts(c.id)).map(c => chip(c.id, `${c.icon} ${esc(c.label)}`)).join('')}</div>
    </div>
    <div id="lib-list"></div>
    ${RO() ? '' : '<button type="button" class="fab" id="fab" aria-label="Neue Aktivität">＋</button>'}`;
  renderLibList();
}

function renderLibList() {
  const q = ui.q.trim().toLowerCase();
  const planned = new Set(S().items.map(i => i.activity_id));
  let list = S().activities.filter(a => {
    if (q && !(a.name + ' ' + (a.description || '') + ' ' + (a.address || '') + ' ' + catOf(a.category).label).toLowerCase().includes(q)) return false;
    if (ui.cat === 'f:unplanned') return !planned.has(a.id);
    if (ui.cat === 'f:indoor') return a.indoor;
    if (ui.cat === 'f:easy') return a.effort === 'leicht';
    if (ui.cat !== 'all') return a.category === ui.cat;
    return true;
  });
  const el = $('#lib-list');
  if (!list.length) { el.innerHTML = `<div class="card muted">Keine Aktivitäten gefunden.${RO() ? '' : ' Mit ＋ kannst du eine eigene hinzufügen.'}</div>`; return; }
  const groups = ui.cat === 'all' || ui.cat.startsWith('f:') ? CATS : CATS.filter(c => c.id === ui.cat);
  el.innerHTML = groups.map(c => {
    const as = list.filter(a => a.category === c.id).sort((a, b) => a.name.localeCompare(b.name, 'de'));
    if (!as.length) return '';
    return `<div class="lib-head">${c.icon} ${esc(c.label)}</div><div class="tiles">${as.map(tileHTML).join('')}</div>`;
  }).join('');
}

function tileHTML(a) {
  const cat = catOf(a.category), d = distFromHotel(a);
  const where = S().items.filter(i => i.activity_id === a.id).map(i => dayShort(i.day_date) + ' ' + fmtTime(i.start_min) + (statusOf(i) === 'planned' ? '' : ` (${STATUS[statusOf(i)].label.toLowerCase()})`)).join(', ');
  const tags = [`<span class="tag ${EFFORTS[a.effort || 'leicht'].cls}">${EFFORTS[a.effort || 'leicht'].short}</span>`];
  if (a.weather_dep) tags.push('<span class="tag wx">☂︎ Wetterabhängig</span>');
  if (a.indoor) tags.push('<span class="tag in">Indoor</span>');
  if (a.optional) tags.push('<span class="tag opt">Optional</span>');
  return `<article class="tile cat-${esc(a.category)}" data-id="${a.id}">
    <div class="img" data-open-act>${imgOk(a.image_url) ? `<img src="${esc(a.image_url)}" alt="" loading="lazy">` : cat.icon}</div>
    <div class="body">
      <h3 data-open-act>${esc(a.name)}</h3>
      <p>${esc(a.description || '')}</p>
      <div class="tags">${tags.join('')}</div>
      <div class="meta"><span>⏱ ${fmtDur(a.duration_min)}</span>${priceLabel(a) ? `<span>💶 ${priceLabel(a)}</span>` : ''}${d != null ? `<span>📍 ${d.toFixed(1).replace('.', ',')} km</span>` : ''}</div>
      ${where ? `<div class="planned">✓ eingeplant: ${esc(where)}</div>` : ''}
      <div class="row">${RO() ? '' : '<button type="button" class="btn sm" data-plan-act>Einplanen</button>'}<button type="button" class="btn sm secondary" data-open-act>Details</button></div>
    </div></article>`;
}

/* ---------- Kosten ---------- */
function renderCost() {
  const el = $('#pane-cost');
  let total = 0, optional = 0, html = '';
  for (const d of days()) {
    const items = dayItems(d);
    const paid = items.filter(i => i.enabled && actOf(i).price != null && actOf(i).price !== '' && +actOf(i).price > 0);
    const free = items.filter(i => i.enabled).length - paid.length;
    const sub = paid.reduce((s, i) => s + itemCost(i), 0);
    total += sub;
    optional += items.filter(i => !i.enabled).reduce((s, i) => s + itemCost(i), 0);
    html += `<div class="card"><h2>${dayLong(d)}</h2><table class="cost">
      ${paid.map(i => { const a = actOf(i); return `<tr><td>${catOf(a.category).icon} ${esc(a.name)}<br><span class="small muted">${priceLabel(a)}${a.price_flat ? '' : ' × ' + ui.persons}</span></td><td>${money(itemCost(i))}</td></tr>`; }).join('')}
      ${free > 0 ? `<tr><td class="muted">${free} Aktivität${free === 1 ? '' : 'en'} ohne Kosten</td><td>–</td></tr>` : ''}
      <tr class="sub"><td>Summe</td><td>${money(sub)}</td></tr></table></div>`;
  }
  el.innerHTML = `
    <div class="card"><div class="row between"><h2>Gesamtkosten</h2>
      <div class="seg" role="group" aria-label="Personenzahl"><button type="button" data-persons="2" class="${ui.persons === 2 ? 'active' : ''}">2 Pers.</button><button type="button" data-persons="4" class="${ui.persons === 4 ? 'active' : ''}">4 Pers.</button></div></div>
      <div class="big-total">${money(total)}</div>
      <div class="small muted">Eintritte und Nebenkosten der aktiven Aktivitäten für ${ui.persons} Personen. Essen, Sprit und Hotel sind nicht enthalten, außer du trägst Preise ein.</div>
      ${optional > 0 ? `<p class="small">Pausierte / optionale Aktivitäten würden zusätzlich <b>${money(optional)}</b> kosten.</p>` : ''}</div>
    ${html}`;
}

/* ---------- Info ---------- */
function renderInfo() {
  const t = S().trip, h = INFO.hotel, a = INFO.anreise;
  $('#pane-info').innerHTML = `
    <div class="card"><h2>🏨 Unterkunft</h2><b>${esc(h.name)}</b><br>${esc(h.address)}
      <dl class="kv" style="margin-top:10px">${h.rows.map(r => `<dt>${esc(r[0])}</dt><dd>${esc(r[1])}</dd>`).join('')}</dl>
      <p><a class="btn sm secondary" target="_blank" rel="noopener" href="${navUrl(h.address)}">Navigation</a></p></div>
    <div class="card"><h2>🚗 Anreise 21.12.</h2>
      <p>Start: ${esc(a.from)}<br>${esc(a.friends)}<br>Treffpunkt: <b>${esc(a.meetName)}</b></p>
      <ul class="steps">${a.steps.map(s => `<li><b>${s[0]}</b><span>${esc(s[1])}</span></li>`).join('')}</ul>
      <p class="small muted">${esc(a.note)}</p>
      <div class="row"><a class="btn sm secondary" target="_blank" rel="noopener" href="${esc(a.meetLink)}">Treffpunkt in Google Maps</a>
      <a class="btn sm secondary" target="_blank" rel="noopener" href="${navUrl(a.meetAddress)}">Route dorthin</a></div></div>
    <div class="card"><h2>🏠 Rückreise 23.12.</h2><ul class="steps">${INFO.rueck.steps.map(s => `<li><span>${esc(s)}</span></li>`).join('')}</ul></div>
    ${accessCard()}
    <div class="card"><h2>🕘 Letzte Änderungen</h2>
      ${S().log.length ? `<ul class="log">${S().log.slice(0, 30).map(l => `<li><b>${esc(l.by_name || '?')}</b> ${esc(l.text)} <span class="muted small">· ${ago(l.at)}</span></li>`).join('')}</ul>` : '<p class="muted">Noch keine Änderungen.</p>'}</div>
    <div class="card"><h2>⚙️ Reise</h2><dl class="kv"><dt>Name</dt><dd>${esc(t.name)}</dd><dt>Tage</dt><dd>${t.num_days} ab ${dayShort(t.start_date)}</dd><dt>Datenbank</dt><dd>${store.mode === 'supabase' ? 'Supabase (Realtime)' : 'Lokal (Testmodus)'}</dd><dt>App-Version</dt><dd>${APP_VERSION}${store.caps.roles ? '' : ' · Rollen-Update (v3) in der Datenbank fehlt'}</dd></dl></div>`;
}
function accessCard() {
  if (canManage()) return `<div class="card"><h2>🔗 Zugang & Einladungen</h2>
      <p class="small muted">${store.caps.roles ? 'Hier verwaltest du den Bearbeiter-Link (mitplanen), den Beobachter-Link (nur ansehen) und die Teilnehmer.' : 'Einladungslink teilen:'}</p>
      <div class="row" style="margin-top:8px"><button class="btn sm" type="button" data-act="invite">${store.caps.roles ? 'Zugang verwalten' : 'Link teilen / kopieren'}</button></div></div>`;
  return `<div class="card"><h2>🔑 Dein Zugang</h2>
      <p><b>${ROLE[store.role] || '–'}</b></p>
      <p class="small muted">${store.role === 'viewer' ? 'Du kannst den ganzen Plan ansehen, aber nichts ändern.' : 'Du kannst den Plan bearbeiten.'}</p></div>`;
}

/* ---------- Karte ---------- */
let geoProgressTimer = null;
function ensureGeoSoon() {
  const addrs = S().activities.map(a => a.address).filter(Boolean);
  ensureGeo(addrs, INFO.hotel, () => {
    clearTimeout(geoProgressTimer);
    geoProgressTimer = setTimeout(() => { if (ui.tab === 'map') updateMap(); else if (!dragging && !inputFocused()) renderLibList(); }, 400);
  });
}
function mapPoints() {
  if (ui.mapDay === 'all') return S().activities.filter(a => a.address && a.category !== 'reise').map(a => ({ act: a, order: '•' }));
  let n = 0;
  return dayItems(ui.mapDay).filter(i => i.enabled).map(i => ({ act: actOf(i), time: i.start_min, n: ++n }))
    .filter(p => p.act.address).map((p, idx) => ({ ...p, order: idx + 1 }));
}
async function updateMap() {
  const el = $('#pane-map');
  if (!el.dataset.built) {
    el.dataset.built = '1';
    el.innerHTML = '<div class="cats" id="map-chips"></div><div id="map"></div><div class="card" id="map-list"></div>';
  }
  $('#map-chips').innerHTML = `<button type="button" class="cat-chip ${ui.mapDay === 'all' ? 'active' : ''}" data-mapday="all">Alle Orte</button>` +
    days().map(d => `<button type="button" class="cat-chip ${ui.mapDay === d ? 'active' : ''}" data-mapday="${d}">${dayShort(d)}</button>`).join('');
  const pts = mapPoints();
  $('#map-list').innerHTML = `<h2>Orte</h2>` + (pts.length ? pts.map(p => {
    const d = distFromHotel(p.act);
    return `<div class="place"><div class="grow"><b>${p.time != null ? fmtTime(p.time) + ' · ' : ''}${esc(p.act.name)}</b>
      <span class="small muted">${esc(p.act.address)}${d != null ? ' · ' + d.toFixed(1).replace('.', ',') + ' km vom Hotel (Luftlinie)' : ''}</span></div>
      <div class="row" style="flex:none"><a class="btn sm secondary" target="_blank" rel="noopener" href="${navUrl(p.act.address)}">Navigation</a>
      ${RO() ? '' : `<button type="button" class="btn sm danger" data-del-place="${esc(p.act.id)}" aria-label="${esc(p.act.name)} löschen">🗑 Löschen</button>`}</div></div>`;
  }).join('') : '<p class="muted">Keine Orte mit Adresse für diese Auswahl.</p>');
  try {
    const n = await drawMap($('#map'), pts, INFO.hotel);
    if (!n) $('#map-list').insertAdjacentHTML('afterbegin', '<p class="small muted">Standorte werden gerade ermittelt (OpenStreetMap) …</p>');
  } catch (e) { $('#map-list').insertAdjacentHTML('afterbegin', `<p class="banner warn">${esc(e.message)}</p>`); }
}

/* =====================================================================
   Sheets (Dialog)
   ===================================================================== */
function sheet(html, mount) {
  dlg.guard = null;
  dlg.innerHTML = `<div class="sheet-in">${html}</div>`;
  if (!dlg.open) dlg.showModal();
  if (mount) mount(dlg);
}
// dlg.guard (optional): liefert false, wenn ungespeicherte Änderungen nicht verworfen werden sollen
const confirmClose = () => !dlg.guard || dlg.guard();
dlg.addEventListener('click', e => { if ((e.target === dlg || e.target.closest('[data-close]')) && confirmClose()) dlg.close(); });
dlg.addEventListener('cancel', e => { if (!confirmClose()) e.preventDefault(); });
dlg.addEventListener('close', () => { dlg.guard = null; });
const head = (icon, title, sub = '') => `<div class="sh-head"><span class="ico">${icon}</span><div><h2>${esc(title)}</h2>${sub ? `<div class="muted small" id="sh-sub">${sub}</div>` : ''}</div><button type="button" class="x" data-close aria-label="Schließen">✕</button></div>`;

function infoRows(a) {
  const r = [];
  if (a.hours) r.push(`<div><b>🕘 Zeiten</b>${esc(a.hours)}</div>`);
  if (a.address) r.push(`<div><b>📍 Adresse</b>${esc(a.address)}</div>`);
  if (priceLabel(a)) r.push(`<div><b>💶 Preis</b>${priceLabel(a)}</div>`);
  if (a.notes) r.push(`<div><b>💡 Hinweis</b>${esc(a.notes)}</div>`);
  return r.length ? `<div class="info-rows">${r.join('')}</div>` : '';
}
function linkBtns(a) {
  const out = [];
  if (a.address) out.push(`<a class="btn sm secondary" target="_blank" rel="noopener" href="${navUrl(a.address)}">📍 Navigation</a>`);
  if (safeUrl(a.link)) out.push(`<a class="btn sm secondary" target="_blank" rel="noopener" href="${esc(safeUrl(a.link))}">🔗 Link / Tickets</a>`);
  return out.length ? `<div class="row" style="margin:8px 0">${out.join('')}</div>` : '';
}
function tagsFor(a) {
  const t = [`<span class="tag ${EFFORTS[a.effort || 'leicht'].cls}">${EFFORTS[a.effort || 'leicht'].label}</span>`];
  if (a.weather_dep) t.push('<span class="tag wx">☂︎ Wetterabhängig</span>');
  if (a.indoor) t.push('<span class="tag in">Indoor</span>');
  if (a.optional) t.push('<span class="tag opt">Optional</span>');
  return `<div class="tags">${t.join('')}</div>`;
}
const dayOptions = sel => days().map(d => `<option value="${d}" ${d === sel ? 'selected' : ''}>${dayLong(d)}</option>`).join('');

/* ---------- Eingeplante Aktivität (bearbeiten) ---------- */
// Nur-Lesen-Ansicht (Beobachter): alle Details, keine Eingabefelder, keine Buttons zum Ändern
function openItemView(it) {
  const a = actOf(it), cat = catOf(a.category), st = statusOf(it), act = a.id ? S().activities.find(x => x.id === a.id) : null;
  sheet(`${head(cat.icon, a.name, `${dayLong(it.day_date)} · ${fmtTime(it.start_min)}–${fmtTime(endOf(it))}`)}
    <p class="banner info small">👁 Nur Lesen – mit deinem Zugang kannst du den Plan ansehen, aber nicht ändern.</p>
    ${tagsFor(a)}
    ${a.description ? `<p>${esc(a.description)}</p>` : ''}
    ${infoRows(a)}${linkBtns(a)}
    <dl class="kv">
      <dt>Tag</dt><dd>${dayLong(it.day_date)}</dd>
      <dt>Zeit</dt><dd>${fmtTime(it.start_min)}–${fmtTime(endOf(it))} (${fmtDur(it.duration_min)})</dd>
      <dt>Status</dt><dd>${STATUS[st].icon} ${STATUS[st].label}<br><span class="small muted">${STATUS[st].help}</span></dd>
      ${it.note ? `<dt>Notiz</dt><dd>${esc(it.note)}</dd>` : ''}
    </dl>
    <div class="sheet-actions"><button type="button" class="btn ghost" data-close>Schließen</button></div>
    ${authorBox(it, it, act)}`);
}
function openItem(id) {
  const it = store.find('plan_items', id);
  if (!it) return;
  if (RO()) return openItemView(it);
  const a = actOf(it), cat = catOf(a.category), real = !!a.id;
  const uses = real ? S().items.filter(i => i.activity_id === a.id).length : 0;
  const sub = r => `${dayLong(r.day_date)} · ${fmtTime(r.start_min)}–${fmtTime(endOf(r))}`;
  sheet(`
    ${head(cat.icon, a.name, sub(it))}
    ${tagsFor(a)}
    ${infoRows(a)}${linkBtns(a)}
    <form id="if" novalidate>
      <label class="f">Titel<input id="i-name" maxlength="120" value="${esc(a.name)}" ${real ? '' : 'disabled'}></label>
      <label class="f">Beschreibung<textarea id="i-desc" maxlength="1000" ${real ? '' : 'disabled'}>${esc(a.description || '')}</textarea></label>
      <label class="f">Kategorie<select id="i-cat" ${real ? '' : 'disabled'}>${CATS.map(c => `<option value="${c.id}" ${c.id === a.category ? 'selected' : ''}>${c.icon} ${esc(c.label)}</option>`).join('')}</select></label>
      ${real && uses > 1 ? `<p class="small muted" style="margin:-4px 0 6px">Titel, Beschreibung und Kategorie gelten für die Aktivität und damit für alle ${uses} Einträge im Plan.</p>` : ''}
      <div class="grid2">
        <label class="f">Tag<select id="i-day">${dayOptions(it.day_date)}</select></label>
        <label class="f">Start<input type="time" id="i-start" step="300" value="${fmtTime(it.start_min)}"></label>
      </div>
      <label class="f">Dauer (Minuten)<div class="stepper"><button type="button" id="d-minus" aria-label="15 Minuten kürzer">−15</button>
        <input type="number" id="i-dur" min="5" max="1440" step="5" inputmode="numeric" value="${it.duration_min}"><button type="button" id="d-plus" aria-label="15 Minuten länger">+15</button></div></label>
      <label class="f">Eigene Notiz (z. B. Buchungsnummer)<textarea id="i-note" placeholder="…">${esc(it.note || '')}</textarea></label>
      <fieldset class="statbox" role="radiogroup" aria-label="Status">
        <legend>Status</legend>
        <div class="opt-seg">${Object.entries(STATUS).map(([k, v]) => `<label class="opt"><input type="radio" name="i-st" value="${k}" ${statusOf(it) === k ? 'checked' : ''} ${k === 'done' && !store.caps.v2 ? 'disabled' : ''}><span>${v.icon ? v.icon + ' ' : ''}${v.label}</span></label>`).join('')}</div>
        <p class="small muted" id="i-st-help">${STATUS[statusOf(it)].help}</p>
        ${store.caps.v2 ? '' : '<p class="small muted">„Fertig“ benötigt das Datenbank-Update v2 (siehe README).</p>'}
      </fieldset>
      ${real ? '<button type="button" class="btn secondary wide" id="i-more">Weitere Details (Preis, Adresse, Link …)</button>' : ''}
      <div class="sheet-actions">
        <button type="submit" class="btn primary" id="i-save">Speichern</button>
        <button type="button" class="btn danger" id="rm">Aus Plan entfernen</button>
        <button type="button" class="btn ghost" data-close>Schließen</button>
      </div>
    </form>
    <div id="f-meta">${authorBox(it, it, real ? S().activities.find(x => x.id === it.activity_id) : null)}</div>`,
  d => {
    const q = s => d.querySelector(s);
    const vals = () => ({
      name: q('#i-name').value.trim(), desc: q('#i-desc').value.trim(), cat: q('#i-cat').value,
      day: q('#i-day').value, start: q('#i-start').value, dur: q('#i-dur').value,
      note: q('#i-note').value.trim(), st: (q('input[name=i-st]:checked') || {}).value || 'planned'
    });
    d.querySelectorAll('input[name=i-st]').forEach(r => r.onchange = () => { q('#i-st-help').textContent = STATUS[r.value].help; });
    const initial = JSON.stringify(vals());
    const dirty = () => JSON.stringify(vals()) !== initial;
    d.guard = () => !dirty() || confirm('Ungespeicherte Änderungen verwerfen?');

    const setDur = v => {
      const start = clamp(parseTime(q('#i-start').value), 0, 1439);
      q('#i-dur').value = clamp(Math.round(+v || 60), 5, Math.max(5, 1440 - start));
    };
    q('#d-minus').onclick = () => setDur((+q('#i-dur').value || 60) - 15);
    q('#d-plus').onclick = () => setDur((+q('#i-dur').value || 60) + 15);

    // Speichern: nur geänderte Felder, alles als ein Schritt (ein Klick auf Rückgängig nimmt alles zurück)
    const save = async keepOpen => {
      const cur = store.find('plan_items', id);
      if (!cur) { toast('Dieser Eintrag existiert nicht mehr.', 'err'); d.close(); return false; }
      const A = real ? S().activities.find(x => x.id === cur.activity_id) : null;
      const v = vals();
      if (A && !v.name) { q('#i-name').focus(); toast('Bitte einen Titel eingeben.', 'err'); return false; }
      if (!q('#i-start').value) { q('#i-start').focus(); toast('Bitte eine Startzeit eingeben.', 'err'); return false; }
      const start = clamp(parseTime(v.start), 0, 1439);
      const wanted = clamp(Math.round(+v.dur || cur.duration_min), 5, 1440);
      const dur = Math.min(wanted, 1440 - start);
      const oldSt = statusOf(cur);
      const itemPatch = diff({ day_date: v.day, start_min: start, duration_min: dur, note: v.note || null }, cur);
      if (v.st !== oldSt) Object.assign(itemPatch, statusPatch(v.st));
      const actPatch = A ? diff({ name: v.name, description: v.desc || null, category: v.cat }, A) : {};
      const labels = [];
      if (actPatch.name !== undefined) labels.push('Titel');
      if (actPatch.description !== undefined) labels.push('Beschreibung');
      if (actPatch.category !== undefined) labels.push('Kategorie');
      if (itemPatch.day_date !== undefined) labels.push('Tag');
      if (itemPatch.start_min !== undefined) labels.push('Startzeit');
      if (itemPatch.duration_min !== undefined) labels.push('Dauer');
      if (itemPatch.note !== undefined) labels.push('Notiz');
      if (v.st !== oldSt) labels.push('Status');
      if (!labels.length) { if (!keepOpen) { d.close(); toast('Keine Änderungen'); } return true; }
      const name = (A && v.name) || actOf(cur).name;
      const moved = itemPatch.day_date !== undefined || itemPatch.start_min !== undefined;
      const ops = [];
      if (Object.keys(actPatch).length) ops.push(['activities', A.id, actPatch]);
      if (Object.keys(itemPatch).length) ops.push(['plan_items', cur.id, itemPatch]);
      try {
        const label = labels.length === 1 && labels[0] === 'Status' ? `Status von „${name}“: ${STATUS[oldSt].label} → ${STATUS[v.st].label}`
          : labels.length === 1 ? `${labels[0]} von „${name}“ geändert` : `„${name}“ bearbeitet`;
        await editRows(label, ops, { undo: cur.day_date, redo: v.day });
      } catch (e) { fail(e); return false; }
      store.log(`hat „${name}“ bearbeitet (${labels.join(', ')}${moved ? ` → ${dayShort(v.day)} ${fmtTime(start)}` : ''})`);
      ui.day = v.day; render();
      if (!keepOpen) { d.close(); toast(dur < wanted ? `Gespeichert (Dauer bis Tagesende gekürzt: ${fmtDur(dur)})` : 'Gespeichert'); }
      return true;
    };
    q('#if').onsubmit = ev => { ev.preventDefault(); save(false); };
    const more = q('#i-more');
    if (more) more.onclick = async () => {
      if (dirty() && !(await save(true))) return;
      d.guard = null;
      const act = S().activities.find(x => x.id === store.find('plan_items', id)?.activity_id);
      if (act) openActForm(act);
    };
    q('#rm').onclick = () => {
      if (!confirm(`„${a.name}“ aus dem Plan entfernen? (Bleibt in der Ideen-Bibliothek.)`)) return;
      const cur = store.find('plan_items', id); if (!cur) return d.close();
      const snap = plain(cur), name = actOf(cur).name;
      store.remove('plan_items', id).then(() => {
        record({
          label: `„${name}“ aus dem Plan entfernt`, days: { undo: snap.day_date, redo: snap.day_date },
          undo: () => store.insert('plan_items', { ...snap, version: 1 }),
          redo: () => store.remove('plan_items', snap.id)
        });
        store.log(`hat „${name}“ aus dem Plan entfernt`); d.guard = null; d.close(); toast('Entfernt'); render();
      }).catch(fail);
    };
  });
}

async function moveItem(it, date, min) {
  if (!can()) return;
  if (!it) return;
  const a = actOf(it);
  const start = clamp(min, 0, 1439);
  try {
    await editRows(`„${a.name}“ verschoben`, [['plan_items', it.id, { day_date: date, start_min: start, duration_min: Math.min(it.duration_min, 1440 - start) }]], { undo: it.day_date, redo: date });
    store.log(`hat „${a.name}“ auf ${dayShort(date)} ${fmtTime(start)} verschoben`);
    ui.day = date; render();
    toast(`Verschoben: ${dayShort(date)}, ${fmtTime(start)} Uhr`);
  } catch (e) { fail(e); }
}

// Nach erfolgreichem Einplanen zur neuen Aktivität scrollen (nur dort, nie beim normalen Tageswechsel)
function revealNew(id) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const b = document.querySelector(`#pane-plan .block[data-id="${id}"]`);
    if (!b || !b.offsetParent) return;
    b.classList.add('flash');
    const r = b.getBoundingClientRect();
    const barB = ($('#daybar') || { getBoundingClientRect: () => ({ bottom: 0 }) }).getBoundingClientRect().bottom;
    if (r.top < barB + 8 || r.bottom > innerHeight - 72) {
      window.scrollTo({ top: Math.max(0, window.scrollY + r.top - Math.max(barB + 12, (innerHeight - Math.min(r.height, 240)) / 2)), behavior: 'smooth' });
    }
  }));
}

async function planActivity(act, date, start, dur, opts = {}) {
  if (!can()) return null;
  const duration = clamp(dur || act.duration_min, 5, 1440);
  const s = clamp(start, 0, 1440 - Math.min(duration, 1435));
  try {
    const [row] = await store.insert('plan_items', { activity_id: act.id, day_date: date, start_min: s, duration_min: Math.min(duration, 1440 - s), enabled: true, status: 'planned', note: null });
    const snap = plain(row);
    const cmd = {
      label: `„${act.name}“ eingeplant`, days: { undo: date, redo: date },
      undo: () => store.remove('plan_items', snap.id),
      redo: () => store.insert('plan_items', { ...snap, version: 1 })
    };
    if (!opts.defer) record(cmd);
    store.log(`hat „${act.name}“ auf ${dayShort(date)} ${fmtTime(s)} eingeplant`);
    ui.day = date; render();
    toast(`Eingeplant: ${dayShort(date)}, ${fmtTime(s)} Uhr`);
    revealNew(snap.id);
    return { row, cmd };
  } catch (e) { fail(e); return null; }
}

/* ---------- Auswahl: Aktivität einplanen (Tippen in freie Zeit / FAB) ---------- */
function openPicker(date, start) {
  if (!can()) return;
  sheet(`${head('🗓️', 'Aktivität einplanen', `${dayLong(date)} · ${fmtTime(start)} Uhr`)}
    <button type="button" class="btn secondary wide" id="pk-new" style="margin-bottom:10px">＋ Neue Aktivität erstellen</button>
    <div class="search"><input class="input" id="pk-q" type="search" placeholder="Suchen …"></div>
    <div id="pk-list"></div>`,
  d => {
    const list = () => {
      const q = d.querySelector('#pk-q').value.trim().toLowerCase();
      const as = S().activities.filter(a => !q || (a.name + ' ' + (a.description || '')).toLowerCase().includes(q));
      d.querySelector('#pk-list').innerHTML = as.map(a => `<button type="button" class="pick" data-a="${a.id}"><span style="font-size:1.5rem">${catOf(a.category).icon}</span>
        <span class="grow"><b>${esc(a.name)}</b><span class="small muted">${fmtDur(a.duration_min)}${priceLabel(a) ? ' · ' + priceLabel(a) : ''}</span></span></button>`).join('') || '<p class="muted">Nichts gefunden.</p>';
    };
    list();
    d.querySelector('#pk-q').oninput = list;
    d.querySelector('#pk-list').onclick = e => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      const a = S().activities.find(x => x.id === b.dataset.a);
      d.close(); planActivity(a, date, start);
    };
    d.querySelector('#pk-new').onclick = () => openActForm(null, { plan: { date, start } });
  });
}

/* ---------- Einplanen aus der Bibliothek ---------- */
function openPlanSheet(actId) {
  if (!can()) return;
  const a = S().activities.find(x => x.id === actId); if (!a) return;
  const def = ui.day || days()[0];
  sheet(`${head(catOf(a.category).icon, a.name, 'Einplanen')}
    <label class="f">Tag<select id="p-day">${dayOptions(def)}</select></label>
    <div class="grid2">
      <label class="f">Startzeit<input type="time" id="p-time" step="300" value="${fmtTime(findFreeStart(def, a.duration_min))}"></label>
      <label class="f">Dauer (Min.)<input type="number" id="p-dur" min="5" max="1440" step="5" value="${a.duration_min}"></label>
    </div>
    <button type="button" class="btn wide" id="p-go">Einplanen</button>`,
  d => {
    const q = s => d.querySelector(s);
    q('#p-day').onchange = () => { q('#p-time').value = fmtTime(findFreeStart(q('#p-day').value, +q('#p-dur').value || a.duration_min)); };
    q('#p-go').onclick = () => { d.close(); planActivity(a, q('#p-day').value, parseTime(q('#p-time').value), +q('#p-dur').value); };
  });
}

/* Aktivität/Ort löschen (mit Rückfrage, rückgängig machbar) – von Bibliothek und Karte genutzt */
function deleteActivity(a, done) {
  if (!can()) return;
  const where = S().items.filter(i => i.activity_id === a.id);
  const n = where.length;
  if (!confirm(`„${a.name}“ löschen?${n ? ` Sie ist ${n}× eingeplant, diese Einträge werden ebenfalls entfernt.` : ''}\nDas lässt sich mit „Rückgängig“ zurücknehmen.`)) return;
  const snapAct = plain(a), snapItems = plain(where);
  store.remove('activities', a.id).then(() => {
    record({
      label: `Aktivität „${a.name}“ gelöscht`, days: { undo: snapItems[0] && snapItems[0].day_date, redo: null },
      undo: async () => { await store.insert('activities', { ...snapAct, version: 1 }, { restore: true }); if (snapItems.length) await store.insert('plan_items', snapItems.map(i => ({ ...i, version: 1 })), { restore: true }); },
      redo: () => store.remove('activities', snapAct.id)
    });
    store.log(`hat die Aktivität „${a.name}“ gelöscht`); if (done) done(); toast('Gelöscht'); render();
  }).catch(fail);
}

/* ---------- Aktivität (Bibliothek) ---------- */
function openAct(id) {
  const a = S().activities.find(x => x.id === id); if (!a) return;
  const where = S().items.filter(i => i.activity_id === a.id);
  sheet(`${head(catOf(a.category).icon, a.name, esc(catOf(a.category).label) + ' · ' + fmtDur(a.duration_min))}
    ${imgOk(a.image_url) ? `<img src="${esc(a.image_url)}" alt="" style="width:100%;max-height:200px;object-fit:cover;border-radius:14px;margin:6px 0">` : ''}
    ${tagsFor(a)}
    ${a.description ? `<p>${esc(a.description)}</p>` : ''}
    ${infoRows(a)}${linkBtns(a)}
    ${where.length ? `<p class="small"><b>Eingeplant:</b> ${where.map(i => `${dayShort(i.day_date)} ${fmtTime(i.start_min)}${statusOf(i) === 'planned' ? '' : ` (${STATUS[statusOf(i)].label.toLowerCase()})`}`).join(', ')}</p>` : ''}
    ${RO() ? '<div class="sheet-actions"><button type="button" class="btn ghost" data-close>Schließen</button></div>' : `<div class="row"><button type="button" class="btn grow" id="a-plan">Einplanen</button>
      <button type="button" class="btn secondary" id="a-edit">Bearbeiten</button>
      <button type="button" class="btn danger" id="a-del">Löschen</button></div>`}
    ${authorBox(a, a)}`,
  d => {
    if (RO()) return;
    d.querySelector('#a-plan').onclick = () => openPlanSheet(a.id);
    d.querySelector('#a-edit').onclick = () => openActForm(a);
    d.querySelector('#a-del').onclick = () => deleteActivity(a, () => d.close());
  });
}

/* ---------- Formular: Aktivität erstellen / bearbeiten ---------- */
function openActForm(act, preset = {}) {
  if (!can()) return;
  const a = act || { name: '', description: '', category: 'sonstiges', duration_min: 60, price: null, price_flat: false, address: '', hours: '', link: '', notes: '', effort: 'leicht', weather_dep: false, indoor: false, optional: false, image_url: '' };
  let imageData = null;
  sheet(`${head('✏️', act ? 'Aktivität bearbeiten' : 'Neue Aktivität')}
    <form id="af" novalidate>
      <label class="f">Name *<input id="a-name" required maxlength="120" value="${esc(a.name)}" placeholder="z. B. Schlittenfahrt"></label>
      <label class="f">Beschreibung<textarea id="a-desc" maxlength="1000">${esc(a.description || '')}</textarea></label>
      <div class="grid2">
        <label class="f">Kategorie<select id="a-cat">${CATS.map(c => `<option value="${c.id}" ${c.id === a.category ? 'selected' : ''}>${c.icon} ${esc(c.label)}</option>`).join('')}</select></label>
        <label class="f">Dauer (Minuten)<input id="a-dur" type="number" min="5" max="1440" step="5" inputmode="numeric" value="${a.duration_min}"></label>
      </div>
      <div class="grid2">
        <label class="f">Preis in € (optional)<input id="a-price" type="number" min="0" step="0.5" inputmode="decimal" value="${a.price ?? ''}"></label>
        <label class="f">Anstrengung<select id="a-eff">${Object.entries(EFFORTS).map(([k, v]) => `<option value="${k}" ${k === a.effort ? 'selected' : ''}>${v.label}</option>`).join('')}</select></label>
      </div>
      <label class="check"><input type="checkbox" id="a-flat" ${a.price_flat ? 'checked' : ''}> Pauschalpreis (nicht pro Person), z. B. Parkplatz</label>
      <label class="f">Standort / Adresse (für Karte und Navigation)<input id="a-addr" maxlength="200" value="${esc(a.address || '')}" placeholder="Straße, PLZ Ort"></label>
      <label class="f">Öffnungszeiten<input id="a-hours" maxlength="200" value="${esc(a.hours || '')}"></label>
      <label class="f">Link (Tickets, Website)<input id="a-link" type="url" inputmode="url" maxlength="500" value="${esc(a.link || '')}" placeholder="https://…"></label>
      <label class="f">Zusätzliche Hinweise<textarea id="a-notes" maxlength="1000">${esc(a.notes || '')}</textarea></label>
      <label class="check"><input type="checkbox" id="a-wx" ${a.weather_dep ? 'checked' : ''}> Wetterabhängig</label>
      <label class="check"><input type="checkbox" id="a-in" ${a.indoor ? 'checked' : ''}> Indoor (gut bei schlechtem Wetter)</label>
      <label class="check"><input type="checkbox" id="a-opt" ${a.optional ? 'checked' : ''}> Optional</label>
      <label class="f">Bild (Foto auswählen oder Bild-Link)<input id="a-file" type="file" accept="image/*"></label>
      <input class="input" id="a-img" type="url" placeholder="https://… (Bild-Link, optional)" value="${esc(imgOk(a.image_url) && !/^data:/.test(a.image_url) ? a.image_url : '')}">
      <div class="row" style="margin-top:14px"><button type="submit" class="btn grow">Speichern</button><button type="button" class="btn ghost" data-close>Abbrechen</button></div>
    </form>
    ${act ? authorBox(act, act) : ''}`,
  d => {
    const q = s => d.querySelector(s);
    q('#a-file').onchange = e => {
      const f = e.target.files[0]; if (!f) return;
      const img = new Image(), url = URL.createObjectURL(f);
      img.onload = () => {
        const k = Math.min(1, 640 / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        imageData = c.toDataURL('image/jpeg', 0.72); URL.revokeObjectURL(url);
        toast('Bild übernommen');
      };
      img.onerror = () => toast('Bild konnte nicht gelesen werden.', 'err');
      img.src = url;
    };
    q('#af').onsubmit = async ev => {
      ev.preventDefault();
      const name = q('#a-name').value.trim();
      if (!name) { q('#a-name').focus(); return toast('Bitte einen Namen eingeben.', 'err'); }
      const link = q('#a-link').value.trim();
      if (link && !safeUrl(link)) return toast('Der Link muss mit http:// oder https:// beginnen.', 'err');
      const imgUrl = q('#a-img').value.trim();
      if (imgUrl && !safeUrl(imgUrl)) return toast('Der Bild-Link muss mit http:// oder https:// beginnen.', 'err');
      const price = q('#a-price').value === '' ? null : Math.max(0, +q('#a-price').value);
      const obj = {
        name, description: q('#a-desc').value.trim() || null, category: q('#a-cat').value,
        duration_min: clamp(Math.round(+q('#a-dur').value || 60), 5, 1440), price, price_flat: q('#a-flat').checked,
        address: q('#a-addr').value.trim() || null, hours: q('#a-hours').value.trim() || null, link: link || null,
        notes: q('#a-notes').value.trim() || null, effort: q('#a-eff').value,
        weather_dep: q('#a-wx').checked, indoor: q('#a-in').checked, optional: q('#a-opt').checked,
        image_url: imageData || imgUrl || (act && act.image_url) || null
      };
      if (!imgUrl && !imageData && act && /^https?:/.test(act.image_url || '')) obj.image_url = null; // Bild-Link wurde geleert
      try {
        if (act) {
          const patch = diff(obj, store.find('activities', act.id) || act);
          if (!Object.keys(patch).length) { toast('Keine Änderungen'); return d.close(); }
          await editRows(`Aktivität „${name}“ bearbeitet`, [['activities', act.id, patch]], null);
          store.log(`hat die Aktivität „${name}“ bearbeitet`); toast('Gespeichert'); d.close(); render();
        } else {
          const [row] = await store.insert('activities', obj);
          const snapA = plain(row);
          const cmdA = {
            label: `Aktivität „${name}“ hinzugefügt`,
            undo: () => store.remove('activities', snapA.id),
            redo: () => store.insert('activities', { ...snapA, version: 1 })
          };
          store.log(`hat die Aktivität „${name}“ hinzugefügt`);
          d.close(); toast('Zur Bibliothek hinzugefügt');
          if (preset.plan) {
            const r = await planActivity(row, preset.plan.date, preset.plan.start, undefined, { defer: true });
            if (r) record({
              label: `„${name}“ erstellt und eingeplant`, days: r.cmd.days,
              undo: async () => { await r.cmd.undo(); await cmdA.undo(); },
              redo: async () => { await cmdA.redo(); await r.cmd.redo(); }
            });
            else record(cmdA);
          } else record(cmdA);
          render();
        }
        ensureGeoSoon();
      } catch (e) { fail(e); }
    };
  });
}

/* ---------- Zugang verwalten (nur Bearbeiter): Einladungslinks + Teilnehmer ---------- */
const inviteUrl = code => location.origin + location.pathname + '?trip=' + code;
const copyText = async (text, input) => {
  try { await navigator.clipboard.writeText(text); }
  catch { if (input) { input.select(); document.execCommand('copy'); } }
  toast('Link kopiert');
};
const LINKS = {
  editor: { icon: '✏️', title: 'Bearbeiter-Link', text: 'Darf den Plan bearbeiten: Aktivitäten hinzufügen, ändern, verschieben, löschen, Status und Tage ändern. Nur an Personen geben, denen du vertraust.' },
  viewer: { icon: '👁', title: 'Beobachter-Link', text: 'Darf den ganzen Plan ansehen, aber nichts ändern.' }
};

function openAccess() {
  if (!canManage()) return;
  if (!store.caps.roles) {             // Datenbank-Update v3 fehlt: bisheriges Verhalten (ein Link für alle)
    const link = inviteUrl(S().trip.invite_code);
    return sheet(`${head('🔗', 'Mitreisende einladen')}
      <p class="banner warn small">Das Datenbank-Update v3 (Rollen) fehlt. Bis dahin gibt es nur den bisherigen Link, mit dem alle bearbeiten können. Siehe README.</p>
      <input class="input" readonly id="inv" value="${esc(link)}">
      <div class="row" style="margin-top:8px"><button type="button" class="btn grow" id="inv-copy">Link kopieren</button></div>`,
    d => { d.querySelector('#inv-copy').onclick = () => copyText(link, d.querySelector('#inv')); });
  }
  let pend = null;                      // { role, kind: 'off' | 'new' } – Rückfrage läuft
  sheet(`${head('🔗', 'Zugang & Einladungen', 'Nur Bearbeiter sehen diesen Bereich')}<div id="acc-body"><p class="muted">Lade …</p></div>`, d => {
    const body = d.querySelector('#acc-body');
    const draw = async () => {
      let inv, mem;
      try { [inv, mem] = await Promise.all([store.getInvites(), store.listMembers()]); }
      catch (e) { body.innerHTML = `<p class="banner warn">${esc(e.message)}</p>`; return; }
      const cnt = r => mem.filter(m => m.role === r).length;
      const sec = role => {
        const L = LINKS[role], i = inv.find(x => x.role === role), on = !!(i && i.active);
        const state = !i ? ['Nicht erstellt', 'off'] : on ? ['Aktiv', 'on'] : ['Deaktiviert', 'off'];
        const p = pend && pend.role === role ? pend : null;
        return `<section class="acc" data-role="${role}">
          <h3>${L.icon} ${L.title} <span class="pill ${state[1]}">${state[0]}</span></h3>
          <p class="small muted">${L.text}</p>
          ${on ? `<input class="input" readonly value="${esc(inviteUrl(i.code))}" aria-label="${L.title}">
            <div class="row"><button type="button" class="btn sm grow" data-copy>Kopieren</button>
            ${navigator.share ? '<button type="button" class="btn sm secondary" data-share>Teilen …</button>' : ''}</div>`
            : '<p class="small muted">Mit diesem Zugang kann derzeit niemand beitreten.</p>'}
          <div class="row" style="margin-top:8px">
            ${on ? '<button type="button" class="btn sm secondary" data-off>Deaktivieren</button>' : `<button type="button" class="btn sm" data-on>${i ? 'Wieder aktivieren' : 'Link erstellen'}</button>`}
            <button type="button" class="btn sm secondary" data-new>Neu generieren</button>
          </div>
          ${p ? `<div class="confirm">
            <p><b>${p.kind === 'off' ? 'Link deaktivieren?' : 'Neuen Link erzeugen?'}</b> ${p.kind === 'off' ? 'Niemand kann danach mit diesem Link beitreten.' : 'Der bisherige Link funktioniert danach nicht mehr.'}</p>
            ${cnt(role) ? `<label class="chk"><input type="checkbox" id="c-rm"> Auch die ${cnt(role)} bereits beigetretenen ${role === 'editor' ? 'Bearbeiter' : 'Beobachter'} sperren</label>
              <p class="small muted">Ohne Haken behalten sie ihren Zugang, nur neue Personen können den alten Link nicht mehr nutzen.</p>` : ''}
            <div class="row"><button type="button" class="btn sm danger" data-ok>Bestätigen</button><button type="button" class="btn sm ghost" data-cancel>Abbrechen</button></div></div>` : ''}
        </section>`;
      };
      body.innerHTML = `
        <p class="small muted">Die Rechte werden in der Datenbank geprüft: Beobachter können auch mit technischen Tricks nichts ändern. Wer den Bearbeiter-Link hat, kann den Plan bearbeiten und diesen Bereich sehen, behandle ihn vertraulich.</p>
        ${sec('editor')}${sec('viewer')}
        <section class="acc"><h3>👥 Teilnehmer <span class="pill on">${mem.length}</span></h3>
          <ul class="members">${mem.map(m => `<li data-uid="${esc(m.user_id)}">
            <span class="grow"><b>${esc(m.display_name || 'Ohne Namen')}</b>${m.is_me ? ' (du)' : ''}<br><span class="small muted">beigetreten ${stamp(m.joined_at)}</span></span>
            ${m.role === 'admin' || m.is_me ? `<span class="pill on">${m.role === 'admin' ? 'Ersteller' : ROLE[m.role]}</span>` :
              `<select data-role-sel aria-label="Rolle von ${esc(m.display_name || 'Teilnehmer')}"><option value="editor" ${m.role === 'editor' ? 'selected' : ''}>Bearbeiter</option><option value="viewer" ${m.role === 'viewer' ? 'selected' : ''}>Beobachter</option></select>
               <button type="button" class="btn sm danger" data-kick>Entfernen</button>`}</li>`).join('')}</ul></section>
        ${store.mode === 'local' ? '<p class="banner warn small">Lokaler Testmodus: Jeder Browser-Tab zählt als eigene Person; die Links funktionieren nur in diesem Browser.</p>' : ''}`;
      const act = async fn => { try { await fn(); } catch (e) { fail(e); } pend = null; draw(); };
      body.querySelectorAll('.acc[data-role]').forEach(el => {
        const role = el.dataset.role, i = inv.find(x => x.role === role);
        const q = s => el.querySelector(s);
        if (q('[data-copy]')) q('[data-copy]').onclick = () => copyText(inviteUrl(i.code), q('input'));
        if (q('[data-share]')) q('[data-share]').onclick = () => navigator.share({ title: S().trip.name, text: 'Allgäu-Reiseplan (' + (role === 'viewer' ? 'nur ansehen' : 'mitplanen') + '):', url: inviteUrl(i.code) }).catch(() => {});
        if (q('[data-on]')) q('[data-on]').onclick = () => act(async () => { await store.setInviteActive(role, true, false); toast('Link aktiviert'); });
        if (q('[data-off]')) q('[data-off]').onclick = () => { pend = { role, kind: 'off' }; draw(); };
        q('[data-new]').onclick = () => { pend = { role, kind: 'new' }; draw(); };
        if (q('[data-cancel]')) q('[data-cancel]').onclick = () => { pend = null; draw(); };
        if (q('[data-ok]')) q('[data-ok]').onclick = () => {
          const rm = !!(q('#c-rm') && q('#c-rm').checked), kind = pend.kind;
          act(async () => {
            if (kind === 'off') await store.setInviteActive(role, false, rm); else await store.rotateInvite(role, rm);
            toast(kind === 'off' ? 'Link deaktiviert' : 'Neuer Link erzeugt');
          });
        };
      });
      body.querySelectorAll('.members li').forEach(li => {
        const sel = li.querySelector('[data-role-sel]'), kick = li.querySelector('[data-kick]');
        if (sel) sel.onchange = () => act(async () => { await store.setMemberRole(li.dataset.uid, sel.value); toast('Rolle geändert'); });
        if (kick) kick.onclick = () => { if (confirm('Diesen Teilnehmer entfernen? Er verliert sofort den Zugriff.')) act(async () => { await store.removeMember(li.dataset.uid); toast('Entfernt'); }); };
      });
    };
    draw();
  });
}
function openName() {
  sheet(`${head('👤', 'Dein Name')}
    <label class="f">Name<input id="n-name" maxlength="30" value="${esc(store.user)}"></label>
    <button type="button" class="btn wide" id="n-go">Speichern</button>`,
  d => {
    d.querySelector('#n-go').onclick = () => {
      const n = d.querySelector('#n-name').value.trim(); if (!n) return;
      localStorage.setItem('atp-name', n); store.setName(n); d.close(); render();
    };
  });
}

/* =====================================================================
   Meta (Tagesnotiz, Tagesfenster) / Tage
   ===================================================================== */
async function setMeta(date, patch) {
  if (!can()) return;
  try {
    const m = metaOf(date);
    if (m) await store.update('day_meta', m.id, patch);
    else {
      try { await store.insert('day_meta', { day_date: date, note: '', start_min: 420, end_min: 1260, ...patch }); }
      catch (e) {
        if (e && (e.code === '23505' || /duplicate/i.test(e.message || ''))) { await store.resync(); const m2 = metaOf(date); if (m2) await store.update('day_meta', m2.id, patch); }
        else throw e;
      }
    }
  } catch (e) { fail(e); }
}
async function addDay() {
  if (!can()) return;
  const t = S().trip, date = addDays(t.start_date, t.num_days), prevLast = days()[t.num_days - 1];
  try {
    await store.update('trips', t.id, { num_days: t.num_days + 1 });
    store.log('hat einen Reisetag hinzugefügt');
    ui.day = date; render();
    if (store.caps.v2) record({
      label: `Tag ${dayShort(date)} hinzugefügt`, days: { undo: prevLast, redo: date },
      undo: async () => {
        if (dayItems(date).length) throw new Error('Der Tag enthält inzwischen Aktivitäten und wird nicht gelöscht.');
        await store.deleteDay(date, false);
      },
      redo: async () => {
        const cur = S().trip;
        if (addDays(cur.start_date, cur.num_days) !== date) throw new Error('Der Tag kann nicht mehr an dieser Stelle hinzugefügt werden.');
        await store.update('trips', cur.id, { num_days: cur.num_days + 1 });
      }
    });
  } catch (e) { fail(e); }
}

/* ---------- Zusätzlichen Tag löschen (mit Sicherheitsabfrage) ---------- */
async function openDayDelete(date) {
  if (!can()) return;
  if (!canDeleteDay(date)) return toast(dayProtectedWhy(date), 'err');
  try { await store.resync(); } catch {}
  if (!canDeleteDay(date)) return render();
  const its = dayItems(date), n = its.length;
  sheet(`${head('🗑️', `${dayLong(date)} löschen?`)}
    ${n ? `<div class="banner warn"><b>Achtung:</b> An diesem Tag ${n === 1 ? 'ist 1 Aktivität' : `sind ${n} Aktivitäten`} eingeplant. Sie werden mit dem Tag aus dem Plan entfernt.</div>
      <ul class="dd-list">${its.slice(0, 8).map(i => `<li>${fmtTime(i.start_min)} · ${esc(actOf(i).name)}</li>`).join('')}${n > 8 ? `<li class="muted">… und ${n - 8} weitere</li>` : ''}</ul>`
      : '<p>Dieser Tag ist leer.</p>'}
    <p class="small muted">${n ? 'Die Aktivitäten selbst bleiben in der Ideen-Bibliothek und können neu eingeplant werden. ' : ''}Mit „Rückgängig“ (oben) lässt sich das Löschen zurücknehmen. Die Tage 21.–23.12. sind geschützt.</p>
    <div class="sheet-actions two">
      <button type="button" class="btn danger" id="dd-go">${n ? `Tag samt ${n === 1 ? '1 Aktivität' : `${n} Aktivitäten`} löschen` : 'Tag löschen'}</button>
      <button type="button" class="btn ghost" data-close>Abbrechen</button></div>`,
  d => {
    d.querySelector('#dd-go').onclick = async ev => {
      ev.target.disabled = true;
      try { await store.resync(); } catch {}
      if (dayItems(date).length !== n) { toast('Der Tag wurde inzwischen verändert. Bitte erneut prüfen.', 'err'); return openDayDelete(date); }
      d.close(); deleteDayFlow(date);
    };
  });
}
async function deleteDayFlow(date) {
  if (!canDeleteDay(date)) return toast(dayProtectedWhy(date), 'err');
  const snapItems = plain(dayItems(date)), snapMeta = metaOf(date) ? plain(metaOf(date)) : null, n = snapItems.length;
  const before = days()[dayIdx(date) - 1];
  try { await store.deleteDay(date, n > 0); }
  catch (e) { render(); return fail(e); }
  store.log(`hat den Tag ${dayShort(date)} gelöscht${n ? ` (${n} Aktivität${n === 1 ? '' : 'en'} aus dem Plan entfernt)` : ''}`);
  if (ui.day === date) ui.day = before;
  if (ui.mapDay === date) ui.mapDay = 'all';
  record({
    label: `Tag ${dayShort(date)} gelöscht`, days: { undo: date, redo: before },
    undo: async () => {
      const t = S().trip;
      if (addDays(t.start_date, t.num_days) !== date) throw new Error('Der Tag kann nicht mehr an dieser Stelle wiederhergestellt werden.');
      await store.update('trips', t.id, { num_days: t.num_days + 1 });
      try {
        if (snapMeta) await store.insert('day_meta', { ...snapMeta, version: 1 }, { restore: true });
        if (snapItems.length) await store.insert('plan_items', snapItems.map(i => ({ ...i, version: 1 })), { restore: true });
      } catch (e) { try { await store.deleteDay(date, true); } catch {} throw e; }
    },
    redo: async () => {
      if (dayItems(date).length !== snapItems.length) throw new Error('Der Tag wurde inzwischen verändert und wird nicht gelöscht.');
      await store.deleteDay(date, snapItems.length > 0);
    }
  });
  render();
  toast(n ? `Tag gelöscht (${n} Aktivität${n === 1 ? '' : 'en'} entfernt)` : 'Tag gelöscht');
}

/* =====================================================================
   Ereignisse
   ===================================================================== */
function bind() {
  document.addEventListener('click', onClick);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender && !dragging && !inputFocused()) render(); }, 60));
  document.addEventListener('dragstart', e => { if (e.target.closest && e.target.closest('.block,.tile')) e.preventDefault(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { store.resync().catch(() => {}); loadWeather().then(render); }
  });
  document.addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    const redo = (k === 'z' && e.shiftKey) || (k === 'y' && !e.metaKey);
    const undo = k === 'z' && !e.shiftKey;
    if (!undo && !redo) return;
    const a = document.activeElement;       // in Textfeldern gilt das normale Rückgängig des Browsers
    if (a && (a.isContentEditable || a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|range|file)$/.test(a.type)))) return;
    if (dlg.open || dragging || RO()) return;
    e.preventDefault();
    stepHistory(undo ? 'undo' : 'redo');
  });
  initDrag();
  $('#btn-undo').onclick = () => stepHistory('undo');
  $('#btn-redo').onclick = () => stepHistory('redo');
  renderHistory();
  $('#btn-invite').onclick = () => canManage() && openAccess();
  $('#btn-user').onclick = openName;
}

function onClick(e) {
  const t = e.target; let el;
  if (dlg.open && dlg.contains(t)) return;
  if ((el = t.closest('[data-tab]'))) return setTab(el.dataset.tab);
  if ((el = t.closest('[data-del-day]'))) return RO() ? null : openDayDelete(el.dataset.delDay);
  if ((el = t.closest('[data-day]'))) { ui.day = el.dataset.day; return render(); }   // bewusst ohne Scrollen
  if (t.closest('[data-act="add-day"]')) return RO() ? null : addDay();
  if (t.closest('[data-act="invite"]')) return canManage() ? openAccess() : null;
  if ((el = t.closest('[data-persons]'))) { ui.persons = +el.dataset.persons; localStorage.setItem('atp-persons', ui.persons); return render(); }
  if ((el = t.closest('[data-del-place]'))) { if (RO()) return; const a = S().activities.find(x => x.id === el.dataset.delPlace); if (a) deleteActivity(a); return; }
  if ((el = t.closest('[data-mapday]'))) { ui.mapDay = el.dataset.mapday; return updateMap(); }
  if ((el = t.closest('[data-cat]'))) { ui.cat = el.dataset.cat; return renderLib(); }
  if ((el = t.closest('[data-quick]'))) { if (RO()) return; const a = S().activities.find(x => x.id === el.dataset.quick); return a && planActivity(a, ui.day, findFreeStart(ui.day, a.duration_min)); }
  if (t.closest('#fab')) {
    if (RO()) return;
    if (ui.tab === 'plan' && !matchMedia('(min-width:1000px)').matches) return openPicker(ui.day, findFreeStart(ui.day, 60));
    return openActForm(null);
  }
  if (t.closest('.grip')) return;
  if ((el = t.closest('#pane-plan .block'))) return openItem(el.dataset.id);
  if ((el = t.closest('#pane-plan .tl-lanes'))) {
    if (RO()) return;
    const r = el.getBoundingClientRect();
    const m = clamp(snap(+el.dataset.s + (e.clientY - r.top) / PPM, 15), 0, 1380);
    return openPicker(el.dataset.date, m);
  }
  if ((el = t.closest('[data-plan-act]'))) return RO() ? null : openPlanSheet(el.closest('[data-id]').dataset.id);
  if ((el = t.closest('[data-open-act]'))) return openAct(el.closest('[data-id]').dataset.id);
}

const saveNote = debounce((date, v) => setMeta(date, { note: v }), 700);
function onInput(e) {
  const t = e.target;
  if (t.id === 'lib-q') { ui.q = t.value; renderLibList(); }
  else if (t.id === 'day-note') saveNote(ui.day, t.value);
}
function onChange(e) {
  const t = e.target;
  if (t.id === 'day-note') setMeta(ui.day, { note: t.value });
  else if (t.id === 'win-s' || t.id === 'win-e') {
    const s = parseTime($('#win-s').value), en = parseTime($('#win-e').value) || 1440;
    if (en - s < 60) return toast('Tagesfenster muss mindestens 1 Stunde lang sein.', 'err');
    setMeta(ui.day, { start_min: clamp(s, 0, 1380), end_min: clamp(en, 60, 1440) });
  }
}

/* =====================================================================
   Drag-and-drop (Maus: ganzer Block; Touch: Griff ⠿) – Zeitblöcke und Bibliothekskacheln
   ===================================================================== */
function initDrag() {
  document.addEventListener('pointerdown', e => {
    if (RO() || e.button > 0 || (dlg.open && dlg.contains(e.target))) return;
    const block = e.target.closest('#pane-plan .block');
    const tile = e.target.closest('#pane-lib .tile');
    if (block && e.target.closest('.grip')) return startDrag(e, { kind: 'item', id: block.dataset.id, el: block }, true);
    if (block && e.pointerType === 'mouse') return startDrag(e, { kind: 'item', id: block.dataset.id, el: block }, false);
    if (tile && e.pointerType === 'mouse' && !e.target.closest('button,input,a') &&
        matchMedia('(min-width:1000px)').matches && (ui.tab === 'plan' || ui.tab === 'lib'))
      return startDrag(e, { kind: 'act', id: tile.dataset.id, el: tile }, false);
  });
}

function startDrag(e, src, immediate) {
  const pid = e.pointerId, sx = e.clientX, sy = e.clientY;
  const r = src.el.getBoundingClientRect();
  const offX = src.kind === 'item' ? sx - r.left : 40, offY = src.kind === 'item' ? sy - r.top : 18;
  let on = false, ghost = null, target = null, raf = 0, last = { x: sx, y: sy };
  const durOf = () => src.kind === 'item' ? (store.find('plan_items', src.id) || {}).duration_min || 60 : (S().activities.find(a => a.id === src.id) || {}).duration_min || 60;

  const place = () => {
    ghost.style.left = last.x - offX + 'px'; ghost.style.top = last.y - offY + 'px';
    const hit = document.elementFromPoint(last.x, last.y);
    $$('.day-chip.drop').forEach(c => c.classList.remove('drop'));
    $$('.drop-line').forEach(x => x.remove());
    target = null;
    if (!hit) return;
    const chip = hit.closest('.day-chip[data-day]');
    if (chip) { chip.classList.add('drop'); target = { type: 'chip', date: chip.dataset.day }; return; }
    const lanes = hit.closest('.tl-lanes');
    if (lanes) {
      const rect = lanes.getBoundingClientRect(), s = +lanes.dataset.s;
      const dur = durOf();
      let m = snap(s + (last.y - offY - rect.top) / PPM, 5);
      m = clamp(m, 0, Math.max(0, 1440 - Math.min(dur, 60)));
      target = { type: 'lane', date: lanes.dataset.date, min: m };
      const line = document.createElement('div');
      line.className = 'drop-line'; line.style.top = (m - s) * PPM + 'px';
      line.innerHTML = `<span>${fmtTime(m)}</span>`;
      lanes.appendChild(line);
    }
  };
  const tick = () => {
    if (!on) return;
    const barB = ($('#daybar') || { getBoundingClientRect: () => ({ bottom: 100 }) }).getBoundingClientRect().bottom;
    let dy = 0;
    if (last.y > barB && last.y < barB + 60) dy = -Math.ceil((barB + 60 - last.y) / 6);
    else if (last.y > innerHeight - 140 && last.y < innerHeight - 70) dy = Math.ceil((last.y - (innerHeight - 140)) / 6);
    if (dy) { window.scrollBy(0, dy); place(); }
    raf = requestAnimationFrame(tick);
  };
  const begin = () => {
    on = true; dragging = true;
    document.body.classList.add('dragging');
    if (src.kind === 'item') {
      ghost = src.el.cloneNode(true); ghost.classList.add('drag-ghost'); ghost.classList.remove('dragsrc');
      ghost.style.width = r.width + 'px'; ghost.style.height = r.height + 'px';
      src.el.classList.add('dragsrc');
    } else {
      const a = S().activities.find(x => x.id === src.id);
      ghost = document.createElement('div');
      ghost.className = `drag-ghost tile cat-${a.category}`; ghost.textContent = `${catOf(a.category).icon} ${a.name}`;
    }
    document.body.appendChild(ghost);
    tick();
  };
  const move = ev => {
    if (ev.pointerId !== pid) return;
    last = { x: ev.clientX, y: ev.clientY };
    if (!on) {
      if (!immediate && Math.hypot(last.x - sx, last.y - sy) < 6) return;
      begin();
    }
    ev.preventDefault();
    place();
  };
  const cleanup = () => {
    window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel);
    cancelAnimationFrame(raf);
    if (ghost) ghost.remove();
    $$('.day-chip.drop').forEach(c => c.classList.remove('drop'));
    $$('.drop-line').forEach(x => x.remove());
    src.el.classList.remove('dragsrc');
    document.body.classList.remove('dragging');
    dragging = false;
  };
  const up = async ev => {
    if (ev.pointerId !== pid) return;
    const was = on, t = target;
    cleanup();
    if (was) {
      const blocker = x => { x.stopPropagation(); x.preventDefault(); };
      window.addEventListener('click', blocker, true);
      setTimeout(() => window.removeEventListener('click', blocker, true), 120);
      if (t) {
        if (src.kind === 'item') {
          const it = store.find('plan_items', src.id);
          if (it) await moveItem(it, t.date, t.type === 'lane' ? t.min : it.start_min);
        } else {
          const a = S().activities.find(x => x.id === src.id);
          if (a) await planActivity(a, t.date, t.type === 'lane' ? t.min : findFreeStart(t.date, a.duration_min));
        }
      }
    }
    if (pendingRender) render();
  };
  const cancel = ev => { if (ev.pointerId === pid) { cleanup(); if (pendingRender) render(); } };
  window.addEventListener('pointermove', move, { passive: false });
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
}

boot();
