// Viewer chat must never impersonate the host or advertise a disconnected AI. A real host-authored description is
// shown as the welcome; legacy @Sam is explicitly unavailable and keeps the signed-in viewer’s draft. Ordinary
// viewer chat and existing room controls remain functional, and legacy provider settings cannot dispatch externally.
const { chromium } = require('playwright');
const path = require('node:path');
const SP = process.argv[2] || '/tmp';
const BASE = process.env.GATHER_URL || 'http://localhost:8080';
const ARGS = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'];
let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };
const signUp = async (page, name) => {
  await page.waitForSelector('#wSignDlg[open]');
  if (!(await page.isVisible('#wSignNameRow'))) await page.click('#wSignMode');
  await page.fill('#wSignName', name); await page.fill('#wSignEmail', `${name.toLowerCase()}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.com`);
  await page.fill('#wSignPass', 'correct horse battery'); await page.check('#wSignAgree'); await page.click('#wSignGo');
  await page.waitForFunction(() => !document.querySelector('#wSignDlg').open, null, { timeout: 10000 });
};

(async () => {
  const browser = await chromium.launch({ args: ARGS });
  const errs = [];
  try {
    const a = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage(); a.on('pageerror', (e) => errs.push('host: ' + e.message));
    await a.goto(BASE + '/');
    check('the home page never shows the studio controls', !(await a.isVisible('#dock')) && !(await a.isVisible('.main > .rail')));
    await a.click('#enterStage'); await a.click('#wGo'); await a.waitForSelector('#enterDlg[open]'); await a.fill('#enterName', 'Alex Host'); await a.click('#enterGo');
    await a.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 15000 });
    const code = (await a.evaluate(() => window.__gather.studio)).trim();

    const v = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage(); v.on('pageerror', (e) => errs.push('viewer: ' + e.message));
    await v.goto(`${BASE}/w/${code}`);
    await v.waitForFunction(() => !document.querySelector('#wv').classList.contains('sk-wait') && document.querySelector('#wText')?.readOnly, null, { timeout: 15000 });
    check('no fabricated welcome, Sam greeting or suggestions for an empty host description', !(await v.$('#wMsgs li[data-id="pin-welcome"], #wMsgs li[data-id="pin-sam"], #wMsgs li.starters')));
    check('disconnected AI has no advertised Ask Sam action', !(await v.isVisible('#wSamBtn')));
    check('Chat, Show tools and People remain available', await v.isVisible('#wTabChat') && await v.isVisible('#wTabStage') && await v.isVisible('#wTabPulse'));
    // This synthetic host explicitly authors a welcome using the existing Watch state endpoint.
    const host = await a.evaluate(() => ({ studio: window.__gather.studio, id: window.__gather.id, tok: window.__gather.tok }));
    const welcome = 'Welcome to Alex’s show. Ask me a question in chat.';
    const authored = await a.request.post(BASE + '/api/studio?action=send', { data: { ...host, ops: [{ type: 'state', state: { watch: { about: welcome } } }] } });
    check('the actual host can author a welcome', authored.ok());
    await v.waitForSelector('#wMsgs li[data-id="pin-welcome"]', { timeout: 15000 });
    check('only the authored welcome is attributed to the host', (await v.textContent('#wMsgs li[data-id="pin-welcome"]')).includes(welcome) && /Alex Host/.test(await v.textContent('#wMsgs li[data-id="pin-welcome"]')) && await v.isVisible('#wMsgs li[data-id="pin-welcome"] .wv-host-pill') && !(await v.$('#wMsgs li[data-id="pin-sam"], #wMsgs li.starters')));
    // Signed-out composer is intentionally read-only. Sign in visibly before entering a draft.
    const attempted = [];
    v.on('request', (req) => { const u = new URL(req.url()); if (u.pathname === '/api/studio' && ['wsend','wsam'].includes(u.searchParams.get('action'))) attempted.push(u.searchParams.get('action')); });
    await v.click('#wText'); await signUp(v, 'Jordan');
    await v.waitForFunction(() => !document.querySelector('#wText').readOnly, null, { timeout: 10000 });
    await v.fill('#wText', '@Sam what is this show?'); await v.click('#wSend');
    const err = await v.waitForFunction(() => { const e = document.querySelector('#wErr'); return e && !e.hidden && e.textContent; }, null, { timeout: 15000 }).then((h) => h.jsonValue()).catch(() => '');
    check('unavailable legacy AI is explained without sending or losing the draft', /Dojo is not connected/.test(err) && /@Sam what is this show\?/.test(await v.inputValue('#wText')) && attempted.length === 0, err);
    check('no fabricated thinking dots', !(await v.$('#wMsgs li[data-id="sam-thinking"]')));
    await v.fill('#wText', 'Hello Alex, ordinary viewer chat.'); await v.click('#wSend');
    await v.waitForFunction(() => [...document.querySelectorAll('#wMsgs li')].some(li => li.textContent.includes('Hello Alex, ordinary viewer chat.')), null, { timeout: 15000 });
    check('ordinary viewer chat still goes to the room exactly once', attempted.filter(a => a === 'wsend').length === 1 && await v.locator('#wMsgs li').filter({ hasText: 'Hello Alex, ordinary viewer chat.' }).count() === 1);
    await v.screenshot({ path: SP + '/sam-chat.png', clip: { x: 1050, y: 88, width: 390, height: 812 } });

    // Legacy provider configuration never restores external dispatch.
    process.env.HOUSE_AI_PROVIDER = 'openai'; process.env.HOUSE_AI_KEY = 'synthetic-fixture';
    const ai = require(path.join(__dirname, '../lib/ai.js'));
    let called = false; const realFetch = global.fetch;
    global.fetch = async () => { called = true; throw new Error('unexpected transport'); };
    try {
      await require('node:assert/strict').rejects(ai.viewerAnswer({question:'what did I miss?'}),{status:503});
      check('legacy setup cannot send Sam requests externally', !called);
      check('recap questions are recognised', ['@Sam recap', 'what did I miss?', 'catch me up', 'can you sum it up'].every(ai.isRecap) && !ai.isRecap('what is this show?'));
    } finally { global.fetch = realFetch; }

    check('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  } catch (e) { check('suite ran', false, e.stack || e.message); }
  await browser.close();
  console.log('errors', JSON.stringify(errs));
  process.exit(ok ? 0 : 1);
})();
