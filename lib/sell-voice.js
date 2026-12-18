// "Sell by voice": turning what the host says into a listing.
//
// The host holds something up and says "Tiger, starting at one dollar". This module turns that into
// {title, cents} -- deterministically, with no model involved. Gemini is used later to POLISH a title, never to
// decide whether an auction starts or what it costs: a mis-heard price is a real sale at the wrong number, and a
// model that invents one is worse than one that declines.
//
// The hard part is not parsing prices, it is NOT firing. A live seller says "it cost me five dollars" and
// "these retail for fifty bucks" constantly, and neither may start an auction. So a phrase has to carry an
// explicit opening cue ("starting at", "we'll start at", "opening bid"), and anything that frames the price as
// history, cost or worth disqualifies it even when a cue is present.

const UNITS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

/** An opening cue. Without one of these nothing starts, however price-like the sentence looks. */
const CUE = /\b(?:start(?:ing|s)?(?:\s+(?:the\s+)?(?:bidding|bids|it|us|this|her|him))?\s+(?:at|from)|(?:we(?:'|’)?ll|we\s+will|let(?:'|’)?s|i(?:'|’)?ll|i\s+will)\s+start\s+(?:(?:the\s+)?(?:bidding|bids|it|this)\s+)?(?:at|from)|opening\s+bid(?:\s+(?:is|at|of))?|first\s+bid(?:\s+(?:is|at|of))?|bidding\s+(?:starts|opens)\s+at|start\s+(?:the\s+)?bidding)\b/i;

/**
 * Words that frame a price as something other than an opening bid. These beat the cue: "I paid fifty for it,
 * starting at five" is ambiguous enough that declining is the right answer -- the host can repeat themselves,
 * whereas an auction opened at the wrong price has to be cancelled in front of an audience.
 */
const DISQUALIFY = /\b(?:cost|costs|paid|bought|buy it for|worth|retails?|retailed|sold\s+for|sells\s+for|selling\s+for|went\s+for|valued|value\s+of|msrp|was|were|used\s+to|normally|usually|originally|instead\s+of|down\s+from|marked\s+down)\b/i;

/** Filler a host opens with, stripped off the front of a title. */
const LEAD = /^(?:ok(?:ay)?|alright|right|so|and|now|next\s+up|next|this\s+one\s+is|this\s+is|here(?:'|’)?s|we(?:'|’)?ve\s+got|i(?:'|’)?ve\s+got|got|look\s+at|check\s+out|up\s+next|our\s+next\s+(?:item|one)|the\s+next\s+(?:item|one)|let(?:'|’)?s\s+go|guys|folks|everyone|everybody)\b[\s,.:–-]*/i;
// The filler word must be preceded by a separator, or this eats the "ok" inside "Comic book,".
const TRAIL = /(?:[\s,.:;–-]+(?:and|so|then|now|ok(?:ay)?|alright|guys|folks|everyone|everybody))?[\s,.:;–-]*$/i;

/** "five", "twenty five", "a" -> a number, or null. Handles the spoken forms a host actually uses. */
function wordsToNumber(raw) {
  const words = String(raw || '').toLowerCase().replace(/[-]/g, ' ').split(/\s+/).filter(Boolean).filter((w) => w !== 'and');
  if (!words.length) return null;
  let total = 0, seen = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === 'a' || w === 'an') { total += 1; seen = true; continue; } // "a dollar", "a hundred bucks"
    if (w in UNITS) { total += UNITS[w]; seen = true; continue; }
    if (w in TENS) { total += TENS[w]; seen = true; continue; }
    if (w === 'hundred') { total = (total || 1) * 100; seen = true; continue; }
    if (w === 'thousand') { total = (total || 1) * 1000; seen = true; continue; }
    return null; // an unknown word means this is not a clean number
  }
  return seen ? total : null;
}

// A spoken number must BEGIN with a number word. An earlier version allowed the phrase to be whitespace, so the
// bare-number branch matched the single space after the cue and swallowed every "$5" before it was tried.
const NUM_WORD = `(?:${Object.keys(UNITS).join('|')}|${Object.keys(TENS).join('|')}|hundred|thousand)`;
const NUMBER_WORD = `(?:a|an|${NUM_WORD})(?:[-\\s]+(?:and[-\\s]+)?${NUM_WORD})*`;
/** "two fifty" is $2.50 to one host and $250 to another. Spoken with no unit, it is declined rather than guessed. */
const AMBIGUOUS = new RegExp(`^(?:${Object.keys(UNITS).slice(1, 10).join('|')})[-\\s]+(?:${Object.keys(TENS).join('|')})$`, 'i');
// $5 / $5.50 / 5 dollars / five bucks / a dollar / five fifty. The unit is required unless a $ sign is present,
// so "starting at 5" still works but a bare number elsewhere in the sentence cannot be mistaken for a price.
const PRICE = new RegExp(
  `(?:\\$\\s*(\\d+(?:\\.\\d{1,2})?)|(\\d+(?:\\.\\d{1,2})?)\\s*(?:dollars?|bucks?|quid|pounds?)|(${NUMBER_WORD})\\s*(?:dollars?|bucks?)|(\\d+(?:\\.\\d{1,2})?)|(${NUMBER_WORD}))`,
  'i',
);

/** Clean a spoken fragment into a title. */
function tidyTitle(raw) {
  let t = String(raw || '').replace(/[\u0000-\u001f]/g, ' ').trim();
  for (let i = 0; i < 3; i++) { const next = t.replace(LEAD, ''); if (next === t) break; t = next; }
  t = t.replace(TRAIL, '').trim();
  t = t.replace(/^(?:the|a|an)\s+/i, (m) => m); // keep articles: "the tiger plush" reads better than "tiger plush"
  if (t.length > 80) t = t.slice(0, 80).replace(/\s+\S*$/, '');
  return t;
}

/**
 * Parse one spoken phrase into a listing.
 *
 * @param {string} text what the host said (one transcript line)
 * @returns {{title: string, cents: number, priceText: string}|null} null when this is not an opening
 */
function parseSellPhrase(text) {
  const said = String(text || '').replace(/\s+/g, ' ').trim();
  if (!said || said.length > 400) return null;
  if (DISQUALIFY.test(said)) return null;
  const cue = CUE.exec(said);
  if (!cue) return null;

  const after = said.slice(cue.index + cue[0].length);
  const m = PRICE.exec(after);
  if (!m) return null;
  // Only accept a price that follows the cue closely: "starting at, uh, five bucks" is fine, a price in the next
  // clause is not.
  if (m.index > 24) return null;

  let amount = null;
  if (m[1] != null) amount = Number(m[1]);
  else if (m[2] != null) amount = Number(m[2]);
  else if (m[3] != null) amount = wordsToNumber(m[3]);
  else if (m[4] != null) amount = Number(m[4]);
  else if (m[5] != null) {
    // A spoken number with no unit, right after the cue ("opening bid fifteen"). A bare "a" is not a price --
    // "starting at a great price" must not become one dollar.
    const bare = m[5].trim().toLowerCase();
    amount = bare === 'a' || bare === 'an' || AMBIGUOUS.test(bare) ? null : wordsToNumber(bare);
  }
  if (amount == null || !Number.isFinite(amount) || amount <= 0 || amount > 100_000) return null;

  const cents = Math.round(amount * 100);
  let title = tidyTitle(said.slice(0, cue.index));
  if (!title) {
    // "starting at five dollars for the tiger plush"
    const tail = after.slice(m.index + m[0].length);
    const forM = /^[\s,]*for\s+(.{2,80})$/i.exec(tail);
    if (forM) title = tidyTitle(forM[1]);
  }
  if (!title) return null;
  return { title, cents, priceText: m[0].trim() };
}

module.exports = { parseSellPhrase, wordsToNumber, CUE, DISQUALIFY };
