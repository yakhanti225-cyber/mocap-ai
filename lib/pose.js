// Shared by the browser page, the server and the MCP server. No dependencies.
// World landmarks come from MediaPipe: metres, origin at mid-hip,
// x = image right, y = down, z = away from the camera.

import { describeDetail, summarizeDetail, detailHead, detailRow, detailKinds, detailText, DETAIL_NOTES, aspectOf } from './detail.js';

export const LANDMARKS = [
  'nose', 'left_eye_inner', 'left_eye', 'left_eye_outer', 'right_eye_inner', 'right_eye', 'right_eye_outer',
  'left_ear', 'right_ear', 'mouth_left', 'mouth_right', 'left_shoulder', 'right_shoulder', 'left_elbow',
  'right_elbow', 'left_wrist', 'right_wrist', 'left_pinky', 'right_pinky', 'left_index', 'right_index',
  'left_thumb', 'right_thumb', 'left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle',
  'right_ankle', 'left_heel', 'right_heel', 'left_foot_index', 'right_foot_index',
];
export const L = Object.fromEntries(LANDMARKS.map((n, i) => [n, i]));

export const BONES = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15], [15, 19], [23, 25], [25, 27], [27, 31], [27, 29],
  [12, 14], [14, 16], [16, 20], [24, 26], [26, 28], [28, 32], [28, 30],
];

export const MIN_VISIBILITY = 0.5;

// Interior angle at the middle joint. 180 = straight.
const TRIPLES = {
  left_elbow: [11, 13, 15], right_elbow: [12, 14, 16],
  left_shoulder: [23, 11, 13], right_shoulder: [24, 12, 14],
  left_hip: [11, 23, 25], right_hip: [12, 24, 26],
  left_knee: [23, 25, 27], right_knee: [24, 26, 28],
  left_ankle: [25, 27, 31], right_ankle: [26, 28, 32],
};
export const ANGLES = [...Object.keys(TRIPLES), 'trunk_lean'];
export const ANGLE_VERTEX = Object.fromEntries(Object.entries(TRIPLES).map(([k, v]) => [k, v[1]]));
export const ANGLE_TH = {
  left_elbow: 'ศอกซ้าย', right_elbow: 'ศอกขวา', left_shoulder: 'ไหล่ซ้าย', right_shoulder: 'ไหล่ขวา',
  left_hip: 'สะโพกซ้าย', right_hip: 'สะโพกขวา', left_knee: 'เข่าซ้าย', right_knee: 'เข่าขวา',
  left_ankle: 'ข้อเท้าซ้าย', right_ankle: 'ข้อเท้าขวา', trunk_lean: 'ลำตัวเอน',
};

// ---------- vectors ----------
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a) => { const l = len(a); return l > 1e-9 ? mul(a, 1 / l) : [0, 0, 0]; };
const DEG = 180 / Math.PI;
const between = (a, b) => Math.atan2(len(cross(a, b)), dot(a, b)) * DEG;
const r = (x, d = 0) => { const p = 10 ** d; return Math.round(x * p) / p; };

// MediaPipe axes -> Y up, Z toward the camera. A proper rotation, so left stays left.
export const toYUp = (p) => [p[0], -p[1], -p[2]];

// ---------- one frame ----------
// frame = { t: ms, w: [[x,y,z] x33], v: [visibility x33], i: [[x,y] x33, 0..1], root: [x,y,toward camera] metres }

// A joint counts as seen only when the model is confident AND it is inside the picture;
// outside it, MediaPipe extrapolates.
export function isSeen(f, j) {
  if (f.v[j] < MIN_VISIBILITY) return false;
  const p = f.i?.[j];
  return !p || (p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1);
}

export function bodyAxes(f) {
  const p = (j) => toYUp(f.w[j]);
  const up = norm(sub(mid(p(11), p(12)), mid(p(23), p(24))));
  const left = norm(sub(add(p(11), p(23)), add(p(12), p(24))));
  const forward = norm(cross(left, up));
  return { up, left, forward };
}

export function computeAngles(f) {
  const out = {};
  for (const [name, [a, b, c]] of Object.entries(TRIPLES)) {
    out[name] = [a, b, c].every((j) => isSeen(f, j))
      ? r(between(sub(f.w[a], f.w[b]), sub(f.w[c], f.w[b])), 1) : null;
  }
  out.trunk_lean = [11, 12, 23, 24].every((j) => isSeen(f, j))
    ? r(between(bodyAxes(f).up, [0, 1, 0]), 1) : null;
  return out;
}

// 0 = facing the camera, 90 = turned so the body faces image right, 180 = back to the camera.
export function facing(f) {
  const { forward } = bodyAxes(f);
  const yaw = Math.atan2(forward[0], forward[2]) * DEG;
  const a = Math.abs(yaw);
  const label = a < 30 ? 'toward_camera' : a > 150 ? 'away_from_camera'
    : a < 60 ? (yaw > 0 ? 'toward_camera_turned_image_right' : 'toward_camera_turned_image_left')
    : a > 120 ? (yaw > 0 ? 'away_turned_image_right' : 'away_turned_image_left')
    : (yaw > 0 ? 'image_right' : 'image_left');
  return { yaw: r(yaw), label };
}
const FACING_TH = {
  toward_camera: 'หันหน้าเข้ากล้อง', away_from_camera: 'หันหลังให้กล้อง',
  toward_camera_turned_image_right: 'หันหน้าเฉียงไปทางขวาของภาพ', toward_camera_turned_image_left: 'หันหน้าเฉียงไปทางซ้ายของภาพ',
  away_turned_image_right: 'หันหลังเฉียงไปทางขวาของภาพ', away_turned_image_left: 'หันหลังเฉียงไปทางซ้ายของภาพ',
  image_right: 'หันข้างไปทางขวาของภาพ', image_left: 'หันข้างไปทางซ้ายของภาพ',
};

export function describePose(f, angles = computeAngles(f)) {
  const out = [];
  const seenTorso = [11, 12, 23, 24].every((j) => isSeen(f, j));
  if (seenTorso) {
    out.push(FACING_TH[facing(f).label]);
    const yaw = Math.abs(facing(f).yaw);
    const { up, forward } = bodyAxes(f);
    // Seen from the front or back, an upright person already reads about 15 degrees of forward lean.
    const sideways = Math.abs(up[0]);
    if (angles.trunk_lean >= ((yaw < 60 || yaw > 120) && sideways < 0.26 ? 25 : 15)) {
      const flat = norm([forward[0], 0, forward[2]]);
      const fwd = dot(up, flat);
      const side = Math.sqrt(Math.max(0, 1 - up[1] ** 2 - fwd ** 2));
      out.push(`ลำตัวเอน${Math.abs(fwd) >= side ? (fwd > 0 ? 'ไปข้างหน้า' : 'ไปข้างหลัง') : 'ไปด้านข้าง'} ${r(angles.trunk_lean)}°`);
    } else out.push('ลำตัวตั้งตรง');
  }
  for (const [side, th] of [['left', 'ซ้าย'], ['right', 'ขวา']]) {
    const y = (n) => -f.w[L[`${side}_${n}`]][1];
    if (['wrist', 'shoulder'].every((n) => isSeen(f, L[`${side}_${n}`]))) {
      if (y('wrist') > -f.w[0][1] + 0.05) out.push(`มือ${th}ยกเหนือศีรษะ`);
      else if (y('wrist') > y('shoulder')) out.push(`มือ${th}สูงกว่าไหล่`);
    }
  }
  const lk = angles.left_knee, rk = angles.right_knee;
  const bend = (k) => (k < 100 ? 'งอมาก' : k < 150 ? 'งอ' : 'เกือบตรง');
  if (lk != null && rk != null && bend(lk) === bend(rk)) out.push(`เข่าทั้งสองข้าง${bend(lk)}`);
  else {
    if (lk != null) out.push(`เข่าซ้าย${bend(lk)}`);
    if (rk != null) out.push(`เข่าขวา${bend(rk)}`);
  }
  return out;
}

// Weak-perspective estimate of where the hips are, in metres from the picture centre (y up).
// Depth is not recoverable from one camera, so there is no z.
export function estimateRoot(img, world, vis, aspect) {
  const fit = fitScale(img, world, vis, aspect); if (!fit) return null;
  const hx = (img[23][0] + img[24][0]) / 2 * aspect, hy = (img[23][1] + img[24][1]) / 2;
  // third value: toward the camera, assuming a usual webcam or phone lens. Bigger on screen = closer.
  return [(hx - aspect / 2) / fit.scale, -(hy - 0.5) / fit.scale, -(aspect >= 1 ? 1.3 : 0.75) / fit.scale];
}
export function fitScale(img, world, vis, aspect) {
  const js = [11, 12, 23, 24, 25, 26, 0].filter((j) => vis[j] >= MIN_VISIBILITY);
  if (js.length < 4) return null;
  let mi = [0, 0], mw = [0, 0];
  for (const j of js) { mi[0] += img[j][0] * aspect; mi[1] += img[j][1]; mw[0] += world[j][0]; mw[1] += world[j][1]; }
  mi = mi.map((x) => x / js.length); mw = mw.map((x) => x / js.length);
  let num = 0, den = 0;
  for (const j of js) {
    const wx = world[j][0] - mw[0], wy = world[j][1] - mw[1];
    num += wx * (img[j][0] * aspect - mi[0]) + wy * (img[j][1] - mi[1]);
    den += wx * wx + wy * wy;
  }
  const scale = num / den; // picture heights per metre
  return scale > 0.02 ? { scale } : null;
}

// True when the torso teleports between two neighbouring frames: a cut in an edited clip, or the
// tracker switching to someone else. i1/i2 are image landmarks.
export function isJump(i1, i2) {
  const torso = (i) => [(i[11][0] + i[12][0] + i[23][0] + i[24][0]) / 4, (i[11][1] + i[12][1] + i[23][1] + i[24][1]) / 4,
    Math.hypot(i[11][0] + i[12][0] - i[23][0] - i[24][0], i[11][1] + i[12][1] - i[23][1] - i[24][1]) / 2];
  const a = torso(i1), b = torso(i2);
  return Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.085 || Math.abs(Math.log((b[2] + 0.02) / (a[2] + 0.02))) > 0.4;
}

// ---------- One Euro filter over a whole pose ----------
export class PoseSmoother {
  constructor({ minCutoff = 1.5, beta = 1.2, dCutoff = 1 } = {}) { Object.assign(this, { minCutoff, beta, dCutoff }); this.reset(); }
  reset() { this.x = null; this.dx = null; this.t = null; }
  next(values, tMs) {
    if (this.x === null || tMs <= this.t || tMs - this.t > 500) {
      this.x = values.slice(); this.dx = values.map(() => 0); this.t = tMs; return values.slice();
    }
    const dt = (tMs - this.t) / 1000; this.t = tMs;
    const alpha = (fc) => 1 / (1 + 1 / (2 * Math.PI * fc * dt));
    const ad = alpha(this.dCutoff);
    for (let k = 0; k < values.length; k++) {
      this.dx[k] += ad * ((values[k] - this.x[k]) / dt - this.dx[k]);
      this.x[k] += alpha(this.minCutoff + this.beta * Math.abs(this.dx[k])) * (values[k] - this.x[k]);
    }
    return this.x.slice();
  }
}

// ---------- whole recording ----------
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];

export function angleSeries(rec) { return rec.frames.map((f) => ({ t: f.t, a: computeAngles(f) })); }

function countReps(series, name, lo, hi) {
  const pts = series.filter((s) => s.a[name] != null);
  const start = pts[0].a[name];
  const restHigh = Math.abs(start - hi) <= Math.abs(start - lo);
  const depth = (x) => (restHigh ? (hi - x) : (x - lo)) / (hi - lo); // 0 at rest, 1 at full effort
  const reps = []; let cur = null;
  for (const p of pts) {
    const d = depth(p.a[name]);
    if (!cur && d > 0.65) cur = { t: p.t, d, peak: p.a[name] };
    else if (cur) {
      if (d > cur.d) cur = { t: p.t, d, peak: p.a[name] };
      if (d < 0.35) { reps.push({ peak_at_s: r(cur.t / 1000, 2), peak_deg: r(cur.peak) }); cur = null; }
    }
  }
  return { reps, unfinished: !!cur };
}

function pickKeyPoses(series, want) {
  const diff = (a, b) => {
    let s = 0, n = 0;
    for (const k of ANGLES) if (a[k] != null && b[k] != null) { s += (a[k] - b[k]) ** 2; n++; }
    return n >= 4 ? Math.sqrt(s / n) : 0;
  };
  const usable = series.map((s, i) => i).filter((i) => ANGLES.filter((k) => series[i].a[k] != null).length >= 4);
  if (!usable.length) return [];
  const picked = [usable[0]];
  while (picked.length < want) {
    let best = -1, bestD = 8; // ignore poses that differ by less than 8 degrees on average
    for (const i of usable) {
      const d = Math.min(...picked.map((p) => diff(series[i].a, series[p].a)));
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best < 0) break;
    picked.push(best);
  }
  return picked.sort((a, b) => a - b);
}

export function summarize(rec, { keyPoses = 8 } = {}) {
  const series = angleSeries(rec);
  const n = series.length;
  const base = {
    id: rec.id, name: rec.name, created_at: rec.createdAt, source: rec.source,
    duration_s: r(rec.durationMs / 1000, 2), frames: n,
    average_fps: rec.durationMs > 0 ? r(n / (rec.durationMs / 1000), 1) : 0,
    person_detected_percent: rec.framesSeen ? r(100 * n / rec.framesSeen) : null,
  };
  if (!n) return { ...base, warnings: ['ไม่พบคนในภาพ'], joint_angles_deg: {}, key_poses: [] };

  const stats = {}; const ranges = [];
  for (const k of ANGLES) {
    const pts = series.filter((s) => s.a[k] != null);
    if (!pts.length) { stats[k] = { seen_percent: 0 }; continue; }
    const sorted = pts.map((p) => p.a[k]).sort((a, b) => a - b);
    const lo = pts.reduce((m, p) => (p.a[k] < m.a[k] ? p : m)), hi = pts.reduce((m, p) => (p.a[k] > m.a[k] ? p : m));
    const seen = pts.length / n;
    stats[k] = {
      min: r(lo.a[k]), min_at_s: r(lo.t / 1000, 2), max: r(hi.a[k]), max_at_s: r(hi.t / 1000, 2),
      mean: r(sorted.reduce((a, b) => a + b, 0) / sorted.length), seen_percent: r(100 * seen),
    };
    const p5 = pct(sorted, 0.05), p95 = pct(sorted, 0.95);
    if (seen >= 0.6 && k !== 'trunk_lean') ranges.push({ k, p5, p95, range: p95 - p5 });
  }
  ranges.sort((a, b) => b.range - a.range);
  const main = ranges[0]?.range >= 25 ? ranges[0] : null;
  let repetition = null;
  if (main) {
    const { reps, unfinished } = countReps(series, main.k, main.p5, main.p95);
    repetition = { measured_at: main.k, typical_range_deg: [r(main.p5), r(main.p95)], count: reps.length, unfinished_at_end: unfinished, reps };
  }

  const roots = rec.frames.filter((f) => f.root);
  const spread = (d) => { const s = roots.map((f) => f.root[d]).sort((a, b) => a - b); return r(pct(s, 0.98) - pct(s, 0.02), 2); };
  const hips = roots.length > 5 ? { side_to_side_m: spread(0), up_down_m: spread(1) } : null;

  const warnings = [];
  const poor = ANGLES.filter((k) => stats[k].seen_percent < 60);
  if (poor.length) warnings.push(`มองเห็นไม่พอ (ต่ำกว่า 60% ของเวลา): ${poor.map((k) => ANGLE_TH[k]).join(', ')}`);
  if (base.person_detected_percent != null && base.person_detected_percent < 90) warnings.push(`เจอคนเพียง ${base.person_detected_percent}% ของเฟรม`);
  const jumps = rec.frames.filter((f, k) => k && f.t - rec.frames[k - 1].t <= 70 && isJump(rec.frames[k - 1].i, f.i)).map((f) => r(f.t / 1000, 1));
  if (jumps.length) warnings.push(`ภาพกระโดดที่วินาที ${jumps.slice(0, 12).join(', ')}${jumps.length > 12 ? ' และอื่นๆ' : ''} อาจเป็นการตัดภาพหรือเปลี่ยนคน ค่าต่ำสุด สูงสุด และจำนวนครั้งใกล้จุดเหล่านี้เชื่อถือไม่ได้`);
  if (base.average_fps && base.average_fps < 12) warnings.push(`เฟรมเรตต่ำ (${base.average_fps} fps) ท่าเร็วอาจขาดช่วง`);

  return {
    ...base, warnings, main_movement: repetition, hip_travel_estimate: hips, joint_angles_deg: stats, ...summarizeDetail(rec),
    key_poses: pickKeyPoses(series, keyPoses).map((i) => ({
      t_s: r(series[i].t / 1000, 2), description: [...describePose(rec.frames[i], series[i].a), ...describeDetail(rec.frames[i], rec.props, aspectOf(rec.source))],
      facing_yaw_deg: facing(rec.frames[i]).yaw,
      angles_deg: Object.fromEntries(ANGLES.map((k) => [k, series[i].a[k] == null ? null : r(series[i].a[k])])),
    })),
  };
}

// Frames thinned to `fps` within [start, end] seconds, never more than maxRows.
export function sampleFrames(rec, { start = 0, end = Infinity, fps = 5, maxRows = 300 } = {}) {
  const inRange = rec.frames.filter((f) => f.t / 1000 >= start && f.t / 1000 <= end);
  const pick = (rate) => {
    const out = []; let next = -Infinity;
    for (const f of inRange) if (f.t >= next - 1) { out.push(f); next = Math.max(next + 1000 / rate, f.t + 500 / rate); }
    return out;
  };
  let rate = fps, rows = pick(rate);
  while (rows.length > maxRows) { rate *= Math.min(0.95, maxRows / rows.length); rows = pick(rate); }
  return { rows, fps: r(rate, 2), reduced: rate !== fps };
}

export function framesToCsv(rows, { angles = ANGLES, positions = [], include = [], rec = {} } = {}) {
  const head = ['t_s', ...angles, ...positions.flatMap((p) => [`${p}_x`, `${p}_y`, `${p}_z`]), ...detailHead(rec, include)];
  const lines = rows.map((f) => {
    const a = computeAngles(f);
    return [r(f.t / 1000, 2), ...angles.map((k) => (a[k] == null ? '' : r(a[k]))),
      ...positions.flatMap((p) => (isSeen(f, L[p]) ? toYUp(f.w[L[p]]).map((x) => r(x, 3)) : ['', '', ''])), ...detailRow(f, rec, include)].join(',');
  });
  return [head.join(','), ...lines].join('\n');
}

export const DATA_NOTES = [
  'มุมข้อต่อเป็นองศา 180 = เหยียดตรง, ค่ายิ่งน้อยยิ่งงอ; ไหล่: มุมระหว่างลำตัวกับต้นแขน 0 = แขนแนบตัว',
  'trunk_lean: 0 = ลำตัวตั้งตรง; ซ้าย/ขวา หมายถึงซ้าย/ขวาของคนในภาพ',
  'ช่องว่างหรือ null = มองไม่เห็นข้อนั้นชัดพอ ห้ามเดาค่า',
  'วัดจากกล้องตัวเดียว ความลึกเป็นค่าประมาณ ปกติคลาดเคลื่อนหลายองศา แต่ถ้าแขน ขา หรือลำตัวชี้เข้าหาหรือออกจากกล้อง อาจผิดได้หลายสิบองศา',
  'อย่าสรุปว่าซ้ายกับขวาไม่เท่ากัน หรือหลังเอนเล็กน้อย จากมุมกล้องเดียว เพราะอาจเกิดจากมุมกล้อง ถ้าต้องดูความลึกของสควอตหรือแนวหลัง ให้แนะนำผู้ใช้ถ่ายจากด้านข้าง',
  'ไม่ใช่เครื่องมือแพทย์',
];

export function buildAiText(rec, question = '') {
  const s = summarize(rec);
  const o = ['# ข้อมูลการเคลื่อนไหวจาก motion capture', ''];
  o.push(question.trim() || (rec.source?.kind === 'image' ? 'ช่วยวิเคราะห์ท่าทางในรูปนี้: ทำท่าอะไร และควรปรับอะไร' : 'ช่วยวิเคราะห์การเคลื่อนไหวนี้: ทำท่าอะไร ทำได้ดีตรงไหน และควรปรับอะไร'), '');
  o.push('## วิธีอ่านข้อมูล', ...[...DATA_NOTES, ...detailKinds(rec).map((k) => DETAIL_NOTES[k])].map((x) => `- ${x}`), '');
  o.push('## ภาพรวม', `- ชื่อ: ${s.name}`, s.source?.kind === 'image' ? '- ที่มา: รูปภาพ 1 รูป เป็นท่านิ่ง ไม่มีข้อมูลการเคลื่อนไหว' : `- ยาว ${s.duration_s} วินาที, ${s.frames} เฟรม (${s.average_fps} fps)`);
  if (s.main_movement) {
    const m = s.main_movement;
    o.push(`- ข้อที่ขยับมากที่สุด: ${ANGLE_TH[m.measured_at]} (${m.measured_at}) ช่วง ${m.typical_range_deg.join('–')}°`);
    o.push(`- นับรอบได้ ${m.count} ครั้ง${m.reps.length ? `: ${m.reps.map((x) => `${x.peak_at_s}s (${x.peak_deg}°)`).join(', ')}` : ''}${m.unfinished_at_end ? ' และมีรอบที่ยังไม่จบตอนท้าย' : ''}`);
  }
  if (s.hip_travel_estimate) o.push(`- สะโพกเคลื่อนที่โดยประมาณ: ขึ้นลง ${s.hip_travel_estimate.up_down_m} ม., ซ้ายขวา ${s.hip_travel_estimate.side_to_side_m} ม.`);
  for (const w of s.warnings) o.push(`- คำเตือน: ${w}`);
  if (s.frames) {
    o.push('', '## มุมข้อต่อ (องศา)', 'joint,min,min_at_s,max,max_at_s,mean,seen_percent');
    for (const [k, v] of Object.entries(s.joint_angles_deg)) o.push([k, v.min, v.min_at_s, v.max, v.max_at_s, v.mean, v.seen_percent].map((x) => x ?? '').join(','));
    o.push(...detailText(rec));
    o.push('', '## ท่าสำคัญ');
    for (const k of s.key_poses) o.push(`- ${k.t_s}s: ${k.description.join(', ')}`);
    const { rows, fps } = sampleFrames(rec, { fps: 5, maxRows: 120 });
    o.push('', `## มุมตามเวลา (${fps} แถวต่อวินาที)`, framesToCsv(rows));
    if (rec.props?.length) o.push('', '## ตำแหน่งอุปกรณ์ตามเวลา', framesToCsv(rows, { angles: [], include: ['objects'], rec }));
  }
  return o.join('\n');
}
