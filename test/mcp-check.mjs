// Real MCP handshake against mcp.js. Usage: node test/mcp-check.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
const client = new Client({ name: 'check', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../mcp.js', import.meta.url))], env: process.env }));
const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return (r.isError ? 'ERROR ' : '') + r.content[0].text; };
console.log('tools:', (await client.listTools()).tools.map((t) => t.name).join(', '));
console.log('current:', (await call('get_current_pose', { history_seconds: 2 })).slice(0, 900));
const list = await call('list_recordings'); console.log('list:', list);
if (list.startsWith('[')) for (const { id, name } of JSON.parse(list)) {
  const s = JSON.parse(await call('get_recording_summary', { id }));
  console.log(`\n== ${name}`, JSON.stringify({ fps: s.average_fps, detected: s.person_detected_percent, warnings: s.warnings, main: s.main_movement, hips: s.hip_travel_estimate, knees: [s.joint_angles_deg.left_knee, s.joint_angles_deg.right_knee] }, null, 1));
  for (const k of s.key_poses) console.log(k.t_s, k.facing_yaw_deg, k.description.join(', '));
  console.log(await call('get_recording_frames', { id, start_s: 1, end_s: 2, fps: 3, angles: ['left_knee', 'right_knee'], positions: ['left_wrist'] }));
  console.log('objects:', JSON.stringify(s.objects), 'hands:', JSON.stringify(s.hands)?.slice(0, 200));
  console.log(await call('get_recording_frames', { id, start_s: 2.8, end_s: 3.2, fps: 5, angles: ['left_elbow'], include: ['hands', 'objects'] }));
  console.log(await call('export_bvh', { id }));
}
console.log('bad id:', await call('get_recording_summary', { id: '../../package' }));
await client.close();
