// Part sizes of the two Roblox body layouts, and reading a user's own .obj model. No dependencies.
export const SIZES = {
  r15: {
    Head: [1.2, 1.2, 1.2], UpperTorso: [2, 1.6, 1], LowerTorso: [2, 0.4, 1],
    ...Object.fromEntries(['Left', 'Right'].flatMap((s) => [
      [`${s}UpperArm`, [0.9, 0.95, 0.9]], [`${s}LowerArm`, [0.85, 0.85, 0.85]], [`${s}Hand`, [0.8, 0.35, 0.8]],
      [`${s}UpperLeg`, [0.95, 1.05, 0.95]], [`${s}LowerLeg`, [0.9, 0.95, 0.9]], [`${s}Foot`, [0.95, 0.3, 1.2]],
    ])),
  },
  r6: { Head: [1.2, 1.2, 1.2], Torso: [2, 2, 1], 'Left Arm': [1, 2, 1], 'Right Arm': [1, 2, 1], 'Left Leg': [1, 2, 1], 'Right Leg': [1, 2, 1] },
};
export const MAX_FACES = 30000;

const key = (name) => name.toLowerCase().replace(/[^a-z]/g, '');

// Returns { type, sizes, meshes: { part: { faces: [[[x,y,z],...]] } } } with vertices relative to each part's centre.
export function parseObj(text) {
  const verts = [], groups = new Map();
  let name = 'model', count = 0;
  for (const line of text.split('\n')) {
    const [tag, ...rest] = line.trim().split(/\s+/);
    if (tag === 'v') verts.push(rest.slice(0, 3).map(Number));
    else if (tag === 'o' || tag === 'g') name = rest.join(' ') || name;
    else if (tag === 'f') {
      const face = rest.map((r) => { const i = parseInt(r, 10); return verts[i < 0 ? verts.length + i : i - 1]; });
      if (face.length < 3 || face.some((v) => !v || v.some((x) => !Number.isFinite(x)))) continue;
      if (++count > MAX_FACES) throw new Error(`โมเดลละเอียดเกินไป (เกิน ${MAX_FACES} หน้า) ลดความละเอียดก่อน`);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(face);
    }
  }
  if (!count) throw new Error('ไฟล์นี้ไม่มีรูปทรง ต้องเป็นไฟล์ .obj');
  const type = [...groups.keys()].some((n) => key(n) === 'uppertorso') ? 'r15' : 'r6';
  const wanted = new Map(Object.keys(SIZES[type]).map((p) => [key(p), p]));
  const parts = {}, extras = [];
  for (const [n, faces] of groups) {
    const part = wanted.get(key(n));
    if (part) (parts[part] ??= []).push(...faces); else if (key(n) !== 'humanoidrootpart') extras.push(faces);
  }
  const missing = Object.keys(SIZES[type]).filter((p) => !parts[p]);
  if (missing.length) throw new Error(`ไม่พบชิ้นส่วน ${missing.slice(0, 4).join(', ')} ชื่อที่มีในไฟล์: ${[...groups.keys()].slice(0, 8).join(', ')}`);

  const bounds = (faces) => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const f of faces) for (const v of f) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], v[k]); hi[k] = Math.max(hi[k], v[k]); }
    return { center: lo.map((v, k) => (v + hi[k]) / 2), size: lo.map((v, k) => hi[k] - v) };
  };
  const box = Object.fromEntries(Object.entries(parts).map(([p, f]) => [p, bounds(f)]));
  // The app wants the character's left toward +x. Turn the model around if it faces the other way (no mirroring).
  const [l, r] = type === 'r15' ? ['LeftUpperArm', 'RightUpperArm'] : ['Left Arm', 'Right Arm'];
  const turn = box[l].center[0] < box[r].center[0] ? -1 : 1;
  const height = Math.max(...Object.values(box).map((b) => b.center[1] + b.size[1] / 2)) - Math.min(...Object.values(box).map((b) => b.center[1] - b.size[1] / 2));
  const scale = 5.2 / height;
  const local = (faces, c) => faces.map((f) => f.map((v) => [(v[0] - c[0]) * turn * scale, (v[1] - c[1]) * scale, (v[2] - c[2]) * turn * scale]));

  const sizes = {}, meshes = {};
  for (const [p, faces] of Object.entries(parts)) {
    sizes[p] = box[p].size.map((v) => v * scale);
    meshes[p] = { faces: local(faces, box[p].center) };
  }
  // hats, hair and other extras ride on the closest body part
  for (const faces of extras) {
    const c = bounds(faces).center;
    const near = Object.keys(parts).reduce((a, p) => (Math.hypot(...box[p].center.map((v, k) => v - c[k])) < Math.hypot(...box[a].center.map((v, k) => v - c[k])) ? p : a));
    meshes[near].faces.push(...local(faces, box[near].center));
  }
  return { type, sizes, meshes };
}
