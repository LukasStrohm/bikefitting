# Bike-Fitting-App (Rennrad) – Projektbeschreibung für Claude

## Ziel
Eine Web-App nur für Bike-Fitting am **Rennrad**. Ablauf für die nutzende Person:
1. Video(s) hochladen (eine Seitenansicht Pflicht; optional zweite Seitenansicht von der anderen Körperseite und Frontansicht)
2. App erkennt per Computer Vision die Körperhaltung und berechnet die Fitting-Metriken
3. App gibt Empfehlungen – **jede mit Evidenz-Label und ehrlicher Unsicherheit**
4. Fitting wird gespeichert; beim nächsten Fitting (1–3 Monate später) Vergleich mit dem letzten

Nutzer: Lukas selbst und z. B. sein Vater (eigener Browser, eigene Daten). Kein Login, kein Server.

## Grundprinzip: wissenschaftlich ehrlich
Die App ist ein **Messwerkzeug mit transparenter Bewertung**, kein Orakel.
- Jede Bewertung/Empfehlung trägt ein Evidenz-Label:
  - 🟢 **Studienbasiert** (Zielbereich aus Studien/Reviews)
  - 🟠 **Faustregel** (Expertenerfahrung, keine belastbaren Studien)
  - ⚪ **Nur Info** (wird angezeigt, aber keine Empfehlung)
- Jede Empfehlung zeigt: Ist-Wert, Zielbereich, Quelle (Kurzform), Messunsicherheit.
- Empfehlungen nur, wenn die Abweichung **größer als die Messunsicherheit** ist (Standard: ±5°, in config.js). Sonst: „im Rahmen der Messgenauigkeit ok“.
- Max. eine Änderung pro Bereich und Fitting, kleine Schritte (max. ~5–10 mm), danach neu messen.
- Disclaimer in der UI: Richtwerte, kein Ersatz für professionelles Fitting; bei Schmerzen Fachperson.

## Technik (verbindlich)
- Reine statische Web-App: `index.html`, `css/style.css`, `js/*.js` als ES-Module. **Kein Build-Step, kein Framework, kein Backend.**
- Analyse läuft komplett im Browser. **Videos verlassen nie das Gerät.**
- Speichern: `localStorage` (in try/catch) + Export/Import als JSON-Datei.
- Hosting: GitHub Pages. Lokal testen mit VS Code „Live Server“.
- UI-Sprache: Deutsch. Code-Kommentare: Deutsch, kurz.

### Pose-Modell (austauschbar!)
- `js/pose.js` definiert eine **einheitliche Schnittstelle**: Eingabe Video-Frame → Ausgabe Liste benannter Punkte
  (`hip, knee, ankle, heel, toe, shoulder, elbow, wrist` je Seite `left`/`right` = anatomische Körperseite, dazu einzeln `nose`; jeweils `{x, y, confidence}`).
- Alle anderen Module arbeiten nur mit diesen Namen, **nie mit modellspezifischen Indizes**.
- MediaPipe erkennt die Körperseiten in der Seitenansicht korrekt (getestet). Die Ableitung kameranah/kamerafern macht `analysis.js` über die Fahrtrichtung.
- Backend v1: **MediaPipe Pose Landmarker** (`@mediapipe/tasks-vision` per CDN, Modell `pose_landmarker_full` bzw. `heavy`, `runningMode: "VIDEO"`, `numPoses: 1`). Liefert Ferse + Fußspitze.
- Backend v2 (später, Meilenstein 8): **RTMPose mit Halpe-26-Keypoints** (inkl. Fußpunkte) über ONNX Runtime Web. Dann A/B-Vergleich beider Modelle auf denselben Videos.
- Modellwahl: Standard in `config.js`, zusätzlich in der UI umschaltbar (full/heavy).

## Dateistruktur (Ziel)
```
index.html
css/style.css
js/app.js            UI, Ablauf, Tabs
js/pose.js           Modell-Schnittstelle + Backends (MediaPipe, später RTMPose)
js/analysis.js       Frame-für-Frame-Analyse, Fahrtrichtung/kameranah, Fuß-Plausibilität, Qualität
js/filter.js         Signalverarbeitung (Ausreißer, Lücken, Butterworth-Glättung)
js/camera.js         Erkennung von Kamerabewegung
js/metrics.js        Winkel, Tret-Zyklen, Metriken
js/recommend.js      Bewertung + Empfehlungen mit Evidenz-Label
js/storage.js        Speichern, Historie, Export/Import
js/config.js         ALLE Zielbereiche, Quellen, Labels, Schwellen (zentral)
```

## Aufnahme
- Anleitung in der App, mit Checkliste vor dem Upload:
  - **Handy fest abstellen (Stativ/Hocker), nicht freihand**
  - Kamera auf Hüfthöhe, **im rechten Winkel zum Rad**, ca. 2–3 m Abstand, Person in Bildmitte (Linsenverzerrung am Rand)
  - Eng anliegende Kleidung, gutes Licht, ganze Person + Rad im Bild
  - Optional: farbige Klebepunkte auf Trochanter, seitlichem Kniegelenk, Außenknöchel, Schulter, Ellbogen, Handgelenk
  - 30–60 s gleichmäßig treten, Hände an den Hoods
- App fragt ab: **Intensität beim Filmen** (locker / zügig), Kurbellänge, Ziel (Komfort/Langstrecke oder Sportlich).
- App erkennt Kamerabewegung (Drift fester Punkte) und warnt.
- **Seitenansicht: Fahrtrichtung im Bild wird automatisch bestimmt** (Median der x-Position von Nase und Handgelenken relativ zur Hüftmitte). Fahrtrichtung links im Bild = linke Körperseite zur Kamera. Erkannte Richtung und abgeleitete Körperseite werden angezeigt und sind **manuell änderbar**. Die Körperseite (`bodySide`) und ob sie automatisch/manuell bestimmt wurde, werden mit dem Fitting gespeichert. Gegenprobe: Wird die kameraferne Seite deutlich sicherer erkannt, Warnung.
- **Optional zweites Seitenvideo** von der anderen Körperseite (Kamera auf die andere Seite des Rads, gleicher Abstand/Höhe, gleiche Intensität), für den Beinvergleich.

## Messung
- Intern wird mit „kameranah“/„kamerafern“ gearbeitet. Ausgewertet wird **ausschließlich die kameranahe Seite**; die kameraferne ist verdeckt und vom Modell nur geschätzt.
- Frames mit niedriger confidence verwerfen; Ausreißer (Hampel), kurze Lücken linear füllen; Glättung (Butterworth 6 Hz, filtfilt).
- **Fuß-Plausibilität:** Fußspitze muss in Fahrtrichtung vor der Ferse liegen; Fußlänge (Ferse–Fußspitze) max. 30 % vom Median abweichend (Schwelle in config.js). Sonst nur Ferse + Fußspitze dieses Frames ungültig → interpolieren. Anzahl in der Qualitätstabelle zeigen.
- **Tret-Zyklen über den Knöchel:** Phase = Winkel des Knöchels um den Mittelpunkt seiner Bahn; Zyklus von 9 Uhr bis 9 Uhr, darin UT/OT/3 Uhr. Zyklen außerhalb 40–140 U/min verwerfen.
- **Modell in der UI umschaltbar** (full/heavy); pro Analyse Laufzeit, ms/Frame, brauchbare Frames, Zyklen und Kniebeugung UT (Median + IQR) in einer Vergleichstabelle.
- Werte immer als **Median über alle erkannten Tret-Zyklen**, dazu Streuung (IQR) anzeigen.
- Tret-Zyklen: unterer Totpunkt (UT) = Fuß am tiefsten, oberer Totpunkt (OT) = am höchsten, 3 Uhr = Fuß am weitesten vorne.
- **Manuelle Korrektur:** Am Standbild des UT (und OT) kann man die Punkte per Drag & Drop auf die anatomischen Landmarken ziehen (Trochanter major, Kniegelenk lateral, Malleolus lateralis). Korrigierte Werte werden bevorzugt und gekennzeichnet. Hintergrund: Pose-Modelle setzen Gelenkzentren anders als Bike-Fitter.
- Maßstab (Pixel → mm): Durchmesser der Knöchel-Bahn ≈ 2 × Kurbellänge. Als Näherung kennzeichnen.

## Metriken, Zielbereiche, Evidenz (Werte in config.js)
1. **Sattelhöhe – 🟢 Studienbasiert**
   Kniebeugung am UT = 180° − Winkel(Hüfte, Knie, Knöchel), **dynamisch gemessen**.
   Ziel: locker 33–43°, zügig 30–40° (Review Millour et al. 2019; Ferrer-Roca et al.).
   (Statische Holmes-Werte 25–35° gelten NICHT für Videomessung beim Treten.)
   Empfehlung in mm **geometrisch berechnen**: Abstand Hüfte–Knöchel bei Ziel-Kniewinkel (Kosinussatz mit gemessenen Ober-/Unterschenkellängen) minus aktueller Abstand → nötige Änderung der Sattelhöhe (Näherung, Sprunggelenkhaltung konstant angenommen).
2. **Sattelversatz – 🟠 Faustregel**
   Primär: Hüftwinkel am OT (Schulter–Hüfte–Knie, geschlossenster Wert), Richtwert 55–65° Straße (Burt 2014, Erfahrung).
   KOPS (Knie über Pedalachse bei 3 Uhr) nur ⚪ als Info – keine biomechanische Grundlage.
   Hinweis: Versatz beeinflusst Hüft- und Rückenwinkel (Review Husband et al. 2024).
3. **Reach & Drop – 🟠 Faustregel**
   Rückenwinkel (Hüfte–Schulter zur Horizontalen): sportlich 30–45°, Komfort 50–60° (Pruitt & Matheny 2006, Erfahrung).
   Schulterwinkel (Hüfte–Schulter–Ellbogen) und Ellbogenwinkel: ⚪ nur Info (keine Referenzwerte).
   Empfehlungen hier vorsichtig formulieren (Komfort, Beweglichkeit individuell).
4. **Sprunggelenk – ⚪ Nur Info**
   Sprunggelenkwinkel (Knie–Knöchel–Fußspitze) Min/Max/Range, Fußwinkel am UT.
   Modelle messen das Sprunggelenk am schlechtesten → keine Empfehlung. Aber: Warnhinweis, wenn starke Fußstreckung am UT den Kniewinkel beeinflusst.
5. **Knie-Tracking frontal – ⚪ Nur Info (qualitativ)**
   Seitliche Abweichung Knie von Linie Hüfte–Knöchel, je Bein. Nur Muster anzeigen („wandert deutlich nach innen“), keine mm-Empfehlung. Keine belegten Empfehlungen zu Cleats/Q-Faktor.
6. **Beinvergleich (nur mit zwei Seitenvideos) – ⚪ Nur Info**
   Gegenüberstellung je Metrik linkes vs. rechtes Bein (Median + IQR beider Videos), v. a. Kniebeugung am UT und Sprunggelenk.
   Differenz nur als „Unterschied“ werten, wenn sie **größer als die kombinierte Messunsicherheit** ist; sonst „kein messbarer Unterschied“.
   Hinweis: Unterschiede können auch vom Aufnahme-Setup kommen (Abstand, Höhe, Winkel der Kamera je Seite) – nur bei gleichem Setup vergleichen.
   Deutlicher Unterschied → Hinweis auf mögliche Beinlängendifferenz/Fehlstellung, Abklärung durch Fachperson; **keine** automatische Ausgleichs-Empfehlung (Keile, Unterlagen).
   Sattelhöhe bei zwei Videos: 🟠 Faustregel (Fitter-Praxis, keine Studien): am Bein mit der geringeren Kniebeugung am UT ausrichten, damit kein Bein überstreckt.

Reihenfolge der Empfehlungen: Sattelhöhe → Sattelversatz → Reach/Drop.

## Speichern & Vergleich
- Pro Fitting: Datum, Profil (z. B. „Lukas“, „Papa“), Rad, Ziel, Intensität, Kurbellänge, Modell + Version, alle Metriken (Median + IQR), manuell korriert ja/nein, Empfehlungen, umgesetzte Änderungen (Freitext). **Keine Videos speichern.**
- Seitenvideos je Körperseite: `sideViews: { left: {...} | null, right: {...} | null }` – Schlüssel = `bodySide` (kameranahe Körperseite, aus Fahrtrichtung), je Eintrag Metriken, Qualität, Warnungen, manuell korrigiert ja/nein. Mindestens ein Eintrag; Beinvergleich nur, wenn beide vorhanden.
- Verlauf vergleicht **gleiche Körperseite** mit gleicher Körperseite.
- Ansicht „Verlauf“: aktuelles vs. letztes Fitting, Differenzen farbig; Hinweis, dass Vergleiche nur bei gleichem Aufnahme-Setup aussagekräftig sind.
- Export/Import JSON.

## Meilensteine
1. Grundgerüst: Upload Seitenansicht, Video mit Skelett-Overlay
2. Frame-für-Frame-Analyse, Fahrtrichtung → kameranahe Seite, Qualitätsfilter, Fuß-Plausibilität, Fortschritt, Modellwahl + Vergleich
3. Tret-Zyklen + alle seitlichen Metriken (Median, IQR), Diagramm Kniewinkel
4. Eingaben (Kurbellänge, Ziel, Intensität), config.js, Bewertung mit Evidenz-Labels, Empfehlungen
5. Manuelle Korrektur am UT-/OT-Standbild
6. Zweites Seitenvideo (andere Körperseite) + Beinvergleich; Frontansicht (optional), Knie-Tracking qualitativ
7. Profile, Speichern, Verlauf, Export/Import, Aufnahme-Anleitung, GitHub Pages
8. Zweites Pose-Backend (RTMPose Halpe-26) + A/B-Vergleich

## Stand & Erkenntnisse (nach Meilenstein 2)
**Erledigt:** Meilenstein 1 + 2. Vorgezogen aus Meilenstein 3: Tret-Zyklen-Erkennung und Kniebeugung am UT (Median + IQR, als „vorläufig, ⚪ nur Info“ angezeigt). Offen für Meilenstein 3: übrige Metriken, Diagramm Kniewinkel.

**Seitenzuordnung – gelernt:**
- MediaPipe liefert links/rechts **anatomisch korrekt**, auch in der Seitenansicht. Keine „Korrektur“ von Vertauschungen einbauen. Ein früherer Ansatz (Viterbi-Zuordnung pro Frame mit Tiefe `z`) beruhte auf einer falschen Annahme und wurde verworfen. Ebenso verworfen: Pflichtauswahl der Körperseite beim Upload.
- Ablauf jetzt: Fahrtrichtung automatisch → `nearSide = facing` → direkt `pose[nearSide]` von MediaPipe verwenden (keine Umbenennung). Confidence nur als Notlösung (Richtung uneindeutig) und als Gegenprobe (Warnung).
- Kameraferne Seite wird **nie** ausgewertet, nur in der Rohvorschau gezeichnet.
- Overlay-Farben aktuell: Weiß = Rohausgabe beider Seiten (Vorschau/während Analyse), Orange = kameranahe ausgewertete Seite (unabhängig von links/rechts). In M1/M2 hieß Blau = links, Orange = rechts → das hat einmal verwirrt. Offener Vorschlag: Farbe wieder an die Körperseite koppeln (Blau links, Orange rechts).

**Fuß-Plausibilität:** Ungültige Fußpunkte (Spitze nicht vor Ferse, Länge > 30 % vom Median) werden nur bis `maxGapSeconds` (0,1 s) interpoliert; längere Lücken bleiben bewusst leer.

**Modell laden / Ladezustand:**
- Modelldatei wird per `fetch` mit Fortschritt geladen (`Content-Length` lesbar, CORS ok) und als `modelAssetBuffer` an MediaPipe übergeben; Bibliothek/WASM lädt parallel. Größen: full ≈ 9,4 MB, heavy ≈ 30,7 MB.
- Analyse-Button zeigt die Zustände: Download (% mit Balken, sonst unbestimmter Balken) → „Modell wird vorbereitet…“ → „Analyse starten“; bei Fehler rote Box mit „Erneut versuchen“. Das erste Vorbereiten dauerte im Test ca. 13 s (GPU-Initialisierung), danach < 1 s.
- Farbregel der UI: neutral/blau für Status, **Gelb für Warnungen, Rot nur für Fehler**.
- Geladene Modelle bleiben pro Sitzung im Cache (`detectors` in app.js).

**Analyse-Laufzeit:** Frame-für-Frame per Springen im Video (`currentTime` + `seeked`), deterministisch, aber langsam (Handyvideos: Keyframe-Abstand). Falls zu langsam: `analysis.fps` senken oder später ein Abspiel-Modus (schneller, kann Frames auslassen).

**Zwei Seitenvideos (geplant, Meilenstein 6):** Analyse ist bereits pro Video aufgebaut, jedes Ergebnis trägt `bodySide`. Datenmodell `sideViews: { left, right }` siehe „Speichern & Vergleich“, Beinvergleich siehe Metrik 6.

**Testen ohne Node.js:** Auf Lukas' Rechner gibt es kein Node. Logik-Tests laufen über `python -m http.server` + Headless-Chrome (`--dump-dom` für reine Logik mit künstlichen Daten). Bei echten Downloads **nicht** `--virtual-time-budget` verwenden (Timer laufen dann schneller als das Netz); stattdessen schickt die Testseite ihr Protokoll per `fetch("/DONE?…")` an den Test-Server. Testdateien nur im Scratchpad, nicht im Projekt.

## Arbeitsweise mit Lukas
- Lukas lernt dabei programmieren (kennt Java, etwas Python, wenig JavaScript). **Nach jeder Änderung kurz auf Deutsch erklären, was der Code macht.**
- In kleinen Schritten, ein Meilenstein nach dem anderen. Vor größeren Änderungen erst einen kurzen Plan zeigen.
- Nach jedem funktionierenden Schritt einen Git-Commit vorschlagen (kurze deutsche Commit-Message).
- Zielbereiche, Quellen und Schwellen nie im Code verstreuen, immer in `config.js`.
