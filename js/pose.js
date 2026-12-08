// Pose-Schnittstelle: Video-Frame rein -> benannte Punkte raus.
// Alle anderen Module kennen NUR diese Namen, nie modellspezifische Indizes.
//
// Ergebnis von detect():
//   null (keine Person erkannt) oder
//   { left:  { hip: {x, y, confidence}, knee: ..., ... },
//     right: { ... } }
//   x/y in Pixeln des Originalvideos (videoWidth/videoHeight), confidence 0..1

export const KEYPOINT_NAMES = [
  "hip", "knee", "ankle", "heel", "toe", "shoulder", "elbow", "wrist",
];
export const SIDES = ["left", "right"];

// Fabrik: wählt das Backend laut config und liefert ein einheitliches Objekt
//   { info: {backend, model, version}, detect(video, videoTimeMs), close() }
export async function createPoseDetector(poseConfig) {
  switch (poseConfig.backend) {
    case "mediapipe":
      return createMediaPipeDetector(poseConfig.mediapipe);
    default:
      throw new Error(`Unbekanntes Pose-Backend: ${poseConfig.backend}`);
  }
}

// ---------------------------------------------------------------------------
// Backend v1: MediaPipe Pose Landmarker
// ---------------------------------------------------------------------------

// MediaPipe-Indizes (33 Punkte) -> unsere Namen. Nur hier verwendet!
const MEDIAPIPE_INDEX = {
  left:  { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27, heel: 29, toe: 31 },
  right: { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28, heel: 30, toe: 32 },
};

async function createMediaPipeDetector(mp) {
  const base = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${mp.libVersion}`;
  // Bibliothek dynamisch laden (erst wenn wirklich gebraucht)
  const { PoseLandmarker, FilesetResolver } = await import(`${base}/vision_bundle.mjs`);

  const fileset = await FilesetResolver.forVisionTasks(`${base}/wasm`);
  const modelName = `pose_landmarker_${mp.variant}`;
  const modelUrl =
    `https://storage.googleapis.com/mediapipe-models/pose_landmarker/${modelName}/float16/latest/${modelName}.task`;

  const makeOptions = (delegate) => ({
    baseOptions: { modelAssetPath: modelUrl, delegate },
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
    info: { backend: "mediapipe", model: modelName, version: mp.libVersion, delegate },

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
      const pose = {};
      for (const side of SIDES) {
        pose[side] = {};
        for (const name of KEYPOINT_NAMES) {
          const p = lm[MEDIAPIPE_INDEX[side][name]];
          pose[side][name] = { x: p.x * w, y: p.y * h, confidence: p.visibility ?? 0 };
        }
      }
      return pose;
    },

    close() {
      landmarker.close();
    },
  };
}
