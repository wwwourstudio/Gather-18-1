// V17 Suite:
// - API contract: rundown sanitization, replay sanitization + wfeed.replay, shop.coupons + shop.bundle sanitization,
//   shopSales authorization (403 guest, 200 host/producer), /api/translate accepting both lang & targetLang
// - E2E: Synced Run-of-Show rundown (host <-> producer, scene link, advance next)
// - E2E: Publish shoppable replay chapters from #recDlg -> Watch #wReplayPanel + product chapter Buy card
// - E2E: Host adds bundle deal & coupon + checks live sales strip -> Watch #wDealsBar shows both
// - E2E: Watch #wLangSel includes Chinese (中文) and persists language selection
// - E2E: Light mode & mobile viewport (390x844) sanity on Studio & Watch
const { chromium } = require('playwright');
const { grantProducerThroughCrew } = require('./studio-producer-fixture.cjs');
const fs = require('node:fs');

const BASE = process.env.GATHER_URL || 'http://localhost:8090';
let failed = 0;
const errs = [];

function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed++;
}

async function api(action, body = {}) {
  const r = await fetch(`${BASE}/api/studio?action=${encodeURIComponent(action)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: r.status, ok: r.ok, json };
}

async function setState(creds, statePatch) {
  const r = await api('send', { ...creds, ops: [{ type: 'state', state: statePatch }] });
  const fresh = await api('join', { studio: creds.studio, dev: '9'.repeat(24), name: 'Inspector' });
  return { res: r, state: fresh.json?.state || {} };
}

(async () => {
  let browser;
  try {
    // -------- PART 1: API CONTRACTS --------
    const code = 'gather-v17api01';
    const created = await api('join', { studio: code, dev: '1'.repeat(24), name: 'V17 Host', intent: 'create' });
    check('create studio for V17 API checks', created.ok && !!created.json.id, JSON.stringify(created.json).slice(0, 120));
    const hostCreds = { studio: code, id: created.json.id, tok: created.json.tok };

    const guest = await api('join', { studio: code, name: 'V17 Guest', dev: '2'.repeat(24) });
    const guestCreds = { studio: code, id: guest.json.id, tok: guest.json.tok };
    const prod = await api('join', { studio: code, name: 'V17 Producer', dev: '3'.repeat(24), producer: true });
    const prodCreds = { studio: code, id: prod.json.id, tok: prod.json.tok };
    check('self-request does not grant producer role',prod.json.producer!==true&&prod.json.state?.roles?.[prod.json.id]!=='producer');
    const grant=await api('send',{...hostCreds,ops:[{type:'state',state:{roles:{[prod.json.id]:'producer'}}}]});
    check('host grant sets requested producer role',grant.ok&&grant.json.results?.some(x=>x.type==='state'&&x.state?.roles?.[prod.json.id]==='producer'));

    // 1. shopSales authorization
    const guestSales = await api('shopSales', guestCreds);
    const hostSales = await api('shopSales', hostCreds);
    const prodSales = await api('shopSales', prodCreds);
    check('shopSales forbids regular guest (403)', guestSales.status === 403, `status=${guestSales.status}`);
    check('shopSales allows host (200)', hostSales.ok && typeof hostSales.json.gross === 'number' && typeof hostSales.json.sales?.count === 'number' && Array.isArray(hostSales.json.rows), `status=${hostSales.status}`);
    check('shopSales allows producer (200)', prodSales.ok && typeof prodSales.json.gross === 'number' && Array.isArray(prodSales.json.rows), `status=${prodSales.status}`);

    // 2. rundown sanitization via state op (producer)
    const { res: rdRes, state: rdState } = await setState(prodCreds, {
      rundown: [
        { id: 'r1', title: 'Opening hook', mins: 4, active: true, startedAt: Date.now() - 15000, sceneId: 'b-solo' },
        { id: 'r2', title: 'Product reveal', mins: 999, active: true, sceneId: 'b-sbs' },
      ],
    });
    const rd = rdState.rundown || [];
    check(
      'rundown sanitizes max mins and enforces single active segment',
      rdRes.ok && rd.length === 2 && rd[0].active === true && rd[1].active === false && rd[1].mins === 180,
      JSON.stringify(rd),
    );

    // 3. replay sanitization & wfeed exposure
    const { res: rpRes } = await setState(hostCreds, {
      replay: {
        published: true,
        title: 'V17 Replay Show',
        durSec: 120,
        videoUrl: 'javascript:alert(1)',
        chapters: [
          { id: 'c1', tSec: 0, kind: 'scene', label: 'Solo' },
          { id: 'c2', tSec: 45, kind: 'product', label: 'Creator Cap', itemId: 'p1', price: '$29' },
        ],
      },
    });
    const wfRes = await fetch(`${BASE}/api/studio?action=wfeed&studio=${encodeURIComponent(code)}`);
    const wf = await wfRes.json();
    check(
      'replay sanitizes unsafe videoUrl and exposes published chapters on wfeed',
      rpRes.ok && wf.replay?.published === true && wf.replay?.videoUrl === '' && wf.replay?.chapters?.length === 2,
      JSON.stringify(wf.replay),
    );

    // 4. shop coupons & bundle sanitization
    const { res: shRes, state: shState } = await setState(hostCreds, {
      shop: {
        items: [{ id: 'p1', title: 'Creator Cap', price: '$29', url: 'https://example.com/cap', src: 'link' }],
        pinned: 'p1',
        bundle: { active: true, label: 'VIP Bundle', minQty: 2, pct: 20 },
        coupons: [{ id: 'cp1', code: 'save-15!!', pct: 15, minItems: 1, active: true }],
      },
    });
    const sh = shState.shop || {};
    check(
      'shop sanitizes bundle and coupons cleanly',
      shRes.ok && sh.bundle?.active === true && sh.bundle?.pct === 20 && sh.coupons?.[0]?.code === 'SAVE-15',
      JSON.stringify({ bundle: sh.bundle, coupons: sh.coupons }),
    );

    // 5. /api/translate accepts both lang and targetLang
    const tr1 = await fetch(`${BASE}/api/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts: ['Hello world'], lang: 'Spanish' }),
    });
    const tr2 = await fetch(`${BASE}/api/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello world', targetLang: 'Chinese' }),
    });
    const t1 = await tr1.json();
    const t2 = await tr2.json();
    check(
      '/api/translate accepts both {texts, lang} and {text, targetLang}',
      Array.isArray(t1.translations) && typeof t1.text === 'string' && Array.isArray(t2.translations) && typeof t2.text === 'string',
      JSON.stringify({ t1: Object.keys(t1), t2: Object.keys(t2) }),
    );

    // -------- PART 2: BROWSER E2E --------
    const defaultExe = chromium.executablePath();
    const fallbackExe = '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';
    const executablePath = fs.existsSync(defaultExe) ? defaultExe : (fs.existsSync(fallbackExe) ? fallbackExe : undefined);
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
        '--enable-unsafe-swiftshader',
        '--no-sandbox',
      ],
    });

    const hostCtx = await browser.newContext({ viewport: { width: 1280, height: 820 }, permissions: ['camera', 'microphone'] });
    const hostPage = await hostCtx.newPage();
    hostPage.on('pageerror', (e) => errs.push('host:' + e.message));

    await hostPage.goto(`${BASE}/`);
    await hostPage.click('#enterStage');
    await hostPage.click('#wGo');
    await hostPage.waitForSelector('#enterDlg[open]');
    await hostPage.fill('#enterName', 'V17 Studio Host');
    await hostPage.click('#enterGo');
    await hostPage.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 15000 });
    await hostPage.keyboard.press('Escape').catch(() => {});
    const uiCode = await hostPage.evaluate(() => window.__gather.studio);

    // Run-of-Show tab: add 2 segments, link scene, advance next
    if (await hostPage.getAttribute('#deckToggle', 'aria-expanded') === 'false') {
      await hostPage.click('#deckToggle');
      await hostPage.waitForTimeout(200);
    }
    await hostPage.click('#rundownDeckTab');
    await hostPage.waitForSelector('#rundownDeckLayer.on');
    await hostPage.fill('#rosTitle', 'Welcome & chat check');
    await hostPage.fill('#rosMins', '3');
    await hostPage.click('#rosAddBtn');
    await hostPage.fill('#rosTitle', 'Live product demo');
    await hostPage.fill('#rosMins', '10');
    await hostPage.selectOption('#rosScene', 'b-split');
    await hostPage.click('#rosAddBtn');
    await hostPage.waitForFunction(() => document.querySelectorAll('#rosList .ros-item').length === 2, null, { timeout: 5000 });
    const rosCountText = await hostPage.textContent('#rundownTabCount');
    check('host adds Run-of-Show segments with count badge', rosCountText?.trim() === '2', rosCountText);

    // Producer joins and sees & advances rundown
    const prodCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const prodPage = await prodCtx.newPage();
    prodPage.on('pageerror', (e) => errs.push('prod:' + e.message));
    await prodPage.goto(`${BASE}/s/${uiCode}`);
    await prodPage.waitForSelector('#enterDlg[open]');
    await prodPage.fill('#enterName', 'V17 Producer');
    await prodPage.check('#enterProducerChk');
    await prodPage.click('#enterGo');
    await prodPage.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 15000 });
    await grantProducerThroughCrew(hostPage,prodPage);
    if (await prodPage.getAttribute('#deckToggle', 'aria-expanded') === 'false') {
      await prodPage.click('#deckToggle');
      await prodPage.waitForTimeout(200);
    }
    await prodPage.click('#rundownDeckTab');
    await prodPage.waitForFunction(() => document.querySelectorAll('#rosList .ros-item').length === 2, null, { timeout: 8000 });
    await prodPage.click('#rosNextBtn');
    await prodPage.waitForFunction(() => document.querySelector('#rosList .ros-item:nth-child(2)')?.classList.contains('active'), null, { timeout: 5000 });
    check('producer syncs and advances Run-of-Show segment', true);
    await prodCtx.close();

    // Shop: add product, enable bundle deal, add coupon, refresh sales snapshot
    await hostPage.click('[data-tab="shop"]');
    const addFold = hostPage.locator('section[data-panel="shop"] details.sub-fold > summary').first();
    if (await addFold.isVisible()) await addFold.click();
    await hostPage.fill('#shopTitle', 'Studio Mug');
    await hostPage.fill('#shopPrice', '$24');
    await hostPage.fill('#shopUrl', 'https://example.com/mug');
    await hostPage.click('#shopAdd');
    await hostPage.check('#shopBundleOn');
    await hostPage.fill('#shopCouponCode', 'FLASH25');
    await hostPage.fill('#shopCouponPct', '25');
    await hostPage.click('#shopCouponAdd');
    await hostPage.click('#ssRefresh');
    await hostPage.waitForFunction(() => document.querySelectorAll('#shopCouponList .shop-coupon-row').length >= 1, null, { timeout: 5000 });
    check('studio adds bundle deal, flash coupon, and refreshes sales strip', true);

    // Record & publish shoppable replay chapters from #recDlg
    await hostPage.click('#recBtn');
    await hostPage.waitForFunction(() => !document.querySelector('#recPill')?.hidden, null, { timeout: 5000 });
    await hostPage.waitForTimeout(250);
    await hostPage.click('#shopList button:has-text("Pin")');
    await hostPage.waitForTimeout(350);
    await hostPage.click('#recBtn');
    await hostPage.waitForSelector('#recDlg[open]', { timeout: 10000 });
    await hostPage.click('#recPublishReplay');
    await hostPage.waitForTimeout(400);
    const pubLabel = await hostPage.textContent('#recPublishReplay');
    check('recording dialog publishes shoppable replay chapters', /published/i.test(pubLabel || ''), pubLabel);
    await hostPage.click('#recDlg .modal-close');

    // Watch page: deals bar, interactive replay panel + featured product card, Chinese language selector
    const watchCtx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const watchPage = await watchCtx.newPage();
    watchPage.on('pageerror', (e) => errs.push('watch:' + e.message));
    await watchPage.goto(`${BASE}/w/${uiCode}`);
    await watchPage.waitForSelector('#wDealsBar:not([hidden])', { timeout: 10000 });
    const dealsText = await watchPage.textContent('#wDealsBar');
    check('watch page shows bundle deal and coupon ribbon', /Bundle/i.test(dealsText) && /FLASH25/.test(dealsText), dealsText);

    await watchPage.waitForSelector('#wReplayPanel:not([hidden])', { timeout: 10000 });
    const prodCh = watchPage.locator('#wReplayChapters .wv-rp-ch[data-kind="product"]').first();
    await prodCh.click();
    await watchPage.waitForSelector('#wReplayFeatured:not([hidden])', { timeout: 5000 });
    const featText = await watchPage.textContent('#wReplayFeatured');
    check('watch replay product chapter opens Buy-now featured card', /Studio Mug/.test(featText) && /Buy now/i.test(featText), featText);

    const hasZh = await watchPage.evaluate(() => [...document.querySelectorAll('#wLangSel option')].some((o) => o.value === 'Chinese' && /中文/.test(o.textContent)));
    await watchPage.selectOption('#wLangSel', 'Chinese');
    const langSaved = await watchPage.evaluate(() => Object.values(localStorage).some((v) => /Chinese/.test(v)));
    check('watch language selector includes Chinese and saves selection', hasZh && langSaved, JSON.stringify({ hasZh, langSaved }));

    // Light mode & mobile viewport sanity
    await watchPage.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await watchPage.setViewportSize({ width: 390, height: 844 });
    await watchPage.waitForTimeout(200);
    const mobileWatch = await watchPage.evaluate(() => ({
      bg: getComputedStyle(document.querySelector('#wReplayPanel')).backgroundColor,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    }));
    check('watch replay panel renders cleanly in light mode & 390px mobile', mobileWatch.bg.includes('255, 255, 255') && mobileWatch.overflowX <= 12, JSON.stringify(mobileWatch));

    await hostPage.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await hostPage.setViewportSize({ width: 390, height: 844 });
    await hostPage.waitForTimeout(200);
    const mobileStudio = await hostPage.evaluate(() => ({
      rosBg: getComputedStyle(document.querySelector('#rosList .ros-item:not(.active)')).backgroundColor,
    }));
    check('studio rundown renders cleanly in light mode & 390px mobile', mobileStudio.rosBg.includes('255, 255, 255'), JSON.stringify(mobileStudio));

    await watchCtx.close();
    await hostCtx.close();
  } catch (e) {
    failed++;
    console.log('FAIL unexpected exception —', e.stack || e.message);
  } finally {
    await browser?.close();
  }
  console.log('errors', errs);
  process.exit(failed ? 1 : 0);
})();
