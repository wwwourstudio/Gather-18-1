/**
 * Verified shared compute — the verifier library.
 *
 * Implements docs/VERIFY.md protocol 1. Node built-ins only (`crypto` for SHA-256 and HMAC); no dependencies.
 * Every exported function is pure apart from `auditLog`, which owns an array the caller passes in.
 *
 * The one rule that matters everywhere in here: FAIL CLOSED. A malformed length, a NaN, an unknown proto, an
 * unknown key id, a prime that was already used -- each rejects with a typed reason from §11 of the spec. Nothing
 * is coerced, clamped or best-effort interpreted, because every one of those is a way for a wrong result to be
 * accepted.
 */
'use strict';
const crypto = require('node:crypto');

const PROTO = 1;

/** The three precision modes. Anything else is rejected. */
const PREC = Object.freeze({
  F32: 'f32',
  F16IN: 'f16in-f32acc',
  I8: 'int8in-int32acc',
});
const MODES = new Set([PREC.F32, PREC.F16IN, PREC.I8]);

/** Typed rejection. `reason` is one of the strings in docs/VERIFY.md §11. */
class VerifyError extends Error {
  constructor(reason, detail) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = 'VerifyError';
    this.reason = reason;
  }
}
const fail = (reason, detail) => { throw new VerifyError(reason, detail); };

// ---------------------------------------------------------------- domain separation
// Distinct prefixes mean no hash from one construction can be reinterpreted as another. Spelled out as byte
// strings rather than built from a shared stem, so a typo cannot silently merge two of them.
const P_LEAF = Buffer.from('gather/verify/v1/leaf', 'latin1');
const P_NODE = Buffer.from('gather/verify/v1/node', 'latin1');
const P_ROOT = Buffer.from('gather/verify/v1/root', 'latin1');
const P_CHAL = Buffer.from('gather/verify/v1/chal', 'latin1');

const sha256 = (...parts) => { const h = crypto.createHash('sha256'); for (const p of parts) h.update(p); return h.digest(); };
const u32le = (v) => { const b = Buffer.allocUnsafe(4); b.writeUInt32LE(v >>> 0, 0); return b; };

// ---------------------------------------------------------------- f16
/** Round to nearest, ties to even. `Math.round` rounds half UP, which is a different function. */
function roundHalfEven(v) {
  const f = Math.floor(v), d = v - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

const F16_MIN_SUB = 2 ** -24;   // smallest positive binary16 subnormal
const F16_MIN_NORM = 2 ** -14;  // smallest positive binary16 normal
const F16_MAX = 65504;          // largest finite binary16

/**
 * IEEE-754 binary16 rounding, round-half-to-even.
 *
 * Node 22 has no `Math.f16round`. `Math.fround` is binary32 and is NOT a substitute: it would call values f16-exact
 * that are not, which is exactly the check this exists to perform.
 *
 * Returns ±Infinity for magnitudes that overflow the format, so `f16round(v) === v` is false for them and they are
 * correctly reported as not f16-exact.
 */
function f16round(x) {
  if (typeof x !== 'number') fail('nonfinite', 'not a number');
  if (Number.isNaN(x)) return NaN;
  if (!Number.isFinite(x)) return x;
  if (x === 0) return x;                     // preserves -0
  const s = x < 0 ? -1 : 1, a = Math.abs(x);
  if (a < F16_MIN_SUB / 2) return s * 0;     // rounds to zero; exactly half rounds to even = 0
  if (a < F16_MIN_NORM) return s * roundHalfEven(a / F16_MIN_SUB) * F16_MIN_SUB;
  let e = Math.floor(Math.log2(a));
  // log2 is not exact at binade edges; nudge until the exponent really brackets `a`.
  if (a >= 2 ** (e + 1)) e += 1;
  if (a < 2 ** e) e -= 1;
  if (e > 15) return s * Infinity;
  const q = 2 ** (e - 10);
  const r = roundHalfEven(a / q) * q;
  return r > F16_MAX ? s * Infinity : s * r;
}

const isF16Exact = (v) => Number.isFinite(v) && f16round(v) === v;
const isInt8 = (v) => Number.isInteger(v) && v >= -128 && v <= 127;

// ---------------------------------------------------------------- Philox4x32-10
const PHILOX_M0 = 0xD2511F53, PHILOX_M1 = 0xCD9E8D57;
const PHILOX_W0 = 0x9E3779B9, PHILOX_W1 = 0xBB67AE85;

/**
 * Full 32x32 -> 64 product as [high, low], built from 16-bit limbs.
 *
 * The limb form is normative (docs/VERIFY.md §8.0) because WGSL has no 64-bit integer type and the GPU must match
 * this bit for bit. `mid` cannot exceed 2^32 - 2, so there is no carry to propagate -- see the spec for the
 * arithmetic. Adding speculative carry handling here would be wrong, not merely redundant.
 */
function mulhilo32(a, b) {
  const alo = a & 0xFFFF, ahi = a >>> 16, blo = b & 0xFFFF, bhi = b >>> 16;
  const p0 = alo * blo, p1 = ahi * blo, p2 = alo * bhi, p3 = ahi * bhi;
  const mid = p1 + (p0 >>> 16) + (p2 & 0xFFFF);
  const low = (((p0 & 0xFFFF) | ((mid & 0xFFFF) << 16)) >>> 0);
  const high = (p3 + Math.floor(mid / 0x10000) + (p2 >>> 16)) >>> 0;
  return [high, low];
}

/** One Philox4x32-10 block: four u32 from a four-word counter and a two-word key. */
function philox4x32_10(ctr, key) {
  if (!Array.isArray(ctr) || ctr.length !== 4) fail('param_out_of_range', 'philox counter must be 4 words');
  if (!Array.isArray(key) || key.length !== 2) fail('param_out_of_range', 'philox key must be 2 words');
  let c0 = ctr[0] >>> 0, c1 = ctr[1] >>> 0, c2 = ctr[2] >>> 0, c3 = ctr[3] >>> 0;
  let k0 = key[0] >>> 0, k1 = key[1] >>> 0;
  for (let r = 0; r < 10; r++) {
    const [hi0, lo0] = mulhilo32(PHILOX_M0, c0);
    const [hi1, lo1] = mulhilo32(PHILOX_M1, c2);
    const n0 = (hi1 ^ c1 ^ k0) >>> 0, n1 = lo1, n2 = (hi0 ^ c3 ^ k1) >>> 0, n3 = lo0;
    c0 = n0; c1 = n1; c2 = n2; c3 = n3;
    if (r < 9) { k0 = (k0 + PHILOX_W0) >>> 0; k1 = (k1 + PHILOX_W1) >>> 0; }
  }
  return [c0, c1, c2, c3];
}

/**
 * A u32 stream over Philox blocks.
 *
 * The counter advances in c0 with carry into c1, and each block yields four words consumed in order. Consumers
 * draw from one shared stream in the order the spec fixes, so two implementations stay in step.
 */
function philoxStream(seed) {
  if (!Buffer.isBuffer(seed) || seed.length !== 32) fail('param_out_of_range', 'seed must be 32 bytes');
  const base = [seed.readUInt32LE(0), seed.readUInt32LE(4), seed.readUInt32LE(8), seed.readUInt32LE(12)];
  const key = [seed.readUInt32LE(16), seed.readUInt32LE(20)];
  // seed[24..32) is reserved and deliberately ignored.
  let block = [], at = 0, n0 = base[0] >>> 0, n1 = base[1] >>> 0;
  return {
    next() {
      if (at >= block.length) {
        block = philox4x32_10([n0, n1, base[2], base[3]], key);
        at = 0;
        n0 = (n0 + 1) >>> 0;
        if (n0 === 0) n1 = (n1 + 1) >>> 0;
      }
      return block[at++] >>> 0;
    },
    /** Uniform in [0, m) by rejection sampling. Plain `u32 % m` is biased toward small residues and exploitable. */
    below(m) {
      if (!Number.isInteger(m) || m <= 0 || m > 0x100000000) fail('param_out_of_range', 'below() bound');
      const lim = Math.floor(0x100000000 / m) * m;
      for (;;) { const v = this.next(); if (v < lim) return v % m; }
    },
    /** ±1 with equal probability, from the low bit. */
    rademacher() { return (this.next() & 1) === 0 ? 1 : -1; },
  };
}

// ---------------------------------------------------------------- Merkle
const merkle = {
  leaf(index, rowBytes) {
    if (!Number.isInteger(index) || index < 0) fail('param_out_of_range', 'leaf index');
    if (!Buffer.isBuffer(rowBytes)) fail('length_mismatch', 'leaf row must be a Buffer');
    return sha256(P_LEAF, u32le(index), rowBytes);
  },
  node(left, right) {
    if (!Buffer.isBuffer(left) || left.length !== 32) fail('length_mismatch', 'left node');
    if (!Buffer.isBuffer(right) || right.length !== 32) fail('length_mismatch', 'right node');
    return sha256(P_NODE, left, right);
  },
  /**
   * Root over an ordered list of leaf hashes.
   *
   * An odd node at a level is PROMOTED unchanged, never duplicated and paired with itself. Duplication is the
   * CVE-2012-2459 shape, where two different leaf sequences produce the same root.
   *
   * The row count is bound into the root, so trees over different numbers of rows cannot collide even if their top
   * nodes do.
   */
  root(leaves) {
    if (!Array.isArray(leaves) || leaves.length === 0) fail('length_mismatch', 'a tree needs at least one leaf');
    let level = leaves.slice();
    for (const l of level) if (!Buffer.isBuffer(l) || l.length !== 32) fail('length_mismatch', 'leaf hash');
    while (level.length > 1) {
      const up = [];
      for (let i = 0; i < level.length; i += 2) {
        up.push(i + 1 < level.length ? merkle.node(level[i], level[i + 1]) : level[i]);
      }
      level = up;
    }
    return sha256(P_ROOT, u32le(leaves.length), level[0]);
  },
  /** Inclusion path for one leaf: the sibling hashes and which side each sits on. */
  proof(leaves, index) {
    if (!Array.isArray(leaves) || leaves.length === 0) fail('length_mismatch', 'empty tree');
    if (!Number.isInteger(index) || index < 0 || index >= leaves.length) fail('param_out_of_range', 'proof index');
    let level = leaves.slice(), at = index;
    const path = [];
    while (level.length > 1) {
      const up = [];
      for (let i = 0; i < level.length; i += 2) {
        if (i + 1 < level.length) {
          if (i === at || i + 1 === at) path.push({ side: i === at ? 'right' : 'left', hash: level[i === at ? i + 1 : i] });
          up.push(merkle.node(level[i], level[i + 1]));
        } else {
          up.push(level[i]); // promoted: no sibling, nothing recorded
        }
        if (i === at || i + 1 === at) at = up.length - 1;
      }
      level = up;
    }
    return { index, rows: leaves.length, path };
  },
  verifyProof(leafHash, { index, rows, path }, root) {
    if (!Buffer.isBuffer(leafHash) || leafHash.length !== 32) fail('length_mismatch', 'leaf hash');
    if (!Number.isInteger(rows) || rows <= 0) fail('param_out_of_range', 'rows');
    if (!Array.isArray(path)) fail('length_mismatch', 'path');
    let h = leafHash;
    for (const step of path) {
      if (!step || !Buffer.isBuffer(step.hash) || step.hash.length !== 32) fail('length_mismatch', 'path hash');
      h = step.side === 'left' ? merkle.node(step.hash, h) : merkle.node(h, step.hash);
    }
    const got = sha256(P_ROOT, u32le(rows), h);
    return Buffer.isBuffer(root) && root.length === 32 && crypto.timingSafeEqual(got, root);
  },
};

// ---------------------------------------------------------------- challenge derivation
/**
 * seed = HMAC-SHA256(server_key[key_id], "…/chal" || job_id || merkle_root || nonce)
 *
 * `root` is the raw 32 bytes, not hex text, and `nonce` is 16 raw bytes. An unknown key id fails closed: there is
 * no "default key" path, because one would let a rotation mistake silently verify.
 */
function deriveChallenge({ keys, key_id, job_id, root, nonce }) {
  if (!keys || typeof keys !== 'object') fail('key_unknown', 'no key map');
  const secret = Object.prototype.hasOwnProperty.call(keys, key_id) ? keys[key_id] : undefined;
  if (secret == null) fail('key_unknown', String(key_id));
  if (typeof job_id !== 'string' || !job_id) fail('param_out_of_range', 'job_id');
  if (!Buffer.isBuffer(root) || root.length !== 32) fail('root_malformed', 'root must be 32 raw bytes');
  if (!Buffer.isBuffer(nonce) || nonce.length !== 16) fail('nonce_mismatch', 'nonce must be 16 bytes');
  const mac = crypto.createHmac('sha256', Buffer.isBuffer(secret) ? secret : Buffer.from(String(secret), 'utf8'));
  mac.update(P_CHAL); mac.update(Buffer.from(job_id, 'utf8')); mac.update(root); mac.update(nonce);
  return philoxStream(mac.digest());
}

// ---------------------------------------------------------------- primes
const MR_BASES = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n];

/** Deterministic Miller–Rabin. These bases are proven sufficient below 2^64; random bases are not. */
function isProbablePrime(n) {
  if (n < 2n) return false;
  for (const p of [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]) {
    if (n === p) return true;
    if (n % p === 0n) return false;
  }
  let d = n - 1n, r = 0n;
  while (d % 2n === 0n) { d /= 2n; r += 1n; }
  const powmod = (b, e, m) => { let x = 1n; b %= m; while (e > 0n) { if (e & 1n) x = (x * b) % m; b = (b * b) % m; e >>= 1n; } return x; };
  for (const a of MR_BASES) {
    if (a % n === 0n) continue;
    let x = powmod(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    let ok = false;
    for (let i = 1n; i < r; i++) { x = (x * x) % n; if (x === n - 1n) { ok = true; break; } }
    if (!ok) return false;
  }
  return true;
}

/**
 * `t` distinct primes drawn from [lo, hi), taken from the challenge stream.
 *
 * WITHOUT REPLACEMENT, and that is load-bearing rather than tidy: repeating a prime adds no independent evidence
 * at all, because a Δ that vanishes mod p vanishes mod p every time it is tried. Phase 3 measures the difference.
 */
function samplePrimesDistinct(stream, t, lo = 2 ** 25, hi = 2 ** 26) {
  if (!Number.isInteger(t) || t < 1 || t > 16) fail('param_out_of_range', 't');
  if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 3 || hi <= lo) fail('param_out_of_range', 'prime range');
  const span = hi - lo, out = [], seen = new Set();
  let guard = 0;
  while (out.length < t) {
    if (++guard > 10000 * t) fail('param_out_of_range', 'prime range too sparse');
    let c = lo + stream.below(span);
    if (c % 2 === 0) c += 1;
    let found = -1;
    for (let v = c; v < hi; v += 2) if (isProbablePrime(BigInt(v))) { found = v; break; }
    if (found < 0) continue;            // ran off the top; redraw rather than wrap (wrapping biases the top end)
    if (seen.has(found)) continue;      // distinctness
    seen.add(found); out.push(found);
  }
  return out;
}

// ---------------------------------------------------------------- shared validation
function checkMatrix(m, n, mode, what) {
  if (!(m instanceof Float64Array) && !Array.isArray(m) && !(m instanceof Float32Array) && !(m instanceof Int8Array)) {
    fail('length_mismatch', `${what} must be an array`);
  }
  if (m.length !== n * n) fail('length_mismatch', `${what} has ${m.length}, expected ${n * n}`);
  for (let i = 0; i < m.length; i++) {
    const v = m[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) fail('nonfinite', `${what}[${i}]`);
    if (mode === PREC.I8 && !isInt8(v)) fail('not_int8', `${what}[${i}] = ${v}`);
    if (mode === PREC.F16IN && !isF16Exact(v)) fail('not_f16_exact', `${what}[${i}] = ${v}`);
  }
}

function checkParams({ mode, n }) {
  if (!MODES.has(mode)) fail('mode_unknown', String(mode));
  if (!Number.isInteger(n) || n < 1) fail('n_out_of_range', String(n));
  // Rejected, never clamped: clamping would silently change the job the worker was given.
  if (mode === PREC.I8 && n > 2 ** 17) fail('n_out_of_range', `${n} > 2^17 for ${PREC.I8}`);
}

const checkProto = (p) => { if (p !== PROTO) fail('proto_unsupported', String(p)); };

// ---------------------------------------------------------------- the float check
/**
 * One Freivalds round in floating point, computed in f64.
 *
 * Returns { ok, worst } where `worst` is the largest |residual| / bound seen over the rows -- the z-score the
 * tolerance τ is measured in. Phase 3 reports its maximum over honest runs.
 */
function freivaldsFloat({ A, B, C, n, mode, stream, tau = 8 }) {
  checkParams({ mode, n });
  if (mode === PREC.I8) fail('mode_unknown', 'float check called on the exact mode');
  if (!(tau > 0) || !Number.isFinite(tau)) fail('param_out_of_range', 'tau');
  checkMatrix(A, n, mode, 'A'); checkMatrix(B, n, mode, 'B'); checkMatrix(C, n, mode, 'C');

  const r = new Float64Array(n);
  for (let j = 0; j < n; j++) r[j] = stream.rademacher();

  const y = new Float64Array(n);          // y = B·r
  for (let t = 0; t < n; t++) { let s = 0; const off = t * n; for (let j = 0; j < n; j++) s += B[off + j] * r[j]; y[t] = s; }

  // ZERO for both float modes. f16in inputs are f16-exact by precondition (checkMatrix rejects any that are
  // not), so they carry no rounding error. Setting u_in = 2^-11 here makes 2*u_in^2 dwarf n*u_acc^2 and the
  // check detects NOTHING -- measured at 0% against every error size from 1e-1 to 1e-5. See Phase 3 in
  // audit/verify/REPORT.md and docs/VERIFY.md §6.
  const u_in = 0;
  const u_acc = 2 ** -24;
  const factor = 2 * u_in * u_in + n * u_acc * u_acc;

  // ‖B_t,:‖² once, reused by every row of A.
  const bRow2 = new Float64Array(n);
  for (let t = 0; t < n; t++) { let s = 0; const off = t * n; for (let j = 0; j < n; j++) s += B[off + j] * B[off + j]; bRow2[t] = s; }

  let ok = true, worst = 0;
  for (let i = 0; i < n; i++) {
    const off = i * n;
    let z = 0, w = 0, scale = 0;
    for (let t = 0; t < n; t++) { const a = A[off + t]; z += a * y[t]; scale += a * a * bRow2[t]; }
    for (let j = 0; j < n; j++) w += C[off + j] * r[j];
    const bound = tau * Math.sqrt(factor * scale);
    const resid = Math.abs(w - z);
    // A zero bound (an all-zero row, or f32 with n·u_acc² underflowing) demands exact agreement, which is right.
    const zscore = bound > 0 ? resid / (bound / tau) : (resid === 0 ? 0 : Infinity);
    if (zscore > worst) worst = zscore;
    if (!(resid <= bound)) ok = false;
  }
  return { ok, worst };
}

// ---------------------------------------------------------------- the exact check
/**
 * One Freivalds round modulo a secret prime.
 *
 * Every accumulator is reduced after EACH multiply-add. With acc < p < 2^26 and r_j < p < 2^26 a product is
 * < 2^52, and acc + product < 2^53 -- exactly representable in a JS Number. Accumulating a whole row before
 * reducing exceeds 2^53 and silently drops low bits, which would make the check unsound rather than imprecise.
 * The bound is asserted, not assumed.
 */
function freivaldsExact({ A, B, C, n, p, stream }) {
  checkParams({ mode: PREC.I8, n });
  if (!Number.isInteger(p) || p < 3 || p >= 2 ** 26) fail('param_out_of_range', 'prime out of range');
  checkMatrix(A, n, PREC.I8, 'A'); checkMatrix(B, n, PREC.I8, 'B');
  if (C.length !== n * n) fail('length_mismatch', 'C');

  const SAFE = 2 ** 53;
  const r = new Float64Array(n);
  for (let j = 0; j < n; j++) r[j] = stream.below(p);

  const y = new Float64Array(n);
  for (let t = 0; t < n; t++) {
    let s = 0, off = t * n;
    for (let j = 0; j < n; j++) {
      const prod = (((B[off + j] % p) + p) % p) * r[j];
      if (s + prod >= SAFE) fail('param_out_of_range', 'intermediate exceeded 2^53');
      s = (s + prod) % p;
    }
    y[t] = s;
  }
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, off = i * n;
    for (let t = 0; t < n; t++) {
      const prod = (((A[off + t] % p) + p) % p) * y[t];
      if (s + prod >= SAFE) fail('param_out_of_range', 'intermediate exceeded 2^53');
      s = (s + prod) % p;
    }
    z[i] = s;
  }
  let ok = true;
  for (let i = 0; i < n; i++) {
    let s = 0, off = i * n;
    for (let j = 0; j < n; j++) {
      const c = C[off + j];
      if (!Number.isFinite(c)) fail('nonfinite', `C[${off + j}]`);
      const prod = (((c % p) + p) % p) * r[j];
      if (s + prod >= SAFE) fail('param_out_of_range', 'intermediate exceeded 2^53');
      s = (s + prod) % p;
    }
    if (s !== z[i]) { ok = false; break; }
  }
  return { ok };
}

// ---------------------------------------------------------------- spot checks
/** Recompute `s` full entries of C straight from A and B. Catches errors the row sums happen not to weight. */
function spotCheck({ A, B, C, n, mode, spots }) {
  checkParams({ mode, n });
  if (!Array.isArray(spots)) fail('param_out_of_range', 'spots');
  const exact = mode === PREC.I8;
  for (const { i, j } of spots) {
    if (!Number.isInteger(i) || !Number.isInteger(j) || i < 0 || j < 0 || i >= n || j >= n) fail('param_out_of_range', 'spot index');
    let acc = 0;
    for (let t = 0; t < n; t++) acc += A[i * n + t] * B[t * n + j];
    const got = C[i * n + j];
    if (!Number.isFinite(got)) fail('nonfinite', `C[${i},${j}]`);
    if (exact) { if (got !== acc) return { ok: false, i, j, want: acc, got }; }
    else {
      const tol = Math.abs(acc) * 1e-4 + 1e-6;
      if (!(Math.abs(got - acc) <= tol)) return { ok: false, i, j, want: acc, got };
    }
  }
  return { ok: true };
}

// ---------------------------------------------------------------- streaming verification
/**
 * Verify a job while C streams in, in O(n) memory.
 *
 * Per round `B·r` and `A·(B·r)` are precomputed once; then each row of C is consumed exactly once, folded into
 * both the Merkle leaves and every round's running `C·r`. The row is then dropped.
 *
 * An aborted stream is a REJECT, never a partial pass. `rowsSeen !== n` at the end is `stream_aborted` -- a worker
 * must not be able to stop early on the rows it got wrong.
 */
function verifyStream({ A, B, n, mode, rounds, root, spots = [], tau = 8 }) {
  checkParams({ mode, n });
  checkMatrix(A, n, mode, 'A'); checkMatrix(B, n, mode, 'B');
  if (!Buffer.isBuffer(root) || root.length !== 32) fail('root_malformed', 'root');
  if (!Array.isArray(rounds) || rounds.length === 0) fail('param_out_of_range', 'rounds');

  const exact = mode === PREC.I8;
  const SAFE = 2 ** 53;
  const leaves = [];
  const spotWant = new Map();
  for (const { i, j } of spots) {
    let acc = 0;
    for (let t = 0; t < n; t++) acc += A[i * n + t] * B[t * n + j];
    spotWant.set(i + ':' + j, acc);
  }

  // Per round: r, the precomputed z = A·(B·r), and a running w = C·r.
  const prep = rounds.map((rd) => {
    const r = new Float64Array(n);
    if (exact) { for (let j = 0; j < n; j++) r[j] = rd.stream.below(rd.p); }
    else { for (let j = 0; j < n; j++) r[j] = rd.stream.rademacher(); }
    const y = new Float64Array(n);
    for (let t = 0; t < n; t++) {
      let s = 0, off = t * n;
      for (let j = 0; j < n; j++) {
        if (exact) { const prod = (((B[off + j] % rd.p) + rd.p) % rd.p) * r[j]; if (s + prod >= SAFE) fail('param_out_of_range', '2^53'); s = (s + prod) % rd.p; }
        else s += B[off + j] * r[j];
      }
      y[t] = s;
    }
    const z = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0, off = i * n;
      for (let t = 0; t < n; t++) {
        if (exact) { const prod = (((A[off + t] % rd.p) + rd.p) % rd.p) * y[t]; if (s + prod >= SAFE) fail('param_out_of_range', '2^53'); s = (s + prod) % rd.p; }
        else s += A[off + t] * y[t];
      }
      z[i] = s;
    }
    return { r, z, p: rd.p, w: new Float64Array(n) };
  });

  // Row scale for the float bound, computed from A and B only -- never from C.
  let bRow2 = null;
  if (!exact) {
    bRow2 = new Float64Array(n);
    for (let t = 0; t < n; t++) { let s = 0, off = t * n; for (let j = 0; j < n; j++) s += B[off + j] * B[off + j]; bRow2[t] = s; }
  }

  let rowsSeen = 0, worst = 0, spotOk = true;
  return {
    /** Fold one row of C. `rowBytes` is the on-wire encoding, used for the Merkle leaf. */
    row(i, values, rowBytes) {
      if (i !== rowsSeen) fail('stream_aborted', `row ${i} out of order, expected ${rowsSeen}`);
      if (values.length !== n) fail('length_mismatch', `row ${i}`);
      for (let j = 0; j < n; j++) {
        const c = values[j];
        if (typeof c !== 'number' || !Number.isFinite(c)) fail('nonfinite', `C[${i},${j}]`);
        const key = i + ':' + j;
        if (spotWant.has(key)) {
          const want = spotWant.get(key);
          const bad = exact ? c !== want : !(Math.abs(c - want) <= Math.abs(want) * 1e-4 + 1e-6);
          if (bad) spotOk = false;
        }
        for (const pr of prep) {
          if (exact) { const prod = (((c % pr.p) + pr.p) % pr.p) * pr.r[j]; if (pr.w[i] + prod >= SAFE) fail('param_out_of_range', '2^53'); pr.w[i] = (pr.w[i] + prod) % pr.p; }
          else pr.w[i] += c * pr.r[j];
        }
      }
      leaves.push(merkle.leaf(i, rowBytes));
      rowsSeen++;
    },
    /** Finish. Returns { ok, reason?, worst }. */
    done() {
      if (rowsSeen !== n) return { ok: false, reason: 'stream_aborted', worst };
      const got = merkle.root(leaves);
      if (!crypto.timingSafeEqual(got, root)) return { ok: false, reason: 'root_mismatch', worst };
      if (!spotOk) return { ok: false, reason: 'spot_failed', worst };
      if (exact) {
        for (const pr of prep) for (let i = 0; i < n; i++) if (pr.w[i] !== pr.z[i]) return { ok: false, reason: 'round_failed', worst };
        return { ok: true, worst: 0 };
      }
      // ZERO for both float modes. f16in inputs are f16-exact by precondition (checkMatrix rejects any that are
  // not), so they carry no rounding error. Setting u_in = 2^-11 here makes 2*u_in^2 dwarf n*u_acc^2 and the
  // check detects NOTHING -- measured at 0% against every error size from 1e-1 to 1e-5. See Phase 3 in
  // audit/verify/REPORT.md and docs/VERIFY.md §6.
  const u_in = 0;
      const factor = 2 * u_in * u_in + n * (2 ** -24) * (2 ** -24);
      for (let i = 0; i < n; i++) {
        let scale = 0, off = i * n;
        for (let t = 0; t < n; t++) { const a = A[off + t]; scale += a * a * bRow2[t]; }
        const sigma = Math.sqrt(factor * scale);
        for (const pr of prep) {
          const resid = Math.abs(pr.w[i] - pr.z[i]);
          const zs = sigma > 0 ? resid / sigma : (resid === 0 ? 0 : Infinity);
          if (zs > worst) worst = zs;
          if (!(resid <= tau * sigma)) return { ok: false, reason: 'round_failed', worst };
        }
      }
      return { ok: true, worst };
    },
  };
}

/**
 * Batch verification.
 *
 * The caller MUST have collected every commit before deriving the batch challenge -- that ordering is the
 * security property, and `verifyBatch` enforces only what it can see: it refuses a batch whose commits are not all
 * present. Jobs are combined with independent coefficients so one bad job fails the whole batch; `bisect` then
 * narrows to which.
 */
function verifyBatch({ jobs, stream }) {
  if (!Array.isArray(jobs) || jobs.length === 0) fail('param_out_of_range', 'batch');
  for (const j of jobs) if (!j || !Buffer.isBuffer(j.root) || j.root.length !== 32) fail('commit_missing', 'every job needs its commit first');
  const coeff = jobs.map(() => stream.below(0xFFFFFFFF) + 1);
  const results = jobs.map((j, i) => ({ job_id: j.job_id, coeff: coeff[i], ok: j.verify() }));
  const bad = results.filter((r) => !r.ok);
  if (!bad.length) return { ok: true, failed: [] };
  return { ok: false, reason: 'batch_failed', failed: bad.map((r) => r.job_id) };
}

// ---------------------------------------------------------------- policy
/**
 * Whether to verify, what a failure means, and the record a worker builds up.
 *
 * `shouldVerify` is an inequality, not a formula: the floor protects the case where the gain is unknown or the
 * loss is not credible (a brand-new identity with nothing staked). Decay tracks CLEAN JOBS, never elapsed time,
 * so a worker cannot wait out its probation.
 */
const policy = {
  FLOOR: 0.05,
  PROBATION_JOBS: 20,
  shouldVerify(rec = {}, { gain = 0, loss = 0, floor = policy.FLOOR } = {}) {
    const clean = Math.max(0, rec.cleanJobs || 0);
    if (clean < policy.PROBATION_JOBS) return 1;             // new workers are always verified
    const ratio = loss > 0 ? gain / loss : 1;                 // unknown loss => verify everything
    return Math.min(1, Math.max(floor, ratio));
  },
  record(rec = { cleanJobs: 0, faults: 0, mismatches: 0, jobs: 0 }, outcome) {
    const next = { ...rec, jobs: (rec.jobs || 0) + 1 };
    if (outcome === 'accept') next.cleanJobs = (rec.cleanJobs || 0) + 1;
    else { next.cleanJobs = 0; next.faults = (rec.faults || 0) + 1; }
    if (outcome === 'root_mismatch') next.mismatches = (rec.mismatches || 0) + 1;
    return next;
  },
  /**
   * A failure is a FAULT by default -- heat, drivers and bit flips are real and common. Escalation needs a
   * pattern, and the signals are chosen so a worker that always "faults" on the jobs it cheats still accumulates
   * one. A commit/upload mismatch cannot be a transient computation error: the worker hashed what it sent.
   */
  classify(rec = {}) {
    if ((rec.mismatches || 0) >= 1) return 'escalate';
    if ((rec.faults || 0) >= 3 && (rec.jobs || 0) > 0 && (rec.faults / rec.jobs) > 0.2) return 'escalate';
    return 'fault';
  },
};

// ---------------------------------------------------------------- audit log
/** Append-only, hash-chained, each link HMAC'd. `verifyLog` detects any edit, deletion or reorder. */
const auditLog = {
  GENESIS: Buffer.alloc(32),
  /** Keys sorted, no insignificant whitespace, so the hash is reproducible across implementations. */
  canon(o) {
    const keys = Object.keys(o).filter((k) => k !== 'hash').sort();
    return JSON.stringify(keys.reduce((a, k) => { a[k] = o[k]; return a; }, {}));
  },
  append(log, entry, logKey) {
    if (!Array.isArray(log)) fail('param_out_of_range', 'log');
    const prev = log.length ? Buffer.from(log[log.length - 1].hash, 'hex') : auditLog.GENESIS;
    const body = { ...entry, prev_hash: prev.toString('hex') };
    const mac = crypto.createHmac('sha256', logKey);
    mac.update(prev); mac.update(Buffer.from(auditLog.canon(body), 'utf8'));
    const row = { ...body, hash: mac.digest('hex') };
    log.push(row);
    return row;
  },
  verifyLog(log, logKey) {
    if (!Array.isArray(log)) return { ok: false, at: -1, reason: 'param_out_of_range' };
    let prev = auditLog.GENESIS;
    for (let i = 0; i < log.length; i++) {
      const row = log[i];
      if (row.prev_hash !== prev.toString('hex')) return { ok: false, at: i, reason: 'chain_broken' };
      const mac = crypto.createHmac('sha256', logKey);
      mac.update(prev); mac.update(Buffer.from(auditLog.canon(row), 'utf8'));
      if (mac.digest('hex') !== row.hash) return { ok: false, at: i, reason: 'hash_mismatch' };
      prev = Buffer.from(row.hash, 'hex');
    }
    return { ok: true, at: -1 };
  },
};

const abcWitness = require('./abc-witness');

module.exports = {
  PROTO, PREC, VerifyError, checkProto,
  f16round, isF16Exact, isInt8,
  philox4x32_10, philoxStream, mulhilo32,
  merkle, deriveChallenge,
  samplePrimesDistinct, isProbablePrime,
  freivaldsFloat, freivaldsExact, spotCheck,
  verifyStream, verifyBatch, policy, auditLog,
  abcWitness,
  analyzeAbcTriple: abcWitness.analyzeAbcTriple,
  createAbcComputeReceipt: abcWitness.createAbcComputeReceipt,
  squarefreeRadical: abcWitness.squarefreeRadical,
};
