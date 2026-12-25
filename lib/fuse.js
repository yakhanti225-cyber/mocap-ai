// Combines several cameras that watch the same person into one pose. No dependencies.
// Each camera is weak along its own viewing direction (z), so another camera at an angle fills that in.
// Coordinates are MediaPipe's: x right, y down, z away from the camera.
const ALONG = 0.12; // how much a camera's own depth reading counts, compared with its picture plane
const FRESH_MS = 150;

const mv = (m, v) => [0, 1, 2].map((r) => m[r][0] * v[0] + m[r][1] * v[1] + m[r][2] * v[2]);
export const IDENTITY = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

// Rotation that best turns points `from` onto points `to` (Horn's quaternion method).
export function alignRotation(pairs) { // [[from, to, weight]]
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const [a, b, w = 1] of pairs) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) S[i][j] += w * a[i] * b[j];
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = S;
  const N = [
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
  ];
  const shift = Math.max(...N.map((row) => row.reduce((s, x) => s + Math.abs(x), 0))) || 1; // makes the wanted eigenvalue the largest in size
  let q = [1, 0.1, 0.2, 0.3];
  for (let n = 0; n < 200; n++) {
    q = N.map((row, i) => row.reduce((s, x, j) => s + x * q[j], shift * q[i]));
    const len = Math.hypot(...q); q = q.map((x) => x / len);
  }
  const [w, x, y, z] = q;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
}
export const angleOf = (R) => Math.acos(Math.max(-1, Math.min(1, (R[0][0] + R[1][1] + R[2][2] - 1) / 2))) * 180 / Math.PI;

function solve(A, b) { // 3x3 by Cramer's rule
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(A);
  return [0, 1, 2].map((k) => det(A.map((row, i) => row.map((x, j) => (j === k ? b[i] : x)))) / d);
}
// weighted meeting point of one reading per camera: [{ p, axis, weight }]
function meet(readings) {
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
  for (const { p, axis, weight } of readings) {
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const w = weight * ((i === j ? 1 : 0) - (1 - ALONG) * axis[i] * axis[j]);
      A[i][j] += w; b[i] += w * p[j];
    }
  }
  return solve(A, b);
}
// a frame's root is [x, up, toward camera]; this puts it in the same axes as the landmarks, and back
const flipRoot = (r) => [r[0], -r[1], -(r[2] ?? 0)];

export class Rig {
  constructor() { this.cameras = new Map(); this.calibration = null; }
  add(id, name) { this.cameras.set(id, { name, frame: null, at: 0, R: null, shift: null }); }
  remove(id) { this.cameras.delete(id); }
  active(now) { return [...this.cameras].filter(([, c]) => c.frame && now - c.at < 1000); }
  calibrated(now) { return this.active(now).filter(([, c]) => c.R); }

  push(id, frame, now) {
    const c = this.cameras.get(id); if (!c) return;
    c.frame = frame; c.at = now;
    const cal = this.calibration; if (!cal || id === cal.ref || !frame) return;
    const ref = this.cameras.get(cal.ref); if (!ref?.frame || now - ref.at > FRESH_MS) return;
    const got = cal.got.get(id) ?? { pairs: [], roots: [] }; cal.got.set(id, got);
    for (let j = 0; j < 33; j++) if (frame.v[j] >= 0.5 && ref.frame.v[j] >= 0.5) got.pairs.push([frame.w[j], ref.frame.w[j], Math.min(frame.v[j], ref.frame.v[j])]);
    if (frame.root && ref.frame.root) got.roots.push([flipRoot(frame.root), flipRoot(ref.frame.root)]);
  }

  startCalibration(now) {
    const seen = this.active(now);
    if (seen.length < 2) return false;
    this.calibration = { ref: seen[0][0], got: new Map() };
    return true;
  }
  finishCalibration() {
    const cal = this.calibration; this.calibration = null; if (!cal) return 0;
    for (const c of this.cameras.values()) { c.R = null; c.shift = null; c.angle = null; }
    let done = 0;
    for (const [id, { pairs, roots }] of cal.got) {
      const c = this.cameras.get(id); if (!c || pairs.length < 150) continue;
      c.R = alignRotation(pairs); c.angle = angleOf(c.R); done++;
      // where this camera's own origin sits, so both cameras agree on where the person stands
      c.shift = roots.length ? [0, 1, 2].map((k) => roots.reduce((s, [mine, ref]) => s + ref[k] - mv(c.R, mine)[k], 0) / roots.length) : null;
    }
    const ref = this.cameras.get(cal.ref);
    if (done && ref) { ref.R = IDENTITY; ref.shift = [0, 0, 0]; ref.angle = 0; }
    return done;
  }

  // one frame from all calibrated cameras, on the first one's picture
  fuse(now) {
    const views = this.calibrated(now).map(([, c]) => c).filter((c) => now - c.at < FRESH_MS);
    if (views.length < 2) return null;
    const base = views.find((c) => c.angle === 0) ?? views[0];
    const axes = views.map((c) => mv(c.R, [0, 0, 1]));
    const w = [], v = [];
    for (let j = 0; j < 33; j++) {
      w.push(meet(views.map((c, n) => ({ p: mv(c.R, c.frame.w[j]), axis: axes[n], weight: Math.max(0.01, c.frame.v[j] ** 2) }))).map((x) => Math.round(x * 1e4) / 1e4));
      v.push(Math.max(...views.map((c) => c.frame.v[j])));
    }
    const rooted = views.map((c, n) => ({ c, axis: axes[n] })).filter(({ c }) => c.frame.root && c.shift);
    const root = rooted.length ? flipRoot(meet(rooted.map(({ c, axis }) => ({ p: mv(c.R, flipRoot(c.frame.root)).map((x, k) => x + c.shift[k]), axis, weight: 1 })))) : null;
    return { ...base.frame, w, v, root, cameras: views.length };
  }
}
