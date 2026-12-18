/**
 * Gather Studio — ABC Conjecture Witness Evaluator & Protocol 1 Commit Builder.
 *
 * Bridges Lean 4 (`lean/AbcConjecture.lean`) and Rust WASM (`gather-verify-wasm`)
 * with Node's Protocol 1 Merkle/HMAC verification layer.
 */
'use strict';

const crypto = require('node:crypto');
const db = require('./db');

const P_LEAF = Buffer.from('gather/verify/v1/leaf', 'latin1');
const P_NODE = Buffer.from('gather/verify/v1/node', 'latin1');
const P_ROOT = Buffer.from('gather/verify/v1/root', 'latin1');

const CURATED_ABC_WITNESSES = Object.freeze([
  { name: 'Elementary (1, 8, 9)', a: '1', b: '8', c: '9' },
  { name: 'Early power (3, 125, 128)', a: '3', b: '125', c: '128' },
  { name: 'Squarefree 210 (1, 2400, 2401)', a: '1', b: '2400', c: '2401' },
  { name: 'Symmetric hit (1, 4374, 4375)', a: '1', b: '4374', c: '4375' },
  { name: 'Reyssat (2, 6436341, 6436343)', a: '2', b: '6436341', c: '6436343' },
]);

function sha256(...parts) {
  const h = crypto.createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
}

function u32le(v) {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
}

function bigIntToBytesLE(n) {
  let x = BigInt(n);
  if (x <= 0xffffffffffffffffn) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigUInt64LE(x, 0);
    return b;
  }
  const bytes = [];
  while (x > 0n) {
    bytes.push(Number(x & 0xffn));
    x >>= 8n;
  }
  return Buffer.from(bytes.length ? bytes : [0]);
}

function parsePositiveBigInt(v, label) {
  try {
    const n = typeof v === 'bigint' ? v : BigInt(String(v).trim());
    if (n <= 0n) throw new Error(`${label} must be > 0`);
    return n;
  } catch {
    throw new Error(`Invalid positive integer for ${label}`);
  }
}

function gcdBigInt(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function factorDistinctPrimes(n) {
  let x = typeof n === 'bigint' ? n : BigInt(n);
  if (x < 2n) return [];
  const primes = [];
  if (x % 2n === 0n) {
    primes.push(2n);
    while (x % 2n === 0n) x /= 2n;
  }
  if (x % 3n === 0n) {
    primes.push(3n);
    while (x % 3n === 0n) x /= 3n;
  }
  let p = 5n;
  let step = 2n;
  while (p * p <= x) {
    if (x % p === 0n) {
      primes.push(p);
      while (x % p === 0n) x /= p;
    }
    p += step;
    step = 6n - step;
  }
  if (x > 1n) primes.push(x);
  return primes;
}

function squarefreeRadical(n) {
  const primes = factorDistinctPrimes(n);
  let rad = 1n;
  for (const p of primes) rad *= p;
  return rad;
}

function merkleRootStrict(rows) {
  if (!rows.length) throw new Error('Empty Merkle leaves');
  let level = rows.map((buf, idx) => sha256(P_LEAF, u32le(idx), buf));
  while (level.length > 1) {
    const up = [];
    for (let i = 0; i < level.length; i += 2) {
      up.push(i + 1 < level.length ? sha256(P_NODE, level[i], level[i + 1]) : level[i]);
    }
    level = up;
  }
  return sha256(P_ROOT, u32le(rows.length), level[0]);
}

function analyzeAbcTriple({ a, b, c } = {}) {
  const A = parsePositiveBigInt(a, 'a');
  const B = parsePositiveBigInt(b, 'b');
  const C = c !== undefined && c !== null && String(c).trim() !== ''
    ? parsePositiveBigInt(c, 'c')
    : A + B;

  if (A + B !== C) {
    throw new Error(`Invalid triple: a + b (${(A + B).toString()}) != c (${C.toString()})`);
  }
  if (gcdBigInt(A, B) !== 1n) {
    throw new Error(`Triple must be coprime: gcd(${A.toString()}, ${B.toString()}) = ${gcdBigInt(A, B).toString()}`);
  }

  const pA = factorDistinctPrimes(A);
  const pB = factorDistinctPrimes(B);
  const pC = factorDistinctPrimes(C);
  const union = [...new Set([...pA, ...pB, ...pC].map((p) => p.toString()))]
    .map((s) => BigInt(s))
    .sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));

  let rad = 1n;
  for (const p of union) rad *= p;

  const logC = Math.log(Number(C));
  const logRad = Math.log(Number(rad));
  const quality = rad > 1n && Number.isFinite(logC) && Number.isFinite(logRad) && logRad > 0
    ? logC / logRad
    : 0;

  const root = merkleRootStrict([
    bigIntToBytesLE(A),
    bigIntToBytesLE(B),
    bigIntToBytesLE(C),
    bigIntToBytesLE(rad),
  ]);

  return {
    a: A.toString(),
    b: B.toString(),
    c: C.toString(),
    rad: rad.toString(),
    quality: Math.round(quality * 1_000_000) / 1_000_000,
    isHit: C > rad && quality > 1,
    cGreaterThanRad: C > rad,
    distinctPrimes: union.map((p) => p.toString()),
    merkleRootHex: root.toString('hex'),
  };
}

function signWitnessReceipt(witness, key) {
  const secret = key || process.env.SESSION_SECRET || process.env.RELAY_SECRET || 'gather-verify-ephemeral';
  const payload = JSON.stringify({
    a: witness.a,
    b: witness.b,
    c: witness.c,
    rad: witness.rad,
    merkleRootHex: witness.merkleRootHex,
  });
  return crypto.createHmac('sha256', Buffer.from(String(secret), 'utf8')).update(payload).digest('hex');
}

async function createAbcComputeReceipt({ studio = 'global', a, b, c, secretKey, persist = true } = {}) {
  const witness = analyzeAbcTriple({ a, b, c });
  const signature = signWitnessReceipt(witness, secretKey);
  const rec = {
    studio: studio || 'global',
    kind: 'abc-witness',
    commitHash: witness.merkleRootHex,
    metrics: {
      quality: witness.quality,
      cGreaterThanRad: witness.cGreaterThanRad,
      primeCount: witness.distinctPrimes.length,
    },
    abcWitness: witness,
    signature,
    ts: Date.now(),
  };
  if (!persist) return rec;
  return db.recordComputeReceipt(rec);
}

module.exports = {
  CURATED_ABC_WITNESSES,
  gcdBigInt,
  factorDistinctPrimes,
  squarefreeRadical,
  analyzeAbcTriple,
  signWitnessReceipt,
  createAbcComputeReceipt,
};
