# Kartenarchiv

Web-App für eine Familien-Kartensammlung (Pokémon, One Piece, Topps Match Attax).
Läuft im Handy-Browser und lässt sich zum Startbildschirm hinzufügen.

- **App:** statische Seite (`index.html`, `app.js`, `store.js`, `style.css`), gehostet auf GitHub Pages.
- **Daten und Fotos:** Supabase (Postgres + Storage), Schema in `supabase/schema.sql`.
- **Auswertung:** ein geplanter Claude-Lauf bestimmt und bewertet neue Karten, siehe `worker/AUSWERTUNG.md`.
- **Stundenlauf ohne KI:** `supabase/functions/stundenlauf` prüft stündlich, ob es neue Karten gibt, startet nur dann den
  Claude-Lauf und erledigt die eBay-Schritte. Einrichtung: Kopf der Funktion und `supabase/009_stundenlauf.sql`.

## Funktionen
- Karte anlegen mit Foto Vorder- und Rückseite (Pflicht), Herkunft (Keine Angabe / Tausch / Kauf, Voreinstellung Keine Angabe), bei Kauf Preis, Datum, Foto vom Pack und vom Kassenbon.
- Archiv sortiert nach Thema, Jahr, Kartennummer; Suche und Filter. Nach Auswahl eines Themas erscheint ein Drop-down mit den Serien dieses Themas (z. B. „Champions League 2025/26“), abgeleitet aus Setname und Jahr.
- Doppelte und dreifache Karten werden markiert (2× orange, 3×+ rot) und eigens gelistet.
- Rangliste der wertvollsten Karten.
- Rückfragen von Claude, wenn eine Karte nicht sicher erkannt wurde.
- Alle Felder manuell änderbar; Löschen nur für Admin.
- Verkauf (Teil 2): Haken „Verkaufen“, Preis, Format (Sofortkauf/Auktion), Plattform, Verkaufsstatus; Filter „Verkauf“. Verkaufte Karten zählen nicht mehr zu Wert und Doppelten. Nur Admins dürfen Verkaufsfelder ändern (in der Datenbank abgesichert).
- Tauschliste (Tab „Doppelt“): „Wir bieten“ kommt automatisch aus den Doppelten, „Wir suchen“ wird eingetragen, die Tauschhilfe vergleicht die Werte. Admins können einen Link (`tausch.html#…`) einschalten; ohne Login gibt die Datenbank darüber nur die Kartendaten der Tauschliste frei (Funktion `tauschliste`), Fotos sind verkleinerte Kopien im Bucket `tausch`. Doppelte im Verkauf stehen grau mit „Steht zum Verkauf“ dabei (`supabase/006_tausch_verkauf.sql`, nach `003_tauschliste.sql` ausführen; danach `008_wunsch_topps_chrome.sql` für Topps Chrome auf der Wunschliste). Für Kleinanzeigen erzeugt die App Titel, Text und Fotos zum Kopieren; eingestellt wird von Hand (keine Anbindung).

- Angebotsarten: Einzelkarte (Sofortkauf oder Auktion, optional Preisvorschlag mit Mindestgrenze), Aussuch-Angebot (eBay-Varianten, max. 250 Karten, Preis je Karte) und Themen-/Vereinspaket (Gesamtpreis, Sofortkauf oder Auktion, optional Preisvorschlag). Eine Karte steckt höchstens in einem Angebot.

## Einrichtung
1. Supabase-Projekt anlegen (Region Frankfurt), `supabase/schema.sql` danach `supabase/002_verkauf.sql` und `supabase/003_tauschliste.sql`, `supabase/003_angebote.sql` und `supabase/004_ebay.sql` im SQL Editor ausführen. Für eBay außerdem die Edge-Funktionen `supabase/functions/ebay-token` und `supabase/functions/ebay-deletion` anlegen (danach `supabase/005_ebay_zahlen.sql` ausführen) (Dashboard → Edge Functions → Via Editor; bei ebay-deletion „Verify JWT“ aus und Secret `EBAY_VERIFICATION_TOKEN` setzen).
2. Unter Authentication: E-Mail-Bestätigung ausschalten, Registrierung (Sign ups) ausschalten.
3. Nutzer anlegen (Authentication → Add user, „Auto confirm“): E-Mail `<spitzname>@kartenarchiv.app`, Passwort = 6-stellige PIN.
   Danach in `profiles` je eine Zeile mit `id`, `display_name` und `role` (`admin` oder `kind`).
4. In `config.js` Project URL und anon key eintragen.
5. GitHub Pages für den Branch `main` aktivieren.

Ohne Eintrag in `config.js` läuft die App im Demo-Modus (Daten nur im Browser).

## Change-Log

Jede sichtbare Änderung an der App bekommt einen Eintrag in `changelog.json`
(neuestes Datum oben, kurze Sätze in einfachem Deutsch), wo es etwas zu sehen gibt
mit Screenshot in `changelog/` (nur Beispieldaten, das Repo ist öffentlich). Die App zeigt ihn
im Menü unter dem Namen → „Change-Log“. Danach `tools/version.sh` ausführen.
