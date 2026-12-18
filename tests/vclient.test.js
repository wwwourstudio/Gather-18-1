// Verified shared compute — public/verify-client.js, the worker client.
//
// GATE 4: an honest worker's result is accepted by the REAL verifier (lib/verify.js), in every mode, at an n whose
// Merkle tree has an odd level; a lying worker's is rejected with the right typed reason; and the worker never runs
// while the studio is busy.
//
// The verifier in here is lib/verify.js itself, not a stand-in. The only stand-in is the transport: `mkServer`
// below is a few dozen lines of state machine that enforces the one ordering the protocol rests on — no challenge
// value exists until the commit is recorded. Phase 5 replaces it with the real actions in lib/studio.js; when it
// does, this suite's expectations are what it has to satisfy.
const V = require('../lib/verify.js');
const C = require('../public/verify-client.js');
const crypto = require('node:crypto');

let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };
const rejects = async (name, reason, fn) => {
  try { await fn(); check(name, false, 'did not reject'); }
  catch (e) { check(name, e && e.reason === reason, `${(e && e.reason) || e} (wanted ${reason})`); }
};

const KEYS = { k1: Buffer.alloc(32, 11) };

// ---------------------------------------------------------------- inputs the mode will accept
function gen(n, mode) {
  const i8 = mode === C.PREC.I8;
  const A = i8 ? new Int8Array(n * n) : new Float32Array(n * n);
  const B = i8 ? new Int8Array(n * n) : new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) {
    if (i8) { A[i] = ((i * 37) % 255) - 128; B[i] = ((i * 53) % 255) - 128; }
    else if (mode === C.PREC.F16IN) { A[i] = V.f16round(Math.sin(i) * 2); B[i] = V.f16round(Math.cos(i * 1.7)); }
    else { A[i] = Math.fround(Math.sin(i) * 2); B[i] = Math.fround(Math.cos(i * 1.7)); }
  }
  return { A, B };
}
const wire = (M, mode) => {
  if (mode === C.PREC.I8) return new Uint8Array(M.buffer, M.byteOffset, M.length);
  const out = new Uint8Array(M.length * 4), dv = new DataView(out.buffer);
  for (let i = 0; i < M.length; i++) dv.setFloat32(i * 4, M[i], true);
  return out;
};
/** Decode an uploaded row back to numbers: f32 for the float modes, int32 for the exact one. */
const readRow = (bytes, n, mode) => {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), out = new Array(n);
  for (let j = 0; j < n; j++) out[j] = mode === C.PREC.I8 ? dv.getInt32(j * 4, true) : dv.getFloat32(j * 4, true);
  return out;
};

// ---------------------------------------------------------------- the stand-in transport
/**
 * One job, one worker, the real verifier.
 *
 * `log` records the order of actions so a test can assert the ordering property rather than trust it. A challenge
 * is derived at `ccommit` and at no other time; `crows` before a commit, or a second `ccommit`, are refused with
 * the spec's own reasons.
 *
 * Per-round streams are derived here as deriveChallenge(job_id + '#r<i>'). That is this harness's choice, not the
 * protocol's: the spec has one stream per job with a normative consumption order (§8), and Phase 5 is where the
 * server implements it. Nothing in the client depends on which it is — the client never sees r at all.
 */
function mkServer({ n, mode, rounds = 4, spots = [{ i: 0, j: 0 }, { i: 1, j: 2 }] }) {
  const { A, B } = gen(n, mode);
  const job_id = 'job-' + mode + '-' + n;
  const nonce = crypto.randomBytes(16);
  const log = [];
  let commit = null, stream = null, rowsSeen = 0, result = null;

  const mkRounds = (root) => {
    const base = (tag) => V.deriveChallenge({ keys: KEYS, key_id: 'k1', job_id: job_id + tag, root, nonce });
    if (mode !== C.PREC.I8) return Array.from({ length: rounds }, (_, i) => ({ stream: base('#r' + i) }));
    return V.samplePrimesDistinct(base('#p'), 2).map((p, i) => ({ p, stream: base('#r' + i) }));
  };

  const api = async (action, body) => {
    log.push(action);
    if (action === 'cjob') return { proto: 1, job_id, mode, n, a: C.b64encode(wire(A, mode)), b: C.b64encode(wire(B, mode)), worker_id: 'w1' };
    if (action === 'ccommit') {
      if (commit) throw Object.assign(new Error('commit_exists'), { reason: 'commit_exists' });
      if (body.rows !== n) throw Object.assign(new Error('length_mismatch'), { reason: 'length_mismatch' });
      commit = Buffer.from(body.root, 'hex');
      stream = V.verifyStream({ A, B, n, mode, rounds: mkRounds(commit), root: commit, spots });
      return { proto: 1, nonce: nonce.toString('hex'), key_id: 'k1', rounds: mkRounds(commit).map((r, i) => ({ index: i, prime: r.p ?? null })), spots };
    }
    if (action === 'crows') {
      if (!commit) throw Object.assign(new Error('commit_missing'), { reason: 'commit_missing' });
      // §5.9: `from` must be the next row expected. Out-of-order rows would let a worker deliver the ones it is
      // confident about first, and the leaf indices are bound to row order.
      if (body.from !== rowsSeen) throw Object.assign(new Error('stream_aborted'), { reason: 'stream_aborted' });
      const bytes = C.b64decode(body.rows);
      const w = n * 4;
      for (let at = 0; at < bytes.length; at += w) {
        const row = bytes.subarray(at, at + w);
        stream.row(rowsSeen, readRow(row, n, mode), Buffer.from(row));
        rowsSeen++;
      }
      return { proto: 1, ok: true };
    }
    if (action === 'copen') {
      result = stream.done();
      return { proto: 1, result: result.ok ? 'accept' : 'reject', reason: result.ok ? undefined : result.reason };
    }
    throw new Error('unknown action ' + action);
  };
  return { api, log, job_id, A, B, mode, n, nonce, get result() { return result; } };
}

/** A store that keeps everything in memory, the way `mkStore` keeps it in localStorage. */
const mkStore = (seed = {}) => {
  const m = new Map(Object.entries(seed));
  return { get: (k, d) => (m.has(k) ? m.get(k) : d), set: (k, v) => m.set(k, v) };
};
/** A virtual clock: `yield` advances it, so an abandon deadline is reached without anybody waiting. */
const mkClock = () => { let t = 1000; return { now: () => t, hand: async (ms = 0) => { t += Math.max(1, ms); await Promise.resolve(); } }; };
const freeHeadroom = () => ({ idleMs: 5000, frameMs: 0 });

function mkWorker(server, over = {}) {
  const clock = over.clock || mkClock();
  return C.createComputeWorker({
    api: over.api || server.api,
    store: over.store || mkStore({ [C.OPT_KEY]: true }),
    busy: over.busy || (() => false),
    headroom: over.headroom || freeHeadroom,
    now: clock.now,
    yield: clock.hand,
    limits: over.limits,
  });
}

(async () => {
  try {
    // ---------------------------------------------------------------- b64 and the row encoding
    {
      let same = true;
      for (const len of [0, 1, 2, 3, 4, 5, 255, 1024]) {
        const b = crypto.randomBytes(len);
        const back = C.b64decode(C.b64encode(new Uint8Array(b)));
        if (Buffer.compare(Buffer.from(back), b) !== 0) same = false;
        if (C.b64encode(new Uint8Array(b)) !== b.toString('base64')) same = false;
      }
      check('base64 round-trips and agrees with Node’s own encoder', same);
      const neg = C.encodeRow(new Float32Array([-0]), C.PREC.F32);
      check('-0 is normalised to +0 before hashing (§9.1)', Buffer.from(neg).equals(Buffer.alloc(4)), Buffer.from(neg).toString('hex'));
      const i32 = C.encodeRow(new Int32Array([-1, 2147483647]), C.PREC.I8);
      check('the exact mode encodes C as int32 little-endian', Buffer.from(i32).toString('hex') === 'ffffffffffffff7f');
    }

    // ---------------------------------------------------------------- the client's Merkle root is the verifier's
    {
      const n = 7, mode = C.PREC.F32;
      const rows = Array.from({ length: n }, (_, i) => C.encodeRow(new Float32Array([i, i * 2, i * 3]), mode));
      const sha = async (b) => new Uint8Array(crypto.createHash('sha256').update(b).digest());
      const leaves = [];
      for (let i = 0; i < n; i++) leaves.push(await C.merkleLeaf(sha, i, rows[i]));
      const mine = Buffer.from(await C.merkleRoot(sha, leaves));
      const theirs = V.merkle.root(rows.map((r, i) => V.merkle.leaf(i, Buffer.from(r))));
      check('client and verifier agree on the Merkle root, odd level included', mine.equals(theirs), mine.toString('hex').slice(0, 16));
    }

    // ---------------------------------------------------------------- GATE 4: honest work is accepted
    // n = 257 is deliberate: its tree has odd levels, so a client that duplicated the last node instead of
    // promoting it would disagree with the verifier here and nowhere at n = 64.
    for (const n of [64, 257]) {
      for (const mode of [C.PREC.F32, C.PREC.F16IN, C.PREC.I8]) {
        const server = mkServer({ n, mode });
        const w = mkWorker(server);
        const r = await w.runJob();
        check(`honest worker, ${mode} n=${n}, is accepted`, r.state === 'accepted', r.reason || '');
        check(`commit precedes every upload, ${mode} n=${n}`,
          server.log.indexOf('ccommit') < server.log.indexOf('crows') && server.log[0] === 'cjob');
      }
    }

    // ---------------------------------------------------------------- a worker that changes C after committing
    {
      const server = mkServer({ n: 64, mode: C.PREC.F32 });
      let flipped = false;
      const api = async (action, body) => {
        if (action === 'crows' && !flipped) {
          flipped = true;
          const bytes = C.b64decode(body.rows);
          bytes[17] ^= 0x40;
          return server.api(action, { ...body, rows: C.b64encode(bytes) });
        }
        return server.api(action, body);
      };
      const r = await mkWorker(server, { api }).runJob();
      check('uploading bytes that differ from the commit is rejected as root_mismatch',
        r.state === 'rejected' && r.reason === 'root_mismatch', r.reason);
    }

    // ---------------------------------------------------------------- a worker that commits to a wrong C
    // The honest-looking cheat: compute nothing much, hash what you send, send what you hashed. The Merkle root
    // is self-consistent, so only the arithmetic check can catch it.
    {
      const n = 64, mode = C.PREC.I8;
      const server = mkServer({ n, mode });
      const job = await server.api('cjob', {});
      const A = C.decodeInput(C.b64decode(job.a), n, mode), B = C.decodeInput(C.b64decode(job.b), n, mode);
      const sha = async (b) => new Uint8Array(crypto.createHash('sha256').update(b).digest());
      const rowsOut = [], leaves = [], out = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        C.cpuRow(A, B, n, i, mode, out);
        if (i === 3) out[5] += 1; // one entry off by one, in the integer mode where "close" does not exist
        const bytes = C.encodeRow(out, mode);
        rowsOut.push(bytes); leaves.push(await C.merkleLeaf(sha, i, bytes));
      }
      const root = Buffer.from(await C.merkleRoot(sha, leaves));
      await server.api('ccommit', { proto: 1, job_id: job.job_id, root: root.toString('hex'), rows: n });
      for (let i = 0; i < n; i++) await server.api('crows', { proto: 1, job_id: job.job_id, from: i, rows: C.b64encode(rowsOut[i]) });
      const res = await server.api('copen', { proto: 1, job_id: job.job_id });
      check('a self-consistent commit to a wrong C is still rejected', res.result === 'reject', res.reason);
      check('and the reason names the arithmetic, not the hash', res.reason === 'round_failed' || res.reason === 'spot_failed', res.reason);
    }

    // ---------------------------------------------------------------- the ordering the server must enforce
    {
      const server = mkServer({ n: 8, mode: C.PREC.F32 });
      await rejects('rows before a commit are refused', 'commit_missing', () => server.api('crows', { from: 0, rows: '' }));
      await server.api('ccommit', { proto: 1, root: Buffer.alloc(32).toString('hex'), rows: 8 });
      await rejects('a second commit for the same job is refused', 'commit_exists', () => server.api('ccommit', { proto: 1, root: Buffer.alloc(32).toString('hex'), rows: 8 }));
      await rejects('a row out of order is refused (\u00a75.9)', 'stream_aborted', () => server.api('crows', { from: 3, rows: '' }));
    }

    // ---------------------------------------------------------------- the client refuses a malformed job
    {
      const bad = (over) => {
        const server = mkServer({ n: 8, mode: C.PREC.F32 });
        const api = async (action, body) => (action === 'cjob' ? { ...(await server.api(action, body)), ...over } : server.api(action, body));
        return mkWorker(server, { api }).runJob();
      };
      await rejects('an unknown proto is refused', 'proto_unsupported', () => bad({ proto: 2 }));
      await rejects('an unknown mode is refused', 'mode_unknown', () => bad({ mode: 'f8' }));
      await rejects('n above the client’s ceiling is refused, not clamped', 'n_out_of_range', () => bad({ n: 99999 }));
      await rejects('a fractional n is refused', 'n_out_of_range', () => bad({ n: 8.5 }));
      await rejects('a short matrix is refused', 'length_mismatch', () => bad({ a: C.b64encode(new Uint8Array(4)) }));
      const nan = new Uint8Array(8 * 8 * 4); new DataView(nan.buffer).setFloat32(0, NaN, true);
      await rejects('a NaN in an input is refused', 'nonfinite', () => bad({ a: C.b64encode(nan) }));
    }

    // ---------------------------------------------------------------- the opt-in
    {
      const server = mkServer({ n: 8, mode: C.PREC.F32 });
      const store = mkStore();
      const w = mkWorker(server, { store });
      check('off by default: nothing runs until the browser opts in', !w.enabled() && !w.may());
      w.enable(true);
      check('opting in is enough to make the worker eligible', w.enabled() && w.may());
      w.enable(false);
      check('opting out is immediate', !w.enabled() && !w.may());
      check('the opt-in is a per-browser store key, never account state', store.get(C.OPT_KEY, null) === false);
    }

    // ---------------------------------------------------------------- the studio always wins
    {
      const server = mkServer({ n: 8, mode: C.PREC.F32 });
      check('a busy studio stops the worker dead', !mkWorker(server, { busy: () => true }).may());
      check('no known idle headroom means no work, rather than a guess',
        !mkWorker(server, { headroom: () => ({ idleMs: 0, frameMs: 0 }) }).may());
      check('a tab that is already missing its frame budget is left alone',
        !mkWorker(server, { headroom: () => ({ idleMs: 5000, frameMs: 30 }) }).may());
      check('an idle tab with cheap frames may work',
        mkWorker(server, { headroom: () => ({ idleMs: 5000, frameMs: 4 }) }).may());
    }

    // ---------------------------------------------------------------- going busy mid-job
    {
      const n = 64, server = mkServer({ n, mode: C.PREC.F32 });
      // Go live partway through the rows, come back a moment later: the job must survive, not restart, and the
      // bytes it finally commits to must still be the bytes it computed.
      let asked = 0;
      const busy = () => { asked++; return asked >= 5 && asked < 14; };
      const w = mkWorker(server, { busy, headroom: freeHeadroom });
      const r = await w.runJob();
      check('a job interrupted by the studio going live resumes and is still accepted', r.state === 'accepted', r.reason || '');
      check('and it really was interrupted, not merely slow', asked > 14, `busy asked ${asked} times`);
    }

    // ---------------------------------------------------------------- a studio that stays busy
    {
      const n = 64, server = mkServer({ n, mode: C.PREC.F32 });
      let seen = 0;
      const w = mkWorker(server, {
        busy: () => ++seen > 3,
        headroom: () => ({ idleMs: seen > 3 ? 0 : 5000, frameMs: 0 }),
        limits: { ABANDON_MS: 2000 },
      });
      await rejects('a job the studio never gives back is abandoned, not held forever', 'deadline_missed', () => w.runJob());
      check('the abandoned job uploaded nothing', !server.log.includes('crows'), server.log.join(','));
      check('and never sent a commit it could not stand behind', !server.log.includes('ccommit'));
    }

    // ---------------------------------------------------------------- the GPU is proved before it is trusted
    {
      const server = mkServer({ n: 32, mode: C.PREC.F32 });
      const lying = { createBuffer: () => { throw new Error('no'); }, features: new Set() };
      check('a device that cannot even allocate fails the self-test', !(await C.gpuSelfTest(lying, 16)));
      const w = C.createComputeWorker({
        api: server.api, store: mkStore({ [C.OPT_KEY]: true }), busy: () => false, headroom: freeHeadroom,
        getDevice: async () => lying, now: mkClock().now, yield: mkClock().hand,
      });
      const r = await w.runJob();
      check('a device that fails the self-test is dropped and the CPU finishes the job', r.state === 'accepted' && r.path === 'cpu', `${r.state} ${r.path}`);
      check('and the drop is recorded rather than silent', w.state().gpuRejected === true);
      check('the exact mode never goes to the GPU in protocol 1', C.pickPath({ features: new Set(['packed-4x8-integer-dot-product']) }, C.PREC.I8) === 'cpu');
    }

    // ---------------------------------------------------------------- the GPU plumbing, on a device that works
    // No WebGPU implementation exists in this environment, so the WGSL itself cannot be run (Phase 4, D8). What
    // CAN be checked is everything on the host side of it, which is where the bugs that are expensive to find
    // live: whether A and B reach the device row-major and whole, whether the uniform carries the right n and
    // band offset, whether the bands cover every row exactly once, and whether the readback is reassembled in
    // order. The fake below emulates the shader from the bytes it was actually given — so if the host packs
    // wrongly, the product comes out wrong and the real verifier rejects it.
    {
      // n = 257 so the product takes three bands (128, 128, 1) rather than one — a band offset that is wrong by
      // a row is invisible at any n below GPU_BAND.
      const n = 257, mode = C.PREC.F32;
      const server = mkServer({ n, mode });
      const covered = new Int32Array(n);
      let dims = null, bufs = [];
      const mkBuf = ({ size }) => {
        const b = { size, bytes: new Uint8Array(size), destroy() {}, mapAsync: async () => {}, getMappedRange() { return b.bytes.buffer.slice(0, size); }, unmap() {} };
        bufs.push(b); return b;
      };
      let A = null, B = null, Cbuf = null, Ubuf = null;
      const device = {
        features: new Set(),
        createBuffer: mkBuf,
        createShaderModule: ({ code }) => ({ code }),
        createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
        createBindGroup: ({ entries }) => {
          A = entries[0].resource.buffer; B = entries[1].resource.buffer;
          Cbuf = entries[2].resource.buffer; Ubuf = entries[3].resource.buffer;
          return {};
        },
        queue: {
          writeBuffer(buf, offset, src, srcOff = 0, size) {
            const view = new Uint8Array(src, srcOff, size ?? (src.byteLength - srcOff));
            buf.bytes.set(view, offset);
          },
          submit() {},
          onSubmittedWorkDone: async () => {},
        },
        createCommandEncoder: () => ({
          beginComputePass: () => ({
            setPipeline() {}, setBindGroup() {},
            /** Emulate the shader: f32 accumulate, row-major, over the band the uniform names. */
            dispatchWorkgroups(gx, gy) {
              const dv = new DataView(Ubuf.bytes.buffer, Ubuf.bytes.byteOffset, 8);
              dims = { n: dv.getUint32(0, true), rowOff: dv.getUint32(4, true) };
              const av = new Float32Array(A.bytes.buffer, A.bytes.byteOffset, dims.n * dims.n);
              const bv = new Float32Array(B.bytes.buffer, B.bytes.byteOffset, dims.n * dims.n);
              const cv = new Float32Array(Cbuf.bytes.buffer, Cbuf.bytes.byteOffset, dims.n * dims.n);
              for (let y = 0; y < gy * 16; y++) {
                const i = dims.rowOff + y;
                if (i >= dims.n) break;
                if (dims.n === n) covered[i]++; // the self-test runs at its own n; only the real job is counted
                for (let j = 0; j < Math.min(dims.n, gx * 16); j++) {
                  let acc = 0;
                  for (let t = 0; t < dims.n; t++) acc = Math.fround(acc + Math.fround(av[i * dims.n + t] * bv[t * dims.n + j]));
                  cv[i * dims.n + j] = acc;
                }
              }
            },
            end() {},
          }),
          copyBufferToBuffer(from, fo, to, to2, size) { to.bytes.set(from.bytes.subarray(fo, fo + size), to2); },
          finish: () => ({}),
        }),
      };
      check('a device that computes the product passes the self-test', await C.gpuSelfTest(device, 32));
      covered.fill(0);
      const w = C.createComputeWorker({
        api: server.api, store: mkStore({ [C.OPT_KEY]: true }), busy: () => false, headroom: freeHeadroom,
        getDevice: async () => device, now: mkClock().now, yield: mkClock().hand,
      });
      const r = await w.runJob();
      check('the GPU path produces a result the real verifier accepts', r.state === 'accepted' && r.path === 'gpu', `${r.state} ${r.path} ${r.reason || ''}`);
      let once = true; for (let i = 0; i < n; i++) if (covered[i] !== 1) once = false;
      check('the bands cover every row exactly once', once, Array.from(covered.slice(0, 8)).join(','));
      check('the uniform carries n, and the last band is the one that ends the matrix', dims && dims.n === n && dims.rowOff + 128 >= n, JSON.stringify(dims));
    }

    console.log(ok ? '\nall client checks passed' : '\nFAIL some client checks failed');
    process.exit(ok ? 0 : 1);
  } catch (e) {
    console.log('FAIL threw: ' + (e && e.stack || e));
    process.exit(1);
  }
})();
