/**
 * Screenshots for the viral-mechanics round: the group buy and drop cards as a viewer sees them, and the host
 * controls that drive them.
 *
 *   node scripts/shop4-shots.ts after      # → audit/shop-4/<label>/<width>-*.png
 *
 * Card payments are not configured here, so the group-buy JOIN flow cannot be exercised -- but the card, its
 * progress line and the host panel all render from server state, which is what these shots are for.
 */
type Page = import('playwright').Page;
const { chromium } = require('playwright') as typeof import('playwright');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const label = (process.argv[2] || 'after').replace(/[^a-z0-9-]/gi, '');
const BASE = (process.env.GATHER_URL || 'http://localhost:8080').replace(/\/$/, '');
const OUT = path.resolve(__dirname, '..', 'audit', 'shop-4', label);
const WIDTHS: Array<[number, number]> = [[1440, 900], [1024, 768], [390, 844]];
const ARGS = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'];

async function signUp(page: Page, name: string): Promise<void> {
  if (!(await page.isVisible('#wSignDlg'))) await page.click('#wMe');
  await page.waitForSelector('#wSignDlg[open]');
  if (!(await page.isVisible('#wSignNameRow'))) await page.click('#wSignMode');
  await page.fill('#wSignName', name);
  await page.fill('#wSignEmail', `${name.toLowerCase()}-${Date.now().toString(36)}@example.com`);
  await page.fill('#wSignPass', 'correct horse battery');
  await page.check('#wSignAgree');
  await page.click('#wSignGo');
  await page.waitForFunction(() => !(document.querySelector('#wSignDlg') as HTMLDialogElement | null)?.open, null, { timeout: 10000 });
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ARGS });
  try {
    const host = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    await host.goto(BASE + '/');
    await host.click('#enterStage');
    await host.click('#wGo');
    await host.waitForSelector('#enterDlg[open]');
    await host.fill('#enterName', 'Alex Host');
    await host.click('#enterGo');
    await host.waitForFunction(() => !!(window as unknown as { __gather?: { studio?: string } }).__gather?.studio, null, { timeout: 15000 });
    const code = String(await host.evaluate(() => (window as unknown as { __gather: { studio: string } }).__gather.studio)).trim();
    await host.keyboard.press('Escape');
    await host.click('[data-tab="shop"]');

    // A group buy and a drop, both running, so every card has something to show.
    await host.fill('#gbTitle', 'Crew hoodie');
    await host.fill('#gbP1', '$40'); await host.fill('#gbQ2', '20'); await host.fill('#gbP2', '$35');
    await host.fill('#gbQ3', '50'); await host.fill('#gbP3', '$30'); await host.fill('#gbMin', '10');
    await host.click('#gbGo');
    await host.waitForFunction(() => !(document.querySelector('#gbLive') as HTMLElement | null)?.hidden, null, { timeout: 10000 });

    await host.fill('#drTitle', 'Numbered tee'); await host.fill('#drStock', '6'); await host.fill('#drPer', '1');
    await host.click('#drGo');
    await host.waitForFunction(() => !(document.querySelector('#drLive') as HTMLElement | null)?.hidden, null, { timeout: 10000 });

    // A price round only lasts a minute at most (the server caps `secs` at 120), and three viewer contexts take
    // longer than that to sign up one after another. So the round is re-opened whenever it has lapsed, rather
    // than started once and hoped for -- otherwise the later widths would shoot a closed round.
    const openRound = async (): Promise<void> => {
      if (await host.isVisible('#pgClear')) await host.click('#pgClear');
      await host.waitForSelector('#pgSetup:not([hidden])');
      await host.fill('#pgTitle', 'this lamp');
      await host.fill('#pgActual', '$42');
      await host.selectOption('#pgSecs', '60');
      await host.click('#pgGo');
      await host.waitForFunction(() => !(document.querySelector('#pgLive') as HTMLElement | null)?.hidden, null, { timeout: 10000 });
    };
    await openRound();

    // `details.psec[...]`, not `[data-sec=...]`: panels.js also generates a jump CHIP carrying the same
    // data-sec, and it comes first in the document. Failures are reported, not swallowed -- a screenshot that
    // silently does not happen is worse than one that fails loudly.
    for (const [sec, file] of [['shop-groupbuy', 'host-groupbuy.png'], ['shop-drop', 'host-drop.png'], ['shop-pricegame', 'host-pricegame.png']] as Array<[string, string]>) {
      try {
        await host.locator(`details.psec[data-sec="${sec}"]`).screenshot({ path: path.join(OUT, file) });
      } catch (e) {
        console.log(`could not shoot ${sec}: ${(e as Error).message.split('\n')[0]}`);
      }
    }
    await host.screenshot({ path: path.join(OUT, 'host-shop-panel.png') });

    for (const [w, h] of WIDTHS) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      const p = await ctx.newPage();
      await p.goto(`${BASE}/w/${code}`);
      await signUp(p, `Viewer${w}`);
      await p.waitForFunction(() => /Crew hoodie|Numbered tee/.test(document.querySelector('#wActs')?.textContent || ''), null, { timeout: 15000 });
      // Signing up is the slow part, so the round is re-opened AFTER it, not before.
      if (!(await host.isVisible('#pgClose'))) await openRound();
      await p.waitForFunction(() => /Price is live/.test(document.querySelector('#wActs')?.textContent || ''), null, { timeout: 15000 });
      await p.waitForTimeout(500);
      await p.screenshot({ path: path.join(OUT, `${w}-watch.png`) });
      const bar = p.locator('#wActs');
      if (await bar.count()) await bar.screenshot({ path: path.join(OUT, `${w}-offers.png`) }).catch(() => undefined);
      const text = await p.evaluate(() => (document.querySelector('#wActs')?.textContent || '').replace(/\s+/g, ' ').trim());
      console.log(`${String(w).padStart(4)}px  ${text.slice(0, 120)}`);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`shop-4 screens → ${path.relative(process.cwd(), OUT)}`);
}
void main();
