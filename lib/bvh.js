// Turns a recording into a BVH file (Blender, Unreal, Unity, Maya...).
// Y up, centimetres, rest pose = T-pose facing +Z with the left arm toward +X.
import { FINGERS } from './detail.js';
import { add, sub, mul, mid, dot, cross, len, norm, toYUp, L } from './pose.js';

const mv = (m, v) => [dot(m[0], v), dot(m[1], v), dot(m[2], v)];
const tr = (m) => [0, 1, 2].map((i) => [m[0][i], m[1][i], m[2][i]]);
const mm = (a, b) => { const c = tr(b); return a.map((row) => c.map((col) => dot(row, col))); };
const cols = (x, y, z) => tr([x, y, z]);

function swing(from, to) { // smallest rotation taking one unit vector to another
  const c = dot(from, to); let v = cross(from, to);
  if (c < -0.9999) { // opposite: half turn about any perpendicular axis
    const a = norm(cross(from, Math.abs(from[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    return [0, 1, 2].map((i) => [0, 1, 2].map((j) => 2 * a[i] * a[j] - (i === j ? 1 : 0)));
  }
  const k = 1 / (1 + c); const [x, y, z] = v;
  return [
    [1 - k * (y * y + z * z), k * x * y - z, k * x * z + y],
    [k * x * y + z, 1 - k * (x * x + z * z), k * y * z - x],
    [k * x * z - y, k * y * z + x, 1 - k * (x * x + y * y)],
  ];
}

function eulerZXY(m) { // m = Rz * Rx * Ry
  const D = 180 / Math.PI, s = Math.max(-1, Math.min(1, m[2][1]));
  if (Math.abs(s) > 0.99999) return [Math.atan2(m[1][0], m[0][0]) * D, Math.asin(s) * D, 0];
  return [Math.atan2(-m[0][1], m[1][1]) * D, Math.asin(s) * D, Math.atan2(-m[2][0], m[2][2]) * D];
}

const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };

function resample(rec, fps) {
  const src = rec.frames, out = [], t0 = src[0].t, count = Math.max(1, Math.floor((src.at(-1).t - t0) / 1000 * fps) + 1);
  const carry = { l: null, r: null }, hands = src.map((f) => { for (const s of ['l', 'r']) carry[s] = f.h?.[s]?.w.map(toYUp) ?? carry[s]; return { ...carry }; });
  for (const s of ['l', 'r']) { const first = hands.find((h) => h[s])?.[s] ?? null; for (const h of hands) h[s] ??= first; } // before the first sighting, hold it
  const mixHand = (a, b, u) => a && b && a.map((p, j) => add(mul(p, 1 - u), mul(b[j], u)));
  let k = 0, lastRoot = src.find((f) => f.root)?.root ?? [0, 0];
  const roots = src.map((f) => (lastRoot = f.root ?? lastRoot));
  for (let n = 0; n < count; n++) {
    const t = t0 + n * 1000 / fps;
    while (k < src.length - 2 && src[k + 1].t <= t) k++;
    const a = src[k], b = src[Math.min(k + 1, src.length - 1)];
    const u = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 0;
    const ra = roots[k], rb = roots[Math.min(k + 1, src.length - 1)];
    out.push({
      p: a.w.map((p, j) => toYUp(add(mul(p, 1 - u), mul(b.w[j], u)))),
      l: mixHand(hands[k].l, hands[Math.min(k + 1, src.length - 1)].l, u), r: mixHand(hands[k].r, hands[Math.min(k + 1, src.length - 1)].r, u),
      root: [0, 1, 2].map((a) => (ra[a] ?? 0) * (1 - u) + (rb[a] ?? 0) * u),
    });
  }
  return out;
}

// Direction of each limb bone, read from the captured points.
const hand = (p, s) => sub(mid(p[L[`${s}_index`]], p[L[`${s}_pinky`]]), p[L[`${s}_wrist`]]);
// Palm orientation from finger landmarks: fingers along the arm, index side forward, palm down in the rest pose.
const palm = (h, x) => { const X = mul(norm(sub(h[9], h[0])), x), side = sub(h[5], h[17]), Z = norm(sub(side, mul(X, dot(side, X)))); return cols(X, cross(Z, X), Z); };
const seg = (a, b) => (p) => sub(p[L[b]], p[L[a]]);

export function toBVH(rec, { fps = 30 } = {}) {
  if (!rec.frames.length) throw new Error('recording has no frames');
  const frames = resample(rec, fps);
  const cm = (fn) => median(frames.map((f) => len(fn(f.p)))) * 100;
  const both = (fn) => (cm((p) => fn(p, 'left')) + cm((p) => fn(p, 'right'))) / 2;
  const S = (p) => mid(p[11], p[12]), H = (p) => mid(p[23], p[24]), E = (p) => mid(p[7], p[8]);

  const trunk = cm((p) => sub(S(p), H(p))), spine0 = trunk * 0.15, spineLen = trunk - spine0;
  const hip = cm((p) => sub(p[23], p[24])) / 2, sh = cm((p) => sub(p[11], p[12])) / 2, neck = cm((p) => sub(E(p), S(p)));
  const upper = both((p, s) => seg(`${s}_shoulder`, `${s}_elbow`)(p)), fore = both((p, s) => seg(`${s}_elbow`, `${s}_wrist`)(p));
  const thigh = both((p, s) => seg(`${s}_hip`, `${s}_knee`)(p)), shin = both((p, s) => seg(`${s}_knee`, `${s}_ankle`)(p));
  const foot = both((p, s) => seg(`${s}_ankle`, `${s}_foot_index`)(p)), handLen = both(hand);

  const J = []; // {name, parent, offset, end, dir(p), rest}
  const joint = (name, parent, offset, extra = {}) => J.push({ name, parent, offset, ...extra });
  joint('Hips', null, [0, 0, 0]);
  joint('Spine', 'Hips', [0, spine0, 0]);
  joint('Neck', 'Spine', [0, spineLen, 0], { rest: [0, 1, 0], dir: (p) => sub(E(p), S(p)) });
  joint('Head', 'Neck', [0, neck, 0], { end: [0, 12, 0] });
  const toes = norm([0, -0.5, 1]);
  for (const [N, s, x] of [['Left', 'left', 1], ['Right', 'right', -1]]) {
    const X = [x, 0, 0], c = 2;
    joint(`${N}Shoulder`, 'Spine', [c * x, spineLen, 0], { rest: X, dir: (p) => sub(p[L[`${s}_shoulder`]], S(p)) });
    joint(`${N}Arm`, `${N}Shoulder`, [(sh - c) * x, 0, 0], { rest: X, dir: seg(`${s}_shoulder`, `${s}_elbow`) });
    joint(`${N}ForeArm`, `${N}Arm`, [upper * x, 0, 0], { rest: X, dir: seg(`${s}_elbow`, `${s}_wrist`) });
    joint(`${N}Hand`, `${N}ForeArm`, [fore * x, 0, 0], { rest: X, dir: (p) => hand(p, s), end: [handLen * x, 0, 0] });
    const k = s[0], seen = frames.filter((f) => f[k]); if (!seen.length) continue;
    J.at(-1).basis = (f) => palm(f[k], x); delete J.at(-1).end;
    for (const [name, j] of Object.entries(FINGERS)) {
      const local = seen.map((f) => mv(tr(palm(f[k], x)), sub(f[k][j[0]], f[k][0]))), base = [0, 1, 2].map((a) => median(local.map((v) => v[a])) * 100);
      const rest = name === 'thumb' ? norm([x, 0, 1]) : X, F = `${N}Hand${name[0].toUpperCase()}${name.slice(1)}`;
      const L3 = [0, 1, 2].map((a) => median(seen.map((f) => len(sub(f[k][j[a + 1]], f[k][j[a]])))) * 100);
      for (let a = 0; a < 3; a++) joint(`${F}${a + 1}`, a ? `${F}${a}` : `${N}Hand`, a ? mul(rest, L3[a - 1]) : base, { rest, dir: (_, f) => sub(f[k][j[a + 1]], f[k][j[a]]), ...(a === 2 && { end: mul(rest, L3[2]) }) });
    }
  }
  for (const [N, s, x] of [['Left', 'left', 1], ['Right', 'right', -1]]) {
    joint(`${N}UpLeg`, 'Hips', [hip * x, 0, 0], { rest: [0, -1, 0], dir: seg(`${s}_hip`, `${s}_knee`) });
    joint(`${N}Leg`, `${N}UpLeg`, [0, -thigh, 0], { rest: [0, -1, 0], dir: seg(`${s}_knee`, `${s}_ankle`) });
    joint(`${N}Foot`, `${N}Leg`, [0, -shin, 0], { rest: toes, dir: seg(`${s}_ankle`, `${s}_foot_index`), end: mul(toes, foot) });
  }

  // Put the lowest foot of the first half second on the floor.
  const early = frames.slice(0, Math.max(1, Math.round(fps / 2)));
  const drop = median(early.map((f) => -Math.min(...[27, 28, 31, 32].map((j) => f.p[j][1])) * 100));
  const [rx0, ry0] = [median(early.map((f) => f.root[0])), median(early.map((f) => f.root[1]))];

  const rz0 = median(early.map((f) => f.root[2]));
  const prev = {};
  const motion = frames.map((fr) => {
    const { p, root } = fr;
    const G = {}, vals = [];
    const x = norm(sub(p[23], p[24])), t = sub(S(p), H(p));
    const y = norm(sub(t, mul(x, dot(t, x))));
    G.Hips = cols(x, y, cross(x, y));
    const sy = norm(sub(t, mul(mv(G.Hips, [0, spine0, 0]), 1 / 100)));
    const line = sub(p[11], p[12]); const sx = norm(sub(line, mul(sy, dot(line, sy))));
    G.Spine = cols(sx, sy, cross(sx, sy));
    const ex = norm(sub(p[7], p[8])), look = sub(p[0], E(p)), hz = norm(sub(look, mul(ex, dot(look, ex))));
    G.Head = cols(ex, cross(hz, ex), hz);
    for (const j of J) {
      const P = j.parent ? G[j.parent] : null;
      if (!G[j.name] && j.basis) G[j.name] = j.basis(fr);
      if (!G[j.name]) { const d = norm(j.dir(p, fr)); G[j.name] = len(d) ? mm(swing(mv(P, j.rest), d), P) : P; }
      const e = eulerZXY(P ? mm(tr(P), G[j.name]) : G[j.name]);
      const last = prev[j.name];
      if (last) { // keep curves continuous: use whichever equivalent triple is nearest
        const near = (q) => q.map((a, i) => a + 360 * Math.round((last[i] - a) / 360));
        const cost = (q) => q.reduce((s, a, i) => s + Math.abs(a - last[i]), 0);
        const a = near(e), b = near([e[0] + 180, 180 - e[1], e[2] + 180]);
        prev[j.name] = cost(a) <= cost(b) ? a : b;
      } else prev[j.name] = e;
      if (!j.parent) vals.push((root[0] - rx0) * 100, drop + (root[1] - ry0) * 100, (root[2] - rz0) * 100);
      vals.push(...prev[j.name]);
    }
    return vals;
  });

  // Channels are written depth-first, which must match the MOTION order.
  const order = []; const lines = ['HIERARCHY'];
  const f = (v) => v.map((x) => x.toFixed(4)).join(' ');
  const write = (j, d) => {
    const pad = '\t'.repeat(d); order.push(J.indexOf(j));
    lines.push(`${pad}${j.parent ? 'JOINT' : 'ROOT'} ${j.name}`, `${pad}{`, `${pad}\tOFFSET ${f(j.offset)}`);
    lines.push(`${pad}\tCHANNELS ${j.parent ? '3' : '6 Xposition Yposition Zposition'} Zrotation Xrotation Yrotation`);
    for (const c of J.filter((k) => k.parent === j.name)) write(c, d + 1);
    if (j.end) lines.push(`${pad}\tEnd Site`, `${pad}\t{`, `${pad}\t\tOFFSET ${f(j.end)}`, `${pad}\t}`);
    lines.push(`${pad}}`);
  };
  write(J[0], 0);
  lines.push('MOTION', `Frames: ${motion.length}`, `Frame Time: ${(1 / fps).toFixed(7)}`);
  for (const v of motion) lines.push(f(order.flatMap((i) => (i === 0 ? v.slice(0, 6) : v.slice(3 + i * 3, 6 + i * 3)))));
  return lines.join('\n') + '\n';
}
