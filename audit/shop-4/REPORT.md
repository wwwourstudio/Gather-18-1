# Viral shopping mechanics — report

Work on PR #9, branch `claude/busy-shannon-sk775k`.

Screens are in `audit/shop-4/after/`, taken with a server on :8080 and `node scripts/shop4-shots.ts after`:
the viewer cards at 1440 / 1024 / 390 (`<width>-offers.png`, `<width>-watch.png`) and the host controls
(`host-groupbuy.png`, `host-drop.png`, `host-shop-panel.png`). Card payments are not configured in that run, so the
join flow is not exercised; the cards and the panel render from server state, which is what the shots are for.

| Phase | State |
|---|---|
| 1 — Group buys | **done, server side.** `lib/group-buy.js`, `lib/pay.js`, `lib/watch.js`; 38 checks in `tests/groupbuy.test.js` |
| 2 — Drops, scarcity, waitlist | **done, server side.** `lib/watch.js`; 22 checks in `tests/drops.test.js` |
| 3 — Shoppable replays | not started |
| 4 — Guest drops with revenue splits | **blocked** — see below |
| 5 — Price Is Live | not started |

The UI for Phases 1 and 2 has since landed: viewer cards in the action bar, host controls in the Shop panel, and
both on the program canvas (the group buy with its progress bar, which is the point of the format). The share
link is on the card too ("Help unlock $35", naming the next tier and how many more people it needs). Still missing
from Phase 2 is the **$1 reservation** -- see below.

## Phase 1 — group buys

### Why the money is held rather than taken

The final price is not known until the group closes, and **Stripe will capture for less than an authorisation but
never for more**. So every buyer is authorised at the **top** tier (`capture_method: 'manual'`) and captured at the
tier the group actually reached. Authorising at the hoped-for price would mean a group that failed to unlock it
could not be charged at all.

The application fee is recalculated on what is actually captured (`lib/pay.js` `capture()`), so the platform cannot
earn a fee on money nobody paid.

At close it is all or nothing per buyer: everyone is captured at the group price, or every authorisation is
released. Someone who started a checkout but never finished authorising is not in the group — nothing to capture,
nothing to release. One failed capture does not abandon the rest; each is attempted and the failures are counted
into `settled.failed`.

### What the tests assert on

The stand-in Stripe records every `capture` and `cancel`, and the assertions are on **what Stripe was asked to do**,
not on what gather reports. "Nobody is charged a penny" means the capture list is empty, not that a status field
says so.

### Open issue: authorisation holds have a shelf life

A card authorisation is typically good for about 7 days (less on some cards), and the hold is visible on the
buyer's statement the whole time. A group buy that runs for days will have authorisations expiring before it
closes, and buyers seeing a pending charge for a purchase that has not happened. The window is capped at 24 hours
(`mins` is bounded to 1440) but nothing yet re-authorises or warns. **Decision needed:** cap group buys at something
well inside the hold window (an hour or two), or add re-authorisation.

## Phase 2 — drops

Stock is only ever **moved**, never recomputed from a count, and every move happens inside the studio's existing
lock. The test puts 100 viewers on the same instant with `STORE_LATENCY_MS` set so the race is real against the
in-memory store, and asserts the shop sold exactly its stock.

A unit offered to someone on the waitlist is taken **out of stock** while the offer stands, so it cannot be sold
from under them, and returns if they let it lapse. The five-minute window is overridable so the expiry is tested
rather than waited out.

**Sold out is not closed.** Selling out keeps the waitlist open — that is the only time a waitlist is wanted — and
only a host closing the drop ends it. A drop may also open with zero stock, which is a legitimate "nothing left,
queue up" state.

### Not built yet

The optional **$1 reservation credited to the purchase** is specified but not implemented. It needs a decision
first: a $1 charge that is later credited is either a second payment to refund (fees lost on both legs) or a
discount applied at checkout, which is cleaner but means the reservation is not actually held money. See the legal
note on reservations below.

## Phase 4 — blocked, and the charge-model question

Phase 4 requires "a guest seller with their own **verified** Stripe account". That verification gate is Phase 4 of
the money-safety brief (`audit/shop-2/REPORT.md`), which is not built: there is currently no eligibility check at
all, so a split could be built but the gate it is supposed to sit behind would be a stub. Building payouts to a
third party behind a stub check is the wrong order.

### Direct charges vs destination charges vs separate charges and transfers

gather today uses **direct charges**: the charge is created on the streamer's connected account with
`Stripe-Account`, and an optional `application_fee_amount` goes to the platform (`lib/pay.js`). The streamer is the
merchant of record.

For a guest selling on someone else's show, the three options:

- **Direct charge + transfer to the guest.** The host is merchant of record for goods that are not theirs, and the
  host's account carries the chargeback risk and the customer-service obligation for someone else's item. Cheapest
  to build, worst allocation of risk.
- **Destination charges.** The platform is merchant of record, funds settle to the platform and are routed on. This
  reverses gather's current posture — it would make gather the seller of record for every transaction, with the
  regulatory and chargeback exposure that implies.
- **Separate charges and transfers.** The charge is created on the **guest's** account (so the guest is merchant of
  record for their own goods, which is correct) and a transfer moves the host's agreed share to the host. This
  keeps the existing direct-charge posture, puts the risk on the person who owns the item, and makes the ledger
  honest: the order belongs to the guest seller, as the brief requires.

**Recommendation: separate charges and transfers**, charging on the guest's account. It is the only one of the three
where the person responsible for the goods is the merchant of record, and it preserves the model the rest of the
product already assumes. It needs the guest's Stripe account to be connected to the *platform*, not to the host.

## Questions for a lawyer

None of this is legal advice. Flagged, not answered.

1. **Group-buy authorisations.** Buyers see a pending hold for a purchase that may never complete, at a price higher
   than they will pay. What has to be disclosed before they commit, and does a held authorisation for an uncertain
   final price count as an agreed price under consumer rules in any market we sell to?
2. **"Everyone pays the lowest tier".** This is a price promise made before the price is known. If the group
   unlocks a tier and a capture then fails for one buyer, that buyer is in a different position from the rest.
3. **The $1 reservation** (Phase 2, unbuilt). A fee to hold a place that is credited against a later purchase may be
   a deposit, and deposits attract rules about refundability in several markets. If it is not refundable when the
   waitlist offer lapses, say so prominently or do not take it.
4. **Price Is Live** (Phase 5, unbuilt). The brief already scopes this correctly — no purchase necessary, discounts
   only, no money wagered — which is the right shape. It still needs review: a game of skill with a prize, promoted
   during a sales broadcast, can be a sweepstake or a lottery depending on jurisdiction and on how "closest without
   going over" is framed. The no-purchase-necessary rule must be real and visible, not implied.
5. **Guest splits** (Phase 4). Who is the merchant of record is the whole question — see above. It determines who
   answers a chargeback, who owes the tax, and whose terms the buyer accepted.
6. **Retention, again.** Orders now never expire (`audit/shop-2/REPORT.md`), and drops and group buys add buyer
   names and commitment history to that. A deletion policy is still outstanding and is now overdue.

## Known limitations

- The share link uses the Web Share sheet where there is one and the clipboard otherwise. It shares the watch page, not a deep link to the group buy itself: there is no per-offer URL yet.
- Group-buy holds are not re-authorised and the duration is not reconciled with the card hold window.
- The $1 reservation is unimplemented pending the decision above.
- `publicGroup`/`publicDrop` strip payment intents and viewer ids; names are shown, which is deliberate (social
  proof) but is the only personal data these surfaces carry.
