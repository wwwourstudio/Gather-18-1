'use strict';
/**
 * Generator for Protocol 1 normative test vectors (tests/vectors/verify-v1.json).
 * Produces fixed, reproducible outputs covering:
 * - Philox4x32-10 reference blocks (zero, all-ones, pi)
 * - f16round edge cases (exact, ties-to-even, subnormal, underflow, overflow, -0, non-exact)
 * - Merkle leaves, nodes, and roots (including odd leaf counts: 1, 2, 3, 5, 7, 9)
 * - Challenge derivation (raw 32-byte root, 16-byte nonce, first 8 Philox u32 words)
 * - Sampled distinct primes from [2^25, 2^26)
 * - Full accept & reject vectors across f32, f16in-f32acc, and int8in-int32acc
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const V = require('../lib/verify.js');

const hex32 = (arr) => arr.map((x) => (x >>> 0).toString(16).padStart(8, '0'));
const fmtNum = (x) => {
  if (Object.is(x, -0)) return '-0';
  if (Number.isNaN(x)) return 'NaN';
  if (x === Infinity) return 'Infinity';
  if (x === -Infinity) return '-Infinity';
  return x;
};

const rowBytes = (C, i, n) => {
  const b = Buffer.allocUnsafe(n * 8);
  for (let j = 0; j < n; j++) b.writeDoubleLE(C[i * n + j], j * 8);
  return b;
};
const rootOf = (C, n) => {
  const leaves = [];
  for (let i = 0; i < n; i++) leaves.push(V.merkle.leaf(i, rowBytes(C, i, n)));
  return V.merkle.root(leaves);
};
const matmul = (A, B, n) => {
  const C = new Array(n * n).fill(0);
  for (let i = 0; i < n; i++) {
    for (let t = 0; t < n; t++) {
      for (let j = 0; j < n; j++) C[i * n + j] += A[i * n + t] * B[t * n + j];
    }
  }
  return C;
};

const keys = { k1: Buffer.alloc(32, 7).toString('hex') };
const keyBufs = { k1: Buffer.from(keys.k1, 'hex') };
const chalRoot = crypto.createHash('sha256').update('vector-chal-root').digest();
const chalNonce = Buffer.alloc(16, 3);
const chalStream = V.deriveChallenge({ keys: keyBufs, key_id: 'k1', job_id: 'vec-job-1', root: chalRoot, nonce: chalNonce });
const chalWords = Array.from({ length: 8 }, () => chalStream.next() >>> 0);

const primeStream = V.deriveChallenge({ keys: keyBufs, key_id: 'k1', job_id: 'vec-job-1', root: chalRoot, nonce: chalNonce });
const primes = V.samplePrimesDistinct(primeStream, 3);

const merkleLeaves = Array.from({ length: 9 }, (_, i) => V.merkle.leaf(i, Buffer.from([i])));
const merkleRoots = {};
for (const count of [1, 2, 3, 5, 7, 9]) {
  merkleRoots[String(count)] = V.merkle.root(merkleLeaves.slice(0, count)).toString('hex');
}

const f16Inputs = [
  0, -0, 1, 2 ** -24, 2 ** -25, 2049, 65504, 65520, -65520, 0.1, NaN, Infinity, -Infinity,
];

function makeCase(mode, A, B, n, corrupt) {
  const C = matmul(A, B, n);
  if (corrupt) C[0] += corrupt;
  const root = rootOf(C, n);
  const nonce = Buffer.alloc(16, 5);
  const jobId = `vec-${mode}-${corrupt ? 'reject' : 'accept'}`;
  const s = () => V.deriveChallenge({ keys: keyBufs, key_id: 'k1', job_id: jobId, root, nonce });
  const rounds = mode === V.PREC.I8
    ? V.samplePrimesDistinct(s(), 2).map((p, i) => ({
        p,
        stream: V.deriveChallenge({ keys: keyBufs, key_id: 'k1', job_id: `${jobId}-r${i}`, root, nonce }),
      }))
    : Array.from({ length: 2 }, (_, i) => ({
        stream: V.deriveChallenge({ keys: keyBufs, key_id: 'k1', job_id: `${jobId}-r${i}`, root, nonce }),
      }));
  const vs = V.verifyStream({ A, B, n, mode, rounds, root });
  for (let i = 0; i < n; i++) vs.row(i, C.slice(i * n, (i + 1) * n), rowBytes(C, i, n));
  const result = vs.done();
  return {
    mode,
    n,
    job_id: jobId,
    key_id: 'k1',
    nonce_hex: nonce.toString('hex'),
    root_hex: root.toString('hex'),
    A,
    B,
    C,
    expect_ok: result.ok,
    reason: result.reason || null,
  };
}

const out = {
  proto: V.PROTO,
  philox4x32_10: [
    { name: 'zero', ctr: [0, 0, 0, 0], key: [0, 0], out_hex: hex32(V.philox4x32_10([0, 0, 0, 0], [0, 0])) },
    { name: 'all_ones', ctr: [0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff], key: [0xffffffff, 0xffffffff], out_hex: hex32(V.philox4x32_10([0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff], [0xffffffff, 0xffffffff])) },
    { name: 'pi', ctr: [0x243f6a88, 0x85a308d3, 0x13198a2e, 0x03707344], key: [0xa4093822, 0x299f31d0], out_hex: hex32(V.philox4x32_10([0x243f6a88, 0x85a308d3, 0x13198a2e, 0x03707344], [0xa4093822, 0x299f31d0])) },
  ],
  f16round: f16Inputs.map((x) => ({
    in: fmtNum(x),
    out: fmtNum(V.f16round(x)),
    exact: V.isF16Exact(x),
  })),
  merkle: {
    leaves_hex: merkleLeaves.map((b) => b.toString('hex')),
    node_0_1_hex: V.merkle.node(merkleLeaves[0], merkleLeaves[1]).toString('hex'),
    roots_hex: merkleRoots,
  },
  challenge: {
    keys_hex: keys,
    key_id: 'k1',
    job_id: 'vec-job-1',
    root_hex: chalRoot.toString('hex'),
    nonce_hex: chalNonce.toString('hex'),
    first_words_u32: chalWords,
    sample_primes: primes,
  },
  cases: [
    makeCase(V.PREC.F32, [1.25, -0.5, 2.0, 0.75, 1.5, -1.0, 0.5, 3.0, -2.0], [0.5, 1.5, -0.25, 2.0, -1.0, 0.75, 1.0, 0.25, 1.25], 3, 0),
    makeCase(V.PREC.F32, [1.25, -0.5, 2.0, 0.75, 1.5, -1.0, 0.5, 3.0, -2.0], [0.5, 1.5, -0.25, 2.0, -1.0, 0.75, 1.0, 0.25, 1.25], 3, 1),
    makeCase(V.PREC.F16IN, [1, -0.5, 2, 0.75, 1.5, -1, 0.5, 3, -2], [0.5, 1.5, -0.25, 2, -1, 0.75, 1, 0.25, 1.25], 3, 0),
    makeCase(V.PREC.F16IN, [1, -0.5, 2, 0.75, 1.5, -1, 0.5, 3, -2], [0.5, 1.5, -0.25, 2, -1, 0.75, 1, 0.25, 1.25], 3, 0.5),
    makeCase(V.PREC.I8, [-128, 127, 3, 0, -5, 42, 19, -7, 11], [4, -12, 7, 15, 0, -9, 2, 11, -3], 3, 0),
    makeCase(V.PREC.I8, [-128, 127, 3, 0, -5, 42, 19, -7, 11], [4, -12, 7, 15, 0, -9, 2, 11, -3], 3, 1),
  ],
};

const dest = path.join(__dirname, '..', 'tests', 'vectors', 'verify-v1.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(out, null, 2) + '\n');
console.log(`wrote ${dest}`);
