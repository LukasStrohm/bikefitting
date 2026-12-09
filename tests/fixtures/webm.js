// Kleines, echtes WebM-Video (VP8) nur im Speicher erzeugen – für Tests der App ohne Videodatei im Repo.
// WebCodecs (VideoEncoder) kodiert die Bilder, ein minimaler WebM-Schreiber verpackt sie
// (mit Dauer und Cues, damit der Browser die Länge kennt und springen kann).
// draw(ctx, i, t): zeichnet Bild i (Zeit t in s) in ein Canvas der Größe width × height.

const enc = new TextEncoder();

// Zahl als feste 8 Byte (Big Endian)
function fixed8(n) {
  const b = new Uint8Array(8);
  for (let k = 7; k >= 0; k--) { b[k] = n % 256; n = Math.floor(n / 256); }
  return b;
}
// EBML-Größe immer 8 Byte lang (0x01 + 7 Byte) – einfach und eindeutig
const size8 = (n) => { const b = fixed8(n); b[0] = 0x01; return b; };
const idBytes = (id) => { const a = []; while (id > 0) { a.unshift(id & 0xff); id = Math.floor(id / 256); } return Uint8Array.from(a); };
const uint = (n) => { const a = []; do { a.unshift(n & 0xff); n = Math.floor(n / 256); } while (n > 0); return Uint8Array.from(a); };
const float64 = (x) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, x); return b; };
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const el = (id, ...children) => {
  const body = concat(children.map((c) => (c instanceof Uint8Array ? c : typeof c === "string" ? enc.encode(c) : uint(c))));
  return concat([idBytes(id), size8(body.length), body]);
};

export async function makeWebmVideo({ seconds, fps, width, height, draw }) {
  if (!("VideoEncoder" in window)) throw new Error("WebCodecs (VideoEncoder) nicht verfügbar");
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const chunks = [];
  let error = null;
  const encoder = new VideoEncoder({
    output: (chunk) => { const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d); chunks.push({ key: chunk.type === "key", ts: chunk.timestamp, data: d }); },
    error: (e) => { error = e; },
  });
  encoder.configure({ codec: "vp8", width, height, bitrate: 500_000, framerate: fps });
  const n = Math.round(seconds * fps);
  for (let i = 0; i < n; i++) {
    draw(ctx, i, i / fps);
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    encoder.encode(frame, { keyFrame: i % fps === 0 });
    frame.close();
  }
  await encoder.flush();
  encoder.close();
  if (error) throw error;

  const header = el(0x1a45dfa3, el(0x4286, 1), el(0x42f7, 1), el(0x42f2, 4), el(0x42f3, 8), el(0x4282, "webm"), el(0x4287, 2), el(0x4285, 2));
  const info = el(0x1549a966, el(0x2ad7b1, 1_000_000), el(0x4489, float64(seconds * 1000)), el(0x4d80, "bikefit-test"), el(0x5741, "bikefit-test"));
  const tracks = el(0x1654ae6b, el(0xae, el(0xd7, 1), el(0x73c5, 1), el(0x83, 1), el(0x86, "V_VP8"), el(0xe0, el(0xb0, width), el(0xba, height))));
  // Ein Cluster je Schlüsselbild
  const clusters = [];
  let cur = null;
  for (const c of chunks) {
    const ms = Math.round(c.ts / 1000);
    if (c.key || !cur) { cur = { start: ms, blocks: [] }; clusters.push(cur); }
    const rel = ms - cur.start;
    const head = new Uint8Array([0x81, (rel >> 8) & 0xff, rel & 0xff, c.key ? 0x80 : 0x00]);
    cur.blocks.push(el(0xa3, concat([head, c.data])));
  }
  const clusterBytes = clusters.map((c) => el(0x1f43b675, el(0xe7, c.start), ...c.blocks));
  // Cues (Sprungmarken): Positionen relativ zum Beginn der Segment-Daten, als feste 8 Byte –
  // so ist die Größe der Cues vorab bekannt
  const cues = (pos) => el(0x1c53bb6b, ...clusters.map((c, k) =>
    el(0xbb, el(0xb3, fixed8(c.start)), el(0xb7, el(0xf7, 1), el(0xf1, fixed8(pos[k]))))));
  let p = info.length + tracks.length + cues(clusters.map(() => 0)).length;
  const positions = clusterBytes.map((cb) => { const at = p; p += cb.length; return at; });
  const body = concat([info, tracks, cues(positions), ...clusterBytes]);
  return new Blob([header, concat([idBytes(0x18538067), size8(body.length), body])], { type: "video/webm" });
}
