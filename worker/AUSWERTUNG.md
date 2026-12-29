# Auswertung neuer Karten (Anleitung für den Claude-Auswertungslauf)

Läuft automatisch (geplant stündlich) und verarbeitet alle Karten mit `status = 'neu'`.
Zugriff über die Supabase-REST-API mit dem service_role-Schlüssel aus den Umgebungs-Secrets
(`SUPABASE_URL`, `SUPABASE_SERVICE_KEY`). Der Schlüssel wird nie ausgegeben oder gespeichert.

## Werkzeug
`python3 -I worker/karten.py neu --limit 25` listet neue Karten als JSON und lädt die Fotos nach
`/tmp/karten/<id>/` (mit dem Read-Werkzeug ansehen). `python3 -I worker/karten.py update <id> '<json>'`
schreibt Ergebnisse. `python3 -I worker/karten.py stats` gibt einen Überblick.
Pro Lauf höchstens 25 Karten; der Rest kommt beim nächsten Lauf dran.
Für den Zuschnitt einmal pro Lauf: `pip install -q opencv-python-headless numpy`.

Karten mit `"_nur_zuschnitt": true` sind schon bewertet, nur ein Foto wurde ersetzt:
diese nur zuschneiden (siehe unten), Bewertung und status nicht ändern.

## Fotos zuschneiden (vor der Bestimmung, für Vorder- und Rückseite)
1. `python3 -I worker/karten.py zuschnitt <id>` erzeugt `<seite>-auto.jpg` (automatischer Vorschlag)
   und `<seite>-raster.jpg` (Foto mit 5-%-Raster).
2. `<seite>-auto.jpg` ansehen. Liegen alle vier Kartenkanten genau am Bildrand, ohne Hintergrund und
   ohne abgeschnittene Karte: `python3 -I worker/karten.py zuschnitt <id> <seite> auto`.
3. Sonst `<seite>-raster.jpg` ansehen, die vier Ecken der Karte in Prozent ablesen und
   `python3 -I worker/karten.py zuschnitt <id> <seite> "x1 y1 x2 y2 x3 y3 x4 y4"` aufrufen
   (oben-links, oben-rechts, unten-rechts, unten-links). Ergebnis kurz prüfen.
4. Ist die Karte auf dem Foto gar nicht vollständig zu sehen, nicht zuschneiden.
Die Fotos werden bewusst nicht nachbearbeitet (natürlicher Look), nur zugeschnitten und gerade gezogen. Das Original bleibt im Speicher, sein Pfad steht in den Notizen.

## Ablauf pro Karte
1. Fotos laden (Vorder- und Rückseite, ggf. Pack und Kassenbon) aus dem Bucket `karten`.
2. **Bestimmen:** Thema (wird beim Anlegen nicht mehr abgefragt, also immer selbst setzen; bei Zweifel Rückfrage) (pokemon / onepiece / matchattax / toppschrome; Topps Chrome ist eine eigene Sammelserie ohne Spielwerte,
   glänzend, Varianten wie Refractor/X-Fractor oft nummeriert z. B. 12/99; Name wie bei Match Attax mit Verein in Klammern), Name, Set, Set-Kürzel, Kartennummer wie
   aufgedruckt, Jahr, Seltenheit, Variante (Holo, Reverse Holo, Full Art, Alt Art, Parallel,
   Limited Edition, Crystal, Gold …), Sprache, Zustand (aus den Fotos geschätzt).
   - Sprache: de, en, ja, zh (Chinesisch), fr, it, es oder andere. Chinesische Karten immer `zh`.
   - Jahr: Ist das Jahr einer Ausgabe (z. B. chinesisch) nicht offiziell bekannt, das Jahr der
     japanischen Erstausgabe eintragen und in `notes` vermerken „Jahr = Jahr der japanischen Ausgabe“.
   - Felder, die ein Mensch schon eingetragen hat, gelten als richtig und werden nicht überschrieben,
     es sei denn, sie widersprechen dem Foto eindeutig. Dann Rückfrage statt Überschreiben.
   - Antworten auf Rückfragen stehen in `notes` („Antwort auf Rückfrage: …“).
   - **Nicht raten.** Ist Name oder Nummer nicht sicher (Erkennungssicherheit < 80 %):
     `status = 'frage'` und in `question` kindgerecht und konkret fragen, z. B.
     „Ich kann die Nummer unten rechts nicht lesen. Kannst Du sie abtippen?“
   - **To Do:** Kleinigkeiten, die Ralf oder Yano selbst klären können (z. B. „Zustand der Ecken
     prüfen“), als kurzen Satz in `todo_hinweis` schreiben, keine Rückfrage. Die App zeigt außerdem
     von selbst: fehlenden Zustand, Erkennung unter 90 % und fehlenden Kaufpreis ab 10 € Wert.
3. **Wert schätzen (EUR):** Pokémon und One Piece: Cardmarket-Trendpreis bzw. aktuelle Angebote
   für Sprache, Variante und Zustand. Match Attax: verkaufte eBay-Angebote. Weitere Quellen
   (z. B. PriceCharting, TCGplayer umgerechnet) ergänzend. `value_eur`, `value_low_eur`,
   `value_high_eur`, `value_sources` (Quellen mit Datum), `valued_at`.
4. **Ab einem Wert über 1 €** zusätzlich die ausführliche Bewertung:
   - Echtheit in % mit Begründung: Druckbild, Schrift, Farben, Rückseite, Holo-Muster, Kanten;
     Herkunft fließt ein (Kauf mit Kassenbon/Pack aus dem Handel: höher; Tausch: neutral bis
     etwas niedriger; Keine Angabe: neutral).
   - PSA-Grading: Empfehlung ja / vielleicht / nein, erwartete Note aus dem sichtbaren Zustand,
     Wert nach Grading, Kosten-Nutzen-Begründung inkl. PSA-Gebühr und Versand. Kurz erwähnen,
     wenn CGC deutlich günstiger wäre.
   - Zukunftspotenzial 5 / 10 / 20 Jahre (Richtung und grobe Wertspanne) mit Begründung.
   Unter 1 € nur Bestimmung und Wert; Echtheit, Grading und Prognose bleiben leer.
5. `number_sort` aus der Kartennummer setzen, `status = 'bewertet'`, `question = null`.

## eBay: Karten einstellen (jeder Lauf)
Sobald die Supabase-Funktion „stundenlauf“ läuft, erledigt sie diese Schritte ohne KI. Sagt der Auftrag des Laufs,
dass die eBay-Schritte nicht auszuführen sind, diesen Abschnitt überspringen.
`python3 -I worker/ebay.py einstellen` stellt alle Einzelkarten mit Verkaufsstatus „Wird eingestellt“ auf eBay ein
(Sofortkauf oder Auktion, mit Fotos) und setzt sie auf „Online“ oder bei einem Problem auf „Fehler“ mit Grund.
Danach `python3 -I worker/ebay.py beenden` (Angebote, bei denen der Haken entfernt wurde) und
`python3 -I worker/ebay.py zahlen` (Aufrufe, Beobachter, Gebote für das Menü „Verkauf“; übernimmt auch bei eBay geänderte Preise).
Nichts weiter entscheiden, keine Preise ändern. Gab es Fehler, sie in der Zusammenfassung nennen.

## Danach
Kurze Zusammenfassung per Nachricht: wie viele Karten bewertet, wie viele Rückfragen, Top-Funde.
