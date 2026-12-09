// Pose-Schnittstelle: Video-Frame rein -> benannte Punkte raus.
// Alle anderen Module kennen NUR diese Namen, nie modellspezifische Indizes.
//
// Ergebnis von detect():
//   null (keine Person erkannt) oder
//   { left:  { hip: {x, y, confidence}, knee: ..., ... },   anatomisch linke Körperseite
//     right: { ... },                                         anatomisch rechte Körperseite
//     nose:  {x, y, confidence} }                             für die Fahrtrichtung
//   x/y in Pixeln des Originalvideos (videoWidth/videoHeight), confidence 0..1

export const KEYPOINT_NAMES = [
  "hip", "knee", "ankle", "heel", "toe", "shoulder", "elbow", "wrist",
];
export const SIDES = ["left", "right"];

// Fabrik: wählt das Backend laut config und liefert ein einheitliches Objekt
//   { info: {backend, model, version, delegate}, detect(video, videoTimeMs), close() }
// onStatus meldet den Ladezustand:
//   { stage: "download", loaded, total }   total = null, wenn Größe unbekannt
//   { stage: "prepare" }                   Modell wird initialisiert
export async function createPoseDetector(poseConfig, onStatus = () => {}) {
  switch (poseConfig.backend) {
    case "mediapipe":
      return createMediaPipeDetector(poseConfig.mediapipe, onStatus);
    case "replay":
      return createReplayDetector(poseConfig.replay, poseConfig.mediapipe.variant);
    default:
      throw new Error(`Unbekanntes Pose-Backend: ${poseConfig.backend}`);
  }
}

// Datei herunterladen und dabei den Fortschritt melden (Bytes geladen / gesamt)
async function downloadWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download fehlgeschlagen (HTTP ${res.status})`);
  const total = Number(res.headers.get("Content-Length")) || null;

  // Ältere Browser ohne Streaming: alles auf einmal
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onProgress(buf.length, buf.length);
    return buf;
  }

  // Stück für Stück lesen und mitzählen
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  onProgress(0, total);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded, total);
  }
  // Stücke zu einem Puffer zusammensetzen
  const buf = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    buf.set(c, offset);
    offset += c.length;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Backend v1: MediaPipe Pose Landmarker
// ---------------------------------------------------------------------------

// MediaPipe-Indizes (33 Punkte) -> unsere Namen. Nur hier verwendet!
const MEDIAPIPE_INDEX = {
  left:  { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27, heel: 29, toe: 31 },
  right: { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28, heel: 30, toe: 32 },
  nose: 0,
};

async function createMediaPipeDetector(mp, onStatus) {
  const base = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${mp.libVersion}`;
  const modelName = `pose_landmarker_${mp.variant}`;
  const modelUrl =
    `https://storage.googleapis.com/mediapipe-models/pose_landmarker/${modelName}/float16/latest/${modelName}.task`;

  // Bibliothek + WASM parallel zum Modell-Download laden (spart Zeit)
  const libPromise = (async () => {
    const lib = await import(`${base}/vision_bundle.mjs`);
    const fileset = await lib.FilesetResolver.forVisionTasks(`${base}/wasm`);
    return { PoseLandmarker: lib.PoseLandmarker, fileset };
  })();
  libPromise.catch(() => {}); // Fehler wird unten beim await behandelt

  // Modelldatei selbst laden, damit wir den Fortschritt anzeigen können
  const modelBuffer = await downloadWithProgress(modelUrl, (loaded, total) =>
    onStatus({ stage: "download", loaded, total }));

  onStatus({ stage: "prepare" });
  const { PoseLandmarker, fileset } = await libPromise;

  // Puffer bei jedem Versuch kopieren, falls MediaPipe ihn beim ersten Versuch verbraucht
  const makeOptions = (delegate) => ({
    baseOptions: { modelAssetBuffer: modelBuffer.slice(), delegate },
    runningMode: "VIDEO",
    numPoses: 1,
    minPoseDetectionConfidence: mp.minPoseDetectionConfidence,
    minPosePresenceConfidence: mp.minPosePresenceConfidence,
    minTrackingConfidence: mp.minTrackingConfidence,
  });

  // Erst GPU versuchen, bei Fehler CPU
  let landmarker;
  let delegate = mp.delegate;
  try {
    landmarker = await PoseLandmarker.createFromOptions(fileset, makeOptions(delegate));
  } catch (err) {
    if (delegate !== "CPU") {
      console.warn("GPU nicht verfügbar, nutze CPU:", err);
      delegate = "CPU";
      landmarker = await PoseLandmarker.createFromOptions(fileset, makeOptions(delegate));
    } else {
      throw err;
    }
  }

  // MediaPipe verlangt streng steigende Zeitstempel. Springt das Video zurück
  // (Spulen, neue Analyse), verschieben wir alle folgenden Zeitstempel um einen Offset.
  let lastTimestamp = -1;
  let offset = 0;

  return {
    info: { backend: "mediapipe", model: modelName, variant: mp.variant, version: mp.libVersion, delegate },

    // videoTimeMs: Zeitpunkt im Video (ms)
    detect(video, videoTimeMs) {
      let ts = Math.round(videoTimeMs) + offset;
      if (ts <= lastTimestamp) {
        offset += lastTimestamp + 1 - ts;
        ts = lastTimestamp + 1;
      }
      lastTimestamp = ts;

      const result = landmarker.detectForVideo(video, ts);
      const lm = result.landmarks?.[0];
      if (!lm) return null;

      // Normierte Koordinaten (0..1) -> Videopixel, Indizes -> Namen
      const w = video.videoWidth;
      const h = video.videoHeight;
      const toPoint = (p) => ({ x: p.x * w, y: p.y * h, confidence: p.visibility ?? 0 });
      const pose = { nose: toPoint(lm[MEDIAPIPE_INDEX.nose]) };
      for (const side of SIDES) {
        pose[side] = {};
        for (const name of KEYPOINT_NAMES) {
          pose[side][name] = toPoint(lm[MEDIAPIPE_INDEX[side][name]]);
        }
      }
      return pose;
    },

    close() {
      landmarker.close();
    },
  };
}

// Backend „replay“: spielt vorgegebene Punkte ab statt ein Modell zu rechnen (Tests, aufgezeichnete Landmarken).
// replay.poseAt(video, videoTimeMs, variant) liefert eine Pose im Format der Schnittstelle oder null.
// Kein Download; das Modell heißt nach der gewählten Variante (replay_full / replay_heavy).
function createReplayDetector(replay, variant) {
  if (!replay?.poseAt) throw new Error("Replay-Backend ohne poseAt");
  return {
    info: { backend: "replay", model: `replay_${variant}`, variant, version: "test", delegate: "CPU" },
    detect: (video, videoTimeMs) => replay.poseAt(video, videoTimeMs, variant),
    close() {},
  };
}
