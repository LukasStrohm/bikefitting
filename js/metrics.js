// Winkel, Tret-Zyklen und Metriken aus den aufbereiteten Punkten (nur kameranahe Seite)
import { summarize } from "./filter.js";

// Winkel an Punkt b zwischen den Strecken b->a und b->c, in Grad (0..180)
export function angleDeg(a, b, c) {
  const v1x = a.x - b.x, v1y = a.y - b.y;
  const v2x = c.x - b.x, v2y = c.y - b.y;
  const cos = (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y));
  return (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
}

// Tret-Zyklen über die Bahn des Knöchels.
// Phase = Winkel des Knöchels um den Mittelpunkt seiner Bahn:
//   0 = vorne (3 Uhr), π/2 = unten (UT), π = hinten (9 Uhr), 3π/2 = oben (OT).
// Beim Treten nimmt die Phase stetig zu. Ein Zyklus läuft von 9 Uhr bis 9 Uhr,
// dadurch liegen OT, 3 Uhr und UT immer mitten im Zyklus.
// facing: "left" | "right" = Fahrtrichtung im Bild
export function detectCycles(points, facing, fps, cfg) {
  const ankle = points.ankle;
  const dir = facing === "left" ? -1 : 1;          // +1: vorne = größeres x
  const valid = ankle.filter(Boolean);
  if (valid.length < fps) return [];

  // Mittelpunkt der Bahn (Median ist robust gegen einzelne Ausreißer)
  const sortedX = valid.map((p) => p.x).sort((a, b) => a - b);
  const sortedY = valid.map((p) => p.y).sort((a, b) => a - b);
  const cx = sortedX[Math.floor(sortedX.length / 2)];
  const cy = sortedY[Math.floor(sortedY.length / 2)];

  const cycles = [];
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
      // 9 Uhr vorwärts überschritten -> vorherigen Zyklus abschließen
      if (lastStart != null) {
        const c = makeCycle(points, lastStart, i, dir, fps, cfg);
        if (c) cycles.push(c);
      }
      maxTurn = turn;
      lastStart = i;
    }
  }
  return cycles;
}

// Zyklus von Frame start bis end (exklusiv) auswerten; null, wenn unplausibel
function makeCycle(points, start, end, dir, fps, cfg) {
  const duration = (end - start) / fps;
  const rpm = 60 / duration;
  if (rpm < cfg.minRpm || rpm > cfg.maxRpm) return null;

  let ut = start, ot = start, front = start;
  for (let i = start; i < end; i++) {
    const a = points.ankle[i];
    if (a.y > points.ankle[ut].y) ut = i;                 // am tiefsten (y nach unten)
    if (a.y < points.ankle[ot].y) ot = i;                 // am höchsten
    if (a.x * dir > points.ankle[front].x * dir) front = i; // am weitesten vorne
  }
  return { start, end, ut, ot, front, duration, rpm };
}

// Kniebeugung = 180° − Winkel(Hüfte, Knie, Knöchel); 0° = gestrecktes Bein
export function kneeFlexion(points, i) {
  const h = points.hip[i], k = points.knee[i], a = points.ankle[i];
  if (!h || !k || !a) return null;
  return 180 - angleDeg(h, k, a);
}

// Metriken einer Seitenansicht (wird in Meilenstein 3 erweitert)
export function computeSideMetrics(processed, config) {
  const cycles = detectCycles(processed.points, processed.facing, processed.fps, config.cycles);
  const kneeAtUT = cycles
    .map((c) => kneeFlexion(processed.points, c.ut))
    .filter((v) => v != null);
  const warnings = [];
  if (cycles.length < config.cycles.minCycles) {
    warnings.push({ level: "warn", text: `Nur ${cycles.length} vollständige Tret-Zyklen erkannt (mind. ${config.cycles.minCycles} empfohlen). Länger und gleichmäßig treten, Fuß/Knöchel gut sichtbar.` });
  }
  return {
    cycles,
    cadence: summarize(cycles.map((c) => c.rpm)),
    kneeFlexionUT: summarize(kneeAtUT),
    warnings,
  };
}
