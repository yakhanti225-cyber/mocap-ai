// MCP server (stdio). The AI app starts this itself.
// Recordings are read from disk; the live pose is read from the running app on localhost.
// stdout belongs to the protocol, so nothing here may print to it.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, PORT, listRecordings, getRecording } from './lib/store.js';
import { ANGLES, LANDMARKS, DATA_NOTES, computeAngles, describePose, facing, summarize, sampleFrames, framesToCsv } from './lib/pose.js';
import { DETAIL_NOTES, describeDetail, handState, faceState, objectState } from './lib/detail.js';
import { toBVH } from './lib/bvh.js';

const server = new McpServer({ name: 'mocap-ai', version: '1.0.0' }, {
  instructions: `Human motion captured from one webcam or a video file. Start with list_recordings, then get_recording_summary; fetch frames only for the time range you need.\n${[...DATA_NOTES, ...Object.values(DETAIL_NOTES)].join('\n')}`,
});
const ok = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 1) }] });
const tool = (name, description, inputSchema, fn, readOnly = true) => server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false } }, async (a) => {
  try { return ok(await fn(a)); } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] }; }
});
const id = z.string().describe('Recording id from list_recordings');

tool('get_current_pose', 'The pose in front of the camera right now: joint angles in degrees, fingers, face, any object the user marked, and a description. Check `stale` and `age_ms` first: if stale is true this is an old pose, not the present one.', {
  history_seconds: z.number().min(0).max(10).default(0).describe('Also return an angle table for the last N seconds'),
}, async ({ history_seconds }) => {
  let s;
  try { s = await fetch(`http://127.0.0.1:${PORT}/api/live?history=${history_seconds}`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()); }
  catch { throw new Error('โปรแกรม Mocap AI ยังไม่ได้เปิด ให้ผู้ใช้เปิด start.bat แล้วกดเปิดกล้อง'); }
  const { frame, history, props, aspect, ...rest } = s;
  if (!frame) return { ...rest, note: rest.message ?? 'กล้องทำงานแต่ไม่เห็นคนในภาพ' };
  const angles = computeAngles(frame);
  return { ...rest, facing: facing(frame), description: [...describePose(frame, angles), ...describeDetail(frame, props, aspect)], joint_angles_deg: angles,
    ...(frame.h && { hands: { left: handState(frame.h.l), right: handState(frame.h.r) } }), ...(frame.f && { face: faceState(frame.f) }),
    ...(props?.length && { objects: props.map((o, k) => { const x = objectState(frame, k, aspect, o.long); return { name: o.name, visible: !!x, ...(x && { held_by: x.held, position: x.at, tip: x.tip, angle_deg: x.angle }) }; }) }),
    ...(history?.length && { history_csv: framesToCsv(sampleFrames({ frames: history }, { fps: 5, maxRows: 60 }).rows) }) };
});

tool('list_recordings', 'List saved motion recordings, newest first.', {}, async () => {
  const all = await listRecordings();
  return all.length ? all.map((r) => ({ id: r.id, name: r.name, created_at: r.createdAt, duration_s: Math.round(r.durationMs / 100) / 10, frames: r.frameCount, source: r.source.kind })) : 'ยังไม่มีการบันทึก ให้ผู้ใช้เปิดโปรแกรมแล้วบันทึกท่าทางก่อน';
});

tool('get_recording_summary', 'Compact overview of one recording: range of every joint, repetition count, key poses, finger gestures over time, face movement, marked objects (who holds them, fastest moment, when lost) and data-quality warnings.', { id }, async (a) => summarize(await getRecording(a.id)));

tool('get_recording_frames', `Motion over time as CSV. Joint angles by default; add positions for 3D points in metres relative to mid-hip (x = image right, y = up, z = toward camera). At most 300 rows per call.`, {
  id, start_s: z.number().min(0).default(0), end_s: z.number().min(0).optional(), fps: z.number().min(0.2).max(60).default(5),
  angles: z.array(z.enum(ANGLES)).optional().describe('Leave out for all angles'),
  positions: z.array(z.enum(LANDMARKS)).default([]),
  include: z.array(z.enum(['hands', 'face', 'objects'])).default([]).describe('Extra columns: finger curl and gesture, face movement, marked objects'),
}, async (a) => {
  const rec = await getRecording(a.id), { rows, fps, reduced } = sampleFrames(rec, { start: a.start_s, end: a.end_s ?? Infinity, fps: a.fps });
  if (!rows.length) throw new Error('ไม่มีเฟรมในช่วงเวลานี้');
  return `rows=${rows.length} fps=${fps}${reduced ? ' (reduced to fit 300 rows; ask for a shorter range for more detail)' : ''}\n${framesToCsv(rows, { angles: a.angles ?? ANGLES, positions: a.positions, include: a.include, rec })}${a.include.includes('objects') ? `\n${(rec.props ?? []).map((o, k) => `object${k + 1} = ${o.name}`).join('\n')}` : ''}`;
});

tool('export_bvh', 'Write one recording as a BVH animation file (body, and fingers when captured; marked objects are not included because their depth is unknown) and return its path, for Blender, Unreal, Unity or Maya.', {
  id, fps: z.number().int().min(10).max(60).default(30),
}, async (a) => {
  const bvh = toBVH(await getRecording(a.id), { fps: a.fps });
  const dir = path.join(DATA_DIR, 'exports'); await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${a.id}.bvh`); await writeFile(file, bvh);
  return { file, fps: a.fps, units: 'centimetres', up_axis: 'Y', forward_axis: '+Z', rest_pose: 'T-pose' };
}, false);

await server.connect(new StdioServerTransport());
