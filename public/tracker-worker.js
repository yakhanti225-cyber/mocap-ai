// Follows marked objects on its own thread, so the camera picture stays smooth.
import { FilesetResolver, MaskTracker } from '/vendor/vision_bundle.mjs';

let tracker = null, ts = 0;
const colorOf = new Map();
const COLORS = [[255, 72, 176], [150, 230, 60], [180, 130, 255]];
const r3 = (x) => Math.round(x * 1e3) / 1e3;

// Mask -> centre, long axis, both ends and a small outline. x and y are fractions of the picture.
function measure(mask) {
  const { width: W, height: H, data } = mask, step = Math.max(1, Math.round(Math.max(W, H) / 480)), xs = [], ys = [];
  for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) if (data[(y * W + x) * 4] > 127) { xs.push(x); ys.push(y); }
  const n = xs.length; if (n < 6) return null;
  let mx = 0, my = 0; for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; } mx /= n; my /= n;
  let a = 0, b = 0, c = 0; for (let i = 0; i < n; i++) { const u = xs[i] - mx, v = ys[i] - my; a += u * u; b += u * v; c += v * v; } a /= n; b /= n; c /= n;
  const d = Math.sqrt(((a - c) / 2) ** 2 + b * b), l1 = (a + c) / 2 + d, l2 = Math.max(1e-6, (a + c) / 2 - d), th = Math.atan2(2 * b, a - c) / 2, ux = Math.cos(th), uy = Math.sin(th);
  const proj = Float64Array.from(xs, (x, i) => (x - mx) * ux + (ys[i] - my) * uy).sort(), lo = proj[Math.floor(n * 0.01)], hi = proj[Math.ceil(n * 0.99) - 1];
  const hull = []; // farthest point in 14 directions: enough to redraw the shape later
  for (let k = 0; k < 14; k++) { const cx = Math.cos(k / 7 * Math.PI), cy = Math.sin(k / 7 * Math.PI); let best = -Infinity, at = 0; for (let i = 0; i < n; i++) { const v = xs[i] * cx + ys[i] * cy; if (v > best) { best = v; at = i; } } const p = [r3(xs[at] / W), r3(ys[at] / H)], q = hull.at(-1); if (!q || q[0] !== p[0] || q[1] !== p[1]) hull.push(p); }
  const e = (s) => [r3((mx + ux * s) / W), r3((my + uy * s) / H)];
  return { c: [r3(mx / W), r3(my / H)], e: [e(lo), e(hi)], l: Math.round(Math.sqrt(l1 / l2) * 10) / 10, a: r3(n * step * step / (W * H)), o: hull };
}
function tint(mask, color) {
  const W = mask.width, H = mask.height, w = Math.min(384, W), h = Math.round(H * w / W), out = new ImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask.data[((y * H / h | 0) * W + (x * W / w | 0)) * 4] > 127) out.data.set([...color, 130], (y * w + x) * 4);
  const cv = new OffscreenCanvas(w, h); cv.getContext('2d').putImageData(out, 0, 0); return cv.transferToImageBitmap();
}
async function track(frame) {
  const res = await tracker.trackForVideo(frame, ts += 33); frame.close();
  const objects = {}, masks = [];
  for (const o of res.objects) {
    const m = o.score > 0 && o.mask ? measure(o.mask) : null; // a negative score means the object is out of sight
    objects[o.id] = m && { ...m, s: Math.round(o.score * 10) / 10 };
    if (m) masks.push(tint(o.mask, COLORS[colorOf.get(o.id) ?? 0]));
  }
  return { objects, masks };
}
const run = {
  async load({ model }) {
    if (!('Suspending' in WebAssembly)) throw new Error('old-browser');
    if (!(await navigator.gpu?.requestAdapter())) throw new Error('no-gpu');
    const files = await FilesetResolver.forMaskTracker(new URL('/vendor/wasm', self.location).href, true);
    tracker = await MaskTracker.createFromOptions(files, { baseOptions: { modelAssetPath: model, delegate: 'GPU' }, maskType: 'OBJECT_MASKS' });
    // The first run compiles GPU programs and can take many seconds; do it now rather than after the click.
    const c = new OffscreenCanvas(512, 288); c.getContext('2d').fillRect(0, 0, 512, 288);
    tracker.addObject(1, { positivePoints: [{ x: 0.5, y: 0.5 }] });
    for (let i = 0; i < 3; i++) await tracker.trackForVideo(c, ts += 33);
    tracker.reset(); return {};
  },
  mark({ id, selection, again, frame, color }) { colorOf.set(id, color); again ? tracker.updateObject(id, selection) : tracker.addObject(id, selection); return track(frame); },
  track({ frame }) { return track(frame); },
  remove({ id }) { tracker.removeObject(id); return {}; },
  reset() { tracker.reset(); return {}; },
};
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try { const out = await run[data.cmd](data); self.postMessage({ n: data.n, ...out }, out.masks ?? []); }
    catch (e) { self.postMessage({ n: data.n, error: String(e?.message ?? e) }); }
  });
};
