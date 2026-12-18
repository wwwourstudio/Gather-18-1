// Durable order ledger.
//
// An order outlives the show it was sold in. A studio code is temporary -- studios expire six hours after the last
// activity and the owner's seat a day after that -- but a sale is a real obligation between a buyer and a seller, so
// nothing here is keyed by studio code and nothing here carries a TTL. Orders are keyed by SELLER: the connected
// Stripe account where the money landed, else the gather account that opened the studio.
//
// It sits behind lib/store.js so dev and the test suites keep working against the in-memory store with no database.
// For production see audit/shop-2/REPORT.md: Postgres (Supabase) is the recommendation and this module is the seam.
//
// Keys (all without EXPIRE, and all under the `ord:` prefix that lib/store.js persists across a dev restart):
//   ord:a:<seller>            hash  orderId -> order JSON
//   ord:e:<seller>:<orderId>  list  append-only event log, oldest first

/** The states an order can be in. `pending` covers everything before the money is confirmed. */
const STATES = ['pending', 'paid', 'shipped', 'delivered', 'refunded', 'disputed', 'cancelled'];

/** Which moves are legal. Everything not listed is rejected, including same-state writes and moves out of a terminal state. */
const NEXT = {
  pending: ['paid', 'cancelled'],
  paid: ['shipped', 'refunded', 'disputed', 'cancelled'],
  shipped: ['delivered', 'refunded', 'disputed'],
  delivered: ['refunded', 'disputed'],
  disputed: ['refunded', 'delivered'], // a dispute is resolved by refunding or by it being found delivered
  refunded: [],                        // terminal
  cancelled: [],                       // terminal
};
const TERMINAL = STATES.filter((s) => !NEXT[s].length);

/** The per-state timestamp field, so "when was this shipped" never has to be dug out of the event log. */
const STAMP = { paid: 'paidAt', shipped: 'shippedAt', delivered: 'deliveredAt', refunded: 'refundedAt', disputed: 'disputedAt', cancelled: 'cancelledAt' };

/** Legacy per-studio order statuses -> ledger states. `won` is an auction win that has not been paid for yet. */
const LEGACY = { paying: 'pending', reserved: 'pending', won: 'pending', paid: 'paid', confirmed: 'paid', expired: 'cancelled' };

const isState = (s) => STATES.includes(s);
/** Can an order in `from` move to `to`? */
const canMove = (from, to) => isState(from) && isState(to) && (NEXT[from] || []).includes(to);

/** "$12.34" / 12.34 -> 1234. Prices are stored as the seller typed them, so the ledger keeps its own cent count. */
function cents(price) {
  if (typeof price === 'number' && Number.isFinite(price)) return Math.round(price * 100);
  const n = Number(String(price ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n);
const id = (s) => String(s ?? '').replace(/[^a-zA-Z0-9_:-]/g, '').slice(0, 64);

/** One CSV field: quoted, with quotes doubled, and never able to start a formula in a spreadsheet. */
function csvField(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

const CSV_COLUMNS = [
  ['Order', (o) => o.id],
  ['Placed', (o) => (o.createdAt ? new Date(o.createdAt).toISOString() : '')],
  ['Status', (o) => o.status],
  ['Buyer', (o) => o.buyerName || ''],
  ['Item', (o) => o.title || ''],
  ['Amount', (o) => (o.cents / 100).toFixed(2)],
  ['Kind', (o) => o.kind || 'sale'],
  ['Paid', (o) => (o.paidAt ? new Date(o.paidAt).toISOString() : '')],
  ['Shipped', (o) => (o.shippedAt ? new Date(o.shippedAt).toISOString() : '')],
  ['Delivered', (o) => (o.deliveredAt ? new Date(o.deliveredAt).toISOString() : '')],
  ['Carrier', (o) => o.tracking?.carrier || ''],
  ['Tracking', (o) => o.tracking?.number || ''],
  ['Show', (o) => o.studio || ''],
];

/** The seller's orders as CSV. Pure, so it is tested without a store. */
function toCsv(orders) {
  const head = CSV_COLUMNS.map(([h]) => csvField(h)).join(',');
  const rows = [...orders]
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    .map((o) => CSV_COLUMNS.map(([, get]) => csvField(get(o))).join(','));
  return [head, ...rows].join('\r\n') + '\r\n';
}

module.exports = function makeLedger(store, { HttpError } = {}) {
  const fail = (status, msg) => { throw HttpError ? new HttpError(status, msg) : Object.assign(new Error(msg), { status }); };
  const AK = (seller) => `ord:a:${id(seller)}`;
  const EK = (seller, orderId) => `ord:e:${id(seller)}:${id(orderId)}`;
  const parse = (raw) => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } };

  /** Append to the order's event log. Append-only: nothing in this module ever rewrites or deletes an entry. */
  async function addEvent(seller, orderId, ev) {
    await store.pipe([['RPUSH', EK(seller, orderId), JSON.stringify({ at: Date.now(), ...ev })]]);
  }

  async function get(seller, orderId) {
    const [raw] = await store.pipe([['HGET', AK(seller), id(orderId)]]);
    return parse(raw);
  }

  async function events(seller, orderId) {
    const [list] = await store.pipe([['LRANGE', EK(seller, orderId), 0, -1]]);
    return (list || []).map(parse).filter(Boolean);
  }

  async function list(seller, { status = '' } = {}) {
    const [flat] = await store.pipe([['HGETALL', AK(seller)]]);
    const out = [];
    for (let i = 1; i < (flat || []).length; i += 2) {
      const o = parse(flat[i]);
      if (o && (!status || o.status === status)) out.push(o);
    }
    // Newest first, with a stable tie-break: several orders from one show can share a millisecond, and a
    // seller's list must not reshuffle between reads.
    return out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || (b.updatedAt || 0) - (a.updatedAt || 0) || String(b.id).localeCompare(String(a.id)));
  }

  /**
   * Record an order, or merge into one already recorded. Never moves the state -- `transition` does that -- so a
   * replayed write from the old per-studio path cannot walk a shipped order back to pending.
   */
  async function put(seller, order) {
    const sellerId = id(seller);
    if (!sellerId) fail(400, 'An order needs a seller.');
    const orderId = id(order?.id);
    if (!orderId) fail(400, 'An order needs an id.');
    const prev = await get(sellerId, orderId);
    const status = prev ? prev.status : (isState(order.status) ? order.status : LEGACY[order.status] || 'pending');
    const now = Date.now();
    const rec = {
      ...(prev || {}),
      id: orderId,
      seller: sellerId,
      studio: clean(order.studio ?? prev?.studio, 64),
      kind: clean(order.kind ?? prev?.kind, 24) || 'sale',
      buyerVid: clean(order.buyerVid ?? order.vid ?? prev?.buyerVid, 64),
      buyerName: clean(order.buyerName ?? order.name ?? prev?.buyerName, 80),
      itemId: clean(order.itemId ?? prev?.itemId, 64),
      title: clean(order.title ?? prev?.title, 160),
      price: clean(order.price ?? prev?.price, 32),
      // An amount CAN be corrected by a later write, unlike the state. A group buy authorises at the top tier and
      // captures at the tier the group reached, so the ledger has to end up holding what was actually charged --
      // keeping the first figure would leave every group-buy order recorded at a price nobody paid.
      cents: order.cents != null ? Math.max(0, Math.round(order.cents))
        : order.price != null && order.price !== '' ? cents(order.price)
          : prev?.cents != null ? prev.cents : 0,
      status,
      createdAt: prev?.createdAt || order.ts || now,
      updatedAt: now,
    };
    if (order.lines) rec.lines = order.lines;
    if (order.auction) rec.auction = clean(order.auction, 64);
    if (order.cs) rec.cs = clean(order.cs, 128);
    await store.pipe([['HSET', AK(sellerId), orderId, JSON.stringify(rec)]]); // no EXPIRE, ever
    if (!prev) await addEvent(sellerId, orderId, { to: rec.status, by: 'system', note: 'order recorded' });
    return rec;
  }

  /**
   * Move an order to a new state, or reject the move. The guard is the point of this module: a seller cannot mark an
   * unpaid order shipped, and a refunded order cannot be reopened.
   */
  async function transition(seller, orderId, to, { by = 'system', note = '', tracking = null } = {}) {
    const sellerId = id(seller);
    const o = await get(sellerId, orderId);
    if (!o) fail(404, 'Order not found.');
    if (!isState(to)) fail(400, `${to} is not an order state.`);
    if (!canMove(o.status, to)) {
      fail(409, TERMINAL.includes(o.status)
        ? `This order is ${o.status} — that is final and cannot be changed.`
        : `An order that is ${o.status} cannot be marked ${to}.`);
    }
    const now = Date.now();
    const next = { ...o, status: to, updatedAt: now, [STAMP[to] || 'updatedAt']: now };
    if (tracking && to === 'shipped') {
      next.tracking = { carrier: clean(tracking.carrier, 40), number: clean(tracking.number, 64), url: /^https:\/\/[^\s<>"']{3,400}$/.test(String(tracking.url || '')) ? String(tracking.url) : '' };
    }
    await store.pipe([['HSET', AK(sellerId), id(orderId), JSON.stringify(next)]]);
    await addEvent(sellerId, orderId, { from: o.status, to, by: clean(by, 40), note: clean(note, 200), ...(next.tracking && to === 'shipped' ? { tracking: next.tracking } : {}) });
    return next;
  }

  /** Copy a legacy per-studio order into the ledger. Used on every write to the old hash, so the two stay in step. */
  async function migrate(seller, studio, legacy) {
    if (!seller || !legacy?.id) return null;
    const rec = await put(seller, { ...legacy, studio, kind: legacy.kind || (legacy.auction ? 'auction' : 'sale') });
    const want = isState(legacy.status) ? legacy.status : LEGACY[legacy.status];
    if (want && want !== rec.status && canMove(rec.status, want)) {
      return transition(seller, rec.id, want, { by: 'system', note: `from the show ledger (${legacy.status})` });
    }
    return rec;
  }

  return { get, put, list, events, transition, migrate, toCsv, cents, STATES, NEXT, TERMINAL, LEGACY, canMove };
};
module.exports.STATES = STATES;
module.exports.NEXT = NEXT;
module.exports.TERMINAL = TERMINAL;
module.exports.LEGACY = LEGACY;
module.exports.canMove = canMove;
module.exports.toCsv = toCsv;
module.exports.cents = cents;
