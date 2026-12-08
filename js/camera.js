// Erkennung von Kamerabewegung.
// Idee: Im ersten Frame strukturierte Bildstücke im Hintergrund wählen (nicht auf der Person,
// nicht im unteren Bereich mit drehenden Rädern). In späteren Frames suchen, wohin sie
// gewandert sind. Steht die Kamera still, bleiben sie an derselben Stelle.
import { median } from "./filter.js";
import { SIDES, KEYPOINT_NAMES } from "./pose.js";

export function createCameraMotionTracker(cfg) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  let w = 0, h = 0;
  let ref = null;       // Graustufenbild des ersten Frames
  let patches = [];     // gewählte Bildstücke {x, y}
  const samples = [];   // je geprüftem Frame: {dx, dy} oder {lost: true}

  // Videobild verkleinert als Graustufen-Array holen
  function grab(video) {
    if (!w) {
      w = cfg.workWidth;
      h = Math.round((w * video.videoHeight) / video.videoWidth);
      canvas.width = w;
      canvas.height = h;
    }
    ctx.drawImage(video, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const g = new Float32Array(w * h);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) {
      g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    }
    return g;
  }

  // Rechteck um die Person (in verkleinerten Koordinaten), Kopf grob mit eingerechnet
  function personBox(pose, video) {
    if (!pose) return null;
    const f = w / video.videoWidth;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, torso = 0;
    for (const side of SIDES) {
      for (const name of KEYPOINT_NAMES) {
        const p = pose[side][name];
        if (p.confidence < 0.3) continue;
        x0 = Math.min(x0, p.x * f); x1 = Math.max(x1, p.x * f);
        y0 = Math.min(y0, p.y * f); y1 = Math.max(y1, p.y * f);
      }
      const s = pose[side].shoulder, hp = pose[side].hip;
      torso = Math.max(torso, Math.hypot(s.x - hp.x, s.y - hp.y) * f);
    }
    if (!isFinite(x0)) return null;
    const m = cfg.personMargin * w;
    // Kopf liegt über der Schulter: oben zusätzlich eine Rumpflänge aussparen
    return { x0: x0 - m, y0: y0 - m - torso, x1: x1 + m, y1: y1 + m };
  }

  function patchStd(g, x, y, s) {
    let sum = 0, sum2 = 0;
    for (let yy = 0; yy < s; yy++) {
      for (let xx = 0; xx < s; xx++) {
        const v = g[(y + yy) * w + x + xx];
        sum += v; sum2 += v * v;
      }
    }
    const n = s * s;
    return Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2));
  }

  function selectPatches(g, box) {
    const s = cfg.patchSize, R = cfg.searchRadius;
    const cands = [];
    for (let y = R; y + s + R <= h * cfg.regionMaxY; y += s) {
      for (let x = R; x + s + R <= w; x += s) {
        const overlaps = box && x + s > box.x0 && x < box.x1 && y + s > box.y0 && y < box.y1;
        if (overlaps) continue;
        const sd = patchStd(g, x, y, s);
        if (sd >= cfg.minPatchStd) cands.push({ x, y, sd });
      }
    }
    cands.sort((a, b) => b.sd - a.sd); // strukturreichste zuerst
    return cands.slice(0, cfg.maxPatches);
  }

  // Bestes Wiederfinden eines Bildstücks: kleinste Summe der Grauwert-Differenzen
  // (jeweils ohne Mittelwert -> unempfindlich gegen leichte Helligkeitsänderung)
  function matchPatch(cur, p) {
    const s = cfg.patchSize, R = cfg.searchRadius, n = s * s;
    const refVals = new Float32Array(n);
    let refMean = 0;
    for (let yy = 0, k = 0; yy < s; yy++) {
      for (let xx = 0; xx < s; xx++, k++) {
        refVals[k] = ref[(p.y + yy) * w + p.x + xx];
        refMean += refVals[k];
      }
    }
    refMean /= n;

    let best = Infinity, bx = 0, by = 0;
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        let mean = 0;
        for (let yy = 0; yy < s; yy++) {
          const row = (p.y + dy + yy) * w + p.x + dx;
          for (let xx = 0; xx < s; xx++) mean += cur[row + xx];
        }
        mean /= n;
        let sad = 0;
        for (let yy = 0, k = 0; yy < s; yy++) {
          const row = (p.y + dy + yy) * w + p.x + dx;
          for (let xx = 0; xx < s; xx++, k++) {
            sad += Math.abs(cur[row + xx] - mean - (refVals[k] - refMean));
          }
        }
        if (sad < best) { best = sad; bx = dx; by = dy; }
      }
    }
    // Treffer am Rand des Suchbereichs = nicht wirklich gefunden
    return { dx: bx, dy: by, onEdge: Math.abs(bx) === R || Math.abs(by) === R };
  }

  return {
    // Einen (bereits angezeigten) Videoframe prüfen
    addFrame(video, pose) {
      const g = grab(video);
      if (!ref) {
        ref = g;
        patches = selectPatches(g, personBox(pose, video));
        samples.push({ dx: 0, dy: 0 });
        return;
      }
      if (patches.length < cfg.minPatches) return;
      const found = patches.map((p) => matchPatch(g, p)).filter((r) => !r.onEdge);
      if (found.length < patches.length / 2) {
        samples.push({ lost: true });
      } else {
        samples.push({ dx: median(found.map((r) => r.dx)), dy: median(found.map((r) => r.dy)) });
      }
    },

    result() {
      if (patches.length < cfg.minPatches || samples.length < 2) {
        return {
          checked: false,
          reason: "Zu wenig strukturierter Hintergrund neben der Person – Kamerabewegung nicht prüfbar.",
        };
      }
      const valid = samples.filter((s) => !s.lost);
      const lostRate = (samples.length - valid.length) / samples.length;
      const maxShiftPx = Math.max(0, ...valid.map((s) => Math.hypot(s.dx, s.dy)));
      const maxShiftRel = maxShiftPx / w;
      return {
        checked: true,
        patches: patches.length,
        samples: samples.length,
        maxShiftRel,
        lostRate,
        moved: maxShiftRel > cfg.warnShiftRel || lostRate > cfg.maxLostRate,
      };
    },
  };
}
