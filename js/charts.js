// Diagramme (Canvas): ein Wert über die Videozeit, mit Umdrehungsgrenzen, UT/OT und
// verworfenen Umdrehungen samt Grund. Genutzt für
//   - Diagnose: Höhe des kameranahen Knöchels
//   - Metriken: Kniebeugung

// Farben: Status-Farben nur mit Form + Text (✓/✗), nie allein
const C = {
  line: "#1f6feb",          // Kurve
  ok: "#0aac23",            // ausgewertete Umdrehung
  rejected: "#f18a59",      // verworfene Umdrehung (kein Rot – Rot ist für Fehler)
  rejectedBand: "rgba(241, 138, 89, 0.10)",
  grid: "#e7e7e7",
  text: "#666666",
  textStrong: "#191919",
  surface: "#ffffff",
};
const M = { left: 64, right: 16, top: 28, bottom: 40 };  // Ränder in CSS-Pixeln

// data: {
//   values: [Zahl | null] je Frame, videoFps, revolutions: [{start, end, ut, ot, accepted, reason, rpm}],
//   higherIsUp: true = große Werte oben (Grad); false = kleine Werte oben (Bild-y: oben im Bild)
//   axis: "deg" (Achse in Grad) | {top, bottom} (nur Beschriftung oben/unten, z. B. Pixel ohne Maßstab)
//   valueText: (v) => Text für den Tooltip, oder null
//   gapText: (i) => Text für Frame i, wenn dort kein Wert vorliegt (welcher Punkt fehlt, warum), oder null
//   minRevolutionPx: Mindestbreite einer Umdrehung (px); maxCanvasPx: größte Canvas-Breite in Gerätepixeln;
//   maxCanvasArea: größte Canvas-Fläche in Gerätepixeln
// }
// Aufbau im HTML (siehe index.html):
//   .chart-wrap > .chart-scroll > canvas.time-chart   (scrollt waagerecht, wenn das Diagramm breiter ist)
//              > canvas.chart-axis                    (y-Achse, bleibt beim Scrollen stehen)
//              > .chart-tooltip, .scroll-hint
// Canvas-Größe in Gerätepixeln für cssW × cssH CSS-Pixel bei Pixeldichte dpr.
// Volle Schärfe (dpr), außer das Canvas würde zu groß: höchstens maxWidth Gerätepixel breit und
// höchstens maxArea Gerätepixel Fläche (iOS Safari: ca. 16,7 MP). Dann wird die Dichte für beide
// Richtungen gleich reduziert (Seitenverhältnis bleibt). Abrunden, damit die Grenzen sicher halten.
export function canvasPixels(cssW, cssH, dpr, maxWidth = Infinity, maxArea = Infinity) {
  const scale = Math.min(dpr, maxWidth / cssW, Math.sqrt(maxArea / (cssW * cssH)));
  // + 1e-9: Rundungsfehler (z. B. 16383,9999…) nicht zu einem Pixel weniger abrunden
  return { width: Math.floor(cssW * scale + 1e-9), height: Math.floor(cssH * scale + 1e-9), scale };
}

// Gibt eine Funktion zurück, die das Diagramm neu zeichnet (z. B. bei Größenänderung).
export function createTimeChart(canvas, tooltip, data) {
  const ctx = canvas.getContext("2d");
  const wrap = canvas.closest(".chart-wrap");
  const scroller = canvas.closest(".chart-scroll");
  const axisCanvas = wrap.querySelector(".chart-axis");
  const axisCtx = axisCanvas.getContext("2d");
  const hint = wrap.querySelector(".scroll-hint");
  let hover = null; // Frame unter dem Mauszeiger / Finger / Tastatur-Fokus

  const vals = data.values.filter((v) => v != null);
  let vMin = Math.min(...vals), vMax = Math.max(...vals);
  if (!vals.length) { vMin = 0; vMax = 1; }
  const pad = (vMax - vMin) * 0.12 || 1;
  let lo = vMin - pad, hi = vMax + pad;
  // Gradachse: auf „schöne“ Schritte runden
  const degStep = data.axis === "deg" ? [1, 2, 5, 10, 20, 30, 45].find((s) => (hi - lo) / s <= 8) ?? 90 : null;
  if (degStep) { lo = Math.floor(lo / degStep) * degStep; hi = Math.ceil(hi / degStep) * degStep; }
  const n = data.values.length;
  const tMax = n / data.videoFps;

  // Umdrehung, zu der ein Frame gehört
  const revAt = (i) => data.revolutions.findIndex((r) => i >= r.start && i < r.end);

  let W = 0, H = 0;
  const X = (i) => M.left + ((i / data.videoFps) / tMax) * (W - M.left - M.right);
  const Y = (v) => {
    const f = (v - lo) / (hi - lo);                        // 0 = kleinster Wert
    return M.top + (data.higherIsUp ? 1 - f : f) * (H - M.top - M.bottom);
  };
  const frameAtX = (px) => Math.round(((px - M.left) / (W - M.left - M.right)) * tMax * data.videoFps);

  // Typische Dauer einer Umdrehung in Frames (Median) -> Mindestbreite des Diagramms
  const revFrames = data.revolutions.map((r) => r.end - r.start).sort((a, b) => a - b);
  const medianRevFrames = revFrames.length ? revFrames[Math.floor(revFrames.length / 2)] : null;

  // CSS-Breite: Kartenbreite, aber mindestens minRevolutionPx je Umdrehung
  function layoutWidth() {
    const avail = scroller.clientWidth;
    const minPlot = medianRevFrames && data.minRevolutionPx ? (n / medianRevFrames) * data.minRevolutionPx : 0;
    return Math.max(avail, Math.ceil(M.left + M.right + minPlot));
  }

  function draw() {
    const width = layoutWidth();
    canvas.style.width = `${width}px`;
    const scrollable = width > scroller.clientWidth + 1;
    if (hint) hint.hidden = !scrollable;
    // Schärfe auf hochauflösenden Displays: intern in Gerätepixeln zeichnen
    // (bei sehr großen Diagrammen begrenzt durch Breite und Fläche, die der Browser erlaubt)
    W = width;
    H = canvas.clientHeight;
    const px = canvasPixels(W, H, window.devicePixelRatio || 1, data.maxCanvasPx, data.maxCanvasArea);
    canvas.width = px.width;
    canvas.height = px.height;
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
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

    // Gitterlinien der y-Achse (Beschriftung: drawAxis, steht beim Scrollen fest)
    if (degStep) {
      ctx.strokeStyle = C.grid;
      for (let v = lo; v <= hi + 1e-9; v += degStep) {
        const y = Y(v);
        ctx.beginPath(); ctx.moveTo(M.left, y); ctx.lineTo(W - M.right, y); ctx.stroke();
      }
    }
    drawAxis();

    // Grenzen der Umdrehungen (9 Uhr)
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = "#b9b9b9";
    for (const r of data.revolutions) {
      ctx.beginPath(); ctx.moveTo(X(r.start), M.top); ctx.lineTo(X(r.start), H - M.bottom); ctx.stroke();
    }
    ctx.setLineDash([]);

    // Kurve (Lücken bleiben offen)
    ctx.strokeStyle = C.line;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let on = false;
    data.values.forEach((v, i) => {
      if (v == null) { on = false; return; }
      if (on) ctx.lineTo(X(i), Y(v)); else ctx.moveTo(X(i), Y(v));
      on = true;
    });
    ctx.stroke();

    // UT (gefüllt) und OT (hohl) je Umdrehung, Status oben als ✓/✗ + Trittfrequenz
    ctx.textAlign = "center";
    for (const r of data.revolutions) {
      const col = r.accepted ? C.ok : C.rejected;
      if (data.values[r.ut] != null) marker(X(r.ut), Y(data.values[r.ut]), col, true);
      if (data.values[r.ot] != null) marker(X(r.ot), Y(data.values[r.ot]), col, false);
      // Beschriftung nur, wenn genug Platz ist (sonst Tooltip/Tabelle)
      if (X(r.end) - X(r.start) >= 40) {
        ctx.fillStyle = C.textStrong;
        const mid = (X(r.start) + X(r.end)) / 2;
        ctx.fillText(`${r.accepted ? "✓" : "✗"} ${Math.round(r.rpm)}`, mid, M.top - 10);
      }
    }

    // Fadenkreuz am Hover-Frame
    if (hover != null && data.values[hover] != null) {
      const x = X(hover), y = Y(data.values[hover]);
      ctx.strokeStyle = "#999";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, M.top); ctx.lineTo(x, H - M.bottom); ctx.stroke();
      marker(x, y, C.line, true);
    }
  }

  // y-Achse auf eigenem Canvas links über dem Diagramm (scrollt nicht mit)
  function drawAxis() {
    const dpr = window.devicePixelRatio || 1;
    axisCanvas.style.width = `${M.left}px`;
    axisCanvas.style.height = `${H}px`;
    axisCanvas.width = Math.round(M.left * dpr);
    axisCanvas.height = Math.round(H * dpr);
    const a = axisCtx;
    a.setTransform(dpr, 0, 0, dpr, 0, 0);
    a.fillStyle = C.surface;
    a.fillRect(0, 0, M.left, H);
    a.font = "12px system-ui, sans-serif";
    a.fillStyle = C.text;
    a.textAlign = "right";
    if (degStep) {
      for (let v = lo; v <= hi + 1e-9; v += degStep) a.fillText(`${v}°`, M.left - 8, Y(v) + 4);
    } else {
      a.fillText(data.axis.top, M.left - 8, M.top + 10);
      a.fillText(data.axis.bottom, M.left - 8, H - M.bottom - 4);
    }
    // feine Linie als Achse
    a.strokeStyle = C.grid;
    a.beginPath(); a.moveTo(M.left - 0.5, M.top); a.lineTo(M.left - 0.5, H - M.bottom); a.stroke();
  }

  // Markierten Zeitpunkt in den sichtbaren Bereich scrollen (Tastatur)
  function scrollIntoView(i) {
    const x = X(i), margin = 24;
    const left = scroller.scrollLeft + M.left + margin;
    const right = scroller.scrollLeft + scroller.clientWidth - margin;
    if (x < left) scroller.scrollLeft = Math.max(0, x - M.left - margin);
    else if (x > right) scroller.scrollLeft = x - scroller.clientWidth + margin;
  }

  // Tooltip neben den markierten Punkt, aber innerhalb des sichtbaren Bereichs
  function placeTooltip() {
    if (hover == null || tooltip.hidden) return;
    const visW = wrap.clientWidth;
    const x = X(hover) - scroller.scrollLeft;
    const left = Math.min(x + 12, visW - tooltip.offsetWidth - 4);
    tooltip.style.left = `${Math.max(M.left + 4, left)}px`;
    tooltip.style.top = `${M.top}px`;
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
    const v = data.values[hover];
    const text = v != null ? data.valueText?.(v) : data.gapText?.(hover);
    if (text) {
      const line = document.createElement("div");
      line.textContent = text;
      tooltip.append(line);
    }
    const line2 = document.createElement("div");
    line2.textContent = r
      ? `Umdrehung ${k + 1}: ${r.accepted ? "✓ ausgewertet" : "✗ verworfen"}, ${Math.round(r.rpm)} U/min` +
        (r.reason ? ` – ${r.reason}` : "")
      : "keine vollständige Umdrehung";
    tooltip.append(line2);
    tooltip.hidden = false;
    placeTooltip();
  }

  function hideTooltip() {
    hover = null;
    tooltip.hidden = true;
    draw();
  }

  const atPointer = (e) => frameAtX(e.clientX - canvas.getBoundingClientRect().left);
  // Maus: Tooltip folgt dem Zeiger. Touch: Tippen zeigt den Zeitpunkt, Wischen scrollt das Diagramm
  canvas.onpointermove = (e) => { if (e.pointerType === "mouse") showTooltip(atPointer(e)); };
  canvas.onpointerdown = (e) => { if (e.pointerType !== "mouse") showTooltip(atPointer(e)); };
  canvas.onpointerleave = (e) => { if (e.pointerType === "mouse") hideTooltip(); };
  canvas.onblur = hideTooltip;
  // Touch: Tippen außerhalb des Diagramms blendet den Tooltip aus
  // (je Diagramm nur ein Listener – createTimeChart läuft bei jeder Neuberechnung erneut)
  const doc = canvas.ownerDocument;
  if (wrap.hideOutside) doc.removeEventListener("pointerdown", wrap.hideOutside);
  wrap.hideOutside = (e) => {
    if (hover != null && e.pointerType !== "mouse" && !wrap.contains(e.target)) hideTooltip();
  };
  doc.addEventListener("pointerdown", wrap.hideOutside);
  scroller.onscroll = placeTooltip;
  // Tastatur: Pfeiltasten bewegen das Fadenkreuz (Umschalt = große Schritte), Diagramm scrollt mit
  canvas.onkeydown = (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const stepFrames = e.shiftKey ? data.videoFps : Math.max(1, Math.round(data.videoFps / 10));
    const next = Math.min(n - 1, Math.max(0, (hover ?? 0) + (e.key === "ArrowRight" ? stepFrames : -stepFrames)));
    scrollIntoView(next);
    showTooltip(next);
  };

  draw();
  return draw;
}
