// "Price Is Live": the host holds up an item, viewers guess what it costs, closest WITHOUT GOING OVER wins.
//
// No purchase is needed to play and the prize is a discount, never money. That is a product decision with legal
// weight -- see audit/shop-4/REPORT.md -- and it is enforced here: nothing in this module knows whether a player
// has ever bought anything, so it cannot favour someone who has.
//
// Pure, so the rule that decides a winner is tested without a store.

/**
 * Closest without going over.
 *
 * Ties go to whoever guessed FIRST. That is the only tie-break that cannot be gamed: any rule favouring the later
 * guess rewards watching what others guessed, and a random pick leaves a live audience with nothing to argue
 * against when they lose.
 *
 * @param {number} actual the real price in cents
 * @param {Array<{vid: string, name: string, cents: number, at: number}>} guesses
 * @returns {{vid: string, name: string, cents: number, at: number, gap: number}|null} null when everyone went over
 */
function pickWinner(actual, guesses) {
  const target = Math.round(Number(actual) || 0);
  const under = (Array.isArray(guesses) ? guesses : [])
    .filter((g) => g && Number.isFinite(g.cents) && g.cents >= 0 && g.cents <= target);
  if (!under.length) return null; // everyone went over: no winner, and saying so is the honest answer
  let best = null;
  for (const g of under) {
    const gap = target - g.cents;
    if (!best || gap < best.gap || (gap === best.gap && g.at < best.at)) best = { ...g, gap };
  }
  return best;
}

/** The board a viewer sees. While the round is open nobody's guess is shown -- it would turn the game into a copy. */
function board(actual, guesses, { reveal = false } = {}) {
  const list = (Array.isArray(guesses) ? guesses : []).slice().sort((a, b) => a.at - b.at);
  if (!reveal) return list.map((g) => ({ name: g.name, at: g.at }));
  const target = Math.round(Number(actual) || 0);
  return list
    .map((g) => ({ name: g.name, cents: g.cents, at: g.at, over: g.cents > target, gap: Math.abs(target - g.cents) }))
    .sort((a, b) => (a.over === b.over ? (a.over ? a.gap - b.gap : a.gap - b.gap) : a.over ? 1 : -1));
}

/** A one-off discount code. Readable out loud on a live show, so no look-alike characters. */
function prizeCode(rand) {
  const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1
  let out = '';
  for (let i = 0; i < 6; i++) out += ABC[Math.floor((rand ? rand() : Math.random()) * ABC.length)];
  return 'PIL-' + out;
}

module.exports = { pickWinner, board, prizeCode };
