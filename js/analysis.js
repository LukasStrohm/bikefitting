// Frame-für-Frame-Analyse einer Seitenansicht und Aufbereitung der Punkte:
// Fahrtrichtung -> kameranahe Seite, Qualitätsfilter, Fuß-Plausibilität, Lücken, Glättung.
//
// Ausgewertet wird NUR die kameranahe Seite – die kameraferne ist verdeckt und vom
// Modell nur geschätzt. Fahrtrichtung links im Bild = linke Körperseite zur Kamera.
import { KEYPOINT_NAMES, SIDES } from "./pose.js";
import { createCameraMotionTracker } from "./camera.js";
import {
  removeOutliers, fillGaps, smoothSeries, medianDistance, countValid, median,
} from "./filter.js";

// Zu Zeitpunkt t springen und warten, bis das Bild bereitsteht
function seekTo(video, t) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); video.removeEventListener("seeked", done); resolve(); };
    const timer = setTimeout(done, 3000); // Sicherheitsnetz, falls "seeked" ausbleibt
    video.addEventListener("seeked", done);
    video.currentTime = t;
  });
}

// Schritt 1: Rohdaten sammeln. Liefert null bei Abbruch.
// hooks: { isCancelled(), onFrame(pose), onProgress(done, total, elapsedMs) }
export async function analyzeVideo(video, detector, config, hooks = {}) {
  const { fps, maxSeconds } = config.analysis;
  if (!Number.isFinite(video.duration) || video.duration <= 0) {
    throw new Error("Videolänge unbekannt – bitte das Video in einem anderen Format (z. B. MP4) versuchen.");
  }
  const duration = Math.min(video.duration, maxSeconds);
  const total = Math.floor(duration * fps);
  const camera = createCameraMotionTracker(config.camera);
  const times = [];
  const raw = [];
  const start = performance.now();
  let detectMs = 0; // reine Rechenzeit des Modells (ohne Springen im Video)

  for (let i = 0; i < total; i++) {
    if (hooks.isCancelled?.()) return null;
    const t = (i + 0.5) / fps; // Mitte des Zeitfensters, vermeidet Grenzfälle
    await seekTo(video, t);
    const t0 = performance.now();
    const pose = detector.detect(video, t * 1000);
    detectMs += performance.now() - t0;
    times.push(t);
    raw.push(pose);
    if (i % config.camera.everyNthFrame === 0) camera.addFrame(video, pose);
    hooks.onFrame?.(pose);
    hooks.onProgress?.(i + 1, total, performance.now() - start);
  }

  return {
    view: "side",
    fps,
    times,
    raw,
    duration,
    truncated: video.duration > maxSeconds,
    width: video.videoWidth,
    height: video.videoHeight,
    model: detector.info,
    timing: { totalMs: performance.now() - start, detectMs, frames: total },
    camera: camera.result(),
  };
}

// Schritt 2: Rohdaten aufbereiten (schnell, läuft z. B. nach Änderung der Fahrtrichtung neu)
// facingOverride: "left" | "right" | null (= automatisch)
export function processAnalysis(analysis, config, facingOverride = null) {
  const a = config.analysis;
  const { raw, fps } = analysis;
  const n = raw.length;
  const framesWithPose = countValid(raw);
  const thighAll = estimateThigh(raw, a.minConfidence) ?? analysis.width * 0.2;

  // --- 1. Fahrtrichtung -> kameranahe Seite ---
  const facingAuto = detectFacing(raw, a.minConfidence, thighAll, a.facingMinOffsetRel);
  const sideConf = meanSideConfidence(raw);
  // Fallback, wenn nichts erkannt und nichts gewählt: besser erkannte Seite
  const fallback = sideConf.left >= sideConf.right ? "left" : "right";
  const facing = facingOverride ?? facingAuto ?? fallback;
  const facingSource = facingOverride ? "manual" : facingAuto ? "auto" : "fallback";
  const nearSide = facing;                                  // links fahren = linke Seite zur Kamera
  const farSide = nearSide === "left" ? "right" : "left";

  // --- 2. Confidence-Filter (nur kameranah) ---
  const series = {};
  for (const name of KEYPOINT_NAMES) {
    series[name] = raw.map((pose) => {
      const p = pose?.[nearSide][name];
      return p && p.confidence >= a.minConfidence ? { x: p.x, y: p.y } : null;
    });
  }

  // --- 3. Fuß-Plausibilität: Fußspitze vor Ferse, Fußlänge nahe am Median ---
  const foot = checkFoot(series.heel, series.toe, facing, a.foot.maxLengthDeviationRel);
  series.heel = foot.heel;
  series.toe = foot.toe;

  // --- 4. Ausreißer, Lücken, Glättung ---
  const thighNear = medianDistance(series.hip, series.knee);
  const halfWindow = Math.max(1, Math.round(a.outlierWindowSeconds * fps));
  const maxGap = Math.max(0, Math.round(a.maxGapSeconds * fps));

  const points = {};
  const pointStats = {};
  for (const name of KEYPOINT_NAMES) {
    const confident = raw.filter((pose) => pose && pose[nearSide][name].confidence >= a.minConfidence).length;
    let cur = series[name];
    let outliers = 0;
    if (thighNear) {
      const r = removeOutliers(cur, halfWindow, a.outlierMaxDeviationRel * thighNear);
      cur = r.series;
      outliers = r.removed;
    }
    const filled = fillGaps(cur, maxGap);
    points[name] = smoothSeries(filled.series, fps, a.smoothingCutoffHz);
    pointStats[name] = {
      confidentRate: confident / n,
      footInvalid: name === "heel" || name === "toe" ? foot.invalid : null,
      outliers,
      interpolated: filled.filled,
      validRate: countValid(points[name]) / n,
    };
  }

  // Frames, in denen die Kernpunkte alle gültig sind
  let validFrames = 0;
  for (let i = 0; i < n; i++) {
    if (a.corePoints.every((name) => points[name][i])) validFrames++;
  }

  const quality = {
    frames: n,
    framesWithPose,
    poseRate: n ? framesWithPose / n : 0,
    validFrames,
    validRate: n ? validFrames / n : 0,
    sideConfidence: { near: sideConf[nearSide], far: sideConf[farSide] },
    foot: { checked: foot.checked, invalid: foot.invalid, behind: foot.behind, length: foot.length },
    points: pointStats,
  };

  return {
    fps,
    facing,            // Fahrtrichtung im Bild: "left" | "right"
    facingAuto,        // automatisch erkannt (null = nicht eindeutig)
    facingSource,      // "auto" | "manual" | "fallback"
    bodySide: nearSide, // kameranahe = ausgewertete Körperseite, wird gespeichert
    points,            // {hip: [{x, y, interpolated} | null, …], …} – nur kameranah
    quality,
    warnings: buildWarnings(analysis, quality, facingSource, a),
  };
}

// Oberschenkellänge (px) als Maßstab: Median über beide Seiten
function estimateThigh(raw, minConf) {
  const d = [];
  for (const pose of raw) {
    if (!pose) continue;
    for (const side of SIDES) {
      const h = pose[side].hip, k = pose[side].knee;
      if (h.confidence >= minConf && k.confidence >= minConf) d.push(Math.hypot(h.x - k.x, h.y - k.y));
    }
  }
  return median(d);
}

// Fahrtrichtung: Nase und Handgelenke liegen vor der Hüfte.
// Median der x-Abstände zur Hüftmitte über alle Frames: negativ = Fahrer schaut nach links.
function detectFacing(raw, minConf, thigh, minOffsetRel) {
  const d = [];
  for (const pose of raw) {
    if (!pose) continue;
    const hips = SIDES.map((s) => pose[s].hip).filter((p) => p.confidence >= minConf);
    if (hips.length === 0) continue;
    const hipX = hips.reduce((sum, p) => sum + p.x, 0) / hips.length;
    for (const p of [pose.nose, pose.left.wrist, pose.right.wrist]) {
      if (p.confidence >= minConf) d.push(p.x - hipX);
    }
  }
  const m = median(d);
  if (m == null || Math.abs(m) < minOffsetRel * thigh) return null;
  return m < 0 ? "left" : "right";
}

// Mittlere confidence aller Punkte je Seite (Gegenprobe zur Fahrtrichtung)
function meanSideConfidence(raw) {
  const out = {};
  for (const side of SIDES) {
    let sum = 0, cnt = 0;
    for (const pose of raw) {
      if (!pose) continue;
      for (const name of KEYPOINT_NAMES) { sum += pose[side][name].confidence; cnt++; }
    }
    out[side] = cnt ? sum / cnt : 0;
  }
  return out;
}

// Fußpunkte prüfen. Unplausibel -> NUR Ferse + Fußspitze dieses Frames ungültig (null);
// die Lückenfüllung interpoliert sie danach.
function checkFoot(heel, toe, facing, maxDevRel) {
  const dir = facing === "left" ? -1 : 1;
  const lengths = [];
  for (let i = 0; i < heel.length; i++) {
    if (heel[i] && toe[i]) lengths.push(Math.hypot(toe[i].x - heel[i].x, toe[i].y - heel[i].y));
  }
  const med = median(lengths);
  const outHeel = heel.slice();
  const outToe = toe.slice();
  let behind = 0, length = 0;
  if (!med) return { heel: outHeel, toe: outToe, checked: 0, invalid: 0, behind, length };

  for (let i = 0; i < heel.length; i++) {
    const h = heel[i], t = toe[i];
    if (!h || !t) continue;
    if ((t.x - h.x) * dir <= 0) {
      behind++;                                        // Fußspitze nicht vor der Ferse
    } else if (Math.abs(Math.hypot(t.x - h.x, t.y - h.y) - med) / med > maxDevRel) {
      length++;                                        // Fußlänge weicht zu stark ab
    } else {
      continue;
    }
    outHeel[i] = null;
    outToe[i] = null;
  }
  return { heel: outHeel, toe: outToe, checked: lengths.length, invalid: behind + length, behind, length };
}

function buildWarnings(analysis, quality, facingSource, a) {
  const pct = (x) => `${Math.round(x * 100)} %`;
  const w = [];
  if (quality.validRate < a.warnValidRate) {
    w.push({ level: "warn", text: `Nur ${pct(quality.validRate)} der Frames sind brauchbar (Hüfte, Knie, Knöchel sicher erkannt). Licht, eng anliegende Kleidung und Bildausschnitt prüfen.` });
  }
  if (facingSource === "fallback") {
    w.push({ level: "warn", text: "Fahrtrichtung nicht eindeutig erkannt. Vorläufig wird die besser erkannte Körperseite ausgewertet – bitte Fahrtrichtung unten manuell wählen." });
  }
  const sc = quality.sideConfidence;
  if (sc.far - sc.near > a.sideMinDiff) {
    w.push({ level: "warn", text: "Die kameraferne Seite wird deutlich sicherer erkannt als die kameranahe. Bitte die Fahrtrichtung prüfen." });
  }
  if (quality.foot.checked > 0 && quality.foot.invalid / quality.foot.checked > a.foot.warnInvalidRate) {
    w.push({ level: "info", text: `Fußpunkte in ${pct(quality.foot.invalid / quality.foot.checked)} der Frames unplausibel – Werte zum Sprunggelenk sind unsicher (Schuhe/Licht am Fuß prüfen).` });
  }
  const cam = analysis.camera;
  if (!cam.checked) {
    w.push({ level: "info", text: cam.reason });
  } else if (cam.moved) {
    w.push({ level: "warn", text: `Kamerabewegung erkannt (bis zu ${pct(cam.maxShiftRel)} der Bildbreite${cam.lostRate > 0 ? `, Hintergrund in ${pct(cam.lostRate)} der geprüften Frames nicht wiedergefunden` : ""}). Handy fest abstellen (Stativ/Hocker) und neu filmen – Winkel und Vergleiche können verfälscht sein.` });
  }
  if (analysis.truncated) {
    w.push({ level: "info", text: `Nur die ersten ${Math.round(analysis.duration)} s des Videos wurden analysiert.` });
  }
  return w;
}
