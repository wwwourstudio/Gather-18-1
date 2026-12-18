// Live auctions, giveaways, shoutouts and raids: the studio side.
//   - Shop panel: "Live auction" (Whatnot-style: bid timer, anti-snipe or sudden death) and "Giveaway".
//   - Play panel: "Shoutout & raid" (Twitch-style: put another creator on screen, then send your viewers to them).
//   - Stage cards for all four, drawn into the program canvas so recordings and restreams carry them.
// Bids and entries are taken and settled by the server (lib/watch.js); this file only asks and draws.
import { resolveCardColors, isLightHex } from './stage-theme.js';
import { buildSales, ask as askSales, onSales } from './sales.js';
import { buildOrders, ask as askOrders, onOrders } from './orders.js';

const $ = (s, r = document) => r.querySelector(s);
const cents = (v) => { const n = Number(String(v || '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
export const money = (c) => '$' + ((c || 0) / 100).toFixed((c || 0) % 100 ? 2 : 0);
const clock = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

const L = { auction: null, giveaway: null, groupbuy: null, drop: null, pricegame: null, api: null };

function section(key, title, hint, html) {
  const d = document.createElement('details');
  d.className = 'psec'; d.dataset.sec = key; d.open = true;
  d.innerHTML = `<summary><b>${title}</b>${hint ? `<span class="hint">${hint}</span>` : ''}</summary><div class="psec-body form">${html}</div>`;
  return d;
}

function armConfirm(btn, promptLabel, fn) {
  if (!btn) return;
  const orig = btn.dataset.origLabel || btn.textContent;
  btn.dataset.origLabel = orig;
  btn.onclick = () => {
    if (btn.dataset.armed === '1') {
      clearTimeout(Number(btn.dataset.armT || 0));
      delete btn.dataset.armed;
      btn.textContent = orig;
      btn.classList.remove('danger');
      fn();
      return;
    }
    btn.dataset.armed = '1';
    btn.textContent = promptLabel;
    btn.classList.add('danger');
    clearTimeout(Number(btn.dataset.armT || 0));
    btn.dataset.armT = String(setTimeout(() => {
      delete btn.dataset.armed;
      btn.textContent = orig;
      btn.classList.remove('danger');
    }, 3500));
  };
}

// ---------------------------------------------------------------- studio panels
function buildAuction(api) {
  const sec = section('shop-auction', 'Live auction', 'viewers bid on the watch page', `
    <div class="le-setup" id="auSetup">
      <label class="fld"><span>Item</span><select id="auItem"><option value="">Something else…</option></select></label>
      <label class="fld" id="auTitleFld"><span>What’s up for bid</span><input id="auTitle" maxlength="80" placeholder="Signed vinyl, 1 of 1"></label>
      <div class="row3">
        <label class="fld"><span>Starting bid</span><input id="auStart" inputmode="decimal" value="$1"></label>
        <label class="fld"><span>Raise by</span><input id="auInc" inputmode="decimal" value="$1"></label>
        <label class="fld"><span>Time</span><select id="auSec"><option value="30">30 s</option><option value="60" selected>1 min</option><option value="120">2 min</option><option value="300">5 min</option></select></label>
      </div>
      <label class="fld"><span>Format</span><select id="auFormat">
        <option value="standard" selected>Standard</option>
        <option value="sudden">Sudden death</option>
        <option value="buynow">Buy it now</option>
        <option value="flash">Flash sale</option>
      </select></label>
      <p class="hint" data-aufmt="standard">A bid in the last few seconds adds time, so the highest bid wins rather than the fastest connection.</p>
      <p class="hint" data-aufmt="sudden">No extra time for late bids: when the clock runs out it is over.</p>
      <p class="hint" data-aufmt="flash">A flash sale is a shop item at a cut price for a few minutes. Stock and the live “X left” count come from the item in the catalogue above.</p>
      <div class="row3" data-aufmt="flash">
        <label class="fld"><span>Sale price</span><input id="auFlashPrice" inputmode="decimal" placeholder="$30"></label>
        <label class="fld"><span>For</span><select id="auFlashMins"><option value="5">5 min</option><option value="10" selected>10 min</option><option value="30">30 min</option><option value="60">1 hour</option></select></label>
        <label class="fld"><span>Code</span><input id="auFlashCode" maxlength="24" placeholder="LIVE30"></label>
      </div>
      <p class="hint" data-aufmt="flash" id="auFlashNote"></p>
      <div class="row2" data-aufmt="standard">
        <label class="fld"><span>Adds</span><select id="auSoft"><option value="0">no extra time</option><option value="5">5 s</option><option value="10" selected>10 s</option><option value="20">20 s</option></select></label>
        <label class="fld"><span>At most</span><select id="auCap"><option value="30">30 s added</option><option value="60" selected>60 s added</option><option value="120">2 min added</option></select></label>
      </div>
      <div class="row2" data-aufmt="buynow">
        <label class="fld"><span>Buy it now</span><input id="auBuyNow" inputmode="decimal" placeholder="$100"></label>
        <label class="fld"><span>Closes at</span><select id="auBuyPct"><option value="25">25% of it</option><option value="50" selected>50% of it</option><option value="75">75% of it</option></select></label>
      </div>
      <label class="fld" data-aufmt="standard sudden buynow"><span>Reserve (hidden from viewers)</span><input id="auReserve" inputmode="decimal" placeholder="none"></label>
      <label class="toggle-row"><span><b>Watch page shows live offers as buttons, not on video</b><small>On: watch-page viewers bid, join and buy from the bar under the video, and the cards are left off the picture. While you are live to YouTube, Twitch or Kick the card stays on the picture, because those viewers cannot bid.</small></span><input type="checkbox" class="toggle" id="auButtons" role="switch" checked></label>
      <button type="button" class="btn primary block" id="auGo">Start auction</button>
    </div>
    <div class="le-live" id="auLive" hidden>
      <div class="le-head"><b id="auLiveTitle"></b><span class="le-clock num" id="auClock"></span></div>
      <div class="le-big"><span class="num" id="auBid"></span><small id="auLeader"></small></div>
      <ol class="le-bids" id="auBids"></ol>
      <div class="row"><button type="button" class="btn sm primary" id="auEnd">End now</button><button type="button" class="btn sm ghost" id="auCancel">Cancel</button><button type="button" class="btn sm ghost" id="auClear" hidden>Done</button></div>
    </div>`);
  const fillItems = () => {
    const sel = $('#auItem', sec), cur = sel.value, items = api.getState()?.shop?.items || [];
    sel.replaceChildren(new Option('Something else…', ''), ...items.map((x) => new Option(`${x.title}${x.price ? ' · ' + x.price : ''}`, x.id)));
    sel.value = items.some((x) => x.id === cur) ? cur : '';
    $('#auTitleFld', sec).hidden = !!sel.value;
  };
  $('#auItem', sec).onchange = fillItems;
  api.onStateSync(fillItems);
  $('#auGo', sec).onclick = () => {
    if (!api.isHost()) return api.toast('Only the host runs auctions.', { err: true });
    // A flash sale is not an auction -- it is the shop item at a cut price with a clock on it, which the whole
    // shop path already understands. It lives in this select because to the host it is one of the ways to sell
    // the thing they are holding up, and making them go and find the catalogue mid-show is not that.
    if ($('#auFormat', sec).value === 'flash') {
      const plan = flashPlan();
      if (plan.err) return api.toast(plan.err, { err: true });
      const mins = Number($('#auFlashMins', sec).value) || 10;
      api.setShop?.({
        pinned: plan.it.id,
        sale: { id: plan.it.id, pct: plan.pct, code: $('#auFlashCode', sec).value.trim().slice(0, 24), until: Date.now() + mins * 60000 },
      });
      api.requestStageRender?.();
      return api.toast(`Flash sale on ${plan.it.title}: ${money(plan.lands)} for ${mins} min.`);
    }
    const item = (api.getState()?.shop?.items || []).find((x) => x.id === $('#auItem', sec).value);
    const title = item?.title || $('#auTitle', sec).value.trim();
    if (!title) return api.toast('Say what’s up for bid first.', { err: true });
    const start = cents($('#auStart', sec).value), inc = cents($('#auInc', sec).value);
    if (inc < 1) return api.toast('The raise needs to be at least 1¢.', { err: true });
    const format = $('#auFormat', sec).value;
    api.send({
      type: 'auction', act: 'start', title, itemId: item?.id || '', img: item?.img || '',
      start, inc, sec: Number($('#auSec', sec).value),
      format, sudden: format === 'sudden',
      softSec: format === 'sudden' ? 0 : Number($('#auSoft', sec).value),
      extendCap: Number($('#auCap', sec).value),
      buyNow: format === 'buynow' ? cents($('#auBuyNow', sec).value) : 0,
      buyNowPct: Number($('#auBuyPct', sec).value),
      reserve: cents($('#auReserve', sec).value),
    });
  };
  const fmt = $('#auFormat', sec);
  /** The item a flash sale would run on, and what it costs now. */
  const flashItem = () => (api.shopCfg?.().items || []).find((x) => x.id === $('#auItem', sec).value);
  /**
   * A sale is stored as a PERCENTAGE off, which is what the whole shop path already applies and what the viewer
   * deck, the stage card and the ledger all read. The host thinks in a sale price, so they type one and the
   * percentage is derived -- and the result is shown back to them before they commit, because the rounding can
   * land a cent away from what they typed and finding that out on air is not the moment.
   */
  const flashPlan = () => {
    const it = flashItem(); if (!it) return { err: 'Pick an item from the catalogue first.' };
    const was = cents(it.price); const now = cents($('#auFlashPrice', sec).value);
    if (!was) return { err: `${it.title} has no price, so it cannot go on sale.` };
    if (!now || now >= was) return { err: `The sale price has to be under ${money(was)}.` };
    const pct = Math.min(95, Math.max(1, Math.round((1 - now / was) * 100)));
    return { it, was, pct, lands: Math.round(was * (100 - pct) / 100) };
  };
  const showFormatFields = () => {
    for (const el of sec.querySelectorAll('[data-aufmt]')) el.hidden = !el.dataset.aufmt.split(' ').includes(fmt.value);
    if (fmt.value === 'flash') {
      const plan = flashPlan();
      $('#auFlashNote', sec).textContent = plan.err
        ? plan.err
        : `${plan.it.title}: ${money(plan.was)} → ${money(plan.lands)} (${plan.pct}% off)${plan.lands !== cents($('#auFlashPrice', sec).value) ? ' — rounded to the nearest whole percent' : ''}`;
    }
  };
  fmt.onchange = showFormatFields;
  for (const id of ['#auItem', '#auFlashPrice']) $(id, sec).addEventListener('input', showFormatFields);
  showFormatFields();

  const auButtons = $('#auButtons', sec);
  if (auButtons) {
    auButtons.checked = (api.shopCfg?.() || {}).auctionButtons !== false; // on unless the host turned it off
    auButtons.onchange = () => { api.setShop?.({ auctionButtons: auButtons.checked }); api.requestStageRender?.(); };
  }
  $('#auEnd', sec).onclick = () => api.send({ type: 'auction', act: 'end' });
  armConfirm($('#auCancel', sec), 'Tap again to cancel', () => api.send({ type: 'auction', act: 'cancel' }));
  $('#auClear', sec).onclick = () => api.send({ type: 'auction', act: 'clear' });
  return sec;
}

/**
 * Group buy: the price falls as more people commit. Three tiers is enough for every real show and avoids a
 * dynamic list; a blank tier is simply left out.
 */
function buildGroupBuy(api) {
  const sec = section('shop-groupbuy', 'Group buy', 'the price drops as more people commit', `
    <div class="le-setup" id="gbSetup">
      <label class="fld"><span>Item</span><select id="gbItem"><option value="">Something else…</option></select></label>
      <label class="fld" id="gbTitleFld"><span>What’s on offer</span><input id="gbTitle" maxlength="80" placeholder="The hoodie"></label>
      <div class="row3">
        <label class="fld"><span>Full price</span><input id="gbP1" inputmode="decimal" value="$40"></label>
        <label class="fld"><span>At … buyers</span><input id="gbQ2" inputmode="numeric" placeholder="20"></label>
        <label class="fld"><span>…it’s</span><input id="gbP2" inputmode="decimal" placeholder="$35"></label>
      </div>
      <div class="row3">
        <label class="fld"><span>At … buyers</span><input id="gbQ3" inputmode="numeric" placeholder="50"></label>
        <label class="fld"><span>…it’s</span><input id="gbP3" inputmode="decimal" placeholder="$30"></label>
        <label class="fld"><span>Minimum</span><input id="gbMin" inputmode="numeric" value="1"></label>
      </div>
      <label class="fld"><span>Open for</span><select id="gbMins"><option value="5">5 min</option><option value="10" selected>10 min</option><option value="30">30 min</option><option value="60">1 hour</option></select></label>
      <p class="hint">Everyone is held at the full price and charged the tier the group reaches. Nobody pays if the minimum isn’t met.</p>
      <button type="button" class="btn primary block" id="gbGo">Open the group buy</button>
    </div>
    <div id="gbLive" hidden>
      <div class="row"><b id="gbLiveTitle"></b><span class="pill num" id="gbClock"></span></div>
      <p class="hint" id="gbState"></p>
      <ol class="le-bids" id="gbNames"></ol>
      <div class="row"><button type="button" class="btn sm" id="gbClose">Close &amp; charge</button><button type="button" class="btn sm ghost" id="gbCancel">Cancel</button><button type="button" class="btn sm ghost" id="gbClear" hidden>Clear</button></div>
    </div>`);
  $('#gbGo', sec).onclick = () => {
    if (!api.isHost()) return api.toast('Only the host runs a group buy.', { err: true });
    const item = (api.shopCfg?.().items || []).find((x) => x.id === $('#gbItem', sec).value);
    const tiers = [{ qty: 1, cents: cents($('#gbP1', sec).value) }];
    for (const [q, pr] of [['#gbQ2', '#gbP2'], ['#gbQ3', '#gbP3']]) {
      const qty = Number($(q, sec).value), c = cents($(pr, sec).value);
      if (qty > 0 && c > 0) tiers.push({ qty, cents: c });
    }
    if (tiers.length < 2) return api.toast('Add at least one cheaper tier.', { err: true });
    api.send({
      type: 'groupbuy', act: 'start', itemId: item?.id || '',
      title: $('#gbTitle', sec).value.trim() || item?.title || 'Group buy',
      tiers, minQty: Number($('#gbMin', sec).value) || 1, mins: Number($('#gbMins', sec).value),
    });
  };
  armConfirm($('#gbClose', sec), 'Confirm close & charge', () => api.send({ type: 'groupbuy', act: 'close' }));
  armConfirm($('#gbCancel', sec), 'Tap again to cancel', () => api.send({ type: 'groupbuy', act: 'cancel' }));
  $('#gbClear', sec).onclick = () => api.send({ type: 'groupbuy', act: 'clear' });
  return sec;
}

/**
 * Price Is Live. The real price is typed by the host and never leaves the server until the round closes, so this
 * section is the only place it is visible -- which is why it says so.
 */
function buildPriceGame(api) {
  const sec = section('shop-pricegame', 'Price is live', 'viewers guess, closest without going over wins', `
    <div class="le-setup" id="pgSetup">
      <label class="fld"><span>Item</span><select id="pgItem"><option value="">Something else…</option></select></label>
      <label class="fld" id="pgTitleFld"><span>What are they guessing</span><input id="pgTitle" maxlength="80" placeholder="this lamp"></label>
      <div class="row3">
        <label class="fld"><span>The real price</span><input id="pgActual" inputmode="decimal" placeholder="$42"></label>
        <label class="fld"><span>Prize</span><select id="pgPct"><option value="10">10% off</option><option value="15" selected>15% off</option><option value="25">25% off</option></select></label>
        <label class="fld"><span>Time</span><select id="pgSecs"><option value="20" selected>20 s</option><option value="30">30 s</option><option value="60">60 s</option></select></label>
      </div>
      <p class="hint">Free to enter — no purchase, and the prize is a discount, never money. The real price stays on the server until the round closes.</p>
      <button type="button" class="btn primary block" id="pgGo">Start the round</button>
    </div>
    <div id="pgLive" hidden>
      <div class="row"><b id="pgLiveTitle"></b><span class="pill num" id="pgClock"></span></div>
      <p class="hint" id="pgState"></p>
      <ol class="le-bids" id="pgBoard"></ol>
      <div class="row"><button type="button" class="btn sm" id="pgClose">Close &amp; reveal</button><button type="button" class="btn sm ghost" id="pgClear" hidden>Clear</button></div>
    </div>`);
  $('#pgGo', sec).onclick = () => {
    if (!api.isHost()) return api.toast('Only the host runs the price game.', { err: true });
    const item = (api.shopCfg?.().items || []).find((x) => x.id === $('#pgItem', sec).value);
    const actual = cents($('#pgActual', sec).value);
    if (!actual) return api.toast('Put the real price in first.', { err: true });
    api.send({
      type: 'pricegame', act: 'start', itemId: item?.id || '',
      title: $('#pgTitle', sec).value.trim() || item?.title || 'this one',
      actualCents: actual, prizePct: Number($('#pgPct', sec).value), secs: Number($('#pgSecs', sec).value),
    });
  };
  $('#pgClose', sec).onclick = () => api.send({ type: 'pricegame', act: 'close' });
  $('#pgClear', sec).onclick = () => api.send({ type: 'pricegame', act: 'clear' });
  return sec;
}

/** A drop: limited stock, an optional start time, a per-buyer limit and a waitlist for returns. */
function buildDrop(api) {
  const sec = section('shop-drop', 'Drop', 'limited stock, with a waitlist for returns', `
    <div class="le-setup" id="drSetup">
      <label class="fld"><span>Item</span><select id="drItem"><option value="">Something else…</option></select></label>
      <label class="fld" id="drTitleFld"><span>What’s dropping</span><input id="drTitle" maxlength="80" placeholder="Limited hoodie"></label>
      <div class="row3">
        <label class="fld"><span>Price</span><input id="drPrice" inputmode="decimal" placeholder="$40"></label>
        <label class="fld"><span>How many</span><input id="drStock" inputmode="numeric" value="10"></label>
        <label class="fld"><span>Each person</span><input id="drPer" inputmode="numeric" value="1"></label>
      </div>
      <label class="fld"><span>Starts in</span><select id="drIn"><option value="0" selected>now</option><option value="1">1 min</option><option value="5">5 min</option><option value="15">15 min</option></select></label>
      <p class="hint">Sold out keeps the waitlist open: anything that comes back is offered to the next person for five minutes.</p>
      <button type="button" class="btn primary block" id="drGo">Set the drop up</button>
    </div>
    <div id="drLive" hidden>
      <div class="row"><b id="drLiveTitle"></b><span class="pill num" id="drLeft"></span></div>
      <p class="hint" id="drState"></p>
      <div class="row"><button type="button" class="btn sm" id="drRelease">Put 1 back</button><button type="button" class="btn sm ghost" id="drClose">Close</button><button type="button" class="btn sm ghost" id="drClear" hidden>Clear</button></div>
    </div>`);
  $('#drGo', sec).onclick = () => {
    if (!api.isHost()) return api.toast('Only the host runs a drop.', { err: true });
    const item = (api.shopCfg?.().items || []).find((x) => x.id === $('#drItem', sec).value);
    const mins = Number($('#drIn', sec).value) || 0;
    api.send({
      type: 'drop', act: 'start', itemId: item?.id || '',
      title: $('#drTitle', sec).value.trim() || item?.title || 'The drop',
      stock: Number($('#drStock', sec).value) || 1,
      perBuyer: Number($('#drPer', sec).value) || 0,
      priceCents: cents($('#drPrice', sec).value),
      startsAt: mins ? Date.now() + mins * 60000 : 0,
    });
  };
  // Choosing a shop item fills the price in, so the common case needs no typing -- and the host can still override
  // it, because a drop price is often not the shelf price.
  $('#drItem', sec).onchange = () => {
    const it = (api.shopCfg?.().items || []).find((x) => x.id === $('#drItem', sec).value);
    if (it?.price) $('#drPrice', sec).value = String(it.price);
  };
  $('#drRelease', sec).onclick = () => api.send({ type: 'drop', act: 'release', qty: 1 });
  armConfirm($('#drClose', sec), 'Tap again to close', () => api.send({ type: 'drop', act: 'close' }));
  $('#drClear', sec).onclick = () => api.send({ type: 'drop', act: 'clear' });
  return sec;
}

function buildGiveaway(api) {
  const sec = section('shop-giveaway', 'Giveaway', 'one fair winner, drawn by the server', `
    <div class="le-setup" id="gwSetup">
      <label class="fld"><span>Prize</span><input id="gwPrize" maxlength="80" placeholder="Free hoodie"></label>
      <label class="fld"><span>Entries close after</span><select id="gwSec"><option value="60">1 min</option><option value="120" selected>2 min</option><option value="300">5 min</option><option value="900">15 min</option></select></label>
      <button type="button" class="btn primary block" id="gwGo">Open giveaway</button>
    </div>
    <div class="le-live" id="gwLive" hidden>
      <div class="le-head"><b id="gwLivePrize"></b><span class="le-clock num" id="gwClock"></span></div>
      <div class="le-big"><span class="num" id="gwCount"></span><small id="gwState"></small></div>
      <div class="row"><button type="button" class="btn sm primary" id="gwDraw">Draw a winner</button><button type="button" class="btn sm ghost" id="gwCancel">Cancel</button><button type="button" class="btn sm ghost" id="gwClear" hidden>Done</button></div>
    </div>`);
  $('#gwGo', sec).onclick = () => {
    if (!api.isHost()) return api.toast('Only the host runs giveaways.', { err: true });
    const prize = $('#gwPrize', sec).value.trim();
    if (!prize) return api.toast('Name the prize first.', { err: true });
    api.send({ type: 'giveaway', act: 'start', prize, sec: Number($('#gwSec', sec).value) });
  };
  $('#gwDraw', sec).onclick = () => api.send({ type: 'giveaway', act: 'draw' });
  armConfirm($('#gwCancel', sec), 'Tap again to cancel', () => api.send({ type: 'giveaway', act: 'cancel' }));
  $('#gwClear', sec).onclick = () => api.send({ type: 'giveaway', act: 'clear' });
  return sec;
}

function buildShoutout(api) {
  const sec = section('gaming-shoutout', 'Shoutout &amp; raid', 'send your viewers to a friend', `
    <label class="fld"><span>Creator</span><input id="soName" maxlength="40" placeholder="PixelPete"></label>
    <label class="fld"><span>Their show</span><input id="soUrl" maxlength="300" placeholder="/w/pixelpete or https://twitch.tv/pixelpete" spellcheck="false"></label>
    <label class="fld"><span>Playing (optional)</span><input id="soGame" maxlength="40" placeholder="Rocket League"></label>
    <div class="row"><button type="button" class="btn sm primary" id="soGo">Shout out</button><button type="button" class="btn sm" id="soRaid">Raid in 15 s</button><button type="button" class="btn sm ghost" id="soStop" hidden>Stop</button></div>
    <p class="hint">A shoutout puts their card on stage and the watch page for 20 seconds. A raid counts down on both, then takes your viewers to their show.</p>`);
  const read = () => {
    const name = $('#soName', sec).value.trim(), url = $('#soUrl', sec).value.trim().replace(/^w\//, '/w/');
    if (!name) { api.toast('Who are you shouting out?', { err: true }); return null; }
    if (url && !/^\/w\/[a-z0-9-]{2,40}$/i.test(url) && !/^https:\/\//.test(url)) { api.toast('Their show needs an https:// link or a /w/name page.', { err: true }); return null; }
    return { name, url, game: $('#soGame', sec).value.trim() };
  };
  $('#soGo', sec).onclick = () => { const o = read(); if (o) { api.setStage({ shoutout: { ...o, ts: Date.now() } }); api.toast(`Shouting out ${o.name}.`); } };
  $('#soRaid', sec).onclick = () => {
    const o = read(); if (!o) return;
    if (!o.url) return api.toast('A raid needs their show’s link.', { err: true });
    api.setStage({ raid: { name: o.name, url: o.url, at: Date.now() + 15_000 }, shoutout: { ...o, ts: Date.now() } });
  };
  $('#soStop', sec).onclick = () => api.setStage({ raid: null, shoutout: null });
  api.onStateSync((st) => { const busy = !!(st?.raid && st.raid.at > Date.now() - 5000) || !!(st?.shoutout && Date.now() - st.shoutout.ts < 20_000); $('#soStop', sec).hidden = !busy; });
  return sec;
}

// ---------------------------------------------------------------- panel state
function renderPanels() {
  const a = L.auction, gv = L.giveaway, now = Date.now();
  const gb = L.groupbuy, gbBox = $('#gbLive');
  if (gbBox) {
    const open = gb?.status === 'open';
    $('#gbSetup').hidden = !!gb; gbBox.hidden = !gb;
    if (gb) {
      $('#gbLiveTitle').textContent = gb.title;
      $('#gbClock').textContent = open ? clock(gb.endsAt - now) : 'Closed';
      // The host needs the two numbers they will be asked about: where the price is, and what unlocks next.
      $('#gbState').textContent = open
        ? `${gb.count} in at ${money(gb.price)}${gb.next ? ` · ${gb.next.need} more for ${money(gb.next.cents)}` : ' · lowest price unlocked'}`
        : gb.settled?.go
          ? `Charged ${gb.settled.count} ${gb.settled.count === 1 ? 'buyer' : 'buyers'} ${money(gb.settled.cents)}${gb.settled.failed ? ` · ${gb.settled.failed} card(s) failed` : ''}`
          : `No sale — ${gb.settled?.reason || 'closed'}. Nobody was charged.`;
      const names = $('#gbNames');
      if (names) names.replaceChildren(...(gb.names || []).map((nm) => { const li = document.createElement('li'); li.textContent = nm; return li; }));
      $('#gbClose').hidden = !open; $('#gbCancel').hidden = !open; $('#gbClear').hidden = open;
    }
  }

  const pg = L.pricegame, pgBox = $('#pgLive');
  if (pgBox) {
    const open = pg?.status === 'open';
    $('#pgSetup').hidden = !!pg; pgBox.hidden = !pg;
    if (pg) {
      $('#pgLiveTitle').textContent = pg.title;
      $('#pgClock').textContent = open ? clock(pg.endsAt - now) : 'Done';
      $('#pgState').textContent = open
        ? `${pg.players} ${pg.players === 1 ? 'guess' : 'guesses'} in · nobody sees each other\u2019s guesses`
        : pg.winner ? `${pg.winner.name} guessed ${money(pg.winner.cents)} \u2014 it was ${money(pg.actualCents)}`
          : `Everyone went over \u2014 it was ${money(pg.actualCents)}`;
      const board = $('#pgBoard');
      // While it runs the host sees only who is playing: they are on camera and could read a guess out loud.
      if (board) board.replaceChildren(...(pg.board || []).slice(0, 8).map((b) => {
        const li = document.createElement('li');
        li.textContent = open ? b.name : `${b.name} · ${money(b.cents)}${b.over ? ' (over)' : ''}`;
        return li;
      }));
      $('#pgClose').hidden = !open; $('#pgClear').hidden = open;
    }
  }

  const dr = L.drop, drBox = $('#drLive');
  if (drBox) {
    $('#drSetup').hidden = !!dr; drBox.hidden = !dr;
    if (dr) {
      $('#drLiveTitle').textContent = dr.priceCents ? `${dr.title} \u00b7 ${money(dr.priceCents)}` : dr.title;
      $('#drLeft').textContent = dr.status === 'scheduled' ? clock(dr.startsAt - now) : `${dr.stock} left`;
      $('#drState').textContent = dr.ended ? 'Closed.'
        : dr.offer ? `Offered to ${dr.offer.name} · ${clock(dr.offer.until - now)} to claim`
          : dr.status === 'scheduled' ? 'Starts shortly.'
            : dr.stock > 0 ? `${dr.sold} sold` : `${dr.sold} sold · sold out, waitlist open`;
      $('#drRelease').hidden = !!dr.ended; $('#drClose').hidden = !!dr.ended; $('#drClear').hidden = !dr.ended;
    }
  }

  const au = $('#auLive'); if (au) {
    const live = a?.status === 'live';
    $('#auSetup').hidden = !!a; au.hidden = !a;
    if (a) {
      $('#auLiveTitle').textContent = a.title;
      $('#auClock').textContent = live ? clock(a.endsAt - now) : { sold: 'Sold', nobid: 'No bids', cancelled: 'Cancelled' }[a.status] || '';
      $('#auClock').classList.toggle('hot', live && a.endsAt - now < 10_000);
      $('#auBid').textContent = money(a.top ? a.top.amt : a.start);
      $('#auLeader').textContent = a.top ? (live ? `${a.top.name} leads · ${a.count} bid${a.count === 1 ? '' : 's'}` : `Won by ${a.top.name}`) : live ? `Starting bid · raises of ${money(a.inc)}` : 'Nobody bid';
      $('#auBids').replaceChildren(...(a.bids || []).slice().reverse().slice(0, 5).map((b) => { const li = document.createElement('li'); li.textContent = `${b.name} · ${money(b.amt)}`; return li; }));
      $('#auEnd').hidden = !live; $('#auCancel').hidden = !live; $('#auClear').hidden = live;
    }
  }
  const gl = $('#gwLive'); if (gl) {
    const open = gv?.status === 'open';
    $('#gwSetup').hidden = !!gv; gl.hidden = !gv;
    if (gv) {
      $('#gwLivePrize').textContent = gv.prize;
      $('#gwClock').textContent = open ? (gv.endsAt > now ? clock(gv.endsAt - now) : 'Closed') : gv.status === 'drawn' ? 'Drawn' : 'Cancelled';
      $('#gwCount').textContent = `${gv.entries || 0}`;
      $('#gwState').textContent = gv.status === 'drawn' ? (gv.winner ? `entered · winner: ${gv.winner}` : 'entered · nobody to draw') : 'entered';
      $('#gwDraw').hidden = !open; $('#gwCancel').hidden = !open; $('#gwClear').hidden = open;
    }
  }
}

// ---------------------------------------------------------------- stage cards
function rr(g, x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }
function card(g, x, y, w, h, c) {
  g.shadowColor = 'rgba(0,0,0,0.45)'; g.shadowBlur = 24;
  g.fillStyle = c.bg; rr(g, x, y, w, h, 16); g.fill();
  g.shadowColor = 'transparent'; g.strokeStyle = c.border; g.lineWidth = 1.5; rr(g, x + 0.5, y + 0.5, w - 1, h - 1, 16); g.stroke();
}
function pill(g, x, y, text, bg, font) {
  g.font = `800 12px ${font}`; const w = g.measureText(text).width + 18;
  g.fillStyle = bg; rr(g, x, y, w, 22, 6); g.fill();
  g.fillStyle = isLightHex(bg) ? '#0b0e14' : '#fff'; g.textBaseline = 'middle'; g.fillText(text, x + 9, y + 11.5);
  return w;
}
const fit = (g, s, w) => { if (g.measureText(s).width <= w) return s; while (s.length > 1 && g.measureText(s + '…').width > w) s = s.slice(0, -1); return s + '…'; };

/**
 * Should the auction be drawn ON the program canvas?
 *
 * Watch-page viewers get the auction as real buttons in the action bar under the video, so drawing it on
 * the video too shows it twice. The host setting (on by default) drops the on-video card -- but only while
 * nothing is going out through Go live. An external destination (YouTube, Twitch, Kick...) has no action
 * bar and no way to bid, so for those outputs the card is the only thing a viewer sees, and it stays.
 *
 * @param {{shop?: {auctionButtons?: boolean}}} state the synced stage state
 * @param {boolean} externalLive true while a Go live destination is streaming
 */
export function shouldDrawAuctionOnStage(state, externalLive) {
  if (externalLive) return true;
  return (state?.shop || {}).auctionButtons === false;
}

/**
 * Geometry shared by every shop card on the program canvas. They stack at the same x, so a card that is 40px
 * narrower than the one above it reads as a mistake rather than as a difference -- which is what it was.
 */
const shopCardW = (W) => Math.min(460, Math.round(W * 0.4));
const shopCardX = (W) => Math.round(W * 0.025);

/** The countdown in the top-right of a card. Four cards drew this with the same six statements. */
function cardClock(g, c, font, x, y, w, ms, { size = 18, hot = false } = {}) {
  g.font = `800 ${size}px ${font}`;
  g.textAlign = 'right';
  g.fillStyle = hot ? '#f43f5e' : c.ink;
  g.textBaseline = 'middle';
  g.fillText(clock(ms), x + w - 16, y + (size >= 20 ? 25 : 24));
  g.textAlign = 'left';
}

/**
 * The big accent price with a muted note beside it, measured off the price so the note never runs under it.
 * The auction, the group buy and the drop all lead with this; it is the line that tells a viewer on YouTube --
 * who has no action bar and no buttons -- what the thing costs.
 */
function cardPrice(g, c, font, x, y, w, price, note, { size = 28 } = {}) {
  g.font = `800 ${size}px ${font}`; g.fillStyle = c.accent; g.textBaseline = 'alphabetic';
  g.fillText(price, x + 16, y);
  const pw = g.measureText(price).width;
  g.font = `600 13px ${font}`; g.fillStyle = c.muted;
  g.fillText(fit(g, note, w - pw - 44), x + 26 + pw, y - 2);
}

function drawAuction(g, W, H, a, c, font, now, y) {
  const shownAfter = a.status === 'sold' ? 15_000 : 6_000;
  if (a.status !== 'live' && now - (a.endedAt || 0) > shownAfter) return 0;
  const w = shopCardW(W), h = 128, x = shopCardX(W);
  y -= h; card(g, x, y, w, h, c);
  g.textAlign = 'left';
  const live = a.status === 'live', left = a.endsAt - now, hot = live && left < 10_000;
  const tag = live ? 'LIVE AUCTION' : a.status === 'sold' ? 'SOLD' : a.status === 'nobid' ? 'NO BIDS' : 'CANCELLED';
  pill(g, x + 16, y + 14, tag, a.status === 'sold' ? '#16a34a' : live ? c.accent : '#475569', font);
  if (live) cardClock(g, c, font, x, y, w, left, { size: 20, hot });
  const ext = L.extend && now - L.extend.at < 2500 ? L.extend : null;
  if (ext && live) {
    g.font = `800 13px ${font}`; g.textAlign = 'right'; g.textBaseline = 'top';
    g.globalAlpha = Math.max(0, 1 - (now - ext.at) / 2500);
    g.fillStyle = '#16a34a';
    g.fillText(`+${ext.secs}s`, x + w - 16, y + 38);
    g.globalAlpha = 1; g.textAlign = 'left';
  }
  g.font = `700 17px ${font}`; g.fillStyle = c.ink; g.textBaseline = 'top'; g.fillText(fit(g, a.title, w - 32), x + 16, y + 46);
  g.font = `800 34px ${font}`; g.fillStyle = c.accent; g.textBaseline = 'alphabetic';
  const bid = money(a.top ? a.top.amt : a.start); g.fillText(bid, x + 16, y + h - 18);
  const bw = g.measureText(bid).width;
  g.font = `600 14px ${font}`; g.fillStyle = c.muted;
  const who = a.top ? (live ? `${a.top.name} leads` : `won by ${a.top.name}`) : live ? 'starting bid · bid on the watch page' : '';
  g.fillText(fit(g, who, w - bw - 46), x + 28 + bw, y + h - 22);
  if (hot) { g.globalAlpha = 0.5 + 0.5 * Math.sin(now / 120); g.strokeStyle = '#f43f5e'; g.lineWidth = 3; rr(g, x + 1.5, y + 1.5, w - 3, h - 3, 16); g.stroke(); g.globalAlpha = 1; }
  return h + 12;
}

/**
 * Group buy on the program canvas. External viewers (YouTube, Twitch) have no action bar, so the card has to carry
 * the whole pitch by itself: the price now, how many are in, and exactly what unlocks the next one.
 */
function drawGroupBuy(g, W, H, gb, c, font, now, y) {
  if (gb.status !== 'open' && now - (gb.settled?.at || 0) > 15_000) return 0;
  const w = shopCardW(W), h = 112, x = shopCardX(W);
  y -= h; card(g, x, y, w, h, c);
  g.textAlign = 'left';
  const open = gb.status === 'open';
  pill(g, x + 16, y + 14, open ? 'GROUP BUY' : gb.settled?.go ? 'UNLOCKED' : 'NO SALE', open ? c.accent : gb.settled?.go ? '#16a34a' : '#475569', font);
  if (open) cardClock(g, c, font, x, y, w, gb.endsAt - now);
  g.font = `700 16px ${font}`; g.fillStyle = c.ink; g.textBaseline = 'top';
  g.fillText(fit(g, gb.title, w - 32), x + 16, y + 42);
  g.font = `800 28px ${font}`; g.fillStyle = c.accent; g.textBaseline = 'alphabetic';
  const price = money(open ? gb.price : gb.settled?.cents || gb.price);
  g.fillText(price, x + 16, y + h - 30);
  const pw = g.measureText(price).width;
  g.font = `600 13px ${font}`; g.fillStyle = c.muted;
  const line = open
    ? (gb.next ? `${gb.count} in · ${gb.next.need} more for ${money(gb.next.cents)}` : `${gb.count} in · lowest price unlocked`)
    : gb.settled?.go ? `${gb.settled.count} bought` : gb.settled?.reason || 'no sale';
  g.fillText(fit(g, line, w - pw - 44), x + 26 + pw, y + h - 32);
  // The bar is the whole point of a group buy: it shows the price falling as people join.
  if (open) {
    const bx = x + 16, bw = w - 32, by = y + h - 16;
    g.fillStyle = c.muted; g.globalAlpha = 0.25; rr(g, bx, by, bw, 6, 3); g.fill(); g.globalAlpha = 1;
    g.fillStyle = c.accent; rr(g, bx, by, Math.max(4, Math.round(bw * (gb.progress || 0))), 6, 3); g.fill();
  }
  return h + 12;
}

/** Price Is Live on the program canvas. Never the answer while the round is open -- it is on screen. */
function drawPriceGame(g, W, H, pg, c, font, now, y) {
  const open = pg.status === 'open' && pg.endsAt > now;
  if (!open && now - (pg.endsAt || 0) > 20_000) return 0;
  const rank = !open ? (pg.board || []).filter((b) => !b.over).slice(0, 3) : [];
  const w = shopCardW(W), h = 100 + rank.length * 22, x = shopCardX(W);
  y -= h; card(g, x, y, w, h, c);
  g.textAlign = 'left';
  pill(g, x + 16, y + 14, open ? 'PRICE IS LIVE' : pg.winner ? 'WINNER' : 'NOBODY', open ? '#7c3aed' : pg.winner ? '#16a34a' : '#475569', font);
  if (open) cardClock(g, c, font, x, y, w, pg.endsAt - now, { size: 20, hot: pg.endsAt - now < 6000 });
  g.font = `700 16px ${font}`; g.fillStyle = c.ink; g.textBaseline = 'top';
  g.fillText(fit(g, open ? `What does ${pg.title} cost?` : `${pg.title} — ${money(pg.actualCents)}`, w - 32), x + 16, y + 44);
  g.font = `600 13px ${font}`; g.fillStyle = c.muted;
  const line = open ? `${pg.players} playing · guess on the watch page · ${pg.prizePct}% off`
    : pg.winner ? `${pg.winner.name} said ${money(pg.winner.cents)} · ${pg.prizePct}% off` : 'everyone went over';
  g.fillText(fit(g, line, w - 32), x + 16, y + 70);
  // Closest three, under the winner's line. Ties on the stage are decided the same way as the prize: earliest first.
  rank.forEach((b, i) => {
    const ry = y + 94 + i * 22;
    g.font = `700 13px ${font}`; g.fillStyle = c.muted; g.fillText(`${i + 1}`, x + 16, ry);
    g.fillStyle = c.ink; g.fillText(fit(g, b.name, w - 150), x + 34, ry);
    g.textAlign = 'right'; g.fillStyle = c.muted; g.fillText(money(b.cents), x + w - 16, ry); g.textAlign = 'left';
  });
  return h + 12;
}

/** A drop on the program canvas: what is left, or whose turn it is. */
function drawDrop(g, W, H, d, c, font, now, y) {
  if (d.ended) return 0;
  const w = shopCardW(W), h = d.priceCents ? 104 : 92, x = shopCardX(W);
  y -= h; card(g, x, y, w, h, c);
  g.textAlign = 'left';
  const soldOut = d.stock <= 0 && !d.offer;
  pill(g, x + 16, y + 14, d.status === 'scheduled' ? 'DROP SOON' : soldOut ? 'SOLD OUT' : 'DROP', d.status === 'scheduled' ? '#7c3aed' : soldOut ? '#475569' : c.accent, font);
  if (d.status === 'scheduled' && d.startsAt) cardClock(g, c, font, x, y, w, d.startsAt - now);
  g.font = `700 16px ${font}`; g.fillStyle = c.ink; g.textBaseline = 'top';
  g.fillText(fit(g, d.title, w - 32), x + 16, y + 42);
  const line = d.status === 'scheduled' ? 'starting soon'
    : d.offer ? `offered to ${d.offer.name} · ${clock(d.offer.until - now)} to claim`
      : soldOut ? 'sold out · join the list on the watch page'
        : `${d.stock} left${d.sold ? ` · ${d.sold} gone` : ''}`;
  // A scarcity offer with no price is not an offer. The auction and the group buy both lead with the number; the
  // drop was the only shop card on the program feed that never said what it cost.
  if (d.priceCents) {
    cardPrice(g, c, font, x, y + h - 16, w, money(d.priceCents), line);
  } else {
    g.font = `600 13px ${font}`; g.fillStyle = c.muted; g.textBaseline = 'top';
    g.fillText(fit(g, line, w - 32), x + 16, y + 66);
  }
  return h + 12;
}

function drawGiveaway(g, W, H, gv, c, font, now, y) {
  if (gv.status !== 'open' && now - (gv.endedAt || 0) > 15_000) return 0;
  if (gv.status === 'cancelled') return 0;
  const w = shopCardW(W), h = 92, x = shopCardX(W);
  y -= h; card(g, x, y, w, h, c);
  g.textAlign = 'left';
  pill(g, x + 16, y + 14, gv.status === 'drawn' ? 'WINNER' : 'GIVEAWAY', gv.status === 'drawn' ? '#16a34a' : '#db2777', font);
  g.font = `700 16px ${font}`; g.fillStyle = c.ink; g.textBaseline = 'top';
  g.fillText(fit(g, gv.status === 'drawn' ? `🎉 ${gv.winner || 'Nobody entered'}` : `🎁 ${gv.prize}`, w - 32), x + 16, y + 44);
  g.font = `600 13px ${font}`; g.fillStyle = c.muted;
  const open = gv.status === 'open' && gv.endsAt > now;
  g.fillText(fit(g, gv.status === 'drawn' ? `won ${gv.prize}` : open ? `${gv.entries || 0} entered · ${clock(gv.endsAt - now)} left · enter on the watch page` : `${gv.entries || 0} entered · drawing soon`, w - 32), x + 16, y + 66);
  return h + 12;
}

function drawShoutout(g, W, H, so, c, font, now) {
  const age = now - (so.ts || 0); if (age < 0 || age > 20_000) return;
  const w = Math.min(560, Math.round(W * 0.48)), h = 84, x = Math.round((W - w) / 2), y = Math.round(H * 0.11);
  g.globalAlpha = Math.min(1, age / 300, (20_000 - age) / 400);
  card(g, x, y, w, h, c);
  g.textAlign = 'left';
  pill(g, x + 16, y + 14, 'GO FOLLOW', c.accent, font);
  g.font = `800 22px ${font}`; g.fillStyle = c.ink; g.textBaseline = 'top'; g.fillText(fit(g, so.name, w - 160), x + 16, y + 44);
  g.font = `600 13px ${font}`; g.fillStyle = c.muted; g.textAlign = 'right';
  g.fillText(fit(g, [so.game, so.url.replace(/^https:\/\//, '')].filter(Boolean).join(' · '), w * 0.5), x + w - 16, y + 52);
  g.globalAlpha = 1;
}

function drawRaid(g, W, H, raid, c, font, now) {
  const left = raid.at - now; if (left < -4000) return;
  const h = 56, y = 0;
  g.fillStyle = c.accent; g.fillRect(0, y, W, h);
  g.fillStyle = isLightHex(c.accent) ? '#0b0e14' : '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `800 22px ${font}`;
  g.fillText(left > 0 ? `Raiding ${raid.name} in ${Math.ceil(left / 1000)}…` : `Raiding ${raid.name} now — see you there!`, W / 2, y + h / 2);
}

/** Called by the stage renderer every frame. */
export function draw(g, W, H, brand, font, now = Date.now(), mode = 'live') {
  const c = resolveCardColors(brand);
  const st = L.api?.getState?.() || {};
  const activeMode = mode || st.streamType || 'live';
  let y = H - Math.round(H * 0.16); // stack above name tags / lower thirds
  if (activeMode === 'shopping') {
    const onStage = shouldDrawAuctionOnStage(st, !!L.api?.externalLive?.());
    if (L.auction && onStage) y -= drawAuction(g, W, H, L.auction, c, font, now, y);
    if (L.groupbuy && onStage) y -= drawGroupBuy(g, W, H, L.groupbuy, c, font, now, y);
    if (L.drop && onStage) y -= drawDrop(g, W, H, L.drop, c, font, now, y);
    if (L.pricegame && onStage) y -= drawPriceGame(g, W, H, L.pricegame, c, font, now, y);
    if (L.giveaway) drawGiveaway(g, W, H, L.giveaway, c, font, now, y);
  }
  if (activeMode === 'gamer') {
    if (st.shoutout) drawShoutout(g, W, H, st.shoutout, c, font, now);
    if (st.raid) drawRaid(g, W, H, st.raid, c, font, now);
  }
}

/** Server messages ('auction' / 'giveaway'), from the poll or as the result of the host's own action. */
/** Is anything actually on the program canvas right now? The stage asks so it knows whether to offer a drag handle. */
export function anyLive() {
  const now = Date.now();
  const st = L.api?.getState?.() || {};
  return !!(
    (L.auction && (L.auction.status === 'live' || now - (L.auction.endedAt || 0) < 15_000))
    || (L.groupbuy && L.groupbuy.status === 'open')
    || (L.drop && !L.drop.ended)
    || (L.pricegame && (L.pricegame.status === 'open' || now - (L.pricegame.endsAt || 0) < 20_000))
    || (L.giveaway && L.giveaway.status !== 'cancelled')
    || (st.shoutout && now - (st.shoutout.ts || 0) < 20_000)
    || (st.raid && st.raid.at - now > -4000)
  );
}

export function onMsg(m) {
  if (m.type === 'sales') return onSales(m);
  if (m.type === 'orders') return onOrders(m);
  if (m.type === 'groupbuy') { L.groupbuy = m.groupbuy || null; renderPanels(); return; }
  if (m.type === 'drop') { L.drop = m.drop || null; renderPanels(); return; }
  if (m.type === 'pricegame') { L.pricegame = m.pricegame || null; renderPanels(); L.api?.requestStageRender?.(); return; }
  if (m.type === 'auction') {
    // A soft close moves endsAt. The card flashes "+Ns" for a moment so a viewer watching the countdown sees
    // WHY it jumped back, rather than watching a timer that appears to stall.
    const added = (m.auction?.endsAt || 0) - (L.auction?.endsAt || 0);
    if (L.auction && m.auction && L.auction.id === m.auction.id && added >= 1000) {
      L.extend = { at: Date.now(), secs: Math.round(added / 1000) };
    }
    L.auction = m.auction || null;
  }
  if (m.type === 'giveaway') L.giveaway = m.giveaway || null;
  renderPanels();
  L.api?.requestStageRender?.();
}

export function initLiveEvents(api) {
  L.api = api;
  const shop = $('#shopSec');
  if (shop) {
    const tips = $('details[data-sec="shop-shopify"]', shop); const au = buildAuction(api), gw = buildGiveaway(api); if (tips) tips.before(au, gw); else shop.append(au, gw); const sales = buildSales(api), first = shop.querySelector(':scope > details.psec'); if (first) first.before(sales); else shop.prepend(sales); sales.after(buildOrders(api)); gw.after(buildGroupBuy(api), buildDrop(api), buildPriceGame(api)); }
  const play = $('.panel[data-panel="gaming"] .panel-body');
  if (play) play.prepend(buildShoutout(api));
  // The host catches up after a reload; while something runs, the panel clock ticks and entries are re-counted.
  let lastGet = 0;
  setInterval(() => {
    if (!api.inStudio()) return;
    const now = Date.now();
    const busy = L.auction?.status === 'live' || L.giveaway?.status === 'open' || L.groupbuy?.status === 'open' || (L.drop && !L.drop.ended) || L.pricegame?.status === 'open';
    if (api.isHost() && (now - lastGet > (busy ? 3000 : 30_000))) { lastGet = now; api.send({ type: 'auction', act: 'get' }); api.send({ type: 'giveaway', act: 'get' }); api.send({ type: 'groupbuy', act: 'get' }); api.send({ type: 'drop', act: 'get' }); api.send({ type: 'pricegame', act: 'get' }); }
    if (busy) renderPanels();
    askSales();
    askOrders();
  }, 1000);
}
