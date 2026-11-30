# Live shopping, round 1 — report

Screens and measurements: `audit/shop-1/before/` and `audit/shop-1/after/`, at 1440 / 1024 / 390.
Regenerate with a server on :8080 and `node scripts/shop-shots.ts before|after`.

The harness is new. `scripts/ui-shots.ts` only drives the **studio** and has no auction state, so it could not
show the bar this work is about. `scripts/shop-shots.ts` starts a studio, opens an auction, has a throwaway
viewer take the lead (so the measured viewers render the non-leading state, which is the only one with bid
buttons), then measures and screenshots the watch page at each width. It writes `measure.json` beside the PNGs:
every child box of `.wv-act`, any pairwise overlap, overflow, row count, and the unmute-vs-card clearance.

## Phase 1

### 1. Bid buttons overlapping the timer — **did not reproduce**

Swept 360 → 1200px with two bid buttons, a leader line and a running clock on screen:

| viewport | 360 | 390 | 420 | 480 | 560 | 600 | 620 | 640 | 641 | 660 | 700 | 900 | 1000 | 1200 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| bar width | 340 | 370 | 400 | 460 | 540 | 580 | 600 | 620 | 601 | 620 | 660 | 860 | 640 | 836 |
| overlap | none | none | none | none | none | none | none | none | none | none | none | none | none | none |
| clipped | no | no | no | no | no | no | no | no | no | no | no | no | no | no |

No overlap and no clipping at any width. The prescribed fix was already in the file: `.wv-act-main` has
`min-width: 0` and `.wv-act-t` / `.wv-act-s` ellipsize (`public/watch.css:2442-2444`), so the title absorbs the
squeeze instead of pushing the clock out. **No overlap bug was fixed, because none was found.**

The sweep did find a real defect underneath it. The wrap was keyed to the **viewport** (`max-width: 640px`)
while the bar's width is set by the layout, and the two diverge: at a **1000px viewport the bar is 640px**, at a
**900px viewport it is 860px**. A wider viewport produces a narrower bar, which a media query cannot see.

**Changed** — `public/watch.css:2440` makes `#wActs` a query container; `public/watch.css:2461` moves the wrap
to `@container (max-width: 520px)`. Verified at the threshold: bar ≥ 520px → one row; bar < 520px → two rows
(tag + title + clock, then both bid buttons full width). No overlap at any width either side.

One behaviour change: viewports 560–640 (bar 540–620) used to wrap and now stay on one row. Measured clear —
at bar 540 the title still gets 325px and nothing overlaps.

### 2. Duplicate auction on the watch page — fixed

Direct viewers saw the on-canvas card **and** the action bar. The rule is now a pure, exported function,
`shouldDrawAuctionOnStage(state, externalLive)` at `public/live-events.js:164`, used at
`public/live-events.js:245`:

- watch page shows buttons (default) and nothing going out through Go live → **card skipped**
- host turns the setting off → **card drawn**
- any external destination live → **card drawn regardless of the setting**, because YouTube / Twitch / Kick
  viewers have no action bar and no way to bid

Host control: "Watch page shows auctions as buttons, not on video", on by default, in the existing auction
section (`public/live-events.js:35`, wired at `:61`), stored as `shop.auctionButtons` through the existing
`setShop`. `externalLive` is supplied from the live state at `public/app.js:7823`.

### 3. "Tap to turn on sound" covering the auction card — **was real, fixed**

The prompt was centred at `bottom: 70px`. The card is drawn from 2.5% of the width with its bottom edge at 84%
of the frame, leaving a clear band of 16% beneath it. Measured against a true 16:9 frame:

| width | before | after |
|---|---|---|
| 1440 | **covers the card** | clear by 56px |
| 1024 | **covers the card** | clear by 25px |
| 390 | **covers the card** | clear by 7px |

**Changed** — `public/watch.css:576` moves it to a bottom-left pill (`left: 10px; bottom: 4px`) and trims it;
`public/watch.css:1776` makes it compact on phones, where the clear band is only ~35px.

A caveat on the raw numbers in `measure.json`: the harness never connects a media feed, so `.wv-player` can sit
collapsed below 16:9 (at 1024 it measures 684×180 where 16:9 would be 684×385). `unmuteCoversCard` is computed
against that collapsed box and still reports a small overlap at 1024; `unmuteCoversCardAt169` is the meaningful
verdict and is the one quoted above.

### Gate 1

- Screenshots at 1440 / 1024 / 390 in `before/` and `after/` — no overlap at 390 (or anywhere else).
- `tests/auction.test.js:45` covers the stage-card rule in all four combinations, and `:35` checks the switch is
  present and on by default.

### Pre-existing failure fixed along the way

`tests/auction.test.js` clicked `.aud-seg:visible [data-aud="gaming"]`. No such segment exists — the shoutout
controls live in the `data-panel="gaming"` panel, reached from its own rail button. The suite was **already red
on `main`** (verified by stashing every change and re-running). Now `.rail-btn[data-tab="gaming"]`
(`tests/auction.test.js:84`). This is test rot that CI could not have caught, because `npm ci` was broken and
the browser suites never ran.
