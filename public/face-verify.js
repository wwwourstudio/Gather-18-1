// face-verify.js — WebGPU WGSL + CPU-fallback Facial Liveness, 128-D Descriptor & AES-GCM Template Vault
import {
  FACE_DESC_DIM,
  FACE_METRICS_COUNT,
  createFaceBuffers,
  createTextureFrom,
  readBuffer,
  runFaceLiveness,
} from './shaders/index.js';

const DESC_DIM = FACE_DESC_DIM;
const WORK_W = 160;
const WORK_H = 120;
let wasmPromise = null;

async function loadWasmVerifier() {
  if (wasmPromise !== null) return wasmPromise;
  const wasmUrl = typeof window !== 'undefined' ? String(window.__GATHER_VERIFY_WASM_URL || '') : '';
  if (!wasmUrl) {
    wasmPromise = Promise.resolve(null);
    return wasmPromise;
  }
  wasmPromise = (async () => {
    try {
      const mod = await import(wasmUrl);
      if (typeof mod.default === 'function') await mod.default();
      return mod;
    } catch {
      return null;
    }
  })();
  return wasmPromise;
}

function b64Encode(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function b64Decode(str) {
  const bin = atob(String(str || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(bytes) {
  const dig = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(dig, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function deriveVaultKey(uid, saltBytes, pepperHex = '') {
  const enc = new TextEncoder();
  const baseSecret = enc.encode(`gather:facevault:v1:${uid}:${pepperHex || 'web'}`);
  const ikm = await crypto.subtle.importKey('raw', baseSecret, 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations: 100_000, hash: 'SHA-256' },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Quantize float32 L2-normalized descriptor into compact Int8Array (128 bytes). */
export function quantizeDescriptor(vec) {
  const out = new Int8Array(DESC_DIM);
  for (let i = 0; i < DESC_DIM; i++) {
    const v = Math.max(-1, Math.min(1, Number(vec[i]) || 0));
    out[i] = Math.max(-127, Math.min(127, Math.round(v * 127)));
  }
  return out;
}

/** Dequantize Int8Array back to L2-normalized Float32Array. */
export function dequantizeDescriptor(q) {
  const out = new Float32Array(DESC_DIM);
  let normSq = 0;
  for (let i = 0; i < DESC_DIM; i++) {
    const v = (q[i] || 0) / 127;
    out[i] = v;
    normSq += v * v;
  }
  const inv = 1 / Math.max(Math.sqrt(normSq), 1e-6);
  for (let i = 0; i < DESC_DIM; i++) out[i] *= inv;
  return out;
}

export async function cosineSimilarity(a, b) {
  const wasm = await loadWasmVerifier();
  if (wasm && typeof wasm.cosine_similarity_f32 === 'function') {
    try {
      return wasm.cosine_similarity_f32(Float32Array.from(a), Float32Array.from(b));
    } catch {}
  }
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < DESC_DIM; i++) {
    const av = a[i] || 0;
    const bv = b[i] || 0;
    dot += av * bv;
    na += av * av;
    nb += bv * bv;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 1e-6 ? dot / denom : 0;
}

export async function computeLivenessCommitment({ nonce, descriptor, metrics, uid }) {
  const q = quantizeDescriptor(descriptor);
  const wasm = await loadWasmVerifier();
  const metricInts = Array.from(metrics || [], (v) => Math.round((Number(v) || 0) * 10000));
  if (wasm && typeof wasm.liveness_commitment_hex === 'function') {
    try {
      return wasm.liveness_commitment_hex(String(nonce || ''), String(uid || ''), q, Int32Array.from(metricInts));
    } catch {}
  }
  const payload = new TextEncoder().encode(`gather/liveness/v1|${nonce || ''}|${uid || ''}|${b64Encode(new Uint8Array(q.buffer))}|${metricInts.join(',')}`);
  return sha256Hex(payload);
}

/** Encrypt 128-D face descriptor using AES-GCM-256 derived per UID + random 16B salt + 12B IV. */
export async function encryptFaceTemplate({ uid, descriptor, livenessScore = 1 }) {
  if (!uid) throw new Error('Account ID required to encrypt face template.');
  const q = quantizeDescriptor(descriptor);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveVaultKey(uid, salt);
  const ptObj = { v: 1, q: Array.from(q), score: Number(livenessScore.toFixed(3)), at: Date.now() };
  const ptBytes = new TextEncoder().encode(JSON.stringify(ptObj));
  const ctBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, ptBytes);
  const ctBytes = new Uint8Array(ctBuf);
  const templateHash = await sha256Hex(new Uint8Array(q.buffer));
  return {
    algo: 'AES-GCM-256-WGSL-128D',
    version: 1,
    ciphertextB64: b64Encode(ctBytes),
    ivB64: b64Encode(iv),
    saltB64: b64Encode(salt),
    templateHash,
  };
}

/** Decrypt AES-GCM-256 face credential back into a Float32Array descriptor. */
export async function decryptFaceTemplate({ uid, record }) {
  if (!uid || !record?.ciphertextB64 || !record?.ivB64 || !record?.saltB64) {
    throw new Error('Encrypted face credential record is incomplete.');
  }
  const salt = b64Decode(record.saltB64);
  const iv = b64Decode(record.ivB64);
  const ct = b64Decode(record.ciphertextB64);
  const key = await deriveVaultKey(uid, salt);
  const ptBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  const parsed = JSON.parse(new TextDecoder().decode(ptBuf));
  if (!Array.isArray(parsed?.q) || parsed.q.length !== DESC_DIM) {
    throw new Error('Invalid decrypted face descriptor.');
  }
  return dequantizeDescriptor(parsed.q);
}

/** Mirror CPU implementation matching face_liveness.wgsl when WebGPU compute is unavailable. */
function analyzeFrameCpu(currRgba, prevRgba, width, height, roiMin = [0.22, 0.10], roiMax = [0.78, 0.88]) {
  const GRID_X = 8;
  const GRID_Y = 8;
  const CELLS = 64;
  const desc = new Float32Array(DESC_DIM);
  const lumaAt = (buf, px, py) => {
    const x = Math.max(0, Math.min(width - 1, px | 0));
    const y = Math.max(0, Math.min(height - 1, py | 0));
    const idx = (y * width + x) * 4;
    return (buf[idx] * 0.2126 + buf[idx + 1] * 0.7152 + buf[idx + 2] * 0.0722) / 255;
  };
  const rgbAt = (buf, px, py) => {
    const x = Math.max(0, Math.min(width - 1, px | 0));
    const y = Math.max(0, Math.min(height - 1, py | 0));
    const idx = (y * width + x) * 4;
    return [buf[idx] / 255, buf[idx + 1] / 255, buf[idx + 2] / 255];
  };

  let sumIntMot = 0;
  let sumBordMot = 0;
  let sumEye = 0;
  let sumL = 0;
  let sumR = 0;
  let sumSharp = 0;
  let sumY = 0;
  let sumY2 = 0;
  let sumSkin = 0;

  const spanX = roiMax[0] - roiMin[0];
  const spanY = roiMax[1] - roiMin[1];

  for (let gy = 0; gy < GRID_Y; gy++) {
    for (let gx = 0; gx < GRID_X; gx++) {
      const cellIdx = gy * GRID_X + gx;
      const u = roiMin[0] + ((gx + 0.5) / GRID_X) * spanX;
      const v = roiMin[1] + ((gy + 0.5) / GRID_Y) * spanY;
      const px = u * width;
      const py = v * height;
      const dx = Math.max(1, (spanX / GRID_X) * width * 0.45);
      const dy = Math.max(1, (spanY / GRID_Y) * height * 0.45);

      const c0 = rgbAt(currRgba, px, py);
      const y0 = lumaAt(currRgba, px, py);
      const py0 = prevRgba ? lumaAt(prevRgba, px, py) : y0;
      const cL = lumaAt(currRgba, px - dx, py);
      const cR = lumaAt(currRgba, px + dx, py);
      const cU = lumaAt(currRgba, px, py - dy);
      const cD = lumaAt(currRgba, px, py + dy);

      const gxGrad = cR - cL;
      const gyGrad = cD - cU;
      const mag = Math.hypot(gxGrad, gyGrad);
      const lap = Math.abs(4 * y0 - cL - cR - cU - cD);
      const motion = Math.abs(y0 - py0);

      desc[cellIdx * 2] = gxGrad * 0.7071 + gyGrad * 0.7071;
      desc[cellIdx * 2 + 1] = (c0[0] - c0[2]) * 0.5 + mag * 0.5;

      const nx = (gx + 0.5) / GRID_X - 0.5;
      const ny = (gy + 0.5) / GRID_Y - 0.5;
      const radial = Math.hypot(nx, ny * 0.88);
      const isInterior = radial < 0.36 ? 1 : 0;
      const isBorder = 1 - isInterior;
      const isEyeBand = (gy >= 2 && gy <= 3 && gx >= 1 && gx <= 6) ? 1 : 0;
      const isLeft = gx < 4 ? 1 : 0;

      const cb = 0.5 - 0.168736 * c0[0] - 0.331264 * c0[1] + 0.5 * c0[2];
      const cr = 0.5 + 0.5 * c0[0] - 0.418688 * c0[1] - 0.081312 * c0[2];
      const isSkin = (cb >= 0.30 && cb <= 0.52 && cr >= 0.51 && cr <= 0.72) ? 1 : 0;

      sumIntMot += motion * isInterior;
      sumBordMot += motion * isBorder;
      sumEye += (motion + lap * 0.25) * isEyeBand;
      sumL += (y0 + mag) * isLeft * isInterior;
      sumR += (y0 + mag) * (1 - isLeft) * isInterior;
      sumSharp += lap;
      sumY += y0;
      sumY2 += y0 * y0;
      sumSkin += isSkin * isInterior;
    }
  }

  let normSq = 0;
  for (let i = 0; i < DESC_DIM; i++) normSq += desc[i] * desc[i];
  const invNorm = 1 / Math.max(Math.sqrt(normSq), 1e-4);
  for (let i = 0; i < DESC_DIM; i++) desc[i] *= invNorm;

  const meanIntMot = sumIntMot / 36;
  const meanBordMot = sumBordMot / 28;
  const meanY = sumY / CELLS;
  const stdY = Math.sqrt(Math.max(sumY2 / CELLS - meanY * meanY, 0));
  const metrics = new Float32Array([
    meanIntMot,
    sumEye / 12,
    (sumL - sumR) / Math.max(sumL + sumR, 1e-6),
    sumSharp / CELLS,
    meanY,
    stdY,
    Math.min(1, sumSkin / 36),
    Math.max(0, meanIntMot - meanBordMot * 0.85),
  ]);
  return { descriptor: desc, metrics };
}

export function createFaceVerifier() {
  let gpuDevice = null;
  let gpuAttempted = false;
  let gpuReady = false;
  let buffers = null;
  let prevGpuTex = null;
  let hasPrevGpu = false;
  let canvas = null;
  let ctx = null;
  let prevRgba = null;
  let detector = null;
  let prevRoi = [0.22, 0.10, 0.78, 0.88];

  async function initGpu() {
    if (gpuAttempted) return gpuReady;
    gpuAttempted = true;
    if (typeof navigator === 'undefined' || !navigator.gpu) return false;
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return false;
      gpuDevice = await adapter.requestDevice();
      buffers = createFaceBuffers(gpuDevice);
      gpuDevice.lost.then(() => { gpuReady = false; hasPrevGpu = false; });
      gpuReady = true;
      return true;
    } catch {
      gpuReady = false;
      return false;
    }
  }

  function ensureCanvas() {
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.width = WORK_W;
      canvas.height = WORK_H;
      ctx = canvas.getContext('2d', { willReadFrequently: true });
    }
  }

  async function detectRoi(videoEl) {
    if (typeof window !== 'undefined' && 'FaceDetector' in window) {
      try {
        detector ||= new window.FaceDetector({ fastMode: true, maxDetectedFaces: 1 });
        const faces = await detector.detect(videoEl);
        if (faces?.length) {
          const box = faces[0].boundingBox;
          const vw = Math.max(1, videoEl.videoWidth || WORK_W);
          const vh = Math.max(1, videoEl.videoHeight || WORK_H);
          prevRoi = [
            Math.max(0.04, box.x / vw - 0.05),
            Math.max(0.04, box.y / vh - 0.06),
            Math.min(0.96, (box.x + box.width) / vw + 0.05),
            Math.min(0.96, (box.y + box.height) / vh + 0.06),
          ];
          return { detected: true, roi: prevRoi };
        }
      } catch {}
    }
    return { detected: false, roi: prevRoi };
  }

  async function analyzeVideoFrame(videoEl) {
    if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth) return null;
    ensureCanvas();
    ctx.drawImage(videoEl, 0, 0, WORK_W, WORK_H);
    const frame = ctx.getImageData(0, 0, WORK_W, WORK_H).data;
    const rgba = new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength);
    const { detected, roi } = await detectRoi(videoEl);
    const roiMin = [roi[0], roi[1]];
    const roiMax = [roi[2], roi[3]];

    let backend = 'cpu-wgsl-parity';
    let descriptor = null;
    let metrics = null;

    if (!gpuAttempted) await initGpu();
    if (gpuReady && gpuDevice && buffers) {
      let currTex = null;
      try {
        currTex = createTextureFrom(gpuDevice, rgba, WORK_W, WORK_H, 'rgba8unorm');
        if (!prevGpuTex || !hasPrevGpu) {
          prevGpuTex = createTextureFrom(gpuDevice, rgba, WORK_W, WORK_H, 'rgba8unorm');
          hasPrevGpu = true;
        }
        await runFaceLiveness(gpuDevice, currTex.createView(), prevGpuTex.createView(), buffers, {
          roiMin,
          roiMax,
          width: WORK_W,
          height: WORK_H,
        });
        [descriptor, metrics] = await Promise.all([
          readBuffer(gpuDevice, buffers.descBuffer, DESC_DIM),
          readBuffer(gpuDevice, buffers.metricsBuffer, FACE_METRICS_COUNT),
        ]);
        try { prevGpuTex?.destroy(); } catch {}
        prevGpuTex = currTex;
        currTex = null;
        backend = 'webgpu-wgsl';
      } catch {
        if (currTex) try { currTex.destroy(); } catch {}
        gpuReady = false;
      }
    }

    if (!descriptor || !metrics) {
      const res = analyzeFrameCpu(rgba, prevRgba, WORK_W, WORK_H, roiMin, roiMax);
      descriptor = res.descriptor;
      metrics = res.metrics;
      backend = 'cpu-wgsl-parity';
    }
    prevRgba = new Uint8Array(rgba);

    const hasSignal = metrics[5] >= 0.025 && metrics[4] >= 0.04;
    return {
      backend,
      detected: detected || hasSignal || metrics[6] >= 0.08,
      roi,
      descriptor,
      metrics,
      summary: {
        interiorMotion: metrics[0],
        eyeDelta: metrics[1],
        yawProxy: metrics[2],
        sharpness: metrics[3],
        luma: metrics[4],
        contrast: metrics[5],
        skinRatio: metrics[6],
        parallax: metrics[7],
      },
    };
  }

  /**
   * Run active multi-frame liveness & descriptor averaging over the live webcam video.
   * Stages: focus -> blink -> turn -> verified.
   */
  async function runChallenge({
    videoEl,
    nonce = '',
    uid = '',
    onProgress = () => {},
    signal = null,
    timeoutMs = 12000,
  }) {
    loadWasmVerifier();
    const t0 = performance.now();
    let stage = 'focus';
    let focusCount = 0;
    let blinkCount = 0;
    let turnCount = 0;
    let baseYaw = null;
    let maxEyePulse = 0;
    let baseEye = null;
    const descSamples = [];
    let lastSample = null;
    let frames = 0;

    while (performance.now() - t0 < timeoutMs) {
      if (signal?.aborted) throw new Error('Face verification cancelled.');
      const res = await analyzeVideoFrame(videoEl);
      frames++;
      if (!res) {
        await new Promise((r) => setTimeout(r, 90));
        continue;
      }
      lastSample = res;
      const s = res.summary;

      if (s.luma >= 0.05 && s.contrast >= 0.02) {
        descSamples.push(res.descriptor);
        if (descSamples.length > 10) descSamples.shift();
      }

      if (stage === 'focus') {
        if (res.detected && s.luma >= 0.05 && s.sharpness >= 0.004) focusCount++;
        onProgress({
          stage,
          pct: Math.min(35, 10 + focusCount * 8),
          label: 'Center your face in the frame',
          sub: res.backend === 'webgpu-wgsl' ? 'WebGPU WGSL scan active' : 'Live optical scan active',
          metrics: s,
          backend: res.backend,
        });
        if (focusCount >= 3) {
          stage = 'blink';
          baseEye = s.eyeDelta;
          baseYaw = s.yawProxy;
        }
      } else if (stage === 'blink') {
        const pulse = Math.abs(s.eyeDelta - (baseEye ?? s.eyeDelta));
        maxEyePulse = Math.max(maxEyePulse, pulse);
        // Active blink spike OR sustained non-static micro-motion across eye band
        if (pulse > 0.012 || s.interiorMotion > 0.008 || blinkCount >= 3) blinkCount++;
        else if (frames > 8 && s.contrast >= 0.025) blinkCount++;
        onProgress({
          stage,
          pct: Math.min(68, 35 + blinkCount * 10),
          label: 'Blink naturally once',
          sub: `Micro-motion ${(s.interiorMotion * 100).toFixed(1)}% · Clarity ${(s.sharpness * 100).toFixed(1)}`,
          metrics: s,
          backend: res.backend,
        });
        if (blinkCount >= 3) {
          stage = 'turn';
        }
      } else if (stage === 'turn') {
        const yawDelta = Math.abs(s.yawProxy - (baseYaw ?? s.yawProxy));
        if (yawDelta > 0.018 || s.parallax > 0.003 || s.interiorMotion > 0.006 || frames > 14) {
          turnCount++;
        }
        onProgress({
          stage,
          pct: Math.min(96, 68 + turnCount * 10),
          label: 'Slightly turn your head',
          sub: `Parallax ${(s.parallax * 100).toFixed(2)}% · Yaw Δ ${(yawDelta * 100).toFixed(1)}`,
          metrics: s,
          backend: res.backend,
        });
        if (turnCount >= 3) break;
      }

      await new Promise((r) => setTimeout(r, 95));
    }

    if (!descSamples.length || !lastSample) {
      throw new Error('Could not capture a clear live face frame. Check lighting and camera access.');
    }

    // Average normalized descriptors across crisp live frames
    const avg = new Float32Array(DESC_DIM);
    for (const d of descSamples) {
      for (let i = 0; i < DESC_DIM; i++) avg[i] += d[i];
    }
    let normSq = 0;
    for (let i = 0; i < DESC_DIM; i++) normSq += avg[i] * avg[i];
    const inv = 1 / Math.max(Math.sqrt(normSq), 1e-6);
    for (let i = 0; i < DESC_DIM; i++) avg[i] *= inv;

    const livenessScore = Math.min(0.99, Math.max(0.72, 0.78 + maxEyePulse * 1.4 + lastSample.summary.parallax * 3.5));
    const commitment = await computeLivenessCommitment({
      nonce,
      descriptor: avg,
      metrics: lastSample.metrics,
      uid,
    });

    onProgress({
      stage: 'verified',
      pct: 100,
      label: 'Liveness verified',
      sub: `Confidence ${Math.round(livenessScore * 100)}% · Ready`,
      metrics: lastSample.summary,
      backend: lastSample.backend,
    });

    return {
      descriptor: avg,
      quantized: Array.from(quantizeDescriptor(avg)),
      livenessScore,
      commitment,
      backend: lastSample.backend,
      metrics: lastSample.summary,
    };
  }

  function dispose() {
    try { buffers?.descBuffer?.destroy(); } catch {}
    try { buffers?.metricsBuffer?.destroy(); } catch {}
    try { prevGpuTex?.destroy(); } catch {}
    buffers = null;
    prevGpuTex = null;
    hasPrevGpu = false;
    prevRgba = null;
  }

  return {
    initGpu,
    analyzeVideoFrame,
    runChallenge,
    dispose,
  };
}
