// Verified shared compute — the worker client.
//
// This is the untrusted half of docs/VERIFY.md protocol 1: the browser that computes C = A·B and proves it did.
// It runs in the viewer's own tab, so the first rule is that it must be invisible. A worker that drops a frame of
// the show to earn a fraction of a cent has cost its host more than it earned. Every loop in here is bounded by a
// time budget, and nothing starts while the studio is busy.
//
// The second rule is that the commit must be honest by construction, not by discipline. The bytes that are hashed
// into the Merkle root are the *same* Uint8Array objects that are later uploaded — there is no second encoding
// pass that could disagree with the first, and nothing recomputes C after the root is sent. See `runJob`.
//
// Created by app.js through createComputeWorker(...). Every browser capability it needs is injected, so the whole
// thing runs under Node in tests/vclient.test.js against the real verifier in lib/verify.js.
'use strict';

export const PROTO = 1;
export const PREC = Object.freeze({ F32: 'f32', F16IN: 'f16in-f32acc', I8: 'int8in-int32acc' });

/** Per-browser opt-in key. Never synced to the account: consent to lend a machine is given by the machine. */
export const OPT_KEY = 'compute';

export const LIMITS = Object.freeze({
  /** Longest uninterrupted slice of arithmetic. One frame at 60 Hz is 16.7 ms; 6 ms leaves the compositor room. */
  SLICE_MS: 6,
  /** The studio is considered too hot to borrow from when its last frames cost more than this. */
  FRAME_DEADLINE_MS: 12,
  /** Idle headroom required before a slice starts. */
  MIN_IDLE_MS: 150,
  /** How long a started job may sit paused before it is abandoned and the server reassigns it. */
  ABANDON_MS: 20_000,
  /** Rows per upload request. 64 rows of n = 1024 f32 is 256 KiB before base64. */
  UPLOAD_ROWS: 64,
  /** Largest n this client will accept from the server, per mode. */
  MAX_N: 4096,
});

// ---------------------------------------------------------------- domain separation (must match lib/verify.js)
const ASCII = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff; return b; };
const P_LEAF = ASCII('gather/verify/v1/leaf');
const P_NODE = ASCII('gather/verify/v1/node');
const P_ROOT = ASCII('gather/verify/v1/root');

const u32le = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b; };
const cat = (...parts) => {
  let n = 0; for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** Default SHA-256: WebCrypto in the browser, the same WebCrypto in Node ≥ 18. Injectable for tests. */
const webSha256 = async (bytes) => new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));

// ---------------------------------------------------------------- base64
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Written out rather than via btoa/Buffer so one implementation serves the browser and Node alike. */
export function b64encode(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    const has2 = i + 1 < bytes.length, has3 = i + 2 < bytes.length;
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | (has2 ? b >> 4 : 0)];
    out += has2 ? B64[((b & 15) << 2) | (has3 ? c >> 6 : 0)] : '=';
    out += has3 ? B64[c & 63] : '=';
  }
  return out;
}
export function b64decode(str) {
  const s = String(str).replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array((s.length * 3) >> 2);
  let at = 0, acc = 0, bits = 0;
  for (let i = 0; i < s.length; i++) {
    acc = (acc << 6) | B64.indexOf(s[i]); bits += 6;
    if (bits >= 8) { bits -= 8; out[at++] = (acc >> bits) & 0xff; }
  }
  return out.subarray(0, at);
}

// ---------------------------------------------------------------- matrices
/** Bytes per element on the wire, by mode. §5.2. */
export const inWidth = (mode) => (mode === PREC.I8 ? 1 : 4);

/** Decode an input matrix from wire bytes into the array type the arithmetic wants. */
export function decodeInput(bytes, n, mode) {
  const want = n * n * inWidth(mode);
  if (bytes.length !== want) throw new ClientError('length_mismatch', `${bytes.length} bytes, wanted ${want}`);
  if (mode === PREC.I8) return new Int8Array(bytes.buffer, bytes.byteOffset, n * n);
  const out = new Float32Array(n * n);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  for (let i = 0; i < n * n; i++) {
    const v = dv.getFloat32(i * 4, true);
    if (!Number.isFinite(v)) throw new ClientError('nonfinite', `input ${i}`);
    out[i] = v;
  }
  return out;
}

/**
 * Encode one row of C for the wire and the Merkle leaf.
 *
 * The accumulator type, not the input type, decides the width: f32 little-endian for both float modes, int32
 * little-endian for the exact mode. docs/VERIFY.md §5.2 only tabulated the *input* widths, which left the C
 * encoding undefined — see Phase 4 in audit/verify/REPORT.md. `−0` is normalised to `+0` before hashing (§9.1) so
 * two numerically equal results cannot produce different roots.
 */
export function encodeRow(row, mode) {
  const out = new Uint8Array(row.length * 4);
  const dv = new DataView(out.buffer);
  if (mode === PREC.I8) {
    for (let j = 0; j < row.length; j++) dv.setInt32(j * 4, row[j], true);
  } else {
    for (let j = 0; j < row.length; j++) dv.setFloat32(j * 4, row[j] === 0 ? 0 : row[j], true);
  }
  return out;
}

// ---------------------------------------------------------------- Merkle
/** leaf_i = H(prefix || u32le(i) || row_bytes). Index-bound, so permuting rows changes every leaf. */
export const merkleLeaf = (sha256, i, rowBytes) => sha256(cat(P_LEAF, u32le(i), rowBytes));

/**
 * Root over leaves in row order. An odd node at a level is PROMOTED unchanged, never duplicated and paired with
 * itself — duplication is the CVE-2012-2459 shape where two different leaf sequences share a root. §5.5.
 */
export async function merkleRoot(sha256, leaves) {
  if (!leaves.length) throw new ClientError('param_out_of_range', 'rows == 0');
  let level = leaves;
  while (level.length > 1) {
    const up = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 < level.length) up.push(await sha256(cat(P_NODE, level[i], level[i + 1])));
      else up.push(level[i]);
    }
    level = up;
  }
  return sha256(cat(P_ROOT, u32le(leaves.length), level[0]));
}

// ---------------------------------------------------------------- errors
/** Client-side refusal. `reason` is a docs/VERIFY.md §11 string where one fits, so logs read the same on both sides. */
export class ClientError extends Error {
  constructor(reason, detail) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = 'ClientError';
    this.reason = reason;
  }
}

// ---------------------------------------------------------------- the CPU path
const fr = Math.fround;

/**
 * One row of C = A·B, accumulated the way the hardware would.
 *
 * Float modes round after every multiply-add, because that is what an f32 accumulator does and it is the error the
 * verifier's bound is sized for. Computing this row in f64 would pass the check for the wrong reason — the same
 * trap Phase 3 found in the bounds harness.
 *
 * The exact mode accumulates in plain Numbers. docs/VERIFY.md §3.3 bounds |C_ij| ≤ n·2¹⁴ < 2³¹ for n ≤ 2¹⁷, so
 * every partial sum is an exact integer well inside 2⁵³; the assertion below is there so a future n never makes
 * that silently false.
 */
export function cpuRow(A, B, n, i, mode, out) {
  const exact = mode === PREC.I8;
  out.fill(0);
  for (let t = 0; t < n; t++) {
    const a = A[i * n + t];
    if (!a) continue;
    const bo = t * n;
    if (exact) for (let j = 0; j < n; j++) out[j] += a * B[bo + j];
    else for (let j = 0; j < n; j++) out[j] = fr(out[j] + fr(a * B[bo + j]));
  }
  if (exact) for (let j = 0; j < n; j++) if (!Number.isSafeInteger(out[j]) || out[j] > 0x7fffffff || out[j] < -0x80000000) throw new ClientError('param_out_of_range', `C[${i},${j}] overflows int32`);
  return out;
}

// ---------------------------------------------------------------- the GPU path
/**
 * WGSL: one output element per invocation, 16×16 workgroups, f32 accumulate. `rowOff` lets the host dispatch the
 * product in bands of rows so a big job is many short submissions rather than one long one — the compositor gets
 * the GPU back between bands, which is the same courtesy the CPU path pays with its time slices.
 *
 * Both float modes use this shader. `f16in-f32acc` inputs are f16-exact by precondition, so running them through
 * an f32 accumulator gives exactly the arithmetic §3.2 describes; the pack2x16float packing the spec mentions is a
 * bandwidth optimisation, and it is not here because nothing in this environment can prove a packed shader
 * correct (see Phase 4, deviation D8). The exact mode needs `dot4I8Packed` and stays on the CPU for the same
 * reason.
 */
export const WGSL_F32 = `
struct Dims { n: u32, rowOff: u32 };
@group(0) @binding(0) var<storage, read> A: array<f32>;
@group(0) @binding(1) var<storage, read> B: array<f32>;
@group(0) @binding(2) var<storage, read_write> C: array<f32>;
@group(0) @binding(3) var<uniform> d: Dims;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let i = g.y + d.rowOff;
  let j = g.x;
  if (i >= d.n || j >= d.n) { return; }
  var acc: f32 = 0.0;
  for (var t: u32 = 0u; t < d.n; t = t + 1u) {
    acc = acc + A[i * d.n + t] * B[t * d.n + j];
  }
  C[i * d.n + j] = acc;
}`;

/**
 * Which path a mode may take on this device.
 *
 * The exact mode would need the packed integer dot product and a shader this environment cannot test, so it is
 * CPU-only in protocol 1. A device that has not passed `gpuSelfTest` is not a GPU path at all.
 */
export function pickPath(device, mode) {
  if (!device || mode === PREC.I8) return 'cpu';
  return 'gpu';
}

/** Rows per GPU submission. Keeps each submit short enough that the compositor is never waiting on a long one. */
const GPU_BAND = 128;

/**
 * C = A·B on the GPU, in bands of rows. `between` is awaited after each band, which is where the caller checks
 * whether the studio has woken up and whether it should stop.
 */
export async function gpuMatmul(device, { A, B, n, between }) {
  const bytes = n * n * 4;
  const mk = (usage, size) => device.createBuffer({ size, usage });
  const U = globalThis.GPUBufferUsage || { STORAGE: 128, COPY_DST: 8, COPY_SRC: 4, UNIFORM: 64, MAP_READ: 1 };
  const bufA = mk(U.STORAGE | U.COPY_DST, bytes);
  const bufB = mk(U.STORAGE | U.COPY_DST, bytes);
  const bufC = mk(U.STORAGE | U.COPY_SRC, bytes);
  const bufD = mk(U.UNIFORM | U.COPY_DST, 8);
  const read = mk(U.MAP_READ | U.COPY_DST, bytes);
  device.queue.writeBuffer(bufA, 0, A.buffer, A.byteOffset, bytes);
  device.queue.writeBuffer(bufB, 0, B.buffer, B.byteOffset, bytes);

  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: WGSL_F32 }), entryPoint: 'main' },
  });
  const bind = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: bufA } },
      { binding: 1, resource: { buffer: bufB } },
      { binding: 2, resource: { buffer: bufC } },
      { binding: 3, resource: { buffer: bufD } },
    ],
  });

  const dims = new Uint32Array(2);
  dims[0] = n;
  for (let off = 0; off < n; off += GPU_BAND) {
    const band = Math.min(GPU_BAND, n - off);
    dims[1] = off;
    device.queue.writeBuffer(bufD, 0, dims.buffer, 0, 8);
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind);
    pass.dispatchWorkgroups(Math.ceil(n / 16), Math.ceil(band / 16));
    pass.end();
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
    if (between) await between(off + band);
  }

  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(bufC, 0, read, 0, bytes);
  device.queue.submit([enc.finish()]);
  const MAP_READ = (globalThis.GPUMapMode && globalThis.GPUMapMode.READ) || 1;
  await read.mapAsync(MAP_READ);
  const out = new Float32Array(read.getMappedRange().slice(0));
  read.unmap();
  for (const b of [bufA, bufB, bufC, bufD, read]) b.destroy && b.destroy();
  return out;
}

/**
 * Prove the device before trusting it with paid work.
 *
 * No WebGPU implementation was available while this was written, so the shader above is unexercised code until it
 * runs on a real adapter. A silently wrong GPU result is the worst outcome in the whole design — the worker is not
 * merely unpaid, it accumulates the fault pattern that gets a device paused. So the first job on a device runs a
 * 48×48 product on both paths and compares: the GPU is used only if it agrees with the CPU. Disagreement is not an
 * error to report to the user; it just means this device computes on its CPU.
 *
 * The comparison is a relative tolerance, not bit equality: a GPU may contract a multiply-add into an FMA or sum
 * in a different order, both of which are legitimate f32 accumulation and both of which the verifier's bound
 * covers.
 */
export async function gpuSelfTest(device, n = 48) {
  const A = new Float32Array(n * n), B = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) { A[i] = Math.sin(i * 0.7) * 2; B[i] = Math.cos(i * 1.3); }
  let got;
  try { got = await gpuMatmul(device, { A, B, n }); }
  catch { return false; }
  const row = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    cpuRow(A, B, n, i, PREC.F32, row);
    for (let j = 0; j < n; j++) {
      const want = row[j], diff = Math.abs(got[i * n + j] - want);
      if (!(diff <= Math.abs(want) * 1e-4 + 1e-5)) return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------- the worker
/**
 * @param {object} io
 * @param {(action: string, body: object) => Promise<any>} io.api      the studio's api() — POSTs to /api/studio
 * @param {{get:Function,set:Function}} io.store                       per-browser store (never the account)
 * @param {() => Promise<any>} [io.getDevice]                          resolves a shared GPUDevice, or null
 * @param {() => boolean} io.busy                                      THE studio-busy predicate (see below)
 * @param {() => {idleMs:number, frameMs:number}} io.headroom          idle time available and recent frame cost
 * @param {(bytes:Uint8Array)=>Promise<Uint8Array>} [io.sha256]
 * @param {() => number} [io.now]
 * @param {(ms:number)=>Promise<void>} [io.yield]                      hand the thread back between slices
 * @param {(msg:string)=>void} [io.note]                               one-line status for #dockNote
 *
 * `busy` and `headroom` are the two signals this file cannot derive for itself, and Phase 0 found that neither
 * existed: live-ness, on-stage-ness, the green room and screen share live in four different places in app.js, and
 * nothing at all reported idle time or frame cost. They are defined here as the interface the studio must satisfy:
 *
 *   busy()      → true whenever the tab owes someone a frame: live, on stage, in the green room, sharing a screen,
 *                 recording, or uploading. One predicate, computed by the studio, cheap enough to call per slice.
 *   headroom()  → { idleMs, frameMs }. idleMs is how long the main thread is expected to stay free (0 when
 *                 unknown, which stops work rather than guessing); frameMs is the recent worst frame cost in
 *                 milliseconds (0 when nothing is drawing).
 */
export function createComputeWorker(io) {
  const api = io.api;
  const store = io.store;
  const busy = io.busy || (() => false);
  const headroom = io.headroom || (() => ({ idleMs: 0, frameMs: 0 }));
  const sha256 = io.sha256 || webSha256;
  const now = io.now || (() => Date.now());
  const hand = io.yield || ((ms = 0) => new Promise((r) => setTimeout(r, ms)));
  const note = io.note || (() => {});
  const limits = { ...LIMITS, ...(io.limits || {}) };

  let running = false, stopping = false, device = null, deviceTried = false;
  const stats = { jobs: 0, accepted: 0, rejected: 0, abandoned: 0, rows: 0, lastReason: '', lastJob: '', gpuRejected: false };

  const enabled = () => !!store.get(OPT_KEY, false);
  const enable = (on) => { store.set(OPT_KEY, !!on); if (!on) stopping = true; return enabled(); };

  /** The only gate. Checked before a job starts and again between every slice of one. */
  function may() {
    if (!enabled() || stopping) return false;
    if (busy()) return false;
    const h = headroom() || {};
    if (!(Number(h.idleMs) >= limits.MIN_IDLE_MS)) return false;
    if (Number(h.frameMs) > limits.FRAME_DEADLINE_MS) return false;
    return true;
  }

  /** Wait for the studio to go quiet again. Resolves false when the job should be abandoned instead. */
  async function waitForQuiet(deadline) {
    while (!may()) {
      if (stopping || !enabled()) return false;
      if (now() > deadline) return false;
      await hand(250);
    }
    return true;
  }

  /**
   * The device, if there is one and it has proved itself. Tried once per session: a device that fails the
   * self-test, or throws while being asked for, is remembered as absent rather than retried per job.
   */
  async function getGpu(mode) {
    if (mode === PREC.I8) return null; // CPU-only in protocol 1; see pickPath
    if (!deviceTried) {
      deviceTried = true;
      try {
        device = io.getDevice ? await io.getDevice() : null;
        if (device && !(await gpuSelfTest(device))) { device = null; stats.gpuRejected = true; }
      } catch { device = null; }
    }
    return pickPath(device, mode) === 'gpu' ? device : null;
  }

  /**
   * Compute every row of C, in slices.
   *
   * Returns the rows as their on-wire bytes together with their leaf hashes, which is the form both the commit and
   * the upload need — one encoding, used twice, so they cannot disagree.
   */
  async function computeRows({ A, B, n, mode, deadline }) {
    const rows = [], leaves = [];
    const gpu = await getGpu(mode);
    let sliceStart = now();
    /** Between GPU bands and between CPU rows, the same question: may this still be running? */
    const breathe = async (at) => {
      if (!may() && !(await waitForQuiet(deadline))) throw new ClientError('deadline_missed', `paused at row ${at}`);
      if (now() - sliceStart >= limits.SLICE_MS) { await hand(0); sliceStart = now(); }
    };

    let whole = null;
    if (gpu) whole = await gpuMatmul(gpu, { A, B, n, between: breathe });

    const out = mode === PREC.I8 ? new Int32Array(n) : new Float32Array(n);
    for (let i = 0; i < n; i++) {
      await breathe(i);
      const row = whole ? whole.subarray(i * n, (i + 1) * n) : cpuRow(A, B, n, i, mode, out);
      const bytes = encodeRow(row, mode);
      rows.push(bytes);
      leaves.push(await merkleLeaf(sha256, i, bytes));
    }
    return { rows, leaves, path: whole ? 'gpu' : 'cpu' };
  }

  /**
   * One job, start to finish.
   *
   * The ordering here IS the security property, from this side as much as the verifier's: the root is computed and
   * committed before `ccommit` returns anything, so no challenge value can have influenced C. The uploaded bytes
   * are the identical arrays that were hashed.
   */
  async function runJob() {
    const job = await api('cjob', { proto: PROTO, worker_id: store.get('computeId', '') || undefined });
    if (!job || job.none) return { state: 'idle' };
    if (job.proto !== PROTO) throw new ClientError('proto_unsupported', String(job.proto));
    const mode = job.mode, n = Number(job.n);
    if (mode !== PREC.F32 && mode !== PREC.F16IN && mode !== PREC.I8) throw new ClientError('mode_unknown', String(mode));
    if (!Number.isInteger(n) || n <= 0 || n > limits.MAX_N) throw new ClientError('n_out_of_range', String(job.n));
    if (job.worker_id) store.set('computeId', job.worker_id);

    const A = decodeInput(b64decode(job.a), n, mode);
    const B = decodeInput(b64decode(job.b), n, mode);
    const deadline = now() + limits.ABANDON_MS;
    stats.jobs++; stats.lastJob = job.job_id;

    const { rows, leaves, path } = await computeRows({ A, B, n, mode, deadline });
    const root = await merkleRoot(sha256, leaves);

    // Commit first. Everything after this point is fixed.
    const chal = await api('ccommit', { proto: PROTO, job_id: job.job_id, root: hex(root), rows: n });
    if (!chal || chal.proto !== PROTO) throw new ClientError('proto_unsupported', String(chal && chal.proto));

    // The upload is not gated on `busy()`, unlike the arithmetic. Three reasons: the work is already done and
    // paid for in battery, an abandoned stream costs the worker the whole job (§10.1 -- no partial acceptance,
    // and the job is reassigned rather than resumed), and a few fetches are not what drops a frame. It still
    // yields between chunks so the encode never blocks a frame.
    for (let from = 0; from < n; from += limits.UPLOAD_ROWS) {
      const slice = rows.slice(from, Math.min(n, from + limits.UPLOAD_ROWS));
      await api('crows', { proto: PROTO, job_id: job.job_id, from, rows: b64encode(cat(...slice)) });
      stats.rows += slice.length;
      await hand(0);
    }

    const res = await api('copen', { proto: PROTO, job_id: job.job_id });
    const ok = res && res.result === 'accept';
    if (ok) stats.accepted++; else { stats.rejected++; stats.lastReason = (res && res.reason) || 'unknown'; }
    return { state: ok ? 'accepted' : 'rejected', reason: ok ? '' : stats.lastReason, path, job_id: job.job_id };
  }

  /** The loop. Starts only when opted in, stops on the first sign the tab has better things to do. */
  async function start() {
    if (running) return;
    running = true; stopping = false;
    try {
      while (!stopping && enabled()) {
        if (!may()) { await hand(1000); continue; }
        try {
          const r = await runJob();
          if (r.state === 'idle') { await hand(5000); continue; }
          if (r.state === 'accepted') note(`Lent some compute — ${stats.accepted} job${stats.accepted === 1 ? '' : 's'} done.`);
        } catch (e) {
          if (e instanceof ClientError && e.reason === 'deadline_missed') { stats.abandoned++; stats.lastReason = e.reason; await hand(2000); continue; }
          stats.lastReason = (e && e.reason) || 'network';
          await hand(5000);
        }
      }
    } finally { running = false; }
  }
  const stop = () => { stopping = true; };

  return {
    enabled, enable, start, stop, runJob, computeRows,
    isRunning: () => running,
    may,
    state: () => ({ ...stats, running, opted: enabled(), gpu: !!device }),
  };
}
