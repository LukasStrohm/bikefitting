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
import { estimateTempo } from "./metrics.js";

// Zu Zeitpunkt t springen und warten, bis das Bild bereitsteht (auch für die Standbilder in M5)
export function seekTo(video, t) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); video.removeEventListener("seeked", done); resolve(); };
    const timer = setTimeout(done, 3000); // Sicherheitsnetz, falls "seeked" ausbleibt
    video.addEventListener("seeked", done);
    video.currentTime = t;
  });
}

// --- Bildrate der Videodatei -------------------------------------------------

// Bildrate aus den Zeitstempeln (Videozeit, s) aufeinanderfolgend angezeigter Bilder.
// Ausgelassene Bilder ergeben doppelte Abstände -> nur Abstände nahe dem kleinsten typischen
// Abstand (10-%-Quantil, bis 1,5-fach) als grobe Bilddauer nutzen, dann über die Gesamtdauer genau rechnen.
// Ergebnis: Bilder pro Sekunde (auf die nächste übliche Rate gerundet) oder null.
export function frameRateFromTimes(mediaTimes, cfg) {
  const deltas = [];
  for (let k = 1; k < mediaTimes.length; k++) {
    const dt = mediaTimes[k] - mediaTimes[k - 1];
    if (dt > 1e-4) deltas.push(dt);
  }
  if (deltas.length < 5) return null;
  deltas.sort((a, b) => a - b);
  const base = deltas[Math.floor(deltas.length * 0.1)];
  const regular = deltas.filter((d) => d <= 1.5 * base);
  const period = regular.reduce((s, d) => s + d, 0) / regular.length;   // grobe Bilddauer
  // Genau: Bildintervalle über die ganze Messung zählen (ausgelassene mitgezählt) / Gesamtdauer
  const intervals = deltas.reduce((s, d) => s + Math.max(1, Math.round(d / period)), 0);
  const fps = intervals / deltas.reduce((s, d) => s + d, 0);
  // nächstliegende übliche Rate innerhalb der Toleranz
  let best = null;
  for (const r of cfg.commonRates) {
    const err = Math.abs(fps - r) / r;
    if (err <= cfg.snapTolerance && (best === null || err < Math.abs(fps - best) / best)) best = r;
  }
  return best ?? Math.round(fps * 10) / 10;
}

// Video kurz stumm abspielen und die Bildrate messen (requestVideoFrameCallback).
// Danach zurück an die alte Stelle. Ergebnis: { fps | null, frames }
export async function measureFrameRate(video, cfg) {
  if (!("requestVideoFrameCallback" in video)) return { fps: null, frames: 0 };
  const startTime = video.currentTime;
  const wasMuted = video.muted;
  video.muted = true;
  const times = [];
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, cfg.timeoutMs);
    const onFrame = (now, meta) => {
      times.push(meta.mediaTime);
      if (times.length >= cfg.sampleFrames) { clearTimeout(timer); resolve(); }
      else video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
    video.play().catch(() => { clearTimeout(timer); resolve(); });
  });
  video.pause();
  video.muted = wasMuted;
  video.currentTime = startTime;
  return { fps: frameRateFromTimes(times, cfg), frames: times.length };
}

// Abtastrate für die Analyse wählen: manuell > gemessen (max. maxFps) > Standard
export function chooseSampleFps(nativeFps, override, analysisCfg) {
  if (override) return { fps: override, source: "manual", nativeFps };
  if (nativeFps) return { fps: Math.min(nativeFps, analysisCfg.maxFps), source: "detected", nativeFps };
  return { fps: analysisCfg.defaultFps, source: "default", nativeFps: null };
}

// Schritt 1: Rohdaten sammeln. Liefert null bei Abbruch.
// sampling: Ergebnis von chooseSampleFps – so viele Bilder pro Sekunde Videozeit werden ausgewertet
// hooks: { isCancelled(), onFrame(pose), onProgress(done, total, elapsedMs) }
export async function analyzeVideo(video, detector, config, sampling, hooks = {}) {
  const { maxSeconds } = config.analysis;
  const fps = sampling.fps;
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
    fps,                 // Abtastrate (Bilder pro Sekunde Videozeit)
    sampling,            // { fps, source: "detected" | "manual" | "default", nativeFps }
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

// Schritt 2: Rohdaten aufbereiten (schnell, läuft z. B. nach Änderung einer Auswahl neu)
// overrides: { facing: "left" | "right" | null, slowFactor: 1 | 2 | 4 | 8 | null }  (null = automatisch)
export function processAnalysis(analysis, config, overrides = {}) {
  const a = config.analysis;
  const { raw } = analysis;
  const videoFps = analysis.fps;   // Frames pro Sekunde VIDEOzeit
  const thighAll = estimateThigh(raw, a.minConfidence) ?? analysis.width * 0.2;

  // --- 1. Fahrtrichtung -> kameranahe Seite ---
  const facingAuto = detectFacing(raw, a.minConfidence, thighAll, a.facingMinOffsetRel);
  const sideConf = meanSideConfidence(raw);
  // Fallback, wenn nichts erkannt und nichts gewählt: besser erkannte Seite
  const fallback = sideConf.left >= sideConf.right ? "left" : "right";
  const facing = overrides.facing ?? facingAuto ?? fallback;
  const facingSource = overrides.facing ? "manual" : facingAuto ? "auto" : "fallback";
  const nearSide = facing;                                  // links fahren = linke Seite zur Kamera
  const farSide = nearSide === "left" ? "right" : "left";

  // --- 2. Zeitbasis: erst in Videozeit aufbereiten und die Trittfrequenz ohne Grenzen schätzen.
  // Ist sie unplausibel niedrig, ist das Video vermutlich eine Zeitlupe. Danach mit der
  // echten Zeitbasis neu aufbereiten – auch die Filter rechnen in Sekunden (Glättung 6 Hz usw.).
  const base = preparePoints(analysis, config, nearSide, facing, videoFps);
  const tempo = estimateTempo(base.points.ankle, facing, videoFps, config.slowMotion);
  const suggestion = suggestSlowFactor(tempo.apparentRpm, config.slowMotion, config.cycles);
  const factor = overrides.slowFactor ?? suggestion.factor;
  const fps = videoFps * factor;   // Frames pro Sekunde ECHTzeit
  const prep = factor === 1 ? base : preparePoints(analysis, config, nearSide, facing, fps);

  const timeScale = {
    factor,                                   // wird mit dem Fitting gespeichert
    source: overrides.slowFactor != null ? "manual" : "auto",
    suggested: suggestion.factor,
    uncertain: suggestion.uncertain,
    // Mehrere Faktoren möglich und nichts gewählt -> Ergebnisse erst nach der Auswahl anzeigen
    pending: overrides.slowFactor == null && suggestion.ambiguous,
    candidates: suggestion.candidates,        // [{ factor, rpm }] mit rpm = echte Trittfrequenz
    fileFps: analysis.sampling?.nativeFps ?? videoFps, // Bildrate der Videodatei (Aufnahme-fps = fileFps × Faktor)
    apparentRpm: tempo.apparentRpm,           // Trittfrequenz in Videozeit
    realRpm: tempo.apparentRpm != null ? tempo.apparentRpm * factor : null,
  };

  const quality = {
    ...prep.quality,
    framesWithPose: countValid(raw),
    poseRate: raw.length ? countValid(raw) / raw.length : 0,
    sideConfidence: { near: sideConf[nearSide], far: sideConf[farSide] },
  };

  return {
    fps,               // echte Frames pro Sekunde (für Filter, Zyklen, Trittfrequenz)
    videoFps,          // Frames pro Sekunde Videozeit (für Anzeige/Overlay)
    timeScale,
    facing,            // Fahrtrichtung im Bild: "left" | "right"
    facingAuto,        // automatisch erkannt (null = nicht eindeutig)
    facingSource,      // "auto" | "manual" | "fallback"
    bodySide: nearSide, // kameranahe = ausgewertete Körperseite, wird gespeichert
    points: prep.points, // {hip: [{x, y, interpolated} | null, …], …} – nur kameranah
    missing: prep.missing, // {hip: [Grund | null, …], …} – Grund, wo der Punkt am Ende fehlt
    quality,
    warnings: buildWarnings(analysis, quality, facingSource, timeScale, a),
  };
}

// Zeitlupenfaktor vorschlagen: nur wenn die Trittfrequenz (Videozeit) unplausibel niedrig ist.
// candidates: alle Faktoren, deren echte Trittfrequenz in den Zyklus-Grenzen liegt (40–140 U/min).
// Mehr als ein Kandidat -> ambiguous: NICHT automatisch wählen, die Person muss entscheiden.
// Sonst: der Faktor, der eine plausible Trittfrequenz ergibt (am nächsten an targetRpm).
export function suggestSlowFactor(apparentRpm, cfg, cyclesCfg) {
  if (apparentRpm == null || apparentRpm >= cfg.triggerBelowRpm) {
    return { factor: 1, uncertain: false, ambiguous: false, candidates: [] };
  }
  const [lo, hi] = cfg.plausibleRpm;
  const options = cfg.factors.filter((f) => f > 1).map((f) => ({ factor: f, rpm: apparentRpm * f }));
  const candidates = options.filter((o) => o.rpm >= cyclesCfg.minRpm && o.rpm <= cyclesCfg.maxRpm);
  const inRange = options.filter((o) => o.rpm >= lo && o.rpm <= hi);
  const pool = inRange.length ? inRange : candidates.length ? candidates : options;
  const best = pool.reduce((b, o) => (Math.abs(o.rpm - cfg.targetRpm) < Math.abs(b.rpm - cfg.targetRpm) ? o : b));
  return {
    factor: best.factor,
    uncertain: inRange.length !== 1,          // kein oder mehr als ein Faktor im engen Bereich
    ambiguous: candidates.length > 1,         // mehrere Faktoren möglich -> nachfragen
    candidates,
  };
}

// Kameranahe Punkte filtern und glätten. fps bestimmt alle Zeitangaben der Filter.
function preparePoints(analysis, config, nearSide, facing, fps) {
  const a = config.analysis;
  const { raw } = analysis;
  const n = raw.length;

  // --- Confidence-Filter (nur kameranah) ---
  // reason[name][i]: warum der Punkt in Frame i verworfen wurde (für den Diagramm-Tooltip)
  //   "noPose" = keine Person erkannt, "lowConf" = unsicher erkannt,
  //   "foot" = Fußpunkte unplausibel, "outlier" = als Ausreißer entfernt
  const series = {};
  const reason = {};
  for (const name of KEYPOINT_NAMES) {
    reason[name] = raw.map((pose) =>
      !pose ? "noPose" : pose[nearSide][name].confidence < a.minConfidence ? "lowConf" : null);
    series[name] = raw.map((pose, i) => {
      const p = pose?.[nearSide][name];
      return reason[name][i] ? null : { x: p.x, y: p.y };
    });
  }

  // --- Fuß-Plausibilität: Fußspitze vor Ferse, Fußlänge nahe am Median ---
  const foot = checkFoot(series.heel, series.toe, facing, a.foot.maxLengthDeviationRel);
  for (const name of ["heel", "toe"]) {
    foot[name].forEach((p, i) => { if (!p && series[name][i]) reason[name][i] = "foot"; });
  }
  series.heel = foot.heel;
  series.toe = foot.toe;

  // --- Ausreißer, Lücken, Glättung ---
  const thighNear = medianDistance(series.hip, series.knee);
  const halfWindow = Math.max(1, Math.round(a.outlierWindowSeconds * fps));
  const maxGap = Math.max(0, Math.round(a.maxGapSeconds * fps));

  const points = {};
  const missing = {};
  const pointStats = {};
  for (const name of KEYPOINT_NAMES) {
    const confident = raw.filter((pose) => pose && pose[nearSide][name].confidence >= a.minConfidence).length;
    let cur = series[name];
    let outliers = 0;
    if (thighNear) {
      const r = removeOutliers(cur, halfWindow, a.outlierMaxDeviationRel * thighNear);
      r.series.forEach((p, i) => { if (!p && cur[i]) reason[name][i] = "outlier"; });
      cur = r.series;
      outliers = r.removed;
    }
    const filled = fillGaps(cur, maxGap);
    points[name] = smoothSeries(filled.series, fps, a.smoothingCutoffHz);
    // Grund nur dort behalten, wo der Punkt am Ende fehlt (Lücke zu lang zum Füllen)
    missing[name] = points[name].map((p, i) => (p ? null : reason[name][i]));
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

  return {
    points,
    missing,
    quality: {
      frames: n,
      validFrames,
      validRate: n ? validFrames / n : 0,
      foot: { checked: foot.checked, invalid: foot.invalid, behind: foot.behind, length: foot.length },
      points: pointStats,
    },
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

function buildWarnings(analysis, quality, facingSource, timeScale, a) {
  const pct = (x) => `${Math.round(x * 100)} %`;
  const w = [];
  // Zeitlupe automatisch erkannt -> nachfragen (Korrektur über die Auswahl „Zeitlupe“).
  // Bei mehreren möglichen Faktoren (pending) fragt die App gesondert mit Auswahlknöpfen.
  if (timeScale.source === "auto" && timeScale.factor > 1 && !timeScale.pending) {
    w.push({
      level: timeScale.uncertain ? "warn" : "info",
      text: `Zeitlupe erkannt (ca. ${timeScale.factor}×), Trittfrequenz dann ca. ${Math.round(timeScale.realRpm)} U/min. Stimmt das? ` +
        (timeScale.uncertain ? "Der Faktor ist unsicher – bitte " : "Falls nicht, ") + "unten bei „Zeitlupe“ korrigieren.",
    });
  }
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
