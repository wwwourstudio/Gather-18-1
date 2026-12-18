// Creator AI Suite end-to-end tests:
// 1. Server validation & output sanitization for magic-clips, scene-build, and director-eval
// 2. Browser E2E: AI Scene Director (Suggest + Auto-Cut + Undo), AI Scene Builder, and Post-Show Magic Clips (9:16 burned-in captions + Reel Sequencer)
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SP = process.argv[2] || '/tmp';
const BASE = process.env.GATHER_URL || 'http://localhost:8090';
const ARGS = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'];

let ok = true;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!cond) ok = false;
};

async function testServerValidation() {
  const { handleAI } = require('../lib/ai');
  const mockRes = () => {
    const res = { statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(s) { this.body = s || ''; } };
    return res;
  };
  // Unauthenticated request must fail 401/403
  const r1 = mockRes();
  await handleAI({ headers: {} }, r1, { mode: 'scene-build', prompt: 'Solo + Chat' });
  check('server rejects unauthenticated scene-build', r1.statusCode === 401 || r1.statusCode === 403, `status=${r1.statusCode}`);

  const r2 = mockRes();
  await handleAI({ headers: {} }, r2, { mode: 'magic-clips', title: 'Test' });
  check('server rejects unauthenticated magic-clips', r2.statusCode === 401 || r2.statusCode === 403, `status=${r2.statusCode}`);

  const r3 = mockRes();
  await handleAI({ headers: {} }, r3, { mode: 'director-eval', scenes: [] });
  check('server rejects unauthenticated director-eval', r3.statusCode === 401 || r3.statusCode === 403, `status=${r3.statusCode}`);
}

async function testBrowserE2E() {
  const defaultExe = chromium.executablePath();
  const fallbackExe = '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';
  const executablePath = fs.existsSync(defaultExe) ? defaultExe : (fs.existsSync(fallbackExe) ? fallbackExe : undefined);
  const browser = await chromium.launch({ args: ARGS, ...(executablePath ? { executablePath } : {}) });
  const errs = [];
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errs.push(e.message));

    await page.route('**/api/ai', async (route) => {
      const req = route.request();
      let body = {};
      try { body = JSON.parse(req.postData() || '{}'); } catch {}
      if (body.mode === 'scene-build') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            name: 'Solo Showcase',
            desc: 'Solo host left with live chat and QR',
            layout: 'custom',
            elements: [
              { type: 'slot', index: 0, x: 0.03, y: 0.06, w: 0.62, h: 0.86, radius: 16 },
              { type: 'chat', x: 0.68, y: 0.06, w: 0.29, h: 0.6, max: 7, size: 20, bg: true },
              { type: 'callin', x: 0.68, y: 0.69, w: 0.29, h: 0.23, label: 'Join live' },
            ],
            model: 'gemini-4-hydrogen',
          }),
        });
      }
      if (body.mode === 'director-eval') {
        const target = (body.scenes || []).find((s) => s.id === 'b-split' || s.id !== body.currentSceneId) || (body.scenes || [])[0];
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            shouldSwitch: !!target,
            targetSceneId: target?.id || '',
            targetSceneName: target?.name || '',
            reason: 'Showed visual demo cue',
            confidence: 92,
            model: 'gemini-4-hydrogen',
          }),
        });
      }
      if (body.mode === 'magic-clips') {
        const firstMoment = (body.moments || [])[0];
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            summary: 'Top solo-host moments ranked for vertical shorts.',
            clips: [
              {
                id: 'mc_test_1',
                momentId: firstMoment?.id || '',
                title: 'Best Solo Reveal',
                hookScore: 95,
                startSec: 0,
                endSec: 25,
                reason: 'Strong opening hook with clear callout',
                captionLines: [
                  { text: 'Here is the exact solo workflow', offsetSec: 0, durSec: 3.5 },
                  { text: 'Watch how fast it cuts scenes', offsetSec: 3.6, durSec: 3.5 },
                ],
                hashtags: ['gather', 'creator', 'shorts'],
              },
            ],
            model: 'gemini-4-hydrogen',
          }),
        });
      }
      return route.continue();
    });

    await page.goto(BASE + '/');
    await page.click('#enterStage');
    await page.click('#wGo');
    await page.waitForSelector('#enterDlg[open]');
    await page.fill('#enterName', 'Solo Host');
    await page.click('#enterGo');
    await page.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 15000 });
    await page.keyboard.press('Escape');

    // Open AI panel & verify defaults
    await page.click('[data-tab="ai"]');
    await page.evaluate(() => { const s = document.getElementById('aiSetup'); if (s) s.hidden = false; });
    const initDir = await page.evaluate(() => window.__gatherCreatorAI?.getState?.());
    check('AI Director defaults to Suggest mode', initDir?.dirMode === 'suggest', JSON.stringify(initDir));

    // 1. Test AI Scene Director in Suggest mode -> #dirSuggestBar appears and applies
    await page.click('#dirCheckBtn');
    await page.waitForSelector('#dirSuggestBar:not([hidden])', { timeout: 8000 });
    const suggestText = await page.textContent('#dirSuggestText');
    check('AI Director surfaces suggestion bar in Suggest mode', /Showed visual demo cue/i.test(suggestText || ''), suggestText);
    const beforeId = await page.evaluate(() => window.__gather?.activeSceneId?.() || window.__gatherToolsApi?.activeSceneId?.());
    await page.click('#dirSuggestApply');
    const afterSuggestId = await page.evaluate(() => window.__gatherToolsApi?.activeSceneId?.());
    check('AI Director suggestion bar applies scene on click', afterSuggestId && afterSuggestId !== beforeId, `${beforeId} -> ${afterSuggestId}`);

    // 2. Test AI Director in Auto-Cut mode + Undo toast
    await page.click('#dirModeSeg button[data-dirmode="auto"]');
    await page.click('#dirCheckBtn');
    await page.waitForTimeout(400);
    const afterAutoId = await page.evaluate(() => window.__gatherToolsApi?.activeSceneId?.());
    check('AI Director Auto-Cut switches scene immediately', afterAutoId !== afterSuggestId, `${afterSuggestId} -> ${afterAutoId}`);
    const undoBtn = page.locator('.toast button:has-text("Undo")').first();
    if (await undoBtn.isVisible().catch(() => false)) {
      await undoBtn.click();
      await page.waitForTimeout(200);
      const revertedId = await page.evaluate(() => window.__gatherToolsApi?.activeSceneId?.());
      check('AI Director Undo toast reverts scene', revertedId === afterSuggestId, `${afterAutoId} -> ${revertedId}`);
    } else {
      check('AI Director Undo toast visible', false, 'Undo button not visible');
    }

    // 3. Test AI Scene Builder
    await page.fill('#sceneBuildPrompt', 'Solo host on left with live chat and QR card');
    await page.click('#sceneBuildBtn');
    await page.waitForFunction(() => window.__gatherToolsApi?.activeSceneId?.() === 'saved:Solo Showcase', null, { timeout: 8000 });
    const elCount = await page.evaluate(() => window.__gatherToolsApi?.getElements?.().length || 0);
    check('AI Scene Builder saves and applies custom scene', elCount >= 3, `elements=${elCount}`);

    // 4. Test Post-Show Magic Clips + 9:16 Captioned Export + Reel Sequencer
    await page.waitForFunction(() => window.__gatherClips?.running, null, { timeout: 10000 });
    await page.waitForTimeout(7000);
    await page.evaluate(() => window.__gatherAddMoment?.('Best Solo Reveal', 'manual'));
    await page.waitForFunction(() => window.__gatherClips?.moments?.[0]?.state === 'ready', null, { timeout: 15000 });

    await page.click('#openMagicClipsBtn');
    await page.waitForSelector('#magicClipsDlg[open]', { timeout: 8000 });
    await page.waitForSelector('#mcList .mc-card', { timeout: 8000 });
    const cardScore = await page.textContent('#mcList .mc-score');
    check('Post-Show Magic Clips ranks moments via Gemini', /95\s*\/\s*100/.test(cardScore || ''), cardScore);

    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 90000 }),
      page.click('#mcList .mc-card [data-mc-exp="9:16"]'),
    ]);
    const file = await dl.path();
    const size = fs.statSync(file).size;
    fs.copyFileSync(file, path.join(SP, 'magic-clip-9x16.webm'));
    const meta = await page.evaluate(async (b64) => {
      const v = document.createElement('video');
      v.muted = true;
      v.src = 'data:video/webm;base64,' + b64;
      await new Promise((r) => { v.onloadedmetadata = r; v.onerror = r; setTimeout(r, 8000); });
      return { w: v.videoWidth, h: v.videoHeight };
    }, fs.readFileSync(file).toString('base64'));
    check('9:16 Captioned Magic Clip exports valid 540x960 video', meta.w === 540 && meta.h === 960 && size > 20_000, `${size} bytes ${JSON.stringify(meta)}`);

    await page.click('#mcBuildReelBtn');
    await page.waitForFunction(() => !document.querySelector('#magicClipsDlg')?.open, null, { timeout: 8000 });
    const reelCount = await page.evaluate(() => window.__gatherHighlightPlaylist?.getSequence?.().length || 0);
    check('Build Highlight Reel sends Magic Clips into Reel Sequencer', reelCount >= 1, `sequence=${reelCount}`);
  } finally {
    await browser.close();
  }
  console.log('errors', JSON.stringify(errs));
  if (errs.length) ok = false;
}

(async () => {
  await testServerValidation();
  await testBrowserE2E();
  assert.ok(ok, 'creator-ai suite failed');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
