// Scheduled drops: scarcity that holds under load, a per-buyer limit, and a waitlist that offers released stock to
// the next person for a short window.
//
// The one that matters is oversell. A hundred people tap Buy on the same instant and the shop must sell exactly the
// stock it had -- not one more. STORE_LATENCY_MS gives every store call a random delay so the race is real against
// the in-memory store, the way it would be against a network Redis.
const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT = 8094;
const CODE = 'gather-drops0001';
const post = (a, b) => fetch(`http://127.0.0.1:${PORT}/api/studio?action=${a}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
const feed = () => fetch(`http://127.0.0.1:${PORT}/api/studio?action=wfeed&studio=${CODE}`).then((r) => r.json());
const waitUp = () => new Promise((res, rej) => { const until = Date.now() + 10000; const t = () => fetch(`http://127.0.0.1:${PORT}/`).then(res).catch(() => (Date.now() > until ? rej(new Error('server did not start')) : setTimeout(t, 200))); t(); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };

const env = { ...process.env, PORT: String(PORT), ALLOW_ANON_STUDIOS: '1', GATHER_RELAY: 'off', STORE_LATENCY_MS: '8', GATHER_OFFER_MS: '1500' };
for (const k of ['REDIS_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'STRIPE_SECRET_KEY']) delete env[k];
const srv = spawn(process.execPath, ['server.js'], { cwd: path.resolve(__dirname, '..'), env, stdio: 'ignore' });

(async () => {
  try {
    await waitUp();
    const h = await post('join', { studio: CODE, dev: 'd'.repeat(24), name: 'Host', intent: 'create' });
    const hostOp = (op) => post('send', { studio: CODE, id: h.id, tok: h.tok, ops: [op] });
    const dropOf = (r) => r.results?.find((x) => x.type === 'drop')?.drop;

    const vs = [];
    for (let i = 0; i < 100; i++) { const v = await post('whello', { studio: CODE, name: `Fan${i}` }); vs.push({ studio: CODE, vid: v.vid, vtok: v.vtok }); }

    // ---------------------------------------------------------------- 100 buyers, 10 units
    let d = dropOf(await hostOp({ type: 'drop', act: 'start', title: 'Limited hoodie', stock: 10, perBuyer: 1 }));
    check('the host can open a drop', d?.status === 'open' && d.stock === 10, JSON.stringify(d));
    const rush = await Promise.all(vs.map((v) => post('wdropbuy', { ...v, qty: 1 })));
    const got = rush.filter((r) => r.status === 200), missed = rush.filter((r) => r.status === 409);
    check('exactly the stock is sold, never one more', got.length === 10, `${got.length} sold, ${missed.length} refused`);
    // Two answers are both right here: the ones that raced the last unit are told it sold out, and the ones that
    // arrived after the drop closed itself are told it finished.
    check('everyone else is turned away, and told why', missed.length === 90 && missed.every((r) => /sold out|finished/i.test(r.error || '')), missed[0]?.error);
    const after = (await feed()).drop;
    check('stock lands on zero, not below', after.stock === 0 && after.sold === 10, JSON.stringify({ s: after.stock, sold: after.sold }));
    check('the drop closes itself when it empties', after.status === 'done', after.status);

    // ---------------------------------------------------------------- per-buyer limit
    await hostOp({ type: 'drop', act: 'close' });
    await hostOp({ type: 'drop', act: 'clear' });
    d = dropOf(await hostOp({ type: 'drop', act: 'start', title: 'Two each', stock: 10, perBuyer: 2 }));
    check('one buyer may take up to the limit', (await post('wdropbuy', { ...vs[0], qty: 2 })).status === 200);
    const over = await post('wdropbuy', { ...vs[0], qty: 1 });
    check('…and not one more', over.status === 409 && /limited to 2/.test(over.error || ''), over.error);
    const greedy = await post('wdropbuy', { ...vs[1], qty: 3 });
    check('a single oversized order is refused outright', greedy.status === 409, greedy.error);
    check('a refused order takes no stock', (await feed()).drop.stock === 8, String((await feed()).drop.stock));

    // ---------------------------------------------------------------- waitlist
    await hostOp({ type: 'drop', act: 'close' });
    await hostOp({ type: 'drop', act: 'clear' });
    d = dropOf(await hostOp({ type: 'drop', act: 'start', title: 'Sold out fast', stock: 1, perBuyer: 1 }));
    await post('wdropbuy', { ...vs[0], qty: 1 });
    check('it is gone', (await feed()).drop.status === 'done');
    check('…but the waitlist is still open, which is the point of one', !(await feed()).drop.ended);
    const w1 = await post('wdropwait', { ...vs[1] });
    const w2 = await post('wdropwait', { ...vs[2] });
    check('viewers can queue for returned stock', w1.place === 1 && w2.place === 2, JSON.stringify([w1.place, w2.place]));
    check('joining the queue twice keeps your place', (await post('wdropwait', { ...vs[1] })).place === 1);
    check('nothing is offered while there is nothing to offer', !(await feed()).drop.offer);

    const rel = dropOf(await hostOp({ type: 'drop', act: 'release', qty: 1 }));
    check('released stock is offered to the first in line', rel.offer?.name === 'Fan1', JSON.stringify(rel.offer));
    check('…and is held OUT of stock, so nobody else can take it', rel.stock === 0, String(rel.stock));
    const jumper = await post('wdropbuy', { ...vs[5], qty: 1 });
    check('someone else cannot buy the held unit', jumper.status === 409, jumper.error);
    const taken = await post('wdropbuy', { ...vs[1], qty: 1 });
    check('the person offered it can take it', taken.status === 200, taken.error);
    check('…and the offer is spent', !(await feed()).drop.offer);

    // ---------------------------------------------------------------- offer expiry
    await hostOp({ type: 'drop', act: 'close' });
    await hostOp({ type: 'drop', act: 'clear' });
    d = dropOf(await hostOp({ type: 'drop', act: 'start', title: 'Expiry', stock: 0, perBuyer: 1 }));
    await post('wdropwait', { ...vs[3] });
    await post('wdropwait', { ...vs[4] });
    const offered = dropOf(await hostOp({ type: 'drop', act: 'release', qty: 1 }));
    check('the first in line is offered it', offered.offer?.name === 'Fan3', JSON.stringify(offered.offer));
    check('the offer stands while it is live', dropOf(await hostOp({ type: 'drop', act: 'get' })).offer?.name === 'Fan3');
    await sleep(1800); // GATHER_OFFER_MS is 1500 in this suite
    const rolled = (await feed()).drop;
    check('an offer nobody takes expires and moves down the queue', rolled.offer?.name === 'Fan4', JSON.stringify(rolled.offer));
    check('…and the unit is still held, not lost or double-counted', rolled.stock === 0, String(rolled.stock));
    const late = await post('wdropbuy', { ...vs[3], qty: 1 });
    check('whoever let it lapse cannot still take it', late.status === 409, late.error);
    const next = await post('wdropbuy', { ...vs[4], qty: 1 });
    check('the next person can', next.status === 200, next.error);
  } catch (e) {
    check('suite ran', false, e && e.message);
  }
  srv.kill();
  console.log(ok ? '\ndrops: all checks passed' : '\nFAIL drops');
  process.exit(ok ? 0 : 1);
})();
