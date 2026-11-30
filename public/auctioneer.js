// Sam calling an auction.
//
// Every line comes from a template and every number comes from the auction object the SERVER sent. Gemini may
// reword a line, never renumber one: "do I hear forty" when the server says $35 is worse than silence, because a
// viewer will bid against it.
//
// The other rule is restraint. Sam is a co-host, not a barker: one line every few seconds at most, nothing while
// the host is talking, and never the same line twice for the same state.

const money = (c) => '$' + ((c || 0) / 100).toFixed((c || 0) % 100 ? 2 : 0);

/** Calm is the default. Hype is louder but says exactly the same numbers. */
const LINES = {
  calm: {
    open: (a) => `We're starting at ${money(a.start)}.`,
    bid: (a, next) => `${a.top.name} at ${money(a.top.amt)}. Do I hear ${money(next)}?`,
    extend: (a) => `A late bid — ${a.lastAdd} more seconds.`,
    once: () => 'Going once…',
    twice: () => 'Going twice…',
    sold: (a) => `Sold to ${a.top.name} for ${money(a.top.amt)}.`,
    nobid: () => 'No bids on that one.',
    reserve: () => 'The reserve wasn’t met, so no sale this time.',
  },
  hype: {
    open: (a) => `Here we go — ${money(a.start)} to start!`,
    bid: (a, next) => `${money(a.top.amt)} to ${a.top.name}! Do I hear ${money(next)}?`,
    extend: (a) => `Late bid! ${a.lastAdd} seconds back on the clock!`,
    once: () => 'Going once!',
    twice: () => 'Going twice!',
    sold: (a) => `SOLD! ${a.top.name} takes it for ${money(a.top.amt)}.`,
    nobid: () => 'Nothing on that one.',
    reserve: () => 'Reserve not met — no sale!',
  },
};

/**
 * What Sam should say about an auction right now, or null.
 *
 * Pure apart from the clock, so the whole thing is testable without a studio: give it a sequence of auction
 * states and it gives back the lines.
 */
export function createAuctioneer({ minGapMs = 4000, tone = 'calm' } = {}) {
  // -Infinity, not 0: "never spoken" must not depend on the clock being a real timestamp.
  let lastAt = -Infinity, lastKey = '', lastTone = tone;

  /**
   * @param {object|null} a the auction, exactly as the server sent it
   * @param {{now?: number, hostSpeaking?: boolean, tone?: string}} ctx
   * @returns {{text: string, key: string}|null}
   */
  function next(a, { now = Date.now(), hostSpeaking = false, tone: t } = {}) {
    if (t) lastTone = t;
    const say = LINES[lastTone] || LINES.calm;
    if (!a) return null;
    // Never over the host. The line is dropped, not queued: by the time they stop, the numbers have moved.
    if (hostSpeaking) return null;

    const left = (a.endsAt || 0) - now;
    let key = '', text = '';
    if (a.status === 'sold' && a.top) { key = `sold:${a.id}`; text = say.sold(a); }
    else if (a.status === 'reserve-not-met') { key = `reserve:${a.id}`; text = say.reserve(); }
    else if (a.status === 'nobid') { key = `nobid:${a.id}`; text = say.nobid(); }
    else if (a.status === 'live') {
      if (a.lastAdd > 0) { key = `extend:${a.id}:${a.endsAt}`; text = say.extend(a); }
      else if (!a.top) { key = `open:${a.id}`; text = say.open(a); }
      else if (left <= 5000 && left > 0) { key = `twice:${a.id}:${a.endsAt}`; text = say.twice(); }
      else if (left <= 10_000 && left > 5000) { key = `once:${a.id}:${a.endsAt}`; text = say.once(); }
      else { key = `bid:${a.id}:${a.top.amt}:${a.count}`; text = say.bid(a, a.top.amt + a.inc); }
    }
    if (!key || key === lastKey) return null;          // nothing new to say about this state
    // The closing calls are the point of the whole thing, so they are not dropped for pacing.
    const urgent = /^(sold|reserve|nobid|twice|once|extend):/.test(key);
    if (!urgent && now - lastAt < minGapMs) return null;
    lastAt = now; lastKey = key;
    return { text, key };
  }

  return { next, money, reset: () => { lastAt = -Infinity; lastKey = ''; } };
}

export { money as formatMoney, LINES };
