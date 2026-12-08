// Winkel, Tret-Zyklen und Metriken aus den aufbereiteten Punkten (nur kameranahe Seite)
import { summarize, median } from "./filter.js";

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

// Metriken einer Seitenansicht (wird in Meilenstein 3 erweitert)
export function computeSideMetrics(processed, config) {
  const factor = processed.timeScale.factor;
  const { cycles, revolutions } = detectCycles(
    processed.points, processed.facing, processed.fps, config.cycles, config.slowMotion, factor);
  const kneeAtUT = cycles
    .map((c) => kneeFlexion(processed.points, c.ut))
    .filter((v) => v != null);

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
    cycles,
    revolutions,       // alle Umdrehungen inkl. verworfener (mit Grund) – für die Diagnose
    cadence: summarize(cycles.map((c) => c.rpm)),
    kneeFlexionUT: summarize(kneeAtUT),
    warnings,
  };
}
