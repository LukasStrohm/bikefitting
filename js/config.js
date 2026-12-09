// Zentrale Konfiguration: Modell, Schwellen, Zielbereiche + Quellen.
// Nichts davon im restlichen Code hart verdrahten!

export const CONFIG = {
  pose: {
    // Welches Pose-Backend? "mediapipe" (v1). Später: "rtmpose" (Meilenstein 8)
    backend: "mediapipe",

    mediapipe: {
      // Version der Bibliothek @mediapipe/tasks-vision (fest gepinnt, damit nichts unerwartet bricht)
      libVersion: "1.3.0",
      // Standard-Modell; in der UI umschaltbar. heavy, weil es im Vergleich mit manuellen Markierungen
      // die Kniebeugung am UT deutlich näher traf (siehe CLAUDE.md, M5-Ergebnis); full bleibt als „schneller“
      variant: "heavy",
      variants: {
        full:  { label: "full (schneller)", sizeMB: 9.4 },
        heavy: { label: "heavy (genauer, langsamer)", sizeMB: 30.7 },
      },
      // "GPU" ist schneller; fällt automatisch auf "CPU" zurück, wenn GPU nicht geht
      delegate: "GPU",
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    },
  },

  // Frame-für-Frame-Analyse
  analysis: {
    // Abtastrate = echte Bildrate der Videodatei (wird beim Laden gemessen), aber höchstens maxFps.
    // Bei Zeitlupen gilt die Bildrate der DATEI (meist 30), nicht die der Aufnahme.
    maxFps: 60,              // mehr Bilder pro Sekunde Videozeit werden nie ausgewertet
    defaultFps: 30,          // falls die Bildrate nicht erkannt werden kann
    maxSeconds: 120,         // längere Videos nur bis hierhin analysieren (Videozeit)
    minConfidence: 0.5,      // Punkte mit geringerer confidence werden verworfen
    corePoints: ["hip", "knee", "ankle"],   // ohne diese ist ein Frame unbrauchbar
    // Fahrtrichtung: Median-Abstand (x) von Nase/Handgelenken zur Hüftmitte muss mindestens
    // so groß sein (in Oberschenkellängen), sonst „nicht eindeutig“
    facingMinOffsetRel: 0.1,
    // Gegenprobe: kameraferne Seite um mehr als das sicherer erkannt -> Warnung
    sideMinDiff: 0.1,
    foot: {
      maxLengthDeviationRel: 0.3,   // Fußlänge (Ferse–Fußspitze) max. 30 % vom Median abweichend
      warnInvalidRate: 0.2,         // mehr unplausible Fuß-Frames -> Hinweis
    },
    // Ausreißer (Hampel-Filter): Abstand zum Median der Nachbar-Frames
    outlierWindowSeconds: 0.1,      // halbe Fensterbreite
    outlierMaxDeviationRel: 0.25,   // in Oberschenkellängen
    maxGapSeconds: 0.1,      // kürzere Lücken werden linear gefüllt
    // Glättung: Butterworth-Tiefpass, zero-lag (filtfilt), übliche Wahl in der
    // Bewegungsanalyse (Winter 2009, Biomechanics and Motor Control of Human Movement)
    smoothingCutoffHz: 6,
    warnValidRate: 0.6,      // weniger brauchbare Frames -> Warnung
  },

  // Tret-Zyklen (über die Bahn des Knöchels)
  cycles: {
    minRpm: 40,              // Zyklen außerhalb dieser Trittfrequenz werden verworfen
    maxRpm: 140,
    minCycles: 5,            // weniger erkannte Zyklen -> Warnung
  },

  // Seitliche Metriken (je gültigem Zyklus, dann Median + IQR über die Zyklen)
  metrics: {
    // Werte über einen ganzen Zyklus (Min/Max/Median) nur, wenn so viele Frames die nötigen Punkte haben
    minCycleCoverage: 0.8,
    // Maßstab px -> mm: Durchmesser der Knöchel-Bahn ≈ 2 × Kurbellänge (Näherung).
    // Standardwert der Eingabe „Kurbellänge“
    crankLengthDefaultMm: 170,
  },

  // Eingaben zum Fitting (Karte 1). Auch nach der Analyse änderbar.
  inputs: {
    crankLength: { minMm: 150, maxMm: 185, stepMm: 2.5 },   // Standard: metrics.crankLengthDefaultMm
    goal: {
      default: "sport",
      options: { comfort: "Komfort / Langstrecke", sport: "Sportlich" },
    },
    intensity: {
      default: "easy",
      options: { easy: "locker", brisk: "zügig" },
    },
  },

  // Bewertung und Empfehlungen
  assessment: {
    // Messunsicherheit der Winkel (Video + Pose-Modell). Abweichung vom Zielbereich bis hierhin
    // = „knapp daneben, im Rahmen der Messgenauigkeit ok“, darüber = „deutlich daneben“ -> Empfehlung
    uncertaintyDeg: 5,
    maxStepMm: 10,         // Sattelhöhe: höchstens so viel pro Schritt, danach neu messen
    ruleStepMm: 5,         // feste Schrittweite bei Faustregeln (Sattelversatz, Lenker)
    // Weniger ausgewertete Zyklen als cycles.minCycles -> keine Empfehlung
    // 🟠 Faustregel: Fußspitze am UT stärker als das nach unten gestreckt -> Hinweis bei der Sattelhöhe
    // (Kniewinkel hängt dann stark von der Fußhaltung ab)
    footExtensionWarnDeg: 35,
  },

  // Zeitlupe + Tempowechsel. Die Videodatei sagt nicht, ob sie gestreckt ist –
  // die App schätzt es aus der Dauer der Kurbelumdrehungen (in Videozeit).
  slowMotion: {
    factors: [1, 2, 4, 8],   // wählbare Faktoren (1 = Echtzeit)
    triggerBelowRpm: 40,     // geschätzte Trittfrequenz darunter -> Zeitlupe vermuten
    plausibleRpm: [60, 110], // Faktor so wählen, dass die echte Trittfrequenz hier liegt
    targetRpm: 85,           // bei mehreren passenden Faktoren: am nächsten hieran
    minRevolutions: 2,       // so viele gleichmäßige Umdrehungen braucht die Schätzung
    // Umdrehungen, die mehr als diesen Faktor schneller/langsamer sind als das
    // vorherrschende Tempo, werden nicht ausgewertet (Zeitlupen-Übergang, Treten unterbrochen)
    speedChangeRatio: 1.6,
  },

  // Messung der Bildrate: Video kurz stumm abspielen, Zeitstempel der Bilder auswerten
  frameRate: {
    sampleFrames: 30,        // so viele Bilder messen (< 1 s bei 30 fps)
    timeoutMs: 3000,         // spätestens dann abbrechen
    // auf übliche Bildraten runden, wenn die Messung höchstens 3 % daneben liegt
    commonRates: [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 120, 240],
    snapTolerance: 0.03,
  },

  // Erkennung von Kamerabewegung über Hintergrund-Bildstücke
  camera: {
    everyNthFrame: 3,        // nur jeden n-ten Analyse-Frame prüfen (spart Zeit)
    workWidth: 192,          // Bild für den Vergleich auf diese Breite verkleinern (px)
    regionMaxY: 0.5,         // nur obere Bildhälfte (unten drehen Räder/Kurbel)
    personMargin: 0.08,      // Rand um die Person, der ausgespart wird (Anteil Bildbreite)
    patchSize: 12,           // Größe der Bildstücke (px, verkleinertes Bild)
    maxPatches: 12,
    minPatches: 4,           // weniger -> „nicht prüfbar“
    minPatchStd: 10,         // nur Stücke mit genug Struktur (Grauwert-Streuung)
    searchRadius: 12,        // Suchbereich ± px
    warnShiftRel: 0.015,     // Warnung ab Verschiebung > 1,5 % der Bildbreite
    maxLostRate: 0.2,        // Anteil Frames, in denen der Hintergrund nicht wiedergefunden wird
  },

  // Diagramme über die Videozeit (Kniebeugung, Knöchel-Bahn)
  charts: {
    // Mindestbreite einer Kurbelumdrehung (CSS-px). Ist das Diagramm dann breiter als die Karte,
    // scrollt es waagerecht (y-Achse bleibt stehen). Auf dem Desktop passen ~30 Umdrehungen ohne Scrollen.
    minRevolutionPx: 25,
    // Größte Canvas-Breite und -Fläche in Gerätepixeln (Browser-Grenzen; iOS Safari erlaubt ca.
    // 16,7 MP = 4096²); darüber wird die Pixeldichte des Diagramms reduziert
    maxCanvasPx: 16384,
    maxCanvasArea: 16777216,
  },

  // Manuelle Korrektur an UT-/OT-Standbildern (Meilenstein 5)
  manual: {
    framesPerPhase: 4,       // so viele UT- und OT-Standbilder, gleichmäßig über die Zyklen verteilt
    minFrames: 3,            // ab so vielen markierten Frames gilt je Metrik der manuelle Wert
    // Hauptwinkel je Standbild: ohne dessen Punkte zählt der Frame dafür nicht
    mainAngle: { UT: "kneeFlexion", OT: "hipAngle" },
    maxZoom: 8,
    hitRadiusPx: 14,         // so nah (Bildschirm-px) muss man einen Punkt treffen, um ihn zu ziehen
    nudgePx: 1,              // Pfeiltaste verschiebt um so viele Bild-px (mit Umschalt: nudgeFastPx)
    nudgeFastPx: 5,
    colors: { manual: "#ffffff", repeat: "#00d0c0", full: "#4c8dff", heavy: "#d36bff", other: "#ffb000" },
  },

  // Speichern im Browser (Meilenstein 7)
  storage: {
    key: "bikefit.data",     // Schlüssel im localStorage (Tests nutzen einen eigenen)
    profileNameMax: 40,      // Zeichen
    importMaxMB: 20,         // größere Importdateien werden abgelehnt (ein Fitting ≈ 25 KB)
    bikeNameMax: 60,
    changesMax: 500,         // Freitext „Was hast du geändert?“
  },

  // Verlauf: Vergleich zweier Fittings (Meilenstein 7b)
  // Schwelle je Metrik = max(Untergrenze, Bootstrap-Unsicherheit der Differenz der Mediane).
  // Nicht ±5°: die ±5° sind überwiegend Modellversatz und heben sich bei gleichem Modell und Setup auf.
  history: {
    floorDeg: 3,             // vorläufig (Wiederholungsmessung steht aus)
    floorMm: 5,              // vorläufig, für mm-Metriken (Knie vor/hinter dem Knöchel)
    bootstrapRuns: 2000,     // Anzahl Wiederholungen
    bootstrapSeed: 12345,    // fester Startwert -> gleiche Daten ergeben immer dieselbe Schwelle
    confidence: 0.95,        // Bereich der Differenz, Schwelle = halbe Breite
  },

  overlay: {
    // Punkte mit geringerer confidence werden (in der Rohansicht) nicht gezeichnet
    minConfidence: 0.5,
    // raw = Rohausgabe des Modells (beide Seiten), near = ausgewertete kameranahe Seite
    colors: { raw: "#ffffff", near: "#ff7a3d" },
    rawAlpha: 0.7,
    pointRadius: 5,
    lineWidth: 3,
  },
};

// Evidenz-Labels (siehe CLAUDE.md „Grundprinzip“)
export const EVIDENCE = {
  study: { icon: "🟢", label: "Studienbasiert" },
  rule:  { icon: "🟠", label: "Faustregel" },
  info:  { icon: "⚪", label: "Nur Info" },
};

// Seitliche Metriken in Anzeige-Reihenfolge. evidence = Einstufung (siehe EVIDENCE);
// Zielbereiche für die bewerteten Metriken stehen in TARGETS.
// Vorzeichen-Konventionen gelten unabhängig von der Fahrtrichtung im Bild.
export const SIDE_METRICS = [
  { key: "kneeFlexionUT", label: "Kniebeugung am UT", unit: "°", evidence: "study",
    note: "180° − Winkel Hüfte–Knie–Knöchel; 0° = Bein gestreckt; dynamisch beim Treten gemessen" },
  { key: "hipAngleOT", label: "Hüftwinkel am OT", unit: "°", evidence: "rule",
    note: "Winkel Schulter–Hüfte–Knie, kleinster Wert je Umdrehung" },
  { key: "backAngle", label: "Rückenwinkel", unit: "°", evidence: "rule",
    note: "Linie Hüfte–Schulter zur Waagerechten; 0° = flach, 90° = aufrecht" },
  { key: "shoulderAngle", label: "Schulterwinkel", unit: "°", evidence: "info",
    note: "Winkel Hüfte–Schulter–Ellbogen" },
  { key: "elbowAngle", label: "Ellbogenwinkel", unit: "°", evidence: "info",
    note: "Winkel Schulter–Ellbogen–Handgelenk; 180° = gestreckt" },
  { key: "ankleMin", label: "Sprunggelenk Min", unit: "°", evidence: "info",
    note: "Winkel Knie–Knöchel–Fußspitze, kleinster Wert je Umdrehung; Fußpunkte sind am unsichersten" },
  { key: "ankleMax", label: "Sprunggelenk Max", unit: "°", evidence: "info",
    note: "größter Wert je Umdrehung" },
  { key: "ankleRange", label: "Sprunggelenk Range", unit: "°", evidence: "info",
    note: "Max − Min je Umdrehung" },
  { key: "footAngleUT", label: "Fußwinkel am UT", unit: "°", evidence: "info",
    note: "Linie Ferse–Fußspitze zur Waagerechten; positiv = Fußspitze tiefer als Ferse" },
  { key: "kneeOverAnkle", label: "Knie vor/hinter dem Knöchel (Näherung)", unit: "mm", evidence: "info",
    note: "bei 3 Uhr, waagerecht; positiv = Knie vorne. Ersatz für KOPS (Knöchel statt Pedalachse), " +
      "keine biomechanische Grundlage; Maßstab über die Kurbellänge" },
];

// Bereiche der Empfehlungen, in dieser Reihenfolge umsetzen (je Bereich genau eine Metrik in TARGETS)
export const AREAS = [
  { key: "saddleHeight", label: "Sattelhöhe" },
  { key: "saddleSetback", label: "Sattelversatz" },
  { key: "reachDrop", label: "Reach & Drop (Lenker)" },
];

// Zielbereiche der bewerteten Metriken. Entweder range (fest) oder by + ranges
// (abhängig von einer Eingabe: intensity = Intensität beim Filmen, goal = Ziel).
// Evidenz-Label: SIDE_METRICS[...].evidence
export const TARGETS = {
  kneeFlexionUT: {
    area: "saddleHeight",
    by: "intensity",
    ranges: { easy: [33, 43], brisk: [30, 40] },
    source: "Millour et al. 2019 (Review); Ferrer-Roca et al.",
    note: "Dynamische Werte beim Treten. Statische Werte (Holmes 25–35°) gelten nicht für die Videomessung.",
  },
  hipAngleOT: {
    area: "saddleSetback",
    range: [55, 65],
    source: "Burt 2014; Fitter-Erfahrung (Straße)",
    note: "Sattelversatz beeinflusst auch Hüft- und Rückenwinkel (Review Husband et al. 2024).",
  },
  backAngle: {
    area: "reachDrop",
    by: "goal",
    ranges: { sport: [30, 45], comfort: [50, 60] },
    source: "Pruitt & Matheny 2006; Fitter-Erfahrung",
    note: "Stark abhängig von Vorliebe und Beweglichkeit.",
  },
};

// Deutsche Bezeichnungen der Punkte für die UI
export const POINT_LABELS = {
  hip: "Hüfte", knee: "Knie", ankle: "Knöchel", heel: "Ferse", toe: "Fußspitze",
  shoulder: "Schulter", elbow: "Ellbogen", wrist: "Handgelenk",
};

// Manuelle Markierung: Reihenfolge beim Setzen und anatomische Landmarke je Punkt
// (Bike-Fitting-Konvention: Hautmarker, nicht Gelenkzentren)
export const MANUAL_LANDMARKS = [
  { name: "hip", label: "Trochanter major", hint: "Knochenvorsprung seitlich an der Hüfte, unterhalb des Beckenkamms" },
  { name: "knee", label: "Kniegelenk lateral", hint: "seitlicher Gelenkspalt zwischen Oberschenkel und Schienbein (Epicondylus lateralis)" },
  { name: "ankle", label: "Malleolus lateralis", hint: "Außenknöchel" },
  { name: "heel", label: "Ferse", hint: "hinterster Punkt der Ferse bzw. des Schuhs" },
  { name: "toe", label: "Fußspitze", hint: "vorderster Punkt von Fuß bzw. Schuh" },
  { name: "shoulder", label: "Schulter", hint: "Schulterhöhe (Acromion), seitlich oben an der Schulter" },
  { name: "elbow", label: "Ellbogen", hint: "Außenseite des Ellbogens (Epicondylus lateralis humeri)" },
  { name: "wrist", label: "Handgelenk", hint: "Mitte des Handgelenks (Processus styloideus)" },
];

// Winkel, die an einem markierten Standbild berechnet werden.
// metric = Metrik in SIDE_METRICS, für die der Wert gilt; phases = an welchen Standbildern
// (UT = Fuß unten, OT = Hüfte am engsten). Rechenvorschrift: manual.js (gleich wie metrics.js)
export const MANUAL_ANGLES = [
  { key: "kneeFlexion", label: "Kniebeugung", points: ["hip", "knee", "ankle"], metric: "kneeFlexionUT", phases: ["UT"] },
  { key: "hipAngle", label: "Hüftwinkel", points: ["shoulder", "hip", "knee"], metric: "hipAngleOT", phases: ["OT"] },
  { key: "backAngle", label: "Rückenwinkel", points: ["hip", "shoulder"], metric: "backAngle", phases: ["UT", "OT"] },
  { key: "shoulderAngle", label: "Schulterwinkel", points: ["hip", "shoulder", "elbow"], metric: "shoulderAngle", phases: ["UT", "OT"] },
  { key: "elbowAngle", label: "Ellbogenwinkel", points: ["shoulder", "elbow", "wrist"], metric: "elbowAngle", phases: ["UT", "OT"] },
  { key: "ankleAngle", label: "Sprunggelenk", points: ["knee", "ankle", "toe"], metric: null, phases: ["UT", "OT"] },
  { key: "footAngle", label: "Fußwinkel", points: ["heel", "toe"], metric: "footAngleUT", phases: ["UT"] },
];

// Skelett-Verbindungen – nur über NAMEN, nie über Modell-Indizes
export const SKELETON_SIDE = [
  ["shoulder", "elbow"],
  ["elbow", "wrist"],
  ["shoulder", "hip"],
  ["hip", "knee"],
  ["knee", "ankle"],
  ["ankle", "heel"],
  ["heel", "toe"],
  ["ankle", "toe"],
];

