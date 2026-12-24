// Verified shared compute — lib/verify.js.
//
// GATE 2: honest results pass in all three modes at n in {64, 257, 1024}, and every rejection path has a test.
//
// The assertions are on BEHAVIOUR, not on reported status: a cheat is "detected" when the verifier says reject,
// an honest result is "accepted" when it says accept, and a rejection carries the typed reason the spec names.
const V = require('../lib/verify.js');
const crypto = require('node:crypto');

let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };
/** Assert a call rejects with the exact typed reason, not merely that it threw. */
const rejects = (name, reason, fn) => {
  try { fn(); check(name, false, 'did not reject'); }
  catch (e) { check(name, e instanceof V.VerifyError && e.reason === reason, `${e.reason || e.name} (wanted ${reason})`); }
};

const KEYS = { k1: Buffer.alloc(32, 7), k2: Buffer.alloc(32, 9) };
const rootFor = (tag) => crypto.createHash('sha256').update(tag).digest();
const stream = (tag, key_id = 'k1') => V.deriveChallenge({ keys: KEYS, key_id, job_id: 'job-' + tag, root: rootFor(tag), nonce: Buffer.alloc(16, 3) });

function matmul(A, B, n) {
  const C = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let t = 0; t < n; t++) { const a = A[i * n + t]; if (!a) continue; const ao = i * n, bo = t * n; for (let j = 0; j < n; j++) C[ao + j] += a * B[bo + j]; }
  return C;
}
function gen(n, mode) {
  const A = new Float64Array(n * n), B = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) {
    if (mode === V.PREC.I8) { A[i] = ((i * 37) % 255) - 128; B[i] = ((i * 53) % 255) - 128; }
    else if (mode === V.PREC.F16IN) { A[i] = V.f16round(Math.sin(i) * 2); B[i] = V.f16round(Math.cos(i * 1.7)); }
    else { A[i] = Math.sin(i) * 2; B[i] = Math.cos(i * 1.7); }
  }
  return { A, B, C: matmul(A, B, n) };
}
const rowBytes = (C, i, n) => { const b = Buffer.allocUnsafe(n * 8); for (let j = 0; j < n; j++) b.writeDoubleLE(C[i * n + j], j * 8); return b; };
function runStream({ A, B, C, n, mode, rounds, root, spots = [] }) {
  const v = V.verifyStream({ A, B, n, mode, rounds, root, spots });
  for (let i = 0; i < n; i++) v.row(i, Array.from(C.subarray(i * n, (i + 1) * n)), rowBytes(C, i, n));
  return v.done();
}
const rootOf = (C, n) => { const ls = []; for (let i = 0; i < n; i++) ls.push(V.merkle.leaf(i, rowBytes(C, i, n))); return V.merkle.root(ls); };

(async () => {
  try {
    // ---------------------------------------------------------------- Philox, against published vectors
    const hex = (a) => a.map((x) => x.toString(16).padStart(8, '0')).join(' ');
    check('philox matches the published zero vector', hex(V.philox4x32_10([0, 0, 0, 0], [0, 0])) === '6627e8d5 e169c58d bc57ac4c 9b00dbd8');
    check('philox matches the published all-ones vector', hex(V.philox4x32_10([0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff], [0xffffffff, 0xffffffff])) === '408f276d 41c83b0e a20bc7c6 6d5451fd');
    check('philox matches the published pi vector', hex(V.philox4x32_10([0x243f6a88, 0x85a308d3, 0x13198a2e, 0x03707344], [0xa4093822, 0x299f31d0])) === 'd16cfe09 94fdcceb 5001e420 24126ea1');

    // ---------------------------------------------------------------- the prime count the spec quotes
    // The miss bound is derived from P; if P is wrong the bound is wrong. Sieved rather than trusted.
    const LIM = 2 ** 22, sieve = new Uint8Array(LIM);
    for (let i = 2; i * i < LIM; i++) if (!sieve[i]) for (let j = i * i; j < LIM; j += i) sieve[j] = 1;
    let pi22 = 0; for (let i = 2; i < LIM; i++) if (!sieve[i]) pi22++;
    check('the sieve agrees with pi(2^22) = 295947', pi22 === 295947, String(pi22));

    // ---------------------------------------------------------------- f16round
    check('f16round: 1 is exact', V.f16round(1) === 1);
    check('f16round: smallest subnormal survives', V.f16round(2 ** -24) === 2 ** -24);
    check('f16round: half the smallest subnormal goes to zero (ties to even)', V.f16round(2 ** -25) === 0);
    check('f16round: largest finite survives', V.f16round(65504) === 65504);
    check('f16round: the overflow tie goes to infinity', V.f16round(65520) === Infinity);
    check('f16round: -0 is preserved, not turned into +0', Object.is(V.f16round(-0), -0));
    check('f16round: a tie rounds to even', V.f16round(2049) === 2048, String(V.f16round(2049)));
    check('0.1 is NOT f16-exact', !V.isF16Exact(0.1));
    check('int8 -128 is accepted, not rejected by a sign-magnitude slip', V.isInt8(-128));

    // ---------------------------------------------------------------- Merkle
    const L = (i) => V.merkle.leaf(i, Buffer.from([i]));
    check('leaf and node prefixes differ, so a leaf cannot pose as a node',
      !V.merkle.leaf(0, Buffer.alloc(32)).equals(V.merkle.node(Buffer.alloc(32), Buffer.alloc(32))));
    const r3 = V.merkle.root([L(0), L(1), L(2)]);
    check('an odd level is promoted, not duplicated', !r3.equals(V.merkle.root([L(0), L(1), L(2), L(2)])),
      'duplicating the last leaf must not reproduce the root (CVE-2012-2459)');
    check('the root binds the row count', !V.merkle.root([L(0)]).equals(V.merkle.root([L(0), L(0)])));
    check('permuting rows changes the root', !V.merkle.root([L(0), L(1)]).equals(V.merkle.root([L(1), L(0)])));
    for (const rows of [1, 2, 3, 5, 7, 8, 9]) {
      const ls = []; for (let i = 0; i < rows; i++) ls.push(L(i));
      const rt = V.merkle.root(ls);
      let all = true;
      for (let i = 0; i < rows; i++) if (!V.merkle.verifyProof(ls[i], V.merkle.proof(ls, i), rt)) all = false;
      check(`merkle proofs verify for every leaf, rows=${rows}`, all);
    }

    // ---------------------------------------------------------------- challenge derivation fails closed
    rejects('an unknown key id is refused', 'key_unknown', () => V.deriveChallenge({ keys: KEYS, key_id: 'nope', job_id: 'j', root: rootFor('a'), nonce: Buffer.alloc(16) }));
    rejects('a short nonce is refused', 'nonce_mismatch', () => V.deriveChallenge({ keys: KEYS, key_id: 'k1', job_id: 'j', root: rootFor('a'), nonce: Buffer.alloc(8) }));
    rejects('a hex root string is refused: the raw 32 bytes are required', 'root_malformed', () => V.deriveChallenge({ keys: KEYS, key_id: 'k1', job_id: 'j', root: rootFor('a').toString('hex'), nonce: Buffer.alloc(16) }));
    const sA = stream('x', 'k1'), sB = stream('x', 'k2');
    check('a different key id gives a different stream', sA.next() !== sB.next());
    const sC = V.deriveChallenge({ keys: KEYS, key_id: 'k1', job_id: 'job-x', root: rootFor('x'), nonce: Buffer.alloc(16, 4) });
    check('a different nonce gives a different stream', stream('x').next() !== sC.next());

    // ---------------------------------------------------------------- primes
    const ps = V.samplePrimesDistinct(stream('p'), 3);
    check('three sampled primes are all prime', ps.every((p) => V.isProbablePrime(BigInt(p))), ps.join(','));
    check('…all in [2^25, 2^26)', ps.every((p) => p >= 2 ** 25 && p < 2 ** 26));
    check('…and all DISTINCT, which the miss bound depends on', new Set(ps).size === 3);
    check('Miller-Rabin rejects a Carmichael number (561)', !V.isProbablePrime(561n));
    check('…and 2^25-class composites', !V.isProbablePrime(BigInt(2 ** 25 + 1)));
    rejects('t out of range is refused, not clamped', 'param_out_of_range', () => V.samplePrimesDistinct(stream('p'), 0));

    // ---------------------------------------------------------------- honest results, all modes, three sizes
    for (const n of [64, 257, 1024]) {
      for (const mode of [V.PREC.F32, V.PREC.F16IN, V.PREC.I8]) {
        const { A, B, C } = gen(n, mode);
        const root = rootOf(C, n);
        const rounds = mode === V.PREC.I8
          ? V.samplePrimesDistinct(stream(`h${n}${mode}`), 2).map((p, i) => ({ p, stream: stream(`h${n}${mode}r${i}`) }))
          : Array.from({ length: 4 }, (_, i) => ({ stream: stream(`h${n}${mode}r${i}`) }));
        const res = runStream({ A, B, C, n, mode, rounds, root, spots: [{ i: 0, j: 0 }, { i: n - 1, j: n - 1 }] });
        check(`honest ${mode} n=${n} is accepted`, res.ok, res.reason || `worst z ${res.worst.toFixed(2)}`);
      }
    }

    // ---------------------------------------------------------------- cheating is caught (exact mode)
    {
      const n = 257, mode = V.PREC.I8;
      const { A, B, C } = gen(n, mode);
      const primes = V.samplePrimesDistinct(stream('c'), 2);
      const mk = (Cx) => runStream({ A, B, C: Cx, n, mode, rounds: primes.map((p, i) => ({ p, stream: stream(`cr${i}`) })), root: rootOf(Cx, n) });
      const one = Float64Array.from(C); one[5] += 1;
      check('exact: a single entry off by one is caught', !mk(one).ok);
      const row = Float64Array.from(C); for (let j = 0; j < n; j++) row[3 * n + j] += 1;
      check('exact: a whole wrong row is caught', !mk(row).ok);
      const col = Float64Array.from(C); for (let i = 0; i < n; i++) col[i * n + 9] -= 2;
      check('exact: a whole wrong column is caught', !mk(col).ok);
      const swap = matmul(B, A, n);
      check('exact: B·A instead of A·B is caught', !mk(swap).ok);
      const scaled = Float64Array.from(C, (v) => v * 2);
      check('exact: a scaled result is caught', !mk(scaled).ok);
      const perm = Float64Array.from(C);
      for (let j = 0; j < n; j++) { const a = perm[0 * n + j]; perm[0 * n + j] = perm[1 * n + j]; perm[1 * n + j] = a; }
      check('exact: two rows swapped is caught', !mk(perm).ok);
    }

    // ---------------------------------------------------------------- commit binding and stream integrity
    {
      const n = 64, mode = V.PREC.I8;
      const { A, B, C } = gen(n, mode);
      const primes = V.samplePrimesDistinct(stream('b'), 2);
      const rounds = () => primes.map((p, i) => ({ p, stream: stream(`br${i}`) }));
      const stale = Float64Array.from(C); stale[0] += 1;   // a different result => a genuinely different root
      const res = runStream({ A, B, C, n, mode, rounds: rounds(), root: rootOf(stale, n) });
      check('a correct result under the WRONG root is rejected', !res.ok && res.reason === 'root_mismatch', res.reason);

      const v = V.verifyStream({ A, B, n, mode, rounds: rounds(), root: rootOf(C, n) });
      for (let i = 0; i < n - 1; i++) v.row(i, Array.from(C.subarray(i * n, (i + 1) * n)), rowBytes(C, i, n));
      const cut = v.done();
      check('an aborted stream is rejected, never "partly verified"', !cut.ok && cut.reason === 'stream_aborted', cut.reason);

      const v2 = V.verifyStream({ A, B, n, mode, rounds: rounds(), root: rootOf(C, n) });
      rejects('rows out of order are refused', 'stream_aborted', () => v2.row(1, Array.from(C.subarray(n, 2 * n)), rowBytes(C, 1, n)));
    }

    // ---------------------------------------------------------------- spot checks catch what rounds may not
    {
      const n = 64, mode = V.PREC.I8;
      const { A, B, C } = gen(n, mode);
      const bad = Float64Array.from(C); bad[2 * n + 3] += 7;
      const primes = V.samplePrimesDistinct(stream('s'), 2);
      const res = runStream({ A, B, C: bad, n, mode, rounds: primes.map((p, i) => ({ p, stream: stream(`sr${i}`) })), root: rootOf(bad, n), spots: [{ i: 2, j: 3 }] });
      check('a spot check on the altered entry rejects it', !res.ok, res.reason);
    }

    // ---------------------------------------------------------------- validation rejects, by typed reason
    {
      const n = 8;
      const A = new Float64Array(n * n).fill(1), B = new Float64Array(n * n).fill(1);
      const base = { A, B, n, mode: V.PREC.F32, rounds: [{ stream: stream('v') }], root: Buffer.alloc(32) };
      rejects('an unknown mode is refused', 'mode_unknown', () => V.verifyStream({ ...base, mode: 'f64' }));
      rejects('n = 0 is refused', 'n_out_of_range', () => V.verifyStream({ ...base, n: 0 }));
      rejects('int8 above 2^17 is refused, not clamped', 'n_out_of_range', () => V.verifyStream({ ...base, mode: V.PREC.I8, n: 2 ** 17 + 1 }));
      rejects('a malformed root is refused', 'root_malformed', () => V.verifyStream({ ...base, root: Buffer.alloc(31) }));
      rejects('no rounds is refused', 'param_out_of_range', () => V.verifyStream({ ...base, rounds: [] }));
      const nan = new Float64Array(n * n).fill(1); nan[3] = NaN;
      rejects('NaN in A is refused', 'nonfinite', () => V.verifyStream({ ...base, A: nan }));
      const inf = new Float64Array(n * n).fill(1); inf[3] = Infinity;
      rejects('Infinity in B is refused', 'nonfinite', () => V.verifyStream({ ...base, B: inf }));
      rejects('a wrong-length A is refused', 'length_mismatch', () => V.verifyStream({ ...base, A: new Float64Array(n * n - 1) }));
      const notF16 = new Float64Array(n * n).fill(0.1);
      rejects('a non-f16-exact input is refused rather than silently rounded', 'not_f16_exact', () => V.verifyStream({ ...base, mode: V.PREC.F16IN, A: notF16 }));
      const notI8 = new Float64Array(n * n).fill(1); notI8[2] = 200;
      rejects('an out-of-range int8 is refused', 'not_int8', () => V.verifyStream({ ...base, mode: V.PREC.I8, A: notI8 }));
      const frac = new Float64Array(n * n).fill(1); frac[2] = 1.5;
      rejects('a non-integer in int8 mode is refused', 'not_int8', () => V.verifyStream({ ...base, mode: V.PREC.I8, A: frac }));
      rejects('an unknown proto is refused', 'proto_unsupported', () => V.checkProto(2));
      check('proto 1 is accepted', (() => { try { V.checkProto(1); return true; } catch { return false; } })());
    }

    // ---------------------------------------------------------------- policy
    check('a brand-new worker is always verified', V.policy.shouldVerify({ cleanJobs: 0 }, { gain: 1, loss: 1000 }) === 1);
    check('…and still is right up to the end of probation', V.policy.shouldVerify({ cleanJobs: 19 }, { gain: 1, loss: 1000 }) === 1);
    check('a proven worker decays toward the floor, never below it', V.policy.shouldVerify({ cleanJobs: 500 }, { gain: 1, loss: 1000 }) === V.policy.FLOOR);
    check('an unknown loss means verify everything', V.policy.shouldVerify({ cleanJobs: 500 }, { gain: 1, loss: 0 }) === 1);
    check('a high gain against a small loss raises p above the floor', V.policy.shouldVerify({ cleanJobs: 500 }, { gain: 5, loss: 10 }) === 0.5);
    check('a clean streak resets on any failure', V.policy.record({ cleanJobs: 9, jobs: 9 }, 'reject').cleanJobs === 0);
    check('a failure is a fault by default, not an escalation', V.policy.classify({ faults: 1, jobs: 10 }) === 'fault');
    check('a commit/upload mismatch escalates at once: the worker hashed what it sent',
      V.policy.classify({ mismatches: 1, jobs: 100 }) === 'escalate');
    check('repeated faults across jobs escalate', V.policy.classify({ faults: 5, jobs: 10 }) === 'escalate');

    // ---------------------------------------------------------------- audit log
    {
      const key = Buffer.alloc(32, 1), log = [];
      for (let i = 0; i < 5; i++) V.auditLog.append(log, { time: 1000 + i, worker_id: 'w', job_id: 'j' + i, mode: V.PREC.I8, params: { t: 2 }, result: 'accept', key_id: 'k1' }, key);
      check('a clean log verifies', V.auditLog.verifyLog(log, key).ok);
      const edited = JSON.parse(JSON.stringify(log)); edited[2].result = 'reject';
      check('an edited entry is detected', !V.auditLog.verifyLog(edited, key).ok && V.auditLog.verifyLog(edited, key).at === 2);
      const deleted = JSON.parse(JSON.stringify(log)); deleted.splice(2, 1);
      check('a deleted entry is detected', !V.auditLog.verifyLog(deleted, key).ok);
      const reordered = JSON.parse(JSON.stringify(log)); const tmp = reordered[1]; reordered[1] = reordered[2]; reordered[2] = tmp;
      check('a reordered log is detected', !V.auditLog.verifyLog(reordered, key).ok);
      check('the wrong log key is detected', !V.auditLog.verifyLog(log, Buffer.alloc(32, 2)).ok);
    }

    // ---------------------------------------------------------------- normative vectors (tests/vectors/verify-v1.json)
    {
      const fs = require('node:fs');
      const path = require('node:path');
      const vecPath = path.join(__dirname, 'vectors', 'verify-v1.json');
      const vec = JSON.parse(fs.readFileSync(vecPath, 'utf8'));
      check('vector file proto matches', vec.proto === V.PROTO);
      const parseNum = (x) => (x === '-0' ? -0 : x === 'NaN' ? NaN : x === 'Infinity' ? Infinity : x === '-Infinity' ? -Infinity : x);
      for (const p of vec.philox4x32_10) {
        const got = V.philox4x32_10(p.ctr, p.key).map((x) => (x >>> 0).toString(16).padStart(8, '0'));
        check(`vector philox ${p.name}`, JSON.stringify(got) === JSON.stringify(p.out_hex));
      }
      const f16Ok = vec.f16round.every((row) => Object.is(V.f16round(parseNum(row.in)), parseNum(row.out)) && V.isF16Exact(parseNum(row.in)) === row.exact);
      check('vector f16round table matches', f16Ok);
      const mLeaves = vec.merkle.leaves_hex.map((h) => Buffer.from(h, 'hex'));
      check('vector merkle node(0,1) matches', V.merkle.node(mLeaves[0], mLeaves[1]).toString('hex') === vec.merkle.node_0_1_hex);
      const mRootsOk = Object.entries(vec.merkle.roots_hex).every(([cnt, want]) => V.merkle.root(mLeaves.slice(0, Number(cnt))).toString('hex') === want);
      check('vector merkle roots (including odd counts) match', mRootsOk);
      const vKeys = Object.fromEntries(Object.entries(vec.challenge.keys_hex).map(([k, v]) => [k, Buffer.from(v, 'hex')]));
      const cs = V.deriveChallenge({ keys: vKeys, key_id: vec.challenge.key_id, job_id: vec.challenge.job_id, root: Buffer.from(vec.challenge.root_hex, 'hex'), nonce: Buffer.from(vec.challenge.nonce_hex, 'hex') });
      const words = Array.from({ length: vec.challenge.first_words_u32.length }, () => cs.next() >>> 0);
      check('vector challenge stream words match', JSON.stringify(words) === JSON.stringify(vec.challenge.first_words_u32));
      const ps2 = V.samplePrimesDistinct(V.deriveChallenge({ keys: vKeys, key_id: vec.challenge.key_id, job_id: vec.challenge.job_id, root: Buffer.from(vec.challenge.root_hex, 'hex'), nonce: Buffer.from(vec.challenge.nonce_hex, 'hex') }), vec.challenge.sample_primes.length);
      check('vector sampled primes match', JSON.stringify(ps2) === JSON.stringify(vec.challenge.sample_primes));
      for (const tc of vec.cases) {
        const root = Buffer.from(tc.root_hex, 'hex');
        const nonce = Buffer.from(tc.nonce_hex, 'hex');
        const rounds = tc.mode === V.PREC.I8
          ? V.samplePrimesDistinct(V.deriveChallenge({ keys: vKeys, key_id: tc.key_id, job_id: tc.job_id, root, nonce }), 2).map((p, i) => ({ p, stream: V.deriveChallenge({ keys: vKeys, key_id: tc.key_id, job_id: `${tc.job_id}-r${i}`, root, nonce }) }))
          : Array.from({ length: 2 }, (_, i) => ({ stream: V.deriveChallenge({ keys: vKeys, key_id: tc.key_id, job_id: `${tc.job_id}-r${i}`, root, nonce }) }));
        const res = runStream({ A: Float64Array.from(tc.A), B: Float64Array.from(tc.B), C: Float64Array.from(tc.C), n: tc.n, mode: tc.mode, rounds, root });
        check(`vector case ${tc.job_id}`, res.ok === tc.expect_ok && (res.reason || null) === tc.reason);
      }
    }
  } catch (e) {
    check('suite ran', false, e && (e.stack || e.message));
  }
  console.log(ok ? '\nverify: all checks passed' : '\nFAIL verify');
  process.exit(ok ? 0 : 1);
})();
