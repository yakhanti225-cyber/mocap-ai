// A blocky character (R15 or R6 layout, or the user's own model) that copies the captured pose. Original drawing, no Roblox assets.
import { L, toYUp, isSeen, add, sub, mul, mid, dot, cross, len, norm } from '/lib/pose.js';
import { SIZES } from '/lib/rig.js';

const COLORS = { head: [242, 201, 76], torso: [13, 105, 172], hips: [11, 85, 140], left: [255, 159, 28], right: [56, 189, 248] };
const FACES = [ // corner numbers (bits: x, y, z) and the outward axis
  [[1, 3, 7, 5], 0, 1], [[0, 4, 6, 2], 0, -1], [[2, 6, 7, 3], 1, 1], [[0, 1, 5, 4], 1, -1], [[4, 5, 7, 6], 2, 1], [[0, 2, 3, 1], 2, -1],
];

export function createAvatar(canvas) {
  const ctx = canvas.getContext('2d');
  const held = {}; // last direction of each part, kept while the camera cannot see it
  let yaw = 0, last = [null, false], drag = null, rig = { type: 'r15', sizes: SIZES.r15, meshes: {} };
  let home = null; // where the person first stood

  const basis = (up, side) => { // [x, y, z] of a part whose long side points along `up`
    const y = norm(up);
    let x = sub(side, mul(y, dot(side, y)));
    if (len(x) < 1e-3) x = cross(y, [0, 0, 1]);
    x = norm(x);
    return [x, y, cross(x, y)];
  };

  function build(f) {
    const p = f?.w ? f.w.map(toYUp) : null;
    const dir = (name, a, b, rest) => {
      if (p && isSeen(f, a) && isSeen(f, b)) { const d = norm(sub(p[b], p[a])); if (len(d)) held[name] = d; }
      return held[name] ?? rest;
    };
    const boxes = [];
    const box = (part, center, axes, color) => boxes.push({ center, axes, size: rig.sizes[part], color, face: part === 'Head', mesh: rig.meshes[part] });
    const height = (part) => rig.sizes[part][1], width = (part) => rig.sizes[part][0];
    const r15 = rig.type === 'r15';

    let across = [1, 0, 0], up = [0, 1, 0];
    if (p && [11, 12, 23, 24].every((j) => isSeen(f, j))) {
      across = norm(sub(p[L.left_hip], p[L.right_hip]));
      up = norm(sub(mid(p[11], p[12]), mid(p[23], p[24])));
      held.across = across; held.up = up;
    } else { across = held.across ?? across; up = held.up ?? up; }
    const shoulders = p && isSeen(f, 11) && isSeen(f, 12) ? norm(sub(p[11], p[12])) : across;
    const low = basis(up, across), high = basis(up, shoulders);
    const torsoPart = r15 ? 'UpperTorso' : 'Torso';
    const lower = r15 ? height('LowerTorso') : 0, torso = lower + height(torsoPart);
    if (r15) box('LowerTorso', mul(low[1], lower / 2), low, COLORS.hips);
    box(torsoPart, mul(low[1], lower + height(torsoPart) / 2), high, COLORS.torso);

    let head = high;
    if (p && isSeen(f, 7) && isSeen(f, 8) && isSeen(f, 0)) {
      const ex = norm(sub(p[7], p[8])), look = sub(p[0], mid(p[7], p[8])), z = norm(sub(look, mul(ex, dot(look, ex))));
      if (len(z)) head = [ex, cross(z, ex), z];
    }
    box('Head', add(mul(low[1], torso), mul(head[1], height('Head') / 2)), head, COLORS.head);

    // a part that hangs from `start` and points along `d`; returns its far end
    const limb = (part, start, d, side, color) => {
      const end = add(start, mul(d, height(part)));
      box(part, mid(start, end), basis(mul(d, -1), side), color);
      return end;
    };
    for (const [s, x, color] of [['left', 1, COLORS.left], ['right', -1, COLORS.right]]) {
      const at = (n) => L[`${s}_${n}`], N = s === 'left' ? 'Left' : 'Right';
      const arm = r15 ? `${N}UpperArm` : `${N} Arm`, leg = r15 ? `${N}UpperLeg` : `${N} Leg`;
      const reach = x * (width(torsoPart) + width(arm)) / 2;
      if (r15) {
        let a = add(mul(low[1], lower), add(mul(high[1], height(torsoPart)), mul(high[0], reach)));
        a = limb(arm, a, dir(`${s}-upper`, at('shoulder'), at('elbow'), [0, -1, 0]), high[0], color);
        const fore = dir(`${s}-fore`, at('elbow'), at('wrist'), [0, -1, 0]);
        a = limb(`${N}LowerArm`, a, fore, high[0], color);
        limb(`${N}Hand`, a, dir(`${s}-hand`, at('wrist'), at('index'), fore), high[0], COLORS.head);
      } else {
        // R6 shoulders turn a quarter of the way down the arm
        const d = dir(`${s}-arm`, at('shoulder'), at('wrist'), [0, -1, 0]), pivot = add(mul(high[1], height(torsoPart) * 0.75), mul(high[0], reach));
        limb(arm, sub(pivot, mul(d, height(arm) / 4)), d, high[0], color);
      }
      const hip = mul(low[0], x * width(leg) / 2);
      if (r15) {
        let b = limb(leg, hip, dir(`${s}-thigh`, at('hip'), at('knee'), [0, -1, 0]), low[0], color);
        b = limb(`${N}LowerLeg`, b, dir(`${s}-shin`, at('knee'), at('ankle'), [0, -1, 0]), low[0], color);
        const toe = dir(`${s}-foot`, at('heel'), at('foot_index'), [0, 0, 1]);
        box(`${N}Foot`, add(b, add(mul(toe, 0.2), [0, -height(`${N}Foot`) / 2, 0])), basis(cross(toe, low[0]), low[0]), color);
      } else limb(leg, hip, dir(`${s}-leg`, at('hip'), at('ankle'), [0, -1, 0]), low[0], color);
    }
    return boxes;
  }

  function show(f, mirrored = false) {
    last = [f, mirrored];
    const w = canvas.clientWidth, h = canvas.clientHeight, ratio = window.devicePixelRatio || 1;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const c = Math.cos(yaw), s = Math.sin(yaw), flip = mirrored ? -1 : 1;
    const root = f?.root?.length === 3 ? f.root : null;
    if (!f) home = null; else if (root) home ??= root;
    const moved = (k) => (root && home ? Math.max(-2.5, Math.min(2.5, (root[k] - home[k]) * 3)) : 0), mx = moved(0), mz = moved(2);
    const view = ([x, y, z]) => [flip * x * c + z * s, y, -flip * x * s + z * c];
    const place = (q) => view([q[0] + mx, q[1], q[2] + mz]);
    const faces = [];
    let floor = 0;
    for (const b of build(f)) {
      if (b.mesh) {
        for (const tri of b.mesh.faces) {
          const pts = tri.map((v) => place(add(b.center, add(add(mul(b.axes[0], v[0]), mul(b.axes[1], v[1])), mul(b.axes[2], v[2])))));
          for (const q of pts) floor = Math.min(floor, q[1]);
          const n = norm(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0]))), facing = n[2] * flip;
          if (facing > 0) faces.push({ pts, depth: pts.reduce((t, q) => t + q[2], 0) / pts.length, shade: 0.55 + 0.45 * facing, color: b.color });
        }
        continue;
      }
      const corners = Array.from({ length: 8 }, (_, i) => place(b.axes.reduce((v, axis, k) => add(v, mul(axis, (i >> k & 1 ? 0.5 : -0.5) * b.size[k])), b.center)));
      for (const q of corners) floor = Math.min(floor, q[1]);
      for (const [ids, axis, sign] of FACES) {
        const n = view(mul(b.axes[axis], sign));
        if (n[2] <= 0) continue;
        const pts = ids.map((i) => corners[i]);
        const eyes = b.face && axis === 2 && sign === 1 ? [[-0.22, 0.15], [0.22, 0.15], [-0.25, -0.2], [0.25, -0.2]].map(([ex, ey]) => place(add(b.center, add(add(mul(b.axes[0], ex), mul(b.axes[1], ey)), mul(b.axes[2], 0.61))))) : null;
        faces.push({ pts, depth: pts.reduce((t, q) => t + q[2], 0) / 4, shade: 0.55 + 0.45 * n[2], color: b.color, eyes });
      }
    }
    const scale = Math.min(w / 6.2, h / 7.6), near = (q) => 18 / (18 - q[2]); // closer looks bigger
    const X = (q) => w / 2 + q[0] * scale * near(q), Y = (q) => h - 24 - (q[1] - floor) * scale * near(q);
    ctx.strokeStyle = '#ffffff30'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(12, h - 22); ctx.lineTo(w - 12, h - 22); ctx.stroke();
    if (root && home) { ctx.fillStyle = '#dbe7ea'; ctx.font = '13px sans-serif'; const d = root[2] - home[2]; ctx.fillText(`ระยะลึก ${d >= 0 ? 'เข้าใกล้' : 'ถอยห่าง'} ${Math.abs(d).toFixed(2)} ม.`, 10, h - 6); }
    ctx.lineJoin = 'round';
    for (const face of faces.sort((a, b) => a.depth - b.depth)) {
      ctx.beginPath(); face.pts.forEach((q, i) => (i ? ctx.lineTo(X(q), Y(q)) : ctx.moveTo(X(q), Y(q)))); ctx.closePath();
      ctx.fillStyle = `rgb(${face.color.map((v) => Math.round(v * face.shade)).join(',')})`; ctx.fill();
      ctx.strokeStyle = face.pts.length === 4 ? '#0006' : ctx.fillStyle; ctx.lineWidth = face.pts.length === 4 ? 1 : 0.6; ctx.stroke();
      if (!face.eyes) continue;
      const [a, b, m, n] = face.eyes;
      ctx.fillStyle = '#12262f'; for (const q of [a, b]) { ctx.beginPath(); ctx.arc(X(q), Y(q), scale * 0.08, 0, 7); ctx.fill(); }
      ctx.strokeStyle = '#12262f'; ctx.lineWidth = scale * 0.07; ctx.beginPath(); ctx.moveTo(X(m), Y(m)); ctx.lineTo(X(n), Y(n)); ctx.stroke();
    }
  }

  // drag sideways to look around the character
  canvas.onpointerdown = (e) => { drag = [e.clientX, yaw]; canvas.setPointerCapture(e.pointerId); };
  canvas.onpointermove = (e) => { if (drag) { yaw = drag[1] + (e.clientX - drag[0]) / 90; show(...last); } };
  canvas.onpointerup = canvas.onpointercancel = () => { drag = null; };
  canvas.ondblclick = () => { yaw = 0; show(...last); };
  new ResizeObserver(() => show(...last)).observe(canvas);
  const use = (next) => { rig = next; show(...last); };
  return { show, use };
}
