// Gaming shows: the studio in gamer mode and the gamer watch page.
// Covers the frame-rate contract (a game source streams at 60, a camera-only show at 30), the watch-link
// badge only being drawn while an external destination is live, and the gamer watch page's labels,
// collapsed empty state and theater default.
const { chromium } = require('playwright');
const B = process.env.GATHER_URL || 'http://localhost:8080';

let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };

/** Open a studio as host, the way a person does: the broadcast wizard, then the green room. */
async function openStudio(p) {
  await p.goto(B + '/');
  await p.click('#enterStage');
  await p.click('#wGo');
  await p.waitForSelector('#enterDlg[open]', { timeout: 20000 });
  await p.fill('#enterName', 'Gamer Host');
  await p.click('#enterGo');
  await p.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 20000 });
  await p.keyboard.press('Escape');
  return (await p.evaluate(() => window.__gather.studio)).trim();
}

const setStreamType = (p, type) => p.evaluate((t) => {
  const sel = document.querySelector('#wpStreamType');
  sel.value = t;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}, type);

(async () => {
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const errs = [];
  const mk = async (vp) => {
    const ctx = await browser.newContext({ viewport: vp || { width: 1440, height: 900 }, hasTouch: false });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errs.push(e.message));
    return p;
  };
  try {
    const a = await mk();
    const code = await openStudio(a);

    // ---- frame rate: the one profile the capture, the content hint and every viewer sender are built from
    const camOnly = await a.evaluate(() => window.__gatherVideoProfile());
    check('a camera-only show captures and sends at 30 fps, holding resolution',
      camOnly.captureFps === 30 && camOnly.maxFramerate === 30 && camOnly.degradationPreference === 'maintain-resolution' && camOnly.contentHint === 'detail',
      JSON.stringify(camOnly));

    await setStreamType(a, 'gamer');
    await a.waitForTimeout(400);
    const gamerNoSource = await a.evaluate(() => window.__gatherVideoProfile());
    check('a gaming show with no game source yet still streams at 30', gamerNoSource.captureFps === 30 && gamerNoSource.maxFramerate === 30, JSON.stringify(gamerNoSource));

    // A capture card or a cloud-gaming tab is a game source just as much as a shared game window is.
    await a.evaluate(() => { window.__gather.local.gameSrc = 'card'; });
    const withCard = await a.evaluate(() => window.__gatherVideoProfile());
    check('a capture-card game source allows 60 fps and keeps frames over resolution',
      withCard.captureFps === 60 && withCard.maxFramerate === 60 && withCard.degradationPreference === 'maintain-framerate' && withCard.contentHint === 'motion',
      JSON.stringify(withCard));
    const scaled = await a.evaluate(() => window.__gatherVideoProfile(360));
    check('…at every quality a viewer can pick', scaled.maxFramerate === 60 && scaled.scaleResolutionDownBy === 2, JSON.stringify(scaled));

    // The program canvas is actually captured at that rate.
    await a.evaluate(() => { document.querySelector('#wpQueue')?.click(); });
    const w = await mk();
    await w.goto(B + '/w/' + code);
    const playing = await w.waitForFunction(() => document.querySelector('#wDirect')?.videoWidth > 0, null, { timeout: 30000 }).then(() => true).catch(() => false);
    check('a viewer gets the gaming show over WebRTC', playing);

    const sender = await a.evaluate(async () => {
      const v = [...(window.__gather.viewers?.values() || [])][0];
      const s = v?.pc?.getSenders?.().find((x) => x.track?.kind === 'video');
      if (!s) return null;
      const p = s.getParameters();
      return { maxFramerate: p.encodings?.[0]?.maxFramerate || 0, degradationPreference: p.degradationPreference || '' };
    });
    check('the Direct sender is given 60 fps while a game source is active',
      !!sender && sender.maxFramerate === 60 && sender.degradationPreference === 'maintain-framerate', JSON.stringify(sender));

    await a.evaluate(() => { window.__gather.local.gameSrc = ''; });
    await a.waitForTimeout(1600); // the watcher hands every viewer the 30 fps picture back
    const backTo30 = await a.evaluate(async () => {
      const v = [...(window.__gather.viewers?.values() || [])][0];
      const s = v?.pc?.getSenders?.().find((x) => x.track?.kind === 'video');
      return s ? (s.getParameters().encodings?.[0]?.maxFramerate || 0) : null;
    });
    check('…and back to 30 when the game source goes away', backTo30 === 30, String(backTo30));

    // ---- the baked watch-link badge: only while an external destination is live
    const badgeOff = await a.evaluate(() => window.__gather.badgeRect);
    check('a direct-only show doesn’t bake the watch-link badge over the player controls', badgeOff === null, JSON.stringify(badgeOff));
    await a.evaluate(() => { window.__gather.state.live = { on: true, since: Date.now(), links: [] }; });
    await a.waitForTimeout(500);
    const badgeOn = await a.evaluate(() => window.__gather.badgeRect);
    check('…and does bake it once the show is going out to YouTube/Twitch', !!badgeOn && badgeOn.w > 0, JSON.stringify(badgeOn));
    await a.evaluate(() => { window.__gather.state.live = null; });

    // ---- the watch page: controls, labels, collapsed empty state, theater
    const scrim = await w.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('#wCtrls'));
      return { bg: cs.backgroundImage, padTop: parseFloat(cs.paddingTop) };
    });
    check('the player controls sit on a scrim, so the icons read over any picture',
      /gradient/.test(scrim.bg) && scrim.padTop >= 30, JSON.stringify(scrim));

    const unmute = await w.evaluate(() => {
      const b = document.querySelector('#wUnmute');
      b.hidden = false;
      const r = b.getBoundingClientRect(), pl = document.querySelector('#wPlayerWrap').getBoundingClientRect();
      const row = document.querySelector('#wMute').getBoundingClientRect();
      return { left: r.left - pl.left, bottom: pl.bottom - r.bottom, w: r.width, plW: pl.width, overCentre: r.left < pl.left + pl.width * 0.5 && r.right > pl.left + pl.width * 0.5, aboveCtrls: r.bottom <= row.top + 2, label: b.textContent.trim() };
    });
    check('sound-on is a pill at the bottom-left, clear of the middle of the stage and of the controls',
      !unmute.overCentre && unmute.left < unmute.plW * 0.25 && unmute.aboveCtrls && /sound/i.test(unmute.label), JSON.stringify(unmute));

    const labels = await w.evaluate(() => ({
      mood: document.querySelector('#wRoomLvl').textContent.trim(),
      meta: document.querySelector('#wRoomMeta').textContent.trim(),
      metaShown: !document.querySelector('#wRoomMeta').hidden,
      xpServer: document.querySelector('#wXpServer').textContent.trim(),
      ptXp: document.querySelector('#wPtXp').textContent.trim(),
      gamerBadges: [...document.querySelectorAll('#wWatchBadgeTxt, #wCreatorType')].filter((e) => !e.closest('[hidden]') && !e.hidden && /gamer/i.test(e.textContent)).length,
    }));
    check('the hype meter says one thing: "Hype <n>%"', labels.mood === 'Hype', labels.mood);
    check('…and the subtitle names the top of the scale', labels.metaShown && /100% is the loudest/.test(labels.meta), labels.meta);
    check('signed out, XP says what signing in is for', labels.xpServer === 'Sign in to keep your XP', labels.xpServer);
    check('…and the running total is marked as guest XP', /guest XP$/.test(labels.ptXp), labels.ptXp);
    check('the gamer badge is on the page once, not twice', labels.gamerBadges === 1, String(labels.gamerBadges));

    const theater = await w.evaluate(() => document.querySelector('#wv').classList.contains('theater'));
    check('a gaming show opens in theater mode on a desktop', theater);
    await w.evaluate(() => document.querySelector('#wTheaterBtn').click()); // the top bar hides in theater mode
    await w.waitForTimeout(150);
    const remembered = await w.evaluate(() => ({ on: document.querySelector('#wv').classList.contains('theater'), pref: localStorage.getItem('gather:w:wTheater') }));
    check('…and the viewer’s own choice is remembered', remembered.on === false && remembered.pref === 'false', JSON.stringify(remembered));

    // ---- the collapsed empty state
    await a.evaluate(() => { const q = document.querySelector('#wpQueue'); if (q.checked) q.click(); });
    await w.waitForFunction(() => !document.querySelector('#wModeLull')?.hidden, null, { timeout: 15000 }).catch(() => undefined);
    const lull = await w.evaluate(() => ({
      lull: !document.querySelector('#wModeLull')?.hidden,
      play: !document.querySelector('#wModePlay')?.hidden,
      text: document.querySelector('#wModeLull')?.textContent.trim() || '',
      lines: document.querySelectorAll('#wModeLull .wv-play-lull-t').length,
    }));
    check('with no line and no prediction, the play-along card is one line, not two empty cards',
      lull.lull && !lull.play && lull.lines === 1 && /Queue opens when .+ calls it/.test(lull.text), JSON.stringify(lull));

    await a.evaluate(() => { const q = document.querySelector('#wpQueue'); if (!q.checked) q.click(); });
    const expanded = await w.waitForFunction(() => !document.querySelector('#wModePlay')?.hidden, null, { timeout: 15000 }).then(() => true).catch(() => false);
    check('…and it opens back out the moment the line opens', expanded && await w.evaluate(() => !!document.querySelector('#wModeLull')?.hidden));

    // ---- predictions and the queue as moments (gamer mode)
    await a.evaluate(() => {
      const ps = document.querySelector('#gmPredictPresets [data-gmpredict="Survive the boss?"]');
      ps.click();
    });
    await w.waitForFunction(() => !!document.querySelector('#wModePoll .wv-pred'), null, { timeout: 15000 }).catch(() => undefined);
    const pred = await w.evaluate(() => {
      const card = document.querySelector('#wModePoll .wv-pred');
      if (!card) return null;
      const ring = card.querySelector('.wv-pred-ring');
      return {
        q: card.querySelector(':scope > b')?.textContent || '',
        opts: [...card.querySelectorAll('.wv-vote button')].map((b) => b.textContent.trim()),
        tall: Math.round(card.querySelector('.wv-vote button')?.getBoundingClientRect().height || 0),
        ring: !!ring && !ring.hidden,
        wager: !!card.querySelector('.wv-wager'),
        xpBadge: !document.querySelector('#wXpBadge').hidden,
      };
    });
    check('a one-tap preset puts a prediction on the watch page as two big outcomes',
      !!pred && /Survive the boss/.test(pred.q) && pred.opts.length === 2 && pred.tall >= 40, JSON.stringify(pred));
    check('…with a countdown ring to the lock and the XP stake row', !!pred?.ring && !!pred?.wager);
    check('…and the XP wallet stays in the header while it is open', !!pred?.xpBadge);

    // XP only: nothing in this flow can reach a payment.
    const money = await w.evaluate(async () => {
      const card = document.querySelector('#wModePoll .wv-pred');
      const PAY = /wcheckout|wshopbuy|wcartbuy|wauctionpay|wcheckdone|wshopdone/;
      const seen = [];
      const real = window.fetch;
      window.fetch = (...args) => { seen.push(String(args[0])); return real(...args); };
      card.querySelector('.wv-wager button:last-child')?.click();
      card.querySelector('.wv-vote button')?.click();
      await new Promise((r) => setTimeout(r, 1200));
      window.fetch = real;
      const text = card.textContent;
      return {
        payCalls: seen.filter((u) => PAY.test(u)),
        currency: /[$£€]\d|\bUSD\b/.test(text),
        payButtons: card.querySelectorAll('.wv-buy, .wv-drop-buy, #wBagPay, [data-reward]').length,
      };
    });
    check('a prediction is XP only: no payment call is reachable from it',
      money.payCalls.length === 0 && !money.currency && money.payButtons === 0, JSON.stringify(money));

    const staked = await w.evaluate(() => {
      const card = document.querySelector('#wModePoll .wv-pred');
      return { stake: card.querySelector('.wv-pred-stake')?.textContent || '', voted: !!card.querySelector('.wv-vote button.mine') };
    });
    check('…and the card says what the viewer has riding on it', staked.voted && /XP/.test(staked.stake), JSON.stringify(staked));

    // Settle it from the studio: the watch page shows what the call paid.
    await a.evaluate(() => window.__gatherToolsApi.pollResolve(0));
    const paid = await w.waitForFunction(() => document.querySelector('#wModePoll .wv-pred-paid')?.textContent || null, null, { timeout: 15000 }).then((h) => h.jsonValue()).catch(() => '');
    check('once the host settles it, the payout state says what it paid', /XP/.test(paid) && /(You called it|took it)/.test(paid), String(paid));

    // The line: where you stand, and roughly how long that is.
    const queued = await w.evaluate(async () => {
      const card = document.querySelector('#wModeQueue');
      const input = card.querySelector('input.input');
      if (input) input.value = 'TestPad';
      card.querySelector('.btn.primary')?.click();
      await new Promise((r) => setTimeout(r, 2500));
      const c = document.querySelector('#wModeQueue [data-card="queue"]');
      return { place: c?.querySelector('.wv-q-place b')?.textContent || '', turn: c?.querySelector('.wv-q-turn')?.textContent || '', text: c?.textContent || '' };
    });
    check('joining the line shows a clear "Your turn" state at the head of it',
      /Your turn/.test(queued.turn) || /#1/.test(queued.place), JSON.stringify(queued));

    const eta = await w.evaluate(() => {
      // With a turn length published by the host, a wait is minutes, not a bare number.
      const el = document.createElement('div');
      return typeof window.__gatherWaitText === 'function' ? window.__gatherWaitText(3, 240000) : 'n/a';
    });
    check('the wait is given in minutes once the host has an average turn length', eta === 'about 12 min', String(eta));

    // ---- the game strip and the moments timeline
    await a.evaluate(() => {
      const hud = window.__gatherGamerHud;
      hud.on = true; hud.game = 'Valorant'; hud.mode = 'Ranked · Solo';
      hud.wins = 4; hud.losses = 2; hud.kills = 19; hud.deaths = 7;
      window.__syncGamerHud();
      document.querySelector('#gmTimerToggle').click();
    });
    const stripText = await w.waitForFunction(() => {
      const s = document.querySelector('#wGameStrip');
      return s && !s.hidden ? s.textContent : null;
    }, null, { timeout: 20000 }).then((h) => h.jsonValue()).catch(() => '');
    check('the game strip shows what the host is playing, the score and the round clock',
      /Valorant/.test(stripText) && /Ranked/.test(stripText) && /4–2/.test(stripText) && /19–7/.test(stripText) && /Round/.test(stripText) && /Hype/.test(stripText),
      String(stripText));
    const ticking = await w.evaluate(async () => {
      const read = () => document.querySelector('#wGsClock')?.textContent || '';
      const a1 = read();
      await new Promise((r) => setTimeout(r, 2200));
      return { a1, a2: read() };
    });
    check('…and the round clock counts on between feeds', ticking.a2 !== ticking.a1 && /^\d\d:\d\d$/.test(ticking.a2), JSON.stringify(ticking));

    // A synthetic feed: a hype spike, a prediction landing and a clip should each leave one marker.
    const markers = await w.evaluate(() => {
      const W = window.__gatherWatch;
      W.moments.length = 0;
      W.hypeHigh = false;
      W.lastSettled = '';
      W.catchup = [];
      W.hype = 88;
      window.__gatherRecordMoments({ poll: { id: 'syn1', kind: 'predict', q: 'Clutch?', opts: ['Yes', 'No'], answer: 0, until: Date.now() - 1000 } });
      window.__gatherAddMoment('clip', 'Clipped the ace');
      W.hype = 40;
      window.__gatherRecordMoments({});   // falling back below the threshold is not a second spike
      W.hype = 91;
      window.__gatherRecordMoments({});   // crossing up again is
      const kinds = [...document.querySelectorAll('#wTimeline .wv-tl-m')].map((b) => b.dataset.kind);
      return { kinds, shown: !document.querySelector('#wTimeline').hidden, labels: [...document.querySelectorAll('#wTimeline .wv-tl-m')].map((b) => b.getAttribute('aria-label')) };
    });
    check('a hype spike, a settled prediction and a clip each leave one marker on the timeline',
      markers.shown
      && markers.kinds.filter((k) => k === 'hype').length === 2
      && markers.kinds.filter((k) => k === 'predict').length === 1
      && markers.kinds.filter((k) => k === 'clip').length === 1,
      JSON.stringify(markers.kinds));
    check('…each saying what it was', markers.labels.some((l) => /Clipped the ace/.test(l)) && markers.labels.some((l) => /Clutch\? → Yes/.test(l)), JSON.stringify(markers.labels));

    await w.close();

    // ---- studio gaming mode: the scene strip, the rail default and the source picker
    const strip = await a.evaluate(() => ({
      first: [...document.querySelectorAll('#sceneStrip .scene .sc-name')].slice(0, 4).map((e) => e.firstChild.textContent.trim()),
      hasGame: [...document.querySelectorAll('#sceneStrip .scene .sc-name')].some((e) => /Game \+ facecam/.test(e.textContent)),
      total: document.querySelectorAll('#sceneStrip .scene:not(.add)').length,
    }));
    check('on a gaming show the gaming scenes come first in the strip',
      strip.first.includes('Game + facecam') && strip.hasGame && strip.total > 4, JSON.stringify(strip));

    const panelOpen = await a.evaluate(() => ({
      tab: window.__gather.tab,
      gamingShown: !document.querySelector('.panel[data-panel="gaming"]')?.hidden,
      chatEmpty: !document.querySelector('#msgs').children.length,
    }));
    check('a gaming show with an empty chat opens on the Gaming panel',
      panelOpen.gamingShown && panelOpen.tab === 'gaming', JSON.stringify(panelOpen));

    const sources = await a.evaluate(() => [...document.querySelectorAll('#gmSourceActions [data-gmsrc]')].filter((b) => !b.hidden).map((b) => b.dataset.gmsrc));
    check('Add your game offers the three ways in', JSON.stringify(sources) === JSON.stringify(['window', 'card', 'tab']), JSON.stringify(sources));
    check('…with the capture-card HDCP hint in the panel', /HDCP/.test(await a.textContent('#gmSourceHint')));

    // A capture card is a video input: pick one and the studio treats it as a game source.
    if (!(await a.isVisible('#gmSourceActions [data-gmsrc="card"]'))) {
      await a.click('[data-tab="gaming"]');
      await a.waitForSelector('#gmSourceActions [data-gmsrc="card"]', { state: 'visible', timeout: 5000 });
    }
    await a.click('#gmSourceActions [data-gmsrc="card"]');
    await a.waitForSelector('#gmCardPick:not([hidden])', { timeout: 10000 });
    const devices = await a.evaluate(() => document.querySelectorAll('#gmCardSelect option').length);
    check('the capture-card picker lists the machine’s video inputs', devices >= 1, String(devices));
    await a.click('#gmCardGo');
    await a.waitForFunction(() => !!window.__gather.local.gameSrc, null, { timeout: 15000 }).catch(() => undefined);
    const added = await a.evaluate(() => ({
      src: window.__gather.local.gameSrc,
      game: !!window.__gather.local.pres?.game,
      profile: window.__gatherVideoProfile(),
      scene: window.__gather.state.scene,
      state: document.querySelector('#gmSourceState').textContent,
    }));
    check('a capture card becomes the game source, at 60 fps', added.src === 'card' && added.game && added.profile.captureFps === 60, JSON.stringify({ src: added.src, fps: added.profile.captureFps }));
    check('…and the studio cuts to Game + facecam by itself', added.scene === 'p-game', added.scene);
    check('…and the panel says which source is on', /Capture card/.test(added.state), added.state);

    // A scene the host picked wins: adding a source again must not move them.
    await a.evaluate(() => { document.querySelector('#gmSourceStop').click(); });
    await a.evaluate(() => {
      const other = [...document.querySelectorAll('#sceneStrip .scene')].find((b) => /Side by side|Grid|Solo/.test(b.textContent));
      if (other) other.click();
    });
    const chosen = await a.evaluate(() => window.__gather.state.scene);
    await a.click('#gmSourceActions [data-gmsrc="card"]');
    await a.waitForSelector('#gmCardPick:not([hidden])', { timeout: 10000 });
    await a.click('#gmCardGo');
    await a.waitForFunction(() => !!window.__gather.local.gameSrc, null, { timeout: 15000 }).catch(() => undefined);
    const kept = await a.evaluate(() => ({ scene: window.__gather.state.scene, chosen: !!window.__gather.sceneChosen }));
    // The studio's own AI director may still move the stage on its own; what must not happen is the
    // game source cutting to Game + facecam over a scene the host reached for.
    check('once the host has picked a scene, adding a game source doesn’t cut to Game + facecam',
      kept.chosen && kept.scene !== 'p-game', `${chosen} -> ${kept.scene}`);

    // ---- the Gaming view in the Stream Controller
    await a.click('.rail-btn[data-tab="controller"]');
    await a.waitForTimeout(400);
    const gmShown = await a.evaluate(() => !document.querySelector('#ctrlGaming')?.hidden);
    check('the Stream Controller grows a Gaming view on a gaming show', gmShown);

    // It is one floating controller, not a second one.
    const windows = await a.evaluate(() => document.querySelectorAll('.ctrl-float-win').length);
    check('…inside the one Floating Stream Controller, not a second window', windows === 1, String(windows));

    // Every action in the view is the panel's own function: swap the function and the button follows.
    const wired = await a.evaluate(() => {
      const calls = [];
      const api = window.__gatherToolsApi;
      const keep = { queueCallNext: api.queueCallNext, queuePass: api.queuePass, pollLock: api.pollLock, pollResolve: api.pollResolve, triggerClip: api.triggerClip };
      api.queueCallNext = () => { calls.push('queueCallNext'); return null; };
      api.queuePass = () => { calls.push('queuePass'); return null; };
      api.pollLock = () => { calls.push('pollLock'); return null; };
      api.pollResolve = (i) => { calls.push('pollResolve:' + i); return null; };
      api.triggerClip = () => { calls.push('triggerClip'); };
      for (const id of ['#ctrlGmCall', '#ctrlGmPass', '#ctrlGmLock', '#ctrlGmClip']) {
        const b = document.querySelector(id);
        b.disabled = false;
        b.click();
      }
      const deck = document.querySelector('#streamCtrlDeck');
      for (const key of ['n', 'p', 'l', 'c', '2']) deck.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      Object.assign(api, keep);
      return calls;
    });
    check('Call next, Pass, Lock and Clip in the Gaming view run the panel’s own functions',
      ['queueCallNext', 'queuePass', 'pollLock', 'triggerClip'].every((k) => wired.includes(k)), JSON.stringify(wired));
    check('…and so do the keyboard shortcuts',
      wired.filter((k) => k === 'queueCallNext').length === 2 && wired.filter((k) => k === 'pollLock').length === 2, JSON.stringify(wired));

    // Resolving a prediction from the view settles the real one.
    await a.evaluate(() => {
      document.querySelector('.rail-btn[data-tab="show"]').click();
    });
    await a.waitForTimeout(200);
    const settled = await a.evaluate(async () => {
      const api = window.__gatherToolsApi;
      window.__gather.state.poll = { id: 'p1', kind: 'predict', q: 'Do we clutch this round?', opts: ['Yes', 'No'], until: Date.now() + 60000, answer: -1 };
      window.__gather.pollCounts = [3, 1];
      const locked = !!api.pollLock();
      const after = api.getWatchRoom().poll;
      const resolved = !!api.pollResolve(0);
      return { locked, openAfterLock: after.open, answer: window.__gather.state.poll?.answer, resolved };
    });
    check('Lock closes voting and Resolve settles it, through the same host actions',
      settled.locked && settled.openAfterLock === false && settled.resolved && settled.answer === 0, JSON.stringify(settled));

    const roomNums = await a.evaluate(() => {
      const r = window.__gatherToolsApi.getWatchRoom();
      return { hype: r.hype, hasHype: typeof r.hype === 'number', label: r.hypeLabel };
    });
    check('the Gaming view reads the same hype the watch page shows',
      roomNums.hasHype && roomNums.hype >= 0 && roomNums.hype <= 100 && !!roomNums.label, JSON.stringify(roomNums));

    const perf = await a.evaluate(() => ({ fps: document.querySelector('#gmPerfFps').textContent, limit: document.querySelector('#gmPerfLimit').textContent, first: document.querySelector('#gmGameFirst').checked }));
    check('the performance strip reads the program’s real rate', /\d+ \/ 60 fps/.test(perf.fps), JSON.stringify(perf));
    check('…with Game first on by default', perf.first === true);

    await a.close();
  } catch (e) {
    check('the gaming suite ran', false, e.message);
    console.log(e.stack);
  }
  await browser.close();
  console.log('errors', JSON.stringify(errs));
  process.exit(ok ? 0 : 1);
})();
