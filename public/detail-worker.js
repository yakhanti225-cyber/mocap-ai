// Fingers and face, from close-up crops, on their own thread.
import { FilesetResolver, HandLandmarker, FaceLandmarker } from '/vendor/vision_bundle.mjs';
let hand = null, face = null;
const plain = (a, z) => a.map((p) => (z ? [p.x, p.y, p.z] : [p.x, p.y]));
const run = {
  async load({ delegate = 'GPU' }) {
    const files = await FilesetResolver.forVisionTasks(new URL('/vendor/wasm', self.location).href, true);
    // The library clears its engine factory after each task, and a module only runs once, so hand it back every time.
    const { default: factory } = await import('/vendor/wasm/vision_wasm_module_internal.js');
    const make = async (T, path, extra) => {
      const go = (delegate) => { self.ModuleFactory = factory; return T.createFromOptions(files, { baseOptions: { modelAssetPath: path, delegate }, runningMode: 'IMAGE', ...extra }); };
      try { return await go(delegate); } catch (e) { console.warn('GPU ใช้ไม่ได้ เปลี่ยนเป็น CPU', e); return go('CPU'); }
    };
    hand = await make(HandLandmarker, '/models/hand_landmarker.task', { numHands: 2, minHandDetectionConfidence: 0.3, minHandPresenceConfidence: 0.4 });
    face = await make(FaceLandmarker, '/models/face_landmarker.task', { outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true });
    const c = new OffscreenCanvas(256, 256); c.getContext('2d').fillRect(0, 0, 256, 256); hand.detect(c); face.detect(c); return {};
  },
  detect({ strip, crops }) { // strip = square crops side by side
    const size = strip.height, out = crops.map((kind, n) => {
      const c = new OffscreenCanvas(size, size); c.getContext('2d').drawImage(strip, n * size, 0, size, size, 0, 0, size, size);
      if (kind === 'face') { const x = face.detect(c); return x.faceLandmarks[0] && x.faceBlendshapes[0] ? { b: x.faceBlendshapes[0].categories.map((q) => Math.round(q.score * 100)), m: [...x.facialTransformationMatrixes[0].data], mesh: plain(x.faceLandmarks[0]) } : null; }
      const x = hand.detect(c); return x.landmarks.map((q, k) => ({ i: plain(q), w: plain(x.worldLandmarks[k], true), s: x.handedness[k]?.[0]?.score ?? 0 }));
    });
    strip.close(); return { out };
  },
};
let queue = Promise.resolve();
self.onmessage = ({ data }) => { queue = queue.then(async () => { try { self.postMessage({ n: data.n, ...(await run[data.cmd](data)) }); } catch (e) { self.postMessage({ n: data.n, error: String(e?.message ?? e) }); } }); };
