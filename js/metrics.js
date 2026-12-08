// Winkel, Tret-Zyklen und Metriken aus den aufbereiteten Punkten (nur kameranahe Seite)
import { summarize, median } from "./filter.js";
import { SIDE_METRICS } from "./config.js";

// Winkel an Punkt b zwischen den Strecken b->a und b->c, in Grad (0..180)
export function angleDeg(a, b, c) {
  const v1x = a.x - b.x, v1y = a.y - b.y;
  const v2x = c.x - b.x, v2y = c.y - b.y;
  const cos = (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y));
  return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
}

// Alle Kurbelumdrehungen über die Bahn des Knöchels – OHNE Plausibilitätsprüfung.
// Phase = Winkel des Knöchels um den Mittelpunkt seiner Bahn:
//   0 = vorne (3 Uhr), π/2 = unten (UT), π = hinten (9 Uhr), 3π/2 = oben (OT).
// Beim Treten nimmt die Phase stetig zu. Eine Umdrehung läuft von 9 Uhr bis 9 Uhr,
// dadurch liegen OT, 3 Uhr und UT immer mitten darin.
// Ergebnis: [{start, end}] in Frames (end = Start der nächsten, exklusiv)
export function findRevolutions(ankle, facing) {
  const dir = facing === "left" ? -1 : 1;          // +1: vorne = größeres x
  const valid = ankle.filter(Boolean);
  if (valid.length < 10) return [];

  // Mittelpunkt der Bahn (Median ist robust gegen einzelne Ausreißer)
  const cx = median(valid.map((p) => p.x));
  const cy = median(valid.map((p) => p.y));

  const revs = [];
  let prevPhase = null;
  let maxTurn = -Infinity;   // höchste bisher erreichte Umdrehung (gegen Zittern an der Grenze)
  let lastStart = null;      // Frame des letzten 9-Uhr-Durchgangs

  for (let i = 0; i < ankle.length; i++) {
    const p = ankle[i];
    if (!p) { prevPhase = null; lastStart = null; maxTurn = -Infinity; continue; } // Lücke: neu anfangen
    // y zeigt im Bild nach unten -> unten = positive Phase
    let phase = Math.atan2(p.y - cy, (p.x - cx) * dir);
    if (prevPhase != null) {
      // "Auspacken": Phase stetig fortführen statt bei ±π zu springen
      while (phase - prevPhase > Math.PI) phase -= 2 * Math.PI;
      while (phase - prevPhase < -Math.PI) phase += 2 * Math.PI;
    }
    prevPhase = phase;

    // Wie oft wurde 9 Uhr (π + k·2π) schon überschritten?
    const turn = Math.floor((phase - Math.PI) / (2 * Math.PI));
    if (maxTurn === -Infinity) {
      maxTurn = turn;            // erster Frame nach Start/Lücke: noch kein Durchgang
    } else if (turn > maxTurn) {
      // 9 Uhr vorwärts überschritten -> vorherige Umdrehung abschließen
      if (lastStart != null) revs.push({ start: lastStart, end: i });
      maxTurn = turn;
      lastStart = i;
    }
  }
  return revs;
}

// Tempo jeder Umdrehung einordnen. Referenz = vorherrschende Dauer: der Median über
// alle FRAMES (nicht Umdrehungen), damit lange Zeitlupen-Umdrehungen zählen wie ihr Anteil am Video.
// tempo: "uniform" | "faster" | "slower" (Abweichung um mehr als den Faktor ratio)
//        | "transition" (grenzt direkt an eine schnellere Umdrehung: enthält vermutlich den
//          Wechsel Normaltempo <-> Zeitlupe und ist dann nur teilweise gestreckt)
export function classifyTempo(revs, ratio) {
  if (revs.length === 0) return { refFrames: null, revs: [] };
  const durations = revs.map((r) => r.end - r.start).sort((a, b) => a - b);
  const total = durations.reduce((s, d) => s + d, 0);
  let acc = 0;
  let refFrames = durations[durations.length - 1];
  for (const d of durations) {
    acc += d;
    if (acc >= total / 2) { refFrames = d; break; }
  }
  const out = revs.map((r) => {
    const d = r.end - r.start;
    const tempo = d < refFrames / ratio ? "faster" : d > refFrames * ratio ? "slower" : "uniform";
    return { ...r, tempo };
  });
  // Nachbarn einer schnelleren Umdrehung (lückenlos anschließend) sind Übergänge
  for (let k = 0; k < out.length; k++) {
    if (out[k].tempo !== "uniform") continue;
    const prev = out[k - 1], next = out[k + 1];
    const touchesFaster =
      (prev && prev.tempo === "faster" && prev.end === out[k].start) ||
      (next && next.tempo === "faster" && next.start === out[k].end);
    if (touchesFaster) out[k].tempo = "transition";
  }
  return { refFrames, revs: out };
}

// Trittfrequenz in VIDEOzeit schätzen (ohne feste Grenzen), aus den gleichmäßigen Umdrehungen
export function estimateTempo(ankle, facing, videoFps, cfg) {
  const { revs } = classifyTempo(findRevolutions(ankle, facing), cfg.speedChangeRatio);
  const uniform = revs.filter((r) => r.tempo === "uniform");
  if (uniform.length < cfg.minRevolutions) return { apparentRpm: null, revolutions: revs.length };
  const frames = median(uniform.map((r) => r.end - r.start));
  return { apparentRpm: 60 / (frames / videoFps), revolutions: revs.length };
}

// Tret-Zyklen mit Bewertung. fps = ECHTE Frames pro Sekunde (Videorate × Zeitlupenfaktor).
// Liefert alle Umdrehungen (für die Diagnose) und die akzeptierten Zyklen.
export function detectCycles(points, facing, fps, cyclesCfg, tempoCfg, slowFactor = 1) {
  const dir = facing === "left" ? -1 : 1;
  const { revs } = classifyTempo(findRevolutions(points.ankle, facing), tempoCfg.speedChangeRatio);

  const revolutions = revs.map((r) => {
    const duration = (r.end - r.start) / fps;
    const rpm = 60 / duration;
    let reason = null;
    if (r.tempo === "faster") {
      reason = slowFactor > 1
        ? "deutlich schneller als der Rest (Normaltempo-Abschnitt der Zeitlupe?)"
        : "Trittfrequenz deutlich höher als im Rest des Videos";
    } else if (r.tempo === "transition") {
      reason = slowFactor > 1
        ? "Übergang zwischen Normaltempo und Zeitlupe"
        : "direkt neben einem Abschnitt mit deutlich anderem Tempo";
    } else if (r.tempo === "slower") {
      reason = "deutlich langsamer als der Rest (Treten unterbrochen?)";
    } else if (rpm < cyclesCfg.minRpm) {
      reason = `Trittfrequenz ${Math.round(rpm)} U/min < ${cyclesCfg.minRpm}`;
    } else if (rpm > cyclesCfg.maxRpm) {
      reason = `Trittfrequenz ${Math.round(rpm)} U/min > ${cyclesCfg.maxRpm}`;
    }
    return { ...r, ...extremes(points, r, dir), duration, rpm, accepted: !reason, reason };
  });
  return { cycles: revolutions.filter((c) => c.accepted), revolutions };
}

// UT (am tiefsten), OT (am höchsten), 3 Uhr (am weitesten vorne) innerhalb einer Umdrehung
function extremes(points, r, dir) {
  const a = points.ankle;
  let ut = r.start, ot = r.start, front = r.start;
  for (let i = r.start; i < r.end; i++) {
    if (a[i].y > a[ut].y) ut = i;                    // y zeigt nach unten
    if (a[i].y < a[ot].y) ot = i;
    if (a[i].x * dir > a[front].x * dir) front = i;
  }
  return { ut, ot, front };
}

// Kniebeugung = 180° − Winkel(Hüfte, Knie, Knöchel); 0° = gestrecktes Bein
export function kneeFlexion(points, i) {
  const h = points.hip[i], k = points.knee[i], a = points.ankle[i];
  if (!h || !k || !a) return null;
  return 180 - angleDeg(h, k, a);
}

// Neigung der Strecke a->b zur Waagerechten, in Grad. dir = +1, wenn „vorne“ größeres x ist.
// Positiv = b liegt höher als a (y zeigt im Bild nach unten). Dadurch gleiche Werte für
// beide Fahrtrichtungen.
export function inclineDeg(a, b, dir) {
  return (Math.atan2(a.y - b.y, (b.x - a.x) * dir) * 180) / Math.PI;
}

// Maßstab px pro mm: Radius der Knöchel-Bahn ≈ Kurbellänge (Näherung).
// Radius je Zyklus = mittlerer Abstand der Knöchel-Punkte vom Mittelpunkt der Bahn
// (robuster als Breite/Höhe, die bei wenigen Bildern pro Umdrehung zu klein ausfallen),
// dann Median über die Zyklen.
function pxPerMm(ankle, cycles, crankLengthMm) {
  const r = cycles.map((c) => {
    const pts = ankle.slice(c.start, c.end);
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    return pts.reduce((s, p) => s + Math.hypot(p.x - cx, p.y - cy), 0) / pts.length;
  });
  const m = median(r);
  return m ? m / crankLengthMm : null;
}

// Ober- und Unterschenkellänge in px: Median der Abstände Hüfte–Knie und Knie–Knöchel
// über alle Frames der ausgewerteten Zyklen (Modellpunkte, nicht anatomische Landmarken)
function segmentLengths(P, cycles) {
  const thigh = [], shank = [];
  for (const c of cycles) {
    for (let i = c.start; i < c.end; i++) {
      const h = P.hip[i], k = P.knee[i], a = P.ankle[i];
      if (h && k) thigh.push(Math.hypot(h.x - k.x, h.y - k.y));
      if (k && a) shank.push(Math.hypot(k.x - a.x, k.y - a.y));
    }
  }
  return { thighPx: median(thigh), shankPx: median(shank) };
}

// Lage eines Extremwerts zwischen zwei Frames: Parabel durch drei Nachbarwerte.
// Ergebnis: Versatz in Frames relativ zum mittleren Wert (−0,5 … +0,5)
function peakOffset(v0, v1, v2) {
  const den = v0 - 2 * v1 + v2;
  return den ? Math.max(-0.5, Math.min(0.5, (0.5 * (v0 - v2)) / den)) : 0;
}

// Wert fn(i) am genauen Zeitpunkt eines Extrems (UT: Knöchel am tiefsten, 3 Uhr: am weitesten
// vorne), zwischen Frames interpoliert. f = Frame mit dem größten key(i).
// Grund: Bei 30 fps und 90 U/min dreht die Kurbel 18° pro Frame. Der beste Frame liegt dann
// bis zu 9° neben dem echten UT, und z. B. die Kniebeugung ändert sich dort um mehrere Grad.
function atPeak(c, f, key, fn) {
  if (f - 1 < c.start || f + 1 >= c.end) return fn(f);
  const d = peakOffset(key(f - 1), key(f), key(f + 1));
  const g = d < 0 ? f - 1 : f + 1;
  const a = fn(f), b = fn(g);
  return a == null || b == null ? a : a + Math.abs(d) * (b - a);
}

// Alle Metriken EINES Zyklus. null = in diesem Zyklus nicht messbar (Punkte fehlen).
function cycleValues(P, c, dir, scale, minCoverage) {
  const has = (i, ...names) => names.every((n) => P[n][i]);
  // Wert für jeden Frame des Zyklus; nur verwenden, wenn genug Frames gültig sind
  const over = (names, fn) => {
    const v = [];
    for (let i = c.start; i < c.end; i++) if (has(i, ...names)) v.push(fn(i));
    return v.length >= minCoverage * (c.end - c.start) ? v : null;
  };
  const hip = over(["shoulder", "hip", "knee"], (i) => angleDeg(P.shoulder[i], P.hip[i], P.knee[i]));
  const back = over(["hip", "shoulder"], (i) => inclineDeg(P.hip[i], P.shoulder[i], dir));
  const shoulder = over(["hip", "shoulder", "elbow"], (i) => angleDeg(P.hip[i], P.shoulder[i], P.elbow[i]));
  const elbow = over(["shoulder", "elbow", "wrist"], (i) => angleDeg(P.shoulder[i], P.elbow[i], P.wrist[i]));
  const ankle = over(["knee", "ankle", "toe"], (i) => angleDeg(P.knee[i], P.ankle[i], P.toe[i]));
  const ankleMin = ankle && Math.min(...ankle), ankleMax = ankle && Math.max(...ankle);
  const atUT = (fn) => atPeak(c, c.ut, (i) => P.ankle[i].y, fn);          // y nach unten: max = tiefster
  const atFront = (fn) => atPeak(c, c.front, (i) => P.ankle[i].x * dir, fn);
  return {
    kneeFlexionUT: atUT((i) => kneeFlexion(P, i)),
    hipAngleOT: hip && Math.min(...hip),            // geschlossenster Wert (um den OT)
    backAngle: back && median(back),
    shoulderAngle: shoulder && median(shoulder),
    elbowAngle: elbow && median(elbow),
    ankleMin,
    ankleMax,
    ankleRange: ankle && ankleMax - ankleMin,
    // positiv = Fußspitze tiefer als Ferse -> Neigung Ferse->Fußspitze mit umgekehrtem Vorzeichen
    footAngleUT: atUT((i) => (has(i, "heel", "toe") ? -inclineDeg(P.heel[i], P.toe[i], dir) : null)),
    // waagerechter Abstand bei 3 Uhr, positiv = Knie weiter vorne als der Knöchel
    kneeOverAnkle: scale
      ? atFront((i) => (has(i, "knee") ? ((P.knee[i].x - P.ankle[i].x) * dir) / scale : null))
      : null,
  };
}

// Metriken einer Seitenansicht. opts.crankLengthMm: Kurbellänge (sonst Standard aus config)
export function computeSideMetrics(processed, config, opts = {}) {
  const factor = processed.timeScale.factor;
  const P = processed.points;
  const dir = processed.facing === "left" ? -1 : 1;
  const { cycles, revolutions } = detectCycles(
    P, processed.facing, processed.fps, config.cycles, config.slowMotion, factor);

  const crankLengthMm = opts.crankLengthMm ?? config.metrics.crankLengthDefaultMm;
  const scale = pxPerMm(P.ankle, cycles, crankLengthMm);
  for (const c of cycles) c.values = cycleValues(P, c, dir, scale, config.metrics.minCycleCoverage);
  const segments = segmentLengths(P, cycles);

  // Median + IQR je Metrik über die Zyklen, in denen sie messbar war
  const values = {};
  for (const { key } of SIDE_METRICS) {
    values[key] = summarize(cycles.map((c) => c.values[key]).filter((v) => v != null));
  }
  // Kniebeugung für jeden Frame (Diagramm)
  const kneeSeries = P.knee.map((_, i) => kneeFlexion(P, i));

  const warnings = [];
  const vt = (frame) => (frame / processed.videoFps).toFixed(1).replace(".", ",");
  const changed = revolutions.filter((r) => r.tempo === "faster" || r.tempo === "transition");
  const slower = revolutions.filter((r) => r.tempo === "slower");
  const uniform = revolutions.filter((r) => r.tempo === "uniform");
  if (changed.length && uniform.length) {
    const from = uniform[0].start, to = uniform[uniform.length - 1].end;
    warnings.push({ level: "info", text: `Das Tempo im Video ändert sich (z. B. Zeitlupe mit Normaltempo am Anfang/Ende). Ausgewertet wird nur der gleichmäßige Teil (${vt(from)}–${vt(to)} s Videozeit); ${changed.length} Umdrehung(en) im anderen Tempo oder im Übergang ausgelassen.` });
  }
  if (slower.length) {
    warnings.push({ level: "info", text: `${slower.length} Umdrehung(en) deutlich langsamer als der Rest (Treten unterbrochen?) – nicht ausgewertet. Details unter „Diagnose“.` });
  }
  if (cycles.length < config.cycles.minCycles) {
    warnings.push({ level: "warn", text: `Nur ${cycles.length} vollständige Tret-Zyklen ausgewertet (mind. ${config.cycles.minCycles} empfohlen). Länger und gleichmäßig treten, Fuß/Knöchel gut sichtbar. Gründe unter „Diagnose“.` });
  }
  return {
    cycles,            // akzeptierte Zyklen, je Zyklus c.values = Einzelwerte
    revolutions,       // alle Umdrehungen inkl. verworfener (mit Grund) – für die Diagnose
    cadence: summarize(cycles.map((c) => c.rpm)),
    values,            // je Metrik {n, median, q1, q3, iqr}
    kneeSeries,        // Kniebeugung je Frame (null = nicht messbar)
    scale: { pxPerMm: scale, crankLengthMm, crankSource: opts.crankLengthMm ? "input" : "default" },
    segments,          // Ober-/Unterschenkellänge in px (für die Sattelhöhe in mm)
    warnings,
  };
}
