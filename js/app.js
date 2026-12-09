// UI und Ablauf: Video laden, Live-Vorschau, Frame-für-Frame-Analyse, Qualität, Modellvergleich,
// manuelle Korrektur, Bewertung + Empfehlungen
import {
  CONFIG, SKELETON_SIDE, POINT_LABELS, EVIDENCE, SIDE_METRICS, TARGETS, MANUAL_LANDMARKS, MANUAL_ANGLES, AREAS,
} from "./config.js";
import { createPoseDetector, SIDES, KEYPOINT_NAMES } from "./pose.js";
import { analyzeVideo, processAnalysis, measureFrameRate, chooseSampleFps, seekTo } from "./analysis.js";
import { computeSideMetrics } from "./metrics.js";
import { createTimeChart } from "./charts.js";
import { assess } from "./recommend.js";
import {
  selectFrames, frameAtTime, pointsAt, frameAngles, markAngles, compareFrame, summarizeComparison,
  summarizeRepeatability, judgeModels, manualMetricValues, applyManual,
} from "./manual.js";
import { createMarkerEditor } from "./marker.js";
import {
  browserStorage, loadData, saveData, emptyData, addProfile, selectProfile, upsertFitting, fittingsOf, bikesOf, newId,
  removeFitting, exportPayload, parseImport, mergeImport,
} from "./storage.js";
import { compareFittings, sideOf } from "./history.js";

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
const slowSelect = $("slow-select");
const fpsSelect = $("fps-select");
let videoFrameRate = null;      // gemessene Bildrate der Videodatei (null = unbekannt)
let frameRatePromise = null;    // läuft nach dem Laden des Videos
const diagnoseEl = $("diagnose");
const metricsCard = $("metrics-card");
let redrawChart = null;   // zeichnet das Diagnose-Diagramm neu (nach Größenänderung)
let redrawKneeChart = null; // dasselbe für das Kniebeugungs-Diagramm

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
let metrics = null;       // Tret-Zyklen, Kniewinkel (nur Modell)
let metricsEff = null;    // dieselben Metriken, wo genug Frames markiert sind mit manuellen Werten
let runViews = [];        // je Modellvariante der letzte Lauf, aufbereitet: [{label, run, p}]
let manual = null;        // manuelle Korrektur: { frames, marks, source } (gehört zum Video, nicht zum Modell)
let manualValues = {};    // manuelle Werte je Metrik (manual.js)
let assessment = null;    // Bewertung + Empfehlungen
let fitting = null;       // Fitting-Daten dieses Videos (gespeichert wird erst mit „Fitting speichern“)
let cancelRequested = false;
let lastVideoTime = -1;

const BODY_SIDE_LABEL = { left: "linke", right: "rechte" };
const FACING_LABEL = { left: "nach links", right: "nach rechts" };
const SOURCE_LABEL = { auto: "automatisch erkannt", manual: "manuell gewählt", fallback: "Notlösung: besser erkannte Seite" };
const pct = (x) => `${Math.round(x * 100)} %`;
const num = (x, d = 2) => (x == null ? "–" : x.toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d }));
const deg = (x) => (x == null ? "–" : `${num(x, 1)}°`);
// Gründe, warum ein Punkt nach dem Filtern fehlt (Codes aus analysis.js)
const MISSING_LABEL = {
  noPose: "keine Person erkannt",
  lowConf: `unsicher erkannt (Confidence < ${num(CONFIG.analysis.minConfidence, 1)})`,
  foot: "Fußpunkte unplausibel",
  outlier: "als Ausreißer entfernt",
};

// Tooltip-Text für Lücken: welche der benötigten Punkte fehlen und warum
function gapText(names, what) {
  return (i) => {
    const parts = names
      .filter((n) => processed.missing[n][i])
      .map((n) => `${POINT_LABELS[n]} ${MISSING_LABEL[processed.missing[n][i]]}`);
    return parts.length
      ? `${what} nicht messbar: ${parts.join("; ")}. Lücke zu lang zum Auffüllen (> ${num(CONFIG.analysis.maxGapSeconds, 1)} s Echtzeit).`
      : null;
  };
}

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

// --- Anleitung zur Aufnahme: Checkliste zählen (nur Hilfe, sperrt nichts, wird nicht gespeichert) ---
{
  const boxes = [...document.querySelectorAll("#guide-checklist input")];
  const count = () => {
    const done = boxes.filter((b) => b.checked).length;
    $("guide-count").textContent = done === boxes.length
      ? "Alles abgehakt – gute Voraussetzungen für eine genaue Messung."
      : `${done} von ${boxes.length} abgehakt (nur eine Hilfe, du kannst das Video auch so laden).`;
  };
  for (const b of boxes) b.addEventListener("change", count);
  count();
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

// --- Eingaben zum Fitting (Kurbellänge, Ziel, Intensität) -------------------
const crankInput = $("crank-input");
const crankError = $("crank-error");
const goalSelect = $("goal-select");
const intensitySelect = $("intensity-select");
const IN = CONFIG.inputs;
for (const [sel, cfg] of [[goalSelect, IN.goal], [intensitySelect, IN.intensity]]) {
  for (const [value, label] of Object.entries(cfg.options)) sel.add(new Option(label, value));
  sel.value = cfg.default;
}
Object.assign(crankInput, {
  min: IN.crankLength.minMm, max: IN.crankLength.maxMm, step: IN.crankLength.stepMm,
  value: CONFIG.metrics.crankLengthDefaultMm,
});
let crankLengthMm = CONFIG.metrics.crankLengthDefaultMm;   // letzter gültiger Wert

// Aktuelle Eingaben. Ungültige Kurbellänge: Hinweis, letzter gültiger Wert bleibt.
function readInputs() {
  const v = crankInput.valueAsNumber;
  const { minMm, maxMm } = IN.crankLength;
  const valid = Number.isFinite(v) && v >= minMm && v <= maxMm;
  if (valid) crankLengthMm = v;
  crankInput.setAttribute("aria-invalid", String(!valid));
  crankError.hidden = valid;
  crankError.textContent = valid ? "" :
    `Bitte eine Kurbellänge zwischen ${minMm} und ${maxMm} mm eingeben – verwendet wird weiter ${num(crankLengthMm, 1)} mm.`;
  return { crankLengthMm, goal: goalSelect.value, intensity: intensitySelect.value };
}

// Änderungen gelten sofort (keine neue Bildanalyse nötig)
for (const el of [crankInput, goalSelect, intensitySelect]) {
  el.addEventListener("change", () => { readInputs(); if (analysis) updateProcessing(); });
}

// --- Profile und Speichern (Meilenstein 7) ----------------------------------
// Daten nur im localStorage dieses Browsers (storage.js). Ein Video = eine Sitzung: erneutes Speichern
// ersetzt den Eintrag dieser Sitzung, ein neues Video ergibt einen neuen Eintrag.
const SC = CONFIG.storage;
const store = browserStorage();
const profileSelect = $("profile-select");
const profileNewEl = $("profile-new");
const profileName = $("profile-name");
const profileError = $("profile-error");
const bikeInput = $("bike-input");
const changesInput = $("changes-input");
const saveBtn = $("save-btn");
const SIDE_SHORT = { left: "links", right: "rechts" };
let saved = emptyData();          // gespeicherte Profile und Fittings
let storageOk = false;            // false: nicht lesbar/beschädigt -> nichts schreiben
let session = { id: null, sig: null, savedAt: null };   // Eintrag dieser Sitzung

profileName.maxLength = SC.profileNameMax;
bikeInput.maxLength = SC.bikeNameMax;
changesInput.maxLength = SC.changesMax;

const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const currentProfileId = () => profileSelect.value || null;
// Vergleich „seit dem Speichern geändert?“ ohne Datum und Freitext
const sigOf = (f) => (f ? JSON.stringify({ ...f, date: null, changesMade: null }) : null);
const dateText = (iso) => new Date(iso).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" });

function showStorageError(msg) {
  const el = $("storage-error");
  el.hidden = !msg;
  el.textContent = msg ?? "";
}

// Neuen Stand schreiben; nur bei Erfolg übernehmen
function commit(next) {
  const r = saveData(store, SC.key, next);
  if (!r.ok) { showStorageError(r.error); return false; }
  saved = next;
  showStorageError(null);
  return true;
}

// Auswahl nur mit vorhandenen Profilen; ohne Profil gleich die Zeile zum Anlegen öffnen
function renderProfiles() {
  const has = saved.profiles.length > 0;
  profileSelect.replaceChildren(...saved.profiles.map((p) => new Option(p.name, p.id)));
  const cur = saved.profiles.find((p) => p.id === saved.lastProfileId) ?? saved.profiles[0];
  if (cur) profileSelect.value = cur.id;
  profileSelect.hidden = !has;
  $("profile-none").hidden = has;
  $("profile-new-btn").hidden = !has;
  showNewProfile(!has);
  renderBikes();
}

// Zeile „Neues Profil“ öffnen/schließen
function showNewProfile(open) {
  profileNewEl.hidden = !open;
  $("profile-cancel").hidden = !saved.profiles.length;   // ohne Profil gibt es nichts zum Zurückgehen
  profileError.hidden = true;
  if (!open) profileName.value = "";
}

// Vorschläge für das Rad: Räder aus den Fittings dieses Profils (zuletzt benutztes zuerst)
function renderBikes() {
  const bikes = bikesOf(saved, currentProfileId());
  $("bike-list").replaceChildren(...bikes.map((b) => new Option(b)));
  if (!bikeInput.value && bikes.length) bikeInput.value = bikes[0];
}

profileSelect.addEventListener("change", () => {
  if (storageOk) commit(selectProfile(saved, profileSelect.value));   // beim nächsten Start wieder gewählt
  bikeInput.value = "";      // Rad des neuen Profils vorschlagen
  renderBikes();
  renderHistory();
  renderSave();
});

$("profile-new-btn").addEventListener("click", () => { showNewProfile(true); profileName.focus(); });
$("profile-cancel").addEventListener("click", () => showNewProfile(false));

$("profile-add").addEventListener("click", () => {
  const r = addProfile(saved, profileName.value, new Date(), SC.profileNameMax);
  profileError.hidden = !r.error;
  profileError.textContent = r.error ?? "";
  if (r.error) return;
  if (!storageOk) { profileError.hidden = false; profileError.textContent = "Speichern nicht möglich (siehe rote Meldung)."; return; }
  if (!commit(r.data)) return;
  renderProfiles();
  renderHistory();
  renderSave();
});

// Kann gespeichert werden? Sonst der Grund
function saveBlocker() {
  if (!storageOk) return "Speichern nicht möglich (siehe rote Meldung in Karte 1).";
  if (!analysis) return "Erst ein Video analysieren.";
  if (!fitting) return "Erst den Zeitlupenfaktor wählen (Karte 2) – vorher gibt es kein Fitting.";
  if (!currentProfileId()) return "Erst in Karte 1 ein Profil anlegen oder wählen.";
  return null;
}

function renderSave() {
  const blocker = saveBlocker();
  saveBtn.disabled = !!blocker;
  saveBtn.textContent = session.id ? "Gespeicherten Eintrag aktualisieren" : "Fitting speichern";
  let text = blocker ?? "";
  if (!blocker && session.id) {
    text = sigOf(fitting) === session.sig
      ? `Gespeichert (${dateText(session.savedAt)}).`
      : "Seit dem Speichern geändert – „aktualisieren“ ersetzt den gespeicherten Eintrag.";
  }
  $("save-status").textContent = text;
}

saveBtn.addEventListener("click", () => {
  if (saveBlocker()) return;
  const id = session.id ?? newId();
  const now = new Date();
  const next = upsertFitting(saved, fitting, {
    id, profileId: currentProfileId(), bike: bikeInput.value, changesMade: changesInput.value,
  }, now);
  if (commit(next)) session = { id, sig: sigOf(fitting), savedAt: now.toISOString() };
  renderBikes();
  renderHistory();
  renderSave();
});

// Karte 6: gespeicherte Fittings des gewählten Profils; „Ansehen“ öffnet die Detailansicht
let openId = null;          // geöffnetes Fitting (Detailansicht)
let compareChoice = null;   // gewählter Vergleich: null = Standard, "" = keiner, "current" oder id
// Zahl aus gespeicherten Daten formatieren (nur echte Zahlen, sonst „–“)
const numSafe = (x, d = 1) => (typeof x === "number" && Number.isFinite(x) ? num(x, d) : "–");

function renderHistory() {
  renderIo();
  const el = $("history-list");
  const pid = currentProfileId();
  if (!pid) {
    el.innerHTML = `<p class="hint">${saved.profiles.length ? "Kein Profil gewählt." : "Noch kein Profil angelegt (Karte 1)."}</p>`;
    renderDetail();
    return;
  }
  const list = fittingsOf(saved, pid);
  if (!list.length) {
    el.innerHTML = `<p class="hint">Noch keine Fittings für dieses Profil gespeichert.</p>`;
    renderDetail();
    return;
  }
  const rows = list.map((f) => {
    const side = sideOf(f);
    const k = f.sideViews[side]?.metrics.kneeFlexionUT;
    const knee = k?.median == null ? "–" : `${k.source === "manual" ? "✋ " : ""}${numSafe(k.median)}°`;
    const attrs = (f.id === session.id ? ' aria-current="true"' : "") + (f.id === openId ? ' class="is-open"' : "");
    return `<tr${attrs}><td>${dateText(f.date)}</td><td>${escapeHtml(f.bike || "–")}</td>` +
      `<td>${SIDE_SHORT[side]}</td><td>${escapeHtml(f.model.variant ?? f.model.model)}</td><td class="num">${knee}</td>` +
      `<td class="note">${escapeHtml(f.changesMade || "–")}</td>` +
      `<td><button type="button" class="small-btn" data-open="${escapeHtml(f.id)}">Ansehen</button></td></tr>`;
  }).join("");
  el.innerHTML = `
    <div class="table-scroll"><table>
      <thead><tr><th>Datum</th><th>Rad</th><th>Seite</th><th>Modell</th><th>Kniebeugung UT</th><th>Geändert seit davor</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
  renderDetail();
}

$("history-list").addEventListener("click", (ev) => {
  const btn = ev.target.closest("button[data-open]");
  if (!btn) return;
  openId = btn.dataset.open;
  compareChoice = null;     // Standard-Vergleich für das neu geöffnete Fitting
  renderHistory();
  $("history-detail").scrollIntoView?.({ block: "nearest" });
});

// Aktuelles (noch nicht oder geändert gespeichertes) Fitting als Vergleichspartner
function currentPseudo() {
  if (!fitting || (session.id && sigOf(fitting) === session.sig)) return null;
  return { ...fitting, id: "current", bike: bikeInput.value };
}

// Standard-Vergleich: das letzte ältere Fitting mit gleichem Rad und gleicher Seite
function defaultCompare(open, list) {
  const bike = (f) => String(f.bike ?? "").trim().toLowerCase();
  const prev = list
    .filter((f) => f.id !== open.id && f.date < open.date && sideOf(f) === sideOf(open) && bike(f) === bike(open))
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  return prev?.id ?? "";
}

// Detailansicht: gespeicherte Werte von damals (nur ansehen) + Vergleich + Löschen
function renderDetail() {
  const box = $("history-detail");
  const list = currentProfileId() ? fittingsOf(saved, currentProfileId()) : [];
  const open = list.find((f) => f.id === openId);
  box.hidden = !open;
  if (!open) { openId = null; return; }

  const view = open.sideViews[sideOf(open)];
  const inp = open.inputs ?? {};
  const optText = (by) => escapeHtml(IN[by].options[inp[by]] ?? "–");
  const ts = view.timeScale?.factor;
  const info = [
    ["Rad", escapeHtml(open.bike || "–")],
    ["Ausgewertete Körperseite", `${BODY_SIDE_LABEL[sideOf(open)]} (kameranah)`],
    ["Modell", escapeHtml(`${open.model?.model ?? "–"} (${open.model?.backend ?? "–"})`)],
    ["Kurbellänge", `${numSafe(inp.crankLengthMm, 1)} mm`],
    ["Ziel · Intensität", `${optText("goal")} · ${optText("intensity")}`],
    ["Zyklen · Trittfrequenz", `${numSafe(view.cycles, 0)} · ${numSafe(view.cadenceRpm, 0)} U/min`],
    ["Zeitlupe", ts === 1 ? "Echtzeit" : `${numSafe(ts, 0)}×`],
    ["Manuell korrigiert", view.manuallyCorrected ? "✋ ja" : "nein"],
    ["Geändert seit davor", escapeHtml(open.changesMade || "–")],
    ["Gespeichert", open.savedAt ? dateText(open.savedAt) : "–"],
  ].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");

  const mRows = SIDE_METRICS.map((def) => {
    const v = view.metrics?.[def.key] ?? {};
    const d = def.unit === "mm" ? 0 : 1;
    const fmt = (x) => (typeof x === "number" ? `${numSafe(x, d)} ${def.unit}`.replace(" °", "°") : "–");
    const e = view.evaluation?.[def.key];
    const ev = EVIDENCE[def.evidence];
    return `<tr><td>${def.label}</td><td class="num">${v.source === "manual" ? "✋ " : ""}${fmt(v.median)}</td>` +
      `<td class="num">${fmt(v.iqr)}</td><td class="num">${numSafe(v.n, 0)}</td>` +
      `<td class="rating ${e && RATING_LABEL[e.level] ? e.level : ""}">${e ? RATING_LABEL[e.level] ?? "–" : "–"}</td>` +
      `<td class="evidence">${ev.icon} ${ev.label}</td></tr>`;
  }).join("");

  const areaLabel = (k) => AREAS.find((a) => a.key === k)?.label ?? "–";
  const recs = (view.recommendations ?? []).map((r) => {
    const mm = r.mm && typeof r.mm.totalMm === "number"
      ? ` (gesamt ${numSafe(r.mm.totalMm, 0)} mm, erster Schritt ${numSafe(r.mm.stepMm, 0)} mm, ± ${numSafe(r.mm.uncertaintyMm, 0)} mm)` : "";
    return `<li><strong>${areaLabel(r.area)}</strong> – ${STATUS_LABEL[r.status] ?? "–"}` +
      `${r.action ? `: ${escapeHtml(r.action)}${mm}` : ""}</li>`;
  }).join("");
  const warns = (view.warnings ?? []).map((w) => `<li>${escapeHtml(w)}</li>`).join("");

  $("detail-body").innerHTML = `
    <h3>Fitting vom ${dateText(open.date)}</h3>
    <p class="msg info">Nur zum Ansehen: die gespeicherten Werte von damals – nichts wird neu berechnet.</p>
    <dl>${info}</dl>
    <h4>Metriken (Median über die Zyklen)</h4>
    <div class="table-scroll"><table>
      <thead><tr><th>Metrik</th><th>Median</th><th>IQR</th><th>n</th><th>Bewertung damals</th><th>Evidenz</th></tr></thead>
      <tbody>${mRows}</tbody>
    </table></div>
    <h4>Empfehlungen damals</h4>
    ${recs ? `<ul>${recs}</ul>` : `<p class="hint">Keine.</p>`}
    ${warns ? `<h4>Hinweise zur Aufnahme</h4><ul>${warns}</ul>` : ""}`;

  // Vergleichspartner: aktuelles Fitting (falls ungespeichert/geändert) und die anderen Fittings des Profils
  const cur = currentPseudo();
  const others = list.filter((f) => f.id !== open.id);
  const sel = $("compare-select");
  const label = (f) => `${dateText(f.date)} · ${f.bike || "–"} · ${SIDE_SHORT[sideOf(f)]} · ${f.model?.variant ?? f.model?.model ?? "–"}`;
  sel.replaceChildren(
    new Option(others.length || cur ? "– kein Vergleich –" : "– kein anderes Fitting –", ""),
    ...(cur ? [new Option("Aktuell (nicht gespeichert)", "current")] : []),
    ...others.map((f) => new Option(label(f), f.id)),
  );
  const valid = new Set([...sel.options].map((o) => o.value));
  sel.value = compareChoice != null && valid.has(compareChoice) ? compareChoice : defaultCompare(open, list);
  renderCompare(open, sel.value === "current" ? cur : others.find((f) => f.id === sel.value));
}

const VERDICT_LABEL = {
  toward: "zum Zielbereich hin",
  away: "weg vom Zielbereich",
  inRange: "beide im Bereich",
  noChange: "kein messbarer Unterschied",
  missing: "nicht messbar",
};
const THRESHOLD_SOURCE = {
  floor: "Untergrenze (Streuung kleiner)",
  bootstrap: "aus der Streuung (Bootstrap, 95 %)",
  floorOnly: "nur Untergrenze (Einzelwerte fehlen)",
};

function renderCompare(open, other) {
  const out = $("compare-result");
  if (!other) { out.innerHTML = ""; return; }
  const H = CONFIG.history;
  const c = compareFittings(open, other, H);
  if (!c.ok) { out.innerHTML = `<p class="msg info">${escapeHtml(c.reason)}</p>`; return; }
  const when = (f) => (f.id === "current" ? "aktuell (nicht gespeichert)" : dateText(f.date));
  const rows = c.rows.map((r) => {
    const d = r.unit === "mm" ? 0 : 1;
    const fmt = (x) => (typeof x === "number" ? `${numSafe(x, d)} ${r.unit}`.replace(" °", "°") : "–");
    const val = (m) => (m?.source === "manual" ? "✋ " : "") + fmt(m?.median);
    const diff = typeof r.diff === "number" ? `${r.diff > 0 ? "+" : r.diff < 0 ? "−" : "±"}${fmt(Math.abs(r.diff))}` : "–";
    const verdict = r.verdict === "changed"
      ? (TARGETS[r.key] ? "verändert (anderes Modell, ohne Wertung)" : "verändert (nur Info)")
      : VERDICT_LABEL[r.verdict];
    const thr = r.threshold == null ? "–" : `± ${fmt(r.threshold)}`;
    return `<tr class="${r.verdict}" data-key="${r.key}" data-verdict="${r.verdict}"><td>${r.label}</td>` +
      `<td class="num">${val(r.a)}</td><td class="num">${val(r.b)}</td><td class="num">${diff}</td>` +
      `<td class="num" title="${THRESHOLD_SOURCE[r.thresholdSource] ?? ""}">${thr}</td><td class="verdict">${verdict}</td></tr>`;
  }).join("");
  const notes = c.notes.map((n) => `<p class="msg ${n.level === "warn" ? "warn" : "info"}">${escapeHtml(n.text)}</p>`).join("");
  out.innerHTML = `
    <p class="status">Damals: ${when(c.older)} · Jetzt: ${when(c.newer)}</p>
    ${notes}
    <div class="table-scroll"><table class="compare-table" id="compare-table">
      <thead><tr><th>Metrik</th><th>Damals</th><th>Jetzt</th><th>Differenz</th><th>Schwelle</th><th>Einordnung</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <details class="small"><summary>Wie wird verglichen?</summary>
      <p>Eine Differenz zählt nur, wenn sie größer ist als die Schwelle = größerer Wert aus Untergrenze
      (${num(H.floorDeg, 0)}° bzw. ${num(H.floorMm, 0)} mm) und der Unsicherheit des Medians aus der Streuung der Zyklen
      (Bootstrap, ${num(H.confidence * 100, 0)} %). Die ± ${num(CONFIG.assessment.uncertaintyDeg, 0)}° der Bewertung sind
      überwiegend Modellversatz und heben sich bei gleichem Modell und Setup auf.
      Grün = näher am Zielbereich, orange = weiter weg; liegen beide Werte im Bereich: „beide im Bereich“.
      Bewertet wird mit dem Zielbereich des neueren Fittings. Metriken ohne Zielbereich (⚪) werden nicht gewertet.</p>
    </details>
    <p class="msg info">Vergleiche sind nur bei gleichem Aufnahme-Setup aussagekräftig (Kamera-Abstand, -Höhe und -Winkel,
      gleiche Intensität beim Filmen).</p>`;
}

$("compare-select").addEventListener("change", () => { compareChoice = $("compare-select").value; renderDetail(); });
$("detail-close").addEventListener("click", () => { openId = null; renderHistory(); });
bikeInput.addEventListener("input", () => { if (openId) renderDetail(); });

$("detail-delete").addEventListener("click", () => {
  const f = saved.fittings.find((x) => x.id === openId);
  if (!f || !storageOk) return;
  if (!window.confirm(`Fitting vom ${dateText(f.date)} (${f.bike || "ohne Rad"}) löschen? Das lässt sich nicht rückgängig machen.`)) return;
  if (!commit(removeFitting(saved, f.id))) return;
  if (session.id === f.id) session = { id: null, sig: null, savedAt: null };   // aktuelles Video kann neu gespeichert werden
  openId = null;
  renderBikes();
  renderHistory();
  renderSave();
});

// --- Export / Import (7c) ----------------------------------------------------
const ioStatus = $("io-status");
function showIo(level, text) {
  ioStatus.hidden = !text;
  ioStatus.className = text ? `msg ${level}` : "";
  ioStatus.textContent = text ?? "";
}
// Export nur, wenn der Speicher lesbar ist und es etwas zu exportieren gibt
function renderIo() {
  $("export-btn").disabled = !storageOk || !(saved.profiles.length || saved.fittings.length);
  $("import-btn").disabled = !storageOk;
}

$("export-btn").addEventListener("click", () => {
  const now = new Date();
  const blob = new Blob([JSON.stringify(exportPayload(saved, now), null, 1)], { type: "application/json" });
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  // Download über einen unsichtbaren Link; die Datei entsteht nur im Browser
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `bikefitting-export-${day}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  showIo("ok", `Exportiert: ${saved.profiles.length} Profil(e), ${saved.fittings.length} Fitting(s) (${a.download}).`);
});

$("import-btn").addEventListener("click", () => $("import-input").click());
$("import-input").addEventListener("change", async () => {
  const input = $("import-input");
  const file = input.files[0];
  input.value = "";          // dieselbe Datei kann später erneut gewählt werden
  if (!file) return;
  if (!storageOk) { showIo("error", "Import nicht möglich: Die gespeicherten Daten sind nicht lesbar (siehe rote Meldung in Karte 1)."); return; }
  if (file.size > SC.importMaxMB * 1e6) { showIo("error", `Die Datei ist zu groß (über ${SC.importMaxMB} MB) – nichts übernommen.`); return; }
  let text;
  try {
    text = await file.text();
  } catch (e) {
    showIo("error", `Die Datei konnte nicht gelesen werden (${e.message}).`);
    return;
  }
  const r = parseImport(text);
  if (!r.ok) { showIo("error", r.error); return; }
  const { data, stats } = mergeImport(saved, r);
  if (!commit(data)) { showIo("error", "Import nicht gespeichert (siehe rote Meldung in Karte 1)."); return; }
  const pl = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const parts = [`${pl(stats.fittingsNew, "Fitting", "Fittings")} neu`];
  if (stats.fittingsSkipped) parts.push(`${stats.fittingsSkipped} schon vorhanden (nicht überschrieben)`);
  if (stats.profilesNew) parts.push(`${pl(stats.profilesNew, "Profil", "Profile")} neu`);
  if (stats.profilesMerged) parts.push(`${pl(stats.profilesMerged, "Profil", "Profile")} mit gleichem Namen zusammengelegt`);
  showIo("ok", `Importiert aus „${file.name}“: ${parts.join(", ")}.`);
  renderProfiles();
  renderHistory();
  renderSave();
});

// Gespeicherte Daten beim Start laden
{
  const r = loadData(store, SC.key);
  storageOk = r.ok;
  if (r.ok) saved = r.data;
  else showStorageError(r.error);
  renderProfiles();
  renderHistory();
  renderSave();
}

// --- Video auswählen -------------------------------------------------------
fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];
  if (!file) return;
  session = { id: null, sig: null, savedAt: null };   // neues Video = neuer Eintrag beim Speichern

  // Video bleibt auf dem Gerät: nur eine lokale Browser-URL
  if (currentUrl) URL.revokeObjectURL(currentUrl);
  currentUrl = URL.createObjectURL(file);
  video.src = currentUrl;
  playerEl.hidden = false;
  resultsEl.hidden = true;
  metricsCard.hidden = true;
  $("assess-card").hidden = true;
  manualCard.hidden = true;
  closeEditor();
  mode = "live";
  runs = [];
  runViews = [];
  analysis = processed = metrics = metricsEff = assessment = fitting = manual = null;
  manualValues = {};
  snapshots.clear();
  renderSave();
  renderHistory();
  // Bildrate messen, sobald das erste Bild da ist (Video spielt dazu kurz stumm)
  videoFrameRate = null;
  frameRatePromise = new Promise((resolve, reject) => {
    video.addEventListener("loadeddata", resolve, { once: true });
    video.addEventListener("error", () => reject(new Error("Video nicht lesbar")), { once: true });
  })
    .then(() => measureFrameRate(video, CONFIG.frameRate))
    .then((r) => {
      videoFrameRate = r.fps;
      fpsSelect.options[0].textContent = r.fps
        ? `automatisch (Video: ${num(r.fps, r.fps % 1 ? 2 : 0)} fps → ${Math.min(r.fps, CONFIG.analysis.maxFps)})`
        : `automatisch (nicht erkannt → ${CONFIG.analysis.defaultFps})`;
    })
    .catch((err) => { console.warn("Bildrate nicht messbar:", err); });
  fpsSelect.value = "auto";
  $("fps-info").textContent = "";
  facingSelect.value = "auto";
  slowSelect.value = "auto";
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
slowSelect.addEventListener("change", () => { if (analysis) updateProcessing(); });

// Diagnose-Diagramm erst zeichnen, wenn aufgeklappt (vorher hat das Canvas keine Breite)
diagnoseEl.addEventListener("toggle", () => { if (diagnoseEl.open) renderDiagnose(); });
window.addEventListener("resize", () => {
  if (diagnoseEl.open && redrawChart) redrawChart();
  if (!metricsCard.hidden && redrawKneeChart) redrawKneeChart();
});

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
  manualCard.inert = true;         // Standbilder springen im Video – nicht während der Analyse
  setStatus(`Analyse mit ${detector.info.model} läuft – Bild für Bild …`);

  try {
    await frameRatePromise;   // Messung der Bildrate abwarten (dauert < 1 s)
    const sampling = chooseSampleFps(videoFrameRate, fpsOverride(), CONFIG.analysis);
    const result = await analyzeVideo(video, detector, CONFIG, sampling, {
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
    manualCard.inert = false;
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
// Überschreibung der Abtastrate aus der Diagnose (null = automatisch)
function fpsOverride() {
  return fpsSelect.value === "auto" ? null : Number(fpsSelect.value);
}

// Abtastrate gilt erst für die nächste Analyse (die Rohdaten sind schon abgetastet)
fpsSelect.addEventListener("change", () => {
  const next = chooseSampleFps(videoFrameRate, fpsOverride(), CONFIG.analysis);
  $("fps-info").textContent = analysis && next.fps !== analysis.fps
    ? `Gilt ab der nächsten Analyse (${next.fps} Bilder/s) – bitte „${readyLabel}“ klicken.`
    : "";
});

const SAMPLING_LABEL = {
  detected: (s) => `Bildrate des Videos erkannt: ${num(s.nativeFps, s.nativeFps % 1 ? 2 : 0)} fps` +
    (s.nativeFps > s.fps ? `, begrenzt auf ${s.fps}` : ""),
  manual: (s) => "manuell in der Diagnose gewählt" + (s.nativeFps ? `; Video: ${num(s.nativeFps, s.nativeFps % 1 ? 2 : 0)} fps` : ""),
  default: () => "Bildrate nicht erkennbar – Standardwert",
};

// Manuelle Auswahlen: Fahrtrichtung und Zeitlupenfaktor (null = automatisch)
function overrides() {
  return {
    facing: facingSelect.value === "auto" ? null : facingSelect.value,
    slowFactor: slowSelect.value === "auto" ? null : Number(slowSelect.value),
  };
}

// Rohdaten (neu) aufbereiten, z. B. nach Änderung der Fahrtrichtung
function updateProcessing() {
  const inputs = readInputs();
  processed = processAnalysis(analysis, CONFIG, overrides());
  metrics = computeSideMetrics(processed, CONFIG, { crankLengthMm: inputs.crankLengthMm });
  runViews = computeRunViews();
  ensureManualSelection();
  // Manuelle Werte bevorzugen, wo genug Frames markiert sind
  manualValues = manual ? manualMetricValues(manual.frames, manual.marks, dirNow(), CONFIG.manual.minFrames) : {};
  metricsEff = applyManual(metrics, manualValues);
  assessment = assess(metricsEff, inputs, CONFIG);
  fitting = processed.timeScale.pending ? null : buildFitting();
  renderResults();
  renderSave();
  renderDetail();     // Option „Aktuell (nicht gespeichert)“ im Vergleich aktualisieren
  drawAnalyzedAt(video.currentTime);
}

// --- Ergebnisanzeige -------------------------------------------------------

// Rückfrage „Welcher Zeitlupenfaktor?“ mit einem Knopf pro möglichem Faktor
function renderSlowChoice(ts) {
  const box = $("slow-choice");
  box.hidden = !ts.pending;
  if (!ts.pending) return;
  const fileFps = Math.round(ts.fileFps);
  const options = ts.candidates.map((c) => `${c.factor}× (ca. ${num(c.rpm, 0)} U/min)`);
  const list = options.length > 1 ? `${options.slice(0, -1).join(", ")} oder ${options.at(-1)}` : options[0];
  const camera = ts.candidates.map((c) => `${fileFps * c.factor} fps = ${c.factor}×`).join(", ");
  $("slow-choice-text").textContent =
    `Zeitlupe erkannt: ${list}? Prüfe in den Kamera-Einstellungen: ${camera}. ` +
    "Bis zur Auswahl werden keine Ergebnisse angezeigt. Keines davon? Unten bei „Zeitlupe“ wählen.";
  const buttons = $("slow-choice-buttons");
  buttons.replaceChildren(...ts.candidates.map((c) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = `${c.factor}× – Aufnahme mit ${fileFps * c.factor} fps`;
    b.addEventListener("click", () => {
      slowSelect.value = String(c.factor);
      updateProcessing();
    });
    return b;
  }));
}

function renderResults() {
  const p = processed;
  const q = p.quality;
  const cam = analysis.camera;
  resultsEl.hidden = false;

  // Zeitlupenfaktor mehrdeutig und noch nicht gewählt -> deutlich nachfragen, keine Ergebnisse zeigen
  const ts = p.timeScale;
  renderSlowChoice(ts);
  for (const el of [$("quality"), diagnoseEl, $("comparison"), metricsCard, manualCard, $("assess-card")]) el.hidden = ts.pending;
  if (ts.pending) closeEditor();

  // Während der Rückfrage nur die Hinweise zur Aufnahme (nicht die vom Faktor abhängigen)
  const warnings = ts.pending ? p.warnings : [...p.warnings, ...metrics.warnings];
  $("warnings").innerHTML = warnings.length
    ? warnings.map((w) => `<p class="msg ${w.level}">${w.text}</p>`).join("")
    : `<p class="msg ok">Keine Auffälligkeiten bei der Aufnahmequalität.</p>`;

  // Text der Option "automatisch" zeigt, was erkannt wurde
  facingSelect.options[0].text =
    `automatisch (erkannt: ${p.facingAuto ? FACING_LABEL[p.facingAuto] : "nicht eindeutig"})`;
  $("facing-info").innerHTML =
    `→ Kameranah und ausgewertet: <strong>${BODY_SIDE_LABEL[p.bodySide]} Körperseite</strong> ` +
    `(${SOURCE_LABEL[p.facingSource]}). Die kameraferne Seite ist verdeckt und wird nicht ausgewertet.`;

  // Zeitlupe: Option "automatisch" zeigt den Vorschlag (oder dass gewählt werden muss)
  slowSelect.options[0].text = ts.pending
    ? "bitte wählen …"
    : `automatisch (${ts.suggested === 1 ? "Echtzeit" : `Vorschlag: ${ts.suggested}×`})`;
  $("slow-info").textContent = ts.apparentRpm == null
    ? "Trittfrequenz nicht schätzbar (zu wenige gleichmäßige Umdrehungen)."
    : ts.pending
      ? `Trittfrequenz in Videozeit ca. ${num(ts.apparentRpm, 0)} U/min – Zeitlupenfaktor noch nicht gewählt.`
      : `Trittfrequenz in Videozeit ca. ${num(ts.apparentRpm, 0)} U/min → mit ${ts.factor === 1 ? "Echtzeit" : `${ts.factor}×`} ` +
        `ca. ${num(ts.realRpm, 0)} U/min (${ts.source === "manual" ? "manuell gewählt" : "automatisch"}).`;
  if (ts.pending) return;   // Ergebnisse erst nach der Auswahl

  const rows = KEYPOINT_NAMES.map((name) => {
    const s = q.points[name];
    return `<tr><td>${POINT_LABELS[name]}</td><td>${pct(s.confidentRate)}</td>` +
      `<td>${s.footInvalid ?? "–"}</td><td>${s.outliers}</td><td>${s.interpolated}</td>` +
      `<td>${pct(s.validRate)}</td></tr>`;
  }).join("");

  const t = analysis.timing;
  const realTime = ts.factor > 1 ? `; bei ${ts.factor}× Zeitlupe echt ca. ${num(analysis.duration / ts.factor, 1)} s` : "";
  $("quality").innerHTML = `
    <ul>
      <li>Abtastrate: <strong>${num(analysis.fps, analysis.fps % 1 ? 2 : 0)} Bilder pro Sekunde Videozeit</strong> (${SAMPLING_LABEL[analysis.sampling.source](analysis.sampling)})</li>
      <li>Analysierte Frames: ${q.frames} (${num(analysis.duration, 1)} s Videozeit${realTime})</li>
      <li>Person erkannt: ${pct(q.poseRate)} der Frames</li>
      <li>Brauchbar (Hüfte, Knie, Knöchel sicher): <strong>${pct(q.validRate)}</strong></li>
      <li>Mittlere Confidence: kameranah ${num(q.sideConfidence.near)}, kamerafern ${num(q.sideConfidence.far)}</li>
      <li>Fußpunkte unplausibel: ${q.foot.invalid} Frames (Fußspitze nicht vor Ferse: ${q.foot.behind}, Fußlänge abweichend: ${q.foot.length})</li>
      <li>Tret-Zyklen erkannt: <strong>${metrics.cycles.length}</strong>, Trittfrequenz Median ${num(metrics.cadence.median, 0)} U/min</li>
      <li>Kamerabewegung: ${cameraText(cam)}</li>
      <li>Modell: ${analysis.model.model} (${analysis.model.backend} ${analysis.model.version}, ${analysis.model.delegate}),
          Laufzeit ${num(t.totalMs / 1000, 1)} s, davon Erkennung ${num(t.detectMs / t.frames, 0)} ms/Frame</li>
    </ul>
    <div class="table-scroll"><table>
      <thead><tr><th>Punkt (kameranah)</th><th>Confidence ok</th><th>Fuß unplausibel</th>
        <th>Ausreißer entfernt</th><th>Frames interpoliert</th><th>Gültig nach Filter</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;

  renderComparison();
  renderMetrics();
  renderManual();
  renderAssessment();
  if (diagnoseEl.open) renderDiagnose();
}

// Metrik-Tabelle (Median + IQR je Metrik, Evidenz-Label) und Kniebeugung über die Zeit
function renderMetrics() {
  const n = metrics.cycles.length;
  const s = metrics.scale;
  const rows = SIDE_METRICS.map((def) => {
    const v = metricsEff.values[def.key];
    const isManual = v.source === "manual";
    const d = def.unit === "mm" ? 0 : 1;
    const fmt = (x) => (x == null ? "–" : `${num(x, d)} ${def.unit}`.replace(" °", "°"));
    const ev = EVIDENCE[def.evidence];
    let note = def.note;
    if (def.unit === "mm") {
      note += ` (Kurbellänge ${num(s.crankLengthMm, 1)} mm)`;
    }
    if (isManual) {
      note = `<strong>✋ Manuell markiert</strong> (${v.n} Standbilder); Modell: ${fmt(v.model.median)} ` +
        `(IQR ${fmt(v.model.iqr)}, ${v.model.n} Zyklen). ` + note;
    }
    // Zielbereich + Bewertung nur für Metriken mit Zielbereich (sonst ⚪ Nur Info)
    const e = assessment.evaluations[def.key];
    const target = e ? `${rangeText(e.range)}${conditionText(def.key)}` : "–";
    const rating = e
      ? `<td class="rating ${e.level}">${RATING_LABEL[e.level]}${e.level === "in" || e.level === "none" ? "" : ` (${signed(e.deviation)})`}</td>`
      : `<td class="rating">–</td>`;
    return `<tr><td>${def.label}</td><td class="num"><strong>${isManual ? "✋ " : ""}${fmt(v.median)}</strong></td>` +
      `<td class="num">${fmt(v.iqr)}</td><td class="num">${isManual ? `${v.n} Frames` : `${v.n} / ${n}`}</td>` +
      `<td class="num">${target}</td>${rating}` +
      `<td class="evidence">${ev.icon} ${ev.label}</td><td class="note">${note}</td></tr>`;
  }).join("");
  $("metrics-table").innerHTML = `
    <div class="table-scroll"><table class="metrics-table">
      <thead><tr><th>Metrik</th><th>Median</th><th>IQR</th><th>Zyklen</th><th>Zielbereich</th><th>Bewertung</th><th>Evidenz</th><th>Hinweis</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
  // Diagramm erst zeichnen, wenn die Karte sichtbar ist (sonst hat das Canvas keine Breite)
  if (metricsCard.hidden) return;
  redrawKneeChart = createTimeChart($("knee-chart"), $("knee-tooltip"), {
    ...CONFIG.charts,   // Mindestbreite je Umdrehung, max. Canvas-Breite
    values: metrics.kneeSeries,
    videoFps: processed.videoFps,
    revolutions: metrics.revolutions,
    higherIsUp: true,
    axis: "deg",
    valueText: (v) => `Kniebeugung ${deg(v)}`,
    gapText: gapText(["hip", "knee", "ankle"], "Kniebeugung"),
  });
}

// --- Bewertung und Empfehlungen --------------------------------------------
const RATING_LABEL = { in: "im Bereich", near: "knapp daneben", off: "deutlich daneben", none: "nicht messbar" };
const STATUS_LABEL = {
  now: "Jetzt ändern",
  later: "Nach der Änderung neu messen",
  ok: "Im Zielbereich",
  okUncertain: "Im Rahmen der Messgenauigkeit ok",
  unmeasurable: "Nicht messbar",
  blocked: "Keine Empfehlung",
};
const rangeText = ([lo, hi]) => `${num(lo, 0)}–${num(hi, 0)}°`;
const signed = (x) => `${x > 0 ? "+" : "−"}${num(Math.abs(x), 1)}°`;
// Wovon der Zielbereich abhängt, z. B. „ (locker)“
function conditionText(key) {
  const by = TARGETS[key].by;
  return by ? ` (${IN[by].options[assessment.inputs[by]]})` : "";
}

function renderAssessment() {
  const A = assessment;
  const u = CONFIG.assessment.uncertaintyDeg;
  $("assess-inputs").textContent =
    `Bewertet für: Ziel „${IN.goal.options[A.inputs.goal]}“ · Intensität „${IN.intensity.options[A.inputs.intensity]}“ · ` +
    `Kurbellänge ${num(A.inputs.crankLengthMm, 1)} mm · Messunsicherheit ± ${num(u, 0)}°. Reihenfolge: eine Änderung, dann neu messen.`;
  $("assess-blocked").innerHTML = A.blocked ? `<p class="msg warn">${A.blocked}</p>` : "";

  $("recommendations").innerHTML = A.items.map((it, k) => {
    const e = it.evaluation;
    const ev = EVIDENCE[e.evidence];
    let badge = STATUS_LABEL[it.status];
    if (it.status === "now" && it.optional) badge += " – optional";
    // Was ist zu tun? (bei „später“ nur als Ausblick)
    let action = "";
    if (it.action) {
      action = it.status === "later"
        ? `<p class="action">Danach prüfen: ${it.action}</p>`
        : `<p class="action">${it.action}</p>`;
    } else if (it.status === "ok") {
      action = `<p class="action">Kein Handlungsbedarf.</p>`;
    } else if (it.status === "okUncertain") {
      action = `<p class="action">Abweichung ${signed(e.deviation)} ist nicht größer als die Messunsicherheit (± ${num(u, 0)}°) – keine Änderung empfohlen.</p>`;
    } else if (it.status === "unmeasurable") {
      action = `<p class="action">In diesem Video nicht messbar (Punkte fehlen).</p>`;
    } else if (it.status === "blocked") {
      action = `<p class="action">${RATING_LABEL[e.level]} (${signed(e.deviation)}), aber zu wenige Zyklen für eine Empfehlung.</p>`;
    }
    const unc = `± ${num(u, 0)}°` + (it.mm ? ` (≈ ± ${num(it.mm.uncertaintyMm, 0)} mm Sattelhöhe)` : "");
    const value = e.value == null ? "–"
      : e.valueSource === "manual"
        ? `✋ ${num(e.value, 1)}° manuell (IQR ${num(e.iqr, 1)}°, ${e.n} markierte Standbilder; Modell ${deg(e.modelValue)})`
        : `${num(e.value, 1)}° (IQR ${num(e.iqr, 1)}°, ${e.n} Zyklen)`;
    const rating = RATING_LABEL[e.level] + (e.level === "near" || e.level === "off" ? ` (${signed(e.deviation)})` : "");
    const details = [...it.details, e.note].map((d) => `<li>${d}</li>`).join("");
    return `<li class="rec ${it.status}">
      <h3><span>${k + 1}. ${it.areaLabel}</span><span class="badge">${badge}</span></h3>
      ${action}
      <dl>
        <dt>${e.label}</dt><dd>${value}</dd>
        <dt>Zielbereich</dt><dd>${rangeText(e.range)}${conditionText(e.key)}</dd>
        <dt>Bewertung</dt><dd>${rating}</dd>
        <dt>Messunsicherheit</dt><dd>${unc}</dd>
        <dt>Quelle</dt><dd>${e.source}</dd>
        <dt>Evidenz</dt><dd>${ev.icon} ${ev.label}</dd>
      </dl>
      <ul>${details}</ul>
    </li>`;
  }).join("");

  $("fitting-json").textContent = fitting ? JSON.stringify(fitting, null, 2) : "";
}

// Fitting-Daten dieses Videos (Datenmodell siehe CLAUDE.md „Speichern & Vergleich“).
// Wird über „Fitting speichern“ im Browser gespeichert (storage.js).
function buildFitting() {
  const p = processed, m = metrics, A = assessment;
  const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
  const values = {};
  for (const { key } of SIDE_METRICS) {
    const v = metricsEff.values[key];
    // Einzelwerte (je Zyklus bzw. je markiertem Standbild) – für die Bootstrap-Schwelle im Verlauf
    const single = v.source === "manual" ? manualValues[key].values : m.cycles.map((c) => c.values[key]);
    values[key] = { median: r1(v.median), q1: r1(v.q1), q3: r1(v.q3), iqr: r1(v.iqr), n: v.n, source: v.source ?? "model",
      values: single.filter((x) => x != null).map(r1) };
    if (v.source === "manual") values[key].model = { median: r1(v.model.median), iqr: r1(v.model.iqr), n: v.model.n };
  }
  const view = {
    bodySide: p.bodySide,
    bodySideSource: p.facingSource,          // auto | manual | fallback
    facing: p.facing,
    timeScale: { factor: p.timeScale.factor, source: p.timeScale.source },
    sampling: { ...analysis.sampling },
    cycles: m.cycles.length,
    cadenceRpm: r1(m.cadence.median),
    metrics: values,
    scale: { crankLengthMm: m.scale.crankLengthMm, approximate: true },
    quality: { validRate: r1(p.quality.validRate * 100) },
    warnings: [...p.warnings, ...m.warnings].map((w) => w.text),
    manuallyCorrected: metricsEff.manualApplied.length > 0,
    manual: buildManualRecord(),
    evaluation: Object.fromEntries(Object.values(A.evaluations).map((e) =>
      [e.key, { value: r1(e.value), valueSource: e.valueSource, range: e.range, level: e.level, deviation: r1(e.deviation) }])),
    recommendations: A.items.map((it) => ({
      area: it.area, status: it.status, action: it.action,
      mm: it.mm && { totalMm: r1(it.mm.totalMm), stepMm: r1(it.mm.stepMm), uncertaintyMm: r1(it.mm.uncertaintyMm) },
    })),
  };
  return {
    date: new Date().toISOString(),
    inputs: { ...A.inputs },
    model: { ...analysis.model },
    sideViews: { left: null, right: null, [p.bodySide]: view },
    changesMade: "",                          // umgesetzte Änderungen (Freitext, ab Meilenstein 7)
  };
}

// Diagnose: Knöchel-Höhe über die Zeit + Tabelle aller Umdrehungen mit Grund
function renderDiagnose() {
  if (!processed) return;
  const revs = metrics.revolutions;
  const vt = (f) => num(f / processed.videoFps, 1);
  // Bild-y: kleine Werte = oben im Bild = oben im Diagramm
  redrawChart = createTimeChart($("ankle-chart"), $("chart-tooltip"), {
    ...CONFIG.charts,   // Mindestbreite je Umdrehung, max. Canvas-Breite
    values: processed.points.ankle.map((p) => (p ? p.y : null)),
    videoFps: processed.videoFps,
    revolutions: revs,
    higherIsUp: false,
    axis: { top: "Fuß oben", bottom: "Fuß unten" },
    valueText: null,
    gapText: gapText(["ankle"], "Knöchel-Höhe"),
  });
  const rows = revs.map((r, k) =>
    `<tr class="${r.accepted ? "" : "rejected"}"><td>${k + 1}</td><td>${vt(r.start)}–${vt(r.end)} s</td>` +
    `<td>${num(r.duration, 2)} s</td><td>${num(r.rpm, 0)}</td>` +
    `<td>${r.accepted ? "✓ ausgewertet" : `✗ ${r.reason}`}</td></tr>`).join("");
  $("diagnose-table").innerHTML = revs.length
    ? `<div class="table-scroll"><table>
        <thead><tr><th>Nr.</th><th>Videozeit</th><th>Dauer (echt)</th><th>U/min (echt)</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`
    : `<p class="msg warn">Keine einzige Kurbelumdrehung gefunden – ist der Knöchel gut sichtbar?</p>`;
}

// Modellvergleich: eine Zeile pro Analyse dieses Videos (gleiche Fahrtrichtung für alle)
function renderComparison() {
  const rows = runs.map((run) => {
    // aufbereitete Fassung wiederverwenden (ältere Läufe derselben Variante neu aufbereiten)
    const p = runViews.find((v) => v.run === run)?.p ?? processAnalysis(run, CONFIG, overrides());
    const m = run === analysis ? metrics : computeSideMetrics(p, CONFIG, { crankLengthMm: assessment.inputs.crankLengthMm });
    const k = m.values.kneeFlexionUT;
    const t = run.timing;
    return `<tr><td>${run.model.model}</td><td>${run.model.delegate}</td><td>${num(run.fps, run.fps % 1 ? 2 : 0)}</td>` +
      `<td>${num(t.totalMs / 1000, 1)} s</td><td>${num(t.detectMs / t.frames, 0)} ms</td>` +
      `<td>${pct(p.quality.validRate)}</td><td>${m.cycles.length}</td>` +
      `<td>${deg(k.median)}</td><td>${deg(k.iqr)}</td></tr>`;
  }).join("");
  $("comparison").innerHTML = `
    <h3>Modellvergleich (dieses Video)</h3>
    <div class="table-scroll"><table>
      <thead><tr><th>Modell</th><th>Hardware</th><th>Bilder/s</th><th>Laufzeit gesamt</th><th>Erkennung/Frame</th>
        <th>Brauchbare Frames</th><th>Zyklen</th><th>Kniebeugung UT Median</th><th>IQR</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="hint">Kleinerer IQR = gleichmäßigere Messung über die Zyklen. Laufzeit gesamt enthält auch das Springen im Video.</p>`;
}

// --- Manuelle Korrektur und Modellvergleich (Meilenstein 5) -------------------
const MC = CONFIG.manual;
const manualCard = $("manual-card");
const manualEditorEl = $("manual-editor");
const snapshots = new Map();   // Videozeit -> Standbild (Canvas); nur im Speicher
const PHASE_LABEL = { UT: "UT (Fuß unten)", OT: "OT (Hüfte am engsten)" };
const LM_LABEL = Object.fromEntries(MANUAL_LANDMARKS.map((l) => [l.name, l.label]));
const ANGLE_LABEL = Object.fromEntries(MANUAL_ANGLES.map((d) => [d.key, d.label]));
let editing = null;            // { frame, mode: "first" | "repeat" | "view" }
const layerOn = {};            // Ebenen im Ansichtsmodus ein/aus (Standard: an)

$("manual-min-frames").textContent = MC.minFrames;
$("manual-landmark-help").innerHTML = MANUAL_LANDMARKS
  .map((l) => `<li><strong>${l.label}</strong> (${POINT_LABELS[l.name]}): ${l.hint}</li>`).join("");

const marker = createMarkerEditor($("manual-canvas"), {
  landmarks: MANUAL_LANDMARKS, hitRadiusPx: MC.hitRadiusPx, nudgePx: MC.nudgePx, nudgeFastPx: MC.nudgeFastPx,
  maxZoom: MC.maxZoom, colors: MC.colors, onChange: renderEditorSide,
});

const dirNow = () => (processed.facing === "left" ? -1 : 1);
const pxPerMmNow = () => metrics?.scale.pxPerMm ?? null;
const colorOf = (label) => MC.colors[label] ?? MC.colors.other;
const px = (x) => (x == null ? "–" : `${num(x, 1)} px`);
const pxMm = (d) => (d == null ? "–" : `${num(d.px, 1)} px` + (d.mm != null ? ` (${num(d.mm, 0)} mm)` : ""));
const signedDeg = (x) => (x == null ? "–" : `${x > 0 ? "+" : x < 0 ? "−" : "±"}${num(Math.abs(x), 1)}°`);

// Je Modellvariante der letzte Lauf dieses Videos, aufbereitet mit denselben Auswahlen
// (Fahrtrichtung, Zeitlupe). Sortiert: full vor heavy.
function computeRunViews() {
  const latest = new Map();
  for (const run of runs) latest.set(run.model.variant ?? run.model.model, run);
  return [...latest.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, run]) => ({ label, run, p: run === analysis ? processed : processAnalysis(run, CONFIG, overrides()) }));
}

// Frame-Auswahl EINMAL aus dem gerade aktiven Lauf festlegen (danach fest, auch für andere Modelle)
function ensureManualSelection(force = false) {
  if (processed.timeScale.pending || !metrics.cycles.length) return;
  if (manual && !force) return;
  const m = analysis.model;
  manual = {
    frames: selectFrames(processed, metrics, MC.framesPerPhase),
    marks: {},
    source: {
      label: m.variant ?? m.model, model: m.model, delegate: m.delegate, fps: analysis.fps,
      facing: processed.facing, slowFactor: processed.timeScale.factor, cycles: metrics.cycles.length,
      selectedAt: new Date().toISOString(),
    },
  };
}

// Punkte eines Modells am festgelegten Frame (gleiche Videozeit; bei anderer Abtastrate der nächste Frame)
function modelAt(view, f) {
  const j = frameAtTime(view.run, f.videoTime);
  return { j, dt: Math.abs((j + 0.5) / view.run.fps - f.videoTime), pts: pointsAt(view.p, j) };
}

// Mittel aus erster und zweiter Markierung je Punkt (sonst die erste)
function avgPoints(mark) {
  const out = {};
  for (const [name, p] of Object.entries(mark.first)) {
    const q = mark.repeat?.[name];
    out[name] = p && q ? { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } : p;
  }
  return out;
}

// Vergleich aller markierten Frames mit allen Modellen
function comparisonEntries() {
  const dir = dirNow(), ppm = pxPerMmNow();
  return manual.frames.filter((f) => manual.marks[f.id]?.first).map((f) => {
    const mark = manual.marks[f.id];
    const A = markAngles(mark, dir);
    const models = {};
    for (const v of runViews) models[v.label] = compareFrame(A.combined, avgPoints(mark), modelAt(v, f).pts, dir, ppm);
    return { frame: f, phase: f.phase, angles: A, models, first: mark.first, repeat: mark.repeat };
  });
}

function renderManual() {
  if (!manual) {
    manualCard.hidden = processed.timeScale.pending;
    $("manual-source").textContent = "";
    $("manual-frames").innerHTML = `<p class="msg warn">Keine ausgewerteten Tret-Zyklen – keine Standbilder zur Auswahl.</p>`;
    $("manual-summary").innerHTML = "";
    return;
  }
  renderManualSource();
  renderManualFrames();
  renderManualSummary();
  if (editing?.mode === "view") {
    renderLayerToggles();
    marker.setLayers(viewLayers(editing.frame));
    renderFrameResult();
  }
}

// Woher stammt die Frame-Auswahl? (+ Hinweise und „neu festlegen“, solange nichts markiert ist)
function renderManualSource() {
  const s = manual.source;
  const hasMarks = Object.values(manual.marks).some((m) => m.first);
  const a = analysis.model;
  const active = a.variant ?? a.model;
  const differs = s.label !== active || s.facing !== processed.facing || s.slowFactor !== processed.timeScale.factor;
  let html =
    `Frame-Auswahl aus Lauf: <strong>${s.label}</strong> (${s.model}, ${s.delegate}, ${num(s.fps, s.fps % 1 ? 2 : 0)} Bilder/s, ` +
    `Fahrt ${FACING_LABEL[s.facing]}, ${s.slowFactor === 1 ? "Echtzeit" : `Zeitlupe ${s.slowFactor}×`}), je Zyklus einmal festgelegt. ` +
    "Manuell, full und heavy werden auf genau diesen Frames gemessen – auch wenn ein anderes Modell einen anderen Frame als engsten Hüftwinkel hätte.";
  if (!hasMarks && differs) {
    html += ` <button type="button" class="secondary small-btn" id="manual-reselect">Auswahl aus aktivem Lauf (${active}) neu festlegen</button>`;
  }
  if (s.facing !== processed.facing) {
    html += `<span class="msg warn" style="display:block">Die Fahrtrichtung wurde seit der Frame-Auswahl geändert. Markierungen gelten für die kameranahe Seite im Bild – bitte prüfen.</span>`;
  }
  if (runViews.length < 2) {
    html += `<span class="msg info" style="display:block">Für den Modellvergleich das Video auch mit dem anderen Modell analysieren
      (Pose-Modell oben umstellen, dann „${readyLabel}“). Die Markierungen bleiben erhalten.</span>`;
  }
  $("manual-source").innerHTML = html;
  $("manual-reselect")?.addEventListener("click", () => { ensureManualSelection(true); closeEditor(); updateProcessing(); });
}

// Liste der Standbilder mit Status und Hauptwinkel (manuell gegenüber den Modellen)
function renderManualFrames() {
  const dir = dirNow();
  const head = runViews.map((v) => `<th class="num">${v.label}</th>`).join("");
  const rows = manual.frames.map((f) => {
    const mark = manual.marks[f.id];
    const main = MC.mainAngle[f.phase];
    const A = mark?.first ? markAngles(mark, dir) : null;
    const status = !A ? "offen"
      : A.first[main] == null ? `unvollständig (${ANGLE_LABEL[main]} fehlt)`
      : mark.repeat ? "✓ 2× markiert" : "✓ markiert";
    const models = runViews.map((v) => `<td class="num">${deg(frameAngles(modelAt(v, f).pts, dir)[main])}</td>`).join("");
    const btn = (action, text, cls = "") => `<button type="button" class="${cls}" data-action="${action}" data-id="${f.id}">${text}</button>`;
    const actions = !A
      ? btn("first", "Markieren")
      : btn("view", "Ansehen") + (mark.repeat ? "" : btn("repeat", "Nochmal (blind)", "secondary")) +
        btn("first", "Neu markieren", "secondary") + btn("delete", "Löschen", "secondary");
    const current = editing?.frame.id === f.id ? ' aria-current="true"' : "";
    return `<tr${current}><td>${PHASE_LABEL[f.phase]}</td><td class="num">${f.cycle}</td>` +
      `<td class="num">${num(f.videoTime, 2)} s</td><td class="left">${status}</td>` +
      `<td class="num">${ANGLE_LABEL[main]}: <strong>${A ? deg(A.combined[main]) : "–"}</strong></td>${models}` +
      `<td class="actions">${actions}</td></tr>`;
  }).join("");
  $("manual-frames").innerHTML = `
    <div class="table-scroll"><table class="manual-table">
      <thead><tr><th>Standbild</th><th class="num">Zyklus</th><th class="num">Videozeit</th><th class="left">Markierung</th>
        <th class="num">manuell</th>${head}<th class="left">Aktion</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="hint small">Winkel je Frame ohne Ausgleich zum genauen UT (der steht in der Frame-Ansicht).
      Modellwerte = gefilterte Punkte der kameranahen Seite am selben Frame.</p>`;
}

$("manual-frames").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-action]");
  if (!b || mode === "analyzing") return;
  const { action, id } = b.dataset;
  if (action === "delete") {
    if (!window.confirm("Markierung dieses Frames löschen (inkl. Wiederholung)?")) return;
    delete manual.marks[id];
    if (editing?.frame.id === id) closeEditor();
    updateProcessing();
  } else {
    openFrame(id, action);
  }
});

// Standbild aus dem Video holen (genau die Analysezeit des Frames), danach im Speicher
async function frameImage(t) {
  if (snapshots.has(t)) return snapshots.get(t);
  video.pause();
  await seekTo(video, t);
  const c = document.createElement("canvas");
  c.width = video.videoWidth;
  c.height = video.videoHeight;
  c.getContext("2d").drawImage(video, 0, 0);
  snapshots.set(t, c);
  return c;
}

const EDIT_TITLE = {
  first: "Markieren (blind)",
  repeat: "Zweite Markierung (blind) – die erste ist ausgeblendet",
  view: "Ansicht: manuell gegenüber den Modellen",
};

async function openFrame(id, editMode) {
  const f = manual.frames.find((x) => x.id === id);
  if (!f) return;
  editing = { frame: f, mode: editMode };
  manualEditorEl.hidden = false;
  $("manual-editor-title").textContent =
    `${PHASE_LABEL[f.phase]}, Zyklus ${f.cycle}, Videozeit ${num(f.videoTime, 2)} s – ${EDIT_TITLE[editMode]}`;
  $("manual-editor-hint").textContent = editMode === "view"
    ? "Nur Ansicht. Ändern: „Neu markieren“ (wieder blind) in der Liste."
    : "Modellpunkte sind ausgeblendet. Klick setzt den aktiven Punkt; Punkte lassen sich ziehen, Pfeiltasten verschieben um 1 px.";
  renderManualFrames();
  const img = await frameImage(f.videoTime);
  if (editing?.frame !== f || editing.mode !== editMode) return;   // inzwischen anderes geöffnet
  if (editMode === "view") {
    renderLayerToggles();
    marker.open(img, { readOnly: true, layers: viewLayers(f) });
  } else {
    $("manual-layer-toggles").innerHTML = "";
    marker.open(img, {});
  }
  for (const id2 of ["manual-done", "manual-skip", "manual-reset"]) $(id2).hidden = editMode === "view";
  renderFrameResult();
  manualEditorEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
  $("manual-canvas").focus({ preventScroll: true });
}

function closeEditor() {
  editing = null;
  manualEditorEl.hidden = true;
  $("manual-frame-result").innerHTML = "";
}

// Ebenen im Ansichtsmodus: Modelle, zweite Markierung, Markierung (oben)
function viewLayers(f) {
  const mark = manual.marks[f.id];
  const ls = [];
  for (const v of runViews) if (layerOn[v.label] !== false) ls.push({ pts: modelAt(v, f).pts, color: colorOf(v.label) });
  if (mark?.repeat && layerOn.repeat !== false) ls.push({ pts: mark.repeat, color: MC.colors.repeat });
  if (mark?.first && layerOn.manual !== false) ls.push({ pts: mark.first, color: MC.colors.manual });
  return ls;
}

function renderLayerToggles() {
  const mark = manual.marks[editing.frame.id];
  const items = [["manual", "manuell (1. Markierung)", MC.colors.manual]];
  if (mark?.repeat) items.push(["repeat", "2. Markierung", MC.colors.repeat]);
  for (const v of runViews) items.push([v.label, v.label, colorOf(v.label)]);
  const box = $("manual-layer-toggles");
  box.innerHTML = items.map(([key, label, color]) =>
    `<label><input type="checkbox" data-layer="${key}" ${layerOn[key] !== false ? "checked" : ""}>` +
    `<span class="swatch" style="background:${color}"></span>${label}</label>`).join("");
}

$("manual-layer-toggles").addEventListener("change", (e) => {
  const key = e.target.dataset.layer;
  if (!key || !editing) return;
  layerOn[key] = e.target.checked;
  marker.setLayers(viewLayers(editing.frame));
});

// Rechte Spalte: beim Markieren die Landmarken-Liste, sonst Legende
function renderEditorSide() {
  const list = $("manual-landmarks");
  if (!editing) return;
  const zoom = marker.getZoom();
  $("manual-zoom").textContent = `${num(zoom, 1)}×`;
  for (const b of document.querySelectorAll("#manual-editor [data-zoom]")) {
    b.setAttribute("aria-pressed", String(Number(b.dataset.zoom) === zoom));
  }
  if (editing.mode === "view") {
    list.innerHTML = MANUAL_LANDMARKS.map((l) => `<li><span class="lm-hint"><strong>${l.label}</strong> – ${l.hint}</span></li>`).join("");
    return;
  }
  const pts = marker.getPoints();
  const active = marker.getActive();
  list.innerHTML = MANUAL_LANDMARKS.map((l, k) => {
    const state = !(l.name in pts) ? "offen" : pts[l.name] ? "✓ gesetzt" : "nicht sichtbar";
    return `<li><button type="button" data-name="${l.name}" ${l.name === active ? 'aria-current="true"' : ""}>` +
      `${k + 1}. ${l.label}<span class="lm-state">${state}</span><span class="lm-hint">${l.hint}</span></button></li>`;
  }).join("");
}

$("manual-landmarks").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-name]");
  if (b) { marker.setActive(b.dataset.name); $("manual-canvas").focus({ preventScroll: true }); }
});
for (const b of document.querySelectorAll("#manual-editor [data-zoom]")) {
  b.addEventListener("click", () => marker.setZoom(Number(b.dataset.zoom)));
}
$("manual-skip").addEventListener("click", () => marker.skipActive());
$("manual-reset").addEventListener("click", () => marker.resetActive());
$("manual-close").addEventListener("click", () => { closeEditor(); renderManualFrames(); });

// Markierung übernehmen: offene Punkte zählen als „nicht sichtbar“
$("manual-done").addEventListener("click", () => {
  if (!editing || editing.mode === "view") return;
  const pts = marker.getPoints();
  const open = MANUAL_LANDMARKS.filter((l) => !(l.name in pts));
  if (open.length && !window.confirm(
    `Noch nicht gesetzt: ${open.map((l) => l.label).join(", ")}. Diese als „nicht sichtbar“ speichern?`)) return;
  const set = Object.fromEntries(MANUAL_LANDMARKS.map((l) => [l.name, pts[l.name] ?? null]));
  const f = editing.frame;
  const mark = manual.marks[f.id];
  if (editing.mode === "first") {
    manual.marks[f.id] = { first: set, repeat: null, markedAt: new Date().toISOString() };
  } else {
    mark.repeat = set;
  }
  updateProcessing();          // manuelle Werte, Bewertung und Fitting neu
  openFrame(f.id, "view");
});

// Ergebnis eines Frames: Winkel und Punktabstände manuell gegenüber den Modellen
function renderFrameResult() {
  const el = $("manual-frame-result");
  if (!editing || editing.mode !== "view") { el.innerHTML = ""; return; }
  const f = editing.frame;
  const entry = comparisonEntries().find((e) => e.frame === f);
  if (!entry) { el.innerHTML = ""; return; }
  const A = entry.angles;
  const ppm = pxPerMmNow();
  const keys = MANUAL_ANGLES.filter((d) => d.phases.includes(f.phase)).map((d) => d.key);
  const modelHead = runViews.map((v) => `<th class="num">${v.label}</th><th class="num">Δ ${v.label}</th>`).join("");
  const angleRows = keys.map((key) => {
    const rep = A.repeat ? `<td class="num">${deg(A.repeat[key])}</td><td class="num">${signedDeg(A.repeat[key] != null && A.first[key] != null ? A.repeat[key] - A.first[key] : null)}</td>` : "";
    const models = runViews.map((v) => {
      const c = entry.models[v.label];
      return `<td class="num">${deg(c.angles[key])}</td><td class="num">${signedDeg(c.diff[key])}</td>`;
    }).join("");
    return `<tr><td>${ANGLE_LABEL[key]}</td><td class="num"><strong>${deg(A.first[key])}</strong></td>${rep}${models}</tr>`;
  }).join("");
  const repHead = A.repeat ? `<th class="num">2. Markierung</th><th class="num">Δ 2.−1.</th>` : "";
  const repDev = A.repeat ? summarizeRepeatability([entry], dirNow(), ppm).points : null;
  const pointRows = MANUAL_LANDMARKS.map((l) => {
    const models = runViews.map((v) => `<td class="num">${pxMm(entry.models[v.label].points[l.name])}</td>`).join("");
    const rep = repDev ? `<td class="num">${pxMm(repDev[l.name]?.n ? repDev[l.name] : null)}</td>` : "";
    return `<tr><td>${l.label}</td>${models}${rep}</tr>`;
  }).join("");
  const notes = [];
  if (f.phase === "UT") {
    notes.push(`Ausgleich zum genauen UT (liegt meist zwischen zwei Frames, aus Lauf ${manual.source.label}): ` +
      `Kniebeugung ${signedDeg(f.offsets.kneeFlexion)}, Fußwinkel ${signedDeg(f.offsets.footAngle)}. ` +
      "Wird für die Bewertung auf den manuellen Wert addiert; der Vergleich hier ist ohne Ausgleich (beide am selben Frame).");
  }
  for (const v of runViews) {
    const m = modelAt(v, f);
    if (m.dt > 0.001) notes.push(`${v.label}: andere Abtastrate – nächster Frame, ${num(m.dt * 1000, 0)} ms daneben.`);
  }
  if (A.repeat) notes.push("Δ zum Modell = Modell − Mittel beider Markierungen.");
  el.innerHTML = `
    <h3>Winkel an diesem Frame</h3>
    <div class="table-scroll"><table class="manual-table">
      <thead><tr><th>Winkel</th><th class="num">manuell</th>${repHead}${modelHead}</tr></thead>
      <tbody>${angleRows}</tbody>
    </table></div>
    <h3>Abstand der Punkte zur Markierung</h3>
    <div class="table-scroll"><table class="manual-table">
      <thead><tr><th>Landmarke</th>${runViews.map((v) => `<th class="num">${v.label}</th>`).join("")}${A.repeat ? '<th class="num">2. Markierung</th>' : ""}</tr></thead>
      <tbody>${pointRows}</tbody>
    </table></div>
    <p class="hint small">mm über den Maßstab der Kurbellänge (Näherung).${ppm ? "" : " Maßstab fehlt."}</p>
    ${notes.map((n) => `<p class="hint small">${n}</p>`).join("")}`;
}

// Zusammenfassung über alle markierten Frames + welche Werte in die Bewertung gehen
// Kurztext für die Tabelle + ausführlicher Text als Tooltip
const JUDGE_TEXT = {
  single: () => ["nur ein Modell", "Für den Vergleich das Video auch mit dem anderen Modell analysieren."],
  tooFew: () => ["zu wenige Frames", `Mindestens ${MC.minFrames} markierte Frames je Modell nötig.`],
  noRepeat: (j) => [`${j.closer} näher? (ohne Wiederholung)`,
    `${j.closer} liegt um ${num(j.diff, 1)}° näher. Wiederholbarkeit unbekannt – mindestens einen Frame nochmal (blind) markieren.`],
  undecided: (j) => [`nicht entscheidbar (${num(j.diff, 1)}° ≤ ${num(j.rep, 1)}°)`,
    `Unterschied der Modelle ${num(j.diff, 1)}° ist nicht größer als die Streuung beim Markieren (${num(j.rep, 1)}°).`],
  closer: (j) => [`<strong>${j.closer} näher</strong> (${num(j.diff, 1)}° > ${num(j.rep, 1)}°)`,
    `${j.closer} liegt im Median um ${num(j.diff, 1)}° näher an der Markierung; die Streuung beim Markieren ist ${num(j.rep, 1)}°.`],
};

function renderManualSummary() {
  const el = $("manual-summary");
  const entries = comparisonEntries();
  const applied = MANUAL_ANGLES.filter((d) => d.metric).map((d) => {
    const v = manualValues[d.metric];
    const label = SIDE_METRICS.find((m) => m.key === d.metric).label;
    return v.applied
      ? `<li>${label}: <strong>✋ ${deg(v.median)}</strong> manuell (${v.n} Frames, IQR ${deg(v.iqr)}) statt Modell ${deg(metrics.values[d.metric].median)}</li>`
      : `<li>${label}: Modellwert – ${v.n} von ${MC.minFrames} nötigen Frames markiert</li>`;
  }).join("");
  if (!entries.length) {
    el.innerHTML = `<h3>In der Bewertung</h3><ul class="small">${applied}</ul>`;
    return;
  }
  const labels = runViews.map((v) => v.label);
  const dir = dirNow(), ppm = pxPerMmNow();
  const S = summarizeComparison(entries, labels);
  const R = summarizeRepeatability(entries, dir, ppm);
  const head = labels.map((l) => `<th class="num">${l}<br>Abw. Median</th><th class="num">${l}<br>Median |Δ|</th>`).join("");
  const details = [];   // ausführliche Einschätzung (Tooltip erscheint auf dem Handy nicht)
  const angleRows = MANUAL_ANGLES.map((d) => {
    const cells = labels.map((l) => {
      const s = S.angles[d.key][l];
      return `<td class="num">${signedDeg(s.bias)}</td><td class="num">${s.n ? `${deg(s.mad)} (n=${s.n})` : "–"}</td>`;
    }).join("");
    const r = R.angles[d.key];
    const j = judgeModels(S, R, d.key, labels, MC.minFrames);
    const [short, long] = JUDGE_TEXT[j.status](j);
    details.push(`<li><strong>${d.label}:</strong> ${long}</li>`);
    return `<tr><td>${d.label} <span class="hint">(${d.phases.join("/")})</span></td>${cells}` +
      `<td class="num">${r.n ? `${deg(r.mad)} (n=${r.n})` : "–"}</td><td class="left judge" title="${long}">${short}</td></tr>`;
  }).join("");
  const pointRows = MANUAL_LANDMARKS.map((l) => {
    const cells = labels.map((lb) => `<td class="num">${S.points[l.name]?.[lb]?.n ? pxMm(S.points[l.name][lb]) : "–"}</td>`).join("");
    const r = R.points[l.name];
    return `<tr><td>${l.label}</td>${cells}<td class="num">${r?.n ? pxMm(r) : "–"}</td></tr>`;
  }).join("");
  el.innerHTML = `
    <h3>Modellvergleich über alle markierten Frames</h3>
    <p class="status">Frame-Auswahl aus Lauf <strong>${manual.source.label}</strong> · ${entries.length} Frames markiert,
      davon ${R.frames} zweimal (Wiederholbarkeit).</p>
    <div class="table-scroll"><table class="manual-table">
      <thead><tr><th>Winkel (Standbilder)</th>${head}<th class="num">Wiederholbarkeit Median |Δ|</th><th class="left">Einschätzung</th></tr></thead>
      <tbody>${angleRows}</tbody>
    </table></div>
    <p class="hint small">Abw. Median = Median von (Modell − manuell), mit Vorzeichen: zeigt eine systematische Verschiebung
      (z. B. +4° = Modell misst größer). Median |Δ| = typische Abweichung. Wiederholbarkeit = Abweichung zwischen zwei blinden
      Markierungen desselben Frames. Ist der Unterschied der Modelle nicht größer, lässt sich nicht sagen, welches näher liegt.</p>
    <details class="small"><summary>Einschätzung im Detail</summary><ul>${details.join("")}</ul></details>
    <div class="table-scroll"><table class="manual-table">
      <thead><tr><th>Landmarke: Median Abstand</th>${labels.map((l) => `<th class="num">${l}</th>`).join("")}<th class="num">Wiederholbarkeit</th></tr></thead>
      <tbody>${pointRows}</tbody>
    </table></div>
    <h3>In der Bewertung</h3>
    <ul class="small">${applied}</ul>`;
}

// Für das Fitting-Objekt: Frames mit Punkten, Winkeln und Vergleich (keine Bilder)
function buildManualRecord() {
  if (!manual) return null;
  const round = (o, d = 1) => (typeof o === "number" ? Math.round(o * 10 ** d) / 10 ** d
    : Array.isArray(o) ? o.map((x) => round(x, d))
    : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v, d)])) : o);
  const entries = comparisonEntries();
  const labels = runViews.map((v) => v.label);
  const dir = dirNow(), ppm = pxPerMmNow();
  const frames = manual.frames.map((f) => {
    const e = entries.find((x) => x.frame === f);
    const base = { id: f.id, phase: f.phase, cycle: f.cycle, frame: f.frame, videoTime: round(f.videoTime, 3), offsets: round(f.offsets) };
    if (!e) return { ...base, marked: false };
    return {
      ...base, marked: true,
      points: round(e.first), repeat: round(e.repeat), angles: round(e.angles.combined),
      models: Object.fromEntries(runViews.map((v) => {
        const c = e.models[v.label];
        return [v.label, {
          frame: modelAt(v, f).j, angles: round(c.angles), diff: round(c.diff),
          deviationPx: round(Object.fromEntries(Object.entries(c.points).map(([k, d]) => [k, d?.px ?? null]))),
        }];
      })),
    };
  });
  return {
    selection: { ...manual.source, framesPerPhase: MC.framesPerPhase, minFrames: MC.minFrames },
    frames,
    summary: entries.length ? round(summarizeComparison(entries, labels)) : null,
    repeatability: entries.length ? round(summarizeRepeatability(entries, dir, ppm)) : null,
    values: round(Object.fromEntries(Object.entries(manualValues).map(([k, v]) =>
      [k, { median: v.median, iqr: v.iqr, n: v.n, applied: v.applied }]))),
    applied: metricsEff.manualApplied,
  };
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
  // Frame aus der VIDEOzeit (processed.fps wäre bei Zeitlupe die echte Bildrate)
  const i = Math.min(n - 1, Math.max(0, Math.round(t * processed.videoFps - 0.5)));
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
