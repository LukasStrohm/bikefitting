// Bewertung der Metriken (Zielbereiche aus config.js) und Empfehlungen mit Evidenz-Label.
// Reihenfolge: Sattelhöhe -> Sattelversatz -> Reach/Drop; je Bereich höchstens eine Änderung.
import { AREAS, TARGETS, SIDE_METRICS } from "./config.js";

const num = (x, d = 0) =>
  x.toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d });
const deg = (x) => `${num(x, 1)}°`;
const rangeText = ([lo, hi]) => `${num(lo)}–${num(hi)}°`;

// Zielbereich einer Metrik für die aktuellen Eingaben (z. B. Sattelhöhe je nach Intensität)
export function targetRange(key, inputs) {
  const t = TARGETS[key];
  return t.by ? t.ranges[inputs[t.by]] : t.range;
}

// Abweichung vom Bereich (negativ = darunter, 0 = im Bereich) und Stufe:
//   "in" = im Bereich, "near" = knapp daneben (≤ Unsicherheit), "off" = deutlich daneben
export function rate(value, [lo, hi], uncertainty) {
  if (value == null) return { level: "none", deviation: null };
  const deviation = value < lo ? value - lo : value > hi ? value - hi : 0;
  const level = deviation === 0 ? "in" : Math.abs(deviation) <= uncertainty ? "near" : "off";
  return { level, deviation };
}

// Abstand Hüfte–Knöchel bei Kniebeugung flexDeg (Kosinussatz). T, S = Ober-/Unterschenkel
export function hipAnkleDistance(T, S, flexDeg) {
  const knee = ((180 - flexDeg) * Math.PI) / 180;   // Winkel am Knie
  return Math.sqrt(T * T + S * S - 2 * T * S * Math.cos(knee));
}

// Nötige Änderung der Sattelhöhe in mm, damit die Kniebeugung am UT targetDeg wird.
// Näherung: Sattel und Hüfte bewegen sich gleich weit entlang der Linie Hüfte–Knöchel,
// Sprunggelenkhaltung bleibt gleich. Positiv = Sattel höher.
export function saddleHeightChange(nowDeg, targetDeg, segments, pxPerMm, cfg) {
  const { thighPx: T, shankPx: S } = segments ?? {};
  if (!T || !S || !pxPerMm) return null;
  const d = (f) => hipAnkleDistance(T, S, f) / pxPerMm;     // in mm
  const totalMm = d(targetDeg) - d(nowDeg);
  // Unsicherheit: Ist-Wert ± Messunsicherheit (halbe Spanne)
  const u = cfg.uncertaintyDeg;
  const uncertaintyMm = Math.abs(d(nowDeg - u) - d(nowDeg + u)) / 2;
  const stepMm = Math.sign(totalMm) * Math.min(Math.abs(totalMm), cfg.maxStepMm);
  return { totalMm, stepMm, uncertaintyMm, targetDeg };
}

// Bewertung aller Metriken mit Zielbereich.
// metrics: Ergebnis von computeSideMetrics; inputs: {crankLengthMm, goal, intensity}
export function assess(metrics, inputs, config) {
  const cfg = config.assessment;
  const evaluations = {};
  for (const key of Object.keys(TARGETS)) {
    const def = SIDE_METRICS.find((m) => m.key === key);
    const v = metrics.values[key];
    const range = targetRange(key, inputs);
    evaluations[key] = {
      key, label: def.label, unit: def.unit, evidence: def.evidence,
      value: v.median, iqr: v.iqr, n: v.n,
      // "manual" = aus manuell markierten Standbildern (n = Frames), sonst Modell (n = Zyklen)
      valueSource: v.source ?? "model", modelValue: v.model?.median ?? null,
      range, source: TARGETS[key].source, note: TARGETS[key].note,
      uncertainty: cfg.uncertaintyDeg,
      ...rate(v.median, range, cfg.uncertaintyDeg),
    };
  }

  // Zu wenige Zyklen: nur bewerten, keine Empfehlung
  const minCycles = config.cycles.minCycles;
  const blocked = metrics.cycles.length < minCycles
    ? `Nur ${metrics.cycles.length} Tret-Zyklen ausgewertet (mind. ${minCycles} nötig) – deshalb keine Empfehlungen. Bitte neu aufnehmen.`
    : null;

  let actionGiven = false;   // „Jetzt ändern“ nur für den ersten Bereich mit deutlicher Abweichung
  const items = AREAS.map((area) => {
    const key = Object.keys(TARGETS).find((k) => TARGETS[k].area === area.key);
    const ev = evaluations[key];
    const item = { area: area.key, areaLabel: area.label, key, evaluation: ev,
      status: null, action: null, details: [], mm: null, optional: false };
    if (ev.level === "none") { item.status = "unmeasurable"; return item; }
    if (ev.level === "in") { item.status = "ok"; return item; }
    if (ev.level === "near") { item.status = "okUncertain"; return item; }
    if (blocked) { item.status = "blocked"; return item; }
    BUILDERS[area.key](item, ev, metrics, inputs, config);
    item.status = actionGiven ? "later" : "now";
    actionGiven = true;
    return item;
  });

  return { evaluations, items, blocked, inputs: { ...inputs } };
}

// Texte je Bereich (nur bei deutlicher Abweichung)
const BUILDERS = {
  saddleHeight(item, ev, metrics, inputs, config) {
    const cfg = config.assessment;
    const [lo, hi] = ev.range;
    const tooHigh = ev.deviation < 0;   // zu wenig Kniebeugung = Bein zu gestreckt = Sattel zu hoch
    const word = tooHigh ? "tiefer" : "höher";
    item.details.push(
      `Kniebeugung am UT ${deg(ev.value)} liegt ${deg(Math.abs(ev.deviation))} ${tooHigh ? "unter" : "über"} ` +
      `dem Zielbereich ${rangeText(ev.range)} (${tooHigh ? "Bein zu gestreckt" : "Bein zu stark gebeugt"}).`);
    const mm = saddleHeightChange(ev.value, (lo + hi) / 2, metrics.segments, metrics.scale.pxPerMm, cfg);
    item.mm = mm;
    if (mm) {
      item.action = `Sattel ${num(Math.abs(mm.stepMm))} mm ${word} (erster Schritt)`;
      item.details.push(
        `Gesamtänderung bis zur Bereichsmitte (${deg(mm.targetDeg)}): ca. ${num(Math.abs(mm.totalMm))} mm ${word}, ` +
        `Unsicherheit ± ${num(mm.uncertaintyMm)} mm (aus ± ${num(cfg.uncertaintyDeg)}°).`,
        `Höchstens ${num(cfg.maxStepMm)} mm pro Schritt, danach neu messen.`,
        `Näherung: Kosinussatz mit gemessener Ober-/Unterschenkellänge, Maßstab über die Kurbellänge ` +
        `(${num(metrics.scale.crankLengthMm, 1)} mm); Sprunggelenkhaltung als gleichbleibend angenommen.`);
    } else {
      item.action = `Sattel etwas ${word} (höchstens ${num(cfg.maxStepMm)} mm), danach neu messen`;
      item.details.push("Änderung in mm nicht berechenbar (Maßstab oder Beinlängen fehlen).");
    }
    const foot = metrics.values.footAngleUT?.median;
    if (foot != null && foot > cfg.footExtensionWarnDeg) {
      item.details.push(
        `Achtung: Fuß am UT stark gestreckt (Fußwinkel ${deg(foot)}). Der Kniewinkel hängt dann stark ` +
        "von der Fußhaltung ab – die mm-Angabe ist unsicherer (🟠 Faustregel).");
    }
  },

  saddleSetback(item, ev, metrics, inputs, config) {
    const cfg = config.assessment;
    const closed = ev.deviation < 0;
    item.action = `Sattel ca. ${num(cfg.ruleStepMm)} mm nach ${closed ? "vorne" : "hinten"}`;
    item.details.push(
      `Hüftwinkel am OT ${deg(ev.value)} ist ${closed ? "enger" : "offener"} als der Richtwert ${rangeText(ev.range)}.`,
      "Sattel weiter vorne senkt die effektive Sattelhöhe, weiter hinten erhöht sie – danach Sattelhöhe neu prüfen.");
    if (closed) {
      item.details.push("Ein enger Hüftwinkel kann auch von einem zu tiefen Sattel oder einem zu tiefen bzw. weiten Lenker kommen.");
    }
  },

  reachDrop(item, ev, metrics, inputs, config) {
    // Nur als Option formulieren: Faustregel, stark abhängig von Vorliebe und Beweglichkeit
    const cfg = config.assessment;
    const goalLabel = config.inputs.goal.options[inputs.goal];
    item.optional = true;
    const step = `ca. ${num(cfg.ruleStepMm)} mm`;
    const flat = ev.deviation < 0;
    const comfort = inputs.goal === "comfort";
    if (flat) {
      item.action = comfort
        ? `Haltung eher sportlich. Wenn du es komfortabler willst: Lenker etwas höher oder näher (${step}).`
        : `Haltung sehr flach. Wenn es unbequem ist: Lenker etwas höher oder näher (${step}).`;
    } else {
      item.action = comfort
        ? `Haltung sehr aufrecht. Wenn du es etwas sportlicher magst: Lenker etwas tiefer oder weiter weg (${step}).`
        : `Haltung eher aufrecht. Wenn du es sportlicher willst: Lenker etwas tiefer oder weiter weg (${step}).`;
    }
    item.details.push(
      `Rückenwinkel ${deg(ev.value)}, Richtwert für „${goalLabel}“: ${rangeText(ev.range)}.`,
      "Keine Anweisung, nur eine Option: Die passende Haltung hängt stark von Vorliebe und Beweglichkeit ab.");
  },
};
