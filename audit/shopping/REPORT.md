# Gather live shopping — status against the A1–D5 brief

Branch `claude/busy-shannon-sk775k`, PR #9. Written 2026-12-01.

This brief consolidates four earlier ones that were worked in sequence (their reports are in
`audit/shop-1/`, `audit/shop-2/` and `audit/shop-4/`). Most of A, B1, D1, D2 and D5 were built under those.
**This report is the honest map of what is done, what is partial and what has not been started**, so the
remaining work can be planned against the brief rather than against my memory of it.

Nothing below is marked done unless a test asserts the behaviour or a screenshot shows it.

## Where the app actually runs

Worth stating, because it changes what "deployed" means. `metadata.json` is a **Google AI Studio applet
manifest** and `firebase-applet-config.json` points at a Firestore database. But `firestore.rules` defines
**only host account data** — `users/{uid}` with `scenes`, `triggers`, `highlights`, `cloudClips`,
`mediaLibrary`, `paymentSettings`, `private`. There is **no shop, order, auction, drop, group-buy or
price-game collection in Firestore at all.**

Every piece of live commerce runs through `lib/watch.js` behind `/api/studio`, which the client calls at a
**relative path** (`public/watch.js:123`, `public/app.js:1005`). So the shopping features need the Node API
served from the same origin as the page. That is what `vercel.json`, `render.yaml` and `server.js` are for.
**If the AI Studio applet is served from AI Studio's own origin without that API alongside it, none of the
shopping features have a backend to reach.** I cannot tell from the repo which origin serves the product, so
this is flagged, not asserted — but it is the first thing to confirm before any of this ships.

## Status

| | Phase | State |
|---|---|---|
| **A1** | Watch-page fixes | **done** (4/4) |
| **A2** | Auction formats | **done** (7/7) |
| **A3** | Live auction feel | **done** |
| **B1** | Durable ledger | **done** |
| **B2** | Shipping | **not started** |
| **B3** | Refunds and disputes | **not started** |
| **B4** | Seller verification | **not started** |
| **C1** | Hold it up → listing | **partial** — parser done, capture and confirm chip not |
| **C2** | Sam the auctioneer | **partial** — pacing engine done, not wired to Sam |
| **C3** | Paddle-raise bidding | **not started** |
| **D1** | Group buys | **done** |
| **D2** | Drops and waitlist | **done except the $1 reservation** |
| **D3** | Shoppable replays | **not started** |
| **D4** | Guest revenue splits | **blocked on B4** |
| **D5** | Price Is Live | **done** |

### A1 — watch-page fixes · done
1. **Bar overlap.** The overlap as described did not reproduce: I swept 360–1200px and found no button
   overlapping the timer. The real defect was that the bar wrapped on a **viewport** media query while its
   width is set by its **container**, so the two diverged. Fixed with `container-type: inline-size` on
   `#wActs` and `@container (max-width: 520px)` (`public/watch.css`).
2. **Duplicate auction.** `shouldDrawAuctionOnStage(state, externalLive)` — `public/live-events.js:430`.
   Pure and exported, so the rule is tested directly rather than by reading pixels.
3. **Watch badge.** `drawWatchBadge` now returns early unless `S.live?.phase === 'live'`
   (`public/audience.js:1751`). The host's on/off and label settings still win.
4. **Unmute pill.** Moved to bottom-left, compact (`public/watch.css` `.wv-unmute`).

### A2 — auction formats · 6 of 7
Proxy bidding, soft close with a cap, pre-bids, buy-it-now with its threshold and hidden reserve are all in
`lib/watch.js` with 24 checks in `tests/formats.test.js`. `publicAuction` strips `top.vid`, `maxes` and
`reserve`, exposing only `hasReserve` / `reserveMet`.

**Correction — I previously reported flash sale as unimplemented. That was wrong.** The mechanism was already
there end to end: `shop.sale` with a countdown, the discount applied on the buy path, and a live "X left!" pill
with a `.low` state at five or fewer (`public/watch-deck.js:105`). What was missing was only the entry point —
choosing "Flash sale" *disabled* the start button and told the host to go and find the catalogue, mid-show.

It now runs from the Format select, with its own fields. A sale is stored as a **percentage**, which is what the
whole shop path, the viewer deck, the stage card and the ledger already read; the host thinks in a sale price, so
they type one and the percentage is derived. The result is shown back before they commit — `Tour poster: $40 →
$30 (25% off)` — because the rounding can land a cent from what they typed and finding that out on air is not the
moment.

### A3 — live auction feel · partial
- **done:** one-tap "+inc" that bids exactly what it says; "Set max…" as its own in-place control;
  "You're winning · max $X"; the leader and bid count on the stage card; the outbid notice, which names the
  number that beat you; the "+Ns" extension notice on the watch page and a fading one on the stage card.
- **done:** the live price bumps when it moves, reusing the existing `wv-xp-bump` keyframe rather than adding
  one — on a card that rebuilds silently the number otherwise just differs from the one that was there.

**A bug the two-viewer test found.** The card decided you were the leader by matching the leading *amount*
against your last bid. That breaks the moment the server raises on your behalf — which is the entire point of a
maximum: the top moves without you bidding again, your recorded bid no longer equals it, and your own card starts
reporting "Riley leads" to Riley. Having bid at all in the auction is the guard the amount was standing in for.
Fixed at `public/watch.js:2088`.

### B1 — durable ledger · done
`lib/ledger.js`, keyed `ord:a:<seller>` and `ord:e:<seller>:<orderId>`, **no EXPIRE anywhere**; states and
an append-only event log; 30 checks in `tests/ledger.test.js`; Orders section with status filter,
mark-shipped with tracking and CSV export (`public/orders.js`).

**Postgres recommendation:** see `audit/shop-2/REPORT.md`. Short version: the store abstraction is right for
dev and tests, and an order ledger with no TTL wants real durability, point-in-time recovery and ad-hoc
queries for support. Supabase/Postgres behind the same interface.

### D2 — drops · the one that was not what it looked like
Drops passed 22 checks and were reported done. They were not: **`wdropbuy` took no money.** It moved stock,
said "Yours!", and returned — no checkout, no order, no ledger line. Every stock and waitlist assertion
passed throughout, because they test stock arithmetic, and a drop that charges nothing satisfies all of them.
The drop also had **no price anywhere**: not in `publicDrop`, not on either card, and no field in the host
panel.

Now: the price is snapshotted on the drop at start (not looked up at read time, so a host editing the shop
item cannot change what the watching audience was offered); it shows on the host panel, the viewer row, the
Buy button and the program canvas; and buying opens a real checkout. The stock taken on tap is a
**reservation** — `releaseDropHold` (`lib/watch.js:1341`) returns it to the waitlist if the checkout never
opens or expires unpaid. Asserted against a stand-in Stripe on the **amount each session was created for**.

Still missing: the optional **$1 reservation**. It needs a decision first — a $1 charge later credited is
either a second payment to refund (fees on both legs) or a discount at checkout, which is cleaner but means
the reservation is not actually held money.

### D5 — Price Is Live · done, including a prize that reached nobody
`lib/price-game.js` is pure and requires nothing, so the winner rule cannot consult purchase history. The
real price never leaves the server while a round is open; the host sees **who** is playing, never what they
guessed, because the host is on camera.

The prize was minted at close, written to `g:<code>:pilwin` and **read nowhere** — the winner never saw the
code and checkout never honoured it. The test beside it asserted nothing:
`!JSON.stringify(done).includes('payout')` passes because nothing is *called* payout.

Now the record is keyed by the **winner's viewer id**. The code is a receipt the host can read out on air;
it is **not a bearer token**, so overhearing it on a live stream wins nobody a discount. Redemption is
automatic at the winner's next checkout. A sale and a prize do not stack — the better of the two wins,
because stacking could put an item under cost. Claim is `SET NX` (the buy path holds no lock) and **expires**
rather than burning the prize, so a winner who closed the tab keeps it.

Sweepstakes considerations for legal review are in `audit/shop-4/REPORT.md`: consideration, skill vs chance,
the tie-break being a second mechanic of pure reaction time, official rules (we publish none), who counts as
promoter, and the absent eligibility rules — no age gate, no geographic exclusion, and nothing stopping a
host from entering the round whose answer they typed.

## Refactors in this pass

- **Five copies of the embedded checkout** became one `openCheckout` (`public/watch.js:2447`). `joinGroup`,
  `payAuction`, `buyProductInline` and `checkoutBag` each carried their own build-bar / wire-Cancel /
  destroy-previous / init / mount / tear-down. They had already drifted — some scrolled into view, some did
  not; some reported an expired checkout, some swallowed it. `buyDrop` got a working checkout by using it.
- **`quote()`** (`lib/watch.js`) now makes the discount decision for both the shop and drops, so a drop that
  honoured a sale but not a prize, or rounded differently, cannot drift into existence.
- **Stage cards**: one geometry, plus `cardClock` and `cardPrice`, which were copied by hand four and three
  times. Before/after at `audit/shopping/before|after/stage-cards-1280.png`.

## Tests

10 suites pass locally and in CI: `seat ledger sellvoice auctioneer commerce formats groupbuy drops
pricegame auction`.

**14 browser suites fail for reasons that predate this branch** — `v5 watch pay store voice e2e feat mod
twitch round4 round5 google hand round`. The first twelve were recorded earlier; `hand` and `round` were not,
and are added here rather than left to look like new breakage. `hand` was **verified at the merge-base**
(`66b6cf8`, in a clean worktree with none of this branch's work): it fails there with the identical assertion and
the identical value — the hand menu offers `Join on camera|Join by voice|Ask in chat` and the suite expects
`Leave a voice message` among them. `round` is the flaky half of the `e2e`/`round` pair described below. CI never ran them before, because the committed lockfile was out of sync and
`npm ci` failed with EUSAGE; fixing the lockfile is what made them visible. Recorded on PR #9 as
[#issuecomment-7274745363](https://github.com/wwwourstudio/Gather-18-1/pull/9#issuecomment-7274745363).
"Pre-existing" means *not caused by this diff's code*, not *green before*. `e2e` and `round` are a flaky
pair sharing a **503 shop-lock-contention** signature (`lib/watch.js:52`) that swaps between runs — which is
a genuine product concern for live shopping, not only a test problem.

## Questions for a lawyer

Not legal advice; flagged, not answered. The Price Is Live set is in `audit/shop-4/REPORT.md`; the money-
safety set in `audit/shop-2/REPORT.md`. The ones that block real volume:

1. **Buyer protection terms.** B4 asks for a plain-language buyer-protection section and a prohibited-items
   list in `public/terms.html`. Neither exists yet, and live shopping pages do not link to them.
2. **Group-buy authorisations.** Buyers see a pending hold, at a price higher than they will pay, for a
   purchase that may never complete. Card holds also expire in about 7 days while the window is capped at 24
   hours with no re-authorisation — see `audit/shop-4/REPORT.md`.
3. **"Everyone pays the lowest tier"** is a price promise made before the price is known.
4. **Who is the merchant of record** for a guest seller (D4). Recommendation: separate charges and transfers,
   charging on the guest's account — the only option where the person responsible for the goods is the
   merchant of record. Evaluated in `audit/shop-4/REPORT.md`.
5. **Price Is Live** — whether official rules are required in any market we operate in, and whether watching
   a sales broadcast counts as consideration.

## Open question I still need answered

**Retention vs durability.** Orders now never expire, and B2 starts collecting shipping addresses. A deletion
policy should exist before that lands. This was asked twice and has not been answered; B2 should not ship
without it.
