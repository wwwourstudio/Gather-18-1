# gather verified shared compute — protocol 1

Status: draft. Protocol version `proto:1`.

This document is normative. A worker or a verifier written from this document alone, with no sight of
`lib/verify.js`, must interoperate with one written from the other side. "MUST", "MUST NOT", "SHOULD" and "MAY" are
used in the RFC 2119 sense.

---

## 1. What this is, in plain language

gather can hand a small piece of arithmetic to a browser somewhere else — multiply two matrices — and get an answer
back. The browser that answers is not trusted. It may be broken (overheating, a bad driver, a flipped bit) or it
may be lying (returning noise instantly to look fast and get paid).

Re-doing the multiplication to check it would cost exactly as much as doing it, which defeats the point. So instead
the verifier asks a cheaper question whose answer the worker could only get right by having done the real work.

The cheap question is: *multiply your answer by a random vector, and multiply my two inputs by the same vector in
the other order. Those two should agree.* Multiplying an n×n matrix by a vector costs about n² operations; the
original product costs about n³. So a check costs roughly `3/n` of the work it checks, and `k` checks cost `3k/n`.

Two things make this safe rather than merely clever:

- **The worker commits to its answer before it learns the question.** It sends a hash of the result first. Only then
  does the verifier reveal the random vector. A worker that could see the question first could cook up an answer
  that passes it.
- **For integer work the check is exact**, using secret prime moduli, with a miss probability near 10⁻¹⁴. For
  floating-point work it is statistical: it detects errors above a size the spec states, and the spec states that
  size rather than implying the check is airtight.

Everything else here — the Merkle tree, the challenge derivation, the sampling policy, the audit log — exists to
make those two properties hold against someone actively trying to break them.

---

## 2. Terminology

| Term | Meaning |
|---|---|
| **job** | One matrix product C = A·B to be computed by a worker. Identified by `job_id`. |
| **worker** | An untrusted browser that computes C. |
| **verifier** | gather's server, which issues jobs, holds the keys, and decides accept or reject. |
| **commit** | The worker's Merkle root over the rows of C, sent *before* any challenge exists. |
| **challenge** | The random values the verifier derives after the commit, from which r and the primes come. |
| **round** | One independent check with its own r (and, in exact mode, its own prime). |
| **fault** | A failed check attributed to hardware or software error. The default classification. |
| **escalation** | The internal state a worker reaches after a pattern of faults. Never named in the UI. |
| **n** | The matrix dimension. Matrices are square and n×n in proto 1. |
| **k** | Number of rounds, float modes. Default 20. |
| **t** | Number of distinct secret primes, exact mode. Default 2. |
| **τ** | Tolerance multiplier in the float bound. Default 8. |
| **s** | Number of spot-checked entries. Default 8. |

Byte order is **little-endian** everywhere in this protocol unless a field says otherwise. All hashes are SHA-256
and are 32 bytes. All lengths and indices on the wire are unsigned.

---

## 3. Precision modes

`mode` is one of three string constants. Implementations MUST reject any other value.

### 3.1 `f32` — f32 in, f32 accumulate

Inputs are IEEE-754 binary32. The GPU accumulates in f32. Checked with the **float check** (§6).

### 3.2 `f16in-f32acc` — f16-exact in, f32 accumulate

Inputs MUST be **exactly representable in IEEE-754 binary16**. The verifier MUST reject a job whose A or B contains
a value that is not — it MUST NOT silently round. Inputs are packed two-to-a-word with `pack2x16float` for the GPU;
accumulation is f32. Checked with the **float check** (§6).

The reason this mode exists in this shape, rather than the obvious "use f16 throughout", is measured rather than
assumed: with f16 *accumulation*, rounding noise in the accumulator swamps the residual and blinds the check — an
injected 20% error slipped past roughly 40% of the time. With f16-**exact inputs** and f32 accumulation, a 0.1%
single-entry error was caught 36–40 times out of 40. The accumulator precision, not the input precision, is what
the check depends on.

Because Node 22 has no `Math.f16round`, an implementation MUST supply its own round-half-even f16 rounding (§9.2)
and MUST NOT approximate it with `Math.fround` or a cast.

### 3.3 `int8in-int32acc` — int8 in, int32 accumulate

Inputs are integers in `[−128, 127]`. The GPU accumulates in int32 (`dot4I8Packed`). Checked with the **exact
check** (§7).

**Bound on n.** Each |A_it·B_tj| ≤ 128·128 = 2¹⁴, so |C_ij| ≤ n·2¹⁴. For the accumulator not to overflow int32 we
need n·2¹⁴ < 2³¹, i.e. **n ≤ 2¹⁷**. A verifier MUST reject `int8in-int32acc` with n > 2¹⁷.

---

## 4. Protocol flow

```
worker                                            verifier
  |  cjob    { proto, mode, n, worker_id }            |
  |  ------------------------------------------>     |   assign a job; return A, B, job_id, params
  |  <------------------------------------------     |
  |                                                   |
  |  (compute C locally)                              |
  |                                                   |
  |  ccommit { proto, job_id, root, rows }            |
  |  ------------------------------------------>     |   RECORD the root. Only now derive the challenge.
  |  <------------------------------------------     |   { nonce, key_id, rounds[], spots[] }
  |                                                   |
  |  crows   { proto, job_id, from, rows }            |
  |  ------------------------------------------>     |   fold each row into Merkle + the C·r sums
  |                                                   |
  |  copen   { proto, job_id }                        |
  |  ------------------------------------------>     |   finish, compare, accept or reject
  |  <------------------------------------------     |   { result, reason? }
```

**The ordering is the security property.** A verifier MUST NOT derive, reveal or otherwise make available any
challenge value before it has recorded the commit for that job. A verifier MUST reject a `ccommit` for a job that
already has one.

---

## 5. Wire formats

### 5.1 Common envelope

Every message in both directions MUST carry `proto`, an integer. In this document its value is `1`.

A receiver MUST reject a message whose `proto` is absent, is not an integer, or is not a version it implements,
with reason `proto_unsupported`. A receiver MUST NOT attempt a best-effort interpretation of an unknown version.

### 5.2 Matrix bytes

A matrix is serialised row-major, with no header.

| mode | element | bytes/element |
|---|---|---|
| `f32` | IEEE-754 binary32, little-endian | 4 |
| `f16in-f32acc` | IEEE-754 binary32, little-endian (the *value* is f16-exact; the encoding is f32) | 4 |
| `int8in-int32acc` | two's-complement signed 8-bit | 1 |

Row `i` of an n×n matrix therefore occupies bytes `[i·n·w, (i+1)·n·w)` where `w` is bytes per element.

`f16in-f32acc` transmits f32 encodings deliberately: it keeps one wire format for both float modes and makes the
"is this f16-exact?" check a property the verifier tests (§9.2), rather than something the encoding hides.

**The result matrix C is encoded by its *accumulator* type, not its input type.** The table above gives the input
widths; C's elements are whatever the mode accumulates in:

| mode | C element | bytes/element |
|---|---|---|
| `f32` | IEEE-754 binary32, little-endian | 4 |
| `f16in-f32acc` | IEEE-754 binary32, little-endian | 4 |
| `int8in-int32acc` | two's-complement signed 32-bit, little-endian | 4 |

So row `i` of C occupies bytes `[i·n·4, (i+1)·n·4)` in every mode, and `−0.0` is normalised to `+0.0` before the
bytes are hashed (§9.1). An earlier draft of this section tabulated only the input widths, which left C's encoding
undefined — and the Merkle root is taken over C's row bytes, so two implementations that chose differently would
disagree on every root while both believing they followed the spec. Phase 4 found this while writing the worker
client; see `audit/verify/REPORT.md`.

### 5.3 Merkle leaf

```
leaf_i = SHA-256( "gather/verify/v1/leaf" || u32le(i) || row_bytes_i )
```

`"gather/verify/v1/leaf"` is the 21 ASCII bytes of that string, with no terminator. `u32le(i)` is the 4-byte
little-endian row index. `row_bytes_i` is §5.2.

Binding the index into the leaf means permuting rows changes every leaf.

### 5.4 Merkle node

```
node = SHA-256( "gather/verify/v1/node" || left || right )
```

21 ASCII bytes, then the two 32-byte children in order.

The leaf and node prefixes differ, so no leaf hash can be reinterpreted as an internal node or vice versa. This
closes the classic second-preimage confusion in unprefixed Merkle trees.

### 5.5 Tree shape — odd counts and n not a power of two

Levels are built from the leaves upward. At each level, nodes are paired left to right. **If a level has an odd
number of nodes, the last node is promoted unchanged to the next level.** It MUST NOT be duplicated and paired with
itself.

Duplicating the last node is the CVE-2012-2459 shape, where two different leaf sequences produce the same root. A
compliant implementation MUST promote, not duplicate.

### 5.6 Root

```
root = SHA-256( "gather/verify/v1/root" || u32le(rows) || top )
```

where `top` is the single 32-byte node remaining after §5.5, and `rows` is the number of leaves.

Binding `rows` into the root removes the last ambiguity: two trees over different numbers of rows cannot collide
even if their `top` values coincide. A tree over zero rows is undefined; a verifier MUST reject `rows == 0`.

### 5.7 `ccommit`

```json
{ "proto": 1, "job_id": "<string>", "root": "<64 lowercase hex chars>", "rows": <int> }
```

`rows` MUST equal the job's n. A verifier MUST reject a `root` that is not exactly 64 lowercase hex characters.

### 5.8 Challenge response

```json
{ "proto": 1, "nonce": "<32 lowercase hex chars>", "key_id": "<string>",
  "rounds": [ { "index": 0, "prime": <int|null> }, … ],
  "spots":  [ { "i": <int>, "j": <int> }, … ] }
```

`prime` is present and non-null only in `int8in-int32acc`. The r values are **not** transmitted: both sides derive
them from the challenge (§8), so the challenge stays small and no party can substitute an r.

### 5.9 `crows` — row upload

```json
{ "proto": 1, "job_id": "<string>", "from": <int>, "rows": "<base64 of contiguous row bytes>" }
```

`from` is the index of the first row in this message. The payload is `rows_in_message · n · 4` bytes of C,
contiguous and in row order, encoded as §5.2. A verifier MUST reject a message whose `from` is not the next row it
expects, with `stream_aborted`: row order is what the Merkle leaf indices are bound to, and accepting rows out of
order would let a worker deliver the rows it is confident about first.

Chunking is the worker's choice; a verifier MUST accept any chunking whose rows arrive in order and whose total is
exactly `n` rows. A worker MUST NOT send a row it has not already committed to.

### 5.10 `copen` result

```json
{ "proto": 1, "result": "accept" | "reject", "reason": "<string>" }
```

`reason` MUST be present when `result` is `reject`, and MUST be one of the typed reasons in §11.

---

## 6. The float check (modes `f32`, `f16in-f32acc`)

Per round, `r` is a **Rademacher** vector: each `r_j` independently ±1 with equal probability, derived from the
challenge (§8).

The verifier computes, in **f64 throughout**:

```
y     = B·r                     (n multiply-adds per row)
z     = A·y                     (n multiply-adds per row)
w     = C·r                     (streamed, one row at a time)
```

and accepts row `i` iff

```
| w_i − z_i |  ≤  τ · sqrt( (2·u_in² + n·u_acc²) · Σ_t A_it² · ‖B_t,:‖² )
```

with **`u_in = 0` for both float modes**, `u_acc = 2⁻²⁴`, and `τ = 8` by default.

> **Changed in light of Phase 3's measurements.** An earlier draft of this spec set `u_in = 2⁻¹¹` for
> `f16in-f32acc`. That value makes the mode **detect nothing at all**: `2·u_in² = 4.8×10⁻⁷` dwarfs
> `n·u_acc² = 3.6×10⁻¹²` at n = 1024, inflating the tolerance by roughly 365× and swallowing every error.
> Measured over 200 trials per error size, `f16in` with `u_in = 2⁻¹¹` detected **0%** at every size from 1e-1 to
> 1e-5, with a maximum honest z-score of 0.000. With `u_in = 0` the same mode detects 91% of 1e-1 single-entry
> errors and 37% at 1e-2 — identical to `f32`, which is what it should be.
>
> The reason is in the mode's own definition: `f16in-f32acc` inputs **MUST be exactly representable in f16**, and
> the verifier rejects any that are not (§3.2, §9.2). Exact inputs carry no rounding error, so there is no input
> term to budget for. The only error is the f32 accumulation, which `n·u_acc²` already covers.

### 6.1 Where the bound comes from

The computed `C_ij` differs from the exact product by two independent sources:

- **input rounding**, which in both modes is **zero**. `f32` inputs are exact in the format they are computed in,
  and `f16in-f32acc` inputs are f16-exact by precondition and rejected otherwise. The `2·u_in²` term is therefore
  zero in protocol 1 and is kept in the formula only so a future mode with inexact inputs has somewhere to put its
  budget.
- **accumulation**, contributing at most `n·u_acc` relative to the running sum over n terms, with
  `u_acc = 2⁻²⁴` the unit roundoff of f32.

Summing over `j` with Rademacher `r`, the cross terms have zero mean and the variances add, which gives the
`Σ_t A_it² · ‖B_t,:‖²` factor — the natural scale of row `i`'s contribution. `τ` is the number of standard
deviations tolerated. `τ = 8` is an **empirical** choice, not a proof: Phase 3 measures the false-reject rate over
≥ 10,000 honest trials and reports the maximum observed z-score.

### 6.2 What this check is and is not

This is a **statistical detector, not a cryptographic one.** An adversary who knows the bound can hide an error
small enough to sit under it. The spec therefore states the detection threshold rather than claiming soundness:
per row, an error is detected when it moves `w_i` by more than the right-hand side above. Phase 3 publishes
detection-rate-versus-error-size curves for single-entry and spread errors at 1e-1 … 1e-5 relative.

There is **no reduced-round or "light" float mode.** An earlier design had one; it was insecure and MUST NOT be
reintroduced.

### 6.3 Cost

Each round costs `3n²` multiply-adds (B·r, A·y, C·r) against `n³` for the product. `k` rounds therefore cost
approximately **`3k/n`** of the work being checked.

| n | k | overhead |
|---|---|---|
| 2048 | 20 | 60/2048 = **2.9%** |
| 2048 | 64 | 192/2048 = **9.4%** |
| 1024 | 20 | 60/1024 = **5.9%** |

Any claim of "about 1%" is meaningless without naming n and k.

---

## 7. The exact check (mode `int8in-int32acc`)

Per round the verifier chooses a **secret prime** `p` uniformly from the primes in `[2²⁵, 2²⁶)` and derives
`r_j` uniform in `[0, p)` from the challenge (§8).

It computes `(C·r − A·(B·r)) mod p` and accepts the row iff the residue is 0.

### 7.1 Reduce after every multiply-add

Every accumulator MUST be reduced modulo `p` after **each** multiply-add, not at the end of a row.

With `acc < p < 2²⁶` and `r_j < p < 2²⁶`, a single product is `< 2⁵²`, and `acc + product < 2⁵² + 2²⁶ < 2⁵³`. That
keeps every intermediate exactly representable in a JavaScript `Number` (IEEE-754 binary64, 53-bit significand). An
implementation MUST assert this bound rather than assume it. Accumulating a whole row before reducing exceeds 2⁵³
and silently loses low bits — which would make the check unsound, not merely imprecise.

### 7.2 Why distinct primes, and the miss bound

Let `Δ = C − A·B`. With int8 inputs and n ≤ 2¹⁷, `|C_ij| ≤ n·2¹⁴ < 2³¹`, so `|Δ_ij| < 2³²`.

Any non-zero integer below `2⁵⁰` has **at most one** prime factor in `[2²⁵, 2²⁶)`, because two such primes multiply
to at least `(2²⁵)² = 2⁵⁰`. Since `|Δ_ij| < 2³² < 2⁵⁰`, this holds a fortiori.

So, for a cheating worker with `Δ ≠ 0`, and `t` **distinct** primes sampled without replacement:

- At most one prime in the whole range annihilates `Δ`. The chance that this particular prime is among the `t`
  sampled is at most `t/P`, where `P` is the number of primes in the range. The remaining `t−1` rounds must then
  pass by luck in `r`, each with probability at most `1/p < 2⁻²⁵`.
- Otherwise no sampled prime annihilates `Δ`, and all `t` rounds must pass by luck in `r`.

```
P[miss]  ≤  t·(1/P)·(2⁻²⁵)^(t−1)  +  (2⁻²⁵)^t
```

`P = π(2²⁶) − π(2²⁵) = 3,957,809 − 2,063,689 = 1,894,120`. These three counts are **computed by sieve**, not
quoted; the check is in `tests/verify.test.js`. The bound below uses the conservative `P ≥ 1.8×10⁶`, so every
figure in the table is slightly pessimistic against the real `P`.

| t | P[miss] | overhead ≈ 3t/n |
|---|---|---|
| 1 | ≤ 5.9×10⁻⁷ | 3/n |
| **2 (default)** | **≤ 3.4×10⁻¹⁴** | 6/n |
| 3 | ≤ 1.5×10⁻²¹ | 9/n |

**Primes MUST be sampled without replacement.** With replacement, the `t/P` term becomes the chance of drawing the
one bad prime *at least once*, and every repeat of it is correlated — repeating a prime adds no independent
evidence at all. Phase 3 measures this: the miss rate with repeats allowed is measurably higher, which is the
justification for the requirement rather than an appeal to intuition.

### 7.3 Primality testing

Candidate primes MUST be tested with deterministic Miller–Rabin. For values below 2⁶⁴ the witness set
`{2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37}` is sufficient and MUST be used; probabilistic testing with random
bases MUST NOT be substituted, because a false positive here is a silently unsound round.

---

## 8. Challenge derivation

All challenge randomness comes from **Philox4x32-10**, keyed by an HMAC over the commit.

```
seed    = HMAC-SHA256( server_key[key_id],
                       "gather/verify/v1/chal" || job_id || merkle_root || nonce )
```

- `"gather/verify/v1/chal"` is 21 ASCII bytes.
- `job_id` is its UTF-8 bytes.
- `merkle_root` is the **32 raw bytes**, not the hex text.
- `nonce` is **16 raw bytes**, generated by the verifier with a CSPRNG, fresh per job.

The 32-byte `seed` initialises Philox as follows (each u32 read **little-endian**):

| seed bytes | meaning |
|---|---|
| `[0, 16)` | counter base `c0, c1, c2, c3` |
| `[16, 24)` | key `k0, k1` |
| `[24, 32)` | **reserved; MUST be ignored** |

Philox4x32 takes a **two**-word key, not four. Stream position advances by incrementing `c0` (with carry into
`c1` on wrap) once per block; each block yields four u32 values, consumed in the order `c0, c1, c2, c3`.

### 8.0 Philox4x32-10, specified

An implementation MUST produce bit-identical output to this definition; the test vectors (§17) pin it.

Constants:

```
M0 = 0xD2511F53   M1 = 0xCD9E8D57
W0 = 0x9E3779B9   W1 = 0xBB67AE85
```

One round, given counter `(c0, c1, c2, c3)` and key `(k0, k1)`, all u32:

```
(hi0, lo0) = mulhilo32(M0, c0)
(hi1, lo1) = mulhilo32(M1, c2)

c0' = hi1 XOR c1 XOR k0
c1' = lo1
c2' = hi0 XOR c3 XOR k1
c3' = lo0
```

After each round the key is bumped: `k0 += W0`, `k1 += W1`, both mod 2³².

**Ten rounds** are applied. The key bump happens **after** rounds 1…9; whether it is applied after round 10 is
unobservable and implementations MAY skip it.

`mulhilo32(a, b)` is the full 64-bit product of two u32 values, returned as `(high 32 bits, low 32 bits)`.

**WGSL has no 64-bit integer type**, so the GPU implementation MUST build this from 16-bit limbs, and the result
MUST match the CPU exactly:

```
alo = a & 0xFFFF      ahi = a >> 16
blo = b & 0xFFFF      bhi = b >> 16

p0 = alo*blo          p1 = ahi*blo
p2 = alo*bhi          p3 = ahi*bhi

mid  = p1 + (p0 >> 16) + (p2 & 0xFFFF)
low  = (p0 & 0xFFFF) | ((mid & 0xFFFF) << 16)
high = p3 + (mid >> 16) + (p2 >> 16)
```

**`mid` cannot overflow 32 bits, and no carry handling is needed.** Its maximum is

```
max p1            = 65535 · 65535     = 4,294,836,225
max (p0 >> 16)                        =        65,534
max (p2 & 0xFFFF)                     =        65,535
                                        -------------
                                          4,294,967,294  =  2³² − 2
```

so `mid` always fits in a u32. This is worth stating because the natural assumption is that a 32×32 product's
middle term carries, and an implementation that adds speculative carry logic here will be wrong rather than merely
redundant. Each of `p0…p3` likewise fits in 32 bits unsigned, since each is a product of two 16-bit values.

In JavaScript each limb is a plain `Number` (all intermediates are well under 2⁵³, so `*` is exact); the result
words MUST be coerced with `>>> 0`, because JavaScript's bitwise operators yield signed 32-bit values. In WGSL the
same expressions work directly on `u32` with no special handling.

This definition reproduces the published Random123 `philox4x32-10` vectors for `ctr = key = 0`, for all-ones, and
for the digits-of-π case; those three are in the test vectors (§17).

Consumers:

- **Rademacher r** (`f32`, `f16in-f32acc`): take successive u32; `r_j = +1` if the low bit is 0, else `−1`.
- **Uniform r in [0, p)** (`int8in-int32acc`): rejection sampling. Let `lim = floor(2³² / p) · p`. Draw u32 values,
  discard any `≥ lim`, and take `value mod p`. Rejection sampling MUST be used; `u32 mod p` alone is biased and the
  bias is toward small residues, which an adversary can exploit.
- **Primes**: draw a u32, map it into `[2²⁵, 2²⁶)`, scan upward for the next prime, reject and redraw if it
  collides with a prime already chosen for this job (§7.2 distinctness).
- **Spot indices**: two u32 per spot, each reduced into `[0, n)` by the same rejection sampling.

Streams for different consumers MUST NOT overlap. The order above is the order of consumption and is normative.

### 8.1 Key rotation

`server_key` is a map from `key_id` to secret. The verifier picks the current `key_id` when issuing a challenge and
echoes it in the challenge message. Old keys remain valid **for verification only** for a documented window; a
verifier MUST NOT issue a *new* challenge under a retired key.

A verifier MUST fail closed on any mismatch: an unknown `key_id`, a `key_id` outside its validity window, or a
`nonce` that does not belong to the job in hand MUST be rejected with `key_unknown` or `nonce_mismatch`. Mixing a
nonce from one job with a key id from another MUST NOT verify.

---

## 9. Validation rules

### 9.1 General

A verifier MUST reject, not coerce:

- any `NaN` or `±Infinity` in A, B or C;
- `−0.0` where a magnitude comparison would treat it as equal to `+0.0` but a bitwise comparison would not — the
  verifier compares numerically and MUST normalise `−0.0` to `+0.0` before hashing so that two numerically equal
  results cannot produce different roots;
- a matrix whose byte length is not exactly `n·n·w`;
- `n` outside the mode's permitted range;
- an unknown `mode`, an unknown `proto`, an unknown `key_id`.

Out-of-range numeric parameters (`n`, `t`, `k`, `s`) MUST be **rejected**, not clamped. (This is called out because
the surrounding codebase's `num()` helper clamps, and clamping an out-of-range `n` into a valid one would silently
change the job.)

### 9.2 f16-exactness

A value `v` is f16-exact iff `f16round(v) === v`, where `f16round` is IEEE-754 binary16 rounding with
**round-half-to-even**, handling:

- **subnormals**: binary16 subnormals are multiples of `2⁻²⁴`; values below `2⁻²⁵` round to `±0`, and exactly
  `2⁻²⁵` rounds to `+0` under half-to-even (the even candidate);
- **overflow**: magnitudes above `65504 + 16` round to `±Infinity`, so such values are never f16-exact; `65504` is
  the largest finite binary16;
- **ties**: a value exactly halfway between two representable binary16 values rounds to the one with an even
  significand.

`int8in-int32acc` requires each input to be an integer in `[−128, 127]`; `−128` is permitted and MUST NOT be
rejected by a sign-magnitude implementation.

---

## 10. Streaming, spot checks and batches

### 10.1 Streaming

The verifier MUST verify in **O(n) memory**. Per round it precomputes `y = B·r` and `z = A·y` once, then consumes C
one row at a time, folding each row into the Merkle computation and into `w_i`.

A stream that ends early, or whose total byte count does not match, makes the job **rejected** with
`stream_aborted`. There is no partial acceptance. An aborted stream MUST NOT be retried in place against the same
challenge; the job is reassigned.

### 10.2 Spot checks

In addition to the rounds, the verifier recomputes `s` full entries `C_ij` directly from A and B (default `s = 8`,
indices from §8). This costs `s·n` multiply-adds and catches a different class of error from the row-sum checks —
notably a result that is correct in aggregate but wrong in a single place the random vector happens not to weight.

### 10.3 Batches

For a batch of jobs from one worker, the verifier MUST wait until **every** commit in the batch has arrived before
issuing the batch challenge. Checks are combined with independent random coefficients drawn from the same stream,
so a single bad job fails the batch. On failure the verifier bisects to find which.

Issuing any part of the batch challenge before all commits are in would let a worker choose later commits with
knowledge of earlier challenges.

---

## 11. Typed rejection reasons

A rejection MUST carry exactly one of:

`proto_unsupported`, `mode_unknown`, `n_out_of_range`, `param_out_of_range`, `not_f16_exact`,
`not_int8`, `nonfinite`, `length_mismatch`, `root_malformed`, `commit_exists`, `commit_missing`,
`root_mismatch`, `stream_aborted`, `round_failed`, `spot_failed`, `key_unknown`, `nonce_mismatch`,
`replay`, `deadline_missed`, `batch_failed`.

---

## 12. Sampling and incentives

Not every job is verified. A job is verified with probability

```
p  ≥  max(floor, s_gain / L_loss)
```

where `s_gain` is what a worker gains by cheating one job and `L_loss` is what it loses when caught — forfeited
unpaid work plus reputation. `floor` defaults to **0.05**.

A new worker starts at `p = 1` and decays toward the floor only after clean history. Decay MUST be a function of
verified-clean jobs, not of elapsed time, so that a worker cannot wait out its probation.

The policy is deliberately stated as an inequality: the floor protects against the case where the gain is unknown
or the loss is not yet credible (an identity with nothing staked).

---

## 13. Faults versus escalation

A failed check is a **fault** by default. Hardware is unreliable: heat, drivers and cosmic rays all produce wrong
answers from honest machines. On a fault the verifier MUST pause that device and re-run the job elsewhere.

Escalation requires a **pattern**, not an event. Signals include repeated failures across distinct jobs, failures
concentrated on jobs that look unsampled, and commit/upload mismatches (which cannot be a transient computation
error, because the worker hashed what it sent).

A worker MUST NOT be able to profit by deliberately triggering the gentler classification: the escalation signals
above are chosen so that a worker which always "faults" on the jobs it cheats still accumulates a pattern.

The UI never shows the word "fraud" (see the UI rules), and this document's user-facing language is "paused".

---

## 14. Audit log

Append-only and hash-chained. Each entry:

```
entry   = { prev_hash, time, worker_id, job_id, mode, params, result, key_id }
hash    = HMAC-SHA256( log_key, prev_hash || canonical_json(entry_without_hash) )
```

`verifyLog()` recomputes the chain and MUST detect any edit, deletion or reorder. Canonical JSON means keys sorted
and no insignificant whitespace, so the hash is reproducible.

---

## 15. Security considerations

- **Commit-then-challenge is the whole game.** Every other mechanism assumes it. A verifier that leaks any
  challenge value before recording the commit is unsound regardless of its parameters.
- **The float check is statistical.** It has a detection threshold, published in Phase 3. It does not provide a
  cryptographic soundness guarantee and must not be described as if it did.
- **Secret primes must stay secret.** A worker that learns `p` before committing can construct `Δ` divisible by it.
  This is why primes are derived from a keyed challenge and never transmitted before the commit.
- **Distinctness matters.** Repeating a prime adds no independent evidence; see §7.2.
- **Rejection sampling matters.** Biased `r` is exploitable; see §8.
- **Promote, do not duplicate, odd Merkle nodes.** See §5.5.
- **Domain separation** between leaf, node, root and challenge prefixes prevents cross-construction confusion.
- **Fail closed.** Unknown proto, unknown key, malformed length, non-finite value: reject. Never interpret
  best-effort.
- **The policy is an attack surface.** A worker that behaves until `p` decays and then cheats is the expected
  adversary, which is why the floor never reaches zero and decay tracks clean *jobs* rather than time.

---

## 16. Versioning

`proto` is a single integer. Protocol 1 is defined by this document.

- A change to any byte layout, any domain-separation string, the challenge derivation, the tree shape, or the
  meaning of an existing field **MUST** increment `proto`.
- Adding a new optional field that a conforming proto-1 implementation can ignore without changing its accept or
  reject decision **MAY** be done within proto 1.
- A receiver MUST reject an unknown `proto` rather than negotiating down.
- Test vectors are versioned with the protocol: `tests/vectors/verify-v1.json` is normative for proto 1.

---

## 17. Test vectors

`tests/vectors/verify-v1.json` is generated by a checked-in script and verified by the test suite. It contains:

- Philox4x32-10 outputs for stated counters and keys;
- `f16round` cases: ties, subnormals, overflow, `−0.0`;
- Merkle leaves, nodes and roots, including **odd node counts** and **n not a power of two**;
- challenge derivations for stated key, job_id, root and nonce;
- full accept and reject cases for every mode.

An independent implementation is expected to reproduce every vector byte-for-byte. Phase 8's Python reference is
written from this document alone and is required to do exactly that.
