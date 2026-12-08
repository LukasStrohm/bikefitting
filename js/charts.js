// Diagramme (Canvas). Diagnose: Höhe des kameranahen Knöchels über die Videozeit,
// mit Umdrehungsgrenzen, UT/OT und verworfenen Umdrehungen samt Grund.

// Farben: Status-Farben nur mit Form + Text (✓/✗), nie allein
const C = {
  line: "#1f6feb",          // Knöchel-Kurve
  ok: "#0aac23",            // ausgewertete Umdrehung
  rejected: "#f18a59",      // verworfene Umdrehung (kein Rot – Rot ist für Fehler)
  rejectedBand: "rgba(241, 138, 89, 0.10)",
  grid: "#e7e7e7",
  text: "#666666",
  textStrong: "#191919",
  surface: "#ffffff",
};
const M = { left: 64, right: 16, top: 28, bottom: 40 };  // Ränder in CSS-Pixeln

// data: { ankle: [{x, y} | null], videoFps, revolutions: [{start, end, ut, ot, accepted, reason, rpm}] }
// Gibt eine Funktion zurück, die das Diagramm neu zeichnet (z. B. bei Größenänderung).
export function createAnkleChart(canvas, tooltip, data) {
  const ctx = canvas.getContext("2d");
  let hover = null; // Frame unter dem Mauszeiger / Tastatur-Fokus

  const ys = data.ankle.filter(Boolean).map((p) => p.y);
  const yMin = Math.min(...ys), yMax = Math.max(...ys);
  const pad = (yMax - yMin) * 0.12 || 1;
  const n = data.ankle.length;
  const tMax = n / data.videoFps;

  // Umdrehung, zu der ein Frame gehört
  const revAt = (i) => data.revolutions.findIndex((r) => i >= r.start && i < r.end);

  let W = 0, H = 0;
  const X = (i) => M.left + ((i / data.videoFps) / tMax) * (W - M.left - M.right);
  // oben im Diagramm = Fuß oben im Bild (kleines y)
  const Y = (y) => M.top + ((y - (yMin - pad)) / (yMax - yMin + 2 * pad)) * (H - M.top - M.bottom);
  const frameAtX = (px) => Math.round(((px - M.left) / (W - M.left - M.right)) * tMax * data.videoFps);

  function draw() {
    // Schärfe auf hochauflösenden Displays: intern in Gerätepixeln zeichnen
    const dpr = window.devicePixelRatio || 1;
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = C.surface;
    ctx.fillRect(0, 0, W, H);
    ctx.font = "12px system-ui, sans-serif";

    // Verworfene Umdrehungen als blasser Hintergrund
    for (const r of data.revolutions) {
      if (r.accepted) continue;
      ctx.fillStyle = C.rejectedBand;
      ctx.fillRect(X(r.start), M.top, X(r.end) - X(r.start), H - M.top - M.bottom);
    }

    // Zeitachse mit Gitterlinien in sinnvollen Schritten
    const step = [1, 2, 5, 10, 15, 30, 60, 120].find((s) => tMax / s <= 10) ?? 300;
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;
    ctx.fillStyle = C.text;
    ctx.textAlign = "center";
    for (let s = 0; s <= tMax + 1e-9; s += step) {
      const x = X(s * data.videoFps);
      ctx.beginPath(); ctx.moveTo(x, M.top); ctx.lineTo(x, H - M.bottom); ctx.stroke();
      ctx.fillText(`${s} s`, x, H - M.bottom + 16);
    }
    ctx.fillText("Videozeit", (M.left + W - M.right) / 2, H - 6);

    // y-Achse: nur „oben/unten“ – Pixelwerte wären ohne Maßstab bedeutungslos
    ctx.textAlign = "right";
    ctx.fillText("Fuß oben", M.left - 8, M.top + 10);
    ctx.fillText("Fuß unten", M.left - 8, H - M.bottom - 4);

    // Grenzen der Umdrehungen (9 Uhr)
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = "#b9b9b9";
    for (const r of data.revolutions) {
      ctx.beginPath(); ctx.moveTo(X(r.start), M.top); ctx.lineTo(X(r.start), H - M.bottom); ctx.stroke();
    }
    ctx.setLineDash([]);

    // Knöchel-Kurve (Lücken bleiben offen)
    ctx.strokeStyle = C.line;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let on = false;
    data.ankle.forEach((p, i) => {
      if (!p) { on = false; return; }
      if (on) ctx.lineTo(X(i), Y(p.y)); else ctx.moveTo(X(i), Y(p.y));
      on = true;
    });
    ctx.stroke();

    // UT (gefüllt) und OT (hohl) je Umdrehung, Status oben als ✓/✗ + Trittfrequenz
    ctx.textAlign = "center";
    for (const r of data.revolutions) {
      const col = r.accepted ? C.ok : C.rejected;
      marker(X(r.ut), Y(data.ankle[r.ut].y), col, true);
      marker(X(r.ot), Y(data.ankle[r.ot].y), col, false);
      // Beschriftung nur, wenn genug Platz ist (sonst Tooltip/Tabelle)
      if (X(r.end) - X(r.start) >= 40) {
        ctx.fillStyle = C.textStrong;
        const mid = (X(r.start) + X(r.end)) / 2;
        ctx.fillText(`${r.accepted ? "✓" : "✗"} ${Math.round(r.rpm)}`, mid, M.top - 10);
      }
    }

    // Fadenkreuz am Hover-Frame
    if (hover != null && data.ankle[hover]) {
      const x = X(hover), y = Y(data.ankle[hover].y);
      ctx.strokeStyle = "#999";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, M.top); ctx.lineTo(x, H - M.bottom); ctx.stroke();
      marker(x, y, C.line, true);
    }
  }

  // Punkt mit 2 px hellem Ring (bleibt auf der Linie sichtbar)
  function marker(x, y, color, filled) {
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, 2 * Math.PI);
    ctx.fillStyle = C.surface;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, 2 * Math.PI);
    if (filled) { ctx.fillStyle = color; ctx.fill(); }
    else { ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke(); }
  }

  // Tooltip: Werte nur über textContent setzen
  function showTooltip(i) {
    hover = Math.min(n - 1, Math.max(0, i));
    draw();
    const k = revAt(hover);
    const r = data.revolutions[k];
    const t = (hover / data.videoFps).toFixed(2).replace(".", ",");
    tooltip.textContent = "";
    const strong = document.createElement("strong");
    strong.textContent = `${t} s`;
    tooltip.append(strong, document.createTextNode(" Videozeit"));
    const line2 = document.createElement("div");
    line2.textContent = r
      ? `Umdrehung ${k + 1}: ${r.accepted ? "✓ ausgewertet" : "✗ verworfen"}, ${Math.round(r.rpm)} U/min` +
        (r.reason ? ` – ${r.reason}` : "")
      : "keine vollständige Umdrehung";
    tooltip.append(line2);
    tooltip.hidden = false;
    // neben den Hover-Punkt, aber innerhalb des Diagramms
    const left = Math.min(X(hover) + 12, W - tooltip.offsetWidth - 4);
    tooltip.style.left = `${Math.max(4, left)}px`;
    tooltip.style.top = `${M.top}px`;
  }

  function hideTooltip() {
    hover = null;
    tooltip.hidden = true;
    draw();
  }

  canvas.onpointermove = (e) => {
    const rect = canvas.getBoundingClientRect();
    showTooltip(frameAtX(e.clientX - rect.left));
  };
  canvas.onpointerleave = hideTooltip;
  canvas.onblur = hideTooltip;
  // Tastatur: Pfeiltasten bewegen das Fadenkreuz (Umschalt = große Schritte)
  canvas.onkeydown = (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const stepFrames = e.shiftKey ? data.videoFps : Math.max(1, Math.round(data.videoFps / 10));
    showTooltip((hover ?? 0) + (e.key === "ArrowRight" ? stepFrames : -stepFrames));
  };

  draw();
  return draw;
}
