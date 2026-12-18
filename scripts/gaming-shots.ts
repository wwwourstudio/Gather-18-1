/**
 * Gaming-UX screenshots: the studio in gamer mode and the gamer watch page, at 1440 / 1024 / 390,
 * plus a live and a shopping studio shot so drift outside the changed areas is easy to spot.
 * Same Playwright setup as scripts/ui-shots.ts.
 *
 *   node scripts/gaming-shots.ts before            # → audit/gaming-ux/before/<width>-<state>.png
 *   node scripts/gaming-shots.ts after-phase1
 *   GATHER_URL=https://… node scripts/gaming-shots.ts after-phase1
 */
type Page = import('playwright').Page;
type Browser = import('playwright').Browser;
const { chromium } = require('playwright') as typeof import('playwright');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const label = (process.argv[2] || 'after').replace(/[^a-z0-9-]/gi, '');
const BASE = (process.env.GATHER_URL || 'http://localhost:8080').replace(/\/$/, '');
const OUT = path.resolve(__dirname, '..', 'audit', 'gaming-ux', label);
const WIDTHS: Array<[number, number]> = [[1440, 900], [1024, 768], [390, 844]];

async function snap(p: Page, w: number, name: string): Promise<void> {
  await p.waitForTimeout(400);
  const file = path.join(OUT, `${w}-${name}.png`);
  try {
    await p.screenshot({ path: file, animations: 'disabled', timeout: 20000 });
  } catch {
    // One busy frame shouldn't lose the whole run: try once more without pausing animations.
    try { await p.screenshot({ path: file, timeout: 90000 }); }
    catch { console.warn(`  (skipped ${w}-${name}: the page never went quiet)`); }
  }
}

/** Open a studio as host and return its code. */
async function openStudio(p: Page): Promise<string> {
  await p.goto(BASE + '/');
  await p.waitForTimeout(700);
  await p.click('#enterStage');
  // The broadcast wizard opens first; "Go Live Now" there hands over to the green room.
  await p.click('#wGo');
  await p.waitForSelector('#enterDlg[open]', { timeout: 20000 });
  await p.fill('#enterName', 'Alex Morgan');
  await p.click('#enterGo');
  await p.waitForFunction(
    () => !!(window as unknown as { __gather?: { studio?: string } }).__gather?.studio
      && !(document.querySelector('#enterDlg') as HTMLDialogElement | null)?.open,
    null,
    { timeout: 20000 },
  );
  await p.keyboard.press('Escape');
  await p.waitForTimeout(400);
  return String(await p.evaluate(() => (window as unknown as { __gather: { studio: string } }).__gather.studio)).trim();
}

/** Switch the show's type with the same control a host uses (Show panel → Showcase). */
async function setStreamType(p: Page, type: string): Promise<void> {
  await p.click('.rail-btn[data-tab="show"]').catch(() => undefined);
  await p.waitForTimeout(250);
  await p.evaluate((t) => {
    const sel = document.querySelector('#wpStreamType') as HTMLSelectElement | null;
    if (!sel) return;
    sel.value = t;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }, type);
  await p.waitForTimeout(500);
}

async function openPanel(p: Page, tab: string, panel: string, w: number): Promise<void> {
  await p.click(`.rail-btn[data-tab="${tab}"]`).catch(() => undefined);
  await p.waitForTimeout(260);
  if (w < 900) await p.locator(`.panel[data-panel="${panel}"]`).scrollIntoViewIfNeeded().catch(() => undefined);
}

async function watchShots(browser: Browser, w: number, h: number, code: string): Promise<void> {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.goto(`${BASE}/w/${code}`);
  await p.waitForFunction(() => (document.querySelector('#wDirect') as HTMLVideoElement | null)?.videoWidth! > 0, null, { timeout: 30000 }).catch(() => undefined);
  await p.waitForTimeout(1200);
  // Shots 10, 11 and 13 are the normal (non-theater) page, so before and after line up; 12 is theater.
  await p.evaluate(() => {
    const wv = document.querySelector('#wv');
    const t = document.querySelector('#wTheaterBtn') as HTMLButtonElement | null;
    if (t && wv?.classList.contains('theater')) t.click();
  });
  await p.waitForTimeout(300);
  await snap(p, w, '10-watch-gamer');
  // Controls pinned open and the sound button shown, so any overlap with the baked badge is in the shot.
  await p.evaluate(() => {
    document.querySelector('#wPlayerWrap')?.classList.add('show-ctrls');
    const b = document.querySelector('#wUnmute') as HTMLElement | null;
    if (b) b.hidden = false;
  });
  await snap(p, w, '11-watch-controls');
  await p.evaluate(() => {
    const wv = document.querySelector('#wv');
    const t = document.querySelector('#wTheaterBtn') as HTMLButtonElement | null;
    if (t && !wv?.classList.contains('theater')) t.click();
  });
  await snap(p, w, '12-watch-theater');
  await p.evaluate(() => {
    const wv = document.querySelector('#wv');
    const t = document.querySelector('#wTheaterBtn') as HTMLButtonElement | null;
    if (t && wv?.classList.contains('theater')) t.click();
  });
  await p.waitForTimeout(250);
  await p.evaluate(() => document.querySelector('#wMode')?.scrollIntoView({ block: 'center' }));
  await snap(p, w, '13-watch-playalong');
  await ctx.close();
}

/** The play-along panel with a prediction running and the viewer in the line. */
async function momentShots(browser: Browser, w: number, h: number, code: string, host: Page): Promise<void> {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.goto(`${BASE}/w/${code}`);
  await p.waitForTimeout(2000);
  await host.evaluate(() => {
    const q = document.querySelector('#wpQueue') as HTMLInputElement | null;
    if (q && !q.checked) q.click();
    (document.querySelector('#gmPredictPresets [data-gmpredict="Survive the boss?"]') as HTMLElement | null)?.click();
  });
  await p.waitForFunction(() => !!document.querySelector('#wModePoll .wv-pred'), null, { timeout: 20000 }).catch(() => undefined);
  await p.evaluate(() => {
    const card = document.querySelector('#wModeQueue');
    const input = card?.querySelector('input.input') as HTMLInputElement | null;
    if (input) input.value = 'PixelPete';
    (card?.querySelector('.btn.primary') as HTMLElement | null)?.click();
  });
  await p.waitForTimeout(2500);
  await p.evaluate(() => document.querySelector('#wMode')?.scrollIntoView({ block: 'center' }));
  await snap(p, w, '14-watch-moments');
  await ctx.close();
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  try {
    for (const [w, h] of WIDTHS) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
      const p = await ctx.newPage();
      const code = await openStudio(p);

      // live and shopping: references that must not drift
      await snap(p, w, '01-studio-live');
      await setStreamType(p, 'shopping');
      await snap(p, w, '02-studio-shopping');

      // gamer: the studio, the scene strip, the Gaming panel with no game source, the controller
      await setStreamType(p, 'gamer');
      await p.evaluate(() => window.scrollTo(0, 0));
      await snap(p, w, '03-studio-gamer-nogame');
      await openPanel(p, 'look', 'layouts', w);
      await snap(p, w, '04-studio-gamer-scenes');
      await openPanel(p, 'gaming', 'gaming', w);
      await snap(p, w, '05-studio-gamer-panel');
      await openPanel(p, 'controller', 'controller', w);
      await snap(p, w, '06-studio-controller');
      // The Gaming view, in the floating Stream Controller (headless Chromium has no Document PiP,
      // so this is the same fallback window a host without it gets).
      await p.click('#ctrlPopFloat').catch(() => undefined);
      await p.waitForTimeout(600);
      await snap(p, w, '07-controller-gaming');
      await p.click('#ctrlFloatDock').catch(() => undefined);
      await p.waitForTimeout(300);

      // the watch page, while this studio is still open so the direct feed is live
      await watchShots(browser, w, h, code);
      await momentShots(browser, w, h, code, p);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`gaming-ux screens → ${path.relative(process.cwd(), OUT)}`);
}
void main();
