// Page side of the two background workers: hands + face, and marked objects.
import { PoseSmoother, isSeen } from '/lib/pose.js';

class Remote {
  constructor(url) {
    this.n = 0; this.wait = new Map(); this.busy = false; this.worker = new Worker(url, { type: 'module' });
    this.worker.onmessage = ({ data }) => { const w = this.wait.get(data.n); this.wait.delete(data.n); data.error ? w?.[1](new Error(data.error)) : w?.[0](data); };
    this.worker.onerror = (e) => { for (const w of this.wait.values()) w[1](new Error(e.message || 'worker')); this.wait.clear(); };
  }
  call(cmd, data = {}, transfer = []) { return new Promise((ok, no) => { this.wait.set(++this.n, [ok, no]); this.worker.postMessage({ n: this.n, cmd, ...data }, transfer); }); }
}
const r4 = (x) => Math.round(x * 1e4) / 1e4, SIZE = 256;

export class Detail {
  constructor() { this.remote = null; this.ready = null; this.count = 0; this.smooth = { l: new PoseSmoother(), r: new PoseSmoother() }; this.latest = null; }
  load() { return this.ready ??= (async () => { this.remote = new Remote('/detail-worker.js'); await this.remote.call('load'); })().catch((e) => { this.ready = null; throw e; }); }
  reset() { this.smooth.l.reset(); this.smooth.r.reset(); this.latest = null; }
  // Hands are far too small in a full-body picture, so cut a close-up around each wrist and the head.
  crops(f, W, H, want) {
    const px = (j) => [f.i[j][0] * W, f.i[j][1] * H], d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const body = Math.max(d(mid(px(11), px(12)), mid(px(23), px(24))), d(px(11), px(12)) * 1.3, d(px(7), px(8)) * 3), out = [];
    if (want.hands) for (const [k, w, a, b] of [['l', 15, 17, 19], ['r', 16, 18, 20]]) if (isSeen(f, w)) { const p = px(w), q = mid(px(a), px(b)); out.push({ kind: k, x: p[0] + (q[0] - p[0]) * 0.8, y: p[1] + (q[1] - p[1]) * 0.8, s: body * 0.75, wrist: p }); }
    // Seen from behind, the face model happily finds a face in the hair, so ask the pose first.
    const towards = f.w[0][2] < (f.w[7][2] + f.w[8][2]) / 2 - 0.02;
    if (want.face && isSeen(f, 0) && towards) { const c = mid(px(7), px(8)), n = px(0); out.push({ kind: 'face', x: (c[0] + n[0]) / 2, y: (c[1] + n[1]) / 2, s: body * 0.8 }); }
    return out;
  }
  async run(source, W, H, f, want, t) { // the results are added to f when they are ready
    const crops = this.crops(f, W, H, want), hands = { l: null, r: null }; let head = null;
    const done = (mesh) => { if (want.hands) f.h = hands; if (want.face) f.f = head; this.latest = { at: performance.now(), h: want.hands ? hands : undefined, f: want.face ? head : this.latest?.f, mesh: want.face ? mesh : this.latest?.mesh }; };
    if (!crops.length) { this.smooth.l.reset(); this.smooth.r.reset(); return done(null); }
    const cv = new OffscreenCanvas(SIZE * crops.length, SIZE), g = cv.getContext('2d');
    crops.forEach((c, n) => { g.save(); g.beginPath(); g.rect(n * SIZE, 0, SIZE, SIZE); g.clip(); g.drawImage(source, n * SIZE - (c.x - c.s / 2) * SIZE / c.s, -(c.y - c.s / 2) * SIZE / c.s, W * SIZE / c.s, H * SIZE / c.s); g.restore(); });
    const strip = cv.transferToImageBitmap(); this.busy = true; let out;
    try { ({ out } = await this.remote.call('detect', { strip, crops: crops.map((c) => (c.kind === 'face' ? 'face' : 'hand')) }, [strip])); } finally { this.busy = false; }
    const found = {}; let mesh = null;
    out.forEach((res, n) => {
      const c = crops[n], at = (p) => [(c.x - c.s / 2 + p[0] * c.s) / W, (c.y - c.s / 2 + p[1] * c.s) / H];
      if (c.kind === 'face') {
        if (!res) return; const m = res.m, D = 180 / Math.PI;
        head = { y: Math.round(Math.atan2(m[8], m[10]) * D), p: Math.round(Math.asin(Math.max(-1, Math.min(1, m[9]))) * D), r: Math.round(Math.atan2(m[1], m[0]) * D), b: res.b }; mesh = res.mesh.map(at); return;
      }
      for (const h of res) { const i = h.i.map(at), gap = Math.hypot(i[0][0] * W - c.wrist[0], i[0][1] * H - c.wrist[1]) / c.s; if (gap < 0.28 && (!found[c.kind] || gap < found[c.kind].gap)) found[c.kind] = { ...h, i, gap, size: c.s }; }
    });
    const { l, r } = found; // both close-ups can show the same hand when the hands are together
    if (l && r && Math.hypot((l.i[0][0] - r.i[0][0]) * W, (l.i[0][1] - r.i[0][1]) * H) < l.size * 0.07 && Math.hypot((l.i[9][0] - r.i[9][0]) * W, (l.i[9][1] - r.i[9][1]) * H) < l.size * 0.07) delete found[l.gap > r.gap ? 'l' : 'r'];
    if (want.hands) for (const k of ['l', 'r']) {
      const h = found[k]; if (!h) { this.smooth[k].reset(); continue; }
      const flat = this.smooth[k].next([...h.w.flat(), ...h.i.flat()], t);
      hands[k] = { i: h.i.map((_, j) => flat.slice(63 + j * 2, 65 + j * 2).map(r4)), w: h.w.map((_, j) => flat.slice(j * 3, j * 3 + 3).map(r4)), s: Math.round(h.s * 100) / 100 };
    }
    done(mesh);
  }
}

export class Tracker {
  constructor() { this.remote = null; this.ready = null; this.objects = []; this.next = 1; this.latest = null; this.busy = false; this.done = 0; this.ms = 60; }
  // Fast swings are lost below roughly 5 looks per second (measured on a kettlebell clip), so everything else yields when this is slow.
  get slow() { return this.active && this.ms > 130; }
  load() {
    return this.ready ??= (async () => { this.remote = new Remote('/tracker-worker.js'); await this.remote.call('load', { model: '/models/edgetam_S512_m2_fp16.task' }); })().catch((e) => {
      this.ready = null; this.remote?.worker.terminate();
      throw new Error({ 'old-browser': 'เบราว์เซอร์รุ่นนี้ยังมาร์คอุปกรณ์ไม่ได้ อัปเดต Edge หรือ Chrome แล้วเปิดใหม่ ส่วนอื่นใช้ได้ตามปกติ', 'no-gpu': 'มาร์คอุปกรณ์ต้องใช้การ์ดจอ (WebGPU) เปิดการเร่งฮาร์ดแวร์ในการตั้งค่าเบราว์เซอร์ ส่วนอื่นใช้ได้ตามปกติ' }[e.message] || `เตรียมตัวติดตามอุปกรณ์ไม่ได้: ${e.message}`);
    });
  }
  static grab(source, W, H) { const s = Math.min(1, 1024 / Math.max(W, H)), c = new OffscreenCanvas(Math.round(W * s), Math.round(H * s)); c.getContext('2d').drawImage(source, 0, 0, c.width, c.height); return c.transferToImageBitmap(); }
  take(res) { this.latest?.masks.forEach((m) => m.close()); this.latest = { at: performance.now(), masks: res.masks, p: this.objects.map((o) => (o.id in res.objects ? res.objects[o.id] : undefined)) };
    this.objects.forEach((o, k) => { const l = this.latest.p[k]?.l; if (l) { o.shape = o.shape ? o.shape + (l - o.shape) * 0.1 : l; o.long = o.shape >= 1.8; } }); // long or round, judged over time
    return this.latest.p;
  }
  async mark(object, selection, source, W, H) { // returns what was outlined, or null
    const frame = Tracker.grab(source, W, H), again = !!object.id; if (!again) object.id = this.next++; if (!this.objects.includes(object)) this.objects.push(object);
    object.color ??= [0, 1, 2].find((c) => !this.objects.some((o) => o.color === c)) ?? 0;
    const p = this.take(await this.remote.call('mark', { id: object.id, selection, again, frame, color: object.color }, [frame])); return p[this.objects.indexOf(object)];
  }
  async run(source, W, H, f) {
    const frame = Tracker.grab(source, W, H), began = performance.now(); this.busy = true;
    try { const res = await this.remote.call('track', { frame }, [frame]); f.p = this.take(res); this.done++; this.ms += (performance.now() - began - this.ms) * 0.3; } finally { this.busy = false; }
  }
  get active() { return this.objects.some((o) => o.id); }
  // Forget what was followed but keep the user's marks, to run a clip from its start.
  async restart() { for (const o of this.objects) o.id = 0; this.next = 1; this.clearView(); if (this.ready) await this.remote.call('reset'); }
  async remove(object) { this.objects = this.objects.filter((o) => o !== object); this.clearView(); if (object.id) await this.remote.call('remove', { id: object.id }); }
  async reset() { this.objects = []; this.next = 1; this.clearView(); if (this.ready) { await this.ready.catch(() => {}); await this.remote.call('reset').catch(() => {}); } }
  clearView() { this.latest?.masks.forEach((m) => m.close()); this.latest = null; }
}
