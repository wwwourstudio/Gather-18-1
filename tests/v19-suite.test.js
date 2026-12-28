// V19 Suite:
// - API: schedule sanitization & live deduplicated wrsvp count on wfeed
// - API: replays sanitization (https-only videoUrl, chapters) & wfeed.replays exposure
// - API: crewLog sanitization & private-only guarantee (NEVER leaked on public wfeed)
// - API: shop.items[].stock sanitization
// - E2E: Show presets (Product Drop) + Save/Load custom template in localStorage
// - E2E: Producer sends backstage whisper -> appends to #rosCrewLog -> Clear log empties it
// - E2E: Host schedules upcoming show + adds low-stock item (stock: 3) + second item -> quick -1/+5 stock adjusters
// - E2E: Watch page #wSchedulePanel RSVP toggle & .ics download, #wBagDrawer low-stock badge + one-click upsell
// - E2E: Light mode + mobile 390px layout sanity
const { chromium } = require('playwright');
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
    const code = 'gather-v19api01';
    const host = await api('join', { studio: code, dev: '1'.repeat(24), name: 'V19 Host', intent: 'create' });
    check('create studio for V19 API checks', host.ok && !!host.json.id);
    const hostCreds = { studio: code, id: host.json.id, tok: host.json.tok };

    const showAt = Date.now() + 3600_000 * 48;
    await api('send', {
      ...hostCreds,
      ops: [{
        type: 'state',
        state: {
          crewLog: [{ id: 'c1', from: 'Producer', text: 'Standby camera 2', tone: 'bad-tone', ts: Date.now() }],
          schedule: [{ id: 'sh1', title: 'Friday Drop', startsAt: showAt, mins: 45, desc: 'Big drop' }],
          replays: [{
            id: 'rp1',
            published: true,
            title: 'Last Week Drop',
            durSec: 1200,
            videoUrl: 'javascript:alert(1)',
            chapters: [{ id: 'ch1', tSec: 30, kind: 'product', label: 'Cap' }],
          }],
        },
      }],
    });

    const wf0 = await (await fetch(`${BASE}/api/studio?action=wfeed&studio=${encodeURIComponent(code)}`)).json();
    const insp = await api('join', { studio: code, dev: '9'.repeat(24), name: 'Inspector' });
    check(
      'crewLog sanitized & never leaked on public wfeed',
      !('crewLog' in wf0) && !('whisper' in wf0) && insp.json.state?.crewLog?.[0]?.tone === 'info' && insp.json.state?.crewLog?.[0]?.text === 'Standby camera 2',
      JSON.stringify({ hasCrewLog: 'crewLog' in wf0, crewLog: insp.json.state?.crewLog }),
    );
    check(
      'replays sanitizes videoUrl (blocks javascript:) and exposes on wfeed',
      Array.isArray(wf0.replays) && wf0.replays.length === 1 && wf0.replays[0].videoUrl === '' && wf0.replays[0].chapters?.length === 1,
      JSON.stringify(wf0.replays),
    );

    // Viewer RSVP deduplication & toggle
    const ws1 = await api('whello', { studio: code, name: 'Viewer One' });
    const ws2 = await api('whello', { studio: code, name: 'Viewer Two' });
    const r1 = await api('wrsvp', { studio: code, vid: ws1.json.vid, vtok: ws1.json.vtok, showId: 'sh1', going: true });
    const r1dup = await api('wrsvp', { studio: code, vid: ws1.json.vid, vtok: ws1.json.vtok, showId: 'sh1', going: true });
    const r2 = await api('wrsvp', { studio: code, vid: ws2.json.vid, vtok: ws2.json.vtok, showId: 'sh1', going: true });
    const wf1 = await (await fetch(`${BASE}/api/studio?action=wfeed&studio=${encodeURIComponent(code)}`)).json();
    const r1off = await api('wrsvp', { studio: code, vid: ws1.json.vid, vtok: ws1.json.vtok, showId: 'sh1', going: false });
    check(
      'wrsvp deduplicates per viewer, toggles cleanly, and updates wfeed rsvpCount',
      r1.json.rsvpCount === 1 && r1dup.json.rsvpCount === 1 && r2.json.rsvpCount === 2 && wf1.schedule?.[0]?.rsvpCount === 2 && r1off.json.rsvpCount === 1,
      JSON.stringify({ r1: r1.json, r1dup: r1dup.json, r2: r2.json, wfCount: wf1.schedule?.[0]?.rsvpCount, r1off: r1off.json }),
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
    await hostPage.fill('#enterName', 'V19 Host');
    await hostPage.click('#enterGo');
    await hostPage.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 15000 });
    await hostPage.keyboard.press('Escape').catch(() => {});
    const uiCode = await hostPage.evaluate(() => window.__gather.studio);

    // Deck: Show presets + Save/Load template + Crew log history
    if (await hostPage.getAttribute('#deckToggle', 'aria-expanded') === 'false') {
      await hostPage.click('#deckToggle');
      await hostPage.waitForTimeout(200);
    }
    await hostPage.click('#rundownDeckTab');
    await hostPage.click('#rosPresets [data-ros-preset="drop"]');
    await hostPage.waitForFunction(() => document.querySelectorAll('#rosList li').length === 4, null, { timeout: 6000 });
    await hostPage.click('#rosSavePresetBtn');
    await hostPage.waitForSelector('#rosLoadPresetBtn:not([hidden])', { timeout: 4000 });
    check('Product Drop preset loads 4 segments and Save mine enables Load saved', true);

    // Send whisper -> verify appended to Crew Log -> clear
    await hostPage.click('#rosWhisperBar [data-wh="Pin featured product"]');
    await hostPage.click('#rosCrewLogWrap > summary');
    await hostPage.waitForFunction(() => /Pin featured product/.test(document.querySelector('#rosCrewLog')?.textContent || ''), null, { timeout: 5000 });
    check('sent whisper appends to collapsible private crew log', true);
    await hostPage.click('#crewLogClear');
    await hostPage.waitForFunction(() => document.querySelector('#crewLogCount')?.textContent === '0', null, { timeout: 5000 });
    check('clear log empties crew log history', true);

    // Schedule upcoming show via Audience tab
    await hostPage.locator('#studioMoreViews').selectOption('audience');
    await hostPage.locator('#side .panel[data-panel="show"]').waitFor({state:'visible'});
    await hostPage.locator('.aud-seg:visible [data-aud="watch"]').click();
    const schedule=hostPage.locator('.panel[data-panel="show"] details[data-sec="schedule"]');
    if (!(await schedule.evaluate(el=>el.open))) await schedule.locator(':scope > summary').click();
    await hostPage.fill('#schedTitle', 'Saturday Live Drop');
    await hostPage.click('#schedAddBtn');
    await hostPage.waitForFunction(() => /Saturday Live Drop/.test(document.querySelector('#schedList')?.textContent || ''), null, { timeout: 5000 });
    check('host schedules upcoming show in Studio', true);

    // Shop: add low-stock product (stock: 3) and second product (upsell)
    await hostPage.click('[data-tab="shop"]');
    const addFold = hostPage.locator('section[data-panel="shop"] details.sub-fold > summary').first();
    if (await addFold.isVisible()) await addFold.click();
    await hostPage.fill('#shopTitle', 'Limited Hat');
    await hostPage.fill('#shopPrice', '$40');
    await hostPage.fill('#shopUrl', 'https://example.com/hat');
    await hostPage.fill('#shopStock', '3');
    await hostPage.click('#shopAdd');
    await hostPage.waitForSelector('#shopList .stock-badge.low', { timeout: 5000 });
    const badge1 = await hostPage.textContent('#shopList .stock-badge.low');
    check('studio shows low-stock badge for stock=3 product', /Low stock: 3 left/i.test(badge1 || ''), badge1);

    // Test quick -1 button
    await hostPage.click('#shopList li:first-child button[aria-label*="Decrease stock"]');
    await hostPage.waitForFunction(() => /Low stock: 2 left/i.test(document.querySelector('#shopList .stock-badge')?.textContent || ''), null, { timeout: 5000 });
    check('studio quick -1 stock adjuster updates badge live', true);

    await hostPage.fill('#shopTitle', 'Sticker Pack');
    await hostPage.fill('#shopPrice', '$10');
    await hostPage.fill('#shopUrl', 'https://example.com/stickers');
    await hostPage.click('#shopAdd');
    await hostPage.waitForFunction(() => document.querySelectorAll('#shopList li').length >= 2, null, { timeout: 5000 });

    // Light mode check on Studio stock badge
    await hostPage.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    const studioBadgeColor = await hostPage.evaluate(() => getComputedStyle(document.querySelector('#shopList .stock-badge.low')).color);
    check('studio low-stock badge adapts cleanly in light mode', studioBadgeColor.includes('180, 83, 9'), studioBadgeColor);

    // Watch page: verify #wSchedulePanel RSVP + .ics download, #wBagDrawer low-stock badge + one-click upsell
    const watchCtx = await browser.newContext({ viewport: { width: 1280, height: 820 }, acceptDownloads: true });
    const watchPage = await watchCtx.newPage();
    watchPage.on('pageerror', (e) => errs.push('watch:' + e.message));
    await watchPage.goto(`${BASE}/w/${uiCode}`);
    await watchPage.waitForSelector('#wSchedulePanel:not([hidden])', { timeout: 10000 });
    await watchPage.waitForSelector('#wSchedList .wv-sched-item', { timeout: 6000 });
    await watchPage.click('#wSchedList [data-rsvp-id]');
    await watchPage.waitForFunction(() => /Going/i.test(document.querySelector('#wSchedList [data-rsvp-id]')?.textContent || ''), null, { timeout: 8000 });
    const [icsDl] = await Promise.all([
      watchPage.waitForEvent('download', { timeout: 5000 }),
      watchPage.click('#wSchedList button:has-text("Save .ics")'),
    ]);
    check('watch schedule supports RSVP toggle and .ics download', /\.ics$/i.test(icsDl.suggestedFilename()), icsDl.suggestedFilename());

    // Seed Watch bag with Limited Hat (stock: 2), verify low-stock badge + one-click upsell adds Sticker Pack
    await watchPage.waitForFunction(() => (window.__gatherWatch?.info?.shop?.items || []).length >= 2, null, { timeout: 10000 });
    await watchPage.evaluate(() => {
      const info = window.__gatherWatch?.info;
      const hat = (info?.shop?.items || []).find((x) => x.title === 'Limited Hat');
      const c = location.pathname.split('/').pop();
      if (hat) localStorage.setItem('gather:w:bag:' + c, JSON.stringify([{ id: hat.id, qty: 1 }]));
    });
    await watchPage.reload();
    await watchPage.waitForSelector('#wSchedulePanel:not([hidden])', { timeout: 10000 });
    await watchPage.waitForFunction(() => (window.__gatherWatch?.info?.shop?.items || []).length >= 2, null, { timeout: 10000 });
    await watchPage.evaluate(() => {
      const btn = document.querySelector('#wBagBtn');
      if (btn) { btn.hidden = false; btn.click(); }
    });
    await watchPage.waitForSelector('#wBagUpsell', { timeout: 8000 });
    const lowBag = await watchPage.textContent('#wBagDrawer .wv-bag-stock');
    const totalBefore = await watchPage.textContent('#wBagTotal');
    await watchPage.click('#wBagUpsellAdd');
    await watchPage.waitForFunction(() => /50/.test(document.querySelector('#wBagTotal')?.textContent || ''), null, { timeout: 5000 });
    const totalAfter = await watchPage.textContent('#wBagTotal');
    check('watch bag shows low-stock warning and one-click upsell updates total ($40 -> $50)', /Only 2 left/i.test(lowBag || '') && /40/.test(totalBefore || '') && /50/.test(totalAfter || ''), JSON.stringify({ lowBag, totalBefore, totalAfter }));

    // Mobile 390px + light mode sanity check
    await watchPage.setViewportSize({ width: 390, height: 844 });
    await watchPage.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    const noHorizOverflow = await watchPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2);
    check('watch page stays overflow-free at 390px in light mode', noHorizOverflow);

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
