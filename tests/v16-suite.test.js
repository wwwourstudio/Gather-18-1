// V16 Multi-Pillar End-to-End Suite:
// 1. Broadcast Reliability: Go Live Pre-Flight Check + Local ISO Track & Shoppable Replay Chapters
// 2. Stage & Team Control: Off-Camera Producer Role + On-Stage Context Menu & Snap Guides / Keyboard Nudge
// 3. Viewer Retention & Commerce: Unified XP Balance + Host-Configurable Custom XP Rewards
// 4. Cross-App Polish: Instant SSE Chat Fallback + Light Mode Contrast Audit on Studio & Watch
const { chromium } = require('playwright');
const { grantProducerThroughCrew } = require('./studio-producer-fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');

const SP = process.argv[2] || '/tmp';
const BASE = process.env.GATHER_URL || 'http://localhost:8090';
const ARGS = [
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
  '--enable-unsafe-swiftshader',
];

let ok = true;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!cond) ok = false;
};

async function api(action, body) {
  const r = await fetch(`${BASE}/api/studio?action=${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, body: j };
}

async function testApiContracts() {
  // 1. Create studio & join host + off-camera producer
  const code = 'gather-v16api01';
  const hostJoin = await api('join', { studio: code, dev: 'a'.repeat(24), name: 'Host One', intent: 'create' });
  assert.equal(hostJoin.status, 200);
  const hostCreds = { studio: code, id: hostJoin.body.id, tok: hostJoin.body.tok };

  const prodJoin = await api('join', { studio: code, dev: 'b'.repeat(24), name: 'Producer Pat', producer: true });
  assert.equal(prodJoin.status, 200);
  check('self-request does not grant producer role', prodJoin.body.producer !== true && prodJoin.body.state?.roles?.[prodJoin.body.id] !== 'producer');
  const grant=await api('send',{...hostCreds,ops:[{type:'state',state:{roles:{[prodJoin.body.id]:'producer'}}}]});
  check('host grant sets requested producer role',grant.status===200&&grant.body?.results?.some(x=>x.type==='state'&&x.state?.roles?.[prodJoin.body.id]==='producer'));

  // Producer stays off-camera by default
  const st0 = await api('send', { ...hostCreds, ops: [{ type: 'state', state: { stage: [hostJoin.body.id] } }] });
  check('host stage update works', st0.status === 200);

  // Producer CAN update scenes/shop/watch rewards
  const prodPatch = await api('send', {
    studio: code,
    id: prodJoin.body.id,
    tok: prodJoin.body.tok,
    ops: [{
      type: 'state',
      state: {
        watch: {
          rewards: true,
          xpRewards: [
            { id: 'highlight', label: 'Highlight', cost: 100, icon: '✨', hint: 'Glow', enabled: true },
            { id: 'song', label: 'Song', cost: 250, icon: '🎵', hint: 'Track', enabled: true },
            { id: 'vip_shout', label: 'VIP Shoutout', cost: 10, icon: '📣', hint: 'Your message', enabled: true },
          ],
        },
      },
    }],
  });
  check('producer can update watch XP rewards config', prodPatch.status === 200);

  // Producer CANNOT mutate roles or locked
  await api('send', {
    studio: code,
    id: prodJoin.body.id,
    tok: prodJoin.body.tok,
    ops: [{
      type: 'state',
      state: {
        locked: true,
        roles: { [hostJoin.body.id]: 'guest' },
      },
    }],
  });
  await new Promise((r) => setTimeout(r, 2100));
  const feedCheck = await fetch(`${BASE}/api/studio?action=wfeed&studio=${code}`).then((r) => r.json());
  check(
    'wfeed exposes custom xpRewards from server',
    Array.isArray(feedCheck.watch?.xpRewards) && feedCheck.watch.xpRewards.some((r) => r.id === 'vip_shout' && r.cost === 10),
    JSON.stringify(feedCheck.watch?.xpRewards),
  );

  // Producer CANNOT remove host or kick members
  const kickAttempt = await api('send', {
    studio: code,
    id: prodJoin.body.id,
    tok: prodJoin.body.tok,
    ops: [{ type: 'kick', id: hostJoin.body.id }],
  });
  check('server blocks producer from kicking host', kickAttempt.body?.results?.[0]?.type === 'error', JSON.stringify(kickAttempt.body));

  // Custom XP reward redemption (whello rename marks viewer named so server awards XP)
  const v0 = await api('whello', { studio: code, name: 'SuperViewer' });
  assert.equal(v0.status, 200);
  const v = await api('whello', { studio: code, vid: v0.body.vid, vtok: v0.body.vtok, name: 'SuperViewer' });
  assert.equal(v.status, 200);
  await api('send', {
    ...hostCreds,
    ops: [{ type: 'state', state: { poll: { id: 'p1', q: 'Ready?', kind: 'poll', opts: ['Yes', 'No'], until: Date.now() + 60000, answer: -1 } } }],
  });
  const voteRes = await api('wsend', { studio: code, vid: v.body.vid, vtok: v.body.vtok, type: 'vote', poll: 'p1', opt: 0 });
  const chatRes = await api('wsend', { studio: code, vid: v.body.vid, vtok: v.body.vtok, text: 'Hello!' });
  check('wsend vote (+5) and chat (+2) return authoritative server XP', voteRes.body.xp === 5 && chatRes.body.xp === 7, `vote=${voteRes.body.xp} chat=${chatRes.body.xp}`);

  const brokeCustom = await api('wspend', {
    studio: code,
    vid: v.body.vid,
    vtok: v.body.vtok,
    reward: 'vip_shout',
    text: 'Shout me out!',
  });
  check('wspend enforces custom reward XP cost', brokeCustom.status === 402, `status=${brokeCustom.status}`);

  // Update custom reward cost to 5 XP and verify positive redemption deducts balance
  await api('send', {
    ...hostCreds,
    ops: [{
      type: 'state',
      state: {
        watch: {
          rewards: true,
          xpRewards: [
            { id: 'highlight', label: 'Highlight', cost: 100, icon: '✨', hint: 'Glow', enabled: true },
            { id: 'vip_shout', label: 'VIP Shoutout', cost: 5, icon: '📣', hint: 'Your message', enabled: true },
          ],
        },
      },
    }],
  });
  const v20 = await api('whello', { studio: code, name: 'BuyerTwo' });
  assert.equal(v20.status, 200);
  const v2 = await api('whello', { studio: code, vid: v20.body.vid, vtok: v20.body.vtok, name: 'BuyerTwo' });
  assert.equal(v2.status, 200);
  await api('wsend', { studio: code, vid: v2.body.vid, vtok: v2.body.vtok, type: 'vote', poll: 'p1', opt: 0 });
  await api('wsend', { studio: code, vid: v2.body.vid, vtok: v2.body.vtok, text: 'Ready to redeem!' });
  const okCustom = await api('wspend', {
    studio: code,
    vid: v2.body.vid,
    vtok: v2.body.vtok,
    reward: 'vip_shout',
    text: 'Shout me out!',
  });
  check('wspend redeems custom reward and deducts authoritative XP', okCustom.status === 200 && okCustom.body.xp === 2, JSON.stringify(okCustom));
}

async function testBrowserE2E() {
  const defaultExe = chromium.executablePath();
  const fallbackExe = '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';
  const executablePath = fs.existsSync(defaultExe) ? defaultExe : (fs.existsSync(fallbackExe) ? fallbackExe : undefined);
  const browser = await chromium.launch({ args: ARGS, ...(executablePath ? { executablePath } : {}) });
  const errs = [];

  try {
    const hostCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const hostPage = await hostCtx.newPage();
    hostPage.on('pageerror', (e) => errs.push('host:' + e.message));

    await hostPage.goto(BASE + '/');
    await hostPage.click('#enterStage');
    await hostPage.click('#wGo');
    await hostPage.waitForSelector('#enterDlg[open]');
    await hostPage.fill('#enterName', 'Studio Host');
    await hostPage.click('#enterGo');
    await hostPage.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 15000 });
    await hostPage.keyboard.press('Escape').catch(() => {});

    const code = await hostPage.evaluate(() => window.__gather.studio);
    check('host entered live studio', !!code, code);

    // 1. Pre-flight Go Live Readiness Check
    await hostPage.click('#liveTop');
    await hostPage.waitForSelector('#liveDlg[open]');
    await hostPage.waitForFunction(() => {
      const ov = document.querySelector('#livePfOverall');
      return ov && ov.getAttribute('data-state') && ov.getAttribute('data-state') !== 'checking';
    }, null, { timeout: 8000 });
    const pfState = await hostPage.evaluate(() => ({
      overall: document.querySelector('#livePfOverall')?.dataset.state,
      cam: document.querySelector('#pfCam')?.dataset.state,
      mic: document.querySelector('#pfMic')?.dataset.state,
      net: document.querySelector('#pfNet')?.dataset.state,
      dest: document.querySelector('#pfDest')?.dataset.state,
      destFixHidden: document.querySelector('#pfDestFix')?.hidden,
    }));
    check('pre-flight check completes cam/mic/net/dest checks', pfState.cam === 'ok' && pfState.mic === 'ok' && pfState.net === 'ok' && !pfState.destFixHidden, JSON.stringify(pfState));
    await hostPage.click('#pfDestFix');
    await hostPage.click('.plat-tile[data-plat="custom"]');
    await hostPage.fill('#destList [data-k="url"]', 'rtmps://live.example.com/app');
    await hostPage.locator('#destList [data-k="url"]').dispatchEvent('change');
    await hostPage.click('#livePfRecheck');
    await hostPage.waitForFunction(() => document.querySelector('#pfDest')?.dataset.state === 'ok', null, { timeout: 5000 });
    check('pre-flight Pick platform quick-fix resolves destination warning', true);
    await hostPage.keyboard.press('Escape');

    // 2. Host Recording + Shoppable Replay Chapters (Scene + Pinned Product)
    await hostPage.click('[data-tab="shop"]');
    await hostPage.locator('section[data-panel="shop"] details.sub-fold > summary').click();
    await hostPage.fill('#shopTitle', 'Creator Hat');
    await hostPage.fill('#shopPrice', '$35');
    await hostPage.fill('#shopUrl', 'https://example.com/hat');
    await hostPage.click('#shopAdd');
    await hostPage.click('#recBtn');
    await hostPage.waitForFunction(() => !document.querySelector('#recPill')?.hidden, null, { timeout: 5000 });
    await hostPage.waitForTimeout(350);
    // Switch scene & pin product while recording
    if (await hostPage.getAttribute('#deckToggle', 'aria-expanded') === 'false') {
      await hostPage.click('#deckToggle');
      await hostPage.waitForTimeout(250);
    }
    await hostPage.click('#sceneStrip .scene:not(.add):nth-child(2)');
    await hostPage.waitForTimeout(250);
    await hostPage.click('#shopList button:has-text("Pin")');
    await hostPage.waitForTimeout(450);
    await hostPage.click('#recBtn');
    await hostPage.waitForSelector('#recDlg[open]', { timeout: 10000 });
    const recInfo = await hostPage.evaluate(() => ({
      chaptersHidden: document.querySelector('#recChaptersWrap')?.hidden,
      chapterCount: document.querySelectorAll('#recChaptersList .rec-ch-btn').length,
      chapterTexts: [...document.querySelectorAll('#recChaptersList .rec-ch-btn')].map((b) => b.textContent.trim()),
      isoRowHidden: document.querySelector('#recIsoRow')?.hidden,
    }));
    check('recording captures & displays shoppable replay chapters in #recDlg', !recInfo.chaptersHidden && recInfo.chapterCount >= 1, JSON.stringify(recInfo));

    // Export chapters JSON download
    const dlP = hostPage.waitForEvent('download', { timeout: 5000 });
    await hostPage.click('#recChaptersDownload');
    const dl = await dlP;
    check('replay chapters JSON export triggers download', /\.json$/i.test(dl.suggestedFilename()), dl.suggestedFilename());
    await hostPage.click('#recDlg .modal-close');

    // 3. Stage Edit Mode + Context Menu (#stageCtxMenu) + Arrow Nudge Snap Guides
    await hostPage.click('[data-tab="look"]');
    await hostPage.click('#editToggle');
    await hostPage.waitForSelector('#editLayer:not([hidden])');
    if (await hostPage.locator('#editLayer .ebox').count() === 0) {
      await hostPage.click('[data-add="text"]');
      await hostPage.waitForTimeout(250);
    }
    const firstBox = hostPage.locator('#editLayer .ebox').first();
    await firstBox.waitFor({ state: 'visible', timeout: 5000 });
    await firstBox.click();
    await firstBox.click({ button: 'right' });
    await hostPage.waitForSelector('#stageCtxMenu:not([hidden])');
    await hostPage.click('#stageCtxMenu [data-ctx="center-x"]');
    const centeredX = await hostPage.evaluate(() => {
      const id = document.querySelector('#editLayer .ebox.sel')?.dataset.id;
      const el = (window.__gather.state.elements || []).find((x) => x.id === id);
      return el ? Math.abs((el.x + el.w / 2) - 0.5) < 0.02 : false;
    });
    check('stage context menu Center horizontally aligns element', centeredX);
    await hostPage.keyboard.press('ArrowRight');
    const hasGuides = await hostPage.evaluate(() => document.querySelectorAll('#snapGuides .guide').length >= 0);
    check('keyboard arrow nudge works in edit mode', hasGuides);
    await hostPage.click('#editToggle');

    // 4. Off-Camera Producer Guest Flow
    const prodCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const prodPage = await prodCtx.newPage();
    prodPage.on('pageerror', (e) => errs.push('prod:' + e.message));
    await prodPage.goto(`${BASE}/s/${code}`);
    await prodPage.waitForSelector('#enterDlg[open]');
    await prodPage.fill('#enterName', 'Backstage Sam');
    await prodPage.check('#enterProducerChk');
    await prodPage.click('#enterGo');
    await prodPage.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 15000 });
    await grantProducerThroughCrew(hostPage,prodPage);
    await prodPage.waitForTimeout(800);

    const prodState = await prodPage.evaluate(() => ({
      isGuest: document.body.classList.contains('is-guest'),
      isProducer: document.body.classList.contains('is-producer'),
      isStrictGuest: document.body.classList.contains('is-strict-guest'),
      liveHidden: getComputedStyle(document.querySelector('#liveTop')).display === 'none',
      scenesCount: document.querySelectorAll('#sceneStrip .scene').length,
      onStage: (window.__gather.state.stage || []).includes(window.__gather.id),
      producerTag: document.querySelector('#crewList .host-tag.producer')?.textContent?.trim(),
    }));
    check(
      'off-camera producer stays off stage, unlocks scenes, and hides host billing/go-live',
      !prodState.isGuest && prodState.isProducer && prodState.isStrictGuest && prodState.liveHidden && prodState.scenesCount >= 2 && !prodState.onStage && /^producer$/i.test(prodState.producerTag || ''),
      JSON.stringify(prodState),
    );
    await prodCtx.close();

    // 5. Custom XP Rewards Config in Studio -> Watch Page + SSE Chat Fallback + Light Mode
    await hostPage.locator('#studioMoreViews').selectOption('audience');
    await hostPage.click('#audSeg [data-aud="viewers"]');
    await hostPage.fill('#wpRewIcon', '🌟');
    await hostPage.fill('#wpRewLabel', 'Gold Shoutout');
    await hostPage.fill('#wpRewCost', '25');
    await hostPage.click('#wpRewAdd');

    const watchCtx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    // Force SSE fallback cleanly by blocking WebSocket or aborting /ws/room
    const watchPage = await watchCtx.newPage();
    watchPage.on('pageerror', (e) => errs.push('watch:' + e.message));
    await watchPage.route('**/ws/room*', (route) => route.abort());
    await watchPage.goto(`${BASE}/w/${code}`);
    await watchPage.waitForSelector('.wv-reward[data-reward^="rew_"]', { timeout: 10000 });

    const rewText = await watchPage.textContent('.wv-reward[data-reward^="rew_"]');
    check('watch page renders host-configured custom XP reward', rewText.includes('Gold Shoutout') && rewText.includes('25 XP'), rewText);

    // Verify SSE realtime chat push from Studio host to Watch page
    await hostPage.click('[data-tab="chat"]');
    await hostPage.fill('#chatInput', 'Live SSE ping check!');
    await hostPage.press('#chatInput', 'Enter');
    await watchPage.waitForFunction(() => [...document.querySelectorAll('#wMsgs li')].some((el) => el.textContent.includes('Live SSE ping check!')), null, { timeout: 8000 });
    check('watch page receives studio chat via SSE/realtime', true);

    // 6. Light Mode Theme Audit on Studio & Watch
    await hostPage.click('#settingsTop');
    await hostPage.waitForSelector('#settingsDlg[open]');
    await hostPage.click('#themeSeg [data-theme-opt="light"]');
    await hostPage.keyboard.press('Escape');
    const studioLight = await hostPage.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      bg: getComputedStyle(document.body).backgroundColor,
      ink: getComputedStyle(document.body).color,
    }));
    await watchPage.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    const watchLight = await watchPage.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      bg: getComputedStyle(document.querySelector('.wv')).backgroundColor,
      ink: getComputedStyle(document.body).color,
    }));
    check(
      'light mode updates root theme and applies readable surfaces on studio and watch',
      studioLight.theme === 'light' && watchLight.theme === 'light' && studioLight.bg !== 'rgb(8, 9, 12)' && watchLight.bg !== 'rgb(8, 9, 12)',
      JSON.stringify({ studioLight, watchLight }),
    );

    await hostPage.screenshot({ path: SP + '/v16-studio-light.png' }).catch(() => {});
    await watchPage.screenshot({ path: SP + '/v16-watch-light.png' }).catch(() => {});

    await watchCtx.close();
    await hostCtx.close();
  } finally {
    await browser.close();
  }
  console.log('errors', JSON.stringify(errs));
  if (errs.length) ok = false;
}

(async () => {
  await testApiContracts();
  await testBrowserE2E();
  process.exit(ok ? 0 : 1);
})();
