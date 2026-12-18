/**
 * Live-shopping screenshots and an objective overlap measurement, for the auction work.
 *
 *   node scripts/shop-shots.ts before          # → audit/shop-1/before/<width>-*.png + measure.json
 *   node scripts/shop-shots.ts after
 *
 * Unlike ui-shots.ts (studio only) this drives the watch page with a live auction running, which is the
 * state the bid buttons and the timer actually have to share a row in. The measurement is what GATE 1
 * turns on: a PNG shows a reader the overlap, but `overlap` below is what proves it.
 */
type Page = import('playwright').Page;
type Browser = import('playwright').Browser;
const { chromium } = require('playwright') as typeof import('playwright');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const label = (process.argv[2] || 'after').replace(/[^a-z0-9-]/gi, '');
const BASE = (process.env.GATHER_URL || 'http://localhost:8080').replace(/\/$/, '');
const OUT = path.resolve(__dirname, '..', 'audit', 'shop-1', label);
const WIDTHS: Array<[number, number]> = [[1440, 900], [1024, 768], [390, 844]];
const ARGS = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'];

/** Rows of the live-action bar, with every child's box, so overlap is measured and not eyeballed. */
type Measure = {
  width: number;
  barWidth: number;
  overflow: number;
  buttons: number;
  overlap: Array<{ a: string; b: string; px: number }>;
  rows: number;
  unmuteCoversCard?: boolean;
  unmuteOverlapPx?: number;
  playerBox?: [number, number];
  playerBoxIf169?: number;
  unmuteCoversCardAt169?: boolean;
  unmuteClearanceAt169?: number;
};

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

/** Measured in the page: which children of .wv-act visually overlap, and whether the bar overflows. */
function measureBar(): Measure | null {
  const row = document.querySelector('.wv-act') as HTMLElement | null;
  if (!row) return null;
  const kids = [...row.children].map((el) => {
    const e = el as HTMLElement;
    const cls = e.className || e.tagName.toLowerCase();
    return { name: String(cls).split(' ')[0] || e.tagName.toLowerCase(), r: e.getBoundingClientRect() };
  }).filter((k) => k.r.width > 0 && k.r.height > 0);
  const overlap: Array<{ a: string; b: string; px: number }> = [];
  for (let i = 0; i < kids.length; i++) {
    for (let j = i + 1; j < kids.length; j++) {
      const A = kids[i].r, B = kids[j].r;
      const x = Math.min(A.right, B.right) - Math.max(A.left, B.left);
      const y = Math.min(A.bottom, B.bottom) - Math.max(A.top, B.top);
      if (x > 0.5 && y > 0.5) overlap.push({ a: kids[i].name, b: kids[j].name, px: Math.round(x) });
    }
  }
  // Cluster by vertical centre: align-items:center gives children of different heights different
  // `top` values on the SAME row, so counting distinct tops measures height, not wrapping.
  const centres = kids.map((k) => k.r.top + k.r.height / 2).sort((a, b) => a - b);
  let rows = centres.length ? 1 : 0;
  for (let i = 1; i < centres.length; i++) if (centres[i] - centres[i - 1] > 8) rows++;
  return {
    width: window.innerWidth,
    barWidth: Math.round(row.getBoundingClientRect().width),
    overflow: Math.max(0, Math.round(row.scrollWidth - row.clientWidth)),
    buttons: [...row.querySelectorAll('.btn')].length,
    overlap,
    rows,
  };
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const browser: Browser = await chromium.launch({ args: ARGS });
  const measures: Measure[] = [];
  try {
    // Host: open a studio and start an auction, so the watch page has a live one to render.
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
    await host.fill('#auTitle', 'Signed tour vinyl, numbered');
    await host.fill('#auStart', '$25');
    await host.fill('#auInc', '$5');
    await host.selectOption('#auSec', '300');
    await host.click('#auGo');
    await host.waitForFunction(() => !(document.querySelector('#auLive') as HTMLElement | null)?.hidden, null, { timeout: 10000 });

    // A separate viewer takes the lead, so every measured viewer renders the non-leading state:
    // leader line + BOTH bid buttons + the countdown, which is the row that actually has to fit.
    const bidCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const bidder = await bidCtx.newPage();
    await bidder.goto(`${BASE}/w/${code}`);
    await signUp(bidder, 'Casey');
    await bidder.waitForFunction(() => /vinyl/i.test(document.querySelector('#wActs')?.textContent || ''), null, { timeout: 15000 });
    await bidder.click('#wActs [data-kind="auction"] .btn.primary');
    await bidder.waitForFunction(() => /winning/i.test(document.querySelector('#wActs')?.textContent || ''), null, { timeout: 10000 });
    await bidCtx.close();

    for (const [w, h] of WIDTHS) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      const p = await ctx.newPage();
      await p.goto(`${BASE}/w/${code}`);
      await signUp(p, `Viewer${w}`);
      await p.waitForFunction(() => /vinyl/i.test(document.querySelector('#wActs')?.textContent || ''), null, { timeout: 15000 });
      // Deliberately does NOT bid: bidding makes this viewer the leader, which REMOVES the bid
      // buttons and hides the very layout being measured.
      await p.waitForFunction(() => /leads/i.test(document.querySelector('#wActs')?.textContent || ''), null, { timeout: 15000 });
      await p.waitForTimeout(400);
      const m = (await p.evaluate(measureBar)) as Measure | null;
      // "Tap to turn on sound" must never sit on the on-video auction card. drawAuction puts the card's
      // bottom edge at 84% of the frame, so the prompt has to live inside the clear band below it.
      const um = await p.evaluate(() => {
        const u = document.querySelector('#wUnmute') as HTMLElement | null;
        const pl = document.querySelector('.wv-player') as HTMLElement | null;
        if (!u || !pl) return null;
        const wasHidden = u.hidden;
        u.hidden = false;
        const U = u.getBoundingClientRect(), P = pl.getBoundingClientRect();
        u.hidden = wasHidden;
        if (!P.height) return null;
        const scale = P.height / 720;
        const cardBottom = P.top + P.height * 0.84;
        const cardTop = cardBottom - 128 * scale;
        const cardLeft = P.left + P.width * 0.025;
        const cardRight = cardLeft + Math.min(460, P.width * 0.4);
        const v = Math.min(U.bottom, cardBottom) - Math.max(U.top, cardTop);
        const hz = Math.min(U.right, cardRight) - Math.max(U.left, cardLeft);
        // The harness never connects a feed, so .wv-player can sit collapsed well under 16:9. The card is
        // drawn on the PROGRAM CANVAS, which is 16:9 in a real session, so the verdict that matters is
        // computed against that height: does the prompt fit in the clear 16% band below the card?
        const h169 = P.width * 9 / 16;
        const needed = (P.bottom - U.top);            // how far up from the frame's bottom the prompt reaches
        const bandAt169 = h169 * 0.16;                // the clear band under the card at a real 16:9 frame
        return {
          covers: v > 1 && hz > 1, px: Math.round(Math.max(0, v)),
          pw: Math.round(P.width), ph: Math.round(P.height),
          coversAt169: needed > bandAt169, clearanceAt169: Math.round(bandAt169 - needed),
        };
      });
      if (m) {
        if (um) { m.unmuteCoversCard = um.covers; m.unmuteOverlapPx = um.covers ? um.px : 0; m.playerBox = [um.pw, um.ph]; m.playerBoxIf169 = Math.round(um.pw * 9 / 16); m.unmuteCoversCardAt169 = um.coversAt169; m.unmuteClearanceAt169 = um.clearanceAt169; }
        measures.push(m);
      }
      await p.screenshot({ path: path.join(OUT, `${w}-watch-auction.png`) });
      const bar = p.locator('#wActs');
      if (await bar.count()) await bar.screenshot({ path: path.join(OUT, `${w}-bar.png`) }).catch(() => undefined);
      await ctx.close();
    }
    fs.writeFileSync(path.join(OUT, 'measure.json'), JSON.stringify(measures, null, 2));
    for (const m of measures) {
      const bad = m.overlap.filter((o) => !/wv-act-main/.test(o.a + o.b) || o.px > 2);
      console.log(`${String(m.width).padStart(4)}px  bar ${String(m.barWidth).padStart(4)}px  btns ${m.buttons}  rows ${m.rows}  overflow ${m.overflow}px  overlap ${bad.length ? bad.map((o) => `${o.a}/${o.b} ${o.px}px`).join(', ') : 'none'}  unmute-covers-card ${m.unmuteCoversCard === undefined ? 'n/a' : m.unmuteCoversCard ? `YES ${m.unmuteOverlapPx}px` : 'no'}  unmute-at-16:9 ${m.unmuteCoversCardAt169 ? `COVERS` : `clear by ${m.unmuteClearanceAt169}px`}  player ${m.playerBox?.join('x')} (16:9 ${m.playerBox?.[0]}x${m.playerBoxIf169})`);
    }
  } finally {
    await browser.close();
  }
  console.log(`shop screens → ${path.relative(process.cwd(), OUT)}`);
}
void main();
