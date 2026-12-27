import http from 'node:http';
import https from 'node:https';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { ROOT, DATA_DIR, PORT, createRecording, getRecording, listRecordings, renameRecording, deleteRecording } from './lib/store.js';
import { summarize, buildAiText, sampleFrames, framesToCsv, ANGLES } from './lib/pose.js';
import { detailKinds } from './lib/detail.js';
import { toBVH } from './lib/bvh.js';
import { Rig } from './lib/fuse.js';
import { lanAddresses, certificate, gate } from './lib/phone.js';

const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ORIGINS = new Set([...HOSTS].map((h) => `http://${h}`));
const HOME = `http://127.0.0.1:${PORT}/`;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.task': 'application/octet-stream', '.svg': 'image/svg+xml' };
const STATIC = [
  ['/vendor/', path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision')],
  ['/lib/', path.join(ROOT, 'lib')],
  ['/', path.join(ROOT, 'public')],
];
// connect-src 'self' keeps the page fully local: MediaPipe would otherwise send usage metrics to Google.
const CSP = `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' ws://127.0.0.1:${PORT} ws://localhost:${PORT}; media-src 'self' blob:; img-src 'self' data: blob:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;

// ---------- live pose: newest frame plus the last 10 seconds ----------
const HISTORY_MS = 10_000;
const live = { frames: [], producer: null, props: [], aspect: 16 / 9 };
function liveState(historySeconds = 0) {
  const last = live.frames.at(-1);
  if (!last) return { capturing: false, message: 'ยังไม่มีท่าทางสด เปิดหน้าโปรแกรมแล้วกดเปิดกล้องก่อน' };
  const age = Date.now() - last.at;
  const since = last.at - historySeconds * 1000;
  return {
    capturing: !!live.producer && age < 1500, age_ms: age, stale: age > 1500, person_visible: !!last.frame, frame: last.frame, props: live.props, aspect: live.aspect,
    history: historySeconds > 0 ? live.frames.filter((x) => x.frame && x.at >= since).map((x) => x.frame) : [],
  };
}

// ---------- several cameras ----------
const rig = new Rig();
let cameraNumber = 0, take = null, calibrateTimer = null;
const MAX_TAKE = 30 * 60 * 10; // ten minutes
function rigState() {
  const now = Date.now();
  return {
    cameras: [...rig.cameras.values()].map((c) => ({ name: c.name, active: !!c.frame && now - c.at < 1000, ready: !!c.R, angle: c.R ? Math.round(c.angle) : null })),
    calibrating: !!rig.calibration, recording: take ? Math.round((now - take.start) / 1000) : null, frame: rig.fuse(now),
  };
}
async function rigAction(action) {
  const now = Date.now();
  if (action === 'calibrate') {
    if (!rig.startCalibration(now)) throw fail(400, 'ต้องมีกล้องอย่างน้อย 2 ตัวที่เห็นคนอยู่');
    clearTimeout(calibrateTimer); calibrateTimer = setTimeout(() => rig.finishCalibration(), 6000);
  } else if (action === 'record') {
    if (rig.calibrated(now).length < 2) throw fail(400, 'ปรับตำแหน่งกล้องให้สำเร็จก่อน');
    take = { start: now, frames: [] };
  } else if (action === 'stop') {
    const done = take; take = null;
    if (!done?.frames.length) throw fail(400, 'ไม่มีเฟรมให้บันทึก');
    await createRecording({ name: `หลายกล้อง ${new Date(done.start).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}`, source: { kind: 'camera', width: done.width, height: done.height }, model: 'multi', durationMs: done.frames.at(-1).t, framesSeen: done.frames.length, frames: done.frames });
  } else throw fail(404, 'ไม่มีคำสั่งนี้');
}

const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const text = (res, body, type, file) => {
  const h = { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' };
  if (file) h['content-disposition'] = `attachment; filename="${file}"`;
  res.writeHead(200, h); res.end(body);
};
const fail = (status, m) => Object.assign(new Error(m), { status });

async function readBody(req, limit = 150e6) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw fail(413, 'ไฟล์บันทึกใหญ่เกินไป'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail(400, 'JSON ไม่ถูกต้อง'); }
}

function mcpSetup() {
  const node = process.execPath, script = path.join(ROOT, 'mcp.js');
  return {
    config: { mcpServers: { 'mocap-ai': { command: node, args: [script] } } },
    claudeCode: `claude mcp add mocap-ai --scope user -- "${node}" "${script}"`,
  };
}

async function api(req, res, url) {
  const parts = url.pathname.split('/').slice(2), q = url.searchParams, m = req.method;
  if (m === 'GET' && parts[0] === 'phone') {
    if (req.socket.encrypted) throw fail(403, 'ใช้ได้บนคอมเท่านั้น');
    let qr = [];
    try {
      const encoder = (await import('qrcode')).default;
      qr = await Promise.all(phoneLinks.map(link => encoder.toDataURL(link, { width: 256, margin: 4, errorCorrectionLevel: 'M' })));
    } catch { /* manual links remain available */ }
    return json(res, 200, { links: phoneLinks, qr, error: phoneError, enabled: process.argv.includes('--phone') });
  }
  if (m === 'GET' && parts[0] === 'status') return json(res, 200, { app: 'mocap-ai', dataDir: DATA_DIR });
  if (m === 'GET' && parts[0] === 'live') return json(res, 200, liveState(Math.min(10, Math.max(0, Number(q.get('history')) || 0))));
  if (m === 'GET' && parts[0] === 'mcp-setup') return json(res, 200, mcpSetup());
  if (parts[0] === 'multi') {
    if (m === 'GET' && !parts[1]) return json(res, 200, rigState());
    if (m === 'POST') { await rigAction(parts[1]); return json(res, 200, rigState()); }
  }
  if (parts[0] === 'recordings') {
    const id = parts[1], what = parts[2];
    if (!id && m === 'GET') return json(res, 200, await listRecordings());
    if (!id && m === 'POST') { const { frames, ...meta } = await createRecording(await readBody(req)); return json(res, 201, { ...meta, frameCount: frames.length }); }
    if (id && !what && m === 'PATCH') { const { frames, ...meta } = await renameRecording(id, (await readBody(req, 1e5)).name); return json(res, 200, { ...meta, frameCount: frames.length }); }
    if (id && !what && m === 'DELETE') { await deleteRecording(id); return json(res, 200, { deleted: id }); }
    if (id && m === 'GET') {
      const rec = await getRecording(id);
      if (!what) return q.has('download') ? text(res, JSON.stringify(rec), 'application/json', `mocap-${id}.json`) : json(res, 200, rec);
      if (what === 'summary') return json(res, 200, summarize(rec));
      if (what === 'ai.txt') return text(res, buildAiText(rec, q.get('question') || ''), 'text/plain', q.has('download') && `mocap-${id}.txt`);
      if (what === 'angles.csv') return text(res, framesToCsv(sampleFrames(rec, { fps: 1000, maxRows: Infinity }).rows, { angles: ANGLES, include: detailKinds(rec), rec }), 'text/csv', `mocap-${id}.csv`);
      if (what === 'motion.bvh') { if (!rec.frames.length) throw fail(400, 'การบันทึกนี้ไม่มีเฟรม'); return text(res, toBVH(rec), 'text/plain', `mocap-${id}.bvh`); }
    }
  }
  throw fail(404, 'ไม่มีที่อยู่นี้');
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw fail(405, 'ใช้ได้เฉพาะ GET');
  const p = decodeURIComponent(url.pathname);
  const [prefix, dir] = STATIC.find(([x]) => p.startsWith(x));
  const file = path.resolve(dir, p.slice(prefix.length) || 'index.html');
  if (!file.startsWith(dir + path.sep)) throw fail(403, 'ไม่อนุญาต');
  const s = await stat(file).catch(() => null);
  if (!s?.isFile()) throw fail(404, 'ไม่พบไฟล์');
  res.writeHead(200, {
    'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'content-length': s.size,
    'content-security-policy': req.socket.encrypted ? CSP.replace(/ws:\/\/127\.0\.0\.1:\d+ ws:\/\/localhost:\d+/, `wss://${req.headers.host}`) : CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    'cache-control': /\.(wasm|task)$/.test(file) ? 'max-age=86400' : 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    // Host check stops DNS rebinding; Origin check stops other websites from writing here.
    if (!HOSTS.has(req.headers.host)) throw fail(403, 'ไม่อนุญาต');
    if (req.headers.origin && !ORIGINS.has(req.headers.origin)) throw fail(403, 'ไม่อนุญาต');
    const url = new URL(req.url, HOME);
    await (url.pathname.startsWith('/api/') ? api : serveStatic)(req, res, url);
  } catch (e) {
    if (!e.status) console.error(e);
    if (!res.headersSent) json(res, e.status || 500, { error: e.status ? e.message : 'เกิดข้อผิดพลาดในโปรแกรม ดูรายละเอียดในหน้าต่างเซิร์ฟเวอร์' }); else res.destroy();
  }
});

// The page pushes poses to /ws/capture. Any local program can listen on /ws/live.
const capture = new WebSocketServer({ noServer: true, maxPayload: 1e6 });
const listeners = new WebSocketServer({ noServer: true, maxPayload: 1e3 });
server.on('upgrade', (req, socket, head) => {
  const origin = req.headers.origin, p = req.url.split('?')[0];
  const ok = HOSTS.has(req.headers.host) && (!origin || ORIGINS.has(origin));
  const wss = p === '/ws/capture' ? capture : p === '/ws/live' ? listeners : null;
  if (!ok || !wss) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});
listeners.on('connection', (ws) => ws.on('error', () => {}));
capture.on('connection', (ws, from) => {
  const local = /^(::1|127\.|::ffff:127\.)/.test(from?.socket.remoteAddress || '127.');
  rig.add(ws, `${local ? 'คอม' : 'มือถือ'} ${++cameraNumber}`);
  ws.on('error', () => {});
  ws.on('close', () => { rig.remove(ws); if (live.producer === ws) live.producer = null; });
  ws.on('message', (data) => {
    let msg; try { msg = JSON.parse(data); } catch { return; }
    if (msg.type === 'stop') { rig.push(ws, null, 0); if (live.producer === ws) live.producer = null; return; }
    if (msg.type !== 'pose') return;
    const now = Date.now();
    const f = msg.frame;
    const usable = f && [f.w, f.v, f.i].every((x) => Array.isArray(x) && x.length === 33) && f.w.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite));
    rig.push(ws, usable ? f : null, now);
    const merged = rig.fuse(now);
    if (merged && take && take.frames.length < MAX_TAKE && now - take.start > (take.frames.at(-1)?.t ?? -40) + 30) {
      const { cameras, p, ...frame } = merged;
      take.width ??= Math.round((msg.aspect || 16 / 9) * 720); take.height ??= 720;
      take.frames.push({ ...frame, t: now - take.start });
    }
    // with several cameras, listeners get the merged pose, or one camera if not lined up yet
    if (live.producer && live.producer !== ws && rig.active(now).some(([id]) => id === live.producer) && !merged) return;
    live.producer = ws;
    live.props = Array.isArray(msg.props) ? msg.props.slice(0, 3).map((o) => ({ name: String(o?.name ?? '').slice(0, 60), long: !!o?.long })) : [];
    if (msg.aspect > 0) live.aspect = msg.aspect;
    live.frames.push({ at: now, frame: merged ?? msg.frame ?? null });
    while (live.frames[0].at < now - HISTORY_MS) live.frames.shift();
    if (listeners.clients.size) {
      const out = JSON.stringify({ at: now, angles: msg.angles ?? null, props: live.props, frame: merged ?? msg.frame ?? null });
      for (const c of listeners.clients) if (c.readyState === 1 && c.bufferedAmount < 1e6) c.send(out);
    }
  });
});

const phoneLinks = [];
let phoneError = '';
const openPage = () => { if (process.argv.includes('--open') && process.platform === 'win32') spawn('cmd', ['/c', 'start', '', HOME], { detached: true, stdio: 'ignore' }).unref(); };
server.on('error', async (e) => {
  if (e.code === 'EADDRINUSE') {
    const other = await fetch(`${HOME}api/status`).then((r) => r.json()).catch(() => null);
    if (other?.app === 'mocap-ai' && process.argv.includes('--phone')) { console.error('โปรแกรมเปิดค้างอยู่อีกหน้าต่าง ปิดหน้าต่างนั้นก่อน แล้วเปิด start-phone.bat ใหม่'); process.exit(1); }
    if (other?.app === 'mocap-ai') { console.log(`โปรแกรมเปิดอยู่แล้วที่ ${HOME}`); openPage(); return; }
    console.error(`พอร์ต ${PORT} ถูกโปรแกรมอื่นใช้อยู่ ตั้งค่า MOCAP_PORT เป็นเลขอื่นแล้วเปิดใหม่`);
  } else console.error(e);
  process.exitCode = 1;
});
server.listen(PORT, '127.0.0.1', () => { console.log(`Mocap AI: ${HOME}\nปิดหน้าต่างนี้เพื่อหยุดโปรแกรม`); openPage(); });

// ---------- phone mode (--phone) ----------
if (process.argv.includes('--phone')) {
  const addresses = lanAddresses();
  if (!addresses.length) console.error(phoneError = 'ไม่พบเครือข่ายในบ้าน ต่อ Wi-Fi หรือสาย LAN ก่อน');
  else {
    const port = Number(PORT) + 1, door = gate();
    const hosts = new Set(addresses.map((a) => `${a}:${port}`));
    const trusted = (req) => hosts.has(req.headers.host) && (!req.headers.origin || req.headers.origin === `https://${req.headers.host}`);
    let tls;
    try { tls = certificate(path.join(ROOT, 'cert'), addresses); }
    catch (e) { console.error(phoneError = 'สร้าง HTTPS ไม่สำเร็จ: ' + e.message + ' — ตรวจสอบ Git for Windows / OpenSSL'); }
    for (const address of tls ? addresses : []) {
      const phone = https.createServer(tls, async (req, res) => {
        try {
          if (!trusted(req)) throw fail(403, 'ไม่อนุญาต');
          const url = new URL(req.url, `https://${req.headers.host}`);
          if (door.signIn(req, res, url)) return;
          // the setup text holds paths on this computer, so it stays on this computer
          if (url.pathname === '/api/mcp-setup') throw fail(403, 'ใช้ได้บนคอมเท่านั้น');
          await (url.pathname.startsWith('/api/') ? api : serveStatic)(req, res, url);
        } catch (e) {
          if (!e.status) console.error(e);
          if (!res.headersSent) json(res, e.status || 500, { error: e.status ? e.message : 'เกิดข้อผิดพลาดในโปรแกรม' }); else res.destroy();
        }
      });
      phone.on('upgrade', (req, socket, head) => {
        if (!trusted(req) || !door.allowed(req) || req.url.split('?')[0] !== '/ws/capture') { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
        capture.handleUpgrade(req, socket, head, (ws) => capture.emit('connection', ws, req));
      });
      phone.on('error', (e) => console.error(phoneError = `เปิดโหมดมือถือที่ ${address}:${port} ไม่ได้: ${e.message}`));
      phone.listen(port, address, () => {
        const link = `https://${address}:${port}/?k=${door.code}`;
        phoneLinks.push(link);
        phoneLinks.sort((a, b) => addresses.indexOf(new URL(a).hostname) - addresses.indexOf(new URL(b).hostname));
        console.log(`\nมือถือ (Wi-Fi เดียวกัน): ${link}`);
      });
    }
  }
}
