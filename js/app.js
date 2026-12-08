// UI und Ablauf: Video laden, Live-Vorschau, Frame-für-Frame-Analyse, Qualität, Modellvergleich
import { CONFIG, SKELETON_SIDE, POINT_LABELS } from "./config.js";
import { createPoseDetector, SIDES, KEYPOINT_NAMES } from "./pose.js";
import { analyzeVideo, processAnalysis } from "./analysis.js";
import { computeSideMetrics } from "./metrics.js";

const $ = (id) => document.getElementById(id);
const fileInput = $("side-video-input");
const modelSelect = $("model-select");
const video = $("video");
const canvas = $("overlay");
const ctx = canvas.getContext("2d");
const statusEl = $("status");
const playerEl = $("player");
const analyzeBtn = $("analyze-btn");
const analyzeLabel = analyzeBtn.querySelector(".btn-label");
const analyzeBar = analyzeBtn.querySelector(".btn-bar");
const modelError = $("model-error");
const modelErrorText = $("model-error-text");
const retryBtn = $("retry-btn");
const cancelBtn = $("cancel-btn");
const progressWrap = $("progress-wrap");
const progressBar = $("progress");
const progressText = $("progress-text");
const resultsEl = $("results");
const facingSelect = $("facing-select");

const detectors = {};     // Cache: je Modellvariante ein Detektor (als Promise)
const modelStatus = {};   // letzter Ladezustand je Variante (für die Anzeige beim Umschalten)
let detector = null;      // aktuell gewählter, fertig geladener Detektor
let currentVariant = null;
let modelState = "idle";  // "idle" | "loading" | "ready" | "error"
let readyLabel = "Analyse starten";
let currentUrl = null;    // Object-URL des Videos (nur lokal im Browser)
let mode = "live";        // "live" (Vorschau) | "analyzing" | "analyzed"
let runs = [];            // alle Analysen dieses Videos (für den Modellvergleich)
let analysis = null;      // aktuelle (letzte) Analyse: Rohdaten
let processed = null;     // aktuelle aufbereitete Punkte (nur kameranah)
let metrics = null;       // Tret-Zyklen, Kniewinkel
let cancelRequested = false;
let lastVideoTime = -1;

const BODY_SIDE_LABEL = { left: "linke", right: "rechte" };
const FACING_LABEL = { left: "nach links", right: "nach rechts" };
const SOURCE_LABEL = { auto: "automatisch erkannt", manual: "manuell gewählt", fallback: "Notlösung: besser erkannte Seite" };
const pct = (x) => `${Math.round(x * 100)} %`;
const num = (x, d = 2) => (x == null ? "–" : x.toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d }));
const deg = (x) => (x == null ? "–" : `${num(x, 1)}°`);

function setStatus(text) {
  statusEl.textContent = text;
}

function updateAnalyzeButton() {
  analyzeBtn.disabled = modelState !== "ready" || !currentUrl || mode === "analyzing";
}

// --- Analyse-Button mit Ladezustand ------------------------------------------
const mb = (bytes) => num(bytes / 1e6, 1);

// state: "download" | "prepare" | "ready" | "busy" | "error"
function setButtonState(state, info = {}) {
  analyzeBtn.classList.remove("is-loading", "is-indeterminate", "is-preparing");
  analyzeBtn.removeAttribute("aria-busy");
  analyzeBar.style.width = "";
  modelError.hidden = state !== "error";
  // Hinweis nur zeigen, solange geladen wird oder ein Fehler vorliegt
  modelHint.hidden = !["download", "prepare", "error"].includes(state);

  if (state === "download" || state === "prepare") {
    analyzeBtn.classList.add("is-loading");
    analyzeBtn.setAttribute("aria-busy", "true");
  }

  if (state === "download") {
    if (info.total) {
      // Echter Fortschritt: Balken füllt sich
      const p = Math.min(1, info.loaded / info.total);
      analyzeBar.style.width = `${p * 100}%`;
      analyzeLabel.textContent =
        `Modell wird geladen … ${Math.round(p * 100)} % (${mb(info.loaded)} / ${mb(info.total)} MB)`;
    } else {
      // Größe unbekannt: unbestimmter (wandernder) Balken
      analyzeBtn.classList.add("is-indeterminate");
      analyzeLabel.textContent = info.loaded
        ? `Modell wird geladen … ${mb(info.loaded)} MB`
        : "Modell wird geladen …";
    }
  } else if (state === "prepare") {
    analyzeBtn.classList.add("is-preparing");
    analyzeLabel.innerHTML =
      'Modell wird vorbereitet<span class="dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span>';
  } else if (state === "ready") {
    analyzeLabel.textContent = readyLabel;
  } else if (state === "busy") {
    analyzeLabel.textContent = "Analyse läuft …";
  } else if (state === "error") {
    analyzeLabel.textContent = "Modell nicht geladen";
    modelErrorText.textContent = info.message;
  }
}

// --- Modell wählen ---------------------------------------------------------
const VARIANTS = CONFIG.pose.mediapipe.variants;
for (const [value, v] of Object.entries(VARIANTS)) {
  modelSelect.add(new Option(v.label, value));
}
modelSelect.value = CONFIG.pose.mediapipe.variant;

// Hinweis unter dem Button mit den Downloadgrößen aus der config
const modelHint = $("model-hint");
modelHint.textContent =
  "Das erste Laden dauert etwas länger: Das Modell wird heruntergeladen (" +
  Object.entries(VARIANTS).map(([k, v]) => `${k} ≈ ${num(v.sizeMB, 0)} MB`).join(", ") +
  ") und vorbereitet.";

// Ladezustand eines Modells merken und anzeigen, wenn es gerade gewählt ist
function onModelStatus(variant, status) {
  modelStatus[variant] = status;
  if (variant === currentVariant && modelState === "loading") setButtonState(status.stage, status);
}

// Detektor für eine Variante laden (einmal pro Variante, danach aus dem Cache).
// Wird während des Ladens umgeschaltet, läuft der alte Download weiter, angezeigt wird das neue Modell.
async function loadDetector(variant) {
  currentVariant = variant;
  detector = null;
  modelState = "loading";
  updateAnalyzeButton();
  const last = modelStatus[variant] ?? { stage: "download", loaded: 0, total: null };
  setButtonState(last.stage, last);

  if (!detectors[variant]) {
    const poseConfig = { ...CONFIG.pose, mediapipe: { ...CONFIG.pose.mediapipe, variant } };
    detectors[variant] = createPoseDetector(poseConfig, (s) => onModelStatus(variant, s));
  }

  try {
    const d = await detectors[variant];
    if (variant !== currentVariant) return;   // inzwischen anderes Modell gewählt
    detector = d;
    modelState = "ready";
    setButtonState("ready");
    const i = d.info;
    setStatus(`Modell bereit: ${i.model} (${i.backend} ${i.version}, ${i.delegate}). Vorschau abspielen oder Analyse starten.`);
  } catch (err) {
    console.error(err);
    delete detectors[variant];                // beim nächsten Versuch neu laden
    delete modelStatus[variant];
    if (variant !== currentVariant) return;
    modelState = "error";
    setButtonState("error", {
      message: `Das Pose-Modell „${variant}“ konnte nicht geladen werden (${err.message}). Bitte Internetverbindung prüfen.`,
    });
  } finally {
    if (variant === currentVariant) updateAnalyzeButton();
  }
}

retryBtn.addEventListener("click", () => loadDetector(modelSelect.value));

modelSelect.addEventListener("change", async () => {
  if (!currentUrl) return; // Modell wird erst mit dem ersten Video geladen
  await loadDetector(modelSelect.value);
  lastVideoTime = -1;      // Vorschau mit neuem Modell neu zeichnen
});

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
  runs = [];
  analysis = processed = metrics = null;
  facingSelect.value = "auto";
  readyLabel = "Analyse starten";
  lastVideoTime = -1;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  startLoop();

  if (modelState === "ready" && currentVariant === modelSelect.value) {
    setButtonState("ready");
    updateAnalyzeButton();
  } else if (modelState !== "loading") {
    await loadDetector(modelSelect.value);
  }
});

// Canvas an die echte Videoauflösung anpassen
video.addEventListener("loadedmetadata", () => {
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
});

// --- Analyse ---------------------------------------------------------------
analyzeBtn.addEventListener("click", runAnalysis);
cancelBtn.addEventListener("click", () => { cancelRequested = true; });
facingSelect.addEventListener("change", () => { if (analysis) updateProcessing(); });

async function runAnalysis() {
  mode = "analyzing";
  cancelRequested = false;
  video.pause();
  video.controls = false;          // Nutzer soll während der Analyse nicht spulen
  updateAnalyzeButton();
  setButtonState("busy");
  fileInput.disabled = true;
  modelSelect.disabled = true;
  cancelBtn.hidden = false;
  progressWrap.hidden = false;
  setStatus(`Analyse mit ${detector.info.model} läuft – Bild für Bild …`);

  try {
    const result = await analyzeVideo(video, detector, CONFIG, {
      isCancelled: () => cancelRequested,
      onFrame: (pose) => drawRawPose(pose),
      onProgress: showProgress,
    });
    if (result) {
      runs.push(result);
      analysis = result;
      mode = "analyzed";
      updateProcessing();
      setStatus("Analyse fertig. Beim Abspielen siehst du die kameranahe Seite, gefiltert und geglättet. " +
        "Zum Vergleich anderes Modell wählen und erneut analysieren.");
      readyLabel = "Erneut analysieren";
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
    fileInput.disabled = false;
    modelSelect.disabled = false;
    cancelBtn.hidden = true;
    progressWrap.hidden = true;
    setButtonState("ready");
    updateAnalyzeButton();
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

// Manuelle Fahrtrichtung ("left" | "right") oder null = automatisch
function facingOverride() {
  return facingSelect.value === "auto" ? null : facingSelect.value;
}

// Rohdaten (neu) aufbereiten, z. B. nach Änderung der Fahrtrichtung
function updateProcessing() {
  processed = processAnalysis(analysis, CONFIG, facingOverride());
  metrics = computeSideMetrics(processed, CONFIG);
  renderResults();
  drawAnalyzedAt(video.currentTime);
}

// --- Ergebnisanzeige -------------------------------------------------------
function renderResults() {
  const p = processed;
  const q = p.quality;
  const cam = analysis.camera;
  const knee = metrics.kneeFlexionUT;
  resultsEl.hidden = false;

  const warnings = [...p.warnings, ...metrics.warnings];
  $("warnings").innerHTML = warnings.length
    ? warnings.map((w) => `<p class="msg ${w.level}">${w.text}</p>`).join("")
    : `<p class="msg ok">Keine Auffälligkeiten bei der Aufnahmequalität.</p>`;

  // Text der Option "automatisch" zeigt, was erkannt wurde
  facingSelect.options[0].text =
    `automatisch (erkannt: ${p.facingAuto ? FACING_LABEL[p.facingAuto] : "nicht eindeutig"})`;
  $("facing-info").innerHTML =
    `→ Kameranah und ausgewertet: <strong>${BODY_SIDE_LABEL[p.bodySide]} Körperseite</strong> ` +
    `(${SOURCE_LABEL[p.facingSource]}). Die kameraferne Seite ist verdeckt und wird nicht ausgewertet.`;

  const rows = KEYPOINT_NAMES.map((name) => {
    const s = q.points[name];
    return `<tr><td>${POINT_LABELS[name]}</td><td>${pct(s.confidentRate)}</td>` +
      `<td>${s.footInvalid ?? "–"}</td><td>${s.outliers}</td><td>${s.interpolated}</td>` +
      `<td>${pct(s.validRate)}</td></tr>`;
  }).join("");

  const t = analysis.timing;
  $("quality").innerHTML = `
    <ul>
      <li>Analysierte Frames: ${q.frames} (${analysis.fps} pro Sekunde, ${num(analysis.duration, 1)} s)</li>
      <li>Person erkannt: ${pct(q.poseRate)} der Frames</li>
      <li>Brauchbar (Hüfte, Knie, Knöchel sicher): <strong>${pct(q.validRate)}</strong></li>
      <li>Mittlere Confidence: kameranah ${num(q.sideConfidence.near)}, kamerafern ${num(q.sideConfidence.far)}</li>
      <li>Fußpunkte unplausibel: ${q.foot.invalid} Frames (Fußspitze nicht vor Ferse: ${q.foot.behind}, Fußlänge abweichend: ${q.foot.length})</li>
      <li>Tret-Zyklen erkannt: <strong>${metrics.cycles.length}</strong>, Trittfrequenz Median ${num(metrics.cadence.median, 0)} U/min</li>
      <li>Kamerabewegung: ${cameraText(cam)}</li>
      <li>Modell: ${analysis.model.model} (${analysis.model.backend} ${analysis.model.version}, ${analysis.model.delegate}),
          Laufzeit ${num(t.totalMs / 1000, 1)} s, davon Erkennung ${num(t.detectMs / t.frames, 0)} ms/Frame</li>
    </ul>
    <p class="metric-preview">Kniebeugung am UT (vorläufig, ⚪ nur Info – Bewertung folgt in Meilenstein 4):
      Median <strong>${deg(knee.median)}</strong>, IQR ${deg(knee.iqr)} (${knee.n} Zyklen)</p>
    <table>
      <thead><tr><th>Punkt (kameranah)</th><th>Confidence ok</th><th>Fuß unplausibel</th>
        <th>Ausreißer entfernt</th><th>Frames interpoliert</th><th>Gültig nach Filter</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;

  renderComparison();
}

// Modellvergleich: eine Zeile pro Analyse dieses Videos (gleiche Fahrtrichtung für alle)
function renderComparison() {
  const rows = runs.map((run) => {
    const p = processAnalysis(run, CONFIG, facingOverride());
    const m = computeSideMetrics(p, CONFIG);
    const k = m.kneeFlexionUT;
    const t = run.timing;
    return `<tr><td>${run.model.model}</td><td>${run.model.delegate}</td>` +
      `<td>${num(t.totalMs / 1000, 1)} s</td><td>${num(t.detectMs / t.frames, 0)} ms</td>` +
      `<td>${pct(p.quality.validRate)}</td><td>${m.cycles.length}</td>` +
      `<td>${deg(k.median)}</td><td>${deg(k.iqr)}</td></tr>`;
  }).join("");
  $("comparison").innerHTML = `
    <h3>Modellvergleich (dieses Video)</h3>
    <table>
      <thead><tr><th>Modell</th><th>Hardware</th><th>Laufzeit gesamt</th><th>Erkennung/Frame</th>
        <th>Brauchbare Frames</th><th>Zyklen</th><th>Kniebeugung UT Median</th><th>IQR</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="hint">Kleinerer IQR = gleichmäßigere Messung über die Zyklen. Laufzeit gesamt enthält auch das Springen im Video.</p>`;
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
    if (detector && modelState === "ready" && video.readyState >= 2 && t !== lastVideoTime) {
      lastVideoTime = t;
      drawRawPose(detector.detect(video, t * 1000));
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
  if (mode === "live" && detector && modelState === "ready") {
    lastVideoTime = video.currentTime;
    drawRawPose(detector.detect(video, video.currentTime * 1000));
  } else if (mode === "analyzed") {
    drawAnalyzedAt(video.currentTime);
  }
});

// --- Zeichnen --------------------------------------------------------------
// Rohausgabe des Modells: beide Seiten + Nase
function drawRawPose(pose) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!pose) return;
  const { minConfidence, colors, rawAlpha } = CONFIG.overlay;
  const ok = (p) => (p.confidence >= minConfidence ? p : null);
  ctx.globalAlpha = rawAlpha;
  for (const side of SIDES) {
    const pts = {};
    for (const name of KEYPOINT_NAMES) pts[name] = ok(pose[side][name]);
    drawSkeleton(pts, colors.raw);
  }
  drawSkeleton({ nose: ok(pose.nose) }, colors.raw);
  ctx.globalAlpha = 1;
}

// Ausgewertete kameranahe Seite zum Zeitpunkt t
function drawAnalyzedAt(t) {
  if (!processed) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const n = analysis.raw.length;
  const i = Math.min(n - 1, Math.max(0, Math.round(t * processed.fps - 0.5)));
  const pts = {};
  for (const name of KEYPOINT_NAMES) pts[name] = processed.points[name][i];
  drawSkeleton(pts, CONFIG.overlay.colors.near);
}

// pts: {name: {x, y, interpolated?} | null}; null-Punkte werden ausgelassen
function drawSkeleton(pts, color) {
  const { pointRadius, lineWidth } = CONFIG.overlay;
  const scale = Math.max(1, canvas.width / 800); // mit der Videogröße mitskalieren
  ctx.strokeStyle = color;
  ctx.fillStyle = color;

  ctx.lineWidth = lineWidth * scale;
  for (const [a, b] of SKELETON_SIDE) {
    if (!pts[a] || !pts[b]) continue;
    ctx.beginPath();
    ctx.moveTo(pts[a].x, pts[a].y);
    ctx.lineTo(pts[b].x, pts[b].y);
    ctx.stroke();
  }

  for (const p of Object.values(pts)) {
    if (!p) continue;
    ctx.beginPath();
    ctx.arc(p.x, p.y, pointRadius * scale, 0, 2 * Math.PI);
    if (p.interpolated) {
      // interpolierte Punkte hohl zeichnen
      ctx.lineWidth = 2 * scale;
      ctx.stroke();
    } else {
      ctx.fill();
    }
  }
}
