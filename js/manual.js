// Manuelle Korrektur (reine Rechnung, keine Oberfläche):
// Standbilder wählen, Winkel aus gesetzten Punkten, Vergleich mit den Modellen,
// Wiederholbarkeit, manuelle Werte für die Bewertung.
//
// Punkte: {name: {x, y} | null} in Pixeln des Videos (wie die Modellpunkte); null = nicht sichtbar.
// Markierung eines Frames: { first: Punkte, repeat: Punkte | null } (repeat = zweite, blinde Markierung)
import { angleDeg, inclineDeg } from "./metrics.js";
import { median, summarize } from "./filter.js";
import { MANUAL_ANGLES } from "./config.js";

// Rechenvorschrift je Winkel – identisch zu metrics.js. dir = +1, wenn vorne = größeres x
const ANGLE_FN = {
  kneeFlexion: (p) => 180 - angleDeg(p.hip, p.knee, p.ankle),
  hipAngle: (p) => angleDeg(p.shoulder, p.hip, p.knee),
  backAngle: (p, dir) => inclineDeg(p.hip, p.shoulder, dir),
  shoulderAngle: (p) => angleDeg(p.hip, p.shoulder, p.elbow),
  elbowAngle: (p) => angleDeg(p.shoulder, p.elbow, p.wrist),
  ankleAngle: (p) => angleDeg(p.knee, p.ankle, p.toe),
  footAngle: (p, dir) => -inclineDeg(p.heel, p.toe, dir),   // positiv = Fußspitze tiefer als Ferse
};

// Alle Winkel eines Frames; null, wenn ein nötiger Punkt fehlt
export function frameAngles(pts, dir) {
  const out = {};
  for (const def of MANUAL_ANGLES) {
    out[def.key] = pts && def.points.every((n) => pts[n]) ? ANGLE_FN[def.key](pts, dir) : null;
  }
  return out;
}

// Frame-Index eines Laufs zur Videozeit t (Frames liegen bei (i + 0,5) / fps)
export function frameAtTime(run, t) {
  return Math.min(run.raw.length - 1, Math.max(0, Math.round(t * run.fps - 0.5)));
}

// Punkte eines aufbereiteten Laufs in Frame i (nur kameranah, gefiltert)
export function pointsAt(processed, i) {
  const out = {};
  for (const name of Object.keys(processed.points)) out[name] = processed.points[name][i] ?? null;
  return out;
}

// Standbilder festlegen: n Zyklen gleichmäßig verteilt, je Zyklus
//   UT = Frame mit dem Knöchel am tiefsten (c.ut),
//   OT = Frame mit dem engsten Hüftwinkel (wie die Metrik „Hüftwinkel am OT“).
// offsets: Unterschied des Modells zwischen dem Frame und dem zwischen Frames interpolierten UT
// (metrics.js). Wird später auf den manuellen Wert addiert, weil der genaue UT meist zwischen
// zwei Frames liegt. Alles aus dem gerade aktiven Lauf – danach fest.
export function selectFrames(processed, metrics, n) {
  const P = processed.points;
  const cycles = metrics.cycles;
  const N = cycles.length;
  if (!N) return [];
  const count = Math.min(n, N);
  const picks = [...new Set(Array.from({ length: count }, (_, k) => Math.floor(((k + 0.5) * N) / count)))];
  const dir = processed.facing === "left" ? -1 : 1;
  const time = (i) => (i + 0.5) / processed.videoFps;
  const ut = [], ot = [];
  for (const ci of picks) {
    const c = cycles[ci];
    const at = frameAngles(pointsAt(processed, c.ut), dir);
    const off = (metric, key) =>
      c.values?.[metric] != null && at[key] != null ? c.values[metric] - at[key] : 0;
    ut.push({
      id: `UT-${ci + 1}`, phase: "UT", cycle: ci + 1, frame: c.ut, videoTime: time(c.ut),
      offsets: { kneeFlexion: off("kneeFlexionUT", "kneeFlexion"), footAngle: off("footAngleUT", "footAngle") },
    });
    let best = null, bestAngle = Infinity;
    for (let i = c.start; i < c.end; i++) {
      if (!P.shoulder[i] || !P.hip[i] || !P.knee[i]) continue;
      const a = angleDeg(P.shoulder[i], P.hip[i], P.knee[i]);
      if (a < bestAngle) { bestAngle = a; best = i; }
    }
    if (best != null) {
      ot.push({ id: `OT-${ci + 1}`, phase: "OT", cycle: ci + 1, frame: best, videoTime: time(best), offsets: {} });
    }
  }
  return [...ut, ...ot];
}

// Winkel einer Markierung: erste, Wiederholung und kombiniert (Mittel beider, sonst die erste)
export function markAngles(mark, dir) {
  const first = frameAngles(mark?.first, dir);
  const repeat = mark?.repeat ? frameAngles(mark.repeat, dir) : null;
  const combined = {};
  for (const key of Object.keys(first)) {
    const a = first[key], b = repeat?.[key];
    combined[key] = a != null && b != null ? (a + b) / 2 : a;
  }
  return { first, repeat, combined };
}

// Abstand je Punkt zwischen zwei Punktmengen (px und mm); null, wo ein Punkt fehlt
export function pointDeviations(a, b, pxPerMm) {
  const out = {};
  for (const name of Object.keys(a ?? {})) {
    const p = a[name], q = b?.[name];
    if (!p || !q) { out[name] = null; continue; }
    const px = Math.hypot(p.x - q.x, p.y - q.y);
    out[name] = { px, mm: pxPerMm ? px / pxPerMm : null };
  }
  return out;
}

// Modell gegen Markierung an einem Frame: Winkel des Modells, Differenz (Modell − manuell), Punkte
export function compareFrame(manualAngles, manualPts, modelPts, dir, pxPerMm) {
  const angles = frameAngles(modelPts, dir);
  const diff = {};
  for (const key of Object.keys(angles)) {
    diff[key] = angles[key] != null && manualAngles[key] != null ? angles[key] - manualAngles[key] : null;
  }
  return { angles, diff, points: pointDeviations(manualPts, modelPts, pxPerMm) };
}

// Zusammenfassung über alle markierten Frames je Modell.
// entries: [{ phase, models: { label: compareFrame-Ergebnis } }]
// Winkel nur an den Standbildern, für die sie gelten (z. B. Kniebeugung nur am UT).
// bias = Median der Differenz mit Vorzeichen (systematische Verschiebung), mad = Median |Δ|
export function summarizeComparison(entries, labels) {
  const angles = {}, points = {};
  for (const def of MANUAL_ANGLES) {
    angles[def.key] = {};
    for (const label of labels) {
      const d = entries
        .filter((e) => def.phases.includes(e.phase))
        .map((e) => e.models[label]?.diff[def.key])
        .filter((v) => v != null);
      angles[def.key][label] = { n: d.length, bias: median(d), mad: median(d.map(Math.abs)) };
    }
  }
  const names = [...new Set(entries.flatMap((e) => labels.flatMap((l) => Object.keys(e.models[l]?.points ?? {}))))];
  for (const name of names) {
    points[name] = {};
    for (const label of labels) {
      const d = entries.map((e) => e.models[label]?.points[name]).filter(Boolean);
      points[name][label] = { n: d.length, px: median(d.map((x) => x.px)), mm: median(d.map((x) => x.mm).filter((x) => x != null)) };
    }
  }
  return { angles, points };
}

// Wiederholbarkeit: Abweichung zwischen erster und zweiter Markierung desselben Frames.
// entries: [{ phase, first, repeat }] (Punktmengen)
export function summarizeRepeatability(entries, dir, pxPerMm) {
  const pairs = entries.filter((e) => e.first && e.repeat);
  const angles = {}, points = {};
  for (const def of MANUAL_ANGLES) {
    const d = pairs
      .filter((e) => def.phases.includes(e.phase))
      .map((e) => {
        const a = frameAngles(e.first, dir)[def.key], b = frameAngles(e.repeat, dir)[def.key];
        return a != null && b != null ? b - a : null;
      })
      .filter((v) => v != null);
    angles[def.key] = { n: d.length, mad: median(d.map(Math.abs)), max: d.length ? Math.max(...d.map(Math.abs)) : null };
  }
  const devs = pairs.map((e) => pointDeviations(e.first, e.repeat, pxPerMm));
  for (const name of [...new Set(devs.flatMap((d) => Object.keys(d)))]) {
    const d = devs.map((x) => x[name]).filter(Boolean);
    points[name] = { n: d.length, px: median(d.map((x) => x.px)), mm: median(d.map((x) => x.mm).filter((x) => x != null)) };
  }
  return { frames: pairs.length, angles, points };
}

// Welches Modell liegt bei einem Winkel näher an der Markierung? Ehrlich: Ist der Unterschied
// der Modelle nicht größer als die Streuung beim manuellen Setzen, ist es nicht entscheidbar.
// status: "single" | "tooFew" | "noRepeat" | "undecided" | "closer"
export function judgeModels(summary, rep, key, labels, minFrames) {
  const s = labels.map((l) => ({ label: l, ...summary.angles[key][l] })).filter((x) => x.n > 0);
  if (s.length < 2) return { status: "single" };
  if (s.some((x) => x.n < minFrames)) return { status: "tooFew" };
  s.sort((a, b) => a.mad - b.mad);
  const diff = s[1].mad - s[0].mad;
  const r = rep.angles[key];
  if (!r || r.n === 0) return { status: "noRepeat", closer: s[0].label, diff };
  if (diff <= r.mad) return { status: "undecided", closer: s[0].label, diff, rep: r.mad };
  return { status: "closer", closer: s[0].label, diff, rep: r.mad };
}

// Manuelle Werte je Metrik: Median über die markierten Frames (Mittel aus erster und zweiter
// Markierung) plus Ausgleich zum genauen UT. applied = genug Frames (minFrames) -> bevorzugen.
export function manualMetricValues(frames, marks, dir, minFrames) {
  const out = {};
  for (const def of MANUAL_ANGLES) {
    if (!def.metric) continue;
    const values = [];
    for (const f of frames) {
      if (!def.phases.includes(f.phase) || !marks[f.id]?.first) continue;
      const v = markAngles(marks[f.id], dir).combined[def.key];
      if (v != null) values.push(v + (f.offsets?.[def.key] ?? 0));
    }
    out[def.metric] = { ...summarize(values), values, applied: values.length >= minFrames };
  }
  return out;
}

// Metriken mit den manuellen Werten (wo genug Frames markiert sind). Der Modellwert bleibt
// unter values[key].model erhalten. Das Original wird nicht verändert.
export function applyManual(metrics, manualValues) {
  const values = { ...metrics.values };
  const applied = [];
  for (const [key, v] of Object.entries(manualValues)) {
    if (!v.applied || !values[key]) continue;
    values[key] = { n: v.n, median: v.median, q1: v.q1, q3: v.q3, iqr: v.iqr, source: "manual", model: metrics.values[key] };
    applied.push(key);
  }
  return { ...metrics, values, manualApplied: applied };
}
