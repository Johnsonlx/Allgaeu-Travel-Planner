import { uid, addDays } from './util.js';

export const CATS = [
  { id: 'schloss',   label: 'Schlösser & Sehenswürdigkeiten', icon: '🏰' },
  { id: 'natur',     label: 'Natur & Landschaft',             icon: '🌲' },
  { id: 'winter',    label: 'Winterwanderungen',              icon: '🥾' },
  { id: 'erlebnis',  label: 'Besondere Erlebnisse',           icon: '🚡' },
  { id: 'wellness',  label: 'Wellness & Entspannung',         icon: '🛋️' },
  { id: 'essen',     label: 'Essen & Restaurants',            icon: '🍽️' },
  { id: 'cafe',      label: 'Cafés & Gemütliches',            icon: '☕' },
  { id: 'stadt',     label: 'Städte & Shopping',              icon: '🏘️' },
  { id: 'aussicht',  label: 'Aussichtspunkte',                icon: '📸' },
  { id: 'reise',     label: 'Reise & Organisation',           icon: '🚗' },
  { id: 'sonstiges', label: 'Sonstiges',                      icon: '📌' }
];
export const catOf = id => CATS.find(c => c.id === id) || CATS[CATS.length - 1];

export const EFFORTS = {
  leicht:      { label: 'Leicht / entspannt', short: 'Leicht',      cls: 'e1' },
  mittel:      { label: 'Mittlere Anstrengung', short: 'Mittel',    cls: 'e2' },
  anstrengend: { label: 'Anstrengend',          short: 'Anstrengend', cls: 'e3' }
};

// Vorbereitete Reiseinformationen (Info-Tab)
export const INFO = {
  hotel: {
    name: 'Hotel Waldmann',
    address: 'Parkstraße 5, 87645 Schwangau',
    rows: [
      ['Anreise', '21.12.2026'],
      ['Check-in', 'ab 14:00 Uhr'],
      ['Frühstück', 'inklusive'],
      ['Geplante Ankunft', 'ca. 13:30 Uhr'],
      ['Check-out', 'laut Buchungsportalen 10:00 Uhr (im Hotel bestätigen)']
    ]
  },
  anreise: {
    from: 'Stuttgart-Zuffenhausen, Wollinstraße 20',
    friends: 'Freunde aus Asperg',
    meetName: 'Park and Meet Lehr (Pendlerparkplatz an der B10, Ulm)',
    meetAddress: 'Park and Meet Lehr, L1165, 89081 Ulm',
    meetLink: 'https://maps.app.goo.gl/URqXuywRGFFJRkM86?g_st=ic',
    steps: [
      ['10:00', 'Abfahrt Zuffenhausen'],
      ['11:15', 'Treffen mit Freunden in Ulm'],
      ['11:30', 'Gemeinsame Weiterfahrt nach Schwangau'],
      ['13:30', 'Ankunft am Hotel'],
      ['14:00', 'Check-in']
    ],
    note: 'Alle Zeiten sind Planungswerte und im Kalender frei änderbar.'
  },
  rueck: {
    steps: [
      'Frühstück im Hotel',
      'Packen und Check-out',
      'Abfahrt gegen 10:15 Uhr',
      'Freunde am Park and Meet Lehr in Ulm absetzen',
      'Weiterfahrt nach Ehingen (Donau), Besuch bei der Mutter'
    ]
  }
};

const A = (key, o) => ({
  key, category: 'sonstiges', duration_min: 60, effort: 'leicht',
  weather_dep: false, indoor: false, optional: false,
  price: null, price_flat: false, ...o
});

// Bibliothek: bereits bekannte Aktivitäten
const LIB = [
  // --- Reise & Organisation
  A('fahrt1', { name: 'Fahrt Zuffenhausen → Ulm-Lehr', category: 'reise', duration_min: 75, indoor: true,
    description: 'Start in Zuffenhausen (Wollinstraße 20), Richtung Ulm.',
    address: 'Park and Meet Lehr, L1165, 89081 Ulm',
    notes: 'Dauer ist ein Schätzwert, am Montag vor Weihnachten Verkehrspuffer lassen.' }),
  A('treffen', { name: 'Treffen am Park and Meet Lehr', category: 'reise', duration_min: 15, indoor: true,
    description: 'Freunde aus Asperg treffen, kurze Pause, dann gemeinsam weiter.',
    address: 'Park and Meet Lehr, L1165, 89081 Ulm',
    link: 'https://maps.app.goo.gl/URqXuywRGFFJRkM86?g_st=ic',
    notes: 'Pendlerparkplatz an der B10, unbeleuchtet. Vorab mit den Freunden klären, dass der Platz nutzbar ist.' }),
  A('fahrt2', { name: 'Fahrt Ulm → Schwangau', category: 'reise', duration_min: 105, indoor: true,
    description: 'Gemeinsame Fahrt Richtung Füssen/Schwangau inkl. einer Pause.',
    address: 'Parkstraße 5, 87645 Schwangau',
    notes: 'Reine Fahrzeit ca. 1 h 35, plus Pause. B17 in Schwangau: Baustellen vorher im Navi prüfen.' }),
  A('ankunft', { name: 'Ankunft Hotel Waldmann', category: 'reise', duration_min: 45, indoor: true,
    description: 'Auto abstellen, Gepäck abgeben, kleiner Imbiss, falls das Zimmer noch nicht fertig ist.',
    address: 'Parkstraße 5, 87645 Schwangau',
    notes: 'Parken am Hotel kostenlos. Check-in ab 14:00 Uhr.' }),
  A('checkin', { name: 'Check-in & Ausruhen', category: 'wellness', duration_min: 90, indoor: true,
    description: 'Zimmer beziehen, Tee trinken, Füße hochlegen.',
    address: 'Parkstraße 5, 87645 Schwangau' }),
  A('parken', { name: 'Parken P4 & Tickets abholen', category: 'reise', duration_min: 30,
    price: 12, price_flat: true,
    description: 'Parkplatz P4 unterhalb von Schloss Hohenschwangau, Tickets im Ticket Center abholen.',
    address: 'Alpseestraße 12, 87645 Hohenschwangau',
    hours: 'Ticket Center 8:00–15:30 Uhr',
    notes: 'Parkpreis ca. 12 € für 6 Stunden (Angabe aus Reiseblog, vor Ort prüfen).' }),
  A('fruehstueck', { name: 'Frühstück im Hotel', category: 'essen', duration_min: 60, indoor: true, price: 0,
    description: 'Im Zimmerpreis inklusive.', address: 'Parkstraße 5, 87645 Schwangau' }),
  A('checkout', { name: 'Packen & Check-out', category: 'reise', duration_min: 45, indoor: true,
    description: 'Zimmer räumen, Auto beladen, auschecken.', address: 'Parkstraße 5, 87645 Schwangau',
    notes: 'Check-out-Zeit im Hotel bestätigen (Portale nennen 10:00 Uhr).' }),
  A('rueck1', { name: 'Rückfahrt Schwangau → Ulm-Lehr', category: 'reise', duration_min: 120, indoor: true,
    description: 'Gemeinsame Rückfahrt inkl. einer Pause.',
    address: 'Park and Meet Lehr, L1165, 89081 Ulm' }),
  A('absetzen', { name: 'Freunde absetzen (Park and Meet Lehr)', category: 'reise', duration_min: 15, indoor: true,
    description: 'Freunde holen hier ihr Auto ab.', address: 'Park and Meet Lehr, L1165, 89081 Ulm' }),
  A('ehingen', { name: 'Weiterfahrt nach Ehingen (Donau)', category: 'reise', duration_min: 40, indoor: true,
    description: 'Besuch bei der Mutter in Ehingen (Donau).', address: 'Ehingen (Donau)',
    notes: 'Fahrzeit ab Ulm-Lehr ca. 30–35 Minuten.' }),

  // --- Schlösser
  A('neuschwanstein', { name: 'Schloss Neuschwanstein', category: 'schloss', duration_min: 90, effort: 'mittel',
    price: 23.5, weather_dep: false,
    description: 'Märchenschloss von König Ludwig II. Besichtigung nur mit Führung (ca. 30 Min). Mit Wegen und Organisation ca. 90 Minuten einplanen.',
    address: 'Neuschwansteinstraße 20, 87645 Schwangau',
    hours: 'Winter: Führungen 10:00–16:00 Uhr. Geschlossen am 24., 25. und 31.12. sowie 1.1.',
    link: 'https://shop.ticket-center-hohenschwangau.de/',
    notes: 'Ticket mit festem Zeitslot online buchen und im Ticket Center Hohenschwangau abholen. Bevorzugtes Schloss.' }),
  A('hohenschwangau', { name: 'Schloss Hohenschwangau', category: 'schloss', duration_min: 105, effort: 'mittel',
    price: 26, optional: true,
    description: 'Kindheitsschloss von Ludwig II., wohnlicher und ruhiger. Führung ca. 45 Minuten, gesamt ca. 105 Minuten einplanen.',
    address: 'Alpseestraße 30, 87645 Schwangau',
    hours: 'Winter: Führungen 10:00–16:00 Uhr. Geschlossen am 24., 25. und 31.12. sowie 1.1.',
    link: 'https://shop.ticket-center-hohenschwangau.de/',
    notes: 'Optional. Tickets auch vor Ort im Ticket Center (tägliches Restkontingent).' }),
  A('museum', { name: 'Museum der bayerischen Könige', category: 'schloss', duration_min: 90, indoor: true,
    description: 'Museum direkt am Alpsee, gute Indoor-Alternative bei schlechtem Wetter.',
    address: 'Alpseestraße 27, 87645 Hohenschwangau',
    notes: 'Preis und Öffnungszeiten vorab auf der Website prüfen.' }),

  // --- Natur & Aussicht
  A('alpsee', { name: 'Spaziergang am Alpsee', category: 'natur', duration_min: 60, weather_dep: true,
    description: 'Flacher Spaziergang mit Blick auf Hohenschwangau und Neuschwanstein.',
    address: 'Alpsee, 87645 Schwangau' }),
  A('marienbruecke', { name: 'Marienbrücke (inkl. Shuttlebus)', category: 'aussicht', duration_min: 45, weather_dep: true,
    price: 3.5,
    description: 'Der berühmte Blick auf Neuschwanstein. Shuttlebus ab P4 bis zum Aussichtspunkt, danach ca. 15 Min. steil bergab zum Schloss.',
    address: 'Marienbrücke, 87645 Schwangau',
    notes: 'Bus 3,50 € p. P. bergauf. Bei Eis oder Schnee kann die Brücke kurzfristig gesperrt sein.' }),
  A('aussicht', { name: 'Aussicht auf Neuschwanstein (Fotostopp)', category: 'aussicht', duration_min: 20, weather_dep: true,
    description: 'Kurzer Fotostopp, z. B. von der Treppe vor Schloss Hohenschwangau.',
    address: 'Alpseestraße 30, 87645 Schwangau' }),
  A('forggensee', { name: 'Forggensee', category: 'natur', duration_min: 60, weather_dep: true, optional: true,
    description: 'Der Forggensee ist im Winter meist abgelassen. Spaziergang möglich, Hinweise der Tourist-Info beachten.',
    address: 'Forggensee, 87645 Schwangau' }),
  A('foto', { name: 'Kurzer Fotostopp / Aussichtspunkt', category: 'aussicht', duration_min: 15, weather_dep: true,
    description: 'Spontaner Stopp unterwegs.' }),

  // --- Erlebnisse & Winter
  A('tegelberg', { name: 'Tegelbergbahn', category: 'erlebnis', duration_min: 120, effort: 'leicht', weather_dep: true, optional: true,
    description: 'Gondel auf den Tegelberg mit Panoramablick. Oben geräumte Winterwanderwege und Panoramarestaurant.',
    address: 'Tegelbergstraße 33, 87645 Schwangau',
    hours: '9:00–16:30 Uhr, letzte Bergfahrt 16:15 Uhr. Am 24.12. bis 15:00 Uhr.',
    link: 'https://www.tegelbergbahn.de/',
    notes: 'Ticketpreis auf der Website prüfen und dann hier eintragen. Skilifte wegen Schneemangel geschlossen (Stand 20.12.).' }),
  A('winterwandern', { name: 'Winterwanderung in Schwangau', category: 'winter', duration_min: 90, effort: 'mittel', weather_dep: true, optional: true,
    description: 'Geräumte Winterwanderwege rund um Schwangau und Füssen. Nur wenn alle fit sind.',
    address: 'Schwangau' }),
  A('lechfall', { name: 'Lechfall & Lechschlucht (Füssen)', category: 'winter', duration_min: 60, effort: 'mittel', weather_dep: true, optional: true,
    description: 'Kurze Runde von der Altstadt über das Hohe Schloss zum Lechfall (ca. 3,5 km).',
    address: 'Lechfall, 87629 Füssen' }),

  // --- Stadt
  A('altstadt', { name: 'Altstadt Füssen', category: 'stadt', duration_min: 120, optional: true,
    description: 'Bummeln durch die Altstadt, Hohes Schloss, Läden und Cafés.',
    address: 'Altstadt, 87629 Füssen' }),

  // --- Essen & Cafés
  A('mittag', { name: 'Mittagessen in Hohenschwangau', category: 'essen', duration_min: 75, indoor: true,
    description: 'Warm essen nach dem Schloss.', address: 'Alpseestraße, 87645 Hohenschwangau' }),
  A('abendessen', { name: 'Abendessen', category: 'essen', duration_min: 90, indoor: true,
    description: 'Restaurant im Ort oder im Hotel. Öffnungszeiten vorher prüfen, ggf. reservieren.',
    address: 'Parkstraße 5, 87645 Schwangau' }),
  A('kuchen', { name: 'Kaffee & Kuchen', category: 'cafe', duration_min: 60, indoor: true,
    description: 'Gemütliche Pause, z. B. mit Schneeballen oder Kuchen.',
    notes: 'Ideen: Café Kainz oder Diller Schneeballenträume in Schwangau (Öffnungszeiten prüfen).' }),

  // --- Entspannung & Sonstiges
  A('pause', { name: 'Gemütliche Hotelpause', category: 'wellness', duration_min: 60, indoor: true,
    description: 'Ausruhen, lesen, Tee trinken.', address: 'Parkstraße 5, 87645 Schwangau' }),
  A('frei', { name: 'Freie Zeit', category: 'sonstiges', duration_min: 60, indoor: true,
    description: 'Bewusst nichts geplant, Puffer für Spontanes.' }),
  A('spaziergang', { name: 'Kleiner Spaziergang', category: 'natur', duration_min: 30, weather_dep: true,
    description: 'Kurze Runde um das Hotel oder im Ort.', address: 'Schwangau' })
];

// Vorgeschlagener Plan: [Tagindex, Start (min), Dauer, Aktivität, aktiv?]
const t = (h, m = 0) => h * 60 + m;
const PLAN = [
  [0, t(10),     75, 'fahrt1', true],
  [0, t(11, 15), 15, 'treffen', true],
  [0, t(11, 30), 105, 'fahrt2', true],
  [0, t(13, 15), 45, 'ankunft', true],
  [0, t(14),     90, 'checkin', true],
  [0, t(15, 30), 60, 'alpsee', false],
  [0, t(18, 30), 90, 'abendessen', true],

  [1, t(8, 30),  60, 'fruehstueck', true],
  [1, t(9, 45),  30, 'parken', true],
  [1, t(10, 15), 45, 'marienbruecke', true],
  [1, t(11),     90, 'neuschwanstein', true],
  [1, t(12, 30), 75, 'mittag', true],
  [1, t(14),     60, 'pause', true],
  [1, t(15),     90, 'tegelberg', false],
  [1, t(18, 30), 90, 'abendessen', true],

  [2, t(8, 30),  60, 'fruehstueck', true],
  [2, t(9, 30),  45, 'checkout', true],
  [2, t(10, 15), 120, 'rueck1', true],
  [2, t(12, 15), 15, 'absetzen', true],
  [2, t(12, 30), 40, 'ehingen', true]
];

export function buildSeed(startDate) {
  const ids = {};
  const activities = LIB.map(({ key, ...rest }) => {
    const id = uid();
    ids[key] = id;
    return { id, ...rest };
  });
  const items = PLAN.map(([d, start, dur, key, en]) => ({
    id: uid(), activity_id: ids[key], day_date: addDays(startDate, d),
    start_min: start, duration_min: dur, enabled: en, note: null
  }));
  return { activities, items };
}
