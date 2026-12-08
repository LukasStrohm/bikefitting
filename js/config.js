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

  overlay: {
    // Punkte mit geringerer confidence werden nicht gezeichnet
    minConfidence: 0.5,
    colors: { left: "#3fa9f5", right: "#ff7a3d", center: "#ffffff" },
    pointRadius: 5,
    lineWidth: 3,
  },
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
