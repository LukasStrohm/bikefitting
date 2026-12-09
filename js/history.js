// Verlauf: zwei Fittings vergleichen (reine Rechnung, ohne Oberfläche).
// Eine Differenz zählt nur, wenn sie größer ist als die Schwelle = max(Untergrenze, Bootstrap-Unsicherheit).
// Einordnung bei Metriken mit Zielbereich: „toward“ (zum Zielbereich hin, grün), „away“ (weg, orange),
// „inRange“ (beide im Bereich, neutral), „noChange“ (kein messbarer Unterschied).
import { SIDE_METRICS, TARGETS } from "./config.js";
import { targetRange } from "./recommend.js";
import { median } from "./filter.js";

// Zufallszahlen mit festem Startwert (mulberry32) – damit der Bootstrap reproduzierbar ist
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Bootstrap: Unsicherheit der Differenz median(b) − median(a).
// Beide Wertelisten werden runs-mal mit Zurücklegen neu gezogen; Ergebnis = halbe Breite des
// confidence-Bereichs der Differenzen. Zu wenige Werte (< 2 je Seite) -> null.
export function bootstrapHalfWidth(a, b, { runs, seed, confidence }) {
  if (!a || !b || a.length < 2 || b.length < 2) return null;
  const rnd = seededRandom(seed);
  const draw = (xs) => {
    const s = new Array(xs.length);
    for (let k = 0; k < xs.length; k++) s[k] = xs[Math.floor(rnd() * xs.length)];
    return median(s);
  };
  const diffs = new Array(runs);
  for (let r = 0; r < runs; r++) diffs[r] = draw(b) - draw(a);
  diffs.sort((x, y) => x - y);
  const tail = (1 - confidence) / 2;
  const lo = diffs[Math.floor(tail * runs)];
  const hi = diffs[Math.ceil((1 - tail) * runs) - 1];
  return (hi - lo) / 2;
}

// Gespeicherte Fittings haben genau eine Seite
export const sideOf = (f) => (f.sideViews.left ? "left" : "right");
const sameBike = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
export const sameModel = (a, b) => a.model?.backend === b.model?.backend && a.model?.model === b.model?.model;

// Abstand zum Zielbereich (0 = im Bereich)
const distance = (v, [lo, hi]) => (v < lo ? lo - v : v > hi ? v - hi : 0);

// Zwei Fittings vergleichen. Reihenfolge egal: das ältere ist „damals“, das neuere „jetzt“.
// Ergebnis: { ok: false, reason } oder { ok: true, older, newer, sameModel, notes: [], rows: [...] }
export function compareFittings(x, y, cfg) {
  const [older, newer] = x.date <= y.date ? [x, y] : [y, x];
  const sideA = sideOf(older), sideB = sideOf(newer);
  if (sideA !== sideB) return { ok: false, reason: "Andere Körperseite – nur gleiche Seite ist vergleichbar." };
  if (!sameBike(older.bike, newer.bike)) {
    return { ok: false, reason: `Anderes Rad („${older.bike || "–"}“ / „${newer.bike || "–"}“) – nur gleiches Rad ist vergleichbar.` };
  }
  const model = sameModel(older, newer);
  const A = older.sideViews[sideA].metrics, B = newer.sideViews[sideB].metrics;
  const notes = [];
  if (!model) {
    notes.push({ level: "warn", text: `Unterschiedliches Pose-Modell (${older.model.model} / ${newer.model.model}): Differenzen können auch vom Modell kommen (full und heavy unterscheiden sich systematisch um ca. 3°). Deshalb keine farbige Wertung.` });
  }
  for (const by of ["goal", "intensity"]) {
    if (older.inputs?.[by] !== newer.inputs?.[by]) {
      notes.push({ level: "info", text: `${by === "goal" ? "Ziel" : "Intensität"} unterschiedlich – bewertet wird mit dem Zielbereich des neueren Fittings.` });
    }
  }

  const rows = SIDE_METRICS.map((def) => {
    const a = A[def.key], b = B[def.key];
    const row = { key: def.key, label: def.label, unit: def.unit, evidence: def.evidence, a, b };
    if (a?.median == null || b?.median == null) return { ...row, verdict: "missing" };
    const diff = b.median - a.median;
    const floor = def.unit === "mm" ? cfg.floorMm : cfg.floorDeg;
    const boot = bootstrapHalfWidth(a.values, b.values, { runs: cfg.bootstrapRuns, seed: cfg.bootstrapSeed, confidence: cfg.confidence });
    const threshold = Math.max(floor, boot ?? 0);
    const thresholdSource = boot == null ? "floorOnly" : boot > floor ? "bootstrap" : "floor";
    const sourceMismatch = (a.source ?? "model") !== (b.source ?? "model");
    const out = { ...row, diff, threshold, thresholdSource, bootstrap: boot, sourceMismatch };
    if (Math.abs(diff) <= threshold) return { ...out, verdict: "noChange" };
    if (!TARGETS[def.key] || !model) return { ...out, verdict: "changed" };
    const range = targetRange(def.key, newer.inputs);
    const dA = distance(a.median, range), dB = distance(b.median, range);
    const verdict = dA === 0 && dB === 0 ? "inRange" : dB < dA ? "toward" : dB > dA ? "away" : "changed";
    return { ...out, range, verdict };
  });
  if (rows.some((r) => r.thresholdSource === "floorOnly")) {
    notes.push({ level: "info", text: "Für mindestens eine Metrik fehlen die Einzelwerte je Zyklus (älteres Fitting) – dort gilt nur die Untergrenze als Schwelle." });
  }
  if (rows.some((r) => r.sourceMismatch)) {
    notes.push({ level: "info", text: "✋ Bei mindestens einer Metrik ist ein Wert manuell markiert, der andere vom Modell – die Bezugsgröße ist verschieden (Modelle weichen von der manuellen Markierung systematisch ab)." });
  }
  return { ok: true, older, newer, sameModel: model, notes, rows };
}
