// UI und Ablauf: Video laden, Pose erkennen, Skelett zeichnen
import { CONFIG, SKELETON_SIDE, SKELETON_CROSS } from "./config.js";
import { createPoseDetector, SIDES } from "./pose.js";

const fileInput = document.getElementById("side-video-input");
const video = document.getElementById("video");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");
const statusEl = document.getElementById("status");
const playerEl = document.getElementById("player");

let detector = null;      // wird beim ersten Video geladen
let currentUrl = null;    // Object-URL des Videos (nur lokal im Browser)

function setStatus(text) {
  statusEl.textContent = text;
}

// --- Video auswählen -------------------------------------------------------
fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];
  if (!file) return;

  // Video bleibt auf dem Gerät: nur eine lokale Browser-URL
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = URL.createObjectURL(file);
  video.src = currentUrl;
  playerEl.hidden = false;
  lastVideoTime = -1;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!detector) {
    setStatus("Lade Pose-Modell … (beim ersten Mal einige Sekunden)");
    try {
      detector = await createPoseDetector(CONFIG.pose);
      const i = detector.info;
      setStatus(`Modell bereit: ${i.model} (${i.backend} ${i.version}, ${i.delegate}). Video abspielen.`);
    } catch (err) {
      console.error(err);
      setStatus("Fehler beim Laden des Modells – Internetverbindung prüfen. Details in der Konsole (F12).");
      return;
    }
  }
  startLoop();
});

// Canvas an die echte Videoauflösung anpassen
video.addEventListener("loadedmetadata", () => {
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
});

// --- Erkennungsschleife ----------------------------------------------------
let loopRunning = false;

function startLoop() {
  if (loopRunning) return;
  loopRunning = true;
  scheduleNext();
}

// requestVideoFrameCallback: läuft genau einmal pro neuem Videobild (falls verfügbar)
function scheduleNext() {
  if ("requestVideoFrameCallback" in video) {
    video.requestVideoFrameCallback(processFrame);
  } else {
    requestAnimationFrame(processFrame);
  }
}

let lastVideoTime = -1;

function processFrame() {
  // Nur rechnen, wenn ein neues Bild da ist (spart Leistung bei Pause)
  if (detector && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const pose = detector.detect(video, performance.now());
    drawPose(pose);
  }
  scheduleNext();
}

// Beim Spulen im pausierten Zustand trotzdem neu zeichnen
video.addEventListener("seeked", () => {
  if (detector && video.paused) {
    lastVideoTime = video.currentTime;
    drawPose(detector.detect(video, performance.now()));
  }
});

// --- Zeichnen --------------------------------------------------------------
function drawPose(pose) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!pose) return;

  const { minConfidence, colors, pointRadius, lineWidth } = CONFIG.overlay;
  // Linien/Punkte mit der Videogröße mitskalieren
  const scale = Math.max(1, canvas.width / 800);
  const ok = (p) => p && p.confidence >= minConfidence;

  const line = (a, b, color) => {
    if (!ok(a) || !ok(b)) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth * scale;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  };

  // Querverbindungen (Schultern, Hüften)
  for (const name of SKELETON_CROSS) {
    line(pose.left[name], pose.right[name], colors.center);
  }

  for (const side of SIDES) {
    const pts = pose[side];
    for (const [a, b] of SKELETON_SIDE) line(pts[a], pts[b], colors[side]);

    ctx.fillStyle = colors[side];
    for (const p of Object.values(pts)) {
      if (!ok(p)) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, pointRadius * scale, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
}
