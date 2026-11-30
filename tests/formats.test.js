// Auction formats on the server: proxy (max) bidding and ties, the capped soft close, buy-it-now and its
// threshold, a hidden reserve, and pre-bids on a scheduled auction. No browser: straight to the API, because the
// point of every one of these is that the SERVER decides the number, not the page.
const { spawn } = require('node:child_process');
const path = require('node:path');

const port = 8097;
const post = (action, body) => fetch(`http://127.0.0.1:${port}/api/studio?action=${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
const wait = () => new Promise((res, rej) => { const until = Date.now() + 10000; const t = () => fetch(`http://127.0.0.1:${port}/`).then(res).catch(() => (Date.now() > until ? rej(new Error('server did not start')) : setTimeout(t, 200))); t(); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const env = { ...process.env, PORT: String(port), ALLOW_ANON_STUDIOS: '1', GATHER_RELAY: 'off' };
for (const k of ['REDIS_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'STRIPE_SECRET_KEY']) delete env[k];
const srv = spawn(process.execPath, ['server.js'], { cwd: path.resolve(__dirname, '..'), env, stdio: 'ignore' });
let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };

(async () => {
  try {
    await wait();
    const code = 'gather-formats001';
    const h = await post('join', { studio: code, dev: 'f'.repeat(24), name: 'Host', intent: 'create' });
    const hostOp = (op) => post('send', { studio: code, id: h.id, tok: h.tok, ops: [op] });
    const auctionOf = (r) => r.results?.find((x) => x.type === 'auction')?.auction;
    const vs = [];
    for (let i = 0; i < 6; i++) { const v = await post('whello', { studio: code, name: `Bidder${i}` }); vs.push({ studio: code, vid: v.vid, vtok: v.vtok }); }
    const startAuction = async (op) => auctionOf(await hostOp({ type: 'auction', act: 'start', title: 'Item', start: 1000, inc: 500, sec: 60, ...op }));
    const feedAuction = async () => (await post('wfeed', { studio: code })).auction;

    // ---------------------------------------------------------------- proxy bidding
    let a = await startAuction({ title: 'Proxy item' });
    const A = await post('wbid', { ...vs[0], auction: a.id, amt: 5000 }); // max $50
    check('the only bidder holds it at the opening price, not their maximum', A.auction?.top?.amt === 1000, JSON.stringify(A.auction?.top));
    check('a bidder is told their own maximum', A.yourMax === 5000 && A.winning === true, JSON.stringify({ m: A.yourMax, w: A.winning }));
    const B = await post('wbid', { ...vs[1], auction: a.id, amt: 3000 }); // max $30
    check('a lower maximum loses, and the price is one increment over it', B.auction?.top?.name === 'Bidder0' && B.auction?.top?.amt === 3500, JSON.stringify(B.auction?.top));
    check('the loser is told they are not winning', B.winning === false);
    check('no maximum and no reserve ever leave the server', !JSON.stringify(await feedAuction()).match(/maxes|"reserve"/), JSON.stringify(await feedAuction()).slice(0, 200));
    const under = await post('wbid', { ...vs[2], auction: a.id, amt: 1200 });
    check('a bid under the next increment is refused server-side', under.status === 409 && /at least/.test(under.error || ''), under.error);
    await hostOp({ type: 'auction', act: 'cancel' });
    await hostOp({ type: 'auction', act: 'clear' });

    // ---------------------------------------------------------------- ties go to the earliest
    a = await startAuction({ title: 'Tie item' });
    await post('wbid', { ...vs[0], auction: a.id, amt: 4000 });
    await sleep(30);
    const tie = await post('wbid', { ...vs[1], auction: a.id, amt: 4000 });
    check('equal maximums: the earliest bidder holds it, at that amount', tie.auction?.top?.name === 'Bidder0' && tie.auction?.top?.amt === 4000, JSON.stringify(tie.auction?.top));
    await hostOp({ type: 'auction', act: 'cancel' });
    await hostOp({ type: 'auction', act: 'clear' });

    // ---------------------------------------------------------------- soft close, and its cap
    a = await startAuction({ title: 'Snipe item', sec: 10, softSec: 3, extendCap: 5 });
    const endsAt0 = a.endsAt;
    while ((await feedAuction()).endsAt - Date.now() > 2500) await sleep(150); // into the window
    const e1 = await post('wbid', { ...vs[0], auction: a.id, amt: 2000 });
    check('a bid inside the window extends the clock', e1.auction.endsAt > endsAt0 && e1.auction.extended === 3, `extended ${e1.auction?.extended}`);
    while ((await feedAuction()).endsAt - Date.now() > 2500) await sleep(150);
    const e2 = await post('wbid', { ...vs[1], auction: a.id, amt: 3000 });
    check('a second extension is trimmed to the cap', e2.auction.extended === 5, `extended ${e2.auction?.extended}`);
    while ((await feedAuction()).endsAt - Date.now() > 2500) await sleep(150);
    const held = (await feedAuction()).endsAt;
    const e3 = await post('wbid', { ...vs[2], auction: a.id, amt: 4000 });
    check('once the cap is spent the clock stops moving', e3.auction.endsAt === held && e3.auction.extended === 5, `${held} → ${e3.auction?.endsAt}`);
    await hostOp({ type: 'auction', act: 'cancel' });
    await hostOp({ type: 'auction', act: 'clear' });

    // ---------------------------------------------------------------- buy it now, and its threshold
    a = await startAuction({ title: 'Buy item', buyNow: 10000, buyNowPct: 50 });
    const bn = await post('wbuynow', { ...vs[3], auction: a.id });
    check('buy it now ends the auction at its price', bn.status === 200 && bn.auction.status === 'sold' && bn.auction.top.amt === 10000, JSON.stringify(bn.auction?.top));
    await hostOp({ type: 'auction', act: 'clear' });

    a = await startAuction({ title: 'Buy item 2', buyNow: 10000, buyNowPct: 50 });
    await post('wbid', { ...vs[0], auction: a.id, amt: 4000 });
    const stillOk = await post('wbuynow', { ...vs[4], auction: a.id });
    check('buy it now still stands while bidding is under the threshold', stillOk.status === 200, stillOk.error);
    await hostOp({ type: 'auction', act: 'clear' });

    a = await startAuction({ title: 'Buy item 3', buyNow: 10000, buyNowPct: 50 });
    // NOTE the arithmetic: the threshold is on the PRICE, and under proxy bidding the price is one increment over
    // the SECOND highest maximum -- so maxes of $40 and $60 give a price of $45, still under the $50 cut. The
    // second maximum has to reach $45 for the price to pass it. Buy-it-now therefore stays open longer than the
    // raw bid amounts suggest, which is the correct reading of "before the first bid exceeds 50% of it".
    await post('wbid', { ...vs[0], auction: a.id, amt: 5000 });
    await post('wbid', { ...vs[1], auction: a.id, amt: 8000 }); // price becomes $55, past the $50 cut
    const tooLate = await post('wbuynow', { ...vs[4], auction: a.id });
    check('buy it now closes once bidding reaches the threshold', tooLate.status === 409 && /buy it now/i.test(tooLate.error || ''), tooLate.error);
    await hostOp({ type: 'auction', act: 'cancel' });
    await hostOp({ type: 'auction', act: 'clear' });

    // ---------------------------------------------------------------- hidden reserve
    a = await startAuction({ title: 'Reserve item', reserve: 10000 });
    check('the reserve is never sent, only the fact of it', (await feedAuction()).hasReserve === true && (await feedAuction()).reserve === undefined);
    await post('wbid', { ...vs[0], auction: a.id, amt: 2000 });
    check('a bid under the reserve is still a real bid', (await feedAuction()).top?.amt === 1000);
    check('viewers can see the reserve is not met yet', (await feedAuction()).reserveMet === false);
    const ended = auctionOf(await hostOp({ type: 'auction', act: 'end' }));
    check('an unmet reserve ends with no sale', ended.status === 'reserve-not-met', ended.status);
    await hostOp({ type: 'auction', act: 'clear' });

    a = await startAuction({ title: 'Reserve met', reserve: 1500 });
    await post('wbid', { ...vs[0], auction: a.id, amt: 2000 });
    await post('wbid', { ...vs[1], auction: a.id, amt: 3000 });
    const sold = auctionOf(await hostOp({ type: 'auction', act: 'end' }));
    check('a met reserve sells as usual', sold.status === 'sold' && sold.reserveMet === true, `${sold.status} ${sold.top?.amt}`);
    await hostOp({ type: 'auction', act: 'clear' });

    // ---------------------------------------------------------------- pre-bids on a scheduled auction
    a = await startAuction({ title: 'Scheduled item', sec: 30, startsAt: Date.now() + 2500 });
    check('a scheduled auction does not start yet', a.status === 'scheduled', a.status);
    const pre = await post('wbid', { ...vs[0], auction: a.id, amt: 5000 });
    check('it takes pre-bids before it opens', pre.status === 200 && pre.yourMax === 5000, pre.error);
    const pre2 = await post('wbid', { ...vs[1], auction: a.id, amt: 2500 });
    check('a second pre-bid resolves against the first', pre2.auction?.top?.name === 'Bidder0' && pre2.auction?.top?.amt === 3000, JSON.stringify(pre2.auction?.top));
    await sleep(2800);
    const open = await feedAuction();
    check('it opens by itself when its time comes', open.status === 'live', open.status);
    check('…with the pre-bids already resolved', open.top?.name === 'Bidder0' && open.top?.amt === 3000, JSON.stringify(open.top));
    check('…and a fresh clock', open.endsAt > Date.now() + 20_000);
  } catch (e) {
    check('suite ran', false, e && e.message);
  }
  srv.kill();
  console.log(ok ? '\nformats: all checks passed' : '\nFAIL formats');
  process.exit(ok ? 0 : 1);
})();
