// Zentrale Konfiguration: Modell, Schwellen, später alle Zielbereiche + Quellen.
// Nichts davon im restlichen Code hart verdrahten!

export const CONFIG = {
  pose: {
    // Welches Pose-Backend? "mediapipe" (v1). Später: "rtmpose" (Meilenstein 8)
    backend: "mediapipe",

    mediapipe: {
      // Version der Bibliothek @mediapipe/tasks-vision (fest gepinnt, damit nichts unerwartet bricht)
      libVersion: "1.3.0",
      // "full" = schneller, "heavy" = genauer, aber langsamer
      variant: "full",
      // "GPU" ist schneller; fällt automatisch auf "CPU" zurück, wenn GPU nicht geht
      delegate: "GPU",
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    },
  },

  // Frame-für-Frame-Analyse
  analysis: {
    fps: 30,                 // Abtastrate: so viele Bilder pro Sekunde werden ausgewertet
    maxSeconds: 120,         // längere Videos nur bis hierhin analysieren
    minConfidence: 0.5,      // Punkte mit geringerer confidence werden verworfen
    corePoints: ["hip", "knee", "ankle"],   // ohne diese ist ein Frame unbrauchbar
    // Seitenerkennung: mittlere confidence dieser Punkte je Seite vergleichen
    sidePoints: ["hip", "knee", "ankle", "heel", "toe", "shoulder", "elbow", "wrist"],
    sideMinDiff: 0.1,        // kleinerer Unterschied -> „Seite unsicher“
    // Ausreißer (Hampel-Filter): Abstand zum Median der Nachbar-Frames
    outlierWindowSeconds: 0.1,      // halbe Fensterbreite
    outlierMaxDeviationRel: 0.25,   // in Oberschenkellängen
    maxGapSeconds: 0.1,      // kürzere Lücken werden linear gefüllt
    // Glättung: Butterworth-Tiefpass, zero-lag (filtfilt), übliche Wahl in der
    // Bewegungsanalyse (Winter 2009, Biomechanics and Motor Control of Human Movement)
    smoothingCutoffHz: 6,
    warnValidRate: 0.6,      // weniger brauchbare Frames -> Warnung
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

  overlay: {
    // Punkte mit geringerer confidence werden (in der Live-Ansicht) nicht gezeichnet
    minConfidence: 0.5,
    colors: { left: "#3fa9f5", right: "#ff7a3d", center: "#ffffff" },
    otherSideAlpha: 0.35,    // nicht ausgewertete Seite blass zeichnen
    pointRadius: 5,
    lineWidth: 3,
  },
};

// Deutsche Bezeichnungen der Punkte für die UI
export const POINT_LABELS = {
  hip: "Hüfte", knee: "Knie", ankle: "Knöchel", heel: "Ferse", toe: "Fußspitze",
  shoulder: "Schulter", elbow: "Ellbogen", wrist: "Handgelenk",
};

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

// Verbindungen zwischen linker und rechter Seite
export const SKELETON_CROSS = ["shoulder", "hip"];
