// UI und Ablauf: Video laden, Live-Vorschau, Frame-für-Frame-Analyse, Qualitätsanzeige
import { CONFIG, SKELETON_SIDE, SKELETON_CROSS, POINT_LABELS } from "./config.js";
import { createPoseDetector, SIDES, KEYPOINT_NAMES } from "./pose.js";
import { analyzeVideo, processAnalysis } from "./analysis.js";

const $ = (id) => document.getElementById(id);
const fileInput = $("side-video-input");
const video = $("video");
const canvas = $("overlay");
const ctx = canvas.getContext("2d");
const statusEl = $("status");
const playerEl = $("player");
const analyzeBtn = $("analyze-btn");
const cancelBtn = $("cancel-btn");
const progressWrap = $("progress-wrap");
const progressBar = $("progress");
const progressText = $("progress-text");
const resultsEl = $("results");
const sideSelect = $("side-select");

let detector = null;      // wird beim ersten Video geladen
let currentUrl = null;    // Object-URL des Videos (nur lokal im Browser)
let mode = "live";        // "live" (Vorschau) | "analyzing" | "analyzed"
let analysis = null;      // Rohdaten der Frame-Analyse
let processed = null;     // gefilterte + geglättete Punkte, Qualität
let cancelRequested = false;
let lastVideoTime = -1;

const SIDE_LABEL = { left: "links", right: "rechts" };
const pct = (x) => `${Math.round(x * 100)} %`;
const num = (x, d = 2) => x.toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d });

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
  resultsEl.hidden = true;
  mode = "live";
  analysis = processed = null;
  sideSelect.value = "auto";
  analyzeBtn.textContent = "Analyse starten";
  lastVideoTime = -1;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!detector) {
    analyzeBtn.disabled = true;
    setStatus("Lade Pose-Modell … (beim ersten Mal einige Sekunden)");
    try {
      detector = await createPoseDetector(CONFIG.pose);
    } catch (err) {
      console.error(err);
      setStatus("Fehler beim Laden des Modells – Internetverbindung prüfen. Details in der Konsole (F12).");
      return;
    }
  }
  const i = detector.info;
  setStatus(`Modell bereit: ${i.model} (${i.backend} ${i.version}, ${i.delegate}). Vorschau abspielen oder Analyse starten.`);
  analyzeBtn.disabled = false;
  startLoop();
});

// Canvas an die echte Videoauflösung anpassen
video.addEventListener("loadedmetadata", () => {
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
});

// --- Analyse ---------------------------------------------------------------
analyzeBtn.addEventListener("click", runAnalysis);
cancelBtn.addEventListener("click", () => { cancelRequested = true; });
sideSelect.addEventListener("change", () => { if (analysis) updateProcessing(); });

async function runAnalysis() {
  mode = "analyzing";
  cancelRequested = false;
  video.pause();
  video.controls = false;          // Nutzer soll während der Analyse nicht spulen
  analyzeBtn.disabled = true;
  fileInput.disabled = true;
  cancelBtn.hidden = false;
  progressWrap.hidden = false;
  resultsEl.hidden = true;
  setStatus("Analyse läuft – Bild für Bild …");

  try {
    const result = await analyzeVideo(video, detector, CONFIG, {
      isCancelled: () => cancelRequested,
      onFrame: (pose) => drawPose(pose),
      onProgress: showProgress,
    });
    if (result) {
      analysis = result;
      mode = "analyzed";
      updateProcessing();
      setStatus("Analyse fertig. Beim Abspielen siehst du jetzt die gefilterten und geglätteten Punkte.");
      analyzeBtn.textContent = "Erneut analysieren";
    } else {
      mode = analysis ? "analyzed" : "live";
      setStatus("Analyse abgebrochen.");
    }
  } catch (err) {
    console.error(err);
    mode = analysis ? "analyzed" : "live";
    setStatus(`Fehler bei der Analyse: ${err.message}`);
  } finally {
    video.controls = true;
    analyzeBtn.disabled = false;
    fileInput.disabled = false;
    cancelBtn.hidden = true;
    progressWrap.hidden = true;
    video.currentTime = 0;
  }
}

function showProgress(done, total, elapsedMs) {
  progressBar.max = total;
  progressBar.value = done;
  const remaining = ((elapsedMs / done) * (total - done)) / 1000;
  progressText.textContent =
    `Frame ${done} / ${total} (${pct(done / total)}) – noch ca. ${Math.ceil(remaining)} s`;
}

// Rohdaten (neu) aufbereiten, z. B. nach Wechsel der Seite
function updateProcessing() {
  const override = sideSelect.value === "auto" ? null : sideSelect.value;
  processed = processAnalysis(analysis, CONFIG, override);
  renderResults();
  drawAnalyzedAt(video.currentTime);
}

// --- Ergebnisanzeige -------------------------------------------------------
function renderResults() {
  const p = processed;
  const q = p.quality;
  const cam = analysis.camera;
  resultsEl.hidden = false;

  $("warnings").innerHTML = p.warnings.length
    ? p.warnings.map((w) => `<p class="msg ${w.level}">${w.text}</p>`).join("")
    : `<p class="msg ok">Keine Auffälligkeiten bei der Aufnahmequalität.</p>`;

  $("side-info").textContent =
    `Automatisch erkannt: ${SIDE_LABEL[p.autoSide]} ` +
    `(mittlere Confidence links ${num(p.sideScore.left)}, rechts ${num(p.sideScore.right)}` +
    `${p.sideCertain ? "" : " – unsicher"}). Ausgewertet wird: ${SIDE_LABEL[p.side]}.`;

  const rows = KEYPOINT_NAMES.map((name) => {
    const s = q.points[name];
    return `<tr><td>${POINT_LABELS[name]}</td><td>${pct(s.confidentRate)}</td>` +
      `<td>${s.outliers}</td><td>${s.interpolated}</td><td>${pct(s.validRate)}</td></tr>`;
  }).join("");

  $("quality").innerHTML = `
    <ul>
      <li>Analysierte Frames: ${q.frames} (${analysis.fps} pro Sekunde, ${num(analysis.duration, 1)} s)</li>
      <li>Person erkannt: ${pct(q.poseRate)} der Frames</li>
      <li>Brauchbar (Hüfte, Knie, Knöchel sicher): <strong>${pct(q.validRate)}</strong></li>
      <li>Kamerabewegung: ${cameraText(cam)}</li>
      <li>Modell: ${analysis.model.model} (${analysis.model.backend} ${analysis.model.version})</li>
    </ul>
    <table>
      <thead><tr><th>Punkt (${SIDE_LABEL[p.side]})</th><th>Confidence ok</th>
        <th>Ausreißer entfernt</th><th>Frames interpoliert</th><th>Gültig nach Filter</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function cameraText(cam) {
  if (!cam.checked) return "nicht prüfbar";
  const shift = `max. Verschiebung ${num(cam.maxShiftRel * 100, 1)} % der Bildbreite`;
  return cam.moved ? `<strong>Bewegung erkannt</strong> (${shift})` : `ruhig (${shift})`;
}

// --- Schleife: pro Videobild zeichnen ---------------------------------------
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
    requestAnimationFrame(() => processFrame());
  }
}

function processFrame(now, metadata) {
  const t = metadata?.mediaTime ?? video.currentTime;
  if (mode === "live") {
    // Vorschau: Live-Erkennung, nur wenn ein neues Bild da ist
    if (detector && video.readyState >= 2 && t !== lastVideoTime) {
      lastVideoTime = t;
      drawPose(detector.detect(video, t * 1000));
    }
  } else if (mode === "analyzed") {
    drawAnalyzedAt(t);
  }
  // mode "analyzing": die Analyse zeichnet selbst
  scheduleNext();
}

// Beim Spulen im pausierten Zustand trotzdem neu zeichnen
video.addEventListener("seeked", () => {
  if (!video.paused) return;
  if (mode === "live" && detector) {
    lastVideoTime = video.currentTime;
    drawPose(detector.detect(video, video.currentTime * 1000));
  } else if (mode === "analyzed") {
    drawAnalyzedAt(video.currentTime);
  }
});

// Aufbereitete Punkte zum Zeitpunkt t zeichnen
function drawAnalyzedAt(t) {
  if (!processed) return;
  const n = analysis.raw.length;
  const i = Math.min(n - 1, Math.max(0, Math.round(t * processed.fps - 0.5)));
  const pose = {};
  for (const side of SIDES) {
    pose[side] = {};
    for (const name of KEYPOINT_NAMES) pose[side][name] = processed.sides[side][name][i];
  }
  drawPose(pose, processed.side);
}

// --- Zeichnen --------------------------------------------------------------
// pose: {left: {name: {x, y, confidence?, interpolated?} | null}, right: …}
// mainSide: ausgewertete Seite kräftig, andere blass (null = beide kräftig)
function drawPose(pose, mainSide = null) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!pose) return;

  const { minConfidence, colors, pointRadius, lineWidth, otherSideAlpha } = CONFIG.overlay;
  // Linien/Punkte mit der Videogröße mitskalieren
  const scale = Math.max(1, canvas.width / 800);
  const ok = (p) => p && (p.confidence === undefined || p.confidence >= minConfidence);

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
  ctx.globalAlpha = mainSide ? otherSideAlpha : 1;
  for (const name of SKELETON_CROSS) {
    line(pose.left[name], pose.right[name], colors.center);
  }

  for (const side of SIDES) {
    ctx.globalAlpha = mainSide && side !== mainSide ? otherSideAlpha : 1;
    const pts = pose[side];
    for (const [a, b] of SKELETON_SIDE) line(pts[a], pts[b], colors[side]);

    for (const p of Object.values(pts)) {
      if (!ok(p)) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, pointRadius * scale, 0, 2 * Math.PI);
      if (p.interpolated) {
        // interpolierte Punkte hohl zeichnen
        ctx.strokeStyle = colors[side];
        ctx.lineWidth = 2 * scale;
        ctx.stroke();
      } else {
        ctx.fillStyle = colors[side];
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1;
}
