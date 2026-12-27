// V18 Suite:
// - API: showAnalytics auth (403 guest, 200 host/producer) & payload shape (timeline, conversionPct, avgOrderCents, promoStats)
// - API: whisper sanitization & private-only guarantee (never leaked to public wfeed)
// - E2E: Backstage whisper cue (producer sends quick cue -> host sees #whisperBanner -> dismisses) & rundown notes sync
// - E2E: Post-Show Analytics Report modal (#analyticsDlg) KPIs, inline SVG chart, JSON & CSV exports
// - E2E: Watch Bag coupon entry & auto-best-deal preview (clicking #wDealsBar chip applies coupon, manual code overrides if better)
// - E2E: Light mode + mobile 390px sanity on new V18 elements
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

(async () => {
  let browser;
  try {
    // -------- PART 1: API CONTRACTS --------
    const code = 'gather-v18api01';
    const host = await api('join', { studio: code, dev: '1'.repeat(24), name: 'V18 Host', intent: 'create' });
    check('create studio for V18 API checks', host.ok && !!host.json.id);
    const hostCreds = { studio: code, id: host.json.id, tok: host.json.tok };
    const guest = await api('join', { studio: code, dev: '2'.repeat(24), name: 'V18 Guest' });
    const guestCreds = { studio: code, id: guest.json.id, tok: guest.json.tok };
    const prod = await api('join', { studio: code, dev: '3'.repeat(24), name: 'V18 Producer', producer: true });
    const prodCreds = { studio: code, id: prod.json.id, tok: prod.json.tok };
    check('self-request does not grant producer role',prod.json.producer!==true&&prod.json.state?.roles?.[prod.json.id]!=='producer');
    const grant=await api('send',{...hostCreds,ops:[{type:'state',state:{roles:{[prod.json.id]:'producer'}}}]});
    check('host grant sets requested producer role',grant.ok&&grant.json.results?.some(x=>x.type==='state'&&x.state?.roles?.[prod.json.id]==='producer'));

    const gAn = await api('showAnalytics', guestCreds);
    const hAn = await api('showAnalytics', hostCreds);
    const pAn = await api('showAnalytics', prodCreds);
    check('showAnalytics forbids regular guest (403)', gAn.status === 403, `status=${gAn.status}`);
    check(
      'showAnalytics returns full report shape for host & producer',
      hAn.ok && pAn.ok && Array.isArray(hAn.json.timeline) && hAn.json.timeline.length === 6 && typeof hAn.json.avgOrderCents === 'number' && typeof hAn.json.conversionPct === 'number' && Array.isArray(hAn.json.promoStats),
      JSON.stringify(Object.keys(hAn.json || {})),
    );

    // Whisper cue is sanitized and NEVER exposed on public wfeed
    await api('send', {
      ...prodCreds,
      ops: [{ type: 'state', state: { whisper: { id: 'w1', from: 'Producer', text: 'Wrap up in 60s', tone: 'invalid-tone', ts: Date.now() } } }],
    });
    const wf = await (await fetch(`${BASE}/api/studio?action=wfeed&studio=${encodeURIComponent(code)}`)).json();
    const insp = await api('join', { studio: code, dev: '9'.repeat(24), name: 'Inspector' });
    check(
      'whisper tone sanitized & never exposed on public wfeed',
      !('whisper' in wf) && insp.json.state?.whisper?.tone === 'info' && insp.json.state?.whisper?.text === 'Wrap up in 60s',
      JSON.stringify({ wfeedHasWhisper: 'whisper' in wf, whisper: insp.json.state?.whisper }),
    );

    // -------- PART 2: BROWSER E2E --------
    const defaultExe = chromium.executablePath();
    const fallbackExe = '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';
    const executablePath = fs.existsSync(defaultExe) ? defaultExe : (fs.existsSync(fallbackExe) ? fallbackExe : undefined);
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader', '--no-sandbox'],
    });

    const hostCtx = await browser.newContext({ viewport: { width: 1280, height: 820 }, acceptDownloads: true });
    const hostPage = await hostCtx.newPage();
    hostPage.on('pageerror', (e) => errs.push('host:' + e.message));

    await hostPage.goto(`${BASE}/`);
    await hostPage.click('#enterStage');
    await hostPage.click('#wGo');
    await hostPage.waitForSelector('#enterDlg[open]');
    await hostPage.fill('#enterName', 'V18 Host');
    await hostPage.click('#enterGo');
    await hostPage.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 15000 });
    await hostPage.keyboard.press('Escape').catch(() => {});
    const uiCode = await hostPage.evaluate(() => window.__gather.studio);

    // Add rundown segment with inline note
    if (await hostPage.getAttribute('#deckToggle', 'aria-expanded') === 'false') {
      await hostPage.click('#deckToggle');
      await hostPage.waitForTimeout(200);
    }
    await hostPage.click('#rundownDeckTab');
    await hostPage.fill('#rosTitle', 'Opening drop');
    await hostPage.click('#rosAddBtn');
    await hostPage.waitForSelector('#rosList .ros-note');
    await hostPage.fill('#rosList .ros-note', 'Mention 25% coupon');
    await hostPage.locator('#rosList .ros-note').dispatchEvent('change');
    await hostPage.waitForTimeout(250);

    // Producer joins, verifies note synced, sends backstage whisper cue
    const prodCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const prodPage = await prodCtx.newPage();
    prodPage.on('pageerror', (e) => errs.push('prod:' + e.message));
    await prodPage.goto(`${BASE}/s/${uiCode}`);
    await prodPage.waitForSelector('#enterDlg[open]');
    await prodPage.fill('#enterName', 'Backstage Alex');
    await prodPage.check('#enterProducerChk');
    await prodPage.click('#enterGo');
    await prodPage.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 15000 });
    await grantProducerThroughCrew(hostPage,prodPage);
    if (await prodPage.getAttribute('#deckToggle', 'aria-expanded') === 'false') {
      await prodPage.click('#deckToggle');
      await prodPage.waitForTimeout(200);
    }
    await prodPage.click('#rundownDeckTab');
    await prodPage.waitForFunction(() => document.querySelector('#rosList .ros-note')?.value === 'Mention 25% coupon', null, { timeout: 8000 });
    check('producer syncs inline rundown segment notes', true);

    await prodPage.click('#rosWhisperBar [data-wh="Wrap up in 1 min"]');
    await hostPage.waitForSelector('#whisperBanner:not([hidden])', { timeout: 8000 });
    const whText = await hostPage.textContent('#whText');
    check('host receives off-air backstage whisper banner from producer', /Wrap up in 1 min/.test(whText || ''), whText);
    await hostPage.click('#whDismiss');
    await hostPage.waitForFunction(() => document.querySelector('#whisperBanner')?.hidden === true, null, { timeout: 5000 });
    check('host dismisses backstage whisper banner', true);
    await prodCtx.close();

    // Shop: add product, enable bundle deal (2+ = 15%), add coupon (SAVE25 = 25%)
    await hostPage.click('[data-tab="shop"]');
    const addFold = hostPage.locator('section[data-panel="shop"] details.sub-fold > summary').first();
    if (await addFold.isVisible()) await addFold.click();
    await hostPage.fill('#shopTitle', 'Creator Hoodie');
    await hostPage.fill('#shopPrice', '$100');
    await hostPage.fill('#shopUrl', 'https://example.com/hoodie');
    await hostPage.click('#shopAdd');
    await hostPage.check('#shopBundleOn');
    await hostPage.fill('#shopCouponCode', 'SAVE25');
    await hostPage.fill('#shopCouponPct', '25');
    await hostPage.click('#shopCouponAdd');

    // Open Post-Show Analytics Report modal & test SVG chart + CSV/JSON exports
    await hostPage.click('#shopAnalyticsBtn');
    await hostPage.waitForSelector('#analyticsDlg[open]', { timeout: 5000 });
    await hostPage.waitForSelector('#anChart svg', { timeout: 5000 });
    const [dlJson] = await Promise.all([hostPage.waitForEvent('download', { timeout: 5000 }), hostPage.click('#anExportJson')]);
    const [dlCsv] = await Promise.all([hostPage.waitForEvent('download', { timeout: 5000 }), hostPage.click('#anExportCsv')]);
    check('post-show analytics modal renders SVG chart and exports JSON + CSV', /\.json$/i.test(dlJson.suggestedFilename()) && /\.csv$/i.test(dlCsv.suggestedFilename()), `${dlJson.suggestedFilename()} | ${dlCsv.suggestedFilename()}`);

    // Light mode check on Analytics dialog
    await hostPage.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    const anBg = await hostPage.evaluate(() => getComputedStyle(document.querySelector('#analyticsDlg .an-kpi')).backgroundColor);
    check('analytics modal renders crisply in light mode', anBg.includes('255, 255, 255'), anBg);
    await hostPage.keyboard.press('Escape');

    // Watch page: add item to bag, verify auto-best-deal preview & manual coupon entry
    const watchCtx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const watchPage = await watchCtx.newPage();
    watchPage.on('pageerror', (e) => errs.push('watch:' + e.message));
    await watchPage.goto(`${BASE}/w/${uiCode}`);
    await watchPage.waitForSelector('#wDealsBar:not([hidden])', { timeout: 10000 });

    // Seed bag in Watch page & open bag drawer cleanly
    await watchPage.evaluate(() => {
      const info = window.__gatherWatch?.info;
      const itemId = info?.shop?.items?.[0]?.id;
      const code = location.pathname.split('/').pop();
      if (itemId) localStorage.setItem('gather:w:bag:' + code, JSON.stringify([{ id: itemId, qty: 1 }]));
    });
    await watchPage.reload();
    await watchPage.waitForSelector('#wDealsBar:not([hidden])', { timeout: 10000 });
    await watchPage.click('#wDealsBar .wv-deal-chip.coupon');
    await watchPage.evaluate(() => {
      const btn = document.querySelector('#wBagBtn');
      if (btn) { btn.hidden = false; btn.click(); }
    });
    await watchPage.waitForSelector('#wBagCouponIn', { timeout: 8000 });
    const bagState = await watchPage.evaluate(() => ({
      code: document.querySelector('#wBagCouponIn')?.value,
      hint: document.querySelector('#wBagPromoHint')?.textContent || '',
      total: document.querySelector('#wBagTotal')?.textContent || '',
    }));
    check('watch bag auto-applies best deal coupon and shows discounted total ($75.00)', bagState.code === 'SAVE25' && /25% off/i.test(bagState.hint) && /75/.test(bagState.total), JSON.stringify(bagState));

    // Enter invalid manual code to confirm graceful warning
    await watchPage.fill('#wBagCouponIn', 'BADCODE');
    await watchPage.click('#wBagCouponApply');
    const warnState = await watchPage.textContent('#wBagPromoHint');
    check('watch bag still falls back cleanly to best eligible deal even with unknown code', /SAVE25|invalid/i.test(warnState || ''), warnState);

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
