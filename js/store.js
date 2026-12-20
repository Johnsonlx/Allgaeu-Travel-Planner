// Datenschicht: gemeinsamer Zustand + zwei austauschbare Backends
//  - SupaBackend  : Supabase (Postgres + Realtime + anonyme Anmeldung + RLS)
//  - LocalBackend : localStorage (nur zum Testen ohne Supabase, Tabs synchronisieren sich per storage-Event)
import { uid } from './util.js';

const SUPABASE_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
const KEY_MAP = { activities: 'activities', plan_items: 'items', day_meta: 'meta', change_log: 'log' };
const TABLES = ['trips', 'activities', 'plan_items', 'day_meta', 'change_log'];

/* ------------------------------------------------------------------ */
class LocalBackend {
  // Testmodus: bildet Rollen wie die Datenbank nach. Die Person ist pro Browser-Tab (sessionStorage) eindeutig,
  // die Daten liegen gemeinsam in localStorage.
  constructor() { this.mode = 'local'; this.key = 'atp-local-v1'; this.caps = { v2: true, roles: true }; }
  get me() {
    let u = sessionStorage.getItem('atp-local-uid');
    if (!u) { u = uid(); sessionStorage.setItem('atp-local-uid', u); }
    return u;
  }
  read() {
    let d; try { d = JSON.parse(localStorage.getItem(this.key)); } catch { d = null; }
    if (d && !d.members) {                                   // ältere Testdaten: aktuelle Person wird Administrator
      d.members = [{ uid: this.me, name: '', role: 'admin', joined_at: new Date().toISOString() }];
      d.invites = { editor: { code: d.trip.invite_code || this.token(), active: true, created_at: new Date().toISOString() },
                    viewer: { code: this.token(), active: true, created_at: new Date().toISOString() } };
      delete d.trip.invite_code;
      this.write(d);
    }
    return d;
  }
  write(d) { localStorage.setItem(this.key, JSON.stringify(d)); }
  token() { return (uid() + uid()).replace(/-/g, '').slice(0, 32); }
  member(d) { return d && d.members.find(m => m.uid === this.me); }
  need(d, manage) {
    const m = this.member(d);
    if (!m) throw new Error('Kein Zugriff');
    if (m.role === 'viewer') throw new Error(manage ? 'Nur Bearbeiter dürfen das.' : 'Keine Berechtigung');
    return m;
  }
  async init() {}
  async createTrip(name, start) {
    const now = new Date().toISOString();
    const trip = { id: uid(), name, start_date: start, num_days: 3, version: 1, updated_at: now };
    this.write({ trip, activities: [], plan_items: [], day_meta: [], change_log: [],
      members: [{ uid: this.me, name: '', role: 'admin', joined_at: now }],
      invites: { editor: { code: this.token(), active: true, created_at: now }, viewer: { code: this.token(), active: true, created_at: now } } });
    return trip;
  }
  async joinTrip(code) {
    const d = this.read(), c = String(code).trim().toLowerCase();
    const inv = d && ['editor', 'viewer'].map(r => [r, d.invites[r]]).find(([, i]) => i && i.active && i.code === c);
    if (!inv) throw new Error(d ? 'Einladungslink ungültig oder deaktiviert' : 'Reise nicht gefunden. Im lokalen Testmodus gibt es nur Reisen aus diesem Browser.');
    const m = this.member(d);
    if (!m) d.members.push({ uid: this.me, name: '', role: inv[0], joined_at: new Date().toISOString() });
    else if (m.role === 'viewer' && inv[0] === 'editor') m.role = 'editor';
    this.write(d);
    return d.trip;
  }
  async openTrip(id) {
    const d = this.read();
    if (!d || d.trip.id !== id || !this.member(d)) throw new Error('Kein Zugriff');
    return d.trip;
  }
  async myRole() { const m = this.member(this.read()); if (!m) throw new Error('Kein Zugriff'); return m.role; }
  async loadAll() {
    const d = this.read();
    const m = this.member(d); if (!m) throw new Error('Kein Zugriff');
    return { trip: d.trip, activities: d.activities, plan_items: d.plan_items, day_meta: d.day_meta, change_log: d.change_log, role: m.role };
  }
  async setMemberName(_t, name) { const d = this.read(), m = this.member(d); if (m) { m.name = name; this.write(d); } }
  async deleteDay(_tripId, date, deleteItems) {
    const d = this.read(), t = d.trip;
    this.need(d);
    const idx = Math.round((new Date(date + 'T12:00:00') - new Date(t.start_date + 'T12:00:00')) / 864e5);
    if (idx < 3) throw new Error('Die ersten drei Tage sind geschützt und können nicht gelöscht werden.');
    if (idx !== t.num_days - 1) throw new Error('Es kann nur der letzte zusätzliche Tag gelöscht werden.');
    const n = d.plan_items.filter(i => i.day_date === date).length;
    if (n > 0 && !deleteItems) throw new Error(`Der Tag enthält ${n} Aktivität(en).`);
    d.plan_items = d.plan_items.filter(i => i.day_date !== date);
    d.day_meta = d.day_meta.filter(m => m.day_date !== date);
    t.num_days -= 1; t.version += 1; t.updated_at = new Date().toISOString();
    this.write(d);
    return { ...t };
  }
  async insert(table, rows) {
    const d = this.read(); this.need(d); const arr = Array.isArray(rows) ? rows : [rows];
    for (const r of arr) {
      if (table === 'day_meta' && d.day_meta.some(m => m.day_date === r.day_date)) {
        const e = new Error('duplicate'); e.code = '23505'; throw e;
      }
      d[table].push(r);
    }
    this.write(d);
  }
  async update(table, id, version, patch) {
    const d = this.read(); this.need(d);
    const row = table === 'trips' ? d.trip : d[table].find(r => r.id === id);
    if (!row || row.version !== version) return null;
    if (table === 'trips' && patch.num_days != null && patch.num_days < d.trip.num_days) {
      throw new Error('Tage werden nur über „Tag löschen“ entfernt.');
    }
    Object.assign(row, patch, { version: row.version + 1, updated_at: new Date().toISOString() });
    this.write(d);
    return { ...row };
  }
  async remove(table, id) {
    const d = this.read(); this.need(d);
    d[table] = d[table].filter(r => r.id !== id);
    if (table === 'activities') d.plan_items = d.plan_items.filter(i => i.activity_id !== id);
    this.write(d);
  }
  /* ---- Verwaltung (nur Administrator) ---- */
  async getInvites() {
    const d = this.read(); this.need(d, true);
    return ['editor', 'viewer'].filter(r => d.invites[r]).map(r => ({ role: r, ...d.invites[r] }));
  }
  _drop(d, role) { d.members = d.members.filter(m => m.role !== role); }
  async rotateInvite(_t, role, removeMembers) {
    const d = this.read(); this.need(d, true);
    d.invites[role] = { code: this.token(), active: true, created_at: new Date().toISOString() };
    if (removeMembers) this._drop(d, role);
    this.write(d);
  }
  async setInviteActive(_t, role, active, removeMembers) {
    const d = this.read(); this.need(d, true);
    d.invites[role] = { ...(d.invites[role] || { code: this.token(), created_at: new Date().toISOString() }), active };
    if (!active && removeMembers) this._drop(d, role);
    this.write(d);
  }
  async listMembers() {
    const d = this.read(); this.need(d, true);
    return d.members.map(m => ({ user_id: m.uid, display_name: m.name || null, role: m.role, joined_at: m.joined_at, is_me: m.uid === this.me }));
  }
  async setMemberRole(_t, user, role) {
    const d = this.read(); this.need(d, true);
    const m = d.members.find(x => x.uid === user && x.role !== 'admin' && x.uid !== this.me);
    if (!m || !['editor', 'viewer'].includes(role)) throw new Error('Teilnehmer nicht gefunden oder Administrator.');
    m.role = role; this.write(d);
  }
  async removeMember(_t, user) {
    const d = this.read(); this.need(d, true);
    if (!d.members.some(x => x.uid === user && x.role !== 'admin' && x.uid !== this.me)) throw new Error('Teilnehmer nicht gefunden oder Administrator.');
    d.members = d.members.filter(x => x.uid !== user); this.write(d);
  }
  subscribe(_tripId, h) {
    this._h = e => { if (e.key === this.key) h.onResync(); };
    window.addEventListener('storage', this._h);
    h.onStatus('local');
  }
}

/* ------------------------------------------------------------------ */
class SupaBackend {
  constructor(url, key) { this.mode = 'supabase'; this.url = url; this.anon = key; this.caps = { v2: false, roles: false }; }
  async init() {
    const { createClient } = await import(SUPABASE_CDN);
    this.sb = createClient(this.url, this.anon, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      realtime: { params: { eventsPerSecond: 10 } }
    });
    const { data } = await this.sb.auth.getSession();
    if (!data.session) {
      const { error } = await this.sb.auth.signInAnonymously();
      if (error) throw new Error('Anonyme Anmeldung fehlgeschlagen: ' + error.message +
        ' (Supabase: Authentication → Sign In / Providers → "Allow anonymous sign-ins" aktivieren)');
    }
    // Ist das Datenbank-Update v2 (Status, Ersteller, Tag löschen) eingespielt?
    const [p1, p2] = await Promise.all([
      this.sb.from('plan_items').select('status').limit(1),
      this.sb.from('activities').select('created_by').limit(1)
    ]);
    const p3 = await this.sb.from('trip_members').select('role').limit(1);
    this.caps = { v2: !p1.error && !p2.error, roles: !p3.error };   // roles: Datenbank-Update v3 eingespielt?
  }
  _clean(table, rows, restore) {
    return rows.map(r => {
      const o = { ...r };
      if (!restore) { delete o.created_by; delete o.created_at; }      // Ersteller setzt der Server
      if (!this.caps.v2) { delete o.status; delete o.created_by; }
      return o;
    });
  }
  async setMemberName(tripId, name) {
    if (!this.caps.v2) return;
    const { error } = await this.sb.rpc('set_member_name', { p_trip: tripId, p_name: name });
    if (error) throw error;
  }
  async deleteDay(tripId, date, deleteItems) {
    const { data, error } = await this.sb.rpc('delete_trip_day', { p_trip: tripId, p_date: date, p_delete_items: !!deleteItems });
    if (error) throw error;
    return data;
  }
  async createTrip(name, start) {
    const { data, error } = await this.sb.rpc('create_trip', { p_name: name, p_start: start });
    if (error) throw error;
    return data;
  }
  async joinTrip(code) {
    const { data, error } = await this.sb.rpc('join_trip', { p_code: code });
    if (error) throw error;
    return data;
  }
  async myRole(tripId) {
    if (!this.caps.roles) return 'editor';      // ohne v3: wie bisher alle gleichberechtigt
    const { data, error } = await this.sb.from('trip_members').select('role').eq('trip_id', tripId).maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Kein Zugriff');
    return data.role;
  }
  async openTrip(id) {
    const { data, error } = await this.sb.from('trips').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Kein Zugriff');
    return data;
  }
  async _rpc(fn, args) { const { data, error } = await this.sb.rpc(fn, args); if (error) throw error; return data; }
  getInvites(t) { return this._rpc('get_invites', { p_trip: t }); }
  rotateInvite(t, role, rm) { return this._rpc('rotate_invite', { p_trip: t, p_role: role, p_remove_members: !!rm }); }
  setInviteActive(t, role, active, rm) { return this._rpc('set_invite_active', { p_trip: t, p_role: role, p_active: !!active, p_remove_members: !!rm }); }
  listMembers(t) { return this._rpc('list_members', { p_trip: t }); }
  setMemberRole(t, user, role) { return this._rpc('set_member_role', { p_trip: t, p_user: user, p_role: role }); }
  removeMember(t, user) { return this._rpc('remove_member', { p_trip: t, p_user: user }); }
  async loadAll(tripId) {
    const q = t => this.sb.from(t).select('*').eq('trip_id', tripId);
    const rolePromise = this.myRole(tripId);
    const [tr, a, i, m, l] = await Promise.all([
      this.sb.from('trips').select('*').eq('id', tripId).single(),
      q('activities'), q('plan_items'), q('day_meta'),
      this.sb.from('change_log').select('*').eq('trip_id', tripId).order('at', { ascending: false }).limit(60)
    ]);
    const role = await rolePromise;
    for (const r of [tr, a, i, m, l]) if (r.error) throw r.error;
    return { trip: tr.data, activities: a.data, plan_items: i.data, day_meta: m.data, change_log: l.data, role };
  }
  async insert(table, rows, opts = {}) {
    const payload = ['activities', 'plan_items'].includes(table) ? this._clean(table, rows, opts.restore) : rows;
    const { error } = await this.sb.from(table).insert(payload);
    if (error) throw error;
  }
  async update(table, id, version, patch) {
    if (!this.caps.v2) { patch = { ...patch }; delete patch.status; }
    const { data, error } = await this.sb.from(table).update(patch).eq('id', id).eq('version', version).select();
    if (error) throw error;
    return data && data[0] ? data[0] : null; // null = Konflikt oder gelöscht
  }
  async remove(table, id) {
    const { error } = await this.sb.from(table).delete().eq('id', id);
    if (error) throw error;
  }
  subscribe(tripId, h) {
    if (this.ch) this.sb.removeChannel(this.ch);
    let wasOffline = false;
    this.ch = this.sb.channel('trip-' + tripId);
    for (const t of TABLES) {
      this.ch.on('postgres_changes', { event: '*', schema: 'public', table: t }, p => {
        const row = p.eventType === 'DELETE' ? p.old : p.new;
        if (!row) return;
        if (p.eventType !== 'DELETE') {
          const tid = t === 'trips' ? row.id : row.trip_id;
          if (tid !== tripId) return;
        }
        h.onRow(t, p.eventType, row);
      });
    }
    this.ch.subscribe(status => {
      if (status === 'SUBSCRIBED') { h.onStatus('live'); if (wasOffline) h.onResync(); wasOffline = false; }
      else if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) { wasOffline = true; h.onStatus('offline'); }
    });
  }
}

/* ------------------------------------------------------------------ */
export const store = {
  mode: 'local',
  backend: null,
  user: '',
  status: 'offline',
  state: { trip: null, activities: [], items: [], meta: [], log: [] },
  _l: new Set(),
  _q: new Map(),
  caps: { v2: true, roles: true },
  role: null,          // 'admin' | 'editor' | 'viewer'
  onRevoked: null,
  _life: new Map(),   // id -> { t, alive }: letzte lokale Einfüge-/Löschaktion (gegen verspätete Realtime-Echos)
  onConflict: null,

  on(fn) { this._l.add(fn); return () => this._l.delete(fn); },
  emit() { this._l.forEach(f => { try { f(); } catch (e) { console.error(e); } }); },

  async init() {
    const c = window.ATP_CONFIG || {};
    if (c.SUPABASE_URL && c.SUPABASE_ANON_KEY) {
      this.backend = new SupaBackend(c.SUPABASE_URL, c.SUPABASE_ANON_KEY);
      this.mode = 'supabase';
    } else {
      this.backend = new LocalBackend();
      this.mode = 'local';
    }
    await this.backend.init();
    this.caps = this.backend.caps || { v2: true, roles: true };
  },
  get canEdit() { return this.role === 'admin' || this.role === 'editor'; },
  get isAdmin() { return this.role === 'admin'; },
  _need() { if (!this.canEdit) throw new Error('Keine Berechtigung: Mit diesem Zugang kannst du den Plan nur ansehen.'); },

  async createTrip(name, start, seed) {
    const trip = await this.backend.createTrip(name, start);
    await this.open(trip);
    if (seed) {
      await this.insert('activities', seed.activities);
      await this.insert('plan_items', seed.items.map(i => ({ ...i, status: i.enabled === false ? 'paused' : 'planned' })));
      this.log('hat die Reise angelegt');
    }
    return trip;
  },
  async joinTrip(code) {
    const trip = await this.backend.joinTrip(code);
    await this.open(trip);
    return trip;
  },
  async openById(id) {
    const trip = await this.backend.openTrip(id);
    await this.open(trip);
    return trip;
  },
  async open(trip) {
    this.state.trip = trip;
    await this.resync();
    clearInterval(this._roleTimer);
    this._roleTimer = setInterval(() => this.checkRole(), 30000);
    this.backend.subscribe(trip.id, {
      onRow: (t, type, row) => this.remoteRow(t, type, row),
      onStatus: s => { this.status = s; this.emit(); },
      onResync: () => this.resync().catch(() => {})
    });
  },

  // Rolle erneut prüfen (Administrator kann Rechte ändern oder Zugang entziehen)
  async checkRole() {
    if (!this.state.trip) return;
    try {
      const r = await this.backend.myRole(this.state.trip.id);
      if (r !== this.role) await this.resync();
    } catch (e) { this._lost(e); }
  },
  _lost(e) {
    if (this.role !== null && /Kein Zugriff/i.test(e && e.message || '')) {   // nur einmal melden
      clearInterval(this._roleTimer); this.role = null;
      if (this.onRevoked) this.onRevoked();
    }
  },
  async resync() {
    const id = this.state.trip.id;
    let all;
    try { all = await this.backend.loadAll(id); }
    catch (e) { this._lost(e); throw e; }
    this.role = all.role;
    this.state = {
      trip: all.trip, activities: all.activities, items: all.plan_items,
      meta: all.day_meta, log: all.change_log.sort((a, b) => (a.at < b.at ? 1 : -1))
    };
    this.emit();
  },

  /* ---------- lokaler Zustand ---------- */
  arr(table) { return this.state[KEY_MAP[table]]; },
  find(table, id) {
    if (table === 'trips') return this.state.trip && this.state.trip.id === id ? this.state.trip : null;
    return this.arr(table).find(r => r.id === id) || null;
  },
  applyRow(table, row) {
    if (table === 'trips') {
      if (this.state.trip && row.id === this.state.trip.id && row.version >= this.state.trip.version) this.state.trip = row;
      return;
    }
    const a = this.arr(table);
    const i = a.findIndex(r => r.id === row.id);
    if (i < 0) a.push(row);
    else if (row.version === undefined || row.version >= a[i].version) a[i] = row;
    if (table === 'change_log') {
      a.sort((x, y) => (x.at < y.at ? 1 : -1));
      if (a.length > 60) a.length = 60;
    }
  },
  removeRow(table, id) {
    if (table === 'trips') return;
    const k = KEY_MAP[table];
    this.state[k] = this.state[k].filter(r => r.id !== id);
    if (table === 'activities') this.state.items = this.state.items.filter(i => i.activity_id !== id);
  },
  // Realtime-Echos eigener Aktionen können verspätet eintreffen (z. B. DELETE nach einem erneuten Einfügen
  // durch Rückgängig/Wiederherstellen). Solche veralteten Echos werden ignoriert.
  _stale(type, id) {
    const L = this._life.get(id);
    if (!L || Date.now() - L.t > 8000) return false;
    return type === 'DELETE' ? L.alive : !L.alive;
  },
  remoteRow(table, type, row) {
    if (table !== 'trips' && this._stale(type, row.id)) return;
    if (type === 'DELETE') this.removeRow(table, row.id);
    else this.applyRow(table, row);
    this.emit();
  },

  /* ---------- Schreiben ---------- */
  // opts.restore: gelöschte Zeile mit ihrem ursprünglichen Ersteller wiederherstellen (Rückgängig)
  async insert(table, rows, opts = {}) {
    this._need();
    const arr = Array.isArray(rows) ? rows : [rows];
    const now = new Date().toISOString();
    const creator = ['activities', 'plan_items'].includes(table) ? { created_by: this.user, created_at: now } : {};
    const full = arr.map(r => ({
      id: uid(), trip_id: this.state.trip.id,
      ...(table === 'change_log' ? { at: now, by_name: this.user } : { version: 1, updated_by: this.user, updated_at: now, ...creator }),
      ...r
    }));
    full.forEach(r => { this.applyRow(table, r); this._life.set(r.id, { t: Date.now(), alive: true }); });
    this.emit();
    try { await this.backend.insert(table, full, opts); }
    catch (e) { full.forEach(r => { this.removeRow(table, r.id); this._life.delete(r.id); }); this.emit(); throw e; }
    return full;
  },

  // Aktualisierungen pro Zeile nacheinander, mit Versionsprüfung und automatischem Zusammenführen
  update(table, id, patch) {
    const key = table + ':' + id;
    const prev = this._q.get(key) || Promise.resolve();
    const p = prev.catch(() => {}).then(() => this._doUpdate(table, id, patch));
    this._q.set(key, p);
    p.catch(() => {}).finally(() => { if (this._q.get(key) === p) this._q.delete(key); });
    return p;
  },
  async _doUpdate(table, id, patch) {
    this._need();
    patch = { ...patch }; delete patch.created_by; delete patch.created_at;   // Ersteller ist unveränderlich
    const cur = this.find(table, id);
    if (!cur) throw new Error('Eintrag existiert nicht mehr.');
    const prevRow = { ...cur };
    this.applyRow(table, { ...cur, ...patch, updated_by: this.user });
    this.emit();
    const send = { ...patch, updated_by: this.user };
    let res;
    try { res = await this.backend.update(table, id, cur.version, send); }
    catch (e) { this.applyRow(table, prevRow); this.emit(); throw e; }
    if (res) { this.applyRow(table, res); this.emit(); return res; }
    // Konflikt: jemand anderes war schneller -> neu laden und Änderung (nur die geänderten Felder) erneut anwenden
    await this.resync();
    const fresh = this.find(table, id);
    if (!fresh) throw new Error('Wurde zwischenzeitlich von jemand anderem gelöscht.');
    this.applyRow(table, { ...fresh, ...patch, updated_by: this.user });
    this.emit();
    res = await this.backend.update(table, id, fresh.version, send);
    if (!res) { await this.resync(); throw new Error('Gleichzeitige Änderung, bitte erneut versuchen.'); }
    this.applyRow(table, res);
    this.emit();
    if (this.onConflict) this.onConflict();
    return res;
  },

  async remove(table, id) {
    this._need();
    const prevItems = [...this.state.items];
    const prevRow = this.find(table, id);
    const cascade = table === 'activities' ? this.state.items.filter(i => i.activity_id === id).map(i => i.id) : [];
    this.removeRow(table, id);
    [id, ...cascade].forEach(x => this._life.set(x, { t: Date.now(), alive: false }));
    this.emit();
    try { await this.backend.remove(table, id); }
    catch (e) {
      [id, ...cascade].forEach(x => this._life.delete(x));
      if (prevRow) this.applyRow(table, prevRow);
      this.state.items = prevItems;
      this.emit();
      throw e;
    }
  },

  // Zusätzlichen letzten Tag löschen (Prüfung zusätzlich in der Datenbank bzw. im Testmodus im Backend)
  async deleteDay(date, deleteItems) {
    this._need();
    if (!this.caps.v2) throw new Error('Dafür ist das Datenbank-Update v2 nötig (siehe README).');
    const gone = this.state.items.filter(i => i.day_date === date).map(i => i.id);
    const meta = this.state.meta.filter(m => m.day_date === date).map(m => m.id);
    const trip = await this.backend.deleteDay(this.state.trip.id, date, deleteItems);
    [...gone, ...meta].forEach(x => this._life.set(x, { t: Date.now(), alive: false }));
    this.state.items = this.state.items.filter(i => i.day_date !== date);
    this.state.meta = this.state.meta.filter(m => m.day_date !== date);
    this.state.trip = trip;
    this.emit();
    return trip;
  },

  async setName(name) {
    this.user = name;
    try { await this.backend.setMemberName(this.state.trip.id, name); } catch (e) { console.warn(e); }
  },

  log(text) {
    if (!this.canEdit) return;
    this.insert('change_log', { text }).catch(() => {});
  },

  /* ---------- Verwaltung (nur Administrator, serverseitig geprüft) ---------- */
  getInvites() { return this.backend.getInvites(this.state.trip.id); },
  rotateInvite(role, rm) { return this.backend.rotateInvite(this.state.trip.id, role, rm); },
  setInviteActive(role, active, rm) { return this.backend.setInviteActive(this.state.trip.id, role, active, rm); },
  listMembers() { return this.backend.listMembers(this.state.trip.id); },
  setMemberRole(user, role) { return this.backend.setMemberRole(this.state.trip.id, user, role); },
  removeMember(user) { return this.backend.removeMember(this.state.trip.id, user); }
};
