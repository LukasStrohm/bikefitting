// Zentrale Konfiguration: Modell, Schwellen, später alle Zielbereiche + Quellen.
// Nichts davon im restlichen Code hart verdrahten!

export const CONFIG = {
  pose: {
    // Welches Pose-Backend? "mediapipe" (v1). Später: "rtmpose" (Meilenstein 8)
    backend: "mediapipe",

    mediapipe: {
      // Version der Bibliothek @mediapipe/tasks-vision (fest gepinnt, damit nichts unerwartet bricht)
      libVersion: "1.3.0",
      // Standard-Modell; in der UI umschaltbar
      variant: "full",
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

