# Live-shopping money safety — report

Work on PR #9, branch `claude/busy-shannon-sk775k`. Screens, when the UI phases land, go in `audit/shop-2/`.

## Phase 1 — durable order ledger

### Why orders were losable

Orders live in `g:<code>:orders`, a hash keyed by **studio code**, with `EXPIRE … LEDGER_TTL` (30 days) re-applied on
every write (`lib/watch.js:455, 492, 757, 910, 932`). Two problems follow:

1. **A studio code is temporary.** Studios expire six hours after the last activity, and the owner keeps the host seat
   for a day. The order record is tied to a disposable room, not to the seller.
2. **The 30 days are not 30 days from the sale.** Because the expiry is re-applied per write, the window runs from the
   *last write to that studio's hash*. A seller who runs one show and stops loses every order in it 30 days later; a
   seller who runs a show every week keeps old orders alive indefinitely. Neither is a retention policy anyone chose.

For a sale — a real obligation between two people, and the thing a chargeback will be argued over months later — both
are wrong.

### What was built

`lib/ledger.js`, behind the existing `lib/store.js` abstraction so dev and the suites keep working in memory:

```
ord:a:<seller>            hash  orderId -> order        (no EXPIRE)
ord:e:<seller>:<orderId>  list  append-only event log   (no EXPIRE)
```

`<seller>` is the connected Stripe account, else `u:<gather account>` for a signed-in host, else `s:<code>` for an
anonymous studio (see the open question below). Resolved by `sellerFor()` in `lib/watch.js`.

**States.** `pending → paid → shipped → delivered | refunded | disputed | cancelled`. `refunded` and `cancelled` are
terminal. `disputed` resolves to `refunded` **or** `delivered`, so a seller who wins a dispute has somewhere to land.
Every other move, including a same-state write, is refused with 409.

**`put()` cannot change state — only `transition()` can.** This matters: the old per-studio path keeps writing orders
and those writes replay, so an upsert that honoured an incoming `status` would walk a shipped order back to `pending`.

**Timestamps** per state (`paidAt`, `shippedAt`, …) sit on the record, so "when did this ship" never needs the log dug
through — but the log is still appended to on every move, and nothing in the module rewrites or deletes an entry.

**`lib/store.js`** now persists the `ord:` prefix across a dev restart, as it already did for `acct:`.

### Recommendation for production: Postgres (Supabase)

Implemented against the store abstraction as asked, but Redis is the wrong long-term home for this data, and the
reasons are specific rather than general:

- **Durability.** Upstash and most managed Redis are memory-first with periodic persistence. A 30-day TTL habit is a
  symptom: the store is designed for state that may be lost. An order ledger is the one thing here that must not be.
- **Queries the seller view needs.** "Paid but not shipped, oldest first", "orders for this buyer across shows",
  "average time from paid to shipped" are all table scans over a hash today. `list()` fetches every order for a seller
  and filters in Node, which is fine at hundreds and not at tens of thousands.
- **Money wants transactions.** Refunds, partial refunds and dispute handling touch an order, its event log and
  amounts together. The current lock (`withLock`, a Redis `SET NX` with a 5s expiry) is adequate for stock contention
  during a show and is not a substitute for a transaction when money moves.
- **Audit.** The append-only log is the evidence in a dispute. In Postgres it is an `orders_events` table with a
  foreign key and no `DELETE` grant; in Redis it is a list anyone with the key can `LTRIM`.

Suggested shape: `orders` (id, seller_id, studio_code, buyer_id, title, amount_cents, currency, status, tracking,
timestamps) and `order_events` (id, order_id FK, at, from_state, to_state, actor, note, meta jsonb), with a partial
index on `(seller_id, status)`. `lib/ledger.js` is the seam — its surface is `get/put/list/events/transition/migrate`
and nothing above it knows the storage.

**Migration.** The per-studio hash stays as the show's working copy and keeps its TTL; the ledger is written beside it
on every order write (`toLedger()`). No backfill of already-expired orders is possible — those records are gone.

## Open questions for a lawyer

Flagged, not answered. None of this is legal advice.

1. **Who is the merchant of record?** Charges are *direct charges on the streamer's connected account*
   (`lib/pay.js` `checkout()` passes `Stripe-Account`), with an optional `application_fee_amount`. That positions the
   streamer as the seller and gather as a platform — which is the lighter regulatory position, but it needs to be
   stated explicitly in the terms, and the buyer needs to know who they are actually buying from before they pay.
2. **Anonymous studios.** Today a studio can be opened without an account and can sell. There is then no durable
   seller identity, no verified email, and no one to hold to a refund. Phase 4's eligibility gate is the proposed
   answer (physical sales require a connected Stripe account with `charges_enabled`, a verified email and an account
   older than N days), but someone should confirm that is sufficient.
3. **Refund and dispute obligations.** Consumer-protection rules differ by the buyer's country, and some give rights
   that the seller's own policy cannot override. The "respond within 3 days" case deadline in Phase 3 is a product
   decision, not a legal one, and should not be presented to buyers as their statutory position.
4. **Application fee on a refund.** When a direct charge is refunded, Stripe does not return the application fee
   unless `refund_application_fee` is set. Whether gather keeps its fee on a refunded order is a policy decision with
   tax and terms consequences; Phase 3 will implement whichever is chosen and document it.
5. **Prohibited items and liability.** A prohibited-items list (Phase 4) reduces but does not remove platform exposure
   for what is sold live. Who reviews reports, and how fast, is a policy question.
6. **Data retention.** Orders now never expire by design. That collides with "keep personal data no longer than
   necessary" — a retention and deletion policy for buyer names and addresses is needed before shipping addresses are
   collected in Phase 2.

## Known limitations

- **Anonymous studios** fall back to `s:<code>` as the seller key, which is still studio-scoped and so still
  effectively temporary. This is deliberate: there is no durable identity to attribute the sale to. Phase 4's gate
  should make it unreachable for physical goods.
- **No backfill.** Orders that already expired are unrecoverable.
- **`list()` filters in Node**, which is fine at current volumes and is the first thing Postgres fixes.
