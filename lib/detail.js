// Fingers, face and marked objects: everything that is optional on a frame.
// frame.h = { l, r }  each { i: [[x,y] x21 picture], w: [[x,y,z] x21 metres], s } | null
// frame.f = { y, p, r degrees, b: [0..100 x52] } | null
// frame.p = one entry per marked object: { c, e: [end, end], l: length/width, a: area, o: outline, s } | null
// null = looked but not visible, undefined = not measured on this frame.
import { sub, len, dot, cross, fitScale, isSeen, MIN_VISIBILITY } from './pose.js';

export const FACE_SHAPES = '_neutral browDownLeft browDownRight browInnerUp browOuterUpLeft browOuterUpRight cheekPuff cheekSquintLeft cheekSquintRight eyeBlinkLeft eyeBlinkRight eyeLookDownLeft eyeLookDownRight eyeLookInLeft eyeLookInRight eyeLookOutLeft eyeLookOutRight eyeLookUpLeft eyeLookUpRight eyeSquintLeft eyeSquintRight eyeWideLeft eyeWideRight jawForward jawLeft jawOpen jawRight mouthClose mouthDimpleLeft mouthDimpleRight mouthFrownLeft mouthFrownRight mouthFunnel mouthLeft mouthLowerDownLeft mouthLowerDownRight mouthPressLeft mouthPressRight mouthPucker mouthRight mouthRollLower mouthRollUpper mouthShrugLower mouthShrugUpper mouthSmileLeft mouthSmileRight mouthStretchLeft mouthStretchRight mouthUpperUpLeft mouthUpperUpRight noseSneerLeft noseSneerRight'.split(' ');
export const FINGERS = { thumb: [1, 2, 3, 4], index: [5, 6, 7, 8], middle: [9, 10, 11, 12], ring: [13, 14, 15, 16], pinky: [17, 18, 19, 20] };
export const FINGER_TH = { thumb: 'โป้ง', index: 'ชี้', middle: 'กลาง', ring: 'นาง', pinky: 'ก้อย' };
export const HAND_BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]];
const SIDES = [['l', 'left', 'ซ้าย'], ['r', 'right', 'ขวา']];
const r = (x, d = 0) => { const p = 10 ** d; return Math.round(x * p) / p; };
const clamp = (x) => Math.max(0, Math.min(100, x));
const turn = (a, b) => Math.atan2(len(cross(a, b)), dot(a, b)) * 180 / Math.PI;

// ---------- hands ----------
export function handState(h) {
  if (!h) return null;
  const w = h.w, curl = {};
  for (const [name, j] of Object.entries(FINGERS)) {
    const chain = name === 'thumb' ? j : [0, ...j]; let bend = 0;
    for (let k = 2; k < chain.length; k++) bend += turn(sub(w[chain[k - 1]], w[chain[k - 2]]), sub(w[chain[k]], w[chain[k - 1]]));
    curl[name] = r(clamp(name === 'thumb' ? (bend - 20) / 0.8 : (bend - 30) / 2.1));
  }
  const four = [curl.index, curl.middle, curl.ring, curl.pinky];
  const pinch = len(sub(w[4], w[8])) / len(sub(w[0], w[9])) < 0.35;
  const gesture = four.every((c) => c > 55) ? 'fist' : curl.index < 30 && four.slice(1).every((c) => c > 45) ? 'point'
    : curl.index < 30 && curl.middle < 30 && curl.ring > 45 && curl.pinky > 45 ? 'two_fingers'
    : four.every((c) => c < 30) ? 'open' : pinch ? 'pinch' : 'half_closed';
  return { gesture, curl };
}
export const GESTURE_TH = { fist: 'กำมือ', point: 'ชี้นิ้ว', two_fingers: 'ชูสองนิ้ว', open: 'แบมือ', pinch: 'จีบนิ้ว', half_closed: 'งอนิ้วครึ่งหนึ่ง' };

// ---------- face ----------
export function faceState(f) {
  if (!f) return null;
  const v = (n) => f.b[FACE_SHAPES.indexOf(n)] ?? 0, avg = (n) => r((v(`${n}Left`) + v(`${n}Right`)) / 2);
  return { head_yaw_deg: f.y, head_pitch_deg: f.p, head_roll_deg: f.r, smile: avg('mouthSmile'), jaw_open: v('jawOpen'), brow_up: v('browInnerUp'), brow_down: avg('browDown'), eyes_closed: avg('eyeBlink'), lips_pucker: v('mouthPucker') };
}
function faceWords(s) {
  const o = [];
  if (Math.abs(s.head_yaw_deg) >= 20) o.push(`หันหน้าไปทาง${s.head_yaw_deg > 0 ? 'ขวา' : 'ซ้าย'}ของภาพ`);
  if (Math.abs(s.head_pitch_deg) >= 15) o.push(s.head_pitch_deg > 0 ? 'เงยหน้า' : 'ก้มหน้า');
  if (s.eyes_closed > 55) o.push('หลับตา'); if (s.smile > 45) o.push('ยิ้ม'); if (s.jaw_open > 35) o.push('อ้าปาก');
  if (s.brow_up > 50) o.push('เลิกคิ้ว'); if (s.brow_down > 50) o.push('ขมวดคิ้ว');
  return o;
}

// ---------- marked objects ----------
export const aspectOf = (source) => (source?.width && source?.height ? source.width / source.height : 16 / 9);
function handCentre(f, k, aspect) {
  const h = f.h?.[k], pts = h ? [0, 5, 9, 13, 17].map((j) => h.i[j]) : null, js = k === 'l' ? [15, 17, 19] : [16, 18, 20];
  if (!pts && !(f.v[js[0]] >= MIN_VISIBILITY && isSeen(f, js[0]))) return null;
  const use = pts ?? js.map((j) => f.i[j]);
  return [use.reduce((a, p) => a + p[0], 0) / use.length * aspect, use.reduce((a, p) => a + p[1], 0) / use.length];
}
function distToOutline(q, poly) {
  let inside = poly.length > 2, best = Infinity, sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L)) : 0;
    best = Math.min(best, Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy));
    const s = Math.sign(dx * (q[1] - a[1]) - dy * (q[0] - a[0])); if (s && sign && s !== sign) inside = false; if (s) sign = s;
  }
  return inside ? 0 : best;
}
// All of this is measured in the flat picture. Metres use the body's size as the ruler.
export function objectState(f, k, aspect, elongated = null) {
  const p = f.p?.[k]; if (!p) return null;
  const flat = (q) => [q[0] * aspect, q[1]], scale = fitScale(f.i, f.w, f.v, aspect)?.scale ?? null, reach = scale ? 0.13 * scale : 0.05;
  const centres = SIDES.map(([s]) => handCentre(f, s, aspect)), near = centres.map((c) => { return c && distToOutline(c, p.o.map(flat)) < reach ? c : null; });
  const held = near[0] && near[1] ? 'both' : near[0] ? 'left' : near[1] ? 'right' : centres.every(Boolean) ? 'none' : 'unknown'; // a hand out of sight may be holding it
  const long = elongated ?? p.l >= 1.8; let tip = null, angle = null, directed = false;
  if (long) {
    const c = held === 'left' || held === 'right' ? near[0] ?? near[1] : null, [a, b] = p.e.map(flat), d = (q) => Math.hypot(q[0] - c[0], q[1] - c[1]);
    const swap = c ? d(a) > d(b) : false, from = swap ? b : a, to = swap ? a : b;
    directed = !!c; angle = Math.atan2(from[1] - to[1], to[0] - from[0]) * 180 / Math.PI; if (!directed) angle = ((angle % 180) + 180) % 180;
    if (c) tip = swap ? p.e[0] : p.e[1];
  }
  return { held, tip, angle: angle == null ? null : r(angle), directed, scale, at: p.c };
}
const HELD_TH = { left: 'อยู่ในมือซ้าย', right: 'อยู่ในมือขวา', both: 'จับสองมือ', none: 'ไม่ได้อยู่ในมือ', unknown: 'ไม่แน่ใจว่าอยู่ในมือ เพราะเห็นมือไม่ครบ' };

export function describeDetail(f, props = [], aspect = 16 / 9) {
  const out = [];
  for (const [k, , th] of SIDES) { const s = handState(f.h?.[k]); if (s) out.push(`มือ${th}: ${GESTURE_TH[s.gesture]}`); }
  if (f.f) { const w = faceWords(faceState(f.f)); if (w.length) out.push(`ใบหน้า: ${w.join(' ')}`); }
  props.forEach((o, k) => {
    if (f.p?.[k] === undefined) return;
    const s = objectState(f, k, aspect, o.long);
    out.push(`${o.name}: ${s ? [HELD_TH[s.held], s.angle != null && s.directed ? `ปลายชี้ ${s.angle}°` : ''].filter(Boolean).join(' ') : 'มองไม่เห็น'}`);
  });
  return out;
}

// Hands, face and objects are measured on fewer frames than the body. Fill short gaps: up to a quarter second for objects, which swing, half for the rest.
// One answer per recording: a kettlebell does not turn into a stick when an arm covers part of it.
export function isElongated(frames, k) { const l = frames.map((f) => f.p?.[k]?.l).filter(Boolean).sort((a, b) => a - b); return l.length ? l[l.length >> 1] >= 1.8 : false; }
export function fillGaps(frames, objectCount) {
  const mixP = (a, b, u) => a.map((x, i) => (Array.isArray(x) ? mixP(x, b[i], u) : r(x + (b[i] - x) * u, 4)));
  const run = (get, set, mix, limit = 500) => {
    let last = -1;
    frames.forEach((f, n) => {
      const v = get(f); if (v === undefined) return;
      if (last >= 0 && n - last > 1 && f.t - frames[last].t <= limit) {
        const a = get(frames[last]);
        for (let k = last + 1; k < n; k++) set(frames[k], a && v ? mix(a, v, (frames[k].t - frames[last].t) / (f.t - frames[last].t)) : null);
      }
      last = n;
    });
  };
  for (const [k] of SIDES) run((f) => f.h?.[k], (f, v) => { f.h = { ...f.h, [k]: v }; }, (a, b, u) => ({ i: mixP(a.i, b.i, u), w: mixP(a.w, b.w, u), s: Math.min(a.s, b.s) }));
  run((f) => f.f, (f, v) => { f.f = v; }, (a, b, u) => ({ y: r(a.y + (b.y - a.y) * u), p: r(a.p + (b.p - a.p) * u), r: r(a.r + (b.r - a.r) * u), b: a.b.map((x, i) => r(x + (b.b[i] - x) * u)) }));
  for (let k = 0; k < objectCount; k++) run((f) => f.p?.[k], (f, v) => { f.p = f.p ? f.p.slice() : []; f.p[k] = v; }, (a, b, u) => {
    const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]), flip = d(a.e[0], b.e[0]) + d(a.e[1], b.e[1]) > d(a.e[0], b.e[1]) + d(a.e[1], b.e[0]);
    const c = mixP(a.c, b.c, u), src = u < 0.5 ? a : b;
    return { ...src, c, e: mixP(a.e, flip ? [b.e[1], b.e[0]] : b.e, u), o: src.o.map((q) => [r(q[0] + c[0] - src.c[0], 3), r(q[1] + c[1] - src.c[1], 3)]) };
  }, 250);
}

// ---------- whole recording ----------
function segments(frames, label) {
  const segs = [];
  for (const f of frames) { const g = label(f); if (g == null) continue; const s = segs.at(-1); if (s && s.g === g && f.t - s.to < 400) s.to = f.t; else segs.push({ g, from: f.t, to: f.t }); }
  const kept = []; // drop flickers, then join what they had split
  for (const s of segs.filter((x) => x.to - x.from >= 200 || segs.length === 1)) { const q = kept.at(-1); if (q && q.g === s.g && s.from - q.to < 600) q.to = s.to; else kept.push(s); }
  return kept.map((s) => ({ what: s.g, from_s: r(s.from / 1000, 1), to_s: r(s.to / 1000, 1) }));
}

export function summarizeDetail(rec) {
  const F = rec.frames, out = {}, aspect = aspectOf(rec.source), n = F.length;
  if (F.some((f) => f.h)) {
    out.hands = {};
    for (const [k, en] of SIDES) {
      const st = F.map((f) => ({ t: f.t, s: handState(f.h?.[k]) })), seen = st.filter((x) => x.s);
      out.hands[en] = { seen_percent: r(100 * seen.length / n), ...(seen.length && {
        mean_finger_curl_percent: Object.fromEntries(Object.keys(FINGERS).map((g) => [g, r(seen.reduce((a, x) => a + x.s.curl[g], 0) / seen.length)])),
        timeline: segments(st, (x) => x.s?.gesture).slice(0, 30) }) };
    }
  }
  if (F.some((f) => f.f)) {
    const seen = F.filter((f) => f.f).map((f) => ({ t: f.t, s: faceState(f.f) })), range = (k) => [Math.min(...seen.map((x) => x.s[k])), Math.max(...seen.map((x) => x.s[k]))];
    out.face = { seen_percent: r(100 * seen.length / n) }; // a few stray glimpses say nothing about the face
    if (seen.length >= n * 0.1) Object.assign(out.face, { head_yaw_range_deg: range('head_yaw_deg'), head_pitch_range_deg: range('head_pitch_deg'),
      strongest: Object.fromEntries(['smile', 'jaw_open', 'brow_up', 'brow_down', 'eyes_closed', 'lips_pucker'].map((k) => { const m = seen.reduce((a, x) => (x.s[k] > a.s[k] ? x : a)); return [k, { percent: m.s[k], at_s: r(m.t / 1000, 1) }]; })) });
  }
  if (rec.props?.length) out.objects = rec.props.map((o, k) => {
    const st = F.map((f) => ({ t: f.t, f, s: objectState(f, k, aspect, o.long) })), measured = F.filter((f) => f.p && f.t >= (o.from ?? 0)).length, seen = st.filter((x) => x.s);
    const base = { name: o.name, ...(o.from > 0 && { marked_from_s: r(o.from / 1000, 1) }), seen_percent: measured ? r(100 * seen.length / measured) : 0 }; if (!seen.length) return base;
    const share = (h) => r(100 * seen.filter((x) => x.s.held === h).length / seen.length), fast = [];
    for (let i = 1; i < st.length; i++) { // speed over about 100 ms, so one shaky outline does not count as a swing
      const b = st[i]; if (!b.s) continue; let j = i - 1; while (j > 0 && b.t - st[j].t < 90) j--; const a = st[j], dt = b.t - a.t; if (!a.s || dt > 250 || dt < 60) continue;
      const useTip = a.s.tip && b.s.tip && a.s.held === b.s.held, p = useTip ? a.s.tip : a.s.at, q = useTip ? b.s.tip : b.s.at, sc = ((a.s.scale ?? 0) + (b.s.scale ?? 0)) / 2;
      const d = Math.hypot((q[0] - p[0]) * aspect, q[1] - p[1]) / dt * 1000; fast.push({ t: (a.t + b.t) / 2, v: a.s.scale && b.s.scale ? d / sc : null, d });
    }
    const top = fast.length ? fast.reduce((a, x) => (x.d > a.d ? x : a)) : null, ax = (d) => { const v = seen.map((x) => x.s.at[d]); return [r(Math.min(...v), 2), r(Math.max(...v), 2)]; };
    return { ...base, held_percent: { left: share('left'), right: share('right'), both: share('both'), none: share('none'), unknown_hand_hidden: share('unknown') },
      picture_range: { x_left_to_right: ax(0), y_top_to_bottom: ax(1) },
      ...(top && { fastest: { at_s: r(top.t / 1000, 2), ...(top.v != null && { about_m_per_s: r(top.v, 1) }) } }),
      lost: segments(F.map((f) => ({ t: f.t, x: f.p && f.t >= (o.from ?? 0) && !f.p[k] })), (x) => (x.x ? 'lost' : null)).map(({ from_s, to_s }) => [from_s, to_s]).slice(0, 20) };
  });
  return out;
}

const COLS = {
  hands: { head: () => SIDES.flatMap(([, en]) => [`${en}_gesture`, ...Object.keys(FINGERS).map((g) => `${en}_${g}_curl`)]), row: (f) => SIDES.flatMap(([k]) => { const s = handState(f.h?.[k]); return s ? [s.gesture, ...Object.values(s.curl)] : Array(6).fill(''); }) },
  face: { head: () => ['head_yaw_deg', 'head_pitch_deg', 'head_roll_deg', 'smile', 'jaw_open', 'brow_up', 'brow_down', 'eyes_closed', 'lips_pucker'], row: (f) => { const s = faceState(f.f); return s ? Object.values(s) : Array(9).fill(''); } },
  objects: { head: (rec) => (rec.props ?? []).flatMap((_, k) => ['x', 'y', 'held_by', 'tip_x', 'tip_y', 'angle_deg'].map((c) => `object${k + 1}_${c}`)), row: (f, rec) => (rec.props ?? []).flatMap((o, k) => { const s = objectState(f, k, aspectOf(rec.source), o.long); return s ? [...s.at, s.held, ...(s.tip ?? ['', '']), s.angle ?? ''] : Array(6).fill(''); }) },
};
export const detailHead = (rec, include) => include.flatMap((k) => COLS[k].head(rec));
export const detailRow = (f, rec, include) => include.flatMap((k) => COLS[k].row(f, rec));
export const detailKinds = (rec) => [rec.frames.some((f) => f.h) && 'hands', rec.frames.some((f) => f.f) && 'face', rec.props?.length && 'objects'].filter(Boolean);

export const DETAIL_NOTES = {
  hands: 'นิ้ว: curl 0 = เหยียด 100 = งอสุด นิ้วที่ถูกอุปกรณ์หรือมืออีกข้างบังเป็นค่าที่โมเดลเดา',
  face: 'ใบหน้า: ค่า 0-100 คือการขยับกล้ามเนื้อ ไม่ใช่อารมณ์ อย่าสรุปความรู้สึกจากค่านี้',
  objects: 'อุปกรณ์: ผู้ใช้มาร์คและตั้งชื่อเอง "อยู่ในมือ" คือเห็นมือชิดกับชิ้นที่มาร์ค unknown = เห็นมือไม่ครบ ห้ามสรุปว่าไม่ได้ถือ x,y เป็นสัดส่วนของภาพ 0-1 (y มากขึ้น = ต่ำลง) มุมวัดบนภาพ 0 = ชี้ขวาของภาพ 90 = ชี้ขึ้น ไม่รู้ความลึก ความเร็วเป็นค่าประมาณ และต่ำกว่าจริงเมื่อเคลื่อนเข้าหาหรือออกจากกล้อง',
};
export function detailText(rec) {
  const s = summarizeDetail(rec), o = [];
  if (s.hands) {
    o.push('', '## มือ');
    for (const [, en, th] of SIDES) { const h = s.hands[en]; o.push(`- มือ${th}: เห็น ${h.seen_percent}% ของเวลา${h.timeline?.length ? `; ${h.timeline.slice(0, 12).map((x) => `${x.from_s}-${x.to_s}s ${GESTURE_TH[x.what]}`).join(', ')}` : ''}`); if (h.mean_finger_curl_percent) o.push(`  งอเฉลี่ย: ${Object.entries(h.mean_finger_curl_percent).map(([g, v]) => `${FINGER_TH[g]} ${v}%`).join(', ')}`); }
  }
  if (s.face && !s.face.strongest) o.push('', '## ใบหน้า', `- เห็นแค่ ${s.face.seen_percent}% ของเวลา ไม่พอสรุป`);
  else if (s.face) o.push('', '## ใบหน้า', `- เห็น ${s.face.seen_percent}% ของเวลา, หันศีรษะ ${s.face.head_yaw_range_deg.join(' ถึง ')}° (บวก = ขวาของภาพ), ก้มเงย ${s.face.head_pitch_range_deg.join(' ถึง ')}° (บวก = เงย)`, `- ค่าสูงสุด: ${Object.entries(s.face.strongest).map(([k, v]) => `${k} ${v.percent}% ที่ ${v.at_s}s`).join(', ')}`);
  if (s.objects) {
    o.push('', '## อุปกรณ์ที่มาร์คไว้');
    s.objects.forEach((x, k) => {
      o.push(`- object${k + 1} = ${x.name}: เห็น ${x.seen_percent}% ของเวลา${x.marked_from_s ? `ที่ติดตาม (มาร์คที่วินาที ${x.marked_from_s} ก่อนหน้านั้นไม่มีข้อมูล)` : ''}`); if (!x.held_percent) return; const h = x.held_percent;
      o.push(`  อยู่ในมือซ้าย ${h.left}%, มือขวา ${h.right}%, สองมือ ${h.both}%, ไม่ได้อยู่ในมือ ${h.none}%, ไม่แน่ใจเพราะเห็นมือไม่ครบ ${h.unknown_hand_hidden}%`);
      if (x.fastest) o.push(`  เร็วสุดที่ ${x.fastest.at_s}s${x.fastest.about_m_per_s != null ? ` ประมาณ ${x.fastest.about_m_per_s} ม./วินาที` : ''}`);
      if (x.lost.length) o.push(`  มองไม่เห็นช่วง: ${x.lost.map((q) => `${q[0]}-${q[1]}s`).join(', ')}`);
    });
  }
  return o;
}
