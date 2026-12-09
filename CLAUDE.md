# Bike-Fitting-App (Rennrad) – Projektbeschreibung für Claude

## Ziel
Eine Web-App nur für Bike-Fitting am **Rennrad**. Ablauf für die nutzende Person:
1. Video(s) hochladen (eine Seitenansicht Pflicht; optional zweite Seitenansicht von der anderen Körperseite und Frontansicht)
2. App erkennt per Computer Vision die Körperhaltung und berechnet die Fitting-Metriken
3. App gibt Empfehlungen – **jede mit Evidenz-Label und ehrlicher Unsicherheit**
4. Fitting wird gespeichert; beim nächsten Fitting (1–3 Monate später) Vergleich mit dem letzten

Nutzer: die Projektleitung selbst und z. B. Familienmitglieder (eigener Browser, eigene Daten). Kein Login, kein Server.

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
- Modellwahl: Standard in `config.js` = **heavy** (seit dem Modellvergleich in M5, siehe „Stand & Erkenntnisse“), zusätzlich in der UI umschaltbar (full = „schneller“).

## Dateistruktur (Ziel)
```
index.html
css/style.css
js/app.js            UI, Ablauf, Tabs
js/pose.js           Modell-Schnittstelle + Backends (MediaPipe, später RTMPose)
js/analysis.js       Frame-für-Frame-Analyse, Fahrtrichtung/kameranah, Fuß-Plausibilität, Qualität
js/filter.js         Signalverarbeitung (Ausreißer, Lücken, Butterworth-Glättung)
js/camera.js         Erkennung von Kamerabewegung
js/metrics.js        Winkel, Umdrehungen/Tempo, Tret-Zyklen, Metriken
js/charts.js         Diagramme (Canvas), z. B. Diagnose Knöchel-Bahn
js/manual.js         Manuelle Korrektur: Standbilder wählen, Winkel, Vergleich manuell vs. Modelle, Wiederholbarkeit (reine Rechnung)
js/marker.js         Standbild-Editor (Zoom, Verschieben, Punkte setzen/ziehen, Pfeiltasten)
js/recommend.js      Bewertung + Empfehlungen mit Evidenz-Label
js/storage.js        Speichern, Historie, Export/Import
js/history.js        Verlauf: zwei Fittings vergleichen (Schwelle mit Bootstrap, Einordnung zum Zielbereich)
js/config.js         ALLE Zielbereiche, Quellen, Labels, Schwellen (zentral)
tests/synthetic.html Synthetischer Test der Pipeline (Live Server öffnen, grün/rot pro Prüfung)
tests/m7-flow.html   Ablauf-Test der echten App (Video → Analyse → Speichern → Neuladen → Liste → Ansehen/Vergleichen/Löschen), mit tests/app-frame.html
tests/fixtures/      webm.js (Testvideo nur im Speicher), synthetic-person.js (Landmarken für das Replay-Backend)
.gitignore           Videos (*.mp4, *.mov, *.webm …) und Arbeitsordner (scratchpad/) nie ins Repo
```
**Das Repo ist öffentlich:** Videos nie in den Projektordner kopieren oder committen.

## Aufnahme
- Anleitung in der App, mit Checkliste vor dem Upload:
  - **Handy fest abstellen (Stativ/Hocker), nicht freihand**
  - Kamera auf Hüfthöhe, **im rechten Winkel zum Rad**, ca. 2–3 m Abstand, Person in Bildmitte (Linsenverzerrung am Rand)
  - Eng anliegende Kleidung, gutes Licht, ganze Person + Rad im Bild
  - **Kurze, enge Hose, Knie gut sichtbar** (sonst unsichere Knie-Erkennung → Lücken)
  - Optional: farbige Klebepunkte auf Trochanter, seitlichem Kniegelenk, Außenknöchel, Schulter, Ellbogen, Handgelenk
  - 30–60 s gleichmäßig treten, Hände an den Hoods
  - **Videomodus: normales Video mit 60 fps als Standard-Empfehlung.** Zeitlupe nur als Option, mit Hinweis: Die App schätzt den Faktor und fragt nach; iPhone-Zeitlupen laufen am Anfang/Ende in Normaltempo, diese Teile werden nicht ausgewertet.
  - In der App: aufklappbare „Anleitung zur Aufnahme“ in Karte 1 (seit 7d, siehe unten).
- App fragt ab: **Intensität beim Filmen** (locker / zügig), Kurbellänge, Ziel (Komfort/Langstrecke oder Sportlich).
- App erkennt Kamerabewegung (Drift fester Punkte) und warnt.
- **Seitenansicht: Fahrtrichtung im Bild wird automatisch bestimmt** (Median der x-Position von Nase und Handgelenken relativ zur Hüftmitte). Fahrtrichtung links im Bild = linke Körperseite zur Kamera. Erkannte Richtung und abgeleitete Körperseite werden angezeigt und sind **manuell änderbar**. Die Körperseite (`bodySide`) und ob sie automatisch/manuell bestimmt wurde, werden mit dem Fitting gespeichert. Gegenprobe: Wird die kameraferne Seite deutlich sicherer erkannt, Warnung.
- **Optional zweites Seitenvideo** von der anderen Körperseite (Kamera auf die andere Seite des Rads, gleicher Abstand/Höhe, gleiche Intensität), für den Beinvergleich.

## Messung
- Intern wird mit „kameranah“/„kamerafern“ gearbeitet. Ausgewertet wird **ausschließlich die kameranahe Seite**; die kameraferne ist verdeckt und vom Modell nur geschätzt.
- Frames mit niedriger confidence verwerfen; Ausreißer (Hampel), kurze Lücken linear füllen; Glättung (Butterworth 6 Hz, filtfilt).
- **Fuß-Plausibilität:** Fußspitze muss in Fahrtrichtung vor der Ferse liegen; Fußlänge (Ferse–Fußspitze) max. 30 % vom Median abweichend (Schwelle in config.js). Sonst nur Ferse + Fußspitze dieses Frames ungültig → interpolieren. Anzahl in der Qualitätstabelle zeigen.
- **Tret-Zyklen über den Knöchel:** Phase = Winkel des Knöchels um den Mittelpunkt seiner Bahn; Umdrehung von 9 Uhr bis 9 Uhr, darin UT/OT/3 Uhr. Zyklen außerhalb 40–140 U/min (**Echtzeit**) verwerfen.
- **Zeitbasis / Zeitlupe:** Die Videodatei sagt nicht, ob sie eine Zeitlupe ist (exportierte Handy-Zeitlupen sind konstante 30-fps-Dateien). Ablauf in `processAnalysis`:
  1. In Videozeit aufbereiten, Umdrehungen **ohne Grenzen** finden, Trittfrequenz aus den gleichmäßigen Umdrehungen schätzen.
  2. Unter 40 U/min → Zeitlupe. Kandidaten = alle Faktoren (2×/4×/8×), deren echte Trittfrequenz in den Zyklus-Grenzen 40–140 U/min liegt (`cycles.minRpm/maxRpm`).
     - **Mehr als ein Kandidat → nicht automatisch wählen** (`timeScale.pending`): deutliche Rückfrage oben in der Ergebnis-Karte, z. B. „Zeitlupe erkannt: 4× (ca. 54 U/min) oder 8× (ca. 108 U/min)? Prüfe in den Kamera-Einstellungen: 120 fps = 4×, 240 fps = 8×.“ (Aufnahme-fps = Bildrate der Datei × Faktor), ein Knopf pro Kandidat. **Bis zur Auswahl keine Ergebnisse** (Qualitätsübersicht, Kniebeugung, Diagnose, Modellvergleich ausgeblendet; nur Hinweise zur Aufnahme). Später (M7): ein Fitting mit `pending` darf nicht gespeichert werden.
     - Genau ein Kandidat → automatisch wählen (bevorzugt 60–110 U/min, am nächsten an 85) mit Hinweis „Zeitlupe erkannt (ca. X×), Trittfrequenz dann ca. Y U/min. Stimmt das?“.
     - Auswahl „Zeitlupe“ (automatisch/Echtzeit/2×/4×/8×) bleibt immer zum Korrigieren.
  3. Echte Bildrate = Abtastrate × Faktor; **alle** Filter (Hampel-Fenster, Lückenfüllung, Butterworth) und die Zyklen laufen danach in Echtzeit.
- **Abtastrate = Bildrate der Videodatei, max. 60** (`analysis.maxFps` in config.js; kein Schalter für normale Nutzer). Gemessen beim Laden des Videos: kurz stumm abspielen, `mediaTime` aus `requestVideoFrameCallback` sammeln (`measureFrameRate`), grobe Bilddauer aus den kleinsten Abständen, dann über die Gesamtdauer genau (ausgelassene Bilder mitgezählt), auf übliche Raten runden (`frameRateFromTimes`). Nicht messbar → `analysis.defaultFps` (30). Bei Zeitlupe gilt die Rate der Datei (meist 30). Überschreibung 30/60 nur in der aufgeklappten Diagnose (gilt ab der nächsten Analyse). Verwendete Abtastrate + Quelle (erkannt/manuell/Standard) steht in der Qualitätsübersicht und in der Modellvergleich-Tabelle.
- **Tempowechsel:** Tempo jeder Umdrehung relativ zur vorherrschenden Dauer (frame-gewichteter Median). Mehr als 1,6× schneller → „faster“ (Normaltempo-Teil), mehr als 1,6× langsamer → „slower“ (Treten unterbrochen), lückenlose Nachbarn einer schnelleren Umdrehung → „transition“ (Übergang, nur teilweise gestreckt). Ausgewertet werden nur gleichmäßige Umdrehungen; Hinweis mit Videozeit-Bereich.
- **Diagnose** (aufklappbar unter der Qualitätstabelle): Knöchel-Höhe über die Videozeit, Umdrehungsgrenzen, UT ●/OT ○, ✓ ausgewertet (grün) / ✗ verworfen (orange) + Tabelle aller Umdrehungen mit Grund; Fadenkreuz-Tooltip per Maus und Pfeiltasten.
- **Modell in der UI umschaltbar** (full/heavy); pro Analyse Laufzeit, ms/Frame, brauchbare Frames, Zyklen und Kniebeugung UT (Median + IQR) in einer Vergleichstabelle.
- Werte immer als **Median über alle erkannten Tret-Zyklen**, dazu Streuung (IQR) anzeigen.
- Tret-Zyklen: unterer Totpunkt (UT) = Fuß am tiefsten, oberer Totpunkt (OT) = am höchsten, 3 Uhr = Fuß am weitesten vorne.
- **Manuelle Korrektur:** An mehreren UT- und OT-Standbildern setzt man die Punkte selbst auf die anatomischen Landmarken (Trochanter major, Kniegelenk lateral, Malleolus lateralis, Schulter, Ellbogen, Handgelenk, Ferse, Fußspitze) – blind per Klick, dann Drag & Drop. Ab `manual.minFrames` markierten Frames je Metrik werden die manuellen Werte bevorzugt und mit ✋ gekennzeichnet. Hintergrund: Pose-Modelle setzen Gelenkzentren anders als Bike-Fitter. Details siehe „Meilenstein 5“ unten.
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
- Pro Fitting: Datum, Profil (z. B. „Anna“, „Ben“), Rad, Ziel, Intensität, Kurbellänge, Modell + Version, alle Metriken (Median + IQR), manuell korriert ja/nein, Empfehlungen, umgesetzte Änderungen (Freitext). **Keine Videos speichern.**
- Seitenvideos je Körperseite: `sideViews: { left: {...} | null, right: {...} | null }` – Schlüssel = `bodySide` (kameranahe Körperseite, aus Fahrtrichtung), je Eintrag Metriken, Qualität, Warnungen, manuell korrigiert ja/nein, manuelle Punkte + Modellvergleich (`manual`, siehe Meilenstein 5). Mindestens ein Eintrag; Beinvergleich nur, wenn beide vorhanden.
- Verlauf vergleicht **gleiche Körperseite** mit gleicher Körperseite.
- Verlauf vergleicht nur Fittings mit **gleichem Pose-Modell** (`model.model`, z. B. full vs. heavy, und Backend). Bei unterschiedlichem Modell: deutlicher Hinweis (gelb), dass Differenzen auch vom Modell kommen können (full/heavy unterscheiden sich systematisch um ca. 3°, siehe „Modellunterschied“); Differenzen dann nicht farbig als Veränderung werten.
- Je Seitenvideo zusätzlich die Zeitbasis: `timeScale: { factor, source: "auto" | "manual" }` (Zeitlupenfaktor, 1 = Echtzeit) und die Abtastrate: `sampling: { fps, source: "detected" | "manual" | "default", nativeFps }`.
- Ansicht „Verlauf“: aktuelles vs. letztes Fitting, Differenzen farbig; Hinweis, dass Vergleiche nur bei gleichem Aufnahme-Setup aussagekräftig sind.
- Export/Import JSON.

## Meilensteine
1. Grundgerüst: Upload Seitenansicht, Video mit Skelett-Overlay
2. Frame-für-Frame-Analyse, Fahrtrichtung → kameranahe Seite, Qualitätsfilter, Fuß-Plausibilität, Fortschritt, Modellwahl + Vergleich
3. Tret-Zyklen + alle seitlichen Metriken (Median, IQR), Diagramm Kniewinkel
4. Eingaben (Kurbellänge, Ziel, Intensität), config.js, Bewertung mit Evidenz-Labels, Empfehlungen
5. Manuelle Korrektur am UT-/OT-Standbild; dazu Vergleich am selben Standbild: manuell gesetzte Punkte gegenüber full und heavy (Abweichung der Punkte in px/mm und der daraus berechneten Winkel, v. a. Kniebeugung UT, Schulter, Ellbogen) – klärt, welches Modell näher an den Landmarken liegt
6. ~~Zweites Seitenvideo (andere Körperseite) + Beinvergleich; Frontansicht (optional), Knie-Tracking qualitativ~~ → **zurückgestellt** (siehe „Stand & Erkenntnisse“)
7. Profile, Speichern, Verlauf (nur gleiches Modell vergleichen, sonst deutlicher Hinweis), Export/Import, Aufnahme-Anleitung, GitHub Pages
8. ~~Zweites Pose-Backend (RTMPose Halpe-26) + A/B-Vergleich~~ → **zurückgestellt** (Entscheidung der Projektleitung: erst eine laufende App, Verbesserungen danach)

## Stand & Erkenntnisse (nach Meilenstein 5)
**Erledigt:** Meilenstein 1–5 und 7 (7a–7e). **Meilenstein 6 und 8 zurückgestellt.** Die App läuft öffentlich auf GitHub Pages.

**Meilenstein 7 – Plan (von der Projektleitung freigegeben):** 7a Speichern + Profile (+ Ablauf-Test zuerst), 7b Verlauf, 7c Export/Import, 7d Aufnahme-Anleitung, 7e GitHub Pages. Festlegungen:
- **Verlauf-Schwelle** = max(Untergrenze, Bootstrap-Unsicherheit des Medians), Untergrenze vorläufig 3° in config.js – nicht ±5°: die ±5° sind überwiegend Modellversatz und heben sich bei gleichem Modell und Setup auf.
- **Farben im Verlauf:** grün = zum Zielbereich hin, orange = weg davon; liegen beide Werte im Zielbereich: neutral „im Bereich“. Unter der Schwelle: „kein messbarer Unterschied“. Anderes Modell: gelber Hinweis, keine Farben. Verglichen wird nur gleiche Körperseite und gleiches Rad.
- Rad: Freitext mit Vorschlägen (Räder aus früheren Fittings des Profils).
- Karte 6 zeigt dauerhaft den Hinweis: Daten nur in diesem Browser, regelmäßig exportieren.
- 7e: Vor dem Push prüfen und berichten, ob das Repo privat ist (Pages im Free-Plan braucht öffentlich) und ob in der gesamten Git-Historie Videos, Rohdaten oder persönliche Angaben liegen. **Ohne OK der Projektleitung nichts veröffentlichen.**

**7a erledigt – Speichern und Profile (`js/storage.js`):**
- localStorage, ein Schlüssel `storage.key` (config.js; Tests nutzen einen eigenen), Format `{ storeVersion: 1, profiles: [{id, name, createdAt}], fittings: [Fitting + {id, profileId, bike, changesMade, savedAt}], lastProfileId }`. Reine Funktionen mit übergebenem Speicher; Änderungen liefern ein neues Objekt, die App übernimmt es erst nach erfolgreichem Schreiben (`commit`).
- Fehler sichtbar in Karte 1 (rot): Speicher gesperrt (privates Fenster), voll (`QuotaExceededError`), beschädigt/fremdes Format/neuere Version → **wird nicht überschrieben**, Speichern gesperrt.
- Karte 1: Profil – Auswahl enthält nur vorhandene Profile, daneben Knopf „Neues Profil“ (öffnet Zeile mit Name, „Anlegen“, „Abbrechen“); ohne Profil statt Auswahl „Noch kein Profil“ und Zeile direkt offen. Name eindeutig ohne Groß/Klein, max. 40 Zeichen; zuletzt gewähltes Profil beim Start wieder gewählt; Profilwechsel leert das Rad und schlägt das Rad des Profils vor; Rad (Freitext, Vorschläge). Karte 5: „Fitting speichern“ + Freitext „Was hast du seit dem letzten Fitting geändert?“; gesperrt mit Grund (keine Analyse, Zeitlupenfaktor offen, kein Profil, Speicher kaputt). Ein Video = eine Sitzung: erneutes Speichern **ersetzt** den Eintrag („Gespeicherten Eintrag aktualisieren“, Hinweis wenn seit dem Speichern geändert), neues Video = neuer Eintrag. Gespeichert wird das Fitting-Objekt (Kennzahlen, Bewertung, manuelle Punkte als Koordinaten), keine Videos/Bilder/Rohdaten (~25 KB je Fitting).
- Karte 6 „Gespeicherte Fittings“: Liste des Profils (Datum, Rad, Seite, Modell, Kniebeugung UT mit ✋, Änderung), Freitext HTML-escaped. Vergleich folgt in 7b.
- **Replay-Backend** in pose.js (`pose.backend: "replay"`, `replay.poseAt(video, ms, variant)`, Modellname `replay_<variante>`, kein Download) – für Tests (und später aufgezeichnete Landmarken).
- **Ablauf-Test `tests/m7-flow.html`** (zuerst gebaut, läuft in run.sh): echtes WebM (VP8 über WebCodecs, nur im Speicher, `fixtures/webm.js`), synthetische Landmarken (`fixtures/synthetic-person.js`), App in einem iframe (`tests/app-frame.html`, Konfiguration vor dem Start über `window.parent.__appTestSetup`); Profil anlegen → Analyse → Speichern → **Neuladen** (neues iframe, localStorage bleibt) → Liste, zweites Fitting, Speicher voll, beschädigte Daten. Gegenproben (je ein eingebauter Fehler → rot): Speichern schreibt nicht, Liste beim Start fehlt, Duplikat statt Ersetzen, alte globale Variable in renderResults (wie der verworfene M6-Fehler).
- Gelernt: Unit-Tests der Module reichen nicht – ein Fehler in app.js (übrig gebliebene globale Variable) fiel im verworfenen M6-Entwurf erst im Browser auf. Headless-Chrome mit `--virtual-time-budget`: Kodieren/Dekodieren läuft echt in anderen Threads, die virtuelle Zeit springt sonst davon → Testseiten mit echtem Video bremsen sie mit einem Timer, der je Tick kurz echt rechnet (Zählschleife). `--timeout` statt virtueller Zeit hilft nicht (DOM wird beim Laden ausgegeben).
- Gelernt (Browser-Test der Projektleitung): `.row { display: flex }` war stärker als das `hidden`-Attribut → Zeile „Neues Profil“ blieb sichtbar. Fix: globale Regel `[hidden] { display: none !important; }` in style.css. Tests prüfen Sichtbarkeit mit `el.checkVisibility()`, nicht nur `el.hidden` (Test war vorher rot).
- Unit-Tests P1–P3 in synthetic.html (nachgebauter Speicher: leer, beschädigt, fremd, neuere Version, gesperrt, voll, Profile, Ersetzen, Sortierung, Räder).

**7b erledigt – Verlauf (`js/history.js`, Karte 6):**
- Jedes gespeicherte Fitting hat „Ansehen“ → Detailansicht (nur ansehen, nichts wird neu berechnet): Rad, Körperseite, Modell, Eingaben, Zyklen, Zeitlupe, manuell ja/nein, Änderung; Metriken mit Bewertung von damals, Empfehlungen (mit mm), Hinweise zur Aufnahme. „Schließen“, „Dieses Fitting löschen“ (mit Rückfrage `confirm`; ist es der Eintrag der laufenden Sitzung, kann das aktuelle Video wieder neu gespeichert werden).
- „Vergleichen mit“: kein Vergleich / „Aktuell (nicht gespeichert)“ (nur wenn ein Fitting da ist, das noch nicht oder geändert gespeichert ist; Rad = Eingabefeld) / alle anderen Fittings des Profils. Standard = letztes älteres Fitting mit gleichem Rad (ohne Groß/Klein, Leerzeichen) und gleicher Seite.
- `compareFittings(x, y, CONFIG.history)`: Reihenfolge egal (älteres = damals). Andere Seite oder anderes Rad → kein Vergleich (Grund). Je Metrik Schwelle = max(Untergrenze, Bootstrap-Halbbreite 95 % der Mediandifferenz); Untergrenze `history.floorDeg` 3° bzw. `floorMm` 5 mm (beide vorläufig). Bootstrap mit festem Startwert (mulberry32, `bootstrapSeed`) → gleiche Daten, gleiche Schwelle. Einordnung: `noChange` (≤ Schwelle), `toward`/`away` (Abstand zum Zielbereich des **neueren** Fittings kleiner/größer), `inRange` (beide im Bereich), `changed` (Metrik ohne Zielbereich oder anderes Modell → ohne Farbe), `missing`. Hinweise: anderes Modell (gelb), anderes Ziel/Intensität, nur Untergrenze (ältere Fittings ohne Einzelwerte), manuell gegen Modell.
- Dafür speichert `buildFitting` je Metrik die Einzelwerte `values` (je Zyklus bzw. je markiertem Standbild bei ✋, auf 0,1 gerundet).
- Gespeicherte Texte und Zahlen werden beim Anzeigen escaped bzw. nur als echte Zahlen formatiert (Vorbereitung für Import in 7c: importierte Daten sind fremd).
- Tests H1–H4 in synthetic.html (Einordnung, Bootstrap vs. Untergrenze, Determinismus, Näherungsformel Standardfehler des Medians, was verglichen werden darf; Gegenprobe: dieselbe Person mit anderer Länge/Startphase → alles „kein messbarer Unterschied“, Differenzen ≠ 0). Ablauf-Test: Einzelwerte gespeichert, Ansehen, Standard-Vergleich, gleiche Person → alles noChange, „Aktuell“ nach Änderung der Intensität, älteres Fitting verändert → grün, Löschen (abbrechen/bestätigen), Neuladen, HTML in gespeichertem Rad wird nicht ausgeführt, 400 px. Gegenproben rot: Bootstrap ignoriert, toward/away vertauscht, kein Standard-Vergleich, Rad nicht escaped, „Aktuell“ fehlt, Tabelle ohne `.table-scroll`.

**7c erledigt – Export/Import (`js/storage.js`, Karte 6):**
- „Alle Daten exportieren“: Datei `bikefitting-export-JJJJ-MM-TT.json` = `{ app: "bikefitting", storeVersion, exportedAt, profiles, fittings }` (alle Profile, keine Videos), Download über unsichtbaren Link (Blob, nur im Browser). Gesperrt ohne Daten oder bei kaputtem Speicher.
- „Importieren …“: `parseImport` prüft streng (importierte Daten sind fremd): JSON, Kennung `app`, Version ≤ eigene, Profile (Kennung, Name ≤ 40, eindeutig), Fittings (Kennung eindeutig, Profil in der Datei, Datum, Rad/Änderung-Länge, Modell, Eingaben aus den erlaubten Optionen, genau eine Körperseite, Metriken nur Zahlen/null, Einzelwerte nur Zahlen, Hinweise/Empfehlungstexte nur Text). Fehler → rote Meldung, nichts übernommen. Größer als `storage.importMaxMB` (20) → abgelehnt.
- `mergeImport` **führt zusammen, ersetzt nie** (von der Projektleitung so gewählt): Profile mit gleichem Namen (ohne Groß/Klein) werden zusammengelegt, Profil-Kennung schon vergeben (anderer Name) → neue Kennung; Fittings mit vorhandener Kennung werden übersprungen („schon vorhanden, nicht überschrieben“). Meldung mit Zahlen (neu / vorhanden / Profile). Zweimal importieren ist harmlos.
- Tests E1–E3 in synthetic.html (Hin und zurück, zweimal, Zusammenführen, Kennungs-Konflikt, Vorhandenes bleibt, 13 ungültige Dateien). Ablauf-Test: Export (Inhalt = gespeichert, Dateiname), leerer Browser → Import → Liste wieder da, nochmal importieren, kaputte Datei, Neuladen. Gegenproben rot: Duplikate nicht übersprungen, Einzelwerte nicht geprüft, Vorhandenes überschrieben, Export ohne Fittings, Import ohne Prüfung (Testseite hängt → zählt als Fehler).

**7d erledigt – Anleitung zur Aufnahme (Karte 1, `<details id="guide">`, zugeklappt):**
- Abschnitte: Rad und Kamera (Rad auf der Rolle **waagerecht** – sonst stimmen Rücken-/Hüftwinkel nicht; Handy fest; Hüfthöhe, rechter Winkel, 2–3 m; Bildmitte, quer; kameranahe Seite wird ausgewertet; Position für spätere Vergleiche markieren/notieren), Kleidung und Licht (kurze enge Hose, nicht gegen Fenster, optional Klebepunkte), Filmen (60 fps, einfahren, 30–60 s, Hoods, so treten wie bei „Intensität“ angegeben, Zeitlupe mit Hinweis, Video bleibt auf dem Gerät).
- Checkliste mit 7 Punkten zum Abhaken, Zähler „x von 7 abgehakt“ – nur eine Hilfe, sperrt nichts, wird nicht gespeichert.
- Ablauf-Test: zugeklappt, Abschnitte, Zähler, alles abgehakt, 400 px. Gelernt: Die Prüfung „ragt nichts über die Karte“ mit den Rändern der Elemente übersieht überstehenden **Text** (kein eigenes Element) → zusätzlich `scrollWidth > clientWidth` der Karte prüfen (Gegenprobe `white-space: nowrap` war vorher grün, jetzt rot; auch für die Detailansicht in Karte 6 ergänzt).

**7e erledigt – GitHub Pages:**
- Adresse: `https://<github-benutzer>.github.io/bikefitting/` (Branch `main`, Ordner `/`, eingeschaltet von der Projektleitung in den Repo-Einstellungen; `gh` ist lokal nicht installiert). `.nojekyll` im Repo: Dateien werden unverändert ausgeliefert. Alle Pfade relativ, MediaPipe per https vom CDN. GitHub-Pages-Cache bis 10 min (`max-age=600`) → nach einem Push kann die neue Version kurz dauern.
- Vorab-Prüfung (berichtet, OK eingeholt): Repo war schon öffentlich; gesamte Historie (19 Commits) ohne Videos, Bilder, Rohdaten, große Dateien, Schlüssel, lokale Pfade, IP-Adressen. Persönliche Angaben in den Dateien (Namen, Handymodell, Videoname) wurden **anonymisiert** („Projektleitung“, Beispielprofile „Anna“, „Ben“, „Carla“). Bewusst **nicht** geändert: ältere Versionen in der Git-Historie (nur per Umschreiben + Force-Push entfernbar) und die Autor-Adresse der Commits. Keine neuen persönlichen Angaben in Repo-Dateien schreiben.
- Geprüft: alle Dateien 200 mit richtigem Typ über https, neuester Stand ausgeliefert, App startet in Headless-Chrome ohne Konsolenfehler. Handy-Test der Projektleitung über die Pages-Adresse (Video, Analyse, Speichern, Neuladen, Vergleich, Export): „scheint alles zu passen“.
- Daten sind je Adresse getrennt (localStorage pro Origin): lokal (Live Server) gespeicherte Fittings erscheinen online nicht → lokal exportieren, online importieren.

**Meilenstein 8 zurückgestellt (Entscheidung der Projektleitung):** erst eine laufende App (M7 komplett inkl. GitHub Pages), Verbesserungen wie RTMPose später.

**Meilenstein 6 zurückgestellt (Entscheidung der Projektleitung):** zweites Seitenvideo, Beinvergleich und Frontansicht (Knie-Tracking) werden vorerst nicht umgesetzt. Begründung: Die Messunsicherheit (Schwelle für einen Beinvergleich ~3°) ist größer als typische Effekte von Beinlängendifferenzen, und zwei Videos verdoppeln den Aufnahmeaufwand. Ein bereits begonnener Entwurf von Schritt 1 (zwei Videos in der UI, Speicherformat v2) wurde nicht committet und verworfen. Die Abschnitte zu zweitem Video, Beinvergleich (Metrik 6) und Knie-Tracking (Metrik 5) oben bleiben als Beschreibung für später stehen, gelten aber nicht für M7. Das Datenmodell `sideViews: { left, right }` bleibt so, wie es ist (ein Eintrag je Fitting).

**Meilenstein 5 – Manuelle Korrektur und Modellvergleich (`js/manual.js`, `js/marker.js`, Karte „4. Manuelle Korrektur und Modellvergleich“; Bewertung ist jetzt Karte 5):**
- Hinweis in UI und hier, wörtlich: „Näher an der manuellen Markierung“ heißt **näher an der Bike-Fitting-Konvention** (Trochanter, lateraler Gelenkspalt, Malleolus), nicht automatisch „wahrer“. Die Zielbereiche (Millour u. a.) wurden mit genau diesen Hautmarkern gemessen. Deshalb ist die manuelle Markierung die richtige Bezugsgröße für die Bewertung.
- **Frame-Auswahl:** `manual.framesPerPhase` (4) Zyklen gleichmäßig über die ausgewerteten Zyklen (`floor((k+0,5)·N/n)`), je Zyklus ein UT-Frame (Knöchel am tiefsten, `c.ut`) und ein OT-Frame = **Frame mit dem engsten Hüftwinkel** (wie die Metrik „Hüftwinkel am OT“, nicht Fuß ganz oben). Die Auswahl wird **einmal pro Video aus dem gerade aktiven Lauf** festgelegt und bleibt fest; manuell, full und heavy werden auf genau diesen Frames gemessen, auch wenn ein anderes Modell einen anderen Frame als engsten hätte. Die Herkunft (Lauf, Modell, Hardware, Abtastrate, Fahrtrichtung, Zeitlupe) wird angezeigt und gespeichert. „Neu festlegen“ nur, solange nichts markiert ist.
- Gleicher Frame = gleiche Videozeit `(i+0,5)/fps`; bei anderer Abtastrate eines Laufs der nächste Frame (Abstand wird angezeigt). Verglichen werden die **gefilterten** kameranahen Punkte (das, was in die Metriken eingeht). Manuelle Markierungen gehören zum Video (nicht zum Modell) und bleiben bei einer neuen Analyse erhalten; ein neues Video löscht sie.
- **Blind markieren:** Modellpunkte (und bei der Wiederholung die erste Markierung) sind bis „Fertig“ ausgeblendet, Punkte starten NICHT an der Modellposition – sonst übernimmt man die Modellpunkte und die Markierung liegt künstlich nah an dem Modell, das die Startpunkte geliefert hat. Ändern einer Markierung nur über „Neu markieren“ (wieder blind). Ansicht danach: Ebenen manuell/2. Markierung/full/heavy ein- und ausblendbar.
- Editor: Klick setzt aktiven Punkt und springt zum nächsten offenen, Ziehen am Punkt verschiebt ihn, Ziehen daneben verschiebt das Bild, Mausrad/+/− Zoom (1–8×), Pfeiltasten 1 px (Umschalt 5 px), „nicht sichtbar“ möglich. Standbild wird einmal aus dem Video kopiert (Canvas, nur im Speicher).
- **Winkel am Frame** (`MANUAL_ANGLES` in config.js, Rechenvorschrift identisch zu metrics.js): Kniebeugung (UT), Hüftwinkel (OT), Rücken/Schulter/Ellbogen/Sprunggelenk (UT+OT), Fußwinkel (UT).
- **Ausgleich zum genauen UT:** Der UT liegt meist zwischen zwei Frames (metrics.js interpoliert). Bei der Auswahl wird je UT-Frame `offsets` = Modellwert interpoliert − Modellwert am Frame gespeichert (aus dem Lauf der Auswahl) und für die Bewertung auf den manuellen Wert addiert. Der Vergleich manuell vs. Modell läuft ohne Ausgleich (beide am selben Frame). Synthetisch: wahre Geometrie am Frame markiert → 36,9° mit Ausgleich, 39,1° ohne, wahr 36,3° (Rest = Fehler der Modell-Interpolation selbst).
- **Manuelle Werte in der Bewertung:** je Metrik Median über die markierten Frames (Mittel aus 1. und 2. Markierung) + Ausgleich; gilt ab `manual.minFrames` (3) Frames (`applyManual`, Modellwert bleibt unter `values[key].model`). Kennzeichnung ✋ in Metrik-Tabelle und Bewertung (Modellwert daneben). `assess` liefert je Bewertung `valueSource: "manual" | "model"` (nicht `source` – das ist die Literaturquelle!). Messunsicherheit bleibt ±5°. Die mm-Berechnung der Sattelhöhe nutzt weiter die Segmentlängen des Modells.
- **Vergleich je Frame:** Winkel manuell vs. full vs. heavy (Δ = Modell − manuell) und Abstand je Punkt in px und mm (Maßstab Kurbellänge, Näherung). **Zusammenfassung:** je Winkel und Modell Median mit Vorzeichen (systematische Verschiebung) und Median |Δ|, Wiederholbarkeit (Median |Δ| zwischen zwei blinden Markierungen desselben Frames) und Einschätzung: „X näher“ nur, wenn der Unterschied der Modelle größer ist als die Wiederholbarkeit, sonst „nicht entscheidbar“; ohne Wiederholung „Wiederholbarkeit unbekannt“.
- **Fitting:** `sideViews[side].manual = { selection, frames: [{id, phase, cycle, frame, videoTime, offsets, marked, points, repeat, angles, models: {full|heavy: {frame, angles, diff, deviationPx}}}], summary, repeatability, values, applied }`, `manuallyCorrected` = mindestens eine Metrik manuell, je Metrik `source`. Nur Koordinaten, keine Bilder.
- Tests M1–M7 in `tests/synthetic.html` (`mkPts` = Punkte mit bekannten Richtungen → exakt bekannte Winkel, Toleranz 1e-9, auch gespiegelt). UI-Smoke-Test `tests/m5-smoke.html` (App lädt ohne Fehler, Editor mit Pointer-/Tastatur-Ereignissen) läuft in `bash tests/run.sh` mit.
- **Ergebnis Modellvergleich (nach M5)** – Testvideo in Normaltempo (enge Kleidung, Kurbel 170 mm), 8 Frames manuell markiert, davon 6 doppelt (blind). Abw. Median = Modell − manuell:
  | Winkel | full | heavy | Wiederholbarkeit | Einschätzung |
  |---|---|---|---|---|
  | Kniebeugung UT | −4,4° | −1,3° | 0,4° | **heavy klar näher** (3,1° > 0,4°) |
  | Hüftwinkel OT | +2,9° | −2,9° | – | nicht entscheidbar (gleich weit, entgegengesetzt) |
  | Rücken | −1,9° | −3,0° | 0,2° | full näher (um 0,4° > 0,2°) – praktisch ohne Bedeutung: 0,4° liegt weit unter der Messunsicherheit (±5°) und ändert keine Bewertung |
  Landmarken (Median Abstand): Knie full 7,2 px / heavy 4,3 px, Trochanter 6,8 / 5,7 px.
  Vorher ohne Markierung gemessen (Kniebeugung UT): normal-full 39,2°, normal-heavy 44,3°, slomo-full 40,8°, slomo-heavy 44,2°; Hüftwinkel OT normal-full 69,8° als Ausreißer (sonst 62,6–64,2°).
  → **heavy ist jetzt Standard** (`pose.mediapipe.variant`), full bleibt als „schneller“ wählbar.
  **Einschränkung:** ein Video, eine Person, ein Markierer (Projektleitung). Kein allgemeiner Beleg, nur ein begründeter Standard. Beide Modelle unterschätzen hier die Kniebeugung gegenüber der Konvention (full deutlich). Bei anderen Personen, Kleidung oder Kamera-Setups erneut prüfen; mehr Videos/Markierer würden die Aussage stützen.

**Meilenstein 4 – Bewertung und Empfehlungen (`js/recommend.js`, Karte „4. Bewertung und Empfehlungen“):**
- Eingaben in Karte 1 (`CONFIG.inputs`): Kurbellänge (Standard `metrics.crankLengthDefaultMm` 170, erlaubt 150–185; ungültig → Hinweis, letzter gültiger Wert bleibt), Ziel (`sport`/`comfort`), Intensität (`easy`/`brisk`). **Auch nach der Analyse änderbar**, alles rechnet sofort neu (keine neue Bildanalyse).
- Zielbereiche/Quellen in `TARGETS` (config.js), Bereiche + Reihenfolge in `AREAS`, Evidenz-Label weiter in `SIDE_METRICS` (Kniebeugung 🟢, Hüftwinkel OT + Rücken 🟠, Rest ⚪). Schwellen in `CONFIG.assessment`.
- **Drei Stufen**, Abweichung = Abstand zur nächsten Bereichsgrenze: `in` (im Bereich) / `near` (≤ ±5° = „im Rahmen der Messgenauigkeit ok“, keine Empfehlung) / `off` (> 5° → Empfehlung).
- Status je Bereich: `now` nur für den **ersten** Bereich mit `off` („Jetzt ändern“), weitere `off` → `later` („Nach der Änderung neu messen“). Außerdem `ok`, `okUncertain`, `unmeasurable`, `blocked` (weniger als `cycles.minCycles` Zyklen → keine Empfehlung).
- **Sattelhöhe in mm:** Ziel = **Mitte** des Bereichs (locker 38°, zügig 35°). Abstand Hüfte–Knöchel per Kosinussatz mit gemessener Ober-/Unterschenkellänge (`metrics.segments`, Median px über die Zyklen) für Ziel- und Ist-Wert, Differenz / Maßstab (Kurbellänge) = Gesamtänderung. Angezeigt getrennt: Gesamtänderung, **erster Schritt max. 10 mm** (`maxStepMm`), Unsicherheit in mm aus Ist ± 5°. Näherung: Sattel ändert sich wie der Abstand Hüfte–Knöchel, Sprunggelenk konstant. Bei Fußwinkel UT > 35° (`footExtensionWarnDeg`, 🟠) Hinweis, dass die mm-Angabe unsicherer ist.
- **Sattelversatz:** Hüftwinkel OT < 55° → „Sattel ca. 5 mm nach vorne“, > 65° → „nach hinten“ (Begründung: bei festem Rücken öffnet ein Sattel weiter vorne den Hüftwinkel; von der Projektleitung bestätigt). Immer Hinweis: vorne senkt die effektive Sattelhöhe, hinten erhöht sie → Sattelhöhe neu prüfen. Bei engem Hüftwinkel zusätzlich: kann auch von zu tiefem Sattel oder zu tiefem/weitem Lenker kommen.
- **Reach/Drop nur als Option** (`optional: true`), nie als Anweisung, z. B. „Haltung eher sportlich. Wenn du es komfortabler willst: Lenker etwas höher oder näher (ca. 5 mm).“ Grund: Faustregel, stark von Vorliebe und Beweglichkeit abhängig.
- Faustregeln ohne mm-Berechnung: feste Schrittweite `ruleStepMm` (5 mm).
- **Fitting-Objekt** (`buildFitting` in app.js) (früher als JSON-Vorschau in der Bewertungskarte, seit dem Abschluss von M7 entfernt – das JSON gibt es über den Export): Datum, Eingaben, Modell, `sideViews: {left, right}` mit Metriken (Median/IQR), Bewertung, Empfehlungen (inkl. mm), `timeScale`, `sampling`, `bodySideSource`, `manuallyCorrected: false`. Speichern/Verlauf → Meilenstein 7. Bei `timeScale.pending` gibt es kein Fitting.
- Tests L1–L13 in `tests/synthetic.html`: `makePerson({hip, back})` erzeugt Testpersonen mit gezielter Abweichung; erwartete mm unabhängig aus 2L·cos(Kniebeugung/2) · Kurbellänge / R. Geprüft: alles im Bereich → keine Empfehlung; Sattel zu hoch/zu tief → Richtung + mm (± 2 mm) + Schritt 10 mm + Unsicherheit; knapp daneben; locker vs. zügig; Kurbellänge 165 skaliert; Sattelversatz vor/zurück mit Hinweisen; Rücken als Option (Komfort/sportlich); nur ein „Jetzt ändern“; zu wenige Zyklen; gespiegelt gleich.

**Modellunterschied full vs. heavy – gelernt am echten Testvideo (nach M4):**
- Beide Modelle sind für sich **reproduzierbar** (heavy heute = gleicher Wert wie der Lauf aus M3), unterscheiden sich aber **systematisch**: Kniebeugung UT 40,4° (full) vs. 43,3° (heavy), also ca. 3°; Schulter- und Ellbogenwinkel bei full ca. 3–4° kleiner.
- Der Unterschied liegt innerhalb der Messunsicherheit (±5°), kann aber die Bewertung kippen: Bei „locker“ (33–43°) ist full „im Bereich“, heavy „knapp daneben“.
- ~~Welches Modell stimmt, ist offen~~ → geklärt in M5 für ein Video: heavy liegt bei der Kniebeugung UT näher an der manuellen Markierung (siehe „Ergebnis Modellvergleich“ oben, mit Einschränkung).
- Das Modell steht im Fitting-Objekt (`model`: Modellname, Backend, Version, Hardware); der Verlauf (M7) vergleicht nur bei gleichem Modell.

**Meilenstein 3 (Metriken):** Karte „3. Metriken“: Tabelle aller seitlichen Metriken (Median, IQR, Zyklen n/gesamt, Evidenz-Label, Hinweis; Definitionen in `SIDE_METRICS` in config.js, vorerst alle ⚪) und Diagramm Kniebeugung über die Videozeit mit UT/OT. Einzelwerte je Zyklus in `cycle.values` (für M5).

**Metriken – Festlegungen:**
- Vorzeichen unabhängig von der Fahrtrichtung (`dir`): Rückenwinkel = Neigung Hüfte→Schulter (0° flach, 90° aufrecht); Fußwinkel UT positiv = Fußspitze tiefer als Ferse; „Knie vor/hinter dem Knöchel (Näherung)“ positiv = Knie vorne. KOPS wird mit dem **Knöchel** statt der Pedalachse angenähert (Pedalachse ist kein Modellpunkt).
- Hüftwinkel OT = kleinster Winkel Schulter–Hüfte–Knie im Zyklus; Rücken/Schulter/Ellbogen = Median im Zyklus; Sprunggelenk Min/Max/Range im Zyklus. Werte über einen Zyklus nur bei ≥ 80 % gültigen Frames (`metrics.minCycleCoverage`).
- Maßstab px→mm: mittlerer Abstand der Knöchel-Punkte vom Bahnmittelpunkt ≈ Kurbellänge (Breite/Höhe der Bahn fiel bei 20 Bildern/Umdrehung 1–2 % zu klein aus). Kurbellänge aus der Eingabe (seit M4).
- **UT und 3 Uhr werden zwischen Frames interpoliert** (Parabel durch die drei Knöchel-Werte um das Extrem, Wert linear dazwischen). Gelernt: Bei 30 fps/90 U/min dreht die Kurbel 18° pro Frame; mit Hüfte hinter dem Tretlager lag die Kniebeugung am besten Frame sonst ~3° daneben (39,1° statt 36,3°). Außerdem entschied bei zwei gleich weit vorne liegenden Frames die Rundung (gespiegeltes Video ergab anderen Wert).

**Seitenzuordnung – gelernt:**
- MediaPipe liefert links/rechts **anatomisch korrekt**, auch in der Seitenansicht. Keine „Korrektur“ von Vertauschungen einbauen. Ein früherer Ansatz (Viterbi-Zuordnung pro Frame mit Tiefe `z`) beruhte auf einer falschen Annahme und wurde verworfen. Ebenso verworfen: Pflichtauswahl der Körperseite beim Upload.
- Ablauf jetzt: Fahrtrichtung automatisch → `nearSide = facing` → direkt `pose[nearSide]` von MediaPipe verwenden (keine Umbenennung). Confidence nur als Notlösung (Richtung uneindeutig) und als Gegenprobe (Warnung).
- Kameraferne Seite wird **nie** ausgewertet, nur in der Rohvorschau gezeichnet.
- Overlay-Farben aktuell: Weiß = Rohausgabe beider Seiten (Vorschau/während Analyse), Orange = kameranahe ausgewertete Seite (unabhängig von links/rechts). In M1/M2 hieß Blau = links, Orange = rechts → das hat einmal verwirrt. Offener Vorschlag: Farbe wieder an die Körperseite koppeln (Blau links, Orange rechts).

**Lücken und ihre Gründe:** `processed.missing[name][i]` = Grund, warum ein Punkt nach dem Filtern fehlt (`noPose`, `lowConf`, `foot`, `outlier`); der Diagramm-Tooltip zeigt ihn in Lücken an. Am echten Testvideo (iPhone 4×): Knie Confidence ok 94 % → Lücken von 0,6–1,4 s Videozeit, Grund `lowConf`.

**Verworfen: Knie mit Confidence 0,3–0,5 über Segmentlängen „retten“** (analog Fuß-Check). Synthetisch geprüft: Längen-Toleranz ±10 % lässt ein quer verschobenes Knie (±20–40 px bei 300 px Oberschenkel) zu 100 % durch → Kniebeugung am UT 7–15° falsch; selbst ±2 % lässt noch 7°-Fehler durch und verwirft schon bei 3 px Rauschen 28 % der richtigen Knie. Grund: Nahe der Streckung ändern sich die Segmentlängen kaum, wenn das Knie quer zur Linie Hüfte–Knöchel wandert. Besser: Aufnahme (kurze enge Hose) und später RTMPose (M8).

**Fuß-Plausibilität:** Ungültige Fußpunkte (Spitze nicht vor Ferse, Länge > 30 % vom Median) werden nur bis `maxGapSeconds` (0,1 s) interpoliert; längere Lücken bleiben bewusst leer.

**Modell laden / Ladezustand:**
- Modelldatei wird per `fetch` mit Fortschritt geladen (`Content-Length` lesbar, CORS ok) und als `modelAssetBuffer` an MediaPipe übergeben; Bibliothek/WASM lädt parallel. Größen: full ≈ 9,4 MB, heavy ≈ 30,7 MB.
- Analyse-Button zeigt die Zustände: Download (% mit Balken, sonst unbestimmter Balken) → „Modell wird vorbereitet…“ → „Analyse starten“; bei Fehler rote Box mit „Erneut versuchen“. Das erste Vorbereiten dauerte im Test ca. 13 s (GPU-Initialisierung), danach < 1 s.
- Farbregel der UI: neutral/blau für Status, **Gelb für Warnungen, Rot nur für Fehler**.
- **Layout / Handy:** Jede Tabelle steht in `<div class="table-scroll">` (waagerecht scrollbar, bleibt in der Karte). Die App muss bei ca. 400 px Breite funktionieren (Handy). Lange Erklärungen nicht in Tabellenzellen: Kurztext in der Zelle, Details als Tooltip (`title`) **und** sichtbar aufklappbar darunter (Tooltips gibt es auf dem Handy nicht). Prüfen mit `tests/layout-test.html` (läuft in `bash tests/run.sh` mit): App im iframe bei 400/960 px, nichts ragt über die Karte, Diagramme (Scrollen, feste Achse, Schärfe, Tastatur, Touch, Canvas-Grenzen).
- **Diagramme (Kniebeugung, Knöchel-Bahn):** Mindestbreite je Umdrehung `charts.minRevolutionPx` (25 px, nach der typischen Umdrehungsdauer = Median). Ist das breiter als die Karte, scrollt das Canvas in `.chart-scroll` waagerecht und der Hinweis „← seitlich scrollen →“ erscheint; sonst volle Kartenbreite wie bisher (Desktop: ~30 Umdrehungen ohne Scrollen). Die y-Achse ist ein eigenes Canvas (`.chart-axis`) über dem linken Rand und scrollt nicht mit. Schärfe: Canvas immer in Gerätepixeln (Breite × devicePixelRatio), begrenzt durch Breite `charts.maxCanvasPx` (16384) **und** Fläche `charts.maxCanvasArea` (16 777 216 = 4096², Grenze von iOS Safari); dann wird die Dichte in x und y gleich reduziert (`canvasPixels` in charts.js). Test: sehr langes Video (120 s, 60 fps, 140 U/min) bei dpr 3 – bei 300 px Höhe greift die Breitengrenze, bei 900 px die Flächengrenze (ohne sie: 34,5 MP). Bedienung: Maus folgt dem Zeiger; Touch = Tippen zeigt den Zeitpunkt (Tooltip bleibt), Wischen scrollt, Tippen außerhalb blendet aus; Pfeiltasten scrollen den Container mit.
- **Test auf echtem Handy (nach M5, Commit `fe74bec`):** aktuelles iPhone, Safari, App über lokalen Server im WLAN (http, saubere Kopie des Commits per `git archive`, nicht der Projektordner). Geprüft von der Projektleitung: Diagramme waagerecht wischen (y-Achse bleibt stehen, Hinweis „← seitlich scrollen →“), Tippen zeigt Tooltip, senkrechtes Scrollen der Seite, Tabellen (scrollen in der Karte), Standbild-Editor mit dem Finger. **Keine Auffälligkeiten.** Noch nicht geprüft: Android/Chrome. Seit 7e läuft die App auf GitHub Pages (siehe unten).
- Geladene Modelle bleiben pro Sitzung im Cache (`detectors` in app.js).

**Analyse-Laufzeit:** Frame-für-Frame per Springen im Video (`currentTime` + `seeked`), deterministisch, aber langsam (Handyvideos: Keyframe-Abstand). Ein 60-fps-Video braucht doppelt so lange wie 30 fps. Falls zu langsam: in der Diagnose 30 wählen oder später ein Abspiel-Modus (schneller, kann Frames auslassen).

**Zwei Seitenvideos (Meilenstein 6, zurückgestellt):** Analyse ist bereits pro Video aufgebaut, jedes Ergebnis trägt `bodySide`. Datenmodell `sideViews: { left, right }` siehe „Speichern & Vergleich“, Beinvergleich siehe Metrik 6.

**Zeitlupe – gelernt am echten Testvideo** (iPhone-Zeitlupe, exportiert als 30 fps, 47 s, 1418 Frames):
- Symptom: 100 % Punkte erkannt, aber 0 Zyklen – alle 7 Umdrehungen hatten 7–14 U/min Videozeit und fielen an `minRpm = 40`.
- **Richtig ist 4×** (das Test-iPhone nimmt Zeitlupe mit 120 fps auf → ≈ 54 U/min, lockeres Treten). Die erste Version schlug automatisch **8×** vor (≈ 108 U/min), weil 54 U/min unter dem plausiblen Bereich 60–110 liegt – **der Vorschlag war falsch**. Bei iPhones: 240 fps-Zeitlupe = 8×, 120 fps = 4×.
- Konsequenz: Bei mehreren möglichen Faktoren fragt die App jetzt und zeigt bis zur Auswahl nichts an (siehe „Zeitbasis / Zeitlupe“). Am Testvideo geprüft: Rückfrage „4× (ca. 54 U/min) oder 8× (ca. 108 U/min)?“ erscheint, Ergebnisse ausgeblendet; nach Klick auf 4×: 5 Zyklen, Kniebeugung UT 40,1° (IQR 0,7°), eine Umdrehung mit Pause verworfen. (Mit 8× waren es 6 Zyklen, 40,7°, IQR 1,5° – der Kniewinkel hängt kaum vom Faktor ab, die Trittfrequenz schon.)
- Folge der Regel: Fast jede Zeitlupe mit üblicher Trittfrequenz (70–100 U/min) ist mehrdeutig, weil der halbe Faktor oft auch noch ≥ 40 U/min ergibt. Automatisch gewählt wird nur, wenn genau ein Faktor in 40–140 passt (z. B. 56 U/min in 8×).
- Nach der Korrektur auf 8× werden Normaltempo-Abschnitte stark geglättet (Filter nehmen 240 echte Bilder/s an) und teils nicht mehr als einzelne schnelle Umdrehungen erkannt → deshalb die Regel „Übergang“ für Nachbarn schneller Umdrehungen.
- Bildraten-Messung am echten Video (Headless-Chrome): 30 fps erkannt, Video danach wieder pausiert an der alten Stelle.

**Tests:**
- **Tests liegen in `/tests`** und gehören ins Repo. `tests/synthetic.html` erzeugt künstliche Bewegungen (Echtzeit, 8×, 4×, Zeitlupe mit Normaltempo-Rändern, falscher manueller Faktor, mehrdeutiger Faktor → Rückfrage, eindeutige Zeitlupe → automatisch, Faktorvorschlag wie beim echten Testvideo, Echtzeit mit 60 fps, Bildraten-Erkennung aus Zeitstempeln und Wahl der Abtastrate, gespiegelt = Fahrt nach rechts mit identischen Metriken). Die Testperson ist mit **bekannten Winkeln** konstruiert (realistische Hüftposition hinter dem Tretlager; Rücken 40°, Schulter 90°, Ellbogen 150°, Sprunggelenk 100° ± 15°); Erwartungswerte rechnet der Test unabhängig aus der Geometrie (`geom(ph)`). Er prüft sie mit den echten Modulen; Ergebnis grün/rot pro Prüfung, im Titel „PASS n/n“ bzw. „FAIL“. Nach Änderungen an analysis/metrics/filter immer laufen lassen.
- **Synthetische Tests und Layout-Test immer und nur mit `bash tests/run.sh`** (Git Bash) ausführen – das Skript führt `tests/synthetic.html`, `tests/layout-test.html`, `tests/m5-smoke.html` und `tests/m7-flow.html` nacheinander aus (je Seite Titel + Fehler, Exit-Code 1, wenn eine Seite rot ist oder fehlt) – keine eigenen Ad-hoc-Befehle dafür. Das Skript startet `python -m http.server` nur an 127.0.0.1 im Projektordner (Port 8765, änderbar per `PORT=…`), startet Headless-Chrome mit eigenem Profil in `scratchpad/chrome-test-profile` (`--dump-dom --virtual-time-budget=20000`), gibt den Titel („PASS n/n“ / „FAIL …“) und jede fehlgeschlagene Prüfung (Name, erwartet, ist) aus, beendet den Server per `kill` und den Test-Chrome nur über den Filter „scratchpad + Profilpfad“ in der CommandLine. Exit-Code 0 = alles grün, sonst 1. Vor jedem Lauf löscht das Skript den HTTP-Cache des Test-Profils (`Default/Cache`, `Code Cache`) – gelernt: Chrome hatte sonst ein altes `charts.js` aus dem Cache geladen (http.server sendet `Last-Modified`, lange unveränderte Dateien gelten heuristisch als frisch) und der Test prüfte alten Code. Optionaler Parameter: andere Testseite relativ zum Projektordner (z. B. `bash tests/run.sh scratchpad/synthetic-fail.html` für eine absichtlich fehlerhafte Kopie – solche Kopien nur in `scratchpad/`, nie im Repo). Auf dem Entwicklungsrechner gibt es kein Node.
- Tests mit **echten Videos** nur lokal: eigener Test-Server im Scratchpad, **nur an 127.0.0.1 gebunden**, liefert das Video direkt vom Originalort (nicht kopieren), `/save` nimmt nur einfache Dateinamen (kein Pfad, kein `..`) und schreibt nur in einen `out`-Ordner. Server nach dem Test beenden. Rohdaten (`raw.json`) bleiben im Scratchpad.
- Bei echten Downloads **nicht** `--virtual-time-budget` verwenden (Timer laufen schneller als das Netz); die Testseite meldet ihr Ergebnis dann per `fetch` an den Test-Server.
- Test-Chrome immer mit eigenem Profil (`--user-data-dir` im Scratchpad) starten und danach **nur diese Instanz** beenden (Prozess über das Profil in der Kommandozeile finden) – nie pauschal alle `chrome.exe`, das schließt den eigenen Browser der Projektleitung.
- Auf einer Testseite mit `<video src>` im HTML kann `loadeddata` schon vor dem Modul-Skript feuern → vorher `readyState` prüfen.

## Arbeitsweise mit der Projektleitung
- Die Projektleitung lernt dabei programmieren (kennt Java, etwas Python, wenig JavaScript). **Nach jeder Änderung kurz auf Deutsch erklären, was der Code macht.**
- In kleinen Schritten, ein Meilenstein nach dem anderen. Vor größeren Änderungen erst einen kurzen Plan zeigen.
- Nach jedem funktionierenden Schritt einen Git-Commit vorschlagen (kurze deutsche Commit-Message).
- Zielbereiche, Quellen und Schwellen nie im Code verstreuen, immer in `config.js`.
