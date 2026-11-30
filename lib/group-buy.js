// Group buys: the price falls as more people commit.
//
// "$40, $35 once 20 people are in, $30 at 50." Everyone pays the SAME price -- the lowest tier the group actually
// reached -- however early they joined, so there is no reason to wait and no reason to rush. Buyers authorise at
// the top price and are captured at the final one, which is why the money is held rather than taken: Stripe lets a
// capture be for less than the authorisation, never for more.
//
// Pure. The arithmetic that decides what people are charged is tested without a store or a Stripe.

/** @typedef {{qty: number, cents: number}} Tier */

/** Tiers in ascending qty, de-duplicated, each cheaper than the last. Anything else is a configuration error. */
function normalizeTiers(raw) {
  const tiers = (Array.isArray(raw) ? raw : [])
    .map((t) => ({ qty: Math.max(1, Math.round(Number(t?.qty) || 0)), cents: Math.max(0, Math.round(Number(t?.cents) || 0)) }))
    .filter((t) => t.qty >= 1 && t.cents > 0)
    .sort((a, b) => a.qty - b.qty);
  const out = [];
  for (const t of tiers) {
    const last = out[out.length - 1];
    if (last && last.qty === t.qty) continue;      // one price per threshold
    if (last && t.cents >= last.cents) continue;   // a tier that is not cheaper is not a tier
    out.push(t);
  }
  return out;
}

/** The price everyone pays at this many committed buyers. */
function priceFor(count, tiers) {
  const list = normalizeTiers(tiers);
  if (!list.length) return 0;
  let price = list[0].cents;
  for (const t of list) if (count >= t.qty) price = t.cents;
  return price;
}

/**
 * The next tier that is actually CHEAPER than the price right now, and how many more buyers it needs. Null once
 * the cheapest is unlocked.
 *
 * It has to compare against the current price, not merely be the next threshold: with nobody in yet the next
 * threshold is the full-price tier itself, and "1 more for $40" when the price is already $40 reads as nonsense.
 */
function nextTier(count, tiers) {
  const list = normalizeTiers(tiers);
  const now = priceFor(count, list);
  const t = list.find((x) => count < x.qty && x.cents < now);
  return t ? { qty: t.qty, cents: t.cents, need: t.qty - count } : null;
}

/** The highest price anyone can be asked for: what each buyer is authorised at. */
function topPrice(tiers) {
  const list = normalizeTiers(tiers);
  return list.length ? list[0].cents : 0;
}

/**
 * What happens when the group buy closes.
 * @returns {{go: boolean, cents: number, reason: string}} go=false means every authorisation is released
 */
function settle(count, tiers, minQty) {
  const list = normalizeTiers(tiers);
  const need = Math.max(1, Math.round(Number(minQty) || (list[0]?.qty ?? 1)));
  if (!list.length) return { go: false, cents: 0, reason: 'no tiers were set' };
  if (count < need) return { go: false, cents: 0, reason: `it needed ${need} buyers and got ${count}` };
  return { go: true, cents: priceFor(count, list), reason: `${count} buyers` };
}

/** How far along the bar is, 0..1, towards the next tier (or full once the cheapest is unlocked). */
function progress(count, tiers) {
  const nxt = nextTier(count, tiers);
  if (!nxt) return 1;
  const list = normalizeTiers(tiers);
  const prev = [...list].reverse().find((t) => count >= t.qty);
  const from = prev ? prev.qty : 0;
  const span = Math.max(1, nxt.qty - from);
  return Math.max(0, Math.min(1, (count - from) / span));
}

module.exports = { normalizeTiers, priceFor, nextTier, topPrice, settle, progress };
