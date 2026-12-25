import test from 'node:test';
import assert from 'node:assert/strict';
import { L, computeAngles, facing, summarize, sampleFrames, framesToCsv, buildAiText, describePose, toYUp, sub, norm, dot, mid } from '../lib/pose.js';
import { toBVH } from '../lib/bvh.js';
import { handState, objectState, summarizeDetail, fillGaps } from '../lib/detail.js';

// A person facing the camera (their left is image right). knee = interior knee angle.
export function person(t, { knee = 180, turn = 0 } = {}) {
  const w = Array.from({ length: 33 }, () => [0, -0.6, -0.05]);
  const set = (n, x, y, z = 0) => { w[L[n]] = [x, y, z]; };
  set('nose', 0, -0.65, -0.12);
  const b = (180 - knee) / 2 * Math.PI / 180;
  for (const [s, x] of [['left', 1], ['right', -1]]) {
    set(`${s}_ear`, 0.07 * x, -0.65); set(`${s}_shoulder`, 0.18 * x, -0.5); set(`${s}_elbow`, 0.2 * x, -0.22, 0.02); set(`${s}_wrist`, 0.22 * x, 0.02, -0.04);
    set(`${s}_index`, 0.22 * x, 0.1, -0.06); set(`${s}_pinky`, 0.23 * x, 0.1, -0.02); set(`${s}_hip`, 0.1 * x, 0);
    set(`${s}_knee`, 0.1 * x, 0.42 * Math.cos(b), -0.42 * Math.sin(b)); set(`${s}_ankle`, 0.1 * x, 0.84 * Math.cos(b), 0);
    set(`${s}_foot_index`, 0.12 * x, 0.84 * Math.cos(b) + 0.06, -0.16);
  }
  const c = Math.cos(turn), q = Math.sin(turn);
  const rw = w.map(([x, y, z]) => [x * c - z * q, y, x * q + z * c]);
  return { t, w: rw, v: Array(33).fill(1), i: rw.map(([x, y]) => [0.5 + x * 0.4, 0.5 + y * 0.4]), root: [0, 0] };
}
const rec = (frames) => ({ id: 'x', name: 'test', createdAt: '', source: {}, durationMs: frames.at(-1).t, framesSeen: frames.length, frames });
const squats = (n) => rec(Array.from({ length: n * 60 + 1 }, (_, k) => person(k * 1000 / 30, { knee: 130 + 45 * Math.cos(k / 60 * 2 * Math.PI) })));

test('angles, facing and unseen joints', () => {
  const f = person(0, { knee: 90 }); assert.ok(Math.abs(computeAngles(f).left_knee - 90) < 0.2);
  assert.equal(facing(f).label, 'toward_camera'); assert.equal(facing(person(0, { turn: Math.PI })).label, 'away_from_camera');
  f.v[L.left_ankle] = 0.2; assert.equal(computeAngles(f).left_knee, null); assert.notEqual(computeAngles(f).right_knee, null);
  f.i[L.right_ankle] = [0.5, 1.1]; assert.equal(computeAngles(f).right_knee, null);
  const leaning = (deg, turn) => { const a = deg * Math.PI / 180, g = person(0); for (const j of [0, 7, 8, 11, 12, 13, 14, 15, 16]) { const [x, y, z] = g.w[j]; g.w[j] = [x, y * Math.cos(a), y * Math.sin(a) + z]; }
    const c = Math.cos(turn), q = Math.sin(turn); g.w = g.w.map(([x, y, z]) => [x * c - z * q, y, x * q + z * c]); return describePose(g).join(); };
  assert.ok(leaning(18, 0).includes('ตั้งตรง')); assert.ok(leaning(35, 0).includes('ไปข้างหน้า')); assert.ok(leaning(18, Math.PI / 2).includes('ไปข้างหน้า'));
  assert.ok(describePose(person(0, { knee: 85 })).includes('เข่าทั้งสองข้างงอมาก'));
});
test('repetitions and key poses', () => {
  const s = summarize(squats(4)); assert.equal(s.main_movement.count, 4); assert.ok(s.key_poses.length >= 2 && s.key_poses.length <= 8);
  const still = summarize(rec([0, 33, 66].map((t) => person(t)))); assert.equal(still.main_movement, null); assert.equal(still.key_poses.length, 1);
});
test('a camera cut is reported, normal motion is not', () => {
  const a = squats(2); assert.ok(!summarize(a).warnings.some((w) => w.includes('ภาพกระโดด')));
  a.frames.slice(60).forEach((f) => { f.i = f.i.map(([x, y]) => [x + 0.2, y]); }); assert.ok(summarize(a).warnings.some((w) => w.includes('ภาพกระโดดที่วินาที 2 ')));
});
test('a single picture works end to end', () => {
  const p = { ...rec([person(0, { knee: 90 })]), source: { kind: 'image' } }; const text = buildAiText(p);
  assert.ok(text.includes('รูปภาพ 1 รูป') && text.includes('left_knee,90') && !/NaN|undefined|Infinity/.test(text)); assert.equal(summarize(p).key_poses.length, 1);
  assert.equal(readBVH(toBVH(p)).rows.length, 1);
});
test('sampling honours range, rate and row cap', () => {
  const r = squats(4); const a = sampleFrames(r, { start: 1, end: 3, fps: 5 }); assert.ok(Math.abs(a.rows.length - 11) <= 1, String(a.rows.length));
  assert.ok(sampleFrames(r, { fps: 60, maxRows: 50 }).rows.length <= 50); assert.equal(sampleFrames(r, { fps: 1000, maxRows: Infinity }).rows.length, r.frames.length);
  assert.equal(framesToCsv(a.rows).split('\n').length, a.rows.length + 1); assert.ok(buildAiText(r, 'คำถาม').includes('คำถาม'));
});

// Independent BVH reader: parse the text, run forward kinematics, compare bone directions with the source.
export function readBVH(text) {
  const [h, m] = text.split('MOTION'); const joints = [], stack = []; let end = false;
  for (const line of h.split('\n').map((x) => x.trim())) {
    const w = line.split(/\s+/);
    if (w[0] === 'ROOT' || w[0] === 'JOINT') { joints.push({ name: w[1], parent: stack.at(-1) ?? null }); stack.push(joints.length - 1); }
    else if (w[0] === 'End') { end = true; stack.push(-1); }
    else if (w[0] === '}') { stack.pop(); end = false; }
    else if (w[0] === 'OFFSET' && !end) joints.at(-1).offset = w.slice(1).map(Number);
    else if (w[0] === 'CHANNELS') joints.at(-1).ch = w.slice(2);
  }
  const rows = m.trim().split('\n').slice(2).map((x) => x.trim().split(/\s+/).map(Number));
  const M = (a, b) => a.map((r) => [0, 1, 2].map((j) => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]));
  const R = { X: (c, s) => [[1, 0, 0], [0, c, -s], [0, s, c]], Y: (c, s) => [[c, 0, s], [0, 1, 0], [-s, 0, c]], Z: (c, s) => [[c, -s, 0], [s, c, 0], [0, 0, 1]] };
  const frames = rows.map((row) => {
    let k = 0; const g = [], pos = {};
    for (const j of joints) {
      let m3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]; const t = [0, 0, 0];
      for (const c of j.ch) { const v = row[k++]; if (c.endsWith('position')) t['XYZ'.indexOf(c[0])] = v; else m3 = M(m3, R[c[0]](Math.cos(v * Math.PI / 180), Math.sin(v * Math.PI / 180))); }
      const P = j.parent == null ? null : g[j.parent];
      const p = P ? P.p.map((x, i) => x + dot(P.r[i], j.offset)) : t;
      g.push({ r: P ? M(P.r, m3) : m3, p }); pos[j.name] = p;
    }
    assert.equal(k, row.length, 'channel count matches motion columns'); return pos;
  });
  return { joints, frames, rows };
}
export function bvhWorstError(r, fps = 30) {
  const { frames } = readBVH(toBVH(r, { fps })); let worst = 0;
  const pairs = []; for (const [N, s] of [['Left', 'left'], ['Right', 'right']]) pairs.push([`${N}Arm`, `${N}ForeArm`, `${s}_shoulder`, `${s}_elbow`], [`${N}ForeArm`, `${N}Hand`, `${s}_elbow`, `${s}_wrist`], [`${N}UpLeg`, `${N}Leg`, `${s}_hip`, `${s}_knee`], [`${N}Leg`, `${N}Foot`, `${s}_knee`, `${s}_ankle`]);
  for (const f of r.frames) {
    const n = (f.t - r.frames[0].t) / 1000 * fps; if (Math.abs(n - Math.round(n)) > 0.03 || !frames[Math.round(n)]) continue;
    for (const [a, b, c, d] of pairs) { const x = norm(sub(frames[Math.round(n)][b], frames[Math.round(n)][a])), y = norm(sub(toYUp(f.w[L[d]]), toYUp(f.w[L[c]]))); worst = Math.max(worst, Math.acos(Math.min(1, dot(x, y))) * 180 / Math.PI); }
  }
  return worst;
}
test('BVH reproduces the captured limb directions', () => {
  assert.ok(bvhWorstError(squats(2)) < 0.5);
  const turning = rec(Array.from({ length: 61 }, (_, k) => person(k * 1000 / 30, { knee: 120, turn: k / 60 * 2 * Math.PI }))); assert.ok(bvhWorstError(turning) < 0.5);
  const { rows, frames } = readBVH(toBVH(turning)); for (let i = 1; i < rows.length; i++) rows[i].forEach((v, k) => assert.ok(Math.abs(v - rows[i - 1][k]) < 60, `jump at ${i}/${k}`));
  assert.ok(frames[0].LeftArm[0] > frames[0].RightArm[0], 'left stays left');
});

// ---------- fingers, face and marked objects ----------
// A hand with fingers along dir, palm facing the camera. bend = extra angle at every finger joint.
function hand(wrist, dir, bend = 0, side = 1) {
  const pts = [[0, 0, 0]], d = norm(dir), across = norm([-d[1], d[0], 0]).map((x) => x * side), into = [0, 0, -1];
  [[0.03, 0.02], [0.03, 0.085], [0.01, 0.09], [-0.01, 0.085], [-0.03, 0.075]].forEach(([a, along], n) => {
    let p = across.map((x, i) => x * a + d[i] * along), ang = 0; pts.push(p);
    for (let k = 0; k < 3; k++) { ang += n ? bend : bend * 0.5; const g = ang * Math.PI / 180; p = p.map((x, i) => x + (d[i] * Math.cos(g) + into[i] * Math.sin(g)) * 0.025); pts.push(p); }
  });
  return { w: pts, i: pts.map(([x, y]) => [wrist[0] + x * 0.4, wrist[1] + y * 0.4]), s: 0.9 };
}
const stick = (c, a, half = 0.1) => { const v = [Math.cos(a) * half, -Math.sin(a) * half], n = [v[1] * 0.1, -v[0] * 0.1]; return { c, e: [[c[0] - v[0], c[1] - v[1]], [c[0] + v[0], c[1] + v[1]]], l: 10, a: 0.01, s: 5,
  o: [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([p, q]) => [c[0] + v[0] * p + n[0] * q, c[1] + v[1] * p + n[1] * q]) }; };

test('finger curl and gestures', () => {
  const g = (b) => handState(hand([0, 0], [0, 1, 0], b)); assert.equal(g(0).gesture, 'open'); assert.equal(g(75).gesture, 'fist'); assert.ok(g(75).curl.index > 80 && g(0).curl.index < 10);
  const p = hand([0, 0], [0, 1, 0], 75), o = hand([0, 0], [0, 1, 0], 0); for (const j of [5, 6, 7, 8]) p.w[j] = o.w[j]; assert.equal(handState(p).gesture, 'point'); assert.equal(handState(null), null);
});
test('who holds the object and where its tip points', () => {
  const f = person(0), w = f.i[L.left_index]; f.p = [stick([w[0] + 0.1, w[1]], 0)]; const s = objectState(f, 0, 1);
  assert.equal(s.held, 'left'); assert.equal(s.angle, 0); assert.ok(s.directed && s.tip[0] > w[0] + 0.15);
  f.p = [stick([0.9, 0.1], Math.PI / 2)]; const far = objectState(f, 0, 1); assert.equal(far.held, 'none'); assert.equal(far.tip, null); assert.equal(far.angle, 90);
  assert.equal(objectState(f, 0, 1, false).angle, null); f.v[L.left_wrist] = 0.1; assert.equal(objectState(f, 0, 1).held, 'unknown'); f.p = [null]; assert.equal(objectState(f, 0, 1), null);
});
test('swing speed uses the body as the ruler', () => { // tip moves 0.4 picture units per second = 1 m/s at this scale
  const frames = Array.from({ length: 31 }, (_, k) => ({ ...person(k * 1000 / 30), p: [stick([0.2 + 0.4 * k / 30, 0.2], 0)] }));
  const s = summarizeDetail({ ...rec(frames), source: { width: 100, height: 100 }, props: [{ name: 'ไม้' }] }).objects[0]; assert.ok(Math.abs(s.fastest.about_m_per_s - 1) <= 0.1, String(s.fastest.about_m_per_s)); assert.equal(s.seen_percent, 100);
});
test('short gaps are filled, long gaps and lost objects are not', () => {
  const F = [0, 33, 66, 99, 600, 633].map((t) => person(t)); F[0].p = [stick([0.2, 0.2], 0)]; F[3].p = [stick([0.5, 0.2], 0)]; F[5].p = [null]; F[0].h = { l: hand([0, 0], [0, 1, 0]), r: null }; F[3].h = { l: hand([0.3, 0], [0, 1, 0]), r: null };
  fillGaps(F, 1); assert.ok(Math.abs(F[1].p[0].c[0] - 0.3) < 1e-3); assert.ok(Math.abs(F[2].h.l.i[0][0] - 0.2) < 1e-3); assert.equal(F[2].h.r, null); assert.equal(F[4].p, undefined); assert.equal(F[5].p[0], null);
});
test('AI text, CSV and old recordings', () => {
  const frames = Array.from({ length: 40 }, (_, k) => ({ ...person(k * 33), h: { l: hand([0.5, 0.5], [0, 1, 0], 75), r: null }, f: { y: 25, p: 0, r: 0, b: Array(52).fill(0) }, p: [k < 10 || k > 25 ? stick([0.4, 0.5], 1) : null] }));
  const r = { ...rec(frames), source: { width: 1600, height: 900 }, props: [{ name: 'ค้อน', from: 0, long: true }] }, text = buildAiText(r);
  for (const w of ['## มือ', 'กำมือ', '## ใบหน้า', 'object1 = ค้อน', 'มองไม่เห็นช่วง', 'object1_angle_deg']) assert.ok(text.includes(w), w); assert.ok(!/NaN|undefined|Infinity/.test(text));
  const csv = framesToCsv(sampleFrames(r, { fps: 5 }).rows, { include: ['hands', 'face', 'objects'], rec: r }).split('\n'); assert.equal(csv[0].split(',').length, csv[1].split(',').length);
  const old = buildAiText(squats(1)); assert.ok(!old.includes('## มือ') && !old.includes('อุปกรณ์') && !/undefined/.test(old));
});
test('BVH fingers point where the captured fingers point', () => {
  const frames = [0, 33, 66].map((t, k) => ({ ...person(t), h: { l: hand([0.5, 0.5], [0.3, 1, -0.2], 20 + k * 10, 1), r: hand([0.5, 0.5], [-0.2, 1, 0.1], 40, -1) } }));
  const text = toBVH(rec(frames)); assert.ok(text.includes('LeftHandIndex1') && text.includes('RightHandPinky3') && !/NaN/.test(text));
  const { frames: got3 } = readBVH(text), at = (n, row) => got3[row][n]; let worst = 0;
  for (const [side, k] of [['Left', 'l'], ['Right', 'r']]) for (const [F, j] of [['Index', 5], ['Middle', 9], ['Ring', 13], ['Pinky', 17], ['Thumb', 1]]) for (let s = 0; s < 2; s++) {
    const got = norm(sub(at(`${side}Hand${F}${s + 2}`, 0), at(`${side}Hand${F}${s + 1}`, 0))), h = frames[0].h[k].w, want = norm(sub(toYUp(h[j + s + 1]), toYUp(h[j + s])));
    worst = Math.max(worst, Math.acos(Math.min(1, dot(got, want))) * 180 / Math.PI); }
  assert.ok(worst < 1.5, `worst ${worst}`); assert.ok(!toBVH(squats(1)).includes('LeftHandIndex1'));
});

test('own .obj model: parts are matched by name and turned to face the viewer', async () => {
  const { parseObj, SIZES } = await import('../lib/rig.js');
  let n = 0;
  const part = (name, [x, y]) => { const base = n; n += 3; return `o ${name}\nv ${x} ${y} 0\nv ${x + 1} ${y} 0\nv ${x} ${y + 1} 0\nf ${base + 1} ${base + 2} ${base + 3}\n`; };
  // Roblox faces -z, so the left arm sits toward -x
  const at = { Head: [0, 4], Torso: [0, 2], 'Left Arm': [-2, 2], 'Right Arm': [2, 2], 'Left Leg': [-1, 0], 'Right Leg': [1, 0] };
  const rig = parseObj(Object.keys(SIZES.r6).map((p) => part(p.replace(' ', '_'), at[p])).join('') + part('Hat', [0, 5]));
  assert.equal(rig.type, 'r6');
  assert.equal(rig.meshes.Head.faces.length, 2); // the hat rides on the head
  assert.ok(rig.meshes['Left Arm'].faces[0][1][0] < 0); // turned around
  n = 0;
  assert.throws(() => parseObj(part('Cube', [0, 0])), /ไม่พบชิ้นส่วน/);
});

test('two cameras at right angles recover depth that one camera gets wrong', async () => {
  const { Rig, alignRotation } = await import('../lib/fuse.js');
  const body = Array.from({ length: 33 }, (_, j) => [Math.sin(j) * 0.4, (j - 16) * 0.05, Math.cos(j * 2) * 0.3]);
  const turn = ([x, y, z]) => [z, y, -x]; // the second camera stands to the side
  const R = alignRotation(body.map((p) => [turn(p), p]));
  body.forEach((p) => turn(p).forEach((_, k) => assert.ok(Math.abs(R[k].reduce((s, m, i) => s + m * turn(p)[i], 0) - p[k]) < 1e-6)));
  // each camera squashes its own depth to half
  const see = (cam) => ({ t: 0, v: Array(33).fill(1), i: [], w: body.map((p) => { const q = cam(p); return [q[0], q[1], q[2] * 0.5]; }), root: null });
  const rig = new Rig(); rig.add('a', 'a'); rig.add('b', 'b');
  const push = (now) => { rig.push('a', see((p) => p), now); rig.push('b', see(turn), now); };
  push(1000); assert.ok(rig.startCalibration(1000));
  for (let n = 0; n < 10; n++) push(1000 + n * 33);
  rig.cameras.get('b').R = null; assert.equal(rig.finishCalibration(), 1);
  rig.cameras.get('b').R = R; // use the exact rotation, so only the merging is measured
  push(2000);
  const error = (w) => w.reduce((s, q, j) => s + Math.hypot(...q.map((x, k) => x - body[j][k])), 0) / 33;
  assert.ok(error(rig.fuse(2000).w) < error(see((p) => p).w) / 3);
});
