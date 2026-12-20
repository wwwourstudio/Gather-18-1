// Studio side panels share one look and open "in focus": the first visit to a panel shows its first section with
// the rest folded, opening a section folds its siblings, and every panel sits on one opaque surface (no mix of light
// and dark overlays). Automated browsers keep sections open unless they opt in via gather:panelFocus, as this does.
const { chromium } = require('playwright');
const SP = process.argv[2] || '/tmp';
const BASE = process.env.GATHER_URL || 'http://localhost:8080';
const ARGS = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'];
let ok = true;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!cond) ok = false; };

(async () => {
  const browser = await chromium.launch({ args: ARGS });
  const errs = [];
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(() => {
      try { localStorage.setItem('gather:panelFocus', 'true'); } catch {}
      window.__topSections = (p) => [...p.querySelectorAll('details.psec')].filter((d) => !d.parentElement.closest('details.psec') && d.dataset.sec && !d.hidden);
    });
    const a = await ctx.newPage(); a.on('pageerror', (e) => errs.push(e.message));
    await a.goto(BASE + '/'); await a.click('#enterStage'); await a.click('#wGo'); await a.waitForSelector('#enterDlg[open]'); await a.fill('#enterName', 'Panel Host'); await a.click('#enterGo');
    await a.waitForFunction(() => !!window.__gather?.studio && !document.querySelector('#enterDlg')?.open, null, { timeout: 15000 });
    await a.keyboard.press('Escape');
    await a.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));

    const tabs = await a.evaluate(() => [...document.querySelectorAll('nav.rail [data-tab]')].map((b) => b.dataset.tab).filter((t, i, all) => all.indexOf(t) === i));
    check('the rail lists the studio panels', tabs.length >= 6, tabs.join(','));
    const looks = [];
    for (const tab of tabs) {
      await a.$eval(`nav.rail [data-tab="${tab}"]`, (b) => b.click());
      await a.waitForTimeout(450);
      const r = await a.evaluate(() => {
        const p = [...document.querySelectorAll('#side [data-panel]')].find((x) => !x.hidden && x.offsetParent);
        if (!p) return null;
        const top = window.__topSections(p);
        return { name: p.dataset.panel, top: top.length, open: top.filter((d) => d.open).length, bg: getComputedStyle(document.querySelector('#side')).backgroundColor };
      });
      if (r) looks.push(r);
    }
    for (const r of looks.filter((x) => x.top >= 2)) check(`${r.name}: first visit opens exactly one section`, r.open === 1, `${r.open} of ${r.top} open`);
    const bgs = [...new Set(looks.map((r) => r.bg))];
    check('every panel sits on the same opaque surface', bgs.length === 1 && /^rgb\(/.test(bgs[0] || ''), bgs.join(' | '));

    // accordion: opening one section folds the one that was open
    await a.$eval('nav.rail [data-tab="shop"]', (b) => b.click()); await a.waitForTimeout(450);
    const acc = await a.evaluate(async () => {
      const top = window.__topSections(document.querySelector('[data-panel="shop"]'));
      top[1].querySelector('summary').click();
      await new Promise((r) => setTimeout(r, 600));
      top[2].querySelector('summary').click();
      await new Promise((r) => setTimeout(r, 600));
      return { second: top[1].open, third: top[2].open, open: top.filter((d) => d.open).length };
    });
    check('opening a section folds the others (accordion)', acc.third && !acc.second && acc.open === 1, JSON.stringify(acc));

    // merged features are still reachable
    const merged = await a.evaluate(() => ({
      bannerStyle: !!document.querySelector('details[data-sec="stage"] #bannerStyleSeg'),
      anim: !!document.querySelector('details[data-sec="stage"] #animSel'),
      title: !!document.querySelector('#titleInput'),
      dirToggle: !!document.querySelector('#ctrlAiDeck .ctrl-ai-auto') && !!document.querySelector('#aiDirJump'),
      scenePresets: document.querySelectorAll('#sceneBuildPresets [data-sb-preset], .ai-scene .as-chip').length,
    }));
    check('banner style & animation live under Banners & ticker', merged.bannerStyle && merged.anim && merged.title, JSON.stringify(merged));
    check('AI director auto-cut sits in Control, with a jump from the AI panel', merged.dirToggle);
    check('scene presets survive the scene-builder merge', merged.scenePresets > 0, String(merged.scenePresets));
    await a.screenshot({ path: SP + '/panels.png' });
  } catch (e) { check('suite ran', false, e.message); }
  console.log('errors', JSON.stringify(errs));
  await browser.close();
  process.exit(ok && !errs.length ? 0 : 1);
})();
