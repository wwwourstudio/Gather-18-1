// Sam calling an auction (public/auctioneer.js). The three things that must hold: the numbers are the server's,
// Sam never talks over the host, and Sam does not gabble.
let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };

(async () => {
  const { createAuctioneer } = await import('../public/auctioneer.js');
  const T = 1_700_000_000_000;
  const live = (over = {}) => ({ id: 'au1', status: 'live', start: 1000, inc: 500, count: 1, endsAt: T + 60_000, top: null, lastAdd: 0, ...over });

  // ---------------------------------------------------------------- the numbers are the server's
  let sam = createAuctioneer();
  const open = sam.next(live(), { now: T });
  check('it opens with the server’s starting price', open?.text === "We're starting at $10.", open?.text);
  const bid = sam.next(live({ top: { name: 'Jordan', amt: 1500 }, count: 2 }), { now: T + 5000 });
  check('it calls the leader and amount the server sent', bid?.text === 'Jordan at $15. Do I hear $20?', bid?.text);
  check('…and asks for exactly one increment more', /\$20\?$/.test(bid?.text || ''));
  const odd = createAuctioneer().next(live({ top: { name: 'Sam', amt: 1250 }, count: 2 }), { now: T });
  check('cents are shown when there are any', odd?.text === 'Sam at $12.50. Do I hear $17.50?', odd?.text);
  const sold = sam.next({ ...live({ top: { name: 'Jordan', amt: 1500 } }), status: 'sold' }, { now: T + 20_000 });
  check('the sold line uses the winning amount', sold?.text === 'Sold to Jordan for $15.', sold?.text);

  // every line Sam produces must only contain amounts present in the auction it was given
  sam = createAuctioneer();
  const a2 = live({ top: { name: 'Casey', amt: 3000 }, count: 3 });
  const line = sam.next(a2, { now: T });
  // Anchored to cents, or the sentence's full stop gets swallowed into the amount ("$30.").
  const nums = (line.text.match(/\$\d+(?:\.\d{2})?/g) || []);
  check('no line invents an amount', nums.every((x) => x === '$30' || x === '$35'), nums.join(' '));

  // ---------------------------------------------------------------- never over the host
  sam = createAuctioneer();
  check('silent while the host is speaking', sam.next(live({ top: { name: 'J', amt: 1500 }, count: 2 }), { now: T, hostSpeaking: true }) === null);
  check('…and the dropped line is not queued for later', !!sam.next(live({ top: { name: 'J', amt: 2000 }, count: 3 }), { now: T + 100 }));

  // ---------------------------------------------------------------- pacing
  sam = createAuctioneer({ minGapMs: 4000 });
  check('first call speaks', !!sam.next(live({ top: { name: 'A', amt: 1500 }, count: 2 }), { now: T }));
  check('a new bid 1s later is held back', sam.next(live({ top: { name: 'B', amt: 2000 }, count: 3 }), { now: T + 1000 }) === null);
  check('…and speaks once the gap has passed', !!sam.next(live({ top: { name: 'B', amt: 2000 }, count: 3 }), { now: T + 4500 }));
  check('the same state is never called twice', sam.next(live({ top: { name: 'B', amt: 2000 }, count: 3 }), { now: T + 20_000 }) === null);

  // closing calls beat pacing: they are the whole point
  sam = createAuctioneer({ minGapMs: 4000 });
  sam.next(live({ top: { name: 'A', amt: 1500 }, count: 2 }), { now: T });
  const once = sam.next(live({ top: { name: 'A', amt: 1500 }, count: 2, endsAt: T + 8000 }), { now: T + 500 });
  check('"going once" is not held back by the rate limit', once?.text === 'Going once…', once?.text);
  const twice = sam.next(live({ top: { name: 'A', amt: 1500 }, count: 2, endsAt: T + 4000 }), { now: T + 600 });
  check('"going twice" is not held back either', twice?.text === 'Going twice…', twice?.text);
  const ext = sam.next(live({ top: { name: 'B', amt: 2000 }, count: 3, endsAt: T + 13_000, lastAdd: 10 }), { now: T + 700 });
  check('a soft-close extension is announced at once, with the seconds added', ext?.text === 'A late bid — 10 more seconds.', ext?.text);

  // ---------------------------------------------------------------- endings
  sam = createAuctioneer();
  check('reserve-not-met is called plainly', sam.next({ ...live(), status: 'reserve-not-met' }, { now: T })?.text === 'The reserve wasn’t met, so no sale this time.');
  check('no bids is called plainly', createAuctioneer().next({ ...live(), status: 'nobid' }, { now: T })?.text === 'No bids on that one.');
  check('nothing to say about no auction', createAuctioneer().next(null, { now: T }) === null);
  check('nothing to say about a scheduled one', createAuctioneer().next({ ...live(), status: 'scheduled' }, { now: T }) === null);

  // ---------------------------------------------------------------- tone changes words, never numbers
  const hype = createAuctioneer({ tone: 'hype' }).next(live({ top: { name: 'Jordan', amt: 1500 }, count: 2 }), { now: T });
  check('hype says the same numbers', hype?.text === '$15 to Jordan! Do I hear $20?', hype?.text);

  console.log(ok ? '\nauctioneer: all checks passed' : '\nFAIL auctioneer');
  process.exit(ok ? 0 : 1);
})();
