// Frame-für-Frame-Analyse eines Videos und Aufbereitung der Punkte
// (Seitenerkennung, Qualitätsfilter, Lücken füllen, Glättung).
import { KEYPOINT_NAMES, SIDES } from "./pose.js";
import { createCameraMotionTracker } from "./camera.js";
import {
  removeOutliers, fillGaps, smoothSeries, medianDistance, countValid,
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

  for (let i = 0; i < total; i++) {
    if (hooks.isCancelled?.()) return null;
    const t = (i + 0.5) / fps; // Mitte des Zeitfensters, vermeidet Grenzfälle
    await seekTo(video, t);
    const pose = detector.detect(video, t * 1000);
    times.push(t);
    raw.push(pose);
    if (i % config.camera.everyNthFrame === 0) camera.addFrame(video, pose);
    hooks.onFrame?.(pose);
    hooks.onProgress?.(i + 1, total, performance.now() - start);
  }

  return {
    fps,
    times,
    raw,
    duration,
    truncated: video.duration > maxSeconds,
    width: video.videoWidth,
    height: video.videoHeight,
    model: detector.info,
    camera: camera.result(),
  };
}

// Schritt 2: Rohdaten aufbereiten. sideOverride: "left" | "right" | null (= automatisch)
export function processAnalysis(analysis, config, sideOverride = null) {
  const a = config.analysis;
  const { raw, fps } = analysis;
  const n = raw.length;
  const framesWithPose = countValid(raw);

  // --- Seitenerkennung: der Kamera zugewandte Seite hat die höhere confidence ---
  const sideScore = {};
  for (const side of SIDES) {
    let sum = 0, cnt = 0;
    for (const pose of raw) {
      if (!pose) continue;
      for (const name of a.sidePoints) { sum += pose[side][name].confidence; cnt++; }
    }
    sideScore[side] = cnt ? sum / cnt : 0;
  }
  const autoSide = sideScore.left >= sideScore.right ? "left" : "right";
  const sideCertain = Math.abs(sideScore.left - sideScore.right) >= a.sideMinDiff;
  const side = sideOverride ?? autoSide;

  // --- Filter + Glättung für beide Seiten (die andere Seite brauchen wir später frontal) ---
  const halfWindow = Math.max(1, Math.round(a.outlierWindowSeconds * fps));
  const maxGap = Math.max(0, Math.round(a.maxGapSeconds * fps));
  const sides = {};
  const pointStats = {};

  for (const s of SIDES) {
    // Confidence-Filter: unsichere Punkte -> null
    const series = {};
    for (const name of KEYPOINT_NAMES) {
      series[name] = raw.map((pose) => {
        const p = pose?.[s][name];
        return p && p.confidence >= a.minConfidence ? { x: p.x, y: p.y } : null;
      });
    }
    // Oberschenkellänge in px als Maßstab für den Ausreißer-Filter
    const thigh = medianDistance(series.hip, series.knee);

    sides[s] = {};
    pointStats[s] = {};
    for (const name of KEYPOINT_NAMES) {
      let cur = series[name];
      let outliers = 0;
      if (thigh) {
        const r = removeOutliers(cur, halfWindow, a.outlierMaxDeviationRel * thigh);
        cur = r.series;
        outliers = r.removed;
      }
      const filled = fillGaps(cur, maxGap);
      const smooth = smoothSeries(filled.series, fps, a.smoothingCutoffHz);
      sides[s][name] = smooth;
      pointStats[s][name] = {
        confidentRate: countValid(series[name]) / n,
        outliers,
        interpolated: filled.filled,
        validRate: countValid(smooth) / n,
      };
    }
  }

  // Frames, in denen die Kernpunkte der gewählten Seite alle gültig sind
  let validFrames = 0;
  for (let i = 0; i < n; i++) {
    if (a.corePoints.every((name) => sides[side][name][i])) validFrames++;
  }

  const quality = {
    frames: n,
    framesWithPose,
    poseRate: n ? framesWithPose / n : 0,
    validFrames,
    validRate: n ? validFrames / n : 0,
    points: pointStats[side],
  };

  return {
    fps, side, autoSide, sideScore, sideCertain, sides, quality,
    warnings: buildWarnings(analysis, quality, sideCertain, sideOverride, a),
  };
}

function buildWarnings(analysis, quality, sideCertain, sideOverride, a) {
  const pct = (x) => `${Math.round(x * 100)} %`;
  const w = [];
  if (quality.validRate < a.warnValidRate) {
    w.push({ level: "warn", text: `Nur ${pct(quality.validRate)} der Frames sind brauchbar (Hüfte, Knie, Knöchel sicher erkannt). Licht, eng anliegende Kleidung und Bildausschnitt prüfen.` });
  }
  if (!sideCertain && !sideOverride) {
    w.push({ level: "warn", text: "Die zur Kamera zeigende Körperseite ist nicht eindeutig erkannt. Bitte unten prüfen und ggf. manuell wählen." });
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
