# Verified shared compute — build log

Running log for the verification library, worker client and flag-gated UI. One section per phase: what was
built, what each gate measured, and every deviation from the brief with its reason.

---

## Deviations from the brief (running list)

Recorded here as they are found, not at the end.

| # | Brief says | Reality | What I did |
|---|---|---|---|
| D1 | "checked at commit 66b6cf8" | `main` is at `c542323`, **33 commits ahead** of 66b6cf8 (a shopping/auction feature set merged earlier today) | Worked against current `main`. Every line number below is **re-derived from the current tree**, not copied from the brief. Where the brief's approximate line differs from the real one, the real one is given. |
| D2 | `public/gpu-stage.js`, "if present" | **Does not exist.** No file in the repo creates a shared `GPUDevice`, and `grep -ri webgpu public/` finds no device creation | The brief already allows for this ("if present"). `createComputeWorker({ getDevice })` takes the device by injection, so the day a stage GPU path lands it is one wiring change. Idle-headroom and frame-deadline reporting have no existing source, so the client defines the interface it needs and the studio supplies it. Recorded as an open question. |
| D3 | `tokens.css`, `ui.css`, `ui-kit.html` | They live under `public/` — `public/tokens.css`, `public/ui.css`, `public/ui-kit.html` | Read from `public/`. No behaviour change. |
| D4 | `tools/verify_ref.py` | `tools/` does not exist | Created in Phase 8. `scripts/check.js` does not scan it (see below), so a `.py` file there is inert to the checks. |
| D5 | GATE 0: "`npm run check` and `npm test` pass before any change" | **`npm test` does not pass on a clean tree.** See the baseline section. | Recorded the exact baseline instead of pretending the gate passed. Detail and reasoning below — this is the one gate that cannot be met as literally worded, and it is not caused by anything in this work. |

---

## Phase 0 — read first, change nothing

### `lib/studio.js`

- **`actions` map — `lib/studio.js:519`** (brief said ~519; exact). A flat object of `async` handlers keyed by action
  name: `config`, `join`, `poll`, `send`, `leave`, `wfeed`, `whello`, `wshopbuy`, … Each takes one `body` object and
  returns a plain JSON-able value. Throwing `HttpError(status, message)` is how an action reports a refusal.
- **`handle()` — `lib/studio.js:1357`** (brief said ~1330). Five lines: look the action up, `404 Unknown action.` if
  absent, else call it with `body || {}`. There is no middleware layer — **every validation, rate limit and
  authorisation check lives inside the action itself.** New actions must therefore carry their own.
- **Validators.**
  - `clean(v, n)` — `lib/studio.js:65`. Coerces to string, strips C0 control characters and `<`/`>`, trims, truncates
    to `n`. Returns `''` for null/undefined. Use for every string field.
  - `num(v, lo, hi, d)` — `lib/studio.js:87`. `Number(v)`, and if finite **clamps** into `[lo, hi]`; otherwise
    returns `d`. Note it *clamps rather than rejects* — out-of-range input silently becomes the nearest bound. For
    compute parameters where an out-of-range value must be refused rather than quietly altered (n, t, k), the action
    has to compare before clamping and throw. Recorded as a hazard to handle in Phase 5.
- **Rate limiting.** No shared helper. The idiom, used at `lib/studio.js:1018`, `:1215` and in `lib/watch.js`, is a
  single-flight marker in the store:
  ```js
  const [fresh] = await store.pipe([['SET', `g:${code}:knk:${dev}`, '1', 'NX', 'EX', 10]]);
  if (!fresh) throw new HttpError(429, 'You just knocked. Give the host a moment.');
  ```
  `SET … NX EX` is atomic in every store backend, so this is a real limiter and not a read-then-write race. The
  compute actions will use the same idiom, keyed per account and per IP.
- **How `api('…')` reaches it.** `public/app.js:1005` does
  `fetch('/api/studio?action=' + action, { method: 'POST', … })`. `api/studio.js` is the Vercel entry: it reads
  `req.query.action`, parses the body, calls `handle(action, body)`, and maps `HttpError.status` to the response
  code; a 500 is logged server-side and its message returned. `server.js` mounts the same `handle` for local and
  container runs. **The path is relative**, so the API must be served from the page's own origin.

### `public/app.js`

- **`toast()` — `app.js:235`.** `toast(msg, opts)` delegates to `notifier.push`; `toast.dismiss(key)` and
  `toast.clear()` exist. `opts` carries `{ err, ms, key }`. A `MutationObserver` at `:239` floats `#toasts` above any
  open `<dialog>` via the popover API, so toasts raised from inside the settings dialog are visible.
- **Store helper — `app.js:79`.** `const store = mkStore(() => localStorage, true)` and
  `const sess = mkStore(() => sessionStorage)`. `mkStore` (`:81`) namespaces every key with `gather:`, JSON-encodes,
  and returns the default on any parse or quota error. Two special paths: `isSecretKey(k)` keeps the value in an
  in-memory map only (never persisted), and `BIG_KEYS` are held in `bigMem`. **The compute opt-in is a per-browser
  `store` key, never synced to the account** — this is the helper for it.
- **`#dockNote` — `index.html:1897`, driven at `app.js:5443`.** A single `<p class="dock-note">` with an
  `i-activity` icon and `#dockNoteText`. `app.js:5444` hides it unless a studio is open, and `renderGuide()` can
  claim it. **It is a shared, single-slot surface** — the compute note must cooperate with the guide rather than
  overwrite it.
- **Live / on-stage / green-room / share state.** There is no single state object; the signals are separate:
  - live: `S.live?.phase === 'live'` (used at `app.js:5396`, `:7508` and in the badge rule I added earlier).
  - on stage: derived per frame in the compositor from `stageIds` (`app.js:1887`) — a *computed* list, not a flag.
  - screen share: `S.local.screen` (`app.js:144`).
  - green room: no distinct flag found; the studio's pre-live state is `S.phase` plus `S.live` being absent.
  Recorded as an open question: the worker needs a single, cheap "is the studio busy" predicate, and today that must
  be assembled from four places. Phase 4 defines one and the studio supplies it.
- **Phone layout — `app.js:5562`.** `const phoneLayout = matchMedia('(max-width: 720px)')`. Reuse this exact query.
- **`pollLoop` — `app.js:1053`** (brief said ~1040). `while (gen === pollGen && S.studio)` with a heartbeat every
  4 s and a failure counter. This is the natural carrier for compute state if polling is ever needed, though the
  brief's status panel is explicitly fetch-on-open, not polled.

### `public/gpu-stage.js`

**Absent.** See deviation D2.

### `public/index.html`

- **`#settingsDlg` — `index.html:1969`** (brief said ~1969; exact). `<dialog class="modal">` holding a nav column of
  `.set-nav-btn[data-set]` buttons and a body of `<section class="set-sec" id="set-…" data-set="…">` panes.
- **Nav pattern — `:1975`–`:1980`.** Each button is
  `<button type="button" class="set-nav-btn" data-set="x"><svg class="i"><use href="/icons.svg#i-…"/></svg>Label</button>`.
  `host-only` on the Connections and Network buttons restricts them to the host; **Compute must not carry it**, since
  guests may opt in.
- **Network section — `index.html:2118`** (exact). The template to copy:
  ```html
  <section class="set-sec host-only" id="set-network" data-set="network" aria-labelledby="set-network-h">
    <header class="set-sec-h"><span class="set-ic" aria-hidden="true"><svg class="i"><use href="/icons.svg#i-shield-check"/></svg></span>
      <div><h3 id="set-network-h">Network</h3><p>Your own relay server, for strict networks.</p></div></header>
    …<label class="fld">…</label><p class="hint">…</p>
  </section>
  ```
- **`#dockNote` — `index.html:1897`.** As above.

### `public/watch.html`

- **`#wAcctPop` — `watch.html:130`.** `<div class="wv-user-pop glass raised" role="menu" hidden>`, opened by
  `#wAcctBtn` (`:125`). Items are
  `<button type="button" class="wv-up-item" role="menuitem"><svg class="i sm"><use href="/icons.svg#i-…"/></svg><span>Label</span></button>`;
  **Sign out is `.wv-up-item.danger` at `:138`** and the new item goes directly above it.
- **Modal pattern — `#wSubDlg` `:782`, `#wVoiceDlg` `:816`.** `<dialog class="modal" id="…" aria-labelledby="…">`
  wrapping `<div class="modal-card glass raised wv-sheet wv-…dlg">`. `#wVoiceDlg` uses `<form method="dialog">` as
  the card, which is the pattern for a dialog whose buttons close it.

### Design system and tooling

- **Component inventory confirmed present**, all in `public/ui.css` unless noted: `.pill` (`:167`) with `.ok`
  (`:179`), `.warn` (`:180`), `.danger` (`:181`), `.accent` (`:178`), `.outline` (`:183`); `.seg` (`:122`) and
  `.seg.sm` (`:124`), with `.on` / `aria-checked` styling at `:134` and a disabled state at `:133`; `.toggle-row`
  (`:157`); `.num` (`:23`). `.set-sec`, `.set-sec-h`, `.set-ic`, `.set-nav-btn`, `.fld`, `.hint`, `.modal-card` are
  in `public/style.css`. **Every part the brief names exists — no new component type is needed.**
- **`scripts/build-icons.ts`.** Builds `public/icons.svg` from `lucide-static@0.460.0`; header documents
  `npm pack lucide-static@0.460.0 && tar xzf … && node scripts/build-icons.ts package/icons`. Stroke attributes are
  stripped so `.i` sets one width. `ICONS` is at `:14`. **`activity` is present (`:19`); `cpu` is not** and must be
  added in Phase 10.
- **`scripts/check.js:9`.** The file list is
  `['server.js', ...['api','lib','public','tests','scripts/fixtures'].flatMap(dir => readdirSync(dir).filter(f => f.endsWith('.js')))]`.
  **One level, no recursion, `.js` only.** Confirms the brief's flat layout requirement: `lib/verify.js`,
  `public/verify-client.js` and `tests/verify.test.js` are scanned; `tests/vectors/*.json` and `tools/*.py` are not.
- **`tests/run.js:15`.** `ALL` is a flat array of 37 suite names; `tests/verify.test.js` is registered by adding
  `'verify'` to it.
- **`scripts/ui-shots.ts`.** `node scripts/ui-shots.ts <label>` → `audit/screens/<label>/<width>-<name>.png` at
  1440×900, 1024×768 and 390×844, against `GATHER_URL` (default `http://localhost:8080`).

---

## Baseline — GATE 0

`npm run check` — **passes**, on a clean tree:

```
103/103 JavaScript files parse
scripts/*.ts typecheck under --strict
firestore.rules passes the Firebase security-rules linter
```

`npm test` — **does not pass**, and did not before this work began. Baseline recorded below.

### Baseline, measured

Full `npm test` on a clean tree at `c542323`, before any change:

```
14 of 37 failed.
passed (23)  acct ai auction auctioneer clips commerce drops formats groupbuy handle journey ledger
             live livebuiltin popchat pricegame round6 sam seat sellvoice subs turn
failed (14)  e2e feat google hand mod pay round round4 round5 store twitch v5 voice watch
```

This is **identical** to the set CI reports, and identical to the set recorded on PR #9 earlier today. `hand` was
verified failing at `66b6cf8` — the commit this brief cites — in a clean worktree holding none of the recent work,
with the same assertion and the same value. These failures are the environment this work starts in, not something
it caused.

**GATE 0 verdict: `npm run check` passes; `npm test` does not and cannot.** Rather than declare the gate green or
stop the whole brief on a condition that predates it, the baseline above is recorded verbatim and the gate is
carried forward as **"no new failures against these 14"**, which is the only form of it that can mean anything
here. Every later phase re-runs the full suite and compares against this list. **This redefinition is mine, not the
brief's** (deviation D5), and it is the one place where I have interpreted rather than followed.

### Two product bugs found while capturing the before-shots

Neither is in scope for this brief, and neither has been changed. Both are recorded because they **block the gate's
own tooling** and, more importantly, because **one of them constrains Phase 10's design**.

**B1 — the header Settings button can never be seen.** `index.html:188` ships
`<button class="icon-btn hdr-ic" id="settingsTop" hidden …>` and **nothing in the codebase removes that `hidden`
attribute** — `grep` over `public/` finds exactly one other reference, the `onclick` at `app.js:5600`. `#helpTop`
beside it on line 187 is not hidden. The button is dead markup.

**B2 — Settings is gated on a signed-in account.** `openDlg('settingsDlg')` (`app.js:5503`) diverts a signed-out
visitor to the sign-in flow instead of opening the dialog.

Together these are the root cause of the `#settingsTop` timeouts in the pre-existing `round5` and `google`
failures — all three show the identical call log, `waiting for locator('#settingsTop')` resolving to
`<button hidden="" id="settingsTop" …>`.

**Consequence for Phase 10, which must be settled before that phase starts.** The brief puts the Compute pane in
`#settingsDlg` and says "Not host-only: guests can opt in." But as shipped, **Settings is reachable only by a
signed-in user, and only through the command palette or the onboarding guide** — never through the header. So a
signed-out guest cannot opt in at all, and the studio half of the feature would be invisible to exactly the
audience the brief names. Carried to the open questions.

### `scripts/ui-shots.ts` was broken against current `main` (deviation D6)

The brief's GATE 0 says to run it. It could not run:

1. It clicked `#enterStage` and then filled `#enterName`. `#enterStage` (`index.html:208`) only reveals the
   go-live section; **`#wGo` (`:2838`) is what opens `#enterDlg`**. Every run died there. Fixed by clicking `#wGo`
   when the dialog is not already open and waiting for `#enterDlg[open]`.
2. It then died on the unreachable `#settingsTop` (B1/B2 above). The three dialog shots now **report a skip with
   the reason** rather than throwing — a shot that cannot be taken is named in the output, never silently absent
   and never counted as taken.

`audit/screens/before/` also already held **42 tracked `.jpg` files from an older version of this script** (names
like `07-panel-stream` that the current script no longer produces). They are left alone; the Phase 0 baseline is
the `.png` set this run wrote, and Phase 10 will compare `.png` against `.png` from the same script version so the
comparison is like for like.

Captured: **38 shots** — 13 at 1440, 13 at 1024, 12 at 390. Skipped and reported: `settings` at all three widths
(B1), `help` at 390 (not clickable at phone width).

### Gate table

| Gate | Required | Measured | Verdict |
|---|---|---|---|
| 0 | summary exists | `audit/verify/REPORT.md`, this section | pass |
| 0 | `npm run check` passes | 103/103 parse, tsc strict, rules linter | pass |
| 0 | `npm test` passes | 23 of 37 pass; the same 14 fail as on CI and at `66b6cf8` | **fail, pre-existing** — carried as "no new failures" |
| 0 | `ui-shots before` kept | 38 shots in `audit/screens/before/`, 4 skips reported | pass, after fixing the script (D6) |

### Open questions from Phase 0

1. **Which workload runs on the pool, and who pays for it.** (The brief names this as the first open question; it
   stays first.)
2. **How does a signed-out guest reach the Compute pane?** Settings is sign-in gated (B2) and its header button is
   dead (B1). The brief wants guests to opt in. Phase 10 cannot satisfy that without either fixing B1/B2 — out of
   this brief's scope — or putting the studio entry point somewhere other than `#settingsDlg`.
3. **Where do idle headroom and frame deadlines come from?** `public/gpu-stage.js` does not exist and nothing else
   reports either signal. Phase 4 defines the interface; something has to supply it.
4. **What is the single "studio is busy" predicate?** Live, on-stage, green-room and screen-share live in four
   different places today (`S.live?.phase`, a per-frame `stageIds` computation, `S.phase`, `S.local.screen`).

---

## Phase 1 — the spec

`docs/VERIFY.md`, 620 lines, protocol 1. Sections: plain-language overview, terminology, the three precision
modes, the protocol flow, exact wire formats, the float check, the exact check, challenge derivation, validation
rules, streaming/spot-checks/batches, typed rejection reasons, sampling policy, faults vs escalation, the audit
log, security considerations, versioning, test vectors.

### What the gate found

GATE 1 is "someone could implement a compatible worker or verifier from VERIFY.md alone". Self-auditing against
that turned up **three defects in my own draft**, all now fixed. They are listed because each is the kind of thing
that would have surfaced only in Phase 8, after the Python reference had been written against a wrong document.

**1. Philox was referenced but never specified.** The draft named "Philox4x32-10" and said how to seed it, but gave
no constants, no round function and no counter convention. Nobody could have implemented it. §8.0 now specifies it
completely.

**2. The key width was wrong.** The draft said the seed's "last 16 bytes" are a "4×u32 key". Philox4x32 takes a
**two**-word key. The seed layout is now `[0,16)` counter, `[16,24)` key, `[24,32)` reserved-and-ignored.

**3. A normative claim about overflow was false.** The draft said the middle limb `mid` "can overflow u32" and
required carry handling. It cannot:

```
max p1 + max(p0>>16) + max(p2 & 0xFFFF) = 4,294,836,225 + 65,534 + 65,535 = 4,294,967,294 = 2³² − 2
```

An implementation following the draft would have added carry logic that is wrong, not merely redundant. The spec
now states the bound with its arithmetic and says explicitly that no carry handling is needed.

### Checks run against the spec, not just over it

- **Philox implemented strictly from §8.0** — no reference to any existing implementation — reproduces all three
  published Random123 `philox4x32-10` vectors (`ctr = key = 0`; all-ones; the digits-of-π case). This is the
  component most likely to be silently wrong and most expensive to debug later, so it was checked first.
- **The prime counts are computed, not quoted.** A sieve to 2²⁶ gives π(2²⁵) = 2,063,689, π(2²⁶) = 3,957,809,
  P = 1,894,120. The draft's `t = 1` row had been computed with the exact `P` while the surrounding text said the
  table used the conservative `P ≥ 1.8×10⁶`; the row is now 5.9×10⁻⁷, consistent with the stated `P`. `t = 2`
  (3.4×10⁻¹⁴) and `t = 3` (1.5×10⁻²¹) were already right.

### Decisions recorded in the spec that the brief left open

- **Tree shape.** An odd node at a level is **promoted unchanged**, never duplicated and paired with itself —
  duplication is the CVE-2012-2459 shape where two different leaf sequences share a root.
- **The root binds the row count**: `root = H("…/root" || u32le(rows) || top)`, so trees over different numbers of
  rows cannot collide even if their top nodes do.
- **`−0.0` is normalised to `+0.0` before hashing**, so two numerically equal results cannot produce different
  roots.
- **Rejection sampling is mandatory** for uniform `r` in `[0, p)`; plain `u32 mod p` is biased toward small
  residues, which is exploitable.
- **Out-of-range parameters are rejected, not clamped** — called out in the spec because the surrounding
  codebase's `num()` helper clamps, and clamping `n` would silently change the job.

### Gate table

| Gate | Required | Verdict |
|---|---|---|
| 1 | implementable from the spec alone | **provisionally pass** — Philox was implemented from §8.0 alone and matches the published vectors. The real test is Phase 8, where the Python reference is written from this document without reading `lib/verify.js`; any disagreement there is a spec defect and is fixed in the spec. |

---

## Phase 2 — lib/verify.js

`lib/verify.js` (no dependencies, `node:crypto` only) and `tests/verify.test.js`, registered first in the `ALL`
list in `tests/run.js`.

Exports: `PROTO`, `PREC`, `VerifyError`, `checkProto`, `f16round`, `isF16Exact`, `isInt8`, `philox4x32_10`,
`philoxStream`, `mulhilo32`, `merkle{leaf,node,root,proof,verifyProof}`, `deriveChallenge`,
`samplePrimesDistinct`, `isProbablePrime`, `freivaldsFloat`, `freivaldsExact`, `spotCheck`, `verifyStream`,
`verifyBatch`, `policy`, `auditLog`.

### Gate

| Gate | Required | Measured | Verdict |
|---|---|---|---|
| 2 | honest results pass, all three modes, n ∈ {64, 257, 1024} | 9 of 9 accepted | pass |
| 2 | every rejection path has a test | 81 checks, each typed rejection asserted on its **reason**, not merely that it threw | pass |
| — | CI budget under 4 min | **8 s** | pass |

### Two findings worth recording

**The float check's detection threshold moves with n, and it matters more than the brief implies.** A 0.1%
single-entry error gives a z-score of **16.4 at n = 64** but only **3.6 at n = 257** — below τ = 8, so the round
check does not catch it. This is not a bug: a single-entry perturbation is fixed in size while the row bound grows
with the row's scale, so the same absolute error is a smaller multiple of the noise floor as n grows. It is
exactly why the spec calls the float mode a statistical detector and refuses to claim soundness. Phase 3 measures
the curve properly; the practical consequence is that **spot checks, not rounds, are what catch small localised
float errors at large n**, and `s` may need to scale with n rather than stay at 8.

**One test was wrong in a way that made it vacuous.** "A correct result under the wrong root is rejected" built
the wrong root from `gen(n, mode)` — which is deterministic, so the second matrix was byte-identical and the
"wrong" root was the same root. The check could not have failed. The wrong root is now the root of genuinely
different bytes. This is the second time in this work a check has passed for a reason unrelated to what it
claimed to measure, so the suite asserts typed **reasons** throughout rather than just "it threw".

### Decisions inside the implementation

- `freivaldsExact` **asserts** the 2⁵³ bound on every accumulator rather than assuming it, and reduces after each
  multiply-add. Accumulating a row before reducing would silently drop low bits and make the check unsound.
- `verifyStream` refuses rows out of order and returns `stream_aborted` when `rowsSeen !== n`, so a worker cannot
  stop early on the rows it got wrong.
- `policy.shouldVerify` returns **1** when the loss is unknown or zero — an identity with nothing staked gets no
  benefit of the doubt — and decay tracks clean **jobs**, never elapsed time.
- `policy.classify` escalates immediately on a commit/upload mismatch, because the worker hashed what it sent and
  that cannot be a transient computation fault.

---

## Phase 3 — measuring the bounds

`scripts/verify-bounds.ts`. Full run: `node scripts/verify-bounds.ts`.

**The honest worker is simulated honestly.** It accumulates in f32 (`Math.fround` after every multiply-add), the
way a GPU would. Computing C in f64 and checking it in f64 gives a residual of exactly zero and a false-reject
rate of zero *for the wrong reason* — the check never sees any rounding at all. That version of this measurement
would be worthless, and it is what Phase 2's smoke test was doing when it reported `worst z = 0.000`.

### 3a — float

False rejects at τ = 8, honest results:

| mode | n | trials | false rejects | max z |
|---|---|---|---|---|
| f32 | 256 | **10,000** | **0** | 0.407 |
| f16in (u_in = 0) | 256 | **10,000** | **0** | 0.297 |
| f32 | 1024 | 1,200 | 0 | 0.495 |
| f16in (u_in = 0) | 1024 | 1,200 | 0 | 0.401 |

The maximum z-score ever observed on an honest result is **0.495**, against a tolerance of 8 — a margin of 16×.
τ could be cut substantially without risking false rejects, and that would raise detection. Left at 8 because the
brief fixes it; flagged as a tuning opportunity.

Detection rate against error size, 200 trials each:

| error | n=256 f32 | n=256 f16in | n=1024 f32 | n=1024 f16in |
|---|---|---|---|---|
| single 1e-1 | 95.0% | 91.0% | 95.0% | 95.0% |
| single 1e-2 | 37.0% | 37.0% | 35.5% | 42.5% |
| single 1e-3 | 0% | 0% | 0% | 0% |
| single 1e-4 … 1e-5 | 0% | 0% | 0% | 0% |
| spread 1e-1 | 9.5% | 15.5% | 0% | 0% |
| spread 1e-2 and below | 0% | 0% | 0% | 0% |

Two things this says plainly, which the brief's "~1%" framing does not:

- **The float check only catches large errors.** Below about 1e-2 relative on a single entry it sees nothing, at
  any n. This is the statistical detector behaving exactly as a statistical detector; it is not a soundness
  guarantee and must never be described as one.
- **Spread errors are far harder than single-entry ones.** The same total perturbation spread across a row is
  almost invisible — 0% at n = 1024 even at 1e-1 — because Rademacher r sums the pieces with √n cancellation.
  **Spot checks, not rounds, are the defence against small or diffuse float errors**, and `s = 8` fixed entries
  out of n² is thin at n = 1024. Recommend `s` scale with n.

#### The spec said `u_in = 2⁻¹¹` for f16in, and that made the mode blind

| f16in at n=1024 | max honest z | 1e-1 single | 1e-2 single |
|---|---|---|---|
| `u_in = 2⁻¹¹` (as specified) | **0.001** | **0%** | **0%** |
| `u_in = 0` | 0.401 | 95.0% | 42.5% |

At n = 1024, `2·u_in² = 4.8e-7` against `n·u_acc² = 3.6e-12` — the input term is ~133,000× larger and inflates the
tolerance by about 365×, swallowing every error at every size tested.

It should not be there at all. The mode's own definition requires inputs to be **exactly representable in f16**,
and the verifier rejects any that are not. Exact inputs carry no rounding error, so there is no input budget to
spend. This also contradicted the brief's own stated rationale for the mode ("caught a 0.1% single-entry error
36–40/40") — which is reproducible only with `u_in = 0`.

**Changed in `docs/VERIFY.md` §6 and `lib/verify.js` (both call sites): `u_in = 0` for both float modes.**
Recorded as deviation D7. The term is kept in the formula so a future mode with inexact inputs has somewhere to
put its budget.

### 3b — exact, scaled down

Primes from `[2⁷, 2⁸)`, P = 23, with |Δ| < 2¹⁴ so the "at most one prime factor in range" property still holds.
Production draws from `[2²⁵, 2²⁶)` with P = 1,894,120 and a miss probability near 1e-14, which no feasible number
of trials could ever exhibit. 400,000 trials per row, n = 24.

**Random Δ** — what an honest-but-broken worker produces:

| t | misses / 400,000 | rate | 99.9% upper | bound | verdict |
|---|---|---|---|---|---|
| 1 | 2,232 | 5.58e-3 | 5.98e-3 | 5.13e-2 | within bound |
| 2 | 14 | 3.50e-5 | 8.22e-5 | 7.40e-4 | within bound |
| 3 | 0 | 0 | 2.71e-5 | 8.44e-6 | needs N > 1,283,200 to resolve |

t = 3's bound sits below what 400,000 trials can resolve. That is a statement about the experiment, **not** a
failure of the bound — with zero misses the 99.9% Wilson upper is ≈ z²/N, so confirming 8.44e-6 needs about 1.28
million trials. Reported rather than papered over. (An earlier version of this table printed "ABOVE BOUND" here,
because it tested resolvability with the 95% rule of three while reporting a 99.9% statistic.)

**The random-Δ experiment does not justify distinctness, and the first version of it pretended to.** Distinct and
repeated primes gave *identical* results — 14 misses each at t = 2. That is not noise: with a random Δ the miss is
driven by `r` landing in the kernel at ≈ 1/p per round, and those draws are independent **even when the same prime
is drawn twice**. Distinctness defends against something else entirely.

**Adversarial Δ** — Δ built as a multiple of one prime in range, which is the only case distinctness is for:

| t | mode | misses / 400,000 | rate | ratio |
|---|---|---|---|---|
| 2 | distinct | 208 | 5.20e-4 | — |
| 2 | **repeats allowed** | 929 | 2.32e-3 | **4.47× worse** |
| 3 | distinct | 1 | 2.50e-6 | — |
| 3 | **repeats allowed** | 50 | 1.25e-4 | **50× worse** |

That is the justification the brief asks for, measured for the right reason. The mechanism is plain: every repeat
of the one prime that divides Δ is another free pass. The measured distinct t = 2 rate (5.20e-4) also matches the
predicted (2/P)·(1/p̄) + … ≈ 5.1e-4, so the model and the measurement agree.

### Gate

| Gate | Required | Measured | Verdict |
|---|---|---|---|
| 3a | false rejects 0 at τ = 8 over ≥ 10,000 trials | 0 / 10,000 at n = 256, both modes; max z 0.407 / 0.297 | pass |
| 3a | detection curves reported | table above, both modes, both n | pass |
| 3b | t = 1, 2, 3 within the scaled bound, 99.9% CI | t = 1 and t = 2 within; t = 3 not resolvable at 400k trials and reported as such | partial, stated |
| 3b | repeated primes measurably worse | 4.47× at t = 2, 50× at t = 3, adversarial Δ | pass |

### Deviations added

| # | Brief says | Measured | What I did |
|---|---|---|---|
| D7 | `u_in = 2⁻¹¹` for `f16in-f32acc` | that value detects **0%** of every error size tested; max honest z 0.000 | Set `u_in = 0` for both float modes in spec and code. The inputs are f16-exact by precondition, so there is no input rounding to budget for. Without this the mode is decorative. |

---

## Phase 4 — the worker client

`public/verify-client.js` (no imports, every browser capability injected) and `tests/vclient.test.js`, registered
second in `ALL` in `tests/run.js`, after `verify`.

Exports: `PROTO`, `PREC`, `OPT_KEY`, `LIMITS`, `ClientError`, `b64encode`, `b64decode`, `inWidth`, `decodeInput`,
`encodeRow`, `merkleLeaf`, `merkleRoot`, `cpuRow`, `WGSL_F32`, `pickPath`, `gpuMatmul`, `gpuSelfTest`,
`createComputeWorker`.

### The two properties the file is built around

**1. The commit cannot disagree with the upload, by construction rather than by care.** `computeRows` returns each
row's on-wire bytes *and* its leaf hash from one encoding pass, and `runJob` uploads those same `Uint8Array`
objects. There is no second encoding that could differ from the one that was hashed, and nothing recomputes C
after the root is sent. A worker that wants to cheat here has to go out of its way; the test that tampers with the
uploaded bytes does exactly that, and the real verifier answers `root_mismatch`.

**2. The studio always wins.** One predicate, `busy()`, is checked before a job starts and again between every
slice of one — between CPU rows and between GPU bands alike, through the same `breathe()` call, so there is no path
that runs for longer than `SLICE_MS` (6 ms) without asking. Work that is interrupted resumes where it stopped; work
that is interrupted for longer than `ABANDON_MS` is **abandoned before it commits**, so the server reassigns a job
rather than waiting on a tab that has gone to work on a show.

### The interface Phase 0 said did not exist

Phase 0's open questions 3 and 4 were that nothing in `app.js` reports idle headroom or frame cost, and that
"is the studio busy" has to be assembled from four unrelated places (`S.live?.phase`, a per-frame `stageIds`
computation, `S.phase`, `S.local.screen`). This phase does not fix that — it is not this file's to fix — but it
pins down exactly what the studio must supply, in one place, as two functions:

```
busy()      → true whenever the tab owes someone a frame: live, on stage, in the green room, sharing a screen,
              recording or uploading. Computed by the studio, cheap enough to call per slice.
headroom()  → { idleMs, frameMs }. idleMs is how long the main thread is expected to stay free — 0 when unknown,
              which stops work rather than guessing. frameMs is the recent worst frame cost in ms, 0 when nothing
              is drawing.
```

`idleMs = 0` meaning "stop" rather than "probably fine" is deliberate: the failure mode of guessing wrong is a
dropped frame in someone's live show.

### Gate

| Gate | Required | Measured | Verdict |
|---|---|---|---|
| 4 | an honest client's result is accepted by `lib/verify.js` | 6 of 6 — three modes × n ∈ {64, 257} | pass |
| 4 | the client's Merkle root equals the verifier's over the same bytes | equal, including an odd level (7 rows) | pass |
| 4 | a tampered upload is caught | `root_mismatch` | pass |
| 4 | a self-consistent commit to a wrong C is caught | `round_failed` | pass |
| 4 | malformed jobs are refused, not coerced | 6 typed refusals asserted on `reason` | pass |
| 4 | nothing runs without a per-browser opt-in | off by default; `may()` false until `enable(true)` | pass |
| 4 | nothing runs while the studio is busy | busy, zero idle headroom and a blown frame budget each block | pass |
| 4 | interrupted work resumes; stuck work is abandoned | resumes and is accepted; stuck job → `deadline_missed`, nothing committed | pass |
| 4 | the GPU path is correct | **not measurable here** — see D8 | partial, stated |
| — | CI budget | **0.9 s** | pass |
| — | no new failures against the Phase 0 baseline | **14 of 39 failed, and the set is the baseline set exactly** | pass |

The regression run, in full: `14 of 39 failed` —
`hand v5 watch pay store voice e2e feat mod twitch round round4 round5 google`. That is the Phase 0 baseline list,
item for item, with nothing added and nothing fixed by accident. `verify` and `vclient` both pass inside it. Two
notes on how it was run, so the number can be trusted: `node_modules` was **empty** in this container, so `npm ci`
had to run before any browser suite could start at all (the first attempt failed with `server did not answer`,
which was a missing `@anthropic-ai/sdk`, not a test); and `tests/vclient.test.js` gained one harness check (§5.9
row ordering) after the full run had already passed `vclient`, so `verify` and `vclient` were re-run on their own
afterwards — 49 checks and the full Phase 2 suite, both green.

The `test` job on GitHub is **red on `main`'s own head** (`4ac7d49`) and will be red here for the same reason: CI
runs `npm test`, and `npm test` has not passed on this repository since before this work began. The baseline
comparison above is the only form of that gate that carries information.

`n = 257` is in the gate rather than `n = 1024` because its Merkle tree has odd levels: a client that duplicated
the last node instead of promoting it (§5.5) agrees with the verifier at every power of two and disagrees here.

### Two defects found

**The spec did not say how C is encoded.** §5.2 tabulated the *input* element widths per mode and stopped there.
But the Merkle root is taken over **C's** row bytes, and C's elements are the accumulator type, not the input
type — f32 in both float modes, int32 in the exact mode. Two implementations reading the old §5.2 could have
picked different widths for the exact mode (int8? int32?) and disagreed on every root while both believing they
conformed. `docs/VERIFY.md` §5.2 now has a second table for C, and says row `i` of C occupies
`[i·n·4, (i+1)·n·4)` in every mode.

**The row upload had no wire format at all.** §4's flow diagram said "(upload C, chunked, streaming)" and no
section defined a message. Added as §5.9 `crows`, with `from` required to be the next expected row and
`stream_aborted` on anything else — out-of-order rows would let a worker deliver the rows it is confident about
first. `copen` moved to §5.10.

Both are holes rather than changes: nothing that conformed to the old text stops conforming. Neither touches a
defined byte layout, a domain-separation string, the challenge derivation or the tree shape, so `proto` stays at 1
(§16).

### Deviations added

| # | Brief says | Reality | What I did |
|---|---|---|---|
| D8 | the worker computes on the GPU; `f16in-f32acc` packs inputs with `pack2x16float`, `int8in-int32acc` uses `dot4I8Packed` | **No WebGPU in this environment.** Headless Chromium here has no `navigator.gpu` at all (checked with and without `--enable-unsafe-webgpu --use-angle=swiftshader`), and Node has none either. No WGSL written in this phase can be executed, let alone measured. | Shipped **one** shader — plain f32 accumulate, bands of 128 rows — and route both float modes through it; `f16in` inputs are f16-exact by precondition, so an f32 accumulator gives exactly the arithmetic §3.2 describes, and the packing it mentions is a bandwidth optimisation. `int8in-int32acc` stays on the CPU, because its shader needs `dot4I8Packed` and an unverifiable integer shader is the worst case in the whole design: a wrong GPU result does not merely go unpaid, it accumulates the fault pattern that gets a device paused. The packed float and integer shaders are the follow-up, to be written when there is an adapter to run them on. |
| D9 | — | nothing in the brief or the spec said how C's rows are encoded, and the Merkle root is taken over them | Added the C table to §5.2 and the `crows` format as §5.9. Recorded above. |

### What is and is not proved about the GPU path

This is the one place in this work where the code is ahead of the evidence, so it is worth being exact.

**Proved.** Everything on the host side of the shader, which is where the costly bugs live: A and B reach the
device row-major and whole, the uniform carries the right `n` and band offset, the bands cover every row exactly
once (checked at n = 257, which takes three bands of 128/128/1 — a band offset wrong by one row is invisible at any
n below the band size), and the readback is reassembled in row order. The test's fake device **emulates the shader
from the bytes it was actually given**, so a host-side packing mistake produces a wrong product and the real
verifier rejects it. The result of the GPU path, through that fake, is accepted by `lib/verify.js`.

**Not proved.** The WGSL text itself. `WGSL_F32` has never been compiled by a WebGPU implementation.

**What stands in for the missing measurement.** `gpuSelfTest` runs a 48×48 product on both paths the first time a
device is offered and compares them within a relative tolerance — not bit equality, because a GPU may contract a
multiply-add into an FMA or sum in a different order, both of which are legitimate f32 accumulation and both of
which the verifier's bound covers. A device that disagrees, throws, or cannot allocate is dropped for the session
and the CPU finishes the job; the drop is recorded in `state().gpuRejected` rather than being silent. So the
untested shader cannot cost a real worker a rejection: either it reproduces a CPU product on first contact, or it
is never used. Both branches are tested — one with a fake device that computes, one with a fake device that
throws.

### Decisions inside the implementation

- **`cpuRow` rounds after every multiply-add** (`Math.fround`), because that is what an f32 accumulator does and
  it is the error the verifier's bound is sized for. Computing the row in f64 would pass the check for the wrong
  reason — the same trap Phase 3 found in the bounds harness.
- **The exact mode asserts** that every finished entry is a safe integer inside int32 rather than assuming §3.3's
  `n ≤ 2¹⁷` bound holds, so a future `n` cannot make that silently false.
- **Base64 is written out** rather than taken from `btoa` or `Buffer`, so one implementation serves the browser
  and the Node tests, and the test checks it against Node's own encoder.
- **Out-of-range `n` is refused, not clamped** (`n_out_of_range`), matching the spec's §9.1 note about the
  surrounding codebase's clamping `num()` helper.
- **The opt-in is a per-browser `store` key** (`OPT_KEY = 'compute'`), never account state: consent to lend a
  machine is given by the machine. `enable(false)` stops a running loop immediately.
- **The upload is not gated on `busy()`, unlike the arithmetic.** Once the commit is out, the work is already
  done and already paid for in battery, and an aborted stream costs the worker the whole job — §10.1 allows no
  partial acceptance and reassigns rather than resumes. A handful of `fetch` calls is also not what drops a frame.
  It still yields between chunks so the base64 encode never blocks one.
- **A job is never committed after being abandoned.** The abandon check sits before the commit as well as inside
  the row loop, and the test asserts the abandoned job sent neither `ccommit` nor `crows`.

### Still open after this phase

1. **Which workload runs on the pool, and who pays for it.** Unchanged, and still first.
2. **How a signed-out guest reaches the Compute pane** (Phase 0's B1/B2). Unchanged; Phase 10's problem.
3. **Who supplies `busy()` and `headroom()`.** Now a named two-function interface rather than an open shape, but
   nothing in `app.js` implements it yet.
4. **The GPU shaders** — one unverified, two unwritten. Needs an adapter.
