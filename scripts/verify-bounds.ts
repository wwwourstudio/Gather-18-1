/**
 * Phase 3 — measures the bounds docs/VERIFY.md claims, rather than asserting them.
 *
 *   node scripts/verify-bounds.ts            # full run
 *   node scripts/verify-bounds.ts quick      # smaller trial counts, for iterating
 *
 * 3a FLOAT. Detection rate against error size, and the false-reject rate on honest results.
 *
 *   The honest worker is simulated HONESTLY: it accumulates in f32 (Math.fround after every multiply-add), the
 *   way a GPU would. Computing C in f64 and checking it in f64 produces a residual of exactly zero and a
 *   false-reject rate of zero for the wrong reason -- the check never sees any rounding at all. That version of
 *   this measurement would be worthless, and it is the first thing I got wrong in Phase 2.
 *
 * 3b EXACT, scaled down so a miss is observable. Production draws primes from [2^25, 2^26) with a miss
 *   probability near 1e-14, which no feasible number of trials would ever exhibit. The scaled setting uses
 *   [2^7, 2^8) and bounds |Δ| so the "at most one prime factor in range" property still holds.
 */
const V = require('../lib/verify.js');
const crypto = require('node:crypto');

const QUICK = process.argv.includes('quick');
const fr = Math.fround;

type Mat = Float64Array;

function rngStream(tag: string): { below(m: number): number; rademacher(): number; next(): number } {
  return V.deriveChallenge({
    keys: { k: Buffer.alloc(32, 11) }, key_id: 'k', job_id: 'b-' + tag,
    root: crypto.createHash('sha256').update(tag).digest(), nonce: Buffer.alloc(16, 5),
  });
}

/** An honest worker's product: f32 inputs, f32 accumulation, exactly as the GPU would round it. */
function matmulF32(A: Mat, B: Mat, n: number): Mat {
  const C = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let t = 0; t < n; t++) {
      const a = fr(A[i * n + t]); if (!a) continue;
      const ao = i * n, bo = t * n;
      for (let j = 0; j < n; j++) C[ao + j] = fr(C[ao + j] + fr(a * fr(B[bo + j])));
    }
  }
  return C;
}

function gen(n: number, f16: boolean, seed: number): { A: Mat; B: Mat } {
  const A = new Float64Array(n * n), B = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) {
    const a = Math.sin(i * 0.7 + seed) * 2, b = Math.cos(i * 1.3 + seed);
    A[i] = f16 ? V.f16round(a) : fr(a);
    B[i] = f16 ? V.f16round(b) : fr(b);
  }
  return { A, B };
}

/** One float round, returning the worst z-score over the rows. Mirrors lib/verify.js freivaldsFloat. */
function worstZ(A: Mat, B: Mat, C: Mat, n: number, u_in: number, r: Float64Array, scale: Float64Array): number {
  const u_acc = 2 ** -24;
  const factor = 2 * u_in * u_in + n * u_acc * u_acc;
  const y = new Float64Array(n);
  for (let t = 0; t < n; t++) { let s = 0; const off = t * n; for (let j = 0; j < n; j++) s += B[off + j] * r[j]; y[t] = s; }
  let worst = 0;
  for (let i = 0; i < n; i++) {
    const off = i * n;
    let z = 0, w = 0;
    for (let t = 0; t < n; t++) z += A[off + t] * y[t];
    for (let j = 0; j < n; j++) w += C[off + j] * r[j];
    const sigma = Math.sqrt(factor * scale[i]);
    const resid = Math.abs(w - z);
    const zs = sigma > 0 ? resid / sigma : (resid === 0 ? 0 : Infinity);
    if (zs > worst) worst = zs;
  }
  return worst;
}

function prep(A: Mat, B: Mat, n: number): { bRow2: Float64Array; scale: Float64Array } {
  const bRow2 = new Float64Array(n);
  for (let t = 0; t < n; t++) { let s = 0; const off = t * n; for (let j = 0; j < n; j++) s += B[off + j] * B[off + j]; bRow2[t] = s; }
  const scale = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; const off = i * n; for (let t = 0; t < n; t++) { const a = A[off + t]; s += a * a * bRow2[t]; } scale[i] = s; }
  return { bRow2, scale };
}

const TAU = 8;

function floatBounds(): void {
  console.log('\n================ 3a  FLOAT ================\n');
  for (const n of [256, 1024]) {
    for (const f16pass of [false, true]) {
    for (const variant of (f16pass ? ['f16in (spec: u_in=2^-11)', 'f16in (u_in=0: inputs are exact)'] : ['f32'])) {
      const f16 = f16pass;
      const mode = variant;
      const u_in = f16 && variant.includes('2^-11') ? 2 ** -11 : 0;
      const { A, B } = gen(n, f16, 1);
      const C = matmulF32(A, B, n);
      const { scale } = prep(A, B, n);
      const st = rngStream(`f${n}${mode}`);
      const mkR = (): Float64Array => { const r = new Float64Array(n); for (let j = 0; j < n; j++) r[j] = st.rademacher(); return r; };

      // -------- false rejects on an honest result
      const N = QUICK ? 300 : (n === 256 ? 10000 : 1200);
      let rejects = 0, maxZ = 0;
      for (let k = 0; k < N; k++) {
        const z = worstZ(A, B, C, n, u_in, mkR(), scale);
        if (z > maxZ) maxZ = z;
        if (z > TAU) rejects++;
      }
      console.log(`${mode}  n=${n}  honest trials=${N}  false rejects=${rejects}  max z=${maxZ.toFixed(3)}  (tau=${TAU})`);

      // -------- detection vs error size
      const T = QUICK ? 40 : 200;
      const rows: string[] = [];
      for (const rel of [1e-1, 1e-2, 1e-3, 1e-4, 1e-5]) {
        for (const kind of ['single', 'spread'] as const) {
          let caught = 0;
          for (let k = 0; k < T; k++) {
            const bad = Float64Array.from(C);
            if (kind === 'single') {
              const i = st.below(n), j = st.below(n);
              const base = Math.abs(bad[i * n + j]) || 1;
              bad[i * n + j] += base * rel;
            } else {
              // the same total perturbation spread across a whole row
              const i = st.below(n);
              for (let j = 0; j < n; j++) { const base = Math.abs(bad[i * n + j]) || 1; bad[i * n + j] += (base * rel) / n; }
            }
            if (worstZ(A, B, bad, n, u_in, mkR(), scale) > TAU) caught++;
          }
          rows.push(`  ${kind.padEnd(7)} rel=${rel.toExponential(0).padStart(6)}  detected ${String(caught).padStart(4)}/${T}  = ${((caught / T) * 100).toFixed(1)}%`);
        }
      }
      console.log(rows.join('\n'));
    }
    }
  }
}

// ---------------------------------------------------------------- 3b exact, scaled
const PLO = 2 ** 7, PHI = 2 ** 8;
function primesIn(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let v = lo | 1; v < hi; v += 2) if (V.isProbablePrime(BigInt(v))) out.push(v);
  return out;
}

/** 99.9% Wilson upper bound, so "inside the bound" is a statistical claim and not a hopeful one. */
function wilsonUpper(k: number, n: number): number {
  const z = 3.290526731492;            // 99.9% two-sided
  const p = k / n, z2 = z * z;
  const centre = p + z2 / (2 * n);
  const half = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return (centre + half) / (1 + z2 / n);
}

function exactBounds(): void {
  console.log('\n================ 3b  EXACT (scaled) ================\n');
  const POOL = primesIn(PLO, PHI);
  const P = POOL.length;
  // Two primes in range multiply to at least PLO^2, so below that a non-zero Δ has at most one factor in range.
  const DELTA_MAX = PLO * PLO;
  console.log(`primes in [2^7, 2^8): P=${P}   |Δ| bounded by ${DELTA_MAX} = (2^7)^2, so at most ONE factor in range`);
  console.log(`production uses [2^25, 2^26) with P=1,894,120; the shape of the bound is identical, only measurable here\n`);

  const n = 24;
  const N = QUICK ? 2000 : 400000;   // t=3 needs N > 355,537 for the rule of three to resolve its bound
  const st = rngStream('exact');

  /**
   * `adversarial` builds Δ as a MULTIPLE of one prime in range, which is the only case distinctness defends
   * against. With a random Δ the miss is driven by r landing in the kernel (~1/p per round), and that is
   * independent even when the same prime is drawn twice -- so a random-Δ experiment shows no difference between
   * distinct and repeated primes and justifies nothing. It is the adversary who gains from a repeat: every repeat
   * of the one prime that divides Δ is another free pass.
   */
  const trial = (t: number, distinct: boolean, adversarial: boolean): number => {
    let misses = 0;
    for (let k = 0; k < N; k++) {
      const d = new Int32Array(n);
      let any = false;
      if (adversarial) {
        const p0 = POOL[st.below(P)];
        for (let j = 0; j < n; j++) { const m = st.below(2 * Math.floor(DELTA_MAX / p0)) - Math.floor(DELTA_MAX / p0); d[j] = m * p0; if (d[j]) any = true; }
        if (!any) d[0] = p0;
      } else {
        for (let j = 0; j < n; j++) { const v = st.below(2 * DELTA_MAX) - DELTA_MAX; d[j] = v; if (v) any = true; }
        if (!any) { d[0] = 1; }
      }
      const used = new Set<number>();
      let allPass = true;
      for (let round = 0; round < t; round++) {
        let p = POOL[st.below(P)];
        if (distinct) { let guard = 0; while (used.has(p) && guard++ < 200) p = POOL[st.below(P)]; used.add(p); }
        let acc = 0;
        for (let j = 0; j < n; j++) acc = (acc + ((((d[j] % p) + p) % p) * st.below(p))) % p;
        if (acc !== 0) { allPass = false; break; }
      }
      if (allPass) misses++;
    }
    return misses;
  };

  const bound = (t: number): number => t * (1 / P) * Math.pow(2 ** -7, t - 1) + Math.pow(2 ** -7, t);
  console.log(`RANDOM Δ — what an honest-but-broken worker produces`);
  console.log(`t  mode        trials   misses    rate        99.9% upper   bound       verdict`);
  for (const t of [1, 2, 3]) {
    for (const distinct of [true, false]) {
      const m = trial(t, distinct, false);
      const rate = m / N, up = wilsonUpper(m, N), b = bound(t);
      // With 0 misses the rule of three caps the rate at ~3/N; a bound below that simply cannot be confirmed
      // at this trial count, which is a statement about the experiment and NOT a failure of the bound.
      const resolvable = (3.290526731492 ** 2) / N <= b;   // Wilson zero-miss upper ~ z^2/N, the statistic reported
      const verdict = !distinct ? '—'
        : up <= b ? 'within bound'
          : !resolvable ? `needs N > ${Math.ceil((3.290526731492 ** 2) / b).toLocaleString()} to resolve`
            : 'ABOVE BOUND';
      console.log(`${t}  ${(distinct ? 'distinct' : 'repeats ok').padEnd(11)} ${String(N).padStart(7)} ${String(m).padStart(8)}   ${rate.toExponential(2)}   ${up.toExponential(2)}    ${b.toExponential(2)}   ${verdict}`);
    }
  }

  console.log(`\nADVERSARIAL Δ — a multiple of one prime in range. THIS is what distinctness defends against.`);
  console.log(`t  mode        trials   misses    rate        99.9% upper   ratio vs distinct`);
  for (const t of [2, 3]) {
    let base = 0;
    for (const distinct of [true, false]) {
      const m = trial(t, distinct, true);
      const rate = m / N, up = wilsonUpper(m, N);
      if (distinct) base = rate;
      const ratio = distinct ? '—' : (base > 0 ? `${(rate / base).toFixed(2)}x worse` : 'n/a');
      console.log(`${t}  ${(distinct ? 'distinct' : 'repeats ok').padEnd(11)} ${String(N).padStart(7)} ${String(m).padStart(8)}   ${rate.toExponential(2)}   ${up.toExponential(2)}    ${ratio}`);
    }
  }
}

floatBounds();
exactBounds();
