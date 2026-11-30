// Price Is Live: guess validation, the winner rule and its tie-break, discount issuance, and the
// no-purchase-necessary rule -- which is the one with legal weight, so it is enforced rather than asserted in prose.
const { spawn } = require('node:child_process');
const path = require('node:path');
const P = require('../lib/price-game');

const PORT = 8093;
const CODE = 'gather-pricegame1';
const post = (a, b) => fetch(`http://127.0.0.1:${PORT}/api/studio?action=${a}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
const feed = () => fetch(`http://127.0.0.1:${PORT}/api/studio?action=wfeed&studio=${CODE}`).then((r) => r.json());
const waitUp = () => new Promise((res, rej) => { const until = Date.now() + 10000; const t = () => fetch(`http://127.0.0.1:${PORT}/`).then(res).catch(() => (Date.now() > until ? rej(new Error('server did not start')) : setTimeout(t, 200))); t(); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };

const env = { ...process.env, PORT: String(PORT), ALLOW_ANON_STUDIOS: '1', GATHER_RELAY: 'off' };
for (const k of ['REDIS_URL', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'STRIPE_SECRET_KEY']) delete env[k];
const srv = spawn(process.execPath, ['server.js'], { cwd: path.resolve(__dirname, '..'), env, stdio: 'ignore' });

(async () => {
  try {
    // ---------------------------------------------------------------- the rule, with no server
    const gs = [
      { vid: 'a', name: 'Ana', cents: 3000, at: 1 },
      { vid: 'b', name: 'Ben', cents: 4500, at: 2 },
      { vid: 'c', name: 'Cy', cents: 4000, at: 3 },
      { vid: 'd', name: 'Dee', cents: 4000, at: 4 },
    ];
    check('closest without going over wins', P.pickWinner(4200, gs)?.name === 'Cy');
    check('a tie goes to whoever guessed first', P.pickWinner(4200, gs)?.vid === 'c', JSON.stringify(P.pickWinner(4200, gs)));
    check('going over does not win, however close', P.pickWinner(4400, gs)?.name === 'Cy', JSON.stringify(P.pickWinner(4400, gs)));
    check('an exact guess wins', P.pickWinner(4500, gs)?.name === 'Ben');
    check('everyone over means no winner, not a nearest-miss', P.pickWinner(2000, gs) === null);
    check('no guesses means no winner', P.pickWinner(1000, []) === null);
    check('a free guess of zero is still a guess', P.pickWinner(1000, [{ vid: 'z', name: 'Zed', cents: 0, at: 1 }])?.name === 'Zed');
    const code1 = P.prizeCode(), code2 = P.prizeCode();
    check('prize codes are readable aloud and unique-ish', /^PIL-[A-HJ-NP-Z2-9]{6}$/.test(code1) && code1 !== code2, `${code1} ${code2}`);
    check('…with no look-alike characters', !/[IO01]/.test(code1.slice(4)), code1);

    // ---------------------------------------------------------------- the round
    await waitUp();
    const h = await post('join', { studio: CODE, dev: 'p'.repeat(24), name: 'Host', intent: 'create' });
    const hostOp = (op) => post('send', { studio: CODE, id: h.id, tok: h.tok, ops: [op] });
    const gameOf = (r) => r.results?.find((x) => x.type === 'pricegame')?.pricegame;
    const vs = [];
    for (let i = 0; i < 5; i++) { const v = await post('whello', { studio: CODE, name: `Player${i}` }); vs.push({ studio: CODE, vid: v.vid, vtok: v.vtok }); }

    const noRound = await post('wguess', { ...vs[0], game: 'nope', cents: 1000 });
    check('you cannot guess when no round is running', noRound.status === 409, noRound.error);

    let g = gameOf(await hostOp({ type: 'pricegame', act: 'start', title: 'Vintage lamp', actualCents: 4200, prizePct: 15, secs: 60 }));
    check('the host can start a round', g?.status === 'open' && g.players === 0, JSON.stringify(g?.status));
    check('THE REAL PRICE NEVER LEAVES THE SERVER while the round is open', g.actualCents === null && !JSON.stringify(await feed()).includes('4200'), JSON.stringify(g).slice(0, 160));

    // Uses a player who takes no further part: one guess each means a probe here would eat their real one.
    const bad = await post('wguess', { ...vs[4], game: g.id, cents: -5 });
    check('a negative guess is clamped to a free guess of zero, not an error', bad.status === 200 && bad.cents === 0, JSON.stringify(bad));

    await post('wguess', { ...vs[0], game: g.id, cents: 3000 });
    await post('wguess', { ...vs[1], game: g.id, cents: 4500 });
    await post('wguess', { ...vs[2], game: g.id, cents: 4000 });
    await sleep(20);
    await post('wguess', { ...vs[3], game: g.id, cents: 4000 });
    const dupe = await post('wguess', { ...vs[0], game: g.id, cents: 4100 });
    check('one guess each: no second bite after seeing how it is going', dupe.status === 409 && /already guessed/.test(dupe.error || ''), dupe.error);

    const open = (await feed()).pricegame;
    check('while open, nobody can see anyone else’s guess', open.board.every((b) => b.cents === undefined), JSON.stringify(open.board));
    check('…but the player count is public, which is the hook', open.players === 5, String(open.players));

    const done = gameOf(await hostOp({ type: 'pricegame', act: 'close' }));
    check('closing picks closest-without-going-over', done.winner?.name === 'Player2' && done.winner.cents === 4000, JSON.stringify(done.winner));
    check('…and the earlier of the tied guesses took it', done.winner?.name !== 'Player3');
    check('the real price is revealed once it is over', done.actualCents === 4200, String(done.actualCents));
    check('the board reveals every guess, nearest first, with the over-guesses last',
      done.board[0].cents === 4000 && done.board.at(-1).over === true, JSON.stringify(done.board.map((b) => [b.cents, b.over])));
    const chat = (await feed()).chat || [];
    check('the result is announced with the real price', chat.some((m) => /4200|\$42/.test(m.text || '') && /Player2/.test(m.text || '')), JSON.stringify(chat.slice(-1)));

    const late = await post('wguess', { ...vs[3], game: done.id, cents: 4100 });
    check('nobody can guess after it closes', late.status === 409, late.error);

    // ---------------------------------------------------------------- no purchase necessary
    check('the winner never bought anything in this test, and still won', done.winner?.name === 'Player2');
    // Behaviour, not a word search: an earlier version of this grepped the source and matched the module's own
    // comments, which mention "bought" and "purchase". What matters is that spending cannot tilt the result.
    const bigSpender = { vid: 'rich', name: 'Rich', cents: 3900, at: 1, orders: 99, spentCents: 500000, paid: true };
    const broke = { vid: 'broke', name: 'Skint', cents: 4100, at: 2, orders: 0, spentCents: 0, paid: false };
    check('a player who has never bought anything beats a big spender on a closer guess',
      P.pickWinner(4200, [bigSpender, broke])?.name === 'Skint', JSON.stringify(P.pickWinner(4200, [bigSpender, broke])));
    check('the winner rule pulls in nothing that could know about orders',
      !/require\(/.test(require('node:fs').readFileSync(path.resolve(__dirname, '..', 'lib', 'price-game.js'), 'utf8')));
    check('the prize is a discount, never money', done.prizePct === 15 && !JSON.stringify(done).includes('payout'));

    // ---------------------------------------------------------------- everyone over
    await hostOp({ type: 'pricegame', act: 'clear' });
    g = gameOf(await hostOp({ type: 'pricegame', act: 'start', title: 'Cheap pen', actualCents: 100, prizePct: 10, secs: 60 }));
    await post('wguess', { ...vs[0], game: g.id, cents: 5000 });
    await post('wguess', { ...vs[1], game: g.id, cents: 200 });
    const flop = gameOf(await hostOp({ type: 'pricegame', act: 'close' }));
    check('when everyone goes over there is no winner', flop.winner === null, JSON.stringify(flop.winner));
    check('…and the chat says so plainly', ((await feed()).chat || []).some((m) => /Everyone went over/.test(m.text || '')));
  } catch (e) {
    check('suite ran', false, e && e.message);
  }
  srv.kill();
  console.log(ok ? '\npricegame: all checks passed' : '\nFAIL pricegame');
  process.exit(ok ? 0 : 1);
})();
