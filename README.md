# Allgäu Travel Planner

Gemeinsamer, interaktiver Reiseplaner für 4 Personen (Allgäu, 21.–23.12.2026). Keine statische Seite, sondern eine kleine Planungs-App mit gemeinsamer Datenbank (Supabase), Echtzeit-Sync, Kalender mit Drag-and-drop, Aktivitätenbibliothek, Kosten, Wetter, Karte und Notizen. Läuft im Smartphone-Browser, optional als PWA auf dem Home-Bildschirm.

Kein Build-Schritt: reines HTML, CSS und JavaScript (ES-Module). Das Hosting ist ein statischer Ordner.

## Projektstruktur

```
index.html              App-Hülle
styles.css              Design (Dunkelgrün, Beige, Weiß, mobile first)
config.js               Supabase-URL und anon-Key (hier eintragen)
manifest.webmanifest    PWA
sw.js                   Service Worker (Offline-Hülle)
icons/                  App-Icons
js/app.js               Oberfläche, Kalender, Drag-and-drop, Formulare
js/store.js             Datenschicht: Supabase-Backend + lokaler Testmodus, Konfliktbehandlung
js/seed.js              Vorbereitete Reisedaten, Bibliothek, Vorschlagsplan
js/weather.js           Wetter (Open-Meteo, kein API-Key nötig)
js/map.js               Karte (Leaflet/OpenStreetMap), Geocoding, Entfernungen
js/util.js              Hilfsfunktionen
supabase/schema.sql     Datenbank, Zugriffsrechte (RLS), Realtime, Funktionen
```

## Einrichtung in 4 Schritten (ca. 10 Minuten)

### 1. Supabase-Projekt anlegen
1. Auf <https://supabase.com> ein kostenloses Konto und ein neues Projekt erstellen (Region z. B. Frankfurt).
2. **Authentication → Sign In / Providers → "Allow anonymous sign-ins" einschalten.** Das ist nötig, damit Mitreisende ohne Konto per Link mitmachen können. Jedes Gerät bekommt eine anonyme, gespeicherte Identität.
3. **SQL Editor → New query**, den kompletten Inhalt von `supabase/schema.sql` einfügen, **Run** drücken. Das legt Tabellen, Zugriffsrechte (Row Level Security), Realtime und die Funktionen `create_trip` / `join_trip` an. Das Skript kann gefahrlos mehrfach ausgeführt werden.
4. **Project Settings → API**: `Project URL` und den Schlüssel `anon public` kopieren.

### 2. Zugangsdaten eintragen
In `config.js`:

```js
window.ATP_CONFIG = {
  SUPABASE_URL: "https://DEIN-PROJEKT.supabase.co",
  SUPABASE_ANON_KEY: "eyJ..."
};
```

Der anon-Key ist für den Browser gedacht. Die Sicherheit kommt aus den Zugriffsregeln in der Datenbank. **Niemals den `service_role`-Key eintragen.**

### 3. Veröffentlichen (eine Variante genügt)

**Netlify (am einfachsten):** <https://app.netlify.com/drop> öffnen und den ganzen Projektordner hineinziehen. Fertig, du bekommst eine `https://…netlify.app`-Adresse.

**Vercel:** `npm i -g vercel`, im Projektordner `vercel` ausführen. Auf die Fragen mit Enter antworten, "Framework: Other", kein Build-Befehl, Output-Verzeichnis `.`. Oder das Projekt in ein GitHub-Repository legen und in Vercel importieren.

Wichtig ist HTTPS (bei beiden automatisch). Ohne HTTPS funktionieren Service Worker/PWA und Zwischenablage nicht.

### 4. Gemeinsam nutzen
1. Die veröffentlichte Adresse öffnen, Namen eingeben, **"Allgäu-Reise starten"** tippen. Die Reise wird mit Hotel, Anreise, Aktivitäten und einem entspannten Vorschlag vorbefüllt.
2. Oben **"Zugang"** tippen (nur für den Administrator sichtbar) und je nach Wunsch den **Bearbeiter-Link** (darf mitplanen) oder den **Beobachter-Link** (nur ansehen) verschicken. Wer den Link öffnet und seinen Namen eingibt, sieht denselben Plan. Änderungen erscheinen sofort bei allen.
3. Optional auf dem Handy "Zum Home-Bildschirm hinzufügen" (iOS: Teilen-Menü, Android: Browser-Menü).

Wer den Browser-Speicher löscht oder ein neues Gerät nutzt, öffnet einfach den Einladungslink erneut. **Achtung Administrator:** Die Administratorrolle hängt an der anonymen Anmeldung dieses Browsers. Auf einem anderen Gerät oder nach dem Löschen der Website-Daten bist du nur Bearbeiter. Siehe „Administrator wiederherstellen“ unten.

## Lokal ausprobieren (ohne Supabase)

```bash
python3 -m http.server 8000      # im Projektordner
# dann http://localhost:8000 öffnen
```

Mit leerer `config.js` läuft die App im **lokalen Testmodus**: alle Funktionen gehen, die Daten bleiben aber nur in diesem Browser (mehrere Tabs synchronisieren sich). Ein gelbes Banner weist darauf hin.

## Bedienung

**Plan:** Oben Tag wählen (die Seite scrollt dabei nicht). Tippe auf einen Block, um ihn zu **bearbeiten**: Titel, Beschreibung, Kategorie, Tag, Startzeit, Dauer, Notiz und **Status**. Mit **Speichern** wird alles auf einmal übernommen. Über „Weitere Details“ lassen sich auch Preis, Adresse, Link und Bild der Aktivität ändern. Titel, Beschreibung und Kategorie gehören zur Aktivität und gelten auch in der Ideen-Bibliothek. Tippe in eine freie Fläche, um eine Aktivität aus der Bibliothek einzuplanen, oder nutze den runden ＋-Knopf. Nach dem Einplanen scrollt die App zur neuen Aktivität und hebt sie kurz hervor.
- **Rückgängig / Wiederherstellen:** Pfeil-Buttons oben rechts, am PC **Strg+Z** und **Strg+Umschalt+Z** (oder Strg+Y), am Mac **Cmd+Z** und **Cmd+Umschalt+Z**. Gilt für Einplanen, Entfernen, Verschieben, Bearbeiten, Dauer/Uhrzeit, Aktiv/Pausiert sowie Aktivitäten in der Bibliothek erstellen, bearbeiten und löschen. Der Verlauf gilt pro Gerät und endet beim Neuladen der Seite. Die gespeicherten Daten bleiben erhalten. Andere Mitreisende sehen Rückgängig-Aktionen live und im Änderungsverlauf.
- **Drag-and-drop:** Am Smartphone am Griff ⠿ rechts im Block ziehen, am Desktop den ganzen Block. Auf einen **Tag oben** ablegen = auf diesen Tag verschieben. Auf dem Desktop lassen sich auch Kacheln aus der Bibliothek in den Kalender ziehen.
- **Status:** *Geplant* = vorgesehen, noch nicht abgeschlossen. *Pausiert* = vorübergehend zurückgestellt (bleibt im Plan, gestrichelt, zählt nicht zu Zeit und Kosten, nichts wird gelöscht). *Fertig* = abgeschlossen (grüner Haken, zählt weiterhin zu Zeit und Kosten). Der Status ist bei neuen und bestehenden Aktivitäten im Bearbeiten-Dialog wählbar.
- **Tage löschen:** Zusatztage (ab dem 24.12.) haben ein Papierkorb-Symbol. Gelöscht werden kann nur der **letzte** Zusatztag. Enthält er Aktivitäten, erscheint eine Warnung mit „Tag samt Aktivitäten löschen“ oder „Abbrechen“. Das Löschen ist rückgängig machbar. Die Tage 21.–23.12. sind geschützt, auch in der Datenbank.
- **Ersteller:** Im Detail-Dialog stehen „Erstellt von/am“ und „Zuletzt bearbeitet von/am“. Der Ersteller wird nie überschrieben. Fehlt die Angabe (ältere Einträge), steht dort „Nicht verfügbar“.
- Freie Zeiträume bleiben sichtbar (gestrichelt). Lange Titel werden mit „…“ gekürzt, die volle Info steht nach Antippen im Dialog.
- Überschneidungen werden nebeneinander dargestellt. Tagesfenster (Start/Ende) und Tagesnotizen sind unter dem Kalender.

**Ideen:** Bibliothek mit Suche und Kategorien. Eigene Aktivitäten über ＋, jederzeit bearbeitbar. Jede Aktivität hat Dauer, Preis (pro Person oder pauschal), Anstrengung, Wetterabhängig/Indoor/Optional-Kennzeichnung, Adresse, Link, Hinweise, Bild.

**Karte:** Orte der Aktivitäten (OpenStreetMap), je Tag filterbar, mit Navigation über Google Maps und Luftlinie zum Hotel. Koordinaten werden beim ersten Öffnen aus den Adressen ermittelt und im Browser gemerkt.

**Kosten:** Summe pro Tag und gesamt für 2 oder 4 Personen. Zeigt zusätzlich, was pausierte/optionale Aktivitäten kosten würden.

**Info:** Hotel, Anreise (Treffpunkt Park and Meet Lehr), Rückreise, Zugang, Änderungsverlauf.

**Wetter:** Prognose für Schwangau (Open-Meteo, bis 16 Tage voraus). Bei schlechtem Wetter zeigt der Tag eine Warnung für wetterabhängige Aktivitäten und Indoor-Vorschläge.

## Wie Sync, Konflikte und Sicherheit funktionieren

- **Realtime:** Jedes Gerät abonniert die Tabellen über Supabase Realtime. Beim Wiederöffnen der App (z. B. nach Handy-Sperre) wird neu abgeglichen.
- **Konflikte:** Jede Zeile hat eine `version`. Ein Update gilt nur, wenn die Version noch stimmt. Haben zwei Personen gleichzeitig etwas geändert, lädt die App neu und wendet nur die geänderten Felder erneut an. Verschiedene Felder gehen so nicht verloren, bei demselben Feld gewinnt die letzte Änderung (mit Hinweis). Wurde ein Eintrag zwischenzeitlich gelöscht, kommt eine Fehlermeldung statt Datenverlust.
- **Rechte:** Zugriff auf eine Reise haben nur Mitglieder (`trip_members`) mit einer Rolle (Administrator, Bearbeiter, Beobachter). Lesen dürfen alle Mitglieder, Schreiben nur Administrator und Bearbeiter. Das erzwingt die Datenbank (Row Level Security), nicht nur die Oberfläche. Mitglied wird man nur über `create_trip` bzw. `join_trip` mit einem Einladungslink. **Wer den Bearbeiter-Link hat, kann mitplanen**, gib ihn also nur an Vertraute weiter.
- **Erweiterbar:** Die Struktur ist nicht auf drei Tage beschränkt: Es gibt `trips` (mit Tageszahl, Button ＋ bei den Tagen), eine datumsunabhängige Aktivitätenbibliothek (`activities`) und `plan_items` für die Einplanung. Weitere Reisen sind mit `create_trip` möglich.

## Update v2 (Status, Tage löschen, Ersteller)
Einmalig im Supabase SQL Editor den Inhalt von `supabase/migration_v2.sql` ausführen (mehrfach ausführbar, keine Daten gehen verloren). Bestehende Einträge mit „Pausiert“ bleiben pausiert. Ohne die Migration zeigt die App einen Hinweis und deaktiviert nur Fertig, Ersteller-Anzeige und Tag löschen. Neue Projekte nutzen `supabase/schema.sql`, das die Migration enthält.

## Update v3: Rollen und Einladungslinks
**Einspielen:** Voraussetzung ist `migration_v2.sql`. Danach im Supabase SQL Editor den Inhalt von `supabase/migration_v3.sql` ausführen (mehrfach ausführbar, keine Plan-Daten gehen verloren). Dabei wird der erste Teilnehmer jeder Reise (der Ersteller) **Administrator**, alle anderen werden **Bearbeiter**. Der bisherige Einladungslink gilt weiter als Bearbeiter-Link. Ohne v3 zeigt die App einen Hinweis und verhält sich wie bisher.

| Rolle | Darf |
|---|---|
| Administrator | Alles, dazu Einladungslinks (deaktivieren, erneuern), Teilnehmer (Rolle ändern, entfernen). Nur einer pro Reise, nicht per Link vergebbar. |
| Bearbeiter | Aktivitäten hinzufügen, ändern, verschieben, löschen, Status, Tage, Rückgängig/Wiederholen |
| Beobachter | Alles ansehen (Tage, Details, Status, Ersteller/Bearbeiter, Vorschläge), nichts ändern. Keine Bearbeiten-, Lösch-, Drag-and-drop- und Rückgängig-Funktionen. |

**Links verwalten:** Oben „Zugang“ (oder Info → Zugang). Je Link: kopieren, deaktivieren, neu generieren. Ein deaktivierter oder ersetzter Link lässt niemanden mehr beitreten. Wer schon beigetreten ist, behält seinen Zugang, außer du setzt beim Deaktivieren/Erneuern den Haken „Auch bereits beigetretene sperren“. Einzelne Teilnehmer lassen sich in der Teilnehmerliste auf Bearbeiter oder Beobachter stellen oder entfernen. Eine Rollenänderung wirkt spätestens nach 30 Sekunden bzw. beim Wiederöffnen der App.

**Sicherheit:** Die Links sind zufällige 32-stellige Tokens (neu erzeugte Links). Der Link-Code steht nicht in der Tabelle `trips`, sondern in `trip_invites`, die kein Teilnehmer direkt lesen kann. Auslesen und Verwalten geht nur über Funktionen, die den Administrator prüfen. Nach dem Beitritt steht kein Code in der Adresszeile. Ältere Links (12 Zeichen) kannst du mit „Neu generieren“ durch sichere ersetzen.

**Administrator wiederherstellen:** Die Anmeldung ist anonym und an den Browser gebunden. Gehst du auf ein anderes Gerät oder löschst die Website-Daten, bist du dort nur Bearbeiter. Wiederherstellen im SQL Editor (`TRIP` = Reise-ID aus Table Editor → trips, `NEU` = deine neue User-ID aus Authentication → Users; zuerst über den Bearbeiter-Link auf dem neuen Gerät beitreten):
```sql
update public.trip_members set role = 'editor' where trip_id = 'TRIP' and role = 'admin';
update public.trip_members set role = 'admin'  where trip_id = 'TRIP' and user_id = 'NEU';
```

## Datenschutz-Hinweise
- Adressen werden zum Geocoding an `nominatim.openstreetmap.org` gesendet, Kartenkacheln kommen von OpenStreetMap, Wetter von Open-Meteo, Bibliotheken (Leaflet, supabase-js) von jsDelivr.
- Namen der Mitreisenden werden im Änderungsverlauf gespeichert.

## Bekannte Grenzen
- Öffnungszeiten, Preise und Betriebsstatus (Tegelbergbahn, Marienbrücke, B17-Baustelle) sind Stand 17.–20.12.2026 aus öffentlichen Quellen. Vor Ort prüfen. Der Tegelbergbahn-Preis ist nicht hinterlegt, bitte in der Aktivität eintragen.
- Die Fahrzeiten im Vorschlagsplan sind Schätzwerte.
- Es gibt keine persönlichen Konten: Der Bearbeiter-Link gibt Schreibrechte an jeden, der ihn hat. Eine individuelle Benutzerverwaltung mit echter Anmeldung (E-Mail/Magic Link) wäre ein möglicher nächster Schritt.
- Die Entfernungen auf Kacheln/Karte sind Luftlinie.
