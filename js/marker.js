// Standbild-Editor: Bild mit Zoom und Verschieben, Punkte per Klick setzen und per Drag & Drop
// verschieben, Feinjustierung mit den Pfeiltasten. Koordinaten immer in Pixeln des Videos.
//
// Bedienung: Klick (ohne Ziehen) setzt den aktiven Punkt und springt zum nächsten offenen.
// Ziehen an einem Punkt verschiebt ihn, Ziehen daneben verschiebt das Bild. Mausrad = Zoom.
import { SKELETON_SIDE } from "./config.js";

// opts: { landmarks: [{name, label}], hitRadiusPx, nudgePx, nudgeFastPx, maxZoom, onChange() }
export function createMarkerEditor(canvas, opts) {
  const ctx = canvas.getContext("2d");
  let image = null;        // Standbild (Canvas in Videoauflösung)
  let points = {};         // name -> {x, y} | null (nicht sichtbar); fehlt = noch offen
  let layers = [];         // Punktmengen zum Anzeigen: [{ pts, color, label, editable }]
  let active = null;       // aktiver Punktname (wird gesetzt / mit Pfeiltasten verschoben)
  let readOnly = false;
  let zoom = 1;
  let cx = 0, cy = 0;      // Bildpunkt in der Mitte der Ansicht
  let drag = null;
  const names = opts.landmarks.map((l) => l.name);
  const short = Object.fromEntries(opts.landmarks.map((l) => [l.name, l.label]));

  // --- Umrechnung Bild <-> Bildschirm (CSS-Pixel) ---
  const size = () => ({ w: canvas.clientWidth, h: canvas.clientHeight });
  const scale = () => {
    const { w, h } = size();
    return Math.min(w / image.width, h / image.height) * zoom;
  };
  const toScreen = (p) => {
    const { w, h } = size(), s = scale();
    return { x: w / 2 + (p.x - cx) * s, y: h / 2 + (p.y - cy) * s };
  };
  const toImage = (e) => {
    const r = canvas.getBoundingClientRect(), { w, h } = size(), s = scale();
    return { x: cx + (e.clientX - r.left - w / 2) / s, y: cy + (e.clientY - r.top - h / 2) / s };
  };
  // Ansicht so begrenzen, dass das Bild den Rahmen füllt (beim Hineinzoomen)
  function clampView() {
    const { w, h } = size(), s = scale();
    const halfW = w / 2 / s, halfH = h / 2 / s;
    cx = image.width <= 2 * halfW ? image.width / 2 : Math.min(image.width - halfW, Math.max(halfW, cx));
    cy = image.height <= 2 * halfH ? image.height / 2 : Math.min(image.height - halfH, Math.max(halfH, cy));
  }

  // --- Zeichnen ---
  function draw() {
    if (!image) return;
    const dpr = window.devicePixelRatio || 1;
    const { w, h } = size();
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    clampView();
    const s = scale();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#111";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (w / 2 - cx * s), dpr * (h / 2 - cy * s));
    ctx.imageSmoothingEnabled = zoom < 3;   // stark gezoomt: echte Pixel zeigen
    ctx.drawImage(image, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);  // ab hier in CSS-Pixeln (Punkte gleich groß bei jedem Zoom)
    for (const layer of layers) drawLayer(layer.pts, layer.color, false);
    if (!readOnly) drawLayer(points, opts.colors.manual, true);
  }

  function drawLayer(pts, color, editable) {
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.8;
    for (const [a, b] of SKELETON_SIDE) {
      if (!pts[a] || !pts[b]) continue;
      const p = toScreen(pts[a]), q = toScreen(pts[b]);
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    for (const name of names) {
      if (!pts[name]) continue;
      const p = toScreen(pts[name]);
      const isActive = editable && name === active;
      // Fadenkreuz mit dunklem Rand: auf hellem und dunklem Hintergrund sichtbar
      const r = isActive ? 9 : 6;
      for (const [col, lw] of [["#000", 3.5], [color, 1.5]]) {
        ctx.strokeStyle = col; ctx.lineWidth = lw;
        ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 2 * Math.PI); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(p.x - r - 4, p.y); ctx.lineTo(p.x - 2, p.y);
        ctx.moveTo(p.x + 2, p.y); ctx.lineTo(p.x + r + 4, p.y);
        ctx.moveTo(p.x, p.y - r - 4); ctx.lineTo(p.x, p.y - 2);
        ctx.moveTo(p.x, p.y + 2); ctx.lineTo(p.x, p.y + r + 4);
        ctx.stroke();
      }
      if (isActive) {
        ctx.font = "12px system-ui, sans-serif";
        ctx.lineWidth = 3; ctx.strokeStyle = "#000"; ctx.fillStyle = "#fff";
        ctx.strokeText(short[name], p.x + 12, p.y - 10);
        ctx.fillText(short[name], p.x + 12, p.y - 10);
      }
    }
  }

  // --- Bedienung ---
  function hitTest(e) {
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    let best = null, bestD = opts.hitRadiusPx;
    for (const name of names) {
      if (!points[name]) continue;
      const p = toScreen(points[name]);
      const d = Math.hypot(p.x - mx, p.y - my);
      if (d <= bestD) { bestD = d; best = name; }
    }
    return best;
  }

  // nächster noch offener Punkt (in der Reihenfolge der Landmarken)
  function advance() {
    const start = names.indexOf(active);
    for (let k = 1; k <= names.length; k++) {
      const n = names[(start + k) % names.length];
      if (!(n in points)) { active = n; return; }
    }
  }

  const changed = () => { draw(); opts.onChange?.(); };

  canvas.addEventListener("pointerdown", (e) => {
    if (!image) return;
    canvas.focus();
    canvas.setPointerCapture(e.pointerId);
    const hit = readOnly ? null : hitTest(e);
    if (hit) { active = hit; changed(); }
    drag = { x: e.clientX, y: e.clientY, name: hit, cx, cy, moved: false };
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!image) return;
    if (!drag) {
      canvas.style.cursor = !readOnly && hitTest(e) ? "move" : readOnly ? "grab" : "crosshair";
      return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    if (drag.name) {
      points[drag.name] = toImage(e);
    } else {
      const s = scale();
      cx = drag.cx - dx / s;
      cy = drag.cy - dy / s;
    }
    draw();
  });
  canvas.addEventListener("pointerup", (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.name) { changed(); return; }
    // Klick ohne Ziehen: aktiven Punkt hierhin setzen
    if (!d.moved && !readOnly && active) {
      points[active] = toImage(e);
      advance();
      changed();
    }
  });
  canvas.addEventListener("pointercancel", () => { drag = null; });

  canvas.addEventListener("wheel", (e) => {
    if (!image) return;
    e.preventDefault();
    zoomAt(e.deltaY < 0 ? zoom * 1.25 : zoom / 1.25, e);
  }, { passive: false });

  canvas.addEventListener("keydown", (e) => {
    if (!image) return;
    const step = e.shiftKey ? opts.nudgeFastPx : opts.nudgePx;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key] && !readOnly && active && points[active]) {
      e.preventDefault();
      points[active] = { x: points[active].x + moves[e.key][0], y: points[active].y + moves[e.key][1] };
      changed();
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault(); zoomAt(zoom * 1.25);
    } else if (e.key === "-") {
      e.preventDefault(); zoomAt(zoom / 1.25);
    }
  });

  // Zoomen, so dass der Bildpunkt unter der Maus (oder die Mitte) an seiner Stelle bleibt
  function zoomAt(z, e = null) {
    const before = e ? toImage(e) : { x: cx, y: cy };
    const r = canvas.getBoundingClientRect(), { w, h } = size();
    zoom = Math.min(opts.maxZoom, Math.max(1, z));
    if (e) {
      const s = scale();
      cx = before.x - (e.clientX - r.left - w / 2) / s;
      cy = before.y - (e.clientY - r.top - h / 2) / s;
    }
    draw();
    opts.onChange?.();
  }

  new ResizeObserver(() => draw()).observe(canvas);

  return {
    // Neues Standbild öffnen. readOnly: nur ansehen (Markierung als Ebene übergeben)
    open(img, { initial = {}, layers: ls = [], readOnly: ro = false } = {}) {
      image = img;
      points = { ...initial };
      layers = ls;
      readOnly = ro;
      zoom = 1;
      cx = img.width / 2;
      cy = img.height / 2;
      active = ro ? null : names.find((n) => !(n in points)) ?? names[0];
      canvas.style.aspectRatio = `${img.width} / ${img.height}`;
      draw();
      opts.onChange?.();
    },
    setLayers(ls) { layers = ls; draw(); },
    setActive(name) { active = name; changed(); },
    // aktiven Punkt als „nicht sichtbar“ markieren
    skipActive() {
      if (!active) return;
      points[active] = null;
      advance();
      changed();
    },
    // aktiven Punkt wieder auf „offen“ setzen
    resetActive() {
      if (!active) return;
      delete points[active];
      changed();
    },
    setZoom(z) { zoomAt(z); },
    getZoom: () => zoom,
    getActive: () => active,
    getPoints: () => ({ ...points }),
    redraw: draw,
  };
}
