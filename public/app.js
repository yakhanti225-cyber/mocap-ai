import { FilesetResolver, PoseLandmarker } from '/vendor/vision_bundle.mjs';
import { Detail, Tracker } from '/extras.js';
import { createAvatar } from '/avatar.js';
import { SIZES, parseObj } from '/lib/rig.js';
import { HAND_BONES, FINGER_TH, handState, describeDetail, fillGaps, isElongated } from '/lib/detail.js';
import { BONES, L, ANGLES, ANGLE_VERTEX, PoseSmoother, computeAngles, describePose, estimateRoot, isJump, isSeen, buildAiText } from '/lib/pose.js';

const $ = (id) => document.getElementById(id);
const video = $('video'), canvas = $('overlay'), ctx = canvas.getContext('2d'), stage = $('stage');
const avatar = createAvatar($('avatar')), showAvatar = avatar.show;
let ownRig = null;
const pickRig = (value) => { avatar.use(value === 'own' ? ownRig : { type: value, sizes: SIZES[value], meshes: {} }); $('rig').value = value; try { if (value !== 'own') localStorage.setItem('rig', value); } catch { /* private window */ } };
$('rig').onchange = () => pickRig($('rig').value);
$('rig-load').onclick = () => $('rig-file').click();
$('rig-file').onchange = async () => {
  const file = $('rig-file').files[0]; $('rig-file').value = ''; if (!file) return;
  try {
    if (file.size > 20e6) throw new Error('ไฟล์ใหญ่เกิน 20 MB');
    ownRig = parseObj(await file.text());
    $('rig').querySelector('[value=own]').disabled = false; pickRig('own'); $('rig-note').textContent = `${file.name} (${ownRig.type.toUpperCase()})`;
  } catch (e) { $('rig-note').textContent = e.message; }
};
try { if (localStorage.getItem('rig') === 'r6') pickRig('r6'); } catch { /* private window */ }
const COLOR = { left: '#ff9f1c', right: '#38bdf8', mid: '#e9f0f2' };
const MAX_MS = 10 * 60_000;

let mode = 'idle';            // idle | camera | file | image | replay
let landmarker = null, loadedModel = null, stream = null, loopId = 0, lastDetectTs = 0;
let recording = null;         // { start, frames, framesSeen, source }
let lastRaw = null, clipName = '', counting = 0, unsaved = null, opened = null, replayTimer = 0;
const smoother = new PoseSmoother(), depthSmoother = new PoseSmoother({ minCutoff: 0.6, beta: 0.3 }), detail = new Detail(), tracker = new Tracker();
const PROP_COLORS = ['#ff48b0', '#96e63c', '#b482ff'], MAX_OBJECTS = 3;
let detailOn = false, runs = 0, lastDetail = 0, detailRuns = 0, prep = null, marking = null; // prep: a clip or picture waiting to start. marking: { object, selection, still }
const pending = new Set();

// ---------- messages ----------
const showError = (m) => { $('error').textContent = m; $('error').hidden = !m; };
const hint = (m) => { $('hint').textContent = m || ''; $('hint').hidden = !m; };
async function api(path, opts) {
  let res;
  try { res = await fetch(path, opts); } catch { throw new Error('ติดต่อโปรแกรมไม่ได้ ตรวจว่าหน้าต่าง start.bat ยังเปิดอยู่'); }
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `ผิดพลาด (${res.status})`);
  return res;
}
const guard = (fn) => async (...a) => { showError(''); try { await fn(...a); } catch (e) { console.error(e); showError(e.message); } };

// ---------- model ----------
async function loadModel() {
  const want = $('model').value;
  if (landmarker && loadedModel === want) return;
  hint('กำลังโหลดโมเดล');
  const files = await FilesetResolver.forVisionTasks('/vendor/wasm');
  const make = (delegate) => PoseLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: `/models/pose_landmarker_${want}.task`, delegate }, runningMode: 'VIDEO', numPoses: 1,
  });
  let next;
  try { next = await make('GPU'); } catch (e) { console.warn('GPU ใช้ไม่ได้ เปลี่ยนเป็น CPU', e); next = await make('CPU'); }
  landmarker?.close(); landmarker = next; loadedModel = want; lastDetectTs = 0; hint('');
}

const r4 = (x) => Math.round(x * 1e4) / 1e4;
function detect(t, wanted = performance.now(), source = video) {
  // MediaPipe needs timestamps that only ever increase, whatever the source does.
  const ts = Math.max(wanted, lastDetectTs + 1); lastDetectTs = ts;
  const res = landmarker.detectForVideo(source, ts);
  const img = res.landmarks?.[0], world = res.worldLandmarks?.[0];
  if (!img || !world) return null;
  const raw = img.map((p) => [p.x, p.y]);
  if (lastRaw && isJump(lastRaw, raw)) { smoother.reset(); detail.reset(); } // do not blend two camera shots together
  lastRaw = raw;
  const flat = smoother.next([...world.flatMap((p) => [p.x, p.y, p.z]), ...img.flatMap((p) => [p.x, p.y])], t);
  const w = [], i = [];
  for (let k = 0; k < 33; k++) { w.push(flat.slice(k * 3, k * 3 + 3).map(r4)); i.push(flat.slice(99 + k * 2, 101 + k * 2).map(r4)); }
  const v = img.map((p) => Math.round((p.visibility ?? 1) * 100) / 100);
  const root = estimateRoot(i, w, v, (source.videoWidth || source.width) / (source.videoHeight || source.height));
  if (root) root[2] = depthSmoother.next([root[2]], t)[0];
  return { t: Math.round(t), w, v, i, root: root && root.map(r4) };
}

// ---------- drawing ----------
function draw(f, w, h, mirrored, live = false) {
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  ctx.clearRect(0, 0, w, h);
  drawObjects(f, w, h, mirrored, live);
  showAvatar(f, mirrored);
  if (!f?.i) return;
  const u = Math.max(w, h) / 1280, at = (j) => [(mirrored ? 1 - f.i[j][0] : f.i[j][0]) * w, f.i[j][1] * h];
  const side = (a, b = a) => (a < 11 ? 'mid' : a % 2 !== b % 2 ? 'mid' : a % 2 ? 'left' : 'right');
  ctx.lineCap = 'round';
  for (const [a, b] of BONES) {
    const seen = isSeen(f, a) && isSeen(f, b), p = at(a), q = at(b);
    ctx.globalAlpha = seen ? 1 : 0.35; ctx.setLineDash(seen ? [] : [8 * u, 10 * u]);
    for (const [c, lw] of [['#0008', 10], [COLOR[side(a, b)], 6]]) { ctx.strokeStyle = c; ctx.lineWidth = lw * u; ctx.beginPath(); ctx.moveTo(...p); ctx.lineTo(...q); ctx.stroke(); }
  }
  ctx.setLineDash([]);
  for (const j of [0, ...Array.from({ length: 6 }, (_, k) => 11 + k), 23, 24, 25, 26, 27, 28, 31, 32]) {
    ctx.globalAlpha = isSeen(f, j) ? 1 : 0.35; ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(...at(j), 5 * u, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  for (const [k, c] of [['l', COLOR.left], ['r', COLOR.right]]) {
    const p = f.h?.[k]?.i.map(([x, y]) => [(mirrored ? 1 - x : x) * w, y * h]); if (!p) continue;
    const s = Math.min(1, Math.hypot(p[0][0] - p[9][0], p[0][1] - p[9][1]) / (60 * u)); // small hands get thin lines
    for (const [col, lw] of [['#0009', 5], [c, 2.6]]) { ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, lw * u * s); ctx.beginPath(); for (const [a, b] of HAND_BONES) { ctx.moveTo(...p[a]); ctx.lineTo(...p[b]); } ctx.stroke(); }
    ctx.fillStyle = '#fff'; for (const q of p) { ctx.beginPath(); ctx.arc(...q, Math.max(1, 2.4 * u * s), 0, 7); ctx.fill(); }
  }
  const mesh = live && f.f && detail.latest?.mesh;
  if (mesh) { ctx.fillStyle = '#e9f0f2b0'; for (const [x, y] of mesh) ctx.fillRect((mirrored ? 1 - x : x) * w - u * 0.7, y * h - u * 0.7, 1.4 * u, 1.4 * u); }
  ctx.font = `600 ${20 * u}px "Leelawadee UI", sans-serif`; ctx.lineWidth = 5 * u; ctx.strokeStyle = '#000b'; ctx.lineJoin = 'round';
  const angles = computeAngles(f);
  for (const k of ['left_elbow', 'right_elbow', 'left_knee', 'right_knee']) {
    if (angles[k] == null) continue;
    const [x, y] = at(ANGLE_VERTEX[k]), s = `${Math.round(angles[k])}°`;
    ctx.fillStyle = '#fff'; ctx.strokeText(s, x + 12 * u, y - 8 * u); ctx.fillText(s, x + 12 * u, y - 8 * u);
  }
}

const propsNow = () => (mode === 'replay' ? opened?.props ?? [] : tracker.objects);
function drawObjects(f, w, h, mirrored, live) {
  const u = Math.max(w, h) / 1280, at = ([x, y]) => [(mirrored ? 1 - x : x) * w, y * h], masks = live ? tracker.latest?.masks ?? [] : []; let m = 0;
  if (live && !f?.p) return;
  (f?.p ?? []).forEach((o, k) => {
    if (!o) return; const c = PROP_COLORS[propsNow()[k]?.color ?? k % 3], bmp = masks[m++];
    if (bmp) { ctx.save(); if (mirrored) { ctx.translate(w, 0); ctx.scale(-1, 1); } ctx.drawImage(bmp, 0, 0, w, h); ctx.restore(); }
    else { ctx.beginPath(); o.o.forEach((q, n) => (n ? ctx.lineTo(...at(q)) : ctx.moveTo(...at(q)))); ctx.closePath(); ctx.fillStyle = c + '66'; ctx.fill(); ctx.strokeStyle = c; ctx.lineWidth = 2 * u; ctx.stroke(); }
    if (propsNow()[k]?.long ?? o.l >= 1.8) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5 * u; ctx.beginPath(); ctx.moveTo(...at(o.e[0])); ctx.lineTo(...at(o.e[1])); ctx.stroke(); }
    const [x, y] = at([o.c[0], Math.min(...o.o.map((q) => q[1]))]), name = propsNow()[k]?.name ?? '';
    ctx.font = `600 ${20 * u}px "Leelawadee UI", sans-serif`; ctx.textAlign = 'center'; ctx.lineJoin = 'round'; ctx.lineWidth = 5 * u; ctx.strokeStyle = '#000b'; ctx.strokeText(name, x, y - 8 * u); ctx.fillStyle = c; ctx.fillText(name, x, y - 8 * u); ctx.textAlign = 'start';
  });
}

const PAIRS = [['shoulder', 'ไหล่'], ['elbow', 'ศอก'], ['hip', 'สะโพก'], ['knee', 'เข่า'], ['ankle', 'ข้อเท้า']];
const makeBars = (rows, host) => Object.fromEntries(rows.map(([k, th]) => {
  const el = document.createElement('div'); el.className = 'bar';
  el.innerHTML = `<b></b><div class="track lt"><i></i></div><em>${th}</em><div class="track rt"><i></i></div><b></b>`;
  $(host).append(el);
  const [lb, rb] = el.querySelectorAll('b'), [li, ri] = el.querySelectorAll('i');
  return [k, { left: [lb, li], right: [rb, ri] }];
}));
const bars = makeBars(PAIRS, 'bars'), fingerBars = makeBars(Object.entries(FINGER_TH), 'finger-bars');
let lastText = 0;
function showAngles(f, force) {
  const a = f ? computeAngles(f) : null;
  for (const [k, sides] of Object.entries(bars)) for (const s of ['left', 'right']) {
    const v = a?.[`${s}_${k}`] ?? null, [num, fill] = sides[s];
    num.textContent = v == null ? '–' : `${Math.round(v)}°`; num.className = v == null ? 'unseen' : '';
    fill.style.transform = `scaleX(${(v ?? 0) / 180})`;
  }
  const hands = { left: handState(f?.h?.l), right: handState(f?.h?.r) };
  for (const [k, sides] of Object.entries(fingerBars)) for (const s of ['left', 'right']) {
    const v = hands[s]?.curl[k] ?? null, [num, fill] = sides[s];
    num.textContent = v == null ? '–' : `${v}%`; num.className = v == null ? 'unseen' : ''; fill.style.transform = `scaleX(${(v ?? 0) / 100})`;
  }
  const now = performance.now();
  if (force || now - lastText > 400) {
    lastText = now; const aspect = mode === 'replay' && opened?.source.width ? opened.source.width / opened.source.height : canvas.width / canvas.height;
    $('pose-text').textContent = f ? [...describePose(f, a), ...describeDetail(f, propsNow(), aspect)].join(', ') || 'เห็นตัวไม่ครบ' : 'ยังไม่เห็นคนในภาพ';
    if (mode !== 'replay') document.querySelectorAll('#objects small').forEach((el, k) => { el.textContent = f?.p && f.p[k] === null ? 'มองไม่เห็น' : ''; });
  }
  return a;
}

// ---------- live link to the server ----------
let ws = null, lastSend = 0;
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/capture`);
  ws.onopen = () => { $('link-state').textContent = ''; };
  ws.onclose = () => { $('link-state').textContent = 'โปรแกรมหยุดทำงาน เปิด start.bat อีกครั้ง'; setTimeout(connect, 2000); };
}
function sendLive(frame, angles) {
  const now = performance.now();
  if (ws?.readyState !== 1 || now - lastSend < 33 || ws.bufferedAmount > 2e5) return;
  lastSend = now; ws.send(JSON.stringify({ type: 'pose', frame, angles, props: tracker.objects.map((o) => ({ name: o.name, long: !!o.long })), aspect: canvas.width / canvas.height }));
}
const stopLive = () => { if (ws?.readyState === 1) ws.send('{"type":"stop"}'); };

// ---------- camera ----------
function setMode(m) {
  mode = m; loopId++;
  stage.className = `stage ${m}${m === 'camera' ? ' mirror' : ''}`;
  $('empty').hidden = m !== 'idle';
  marking = null; detail.reset(); showControls();
  $('camera').textContent = m === 'camera' ? 'ปิดกล้อง' : 'เปิดกล้อง';
  $('record').disabled = true; $('record').textContent = 'บันทึก';
  $('photo').hidden = m !== 'image'; $('photo').classList.remove('still'); $('camera-info').hidden = true; $('empty-text').textContent = 'จับท่าทางจากอะไร';
  ctx.clearRect(0, 0, canvas.width, canvas.height); smoother.reset(); hint(''); showAngles(null, true); showAvatar(null);
}
function stopSource() {
  prep = null; clearObjects();
  counting++; $('countdown').hidden = true;
  clearInterval(replayTimer); replayTimer = 0;
  stream?.getTracks().forEach((t) => t.stop()); stream = null;
  video.pause(); video.srcObject = null;
  if (video.src) { URL.revokeObjectURL(video.src); video.removeAttribute('src'); video.load(); }
  stopLive(); setMode('idle');
}
async function closeAll() { if (recording) await finishRecording(); stopSource(); closeRecording(); }

const VIRTUAL = /virtual|obs|manycam|snap camera|xsplit|ndi/i;
const saved = { get: () => { try { return localStorage.getItem('camera') || ''; } catch { return ''; } }, set: (v) => { try { localStorage.setItem('camera', v); } catch { /* private window */ } } };
async function openCamera(id) {
  const ask = async (deviceId) => {
    const base = { width: { ideal: 1920 }, height: { ideal: 1080 }, ...(deviceId && { deviceId: { exact: deviceId } }) };
    // Many webcams also offer an uncompressed 720p mode at 5 fps, so insist on speed first.
    try { return await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, frameRate: { ideal: 30, min: 20 } } }); }
    catch (e) { if (e.name !== 'OverconstrainedError') throw e; return navigator.mediaDevices.getUserMedia({ audio: false, video: base }); }
  };
  if (id) return ask(id);
  const remembered = saved.get();
  if (remembered) { try { return await ask(remembered); } catch (e) { if (e.name !== 'OverconstrainedError' && e.name !== 'NotFoundError') throw e; } }
  // Camera names are only readable after permission, so open one, then move off a virtual camera if a real one exists.
  let first = null, problem = null;
  try { first = await ask(''); } catch (e) { if (e.name === 'NotAllowedError' || e.name === 'NotFoundError') throw e; problem = e; }
  if (first && !VIRTUAL.test(first.getVideoTracks()[0].label)) return first;
  const real = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput' && d.deviceId && !VIRTUAL.test(d.label));
  for (const d of real) { try { const s = await ask(d.deviceId); first?.getTracks().forEach((t) => t.stop()); return s; } catch (e) { problem = e; } }
  if (first) return first;
  throw problem;
}

async function startCamera(chosen = '') {
  await closeAll();
  $('empty-text').textContent = 'ถ้าเบราว์เซอร์ถาม ให้กดอนุญาตใช้กล้อง';
  try { stream = await openCamera(chosen); } catch (e) {
    $('empty-text').textContent = 'จับท่าทางจากอะไร';
    throw new Error({ NotAllowedError: /Electron|Claude/i.test(navigator.userAgent) ? `หน้าต่างนี้ใช้กล้องไม่ได้ เปิด http://127.0.0.1:${location.port} ใน Edge หรือ Chrome แทน` : 'เบราว์เซอร์ไม่ได้รับอนุญาตให้ใช้กล้อง กดไอคอนกล้องหรือแม่กุญแจที่แถบที่อยู่แล้วอนุญาต', NotFoundError: 'ไม่พบกล้อง ตรวจว่าเสียบกล้องแล้ว', NotReadableError: 'กล้องถูกโปรแกรมอื่นใช้อยู่ ปิดโปรแกรมนั้นก่อน', OverconstrainedError: 'ไม่พบกล้องที่เลือก เลือกกล้องอื่น' }[e.name] || `เปิดกล้องไม่ได้: ${e.message}`);
  }
  const mine = stream;
  navigator.wakeLock?.request('screen').catch(() => {}); // keeps a phone's screen on while it films
  stream.getVideoTracks()[0].onended = guard(async () => { if (stream === mine) { await closeAll(); throw new Error('กล้องหลุดการเชื่อมต่อ'); } });
  video.srcObject = stream; await video.play();
  setMode('camera'); await loadModel(); await listCameras(); prepareDetail();
  if (mode === 'camera' && stream === mine) { $('record').disabled = $('mark').disabled = false; runCamera(); }
}
async function listCameras() {
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput' && d.deviceId);
  if (!cams.length) return;
  const now = stream?.getVideoTracks()[0]?.getSettings().deviceId;
  $('device').replaceChildren(...cams.map((d, i) => new Option(d.label || `กล้อง ${i + 1}`, d.deviceId, false, d.deviceId === now)));
}

function runCamera() {
  const id = ++loopId; let last = performance.now(), since = last, count = 0;
  const label = stream.getVideoTracks()[0].label.replace(/ \([0-9a-f:]+\)$/i, '');
  const work = () => {
    last = performance.now(); count++;
    if (last - since > 1000) {
      const fps = count * 1000 / (last - since); since = last; count = 0;
      $('camera-info').hidden = false;
      $('camera-info').textContent = `${label} ${Math.round(fps)} fps${VIRTUAL.test(label) ? ' (กล้องจำลอง)' : ''}${fps < 12 && !document.hidden ? ' ช้าไป ลองปิดโปรแกรมที่ใช้การ์ดจอหนัก เพิ่มแสง และอย่าให้หน้าต่างอื่นบัง' : ''}`;
    }
    try { handleFrame(last); return true; } catch (e) { console.error(e); if (recording) finishRecording(); stopSource(); showError(`จับท่าทางไม่ได้: ${e.message}`); return false; }
  };
  let odd = false;
  const step = () => { if (id !== loopId) return; odd = !odd; if ((tracker.slow && odd) || work()) video.requestVideoFrameCallback(step); };
  video.requestVideoFrameCallback(step);
  // Browsers stop frame callbacks when the window is hidden. Keep a slow pulse so AI still sees the live pose.
  const pulse = setInterval(() => { if (id !== loopId) clearInterval(pulse); else if (performance.now() - last > 900 && video.readyState >= 2) work(); }, 500);
}
// Fingers, face and objects run in the background. A camera skips frames while they are busy; a clip waits for every one.
function startJobs(f, t, everyFrame, picture = video) {
  const W = video.videoWidth, H = video.videoHeight, n = runs++, jobs = [];
  const job = (p, fail) => { const q = p.catch((e) => { console.error(e); fail(e); }).finally(() => pending.delete(q)); pending.add(q); jobs.push(q); };
  const turn = !tracker.active || tracker.done - lastDetail >= (tracker.slow ? 3 : 2); // one graphics card: objects first, then fingers
  if (f && detailOn && (everyFrame ? n % 2 === 0 : !detail.busy && turn)) {
    lastDetail = tracker.done;
    const full = $('detail').value === 'full', want = { hands: true, face: full && (everyFrame || detailRuns++ % (tracker.active ? 3 : 2) === 0) };
    job(detail.run(picture, W, H, f, want, t), () => { detailOn = false; showError('จับนิ้วและใบหน้าต่อไม่ได้ ท่าทางตัวยังจับตามปกติ ปิดแล้วเปิดกล้องใหม่เพื่อลองอีกครั้ง'); });
  }
  if (tracker.active && !(marking && mode === 'camera') && (everyFrame || !tracker.busy)) job(tracker.run(picture, W, H, f ?? {}), (e) => { clearObjects(); showError(`ติดตามอุปกรณ์ต่อไม่ได้: ${e.message}`); });
  return Promise.all(jobs);
}
// The newest background results, if they are fresh enough to show with this frame.
function withLatest(f) {
  const now = performance.now(), d = detail.latest, o = tracker.latest, v = f ? { ...f } : {};
  if (f && d && now - d.at < 600) { v.h ??= d.h; v.f ??= d.f; }
  if (o && now - o.at < 600) v.p ??= o.p;
  return f || v.p ? v : null;
}
function handleFrame(t) { const f = detect(t); startJobs(f, t, false); finishFrame(f, t); }
async function handleClipFrame(picture, t, detectAt) { const f = detect(t, detectAt, picture); await startJobs(f, t, true, picture); if (recording) finishFrame(f, t); }
function finishFrame(f, t) {
  const view = withLatest(f), person = f ? view : null;
  if (!(marking && mode === 'camera')) draw(view, video.videoWidth, video.videoHeight, mode === 'camera', true);
  const angles = showAngles(person);
  if (mode === 'camera') sendLive(person, angles); // a clip is not the person in front of the camera
  if (!recording) { if (mode === 'camera' && !marking) hint(f ? ([27, 28].every((j) => isSeen(f, j)) ? '' : 'กล้องไม่เห็นเท้า ถอยหลังอีกหน่อย') : 'ไม่เห็นคนในภาพ'); return; }
  const at = t - recording.start;
  recording.framesSeen++; recording.last = at;
  if (f) { f.t = Math.round(at); recording.frames.push(f); } // the same object, so background results still land in it
  $('rec-time').textContent = (at / 1000).toFixed(1);
  if (recording.source.kind === 'camera' && at >= (Number($('limit').value) * 1000 || MAX_MS)) finishRecording();
}
async function prepareDetail() {
  detailOn = false; if ($('detail').value === 'off') return true;
  try { await detail.load(); detailOn = $('detail').value !== 'off'; return true; } catch (e) { console.error(e); showError('เตรียมตัวจับนิ้วและใบหน้าไม่ได้ จะจับเฉพาะท่าทางตัว'); return false; }
}

// ---------- recording ----------
function beginRecording(kind, start, name) {
  recording = { start, frames: [], framesSeen: 0, last: 0, name, source: { kind, width: video.videoWidth, height: video.videoHeight } };
  smoother.reset(); detail.reset(); runs = 0; hint(''); $('rec-badge').hidden = false;
  for (const id of ['model', 'device', 'detail', 'mark']) $(id).disabled = true; listObjects();
}
async function record() {
  if (recording) return finishRecording();
  if (marking) return;
  if (!$('countdown').hidden) { counting++; $('countdown').hidden = true; $('record').textContent = 'บันทึก'; return; }
  const mine = ++counting; $('record').textContent = 'ยกเลิก';
  for (let n = Number($('delay').value); n > 0; n--) {
    $('countdown').textContent = n; $('countdown').hidden = false;
    await new Promise((ok) => setTimeout(ok, 1000));
    if (mine !== counting) return;
  }
  $('countdown').hidden = true; $('record').textContent = 'หยุด';
  beginRecording('camera', performance.now(), `ท่าจากกล้อง ${new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}`);
}
async function finishRecording() {
  const rec = recording; recording = null;
  $('rec-badge').hidden = true; $('record').textContent = 'บันทึก';
  for (const id of ['model', 'device', 'detail']) $(id).disabled = false;
  if (!rec) return;
  const props = propsFor(rec.source.kind === 'camera' ? rec.start : 0);
  if (rec.source.kind === 'file') loopId++;
  await settle(); fillGaps(rec.frames, props.length); props.forEach((o, k) => { o.long = isElongated(rec.frames, k); }); listObjects();
  if (!rec.frames.length) { if (mode === 'file') stopSource(); showError('ไม่พบคนในช่วงที่บันทึก จึงไม่ได้บันทึกไฟล์'); return; }
  const fromFile = rec.source.kind === 'file';
  const saved = await saveRecording({ name: rec.name, source: rec.source, model: loadedModel, durationMs: Math.round(rec.last), framesSeen: rec.framesSeen, frames: rec.frames, props });
  if (saved && fromFile && mode === 'file') openReplay();
}
async function saveRecording(body) {
  try {
    const meta = await (await api('/api/recordings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    unsaved = null; $('unsaved').hidden = true;
    await refresh(); await openRecording(meta.id, false); return true;
  } catch (e) { unsaved = body; $('unsaved').hidden = false; showError(e.message); return false; }
}

// ---------- picture and clip: show it first, so an object can be marked before starting ----------
async function openImage(file) {
  await closeAll();
  let bmp; try { bmp = await createImageBitmap(file); } catch { throw new Error('เปิดรูปนี้ไม่ได้ ลองใช้ JPG หรือ PNG'); }
  const k = Math.min(1, 1920 / Math.max(bmp.width, bmp.height)), photo = $('photo');
  photo.width = Math.round(bmp.width * k); photo.height = Math.round(bmp.height * k);
  photo.getContext('2d').drawImage(bmp, 0, 0, photo.width, photo.height); bmp.close();
  setMode('image'); clipName = file.name.replace(/\.[^.]+$/, ''); showPrep(0);
}
function showPrep(duration) {
  prep = { duration }; $('prep-seek').hidden = $('prep-time').hidden = !duration; $('prep-seek').max = Math.max(0, Math.floor((duration - 0.001) * 30)); $('prep-seek').value = 0; $('prep-time').textContent = '0.0'; $('mark-clip').disabled = $('prep-start').disabled = false;
  sizeOverlay(); showControls(); loadModel().catch((e) => showError(e.message));
}
const source = () => (mode === 'image' ? [$('photo'), $('photo').width, $('photo').height] : [video, video.videoWidth, video.videoHeight]);
function sizeOverlay() { // while preparing, show what was marked on the picture being shown
  const [, w, h] = source(), n = mode === 'file' ? Number($('prep-seek').value) : 0; draw(prep ? { p: tracker.objects.map((o) => (o.n === n && o.view) || null) } : null, w, h, false);
}
async function captureImage() {
  const [photo, W, H] = source();
  await loadModel(); hint('กำลังจับท่าจากรูป'); await prepareDetail(); await new Promise((ok) => setTimeout(ok, 30));
  if (mode !== 'image') return;
  let f = null; lastRaw = null;
  for (let n = 0; n < 12; n++) { smoother.reset(); f = detect(0, lastDetectTs + 33, photo); } // same picture until the tracker settles
  if (!f) { hint(''); throw new Error('ไม่พบคนในรูปนี้ ใช้รูปที่เห็นคนชัดและเห็นเกือบทั้งตัว'); }
  if (detailOn) { detail.reset(); await detail.run(photo, W, H, f, { hands: true, face: $('detail').value === 'full' }, 0); }
  if (tracker.objects.length) { await tracker.restart(); for (const o of tracker.objects) { await tracker.mark(o, o.selection, photo, W, H); } f.p = tracker.latest.p; }
  hint(''); prep = null; showControls(); draw(f, W, H, false, true); showAngles(f, true);
  await saveRecording({ name: clipName, source: { kind: 'image', width: W, height: H }, model: loadedModel, durationMs: 0, framesSeen: 1, frames: [f], props: propsFor().map((o, k) => ({ ...o, long: isElongated([f], k) })) });
}
const propsFor = (start = 0) => tracker.objects.map((o) => ({ name: o.name, from: Math.max(0, (o.at ?? 0) - start) }));
const HEIC = /\.(heic|heif)$/i;
async function captureAny(file) {
  if (HEIC.test(file.name)) throw new Error('เบราว์เซอร์เปิดรูป HEIC จาก iPhone ไม่ได้ แปลงเป็น JPG ก่อน');
  if (file.type.startsWith('image/')) return openImage(file);
  if (file.type.startsWith('video/') || /\.(mp4|mov|webm|mkv|m4v)$/i.test(file.name)) return openClip(file);
  throw new Error('ใช้ได้เฉพาะไฟล์รูปหรือวิดีโอ');
}
async function openClip(file) {
  await closeAll();
  video.src = URL.createObjectURL(file);
  await new Promise((ok, no) => { video.onloadeddata = ok; video.onerror = () => no(new Error('เปิดคลิปนี้ไม่ได้ ลองใช้ MP4 (H.264) หรือ WebM')); });
  video.onerror = null; clipName = file.name.replace(/\.[^.]+$/, '');
  if (!Number.isFinite(video.duration)) { stopSource(); throw new Error('อ่านความยาวคลิปไม่ได้ ลองแปลงเป็น MP4 ก่อน'); }
  if (video.duration * 1000 > MAX_MS) { stopSource(); throw new Error('คลิปยาวเกิน 10 นาที ตัดให้สั้นลงก่อน'); }
  setMode('file'); await seekClip(0); showPrep(video.duration);
}
const seekClip = (n) => new Promise((ok, no) => {
  const timer = setTimeout(() => done(no, new Error('อ่านคลิปไม่สำเร็จ')), 15000);
  const done = (fn, v) => { clearTimeout(timer); video.onseeked = video.onerror = null; fn(v); };
  video.onseeked = () => done(ok); video.onerror = () => done(no, new Error('อ่านคลิปไม่สำเร็จ'));
  video.currentTime = n / 30 + 0.001;
});

// ---------- marking an object ----------
const eachControl = ['live-controls', 'prep-controls', 'mark-controls', 'replay-controls'];
function showControls() {
  const on = marking ? 'mark-controls' : mode === 'replay' ? 'replay-controls' : prep ? 'prep-controls' : 'live-controls';
  for (const id of eachControl) $(id).hidden = id !== on;
  stage.classList.toggle('marking', !!marking?.ready); $('mark').disabled = mode !== 'camera' || !!recording; $('objects').hidden = !(mode === 'camera' || prep || recording) || !!marking || !tracker.objects.length;
}
function clearObjects() { lastDetail = 0; tracker.done = 0; tracker.reset().catch(console.error); listObjects(); }
function listObjects() {
  $('objects').replaceChildren(...tracker.objects.map((o, k) => {
    const li = document.createElement('li'), dot = document.createElement('i'), name = document.createElement('b'), state = document.createElement('small'), again = document.createElement('button'), del = document.createElement('button');
    dot.style.background = PROP_COLORS[o.color ?? k]; name.textContent = o.name; again.textContent = 'มาร์คใหม่'; del.textContent = 'เอาออก'; again.className = del.className = 'quiet'; again.disabled = del.disabled = !!recording;
    again.onclick = guard(() => startMarking(o)); del.onclick = guard(async () => { await settle(); await tracker.remove(o); listObjects(); if (prep) sizeOverlay(); });
    li.append(dot, name, state, again, del); return li;
  }));
  $('mark').hidden = $('mark-clip').hidden = tracker.objects.length >= MAX_OBJECTS; showControls();
}
const settle = () => Promise.all([...pending]); // what is running now; a live camera keeps adding more
async function startMarking(object = null) {
  if (recording || marking || !$('countdown').hidden) return;
  marking = { object, selection: null, ready: false }; const mine = marking;
  $('mark-name').value = object?.name ?? ''; $('mark-name').placeholder = `อุปกรณ์ ${tracker.objects.length + (object ? 0 : 1)}`; $('mark-use').disabled = true; $('mark-again').hidden = mode !== 'camera'; showControls();
  try {
    if (!tracker.ready) hint('กำลังเตรียมตัวติดตาม ครั้งแรกอาจใช้เวลาราว 20 วินาที');
    await tracker.load(); if (marking !== mine) return;
    await freeze(mine);
  } catch (e) { if (marking === mine) stopMarking(); throw e; }
}
// With a camera, count down and hold a still picture, so the user can pose with the object and then walk up to mark it.
async function freeze(mine) {
  mine.ready = false; mine.selection = null; $('mark-use').disabled = true; showControls(); await settle(); if (marking !== mine) return;
  if (mode === 'camera') {
    $('photo').hidden = true; hint('ถืออุปกรณ์ให้กล้องเห็นชัด'); ctx.clearRect(0, 0, canvas.width, canvas.height); const turn = ++counting;
    for (let n = Number($('delay').value); n > 0; n--) { $('countdown').textContent = n; $('countdown').hidden = false; await new Promise((ok) => setTimeout(ok, 1000)); if (marking !== mine || turn !== counting) return; }
    $('countdown').hidden = true; const p = $('photo'); p.width = video.videoWidth; p.height = video.videoHeight; p.getContext('2d').drawImage(video, 0, 0); p.classList.add('still'); p.hidden = false;
    mine.time = performance.now();
  }
  mine.ready = true; showControls(); hint('คลิกที่อุปกรณ์ หรือลากกรอบล้อมรอบ');
}
function stopMarking() {
  marking = null; counting++; $('countdown').hidden = true; if (mode === 'camera') { $('photo').hidden = true; $('photo').classList.remove('still'); }
  hint(''); listObjects();
}
const markSource = () => (mode === 'camera' ? [$('photo'), $('photo').width, $('photo').height] : source());
function toPicture(e) { // screen position -> 0..1 in the picture, undoing the black borders and the mirror
  const [, w, h] = markSource(), b = canvas.getBoundingClientRect(), k = Math.min(b.width / w, b.height / h);
  const x = (e.clientX - b.left - (b.width - w * k) / 2) / (w * k), y = (e.clientY - b.top - (b.height - h * k) / 2) / (h * k);
  return [mode === 'camera' ? 1 - x : x, y];
}
let dragFrom = null;
const inside = ([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1, clamp01 = (x) => Math.max(0, Math.min(1, x));
canvas.onpointerdown = (e) => { if (!marking?.ready || marking.busy || e.button) return; const p = toPicture(e); if (inside(p)) { dragFrom = { p, x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); } };
canvas.onpointermove = (e) => {
  if (!dragFrom || !marking) return; const [, w, h] = markSource(), q = toPicture(e).map(clamp01), X = (x) => (mode === 'camera' ? 1 - x : x) * w;
  draw(null, w, h, false); ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(w, h) / 400; ctx.setLineDash([w / 100, w / 160]); ctx.strokeRect(X(dragFrom.p[0]), dragFrom.p[1] * h, X(q[0]) - X(dragFrom.p[0]), (q[1] - dragFrom.p[1]) * h); ctx.setLineDash([]);
};
canvas.onpointercancel = () => { dragFrom = null; };
canvas.onpointerup = guard(async (e) => {
  if (!dragFrom || !marking) return; const a = dragFrom.p, q = toPicture(e).map(clamp01), dragged = Math.hypot(e.clientX - dragFrom.x, e.clientY - dragFrom.y) > 8; dragFrom = null;
  await select(dragged ? { box: { left: Math.min(a[0], q[0]), right: Math.max(a[0], q[0]), top: Math.min(a[1], q[1]), bottom: Math.max(a[1], q[1]) } } : { positivePoints: [{ x: a[0], y: a[1] }] });
});
async function select(selection) {
  const mine = marking, [src, w, h] = markSource(); mine.busy = mine.touched = true; hint('กำลังหาขอบอุปกรณ์');
  try {
    const isNew = !mine.object; mine.object ??= { name: '' };
    if (mode !== 'camera') { mine.object.id = 0; await tracker.restart(); } // a clip is followed from its start later; this is only a preview
    const found = await tracker.mark(mine.object, selection, src, w, h); if (isNew) mine.added = true;
    if (marking !== mine) return;
    mine.selection = found && selection; mine.view = found; $('mark-use').disabled = !found;
    draw({ p: tracker.latest.p }, w, h, mode === 'camera', true);
    hint(!found ? 'หาขอบไม่เจอ ลองลากกรอบล้อมรอบอุปกรณ์' : found.a > 0.2 ? 'คลุมกว้างไปหรือเปล่า ถ้าใช่ ลากกรอบล้อมเฉพาะอุปกรณ์' : 'ถูกชิ้นแล้วกด "ใช้ชิ้นนี้" ถ้าไม่ใช่ คลิกหรือลากกรอบใหม่');
    if (found && !$('mark-name').value) $('mark-name').focus();
  } finally { mine.busy = false; }
}
function useMark() {
  const o = marking.object; if (!marking.selection) return;
  o.name = $('mark-name').value.trim() || o.name || $('mark-name').placeholder; o.selection = marking.selection; o.view = marking.view; if (mode === 'file') o.still = Tracker.grab(video, video.videoWidth, video.videoHeight); o.n = mode === 'file' ? Number($('prep-seek').value) : 0; o.at = mode === 'camera' ? marking.time : o.n / 30 * 1000;
  stopMarking(); if (prep) sizeOverlay();
}
async function cancelMark() {
  const { object, added, touched } = marking; stopMarking();
  if (added) await tracker.remove(object); else if (touched && object?.selection && mode === 'camera') await tracker.remove(object); // the old outline was already replaced
  listObjects(); if (prep) sizeOverlay();
}

// ---------- video file ----------
// Every picture of the clip in order, at most 30 per second. Playing into a short queue is far quicker than jumping
// from picture to picture, but browsers stop delivering pictures to a covered window. Then jump, which always works.
async function* clipFrames(total, alive) {
  const STEP = 1 / 30, queue = [{ t: 0, image: createImageBitmap(video) }]; let last = 0, wake = () => {}, seen = performance.now(), playing = true, skipped = false;
  const grab = (now, meta) => {
    if (!playing) return; seen = performance.now();
    if (meta.mediaTime - last > 0.1) { skipped = true; playing = false; video.pause(); wake(); return; } // pictures were missed: jump back and take each one
    video.requestVideoFrameCallback(grab);
    if (meta.mediaTime > last + STEP * 0.6) { last = meta.mediaTime; queue.push({ t: last, image: createImageBitmap(video) }); }
    if (queue.length >= 5) video.pause(); wake();
  };
  const go = () => { seen = performance.now(); video.play().catch(() => {}); };
  video.onended = () => wake(); video.requestVideoFrameCallback(grab); go();
  try {
    while (alive()) {
      if (queue.length) { const x = queue.shift(); if (queue.length < 2 && video.paused && !video.ended && !skipped) go(); yield { t: x.t, image: await x.image }; continue; }
      if (skipped || video.ended || performance.now() - seen > 800) break;
      await new Promise((ok) => { wake = ok; setTimeout(ok, 200); });
    }
  } finally { playing = false; video.onended = null; if (alive()) video.pause(); for (const x of queue) x.image.then((i) => i.close(), () => {}); }
  if (video.ended && total - last < 0.1) return;
  for (let n = Math.floor(last / STEP + 0.5) + 1; alive() && n * STEP < total - 0.001; n++) { await seekClip(n); yield { t: n * STEP, image: await createImageBitmap(video) }; }
}
async function captureFrames() {
  const id = ++loopId, total = video.duration, alive = () => id === loopId, photo = $('photo');
  prep = null; showControls(); await loadModel(); hint('กำลังเตรียม'); await prepareDetail(); if (tracker.objects.length) await tracker.restart();
  if (!alive()) return;
  await seekClip(0); sizeOverlay();
  for (let n = 0; n < 12; n++) detect(0, lastDetectTs + 33); // the tracker needs a few frames to settle
  const base = lastDetectTs + 33;
  beginRecording('file', 0, clipName);
  $('record').disabled = false; $('record').textContent = 'หยุด';
  photo.width = video.videoWidth; photo.height = video.videoHeight;
  try {
    for await (const { t, image } of clipFrames(total, () => alive() && !!recording)) {
      photo.getContext('2d').drawImage(image, 0, 0); photo.hidden = false; // the video itself runs a little ahead
      for (const o of tracker.objects.filter((x) => !x.id && x.n / 30 <= t + 0.001)) await tracker.mark(o, o.selection, o.still, o.still.width, o.still.height);
      await handleClipFrame(image, t * 1000, base + t * 1000); image.close();
      if (!alive() || !recording) return;
      hint(`กำลังจับท่าจากคลิป ${Math.round(100 * t / total)}%`);
      await new Promise((ok) => { const c = new MessageChannel(); c.port1.onmessage = ok; c.port2.postMessage(0); });
    }
  } catch (e) { if (!alive()) return; showError(e.message); }
  if (!alive() || !recording) return;
  loopId++; await finishRecording();
}

// ---------- saved recordings ----------
async function refresh() {
  const list = await (await api('/api/recordings')).json(), ul = $('recordings');
  ul.replaceChildren();
  if (!list.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = 'ยังไม่มี เปิดกล้องแล้วกดบันทึกเพื่อเก็บท่าแรก'; ul.append(li); return; }
  for (const rec of list) {
    const li = document.createElement('li'); li.dataset.id = rec.id; li.className = opened?.id === rec.id ? 'on' : '';
    const button = (label, cls, fn) => { const b = document.createElement('button'); b.textContent = label; b.className = cls; b.onclick = guard(() => fn(b)); return b; };
    const open = button(rec.name, 'open', () => openRecording(rec.id));
    const info = document.createElement('small'); info.textContent = `${rec.source.kind === 'image' ? 'รูปภาพ' : `${(rec.durationMs / 1000).toFixed(1)} วินาที`}  ${new Date(rec.createdAt).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' })}`;
    const rename = button('เปลี่ยนชื่อ', 'quiet', () => {
      const input = document.createElement('input'); input.value = rec.name; input.maxLength = 120; input.setAttribute('aria-label', 'ชื่อใหม่');
      open.replaceWith(input); input.focus(); input.select(); let done = false;
      const end = guard(async (keep) => {
        if (done) return; done = true;
        if (keep && input.value.trim() && input.value !== rec.name) {
          await api(`/api/recordings/${rec.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: input.value }) });
          if (opened?.id === rec.id) { opened.name = input.value.trim(); updatePreview(); }
        }
        await refresh();
      });
      input.onkeydown = (e) => { if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); }; input.onblur = () => end(true);
    });
    const del = button('ลบ', 'quiet', async (b) => {
      if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'ลบถาวร?'; b.classList.add('danger'); setTimeout(() => { delete b.dataset.sure; b.textContent = 'ลบ'; b.classList.remove('danger'); }, 4000); return; }
      await api(`/api/recordings/${rec.id}`, { method: 'DELETE' });
      if (opened?.id === rec.id) { if (mode === 'replay') stopSource(); closeRecording(); }
      await refresh();
    });
    li.append(open, info, rename, del); ul.append(li);
  }
}
const updatePreview = () => { if (opened) $('preview').textContent = buildAiText(opened, $('question').value); };
async function openRecording(id, replay = true) {
  const rec = await (await api(`/api/recordings/${id}`)).json();
  if (replay) { if (recording) await finishRecording(); stopSource(); }
  opened = rec; $('send').hidden = false; $('send-title').textContent = `ส่ง "${rec.name}" ให้ AI`; updatePreview();
  $('dl-bvh').href = `/api/recordings/${id}/motion.bvh`; $('dl-csv').href = `/api/recordings/${id}/angles.csv`; $('dl-json').href = `/api/recordings/${id}?download`;
  for (const li of $('recordings').children) li.classList.toggle('on', li.dataset.id === id);
  if (replay) openReplay();
}
function closeRecording() { opened = null; $('send').hidden = true; for (const li of $('recordings').children) li.classList.remove('on'); }
function openReplay() {
  if (mode !== 'idle') stopSource();
  setMode('replay'); $('seek').max = Math.max(opened.durationMs, opened.frames.at(-1).t); $('seek').value = 0; seek(0); $('play').disabled = $('seek').disabled = opened.frames.length < 2; if (opened.frames.length > 1) play(); else pause();
}
function seek(t) {
  let f = opened.frames[0]; for (const x of opened.frames) { if (x.t > t) break; f = x; }
  const { width: w, height: h } = opened.source;
  draw(f, w || 1280, h || 720, false); showAngles(f); $('seek-time').textContent = `${(t / 1000).toFixed(1)} / ${($('seek').max / 1000).toFixed(1)}`;
}
function pause() { clearInterval(replayTimer); replayTimer = 0; $('play').textContent = 'เล่น'; }
function play() {
  if (Number($('seek').value) >= Number($('seek').max)) $('seek').value = 0;
  let last = performance.now(), t = Number($('seek').value); $('play').textContent = 'หยุด'; clearInterval(replayTimer);
  replayTimer = setInterval(() => {
    const now = performance.now(); t += now - last; last = now;
    $('seek').value = t; seek(Math.min(t, Number($('seek').max))); if (t >= Number($('seek').max)) pause();
  }, 33);
}

async function copy(textValue, button) {
  try { await navigator.clipboard.writeText(textValue); }
  catch { const a = document.createElement('textarea'); a.value = textValue; (document.querySelector('dialog[open]') || document.body).append(a); a.select(); const ok = document.execCommand('copy'); a.remove(); if (!ok) throw new Error('คัดลอกไม่ได้ เลือกข้อความแล้วกด Ctrl+C'); }
  const old = button.dataset.label ??= button.textContent; button.textContent = 'คัดลอกแล้ว'; setTimeout(() => { button.textContent = old; }, 1500);
}

// ---------- several cameras ----------
let multiTimer = 0, multiBusy = false, recordingAll = false;
function showMulti(s) {
  recordingAll = s.recording != null;
  $('multi-list').replaceChildren(...s.cameras.map((c) => { const li = document.createElement('li'); li.textContent = `${c.name}: ${!c.active ? 'ยังไม่เห็นคน' : c.ready ? (c.angle ? `พร้อม ทำมุม ${c.angle}°${c.angle < 30 ? ' (ชิดกันไป ควรห่างกว่านี้)' : ''}` : 'พร้อม (กล้องหลัก)') : 'เห็นคนแล้ว ยังไม่ได้ปรับตำแหน่ง'}`; return li; }));
  $('multi-calibrate').disabled = s.calibrating || recordingAll;
  $('multi-record').textContent = recordingAll ? `หยุดบันทึกรวม (${s.recording} วิ)` : 'บันทึกรวม';
  $('multi-note').textContent = s.calibrating ? 'กำลังปรับ ขยับแขนขาช้าๆ' : '';
  if (mode === 'idle') showAvatar(s.frame);
}
const multiCall = async (path, options) => showMulti(await (await api(path, options)).json());
$('multi').ontoggle = () => {
  clearInterval(multiTimer);
  if (!$('multi').open) return;
  multiTimer = setInterval(async () => { if (multiBusy) return; multiBusy = true; try { await multiCall('/api/multi'); } catch { /* the header already says the program stopped */ } multiBusy = false; }, 150);
};
$('multi-calibrate').onclick = guard(() => multiCall('/api/multi/calibrate', { method: 'POST' }));
$('multi-record').onclick = guard(async () => { const stopping = recordingAll; await multiCall(`/api/multi/${stopping ? 'stop' : 'record'}`, { method: 'POST' }); if (stopping) await refresh(); });

// ---------- wiring ----------
$('camera').onclick = guard(() => (mode === 'camera' ? closeAll() : startCamera()));
$('record').onclick = guard(record);
$('pick-file').onclick = () => $('file').click();
$('file').onchange = guard(async () => { const f = $('file').files[0]; $('file').value = ''; if (f) await captureAny(f); });
$('big-camera').onclick = () => $('camera').click();
$('big-file').onclick = () => $('file').click();
stage.ondragover = (e) => { e.preventDefault(); stage.classList.add('dropping'); };
stage.ondragleave = () => stage.classList.remove('dropping');
stage.ondrop = guard(async (e) => { e.preventDefault(); stage.classList.remove('dropping'); const f = e.dataTransfer.files[0]; if (f) await captureAny(f); });
for (const type of ['dragover', 'drop']) window.addEventListener(type, (e) => e.preventDefault()); // a missed drop must not leave the page
$('device').onchange = guard(async () => { const id = $('device').value; if (id) saved.set(id); if (mode === 'camera') await startCamera(id); });
$('model').onchange = guard(async () => { if (mode === 'camera') { loopId++; await loadModel(); runCamera(); } });
$('detail').onchange = guard(async () => { detail.reset(); if (mode === 'camera') await prepareDetail(); });
$('mark').onclick = guard(() => startMarking());
$('mark-clip').onclick = guard(() => startMarking());
$('mark-use').onclick = useMark;
$('mark-name').onkeydown = (e) => { if (e.key === 'Enter') useMark(); };
$('mark-again').onclick = guard(async () => { if (marking && !marking.busy) await freeze(marking); });
$('mark-cancel').onclick = guard(cancelMark);
let scrub = null; // one seek at a time, always ending on the newest position
$('prep-seek').oninput = guard(async () => {
  $('prep-time').textContent = ($('prep-seek').value / 30).toFixed(1); if (scrub) return; 
  let at; scrub = true; try { while (at !== $('prep-seek').value && prep) { at = $('prep-seek').value; await seekClip(Number(at)); sizeOverlay(); } } finally { scrub = null; }
});
$('prep-start').onclick = guard(async () => { if (scrub) return; $('prep-start').disabled = true; try { await (mode === 'image' ? captureImage() : captureFrames()); } finally { $('prep-start').disabled = false; } });
$('prep-close').onclick = () => stopSource();
$('retry-save').onclick = guard(async () => { if (unsaved) await saveRecording(unsaved); });
$('play').onclick = () => (replayTimer ? pause() : play());
$('seek').oninput = () => { pause(); seek(Number($('seek').value)); };
$('close-replay').onclick = () => { stopSource(); closeRecording(); };
$('question').oninput = updatePreview;
$('copy').onclick = guard(() => copy($('preview').textContent, $('copy')));
$('save-txt').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([$('preview').textContent], { type: 'text/plain;charset=utf-8' })); a.download = `mocap-${opened.id}.txt`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
$('open-connect').onclick = guard(async () => {
  const s = await (await api('/api/mcp-setup')).json();
  $('mcp-config').textContent = JSON.stringify(s.config, null, 2); $('mcp-cli').textContent = s.claudeCode; $('connect').showModal();
});
$('copy-config').onclick = guard(() => copy($('mcp-config').textContent, $('copy-config')));
$('copy-cli').onclick = guard(() => copy($('mcp-cli').textContent, $('copy-cli')));
window.addEventListener('beforeunload', (e) => { if (recording || unsaved) e.preventDefault(); });
setMode('idle'); connect(); guard(refresh)();
