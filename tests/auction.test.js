// Live auction, giveaway, shoutout and raid, end to end in two browsers: the host runs them from the studio
// panels, a viewer bids / enters from the action bar under the video on the watch page.
const { chromium } = require('playwright');
const SP = process.argv[2] || '/tmp';
const BASE = process.env.GATHER_URL || 'http://localhost:8080';
const ARGS = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'];
let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };
const wait = (p, fn, arg, ms = 12000) => p.waitForFunction(fn, arg, { timeout: ms, polling: 150 }).then(() => true).catch(() => false);
const signUp = async (page, name) => {
  if (!(await page.isVisible('#wSignDlg'))) {
    await page.waitForFunction(() => document.querySelector('#wText')?.readOnly);
    await page.click('#wText'); // current visible signed-out composer opens the account dialog
  }
  await page.waitForSelector('#wSignDlg[open]');
  if (!(await page.isVisible('#wSignNameRow'))) await page.click('#wSignMode');
  await page.fill('#wSignName', name); await page.fill('#wSignEmail', `${name.toLowerCase()}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.com`);
  await page.fill('#wSignPass', 'correct horse battery'); await page.check('#wSignAgree'); await page.click('#wSignGo');
  await page.waitForFunction((name) => !document.querySelector('#wSignDlg').open && !document.querySelector('#wText').readOnly && document.querySelector('#wAcctLabel')?.textContent === name, name, { timeout: 10000 });
};

(async () => {
  const browser = await chromium.launch({ args: ARGS });
  const errs = [];
  const mk = async (vp = { width: 1440, height: 900 }) => { const p = await (await browser.newContext({ viewport: vp })).newPage(); p.on('pageerror', (e) => errs.push(e.message)); return p; };
  try {
    const a = await mk();
    await a.goto(BASE + '/'); await a.click('#enterStage'); await a.click('#wGo'); await a.waitForSelector('#enterDlg[open]'); await a.fill('#enterName', 'Alex Host'); await a.click('#enterGo');
    await a.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 15000 }); const code = (await a.evaluate(() => window.__gather.studio)).trim(); await a.keyboard.press('Escape');

    const v = await mk({ width: 390, height: 844 });
    await v.goto(`${BASE}/w/${code}`);
    await signUp(v, 'Jordan');

    // 1 Auction from the Shop panel; the viewer bids from the bar under the video.
    await a.click('[data-tab="shop"]');
    check('the Shop panel has jump chips for the new sections', await a.isVisible('.panel[data-panel="shop"] .ph-chip[data-sec="shop-auction"]'));
    // Checked here, before the auction starts: #auSetup (which holds the switch) collapses once one is live.
    check('host: the panel has the "buttons, not on video" switch, on by default',
      await a.isVisible('#auButtons') && await a.isChecked('#auButtons'));

    // Format: only the fields a format needs are shown, and a flash sale is not an auction at all.
    check('host: standard shows the anti-snipe fields and hides buy-it-now',
      await a.isVisible('#auSoft') && !(await a.isVisible('#auBuyNow')));
    await a.selectOption('#auFormat', 'buynow');
    check('host: buy-it-now shows its price and threshold, and drops anti-snipe',
      await a.isVisible('#auBuyNow') && await a.isVisible('#auBuyPct') && !(await a.isVisible('#auSoft')));
    check('host: the hidden reserve is offered on buy-it-now too', await a.isVisible('#auReserve'));
    await a.selectOption('#auFormat', 'sudden');
    check('host: sudden death drops the anti-snipe fields', !(await a.isVisible('#auSoft')));
    await a.selectOption('#auFormat', 'flash');
    check('host: a flash sale asks for a sale price, not a starting bid', await a.isVisible('#auFlashPrice') && !(await a.isVisible('#auSoft')));
    await a.selectOption('#auFormat', 'standard');
    check('host: back to standard brings the bidding fields back', await a.isVisible('#auSoft') && !(await a.isVisible('#auFlashPrice')));

    // Group buys and drops: the host controls exist and drive the server, which until now they could not.
    check('host: the Shop panel has a group buy section', await a.isVisible('#gbSetup'));
    await a.fill('#gbTitle', 'Crew hoodie');
    await a.fill('#gbP1', '$40'); await a.fill('#gbQ2', '2'); await a.fill('#gbP2', '$35');
    await a.click('#gbGo');
    check('host: opening a group buy shows it live', await wait(a, () => !document.querySelector('#gbLive').hidden && /Crew hoodie/.test(document.querySelector('#gbLiveTitle').textContent)));
    check('host: it reports where the price is and what unlocks next',
      await wait(a, () => /0 in at \$40 · 2 more for \$35/.test(document.querySelector('#gbState').textContent || '')),
      await a.textContent('#gbState'));
    // armConfirm buttons require a two-tap inline confirmation
    await a.click('#gbCancel');
    await a.click('#gbCancel');
    check('host: cancelling says nobody was charged', await wait(a, () => /Nobody was charged/.test(document.querySelector('#gbState').textContent || '')), await a.textContent('#gbState'));
    await a.click('#gbClear');

    check('host: the Shop panel has a drop section', await a.isVisible('#drSetup'));
    await a.fill('#drTitle', 'Limited tee'); await a.fill('#drStock', '3'); await a.fill('#drPer', '1');
    await a.click('#drGo');
    check('host: the drop goes live with its stock', await wait(a, () => !document.querySelector('#drLive').hidden && /3 left/.test(document.querySelector('#drLeft').textContent || '')), await a.textContent('#drLeft'));
    await a.click('#drClose');
    await a.click('#drClose');
    check('host: closing the drop says so', await wait(a, () => /Closed/.test(document.querySelector('#drState').textContent || '')), await a.textContent('#drState'));
    await a.click('#drClear');

    // Price is live: the host types the real price and it must not reach a viewer until the round closes.
    check('host: the Shop panel has the price game', await a.isVisible('#pgSetup'));
    await a.fill('#pgTitle', 'Vintage lamp'); await a.fill('#pgActual', '$42');
    await a.click('#pgGo');
    check('host: the round goes live', await wait(a, () => !document.querySelector('#pgLive').hidden && /Vintage lamp/.test(document.querySelector('#pgLiveTitle').textContent || '')));
    check('host: it reports guesses in, and that nobody can see them', await wait(a, () => /0 guesses in/.test(document.querySelector('#pgState').textContent || '')), await a.textContent('#pgState'));
    check('viewer: is asked what it costs, with no answer in sight',
      await wait(v, () => { const t = document.querySelector('#wActs')?.textContent || ''; return /What does Vintage lamp cost\?/.test(t) && !/\$42/.test(t); }));
    // No purchase necessary has to be ON THE CARD, not implied by the absence of a price. Asserted on the row the
    // viewer actually sees, because .wv-act-s truncates with an ellipsis and this is the clause that must survive.
    check('viewer: the card says entering is free and the prize is a discount',
      await wait(v, () => { const t = document.querySelector('#wActs [data-kind="pricegame"]')?.textContent || ''; return /Free to play/.test(t) && /% off/.test(t); }),
      await v.textContent('#wActs [data-kind="pricegame"]'));
    await v.fill('#wActs [data-kind="pricegame"] input.input', '40');
    await v.click('#wActs [data-kind="pricegame"] .btn.primary');
    check('viewer: the guess is locked in and shown back', await wait(v, () => /You said \$40/.test(document.querySelector('#wActs')?.textContent || '')));
    check('host: the guess is counted', await wait(a, () => /1 guess in/.test(document.querySelector('#pgState').textContent || '')), await a.textContent('#pgState'));
    await a.click('#pgClose');
    check('host: closing reveals the price and the winner', await wait(a, () => /guessed \$40 — it was \$42/.test(document.querySelector('#pgState').textContent || '')), await a.textContent('#pgState'));
    check('viewer: sees they won and what they get', await wait(v, () => /15% off/.test(document.querySelector('#wActs')?.textContent || '')));
    await a.click('#pgClear');
    await a.fill('#auTitle', 'Signed vinyl'); await a.fill('#auStart', '$10'); await a.fill('#auInc', '$5'); await a.selectOption('#auSec', '120'); await a.click('#auGo');
    check('host: auction is live in the panel', await wait(a, () => !document.querySelector('#auLive').hidden));
    check('viewer: the auction appears under the video', await wait(v, () => /Signed vinyl · \$10/.test(document.querySelector('#wActs')?.textContent || '')));
    // One tap is the next increment and pays exactly that. A maximum is a separate, deliberate control -- these
    // used to be two look-alike "Bid $X" buttons where the second quietly meant "my ceiling is $X".
    const btns = await v.$$eval('#wActs [data-kind="auction"] button', (b) => b.map((x) => x.textContent));
    check('viewer: one tap bids the next increment, and Set max is its own control',
      btns.length === 2 && btns[0] === 'Bid $10' && /Set max/.test(btns[1]), JSON.stringify(btns));
    await v.click('#wActs [data-kind="auction"] .btn.primary'); // Bid $10
    check('viewer: bidding makes them the leader', await wait(v, () => /You’re winning/.test(document.querySelector('#wActs').textContent)));
    check('viewer: a one-tap bid pays exactly what the button said', await wait(v, () => /Signed vinyl · \$10/.test(document.querySelector('#wActs').textContent)), await v.textContent('#wActs'));
    check('viewer: the auction card is pinned above the chat, with who leads', await wait(v, () => { const c = document.querySelector('#wCards [data-card="act"]'); return !!c && /Auction/.test(c.textContent) && /Jordan leads/.test(c.textContent) && /Bid now/.test(c.textContent); }));
    check('…in the chat column, not inside the hidden Live tab', await v.evaluate(() => {
      const cards = document.querySelector('#wCards');
      const panel = document.querySelector('#wStagePanel');
      return !!cards && !!panel && cards.classList.contains('wv-pinned') && !panel.contains(cards)
        && !!document.querySelector('#wMsgs') && !!(cards.compareDocumentPosition(document.querySelector('#wMsgs')) & Node.DOCUMENT_POSITION_FOLLOWING);
    }), 'pinned, outside #wStagePanel, and before #wMsgs');
    check('…and visible while the Chat tab is active', await v.evaluate(() => {
      const c = document.querySelector('#wCards');
      return !!c && getComputedStyle(c).display !== 'none' && c.getBoundingClientRect().height > 0;
    }));
    check('host: the panel shows who leads', await wait(a, () => /Jordan leads/.test(document.querySelector('#auLeader').textContent)));
    // The on-video card and the watch-page buttons must not both show the same auction. The rule is pure,
    // so it is checked directly rather than by reading pixels off the program canvas.
    const stageRule = await a.evaluate(async () => {
      const m = await import('/live-events.js');
      return {
        onByDefault: m.shouldDrawAuctionOnStage({}, false),
        hostTurnedItOff: m.shouldDrawAuctionOnStage({ shop: { auctionButtons: false } }, false),
        externalLive: m.shouldDrawAuctionOnStage({ shop: { auctionButtons: true } }, true),
        externalLiveBeatsSetting: m.shouldDrawAuctionOnStage({}, true),
      };
    });
    check('stage card is skipped when the watch page shows buttons', stageRule.onByDefault === false, JSON.stringify(stageRule));
    check('stage card is drawn when the host turns the setting off', stageRule.hostTurnedItOff === true);
    check('stage card stays while an external destination is live', stageRule.externalLive === true && stageRule.externalLiveBeatsSetting === true);

    await a.screenshot({ path: SP + '/auction-host.png' });
    await v.screenshot({ path: SP + '/auction-viewer.png' });
    await a.click('#auEnd');
    check('viewer: wins and can pay', await wait(v, () => /You won!/.test(document.querySelector('#wActs').textContent) && /Pay \$10/.test(document.querySelector('#wActs').textContent)));
    check('the win is announced in the watch chat', await wait(v, () => /SOLD! Jordan won Signed vinyl/.test(document.querySelector('#wMsgs')?.textContent || '')));

    // Sales this show: the win lands in the host's live seller report, and the CSV carries the line.
    await a.click('#salesRefresh');
    check('host: sales panel counts the auction win', await wait(a, () => /1 · \$10/.test([...document.querySelectorAll('#salesTiles .sales-tile')].find((t) => /Auctions/.test(t.textContent))?.textContent || '')));
    check('host: sales total and top buyer', await wait(a, () => /\$10/.test(document.querySelector('#salesTiles .sales-tile .num')?.textContent || '') && /Jordan · \$10/.test(document.querySelector('#salesBuyers')?.textContent || '')));
    const [dl] = await Promise.all([a.waitForEvent('download'), a.click('#salesCsv')]);
    const csv = require('node:fs').readFileSync(await dl.path(), 'utf8');
    check('host: the CSV has the auction line', /Auction win,Jordan,Signed vinyl,10\.00,awaiting payment/.test(csv), csv.slice(0, 200));
    await a.screenshot({ path: SP + '/sales-host.png' });

    // Orders: the durable, seller-keyed ledger. This is the end-to-end proof that a real sale reaches it --
    // the unit tests in tests/ledger.test.js cover the state machine, this covers the wiring.
    await a.click('[data-sec="shop-orders"] summary');
    check('host: the Orders section lists the auction win',
      await wait(a, () => /Signed vinyl/.test(document.querySelector('#ordList')?.textContent || '')));
    check('…as pending, because the winner has not paid yet',
      await wait(a, () => /pending/i.test(document.querySelector('#ordList')?.textContent || '')));
    // The guard is server-side (lib/ledger.js refuses pending -> shipped); the panel must not offer the move either.
    check('…and it offers no "mark shipped" on an unpaid order',
      !(await a.isVisible('#ordList button:has-text("Mark shipped…")')));
    const [ordDl] = await Promise.all([a.waitForEvent('download'), a.click('#ordCsv')]);
    const ordCsv = require('node:fs').readFileSync(await ordDl.path(), 'utf8');
    check('host: the orders CSV carries the win', /"Order","Placed","Status"/.test(ordCsv) && /Signed vinyl/.test(ordCsv), ordCsv.split('\r\n')[1] || ordCsv.slice(0, 120));
    await a.screenshot({ path: SP + '/orders-host.png' });

    // ---------------------------------------------------------------- two viewers, one with a maximum
    // The point of proxy bidding is that the viewer with the higher ceiling keeps the lead WITHOUT being asked
    // again, and pays only enough to hold it. Both halves are checked here: the under-bidder does not take the
    // lead, and the leader's price is the under-bid plus one increment, not their whole maximum.
    //
    // Selectors are by TEXT, not by .btn.primary: opening "Set max" leaves two primary buttons on the row (the
    // one-tap bid and Confirm max), and the first version of this test clicked the wrong one and then asserted
    // that a maximum had not been recorded -- which was true, because it had never set one.
    const AU = '#wActs [data-kind="auction"]';
    const setMax = async (page, amount) => {
      await page.click(`${AU} button:has-text("Set max")`);
      await page.fill(`${AU} input.input`, String(amount));
      await page.click(`${AU} button:has-text("Confirm max")`);
    };
    await a.click('#auClear').catch(() => {});
    await a.fill('#auTitle', 'Tour poster'); await a.fill('#auStart', '$10'); await a.fill('#auInc', '$5');
    await a.selectOption('#auSec', '120'); await a.click('#auGo');
    await wait(v, () => /Tour poster/.test(document.querySelector('#wActs')?.textContent || ''));
    await v.click(`${AU} button:has-text("Bid ")`); // Jordan opens at $10
    const v2 = await mk();
    await v2.goto(`${BASE}/w/${code}`);
    await signUp(v2, 'Riley');
    await wait(v2, () => /Tour poster/.test(document.querySelector('#wActs')?.textContent || ''));
    await setMax(v2, 60);
    check('viewer 2: a max takes the lead', await wait(v2, () => /You’re winning/.test(document.querySelector('#wActs').textContent)), await v2.textContent('#wActs'));
    check('…for the increment, not the whole maximum',
      await wait(v2, () => /Tour poster · \$15/.test(document.querySelector('#wActs').textContent)), await v2.textContent('#wActs'));
    check('…and the card says what the ceiling is',
      await wait(v2, () => /max \$60/.test(document.querySelector('#wActs').textContent)), await v2.textContent('#wActs'));

    await v.click(`${AU} button:has-text("Bid ")`); // one tap, under the max
    check('viewer 1: bidding under someone’s max does NOT take the lead',
      await wait(v, () => /Riley leads/.test(document.querySelector('#wActs').textContent)), await v.textContent('#wActs'));
    check('…and the proxy answered automatically, without Riley touching anything',
      await wait(v2, () => /You’re winning/.test(document.querySelector('#wActs').textContent)), await v2.textContent('#wActs'));

    // Past the ceiling, the lead really does change hands.
    await setMax(v, 75);
    check('viewer 1: going past the max takes the lead', await wait(v, () => /You’re winning/.test(document.querySelector('#wActs').textContent)), await v.textContent('#wActs'));
    check('viewer 2: is told they were outbid, and what beat them',
      await wait(v2, () => /outbid/i.test(document.querySelector('#toasts')?.textContent || '')), await v2.textContent('#toasts'));
    await v2.close();

    await a.click('#auCancel').catch(() => {}); await a.click('#auCancel').catch(() => {}); await a.click('#auClear').catch(() => {});

    // ---------------------------------------------------------------- flash sale, from the Format select
    // The suite has no catalogue of its own, so one item is added through the same op the Shop panel sends.
    // Added through the host's own Shop panel. An out-of-band write to /api/studio is accepted (200) and then
    // lost: the host app owns S.state and pushes its own copy back on the next sync, which quietly wipes it.
    await a.click('details.psec[data-sec="shop-items"] details.sub-fold > summary');
    await a.fill('#shopTitle', 'Tour poster');
    await a.fill('#shopPrice', '$40');
    await a.fill('#shopUrl', 'https://example.com/poster');
    await a.click('#shopAdd');
    const seeded = await wait(a, () => (document.querySelector('#auItem')?.options?.length || 0) > 1);
    check('host: the catalogue item reaches the Item picker', seeded,
      await a.evaluate(() => [...(document.querySelector('#auItem')?.options || [])].map((o) => o.text).join(' | ')));

    // The mechanism already existed -- shop.sale with a countdown, the live "X left" pill and the discount on the
    // buy path. What did not was any way to start one from here: choosing "Flash sale" disabled the button and
    // told the host to go and find the catalogue, mid-show.
    await a.selectOption('#auFormat', 'flash');
    check('host: the Flash sale format offers its own fields', await a.isVisible('#auFlashPrice'));
    check('…and does not show the bidding fields', !(await a.isVisible('#auSoft')));
    await a.selectOption('#auItem', { index: 1 });
    await a.fill('#auFlashPrice', '$30');
    check('host: it shows what the sale actually lands on before committing',
      await wait(a, () => /→ \$30/.test(document.querySelector('#auFlashNote')?.textContent || '')), await a.textContent('#auFlashNote'));
    await a.click('#auGo');
    check('host: starting it puts the item on sale, with its countdown',
      await wait(a, () => /Flash sale/i.test(document.querySelector('#shopList')?.textContent || '')), await a.textContent('#shopList'));
    check('…at the percentage the typed price works out to',
      await wait(a, () => /25% off/.test(document.querySelector('#shopList')?.textContent || '')), await a.textContent('#shopList'));
    await a.selectOption('#auFormat', 'standard');

    // 2 Giveaway.
    await a.fill('#gwPrize', 'Free hoodie'); await a.click('#gwGo');
    check('viewer: can enter the giveaway', await wait(v, () => !!document.querySelector('#wActs [data-kind="giveaway"] .btn.primary')));
    await v.click('#wActs [data-kind="giveaway"] .btn.primary');
    check('host: the entry is counted', await wait(a, () => document.querySelector('#gwCount').textContent === '1'));
    await a.click('#gwDraw');
    check('viewer: the only entrant wins', await wait(v, () => /You won! The host will be in touch/.test(document.querySelector('#wActs').textContent)));

    // 3 Shoutout and raid from the Play panel.
    await a.click('.rail-btn[data-tab="gaming"]');
    await a.fill('#soName', 'PixelPete'); await a.fill('#soUrl', '/w/pixelpete'); await a.fill('#soGame', 'Rocket League'); await a.click('#soGo');
    check('viewer: shoutout with a follow link', await wait(v, () => { const r = document.querySelector('#wActs [data-kind="shoutout"]'); return r && /PixelPete/.test(r.textContent) && r.querySelector('a')?.getAttribute('href') === '/w/pixelpete'; }));
    await a.click('#soRaid');
    check('viewer: the raid counts down', await wait(v, () => /Heading to PixelPete/.test(document.querySelector('#wActs').textContent)));
    await v.screenshot({ path: SP + '/raid-viewer.png' });
    await v.click('#wActs [data-kind="raid"] .btn.primary'); // Go now
    check('viewer: “Go now” goes to the raided show', await wait(v, () => location.pathname === '/w/pixelpete' && /raid=/.test(location.search)));

    check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  } catch (e) { check('suite ran', false, e.stack || e.message); }
  await browser.close();
  console.log('errors', JSON.stringify(errs));
  process.exit(ok ? 0 : 1);
})();
