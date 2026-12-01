/**
 * Renders the live-event stage cards from the REAL module, with no studio running.
 *
 *   node scripts/stage-cards.ts before   # → audit/shopping/<label>/stage-cards-<width>.png
 *
 * It loads `/live-events.js` into a bare page on the server's own origin and drives it through `onMsg`, the same
 * entry point the app uses, so what lands in the PNG is what a viewer of the program feed would see -- not a
 * mock-up of it.
 */
type Page = import('playwright').Page;
const { chromium } = require('playwright') as typeof import('playwright');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const label = (process.argv[2] || 'before').replace(/[^a-z0-9-]/gi, '');
const BASE = (process.env.GATHER_URL || 'http://localhost:8080').replace(/\/$/, '');
const OUT = path.resolve(__dirname, '..', 'audit', 'shopping', label);

const now = 1_700_000_000_000;
const STATE = {
  auction: { id: 'au1', title: 'Signed vinyl', status: 'live', start: 1000, inc: 500, top: { name: 'Jordan', amt: 2500 }, endsAt: now + 45_000 },
  groupbuy: { id: 'gb1', title: 'Crew hoodie', status: 'open', price: 4000, top: 4000, count: 12, progress: 0.42, next: { qty: 20, cents: 3500, need: 8 }, endsAt: now + 540_000 },
  drop: { id: 'dr1', title: 'Numbered tee', status: 'open', stock: 6, ended: false, offer: null, priceCents: 2500 },
  pricegame: { id: 'pil1', title: 'this lamp', status: 'open', players: 9, prizePct: 15, endsAt: now + 18_000, board: [], winner: null, actualCents: null },
};

async function shoot(page: Page, w: number, h: number, file: string): Promise<void> {
  await page.setViewportSize({ width: w, height: h });
  const err = await page.evaluate(async ({ state, W, H, when }) => {
    const spec = '/live-events.js';
    const m = await import(spec) as { initLiveEvents: (api: unknown) => void; onMsg: (msg: unknown) => void; draw: (...a: unknown[]) => void };
    const cv = document.querySelector('canvas') as HTMLCanvasElement;
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d')!;
    g.fillStyle = '#0b0e14'; g.fillRect(0, 0, W, H);
    try {
      // These cards are gated on `shouldDrawAuctionOnStage`, which is only true while something is going out
      // through Go live -- an external destination has no action bar, so the card is all its viewers get. That is
      // exactly the case worth shooting, so the stand-in api reports it.
      m.initLiveEvents({
        inStudio: () => false, isHost: () => false, externalLive: () => true,
        getState: () => ({ streamType: 'shopping' }), shopCfg: () => ({ items: [] }),
        send: () => undefined, requestStageRender: () => undefined, toast: () => undefined,
      });
      for (const [type, value] of Object.entries(state)) m.onMsg({ type, [type]: value });
      m.draw(g, W, H, { color: '#3b82f6' }, 'Inter, system-ui, sans-serif', when, 'shopping');
    } catch (e) { return String((e as Error).message || e); }
    // A blank canvas is the failure this harness exists to catch: the first version drew nothing, because the cards
    // were gated off, and reported success. Anything that claims to have shot the cards has to prove they are there.
    const px = g.getImageData(0, 0, W, H).data;
    let lit = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] !== 11 || px[i + 1] !== 14 || px[i + 2] !== 20) lit++;
    if (lit < 2000) return `nothing was drawn: only ${lit} pixels differ from the background`;
    return '';
  }, { state: STATE, W: w, H: h, when: now });
  if (err) throw new Error(`draw failed at ${w}px: ${err}`);
  await page.locator('canvas').screenshot({ path: path.join(OUT, file) });
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    // A page on the server's own origin, with no studio on it, so `/live-events.js` loads fresh and nothing else
    // is driving the module.
    await page.goto(`${BASE}/terms.html`);
    await page.evaluate(() => { document.body.replaceChildren(document.createElement('canvas')); });
    for (const [w, h] of [[1280, 720], [854, 480]] as Array<[number, number]>) await shoot(page, w, h, `stage-cards-${w}.png`);
  } finally {
    await browser.close();
  }
  console.log(`stage cards → ${path.relative(process.cwd(), OUT)}`);
}
void main();
