// Signalverarbeitung für Punkt-Zeitreihen.
// Eine Zeitreihe ist ein Array mit einem Eintrag pro Frame: {x, y} oder null (kein gültiger Wert).

export function median(values) {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Quantil q (0..1) mit linearer Interpolation
export function quantile(values, q) {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

// Median + Quartile + IQR (Interquartilsabstand = Streuung der mittleren 50 %)
export function summarize(values) {
  if (values.length === 0) return { n: 0, median: null, q1: null, q3: null, iqr: null };
  const q1 = quantile(values, 0.25);
  const q3 = quantile(values, 0.75);
  return { n: values.length, median: median(values), q1, q3, iqr: q3 - q1 };
}

export function countValid(series) {
  return series.reduce((n, p) => n + (p ? 1 : 0), 0);
}

// Median-Abstand zweier Punktreihen (z. B. Hüfte–Knie = Oberschenkellänge in px)
export function medianDistance(a, b) {
  const d = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] && b[i]) d.push(Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y));
  }
  return median(d);
}

// Hampel-Filter: Punkt entfernen, wenn er weiter als maxDist vom
// Median seiner Nachbarn (± halfWindow Frames) liegt
export function removeOutliers(series, halfWindow, maxDist) {
  const out = series.slice();
  let removed = 0;
  for (let i = 0; i < series.length; i++) {
    const p = series[i];
    if (!p) continue;
    const xs = [], ys = [];
    for (let j = Math.max(0, i - halfWindow); j <= Math.min(series.length - 1, i + halfWindow); j++) {
      if (series[j]) { xs.push(series[j].x); ys.push(series[j].y); }
    }
    if (xs.length < 3) continue; // zu wenig Nachbarn zum Urteilen
    if (Math.hypot(p.x - median(xs), p.y - median(ys)) > maxDist) {
      out[i] = null;
      removed++;
    }
  }
  return { series: out, removed };
}

// Kurze Lücken (≤ maxGap Frames) linear füllen; gefüllte Punkte bekommen interpolated: true
export function fillGaps(series, maxGap) {
  const out = series.map((p) => (p ? { x: p.x, y: p.y } : null));
  let filled = 0;
  let i = 0;
  while (i < out.length) {
    if (out[i]) { i++; continue; }
    const start = i; // erster fehlender Frame
    while (i < out.length && !out[i]) i++;
    const len = i - start;
    const before = out[start - 1];
    const after = out[i];
    if (before && after && len <= maxGap) {
      for (let k = 0; k < len; k++) {
        const f = (k + 1) / (len + 1);
        out[start + k] = {
          x: before.x + f * (after.x - before.x),
          y: before.y + f * (after.y - before.y),
          interpolated: true,
        };
      }
      filled += len;
    }
  }
  return { series: out, filled };
}

// Glättung jedes zusammenhängenden Abschnitts mit Butterworth-Tiefpass (filtfilt)
export function smoothSeries(series, fs, cutoffHz) {
  const out = series.slice();
  let i = 0;
  while (i < series.length) {
    if (!series[i]) { i++; continue; }
    const start = i;
    while (i < series.length && series[i]) i++;
    const seg = series.slice(start, i);
    const xs = lowpassFiltfilt(seg.map((p) => p.x), fs, cutoffHz);
    const ys = lowpassFiltfilt(seg.map((p) => p.y), fs, cutoffHz);
    for (let k = 0; k < seg.length; k++) {
      out[start + k] = { x: xs[k], y: ys[k], interpolated: !!seg[k].interpolated };
    }
  }
  return out;
}

// Butterworth 2. Ordnung, vorwärts + rückwärts (=> 4. Ordnung, keine Zeitverschiebung).
// Grenzfrequenz nach Winter (2009) korrigiert, weil der doppelte Durchlauf sonst stärker dämpft.
export function lowpassFiltfilt(values, fs, cutoffHz) {
  const n = values.length;
  const fc = cutoffHz / 0.802; // Korrekturfaktor für 2 Durchläufe
  if (n < 4 || fc >= 0.45 * fs) return values.slice(); // zu kurz oder Abtastrate zu niedrig

  const K = Math.tan((Math.PI * fc) / fs);
  const norm = 1 / (1 + Math.SQRT2 * K + K * K);
  const c = {
    b0: K * K * norm,
    b1: 2 * K * K * norm,
    b2: K * K * norm,
    a1: 2 * (K * K - 1) * norm,
    a2: (1 - Math.SQRT2 * K + K * K) * norm,
  };

  // Ränder spiegeln, damit der Filter am Anfang/Ende nicht einschwingt
  const pad = Math.min(n - 1, Math.round((3 * fs) / cutoffHz));
  const ext = [];
  for (let k = pad; k >= 1; k--) ext.push(2 * values[0] - values[k]);
  ext.push(...values);
  for (let k = n - 2; k >= n - 1 - pad; k--) ext.push(2 * values[n - 1] - values[k]);

  let y = biquad(ext, c).reverse();
  y = biquad(y, c).reverse();
  return y.slice(pad, pad + n);
}

function biquad(x, { b0, b1, b2, a1, a2 }) {
  const y = new Array(x.length);
  // Startzustand = erster Wert (eingeschwungen), vermeidet Sprung am Anfang
  let x1 = x[0], x2 = x[0], y1 = x[0], y2 = x[0];
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i];
    y2 = y1; y1 = v;
    y[i] = v;
  }
  return y;
}
