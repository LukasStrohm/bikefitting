// Synthetische Testperson für App-Tests mit dem Replay-Backend (wie in tests/synthetic.html konstruiert):
// fährt nach links, 90 U/min, Sattel etwas zu hoch (Hüfte 20 px höher als die Standardperson).
// syntheticPose(t, { mirror, scale }) = Pose zur Zeit t (s) im Format von pose.js.

const RPM = 90, L = 300, SCENE_W = 1400;
const HIP = { x: 850, y: 270 }, CENTER = { x: 700, y: 750 }, R = 90;
const BACK = 40, SHOULDER = 90, ELBOW = 150, ANKLE_MID = 100, ANKLE_AMP = 15;
const TORSO = 300, UPPER_ARM = 250, FOREARM = 250, TOE_LEN = 150, HEEL_LEN = 60;
const NAMES = ["hip", "knee", "ankle", "heel", "toe", "shoulder", "elbow", "wrist"];
const rad = (d) => (d * Math.PI) / 180;
const polar = (p, dirDeg, len) => ({ x: p.x + len * Math.cos(rad(dirDeg)), y: p.y + len * Math.sin(rad(dirDeg)) });
const dirOf = (from, to) => (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;

function geom(ph) {
  const hip = HIP;
  const shoulder = polar(hip, 180 + BACK, TORSO);
  const elbow = polar(shoulder, BACK + SHOULDER, UPPER_ARM);
  const wrist = polar(elbow, BACK + SHOULDER + 180 - ELBOW, FOREARM);
  const nose = polar(shoulder, 180 + BACK, 100);
  const ankle = { x: CENTER.x - R * Math.cos(ph), y: CENTER.y + R * Math.sin(ph) };
  const dx = ankle.x - hip.x, dy = ankle.y - hip.y, d = Math.hypot(dx, dy);
  const a = Math.acos(d / (2 * L)), base = Math.atan2(dy, dx);
  const knee = { x: hip.x + L * Math.cos(base + a), y: hip.y + L * Math.sin(base + a) };
  const footDir = dirOf(ankle, knee) - (ANKLE_MID + ANKLE_AMP * Math.sin(ph));
  return { hip, knee, ankle, shoulder, elbow, wrist, nose, toe: polar(ankle, footDir, TOE_LEN), heel: polar(ankle, footDir + 180, HEEL_LEN) };
}

export function syntheticPose(t, { mirror = false, scale = 1 } = {}) {
  const g = geom(2 * Math.PI * (RPM / 60) * t);
  const P = (p, c) => ({ x: (mirror ? SCENE_W - p.x : p.x) * scale, y: p.y * scale, confidence: c });
  const side = (c) => Object.fromEntries(NAMES.map((n) => [n, P(g[n], c)]));
  const near = side(0.95), far = side(0.55);
  return mirror ? { left: far, right: near, nose: P(g.nose, 0.9) } : { left: near, right: far, nose: P(g.nose, 0.9) };
}
