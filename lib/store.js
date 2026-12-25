import { mkdir, readdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.resolve(process.env.MOCAP_DATA || path.join(ROOT, 'recordings'));
export const PORT = Number(process.env.MOCAP_PORT) || 7465;
const ID = /^\d{8}-\d{6}-[0-9a-f]{4}$/;

const fileOf = (id) => {
  if (!ID.test(id)) throw Object.assign(new Error('ไม่พบการบันทึกนี้'), { status: 404 });
  return path.join(DATA_DIR, `${id}.json`);
};
const bad = (m) => Object.assign(new Error(m), { status: 400 });
const nums = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isFinite);

export function checkRecording(b) {
  if (!b || !Array.isArray(b.frames)) throw bad('ข้อมูลไม่ครบ: ไม่มี frames');
  let last = -Infinity;
  for (const f of b.frames) {
    if (!Number.isFinite(f.t) || f.t < last) throw bad('เวลาในเฟรมไม่เรียงลำดับ');
    last = f.t;
    if (!Array.isArray(f.w) || f.w.length !== 33 || !f.w.every((p) => nums(p, 3)) || !nums(f.v, 33)
      || !Array.isArray(f.i) || f.i.length !== 33 || !f.i.every((p) => nums(p, 2))
      || !(f.root == null || nums(f.root, 2) || nums(f.root, 3))) throw bad('เฟรมมีรูปแบบไม่ถูกต้อง');
    const hand = (h) => h == null || (Array.isArray(h.i) && h.i.length === 21 && h.i.every((p) => nums(p, 2)) && Array.isArray(h.w) && h.w.length === 21 && h.w.every((p) => nums(p, 3)));
    const object = (o) => o == null || (nums(o.c, 2) && Array.isArray(o.e) && o.e.length === 2 && o.e.every((p) => nums(p, 2)) && Number.isFinite(o.l) && Array.isArray(o.o) && o.o.length <= 32 && o.o.every((p) => nums(p, 2)));
    if (!(f.h == null || (hand(f.h.l) && hand(f.h.r))) || !(f.f == null || (nums(f.f.b, 52) && nums([f.f.y, f.f.p, f.f.r], 3)))
      || !(f.p == null || (Array.isArray(f.p) && f.p.length <= 3 && f.p.every(object)))) throw bad('ข้อมูลมือ ใบหน้า หรืออุปกรณ์มีรูปแบบไม่ถูกต้อง');
  }
  return {
    name: String(b.name || 'ไม่มีชื่อ').slice(0, 120),
    source: { kind: ['file', 'image'].includes(b.source?.kind) ? b.source.kind : 'camera', width: Number(b.source?.width) || 0, height: Number(b.source?.height) || 0 },
    model: String(b.model || '').slice(0, 20), durationMs: Math.max(0, Number(b.durationMs) || 0),
    framesSeen: Number(b.framesSeen) || b.frames.length,
    props: (Array.isArray(b.props) ? b.props.slice(0, 3) : []).map((o) => ({ name: String(o?.name || 'อุปกรณ์').replace(/\s+/g, ' ').slice(0, 60), from: Number.isFinite(o?.from) ? Math.max(0, Math.round(o.from)) : 0, long: !!o?.long })),
    frames: b.frames.map(({ t, w, v, i, root, h, f, p }) => ({ t, w, v, i, root: root ?? null, ...(h !== undefined && { h }), ...(f !== undefined && { f }), ...(p !== undefined && { p }) })),
  };
}

async function save(rec) {
  await mkdir(DATA_DIR, { recursive: true });
  const file = fileOf(rec.id), tmp = `${file}.${randomBytes(3).toString('hex')}.tmp`;
  await writeFile(tmp, JSON.stringify(rec)); await rename(tmp, file);
  return rec;
}

export async function createRecording(body) {
  const d = new Date(), p = (x) => String(x).padStart(2, '0');
  const id = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${randomBytes(2).toString('hex')}`;
  return save({ id, createdAt: d.toISOString(), ...checkRecording(body) });
}
export async function getRecording(id) {
  try { return JSON.parse(await readFile(fileOf(id), 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') throw Object.assign(new Error('ไม่พบการบันทึกนี้'), { status: 404 }); throw e; }
}
export async function renameRecording(id, name) {
  const rec = await getRecording(id);
  if (!String(name || '').trim()) throw bad('ต้องใส่ชื่อ');
  rec.name = String(name).trim().slice(0, 120); return save(rec);
}
export async function deleteRecording(id) { await getRecording(id); await unlink(fileOf(id)); }

export async function listRecordings() {
  let names; try { names = await readdir(DATA_DIR); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const ids = names.filter((n) => n.endsWith('.json') && ID.test(n.slice(0, -5))).map((n) => n.slice(0, -5)).sort().reverse();
  const out = [];
  for (const id of ids) {
    try { const { frames, ...m } = await getRecording(id); out.push({ ...m, frameCount: frames.length }); }
    catch { process.stderr.write(`mocap-ai: อ่านไฟล์ ${id}.json ไม่ได้ ข้ามไป\n`); }
  }
  return out;
}
