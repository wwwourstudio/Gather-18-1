// Group buys: tier arithmetic, and the authorise -> capture / release flow against a stand-in Stripe.
//
// The money question this has to answer is "was anyone charged the wrong amount, or charged at all when the group
// did not go ahead" -- so the mock records every capture and cancel, and the test asserts on those, not on what
// gather says it did.
const http = require('node:http');
const { spawn } = require('node:child_process');
const path = require('node:path');
const G = require('../lib/group-buy');

const PORT = 8098, MOCK = 8095;
const post = (a, b) => fetch(`http://127.0.0.1:${PORT}/api/studio?action=${a}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
const feed = () => fetch(`http://127.0.0.1:${PORT}/api/studio?action=wfeed&studio=${CODE}`).then((r) => r.json());
const waitUp = () => new Promise((res, rej) => { const until = Date.now() + 10000; const t = () => fetch(`http://127.0.0.1:${PORT}/`).then(res).catch(() => (Date.now() > until ? rej(new Error('server did not start')) : setTimeout(t, 200))); t(); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CODE = 'gather-groupbuy01';

let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };

// ---- stand-in Stripe: remembers how each session was created and every capture/cancel
const sessions = new Map(); // id -> { manual, amount }
const captures = [];        // { intent, amount }
const cancels = [];         // intent
let n = 0;
const mock = http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    const p = new URLSearchParams(body);
    if (req.method === 'POST' && req.url === '/v1/accounts') return send({ id: 'acct_gb' });
    if (req.method === 'POST' && req.url === '/v1/account_links') return send({ url: 'https://connect.stripe.com/setup/e/gb' });
    if (req.method === 'GET' && req.url.startsWith('/v1/accounts/')) return send({ id: 'acct_gb', charges_enabled: true });
    if (req.method === 'POST' && req.url === '/v1/checkout/sessions') {
      n++; const id = 'cs_gb_' + n;
      sessions.set(id, { manual: p.get('payment_intent_data[capture_method]') === 'manual', amount: Number(p.get('line_items[0][price_data][unit_amount]') || 0) });
      return send({ id, client_secret: id + '_secret' });
    }
    const cap = req.url.match(/^\/v1\/payment_intents\/([^/]+)\/capture/);
    if (req.method === 'POST' && cap) { captures.push({ intent: cap[1], amount: Number(p.get('amount_to_capture') || 0) }); return send({ id: cap[1], status: 'succeeded' }); }
    const can = req.url.match(/^\/v1\/payment_intents\/([^/]+)\/cancel/);
    if (req.method === 'POST' && can) { cancels.push(can[1]); return send({ id: can[1], status: 'canceled' }); }
    const ses = req.url.match(/^\/v1\/checkout\/sessions\/([^?]+)/);
    if (req.method === 'GET' && ses) return send({ id: ses[1], payment_status: 'unpaid', status: 'complete', payment_intent: 'pi_' + ses[1] });
    res.writeHead(404); res.end('{}');
  });
});

const env = { ...process.env, PORT: String(PORT), ALLOW_ANON_STUDIOS: '1', GATHER_RELAY: 'off', STRIPE_SECRET_KEY: 'sk_test_mock', STRIPE_PUBLISHABLE_KEY: 'pk_test_mock', STRIPE_API_BASE: `http://127.0.0.1:${MOCK}` };
for (const k of ['REDIS_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN']) delete env[k];
const srv = spawn(process.execPath, ['server.js'], { cwd: path.resolve(__dirname, '..'), env, stdio: 'ignore' });

(async () => {
  try {
    // ---------------------------------------------------------------- tier arithmetic, no server needed
    const tiers = [{ qty: 1, cents: 4000 }, { qty: 20, cents: 3500 }, { qty: 50, cents: 3000 }];
    check('below the first threshold everyone pays full price', G.priceFor(0, tiers) === 4000 && G.priceFor(19, tiers) === 4000);
    check('the tier applies the moment it is reached, not after', G.priceFor(20, tiers) === 3500 && G.priceFor(49, tiers) === 3500);
    check('the cheapest tier holds however many more join', G.priceFor(50, tiers) === 3000 && G.priceFor(5000, tiers) === 3000);
    check('the next tier says how many more are needed', G.nextTier(19, tiers)?.need === 1 && G.nextTier(20, tiers)?.need === 30);
    check('there is no next tier once the cheapest is unlocked', G.nextTier(50, tiers) === null);
    check('everyone is authorised at the top price', G.topPrice(tiers) === 4000);
    check('a tier that is not cheaper is dropped', G.normalizeTiers([{ qty: 1, cents: 4000 }, { qty: 10, cents: 4000 }, { qty: 20, cents: 4500 }]).length === 1);
    check('a repeated threshold is dropped', G.normalizeTiers([{ qty: 1, cents: 4000 }, { qty: 1, cents: 3000 }]).length === 1);
    check('tiers given out of order are sorted', G.normalizeTiers([{ qty: 50, cents: 3000 }, { qty: 1, cents: 4000 }])[0].qty === 1);
    check('under the minimum nobody buys', G.settle(4, tiers, 10).go === false);
    check('…and the reason says the numbers', /needed 10 .* got 4/.test(G.settle(4, tiers, 10).reason), G.settle(4, tiers, 10).reason);
    check('exactly the minimum goes ahead', G.settle(10, tiers, 10).go === true && G.settle(10, tiers, 10).cents === 4000);
    check('the group pays the tier it reached', G.settle(25, tiers, 10).cents === 3500);
    // 10 buyers between the qty-1 and qty-20 tiers is (10-1)/19 = 0.47, not half way.
    check('progress fills towards the next tier', Math.abs(G.progress(10, tiers) - 9 / 19) < 1e-9 && G.progress(50, tiers) === 1, String(G.progress(10, tiers)));
    check('no tiers means no sale', G.settle(100, [], 1).go === false);

    // ---------------------------------------------------------------- the real flow
    await new Promise((r) => mock.listen(MOCK, r));
    await waitUp();
    const h = await post('join', { studio: CODE, dev: 'g'.repeat(24), name: 'Host', intent: 'create' });
    const hostOp = (op) => post('send', { studio: CODE, id: h.id, tok: h.tok, ops: [op] });
    const gbOf = (r) => r.results?.find((x) => x.type === 'groupbuy')?.groupbuy;
    await post('payCard', { studio: CODE, id: h.id, tok: h.tok, op: 'connect', origin: `http://127.0.0.1:${PORT}` });
    await post('payCard', { studio: CODE, id: h.id, tok: h.tok, op: 'status' });

    const vs = [];
    for (let i = 0; i < 4; i++) { const v = await post('whello', { studio: CODE, name: `Buyer${i}` }); vs.push({ studio: CODE, vid: v.vid, vtok: v.vtok }); }

    let gb = gbOf(await hostOp({ type: 'groupbuy', act: 'start', title: 'Hoodie', tiers: [{ qty: 1, cents: 4000 }, { qty: 2, cents: 3500 }], minQty: 2, mins: 10 }));
    check('the host can start a group buy', gb?.status === 'open' && gb.top === 4000, JSON.stringify(gb?.status));
    await hostOp({ type: 'groupbuy', act: 'cancel' });
    await hostOp({ type: 'groupbuy', act: 'clear' });
    const thin = await hostOp({ type: 'groupbuy', act: 'start', tiers: [{ qty: 1, cents: 4000 }] });
    check('one tier is not a group buy', /at least one cheaper tier/.test(thin.results?.find((x) => x.type === 'error')?.message || ''), JSON.stringify(thin.results));
    gb = gbOf(await hostOp({ type: 'groupbuy', act: 'start', title: 'Hoodie', tiers: [{ qty: 1, cents: 4000 }, { qty: 2, cents: 3500 }], minQty: 2, mins: 10 }));

    // authorise
    const j0 = await post('wgroupjoin', { ...vs[0], group: gb.id });
    check('joining opens a checkout', j0.status === 200 && !!j0.clientSecret, j0.error);
    check('…held at the TOP tier, not the hoped-for one', j0.hold === 4000, String(j0.hold));
    const created = [...sessions.values()].at(-1);
    check('…and the hold is a manual capture, so no money moves yet', created.manual === true && created.amount === 4000, JSON.stringify(created));
    const again = await post('wgroupjoin', { ...vs[0], group: gb.id });
    check('joining twice is still one commitment', again.already === true);

    check('an unfinished authorisation does not count yet', (await feed()).groupbuy?.count === 0, JSON.stringify((await feed()).groupbuy?.count));
    await post('wgroupdone', { ...vs[0] });
    check('once authorised the buyer counts', (await feed()).groupbuy?.count === 1);
    check('…and the price has not dropped on one buyer', (await feed()).groupbuy?.price === 4000);
    check('…and viewers are told what the next tier needs', (await feed()).groupbuy?.next?.need === 1);

    await post('wgroupjoin', { ...vs[1], group: gb.id });
    await post('wgroupdone', { ...vs[1] });
    const two = (await feed()).groupbuy;
    check('the second buyer unlocks the cheaper tier', two.count === 2 && two.price === 3500, JSON.stringify({ c: two.count, p: two.price }));
    check('no payment intent or viewer id ever reaches viewers', !JSON.stringify(two).includes('pi_') && !JSON.stringify(two).includes(vs[0].vid));

    // capture
    captures.length = 0; cancels.length = 0;
    const closed = gbOf(await hostOp({ type: 'groupbuy', act: 'close' }));
    check('closing settles the group', closed.status === 'done' && closed.settled.go === true, JSON.stringify(closed.settled));
    check('everyone is captured, once each', captures.length === 2, JSON.stringify(captures));
    check('…at the tier the group reached, not what they authorised', captures.every((c) => c.amount === 3500), JSON.stringify(captures));
    check('nothing was released', cancels.length === 0);
    const sold = (await post('send', { studio: CODE, id: h.id, tok: h.tok, ops: [{ type: 'orders', act: 'list' }] })).results?.find((x) => x.type === 'orders');
    check('both orders are paid at the group price', sold.orders.filter((o) => o.status === 'paid' && o.cents === 3500).length === 2, JSON.stringify(sold.orders.map((o) => [o.status, o.cents])));

    const late = await post('wgroupjoin', { ...vs[2], group: closed.id });
    check('nobody can join a closed group buy', late.status === 409, late.error);
    await hostOp({ type: 'groupbuy', act: 'clear' });

    // release
    captures.length = 0; cancels.length = 0;
    gb = gbOf(await hostOp({ type: 'groupbuy', act: 'start', title: 'Rare jacket', tiers: [{ qty: 1, cents: 9000 }, { qty: 5, cents: 7000 }], minQty: 5, mins: 10 }));
    await post('wgroupjoin', { ...vs[0], group: gb.id });
    await post('wgroupdone', { ...vs[0] });
    await post('wgroupjoin', { ...vs[1], group: gb.id });   // never finishes authorising
    const flop = gbOf(await hostOp({ type: 'groupbuy', act: 'close' }));
    check('under the minimum the group does not go ahead', flop.settled.go === false, JSON.stringify(flop.settled));
    check('nobody is charged a penny', captures.length === 0, JSON.stringify(captures));
    check('the authorisation is released', cancels.length === 1, JSON.stringify(cancels));
    check('…and an unfinished authorisation is not released either, there is nothing to release', flop.settled.count === 1, String(flop.settled.count));
    await hostOp({ type: 'groupbuy', act: 'clear' });

    // close-time edges
    captures.length = 0; cancels.length = 0;
    gb = gbOf(await hostOp({ type: 'groupbuy', act: 'start', title: 'Quick one', tiers: [{ qty: 1, cents: 2000 }, { qty: 2, cents: 1500 }], minQty: 1, mins: 1 }));
    await post('wgroupjoin', { ...vs[0], group: gb.id });
    await post('wgroupdone', { ...vs[0] });
    const first = gbOf(await hostOp({ type: 'groupbuy', act: 'close' }));
    const capturedOnce = captures.length;
    const second = gbOf(await hostOp({ type: 'groupbuy', act: 'close' }));
    check('closing twice does not charge twice', captures.length === capturedOnce && capturedOnce === 1, JSON.stringify(captures));
    check('…and the settled result does not change', JSON.stringify(first.settled.go) === JSON.stringify(second.settled.go));
    check('a one-buyer group at minimum 1 pays the full price', captures[0].amount === 2000, JSON.stringify(captures[0]));
    await hostOp({ type: 'groupbuy', act: 'clear' });

    // the host can call it off
    captures.length = 0; cancels.length = 0;
    gb = gbOf(await hostOp({ type: 'groupbuy', act: 'start', title: 'Cancelled', tiers: [{ qty: 1, cents: 3000 }, { qty: 2, cents: 2500 }], minQty: 1, mins: 10 }));
    await post('wgroupjoin', { ...vs[0], group: gb.id });
    await post('wgroupdone', { ...vs[0] });
    const killed = gbOf(await hostOp({ type: 'groupbuy', act: 'cancel' }));
    check('cancelling releases even though the minimum was met', killed.settled.go === false && cancels.length === 1 && captures.length === 0, JSON.stringify({ s: killed.settled, c: cancels.length }));
  } catch (e) {
    check('suite ran', false, e && e.message);
  }
  srv.kill(); mock.close();
  console.log(ok ? '\ngroupbuy: all checks passed' : '\nFAIL groupbuy');
  process.exit(ok ? 0 : 1);
})();
