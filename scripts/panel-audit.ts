/**
 * Audits the studio sidebar panels for COMPOSITION consistency.
 *
 * scripts/ui-kit.ts already checks the primitives -- control heights, radii, icon strokes, motion, glass. Nothing
 * checked whether the panels are built the same way as each other, which is what a host actually feels when they
 * move between tabs: one panel's sections collapse and another's don't, one has subtitles and another doesn't,
 * one is searchable and another isn't.
 *
 * Audits the LIVE DOM rather than index.html, because several panels have sections injected at runtime
 * (live-events.js, orders.js, panels.js), and a static read would miss them.
 *
 *   node scripts/panel-audit.ts          # prints a defect table, exits 1 if any defect is found
 */
const { chromium } = require('playwright') as typeof import('playwright');

const BASE = (process.env.GATHER_URL || 'http://localhost:8080').replace(/\/$/, '');

type Defect = { panel: string; kind: string; detail: string };

async function main(): Promise<void> {
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } } as never);
  try {
    await page.goto(BASE + '/');
    await page.click('#enterStage');
    if (!(await page.isVisible('#enterDlg[open]'))) await page.click('#wGo').catch(() => undefined);
    await page.waitForSelector('#enterDlg[open]', { timeout: 15000 });
    await page.fill('#enterName', 'Audit Host');
    await page.click('#enterGo');
    await page.waitForFunction(() => !!(window as unknown as { __gather?: { studio?: string } }).__gather?.studio, null, { timeout: 15000 });
    await page.keyboard.press('Escape');
    // Visit every rail tab so panels that build themselves on first open exist in the DOM.
    for (const t of ['show', 'look', 'ai', 'gaming', 'highlights', 'chat']) {
      await page.click(`.rail-btn[data-tab="${t}"]`).catch(() => undefined);
      await page.waitForTimeout(250);
    }

    const defects: Defect[] = await page.evaluate(() => {
      const out: Array<{ panel: string; kind: string; detail: string }> = [];
      const panels = Array.from(document.querySelectorAll('section.panel[data-panel]')) as HTMLElement[];
      for (const p of panels) {
        const name = p.dataset.panel || '?';
        const head = p.querySelector('header.panel-head');
        if (!head) { out.push({ panel: name, kind: 'no-panel-head', detail: 'panel has no <header class="panel-head">' }); continue; }
        if (!head.querySelector('h2')) out.push({ panel: name, kind: 'head-no-h2', detail: 'header has no <h2>' });

        const body = p.querySelector('.panel-body');
        if (!body) { out.push({ panel: name, kind: 'no-panel-body', detail: 'panel has no .panel-body' }); continue; }

        const secs = Array.from(body.querySelectorAll('details.psec')) as HTMLElement[];
        const jumps = Array.from(body.querySelectorAll('[data-jump]')).filter((el) => !el.closest('details.psec')) as HTMLElement[];
        const STREAM_PANELS = new Set(['chat']);   // a message stream, not a settings surface
        if (!secs.length && !jumps.length && !STREAM_PANELS.has(name)) {
          out.push({ panel: name, kind: 'no-sections', detail: 'no details.psec and no [data-jump] blocks — nothing to navigate' });
        }
        for (const s of secs) {
          if (!s.dataset.sec) out.push({ panel: name, kind: 'psec-no-data-sec', detail: (s.querySelector('summary b')?.textContent || '?').trim() });
          const sum = s.querySelector('summary');
          if (!sum) { out.push({ panel: name, kind: 'psec-no-summary', detail: s.dataset.sec || '?' }); continue; }
          if (!sum.querySelector('b')) out.push({ panel: name, kind: 'summary-no-title', detail: s.dataset.sec || '?' });
          if (!sum.querySelector('.hint')) out.push({ panel: name, kind: 'summary-no-subtitle', detail: (sum.querySelector('b')?.textContent || s.dataset.sec || '?').trim() });
          if (!s.querySelector(':scope > .psec-body')) out.push({ panel: name, kind: 'psec-no-body', detail: s.dataset.sec || '?' });
        }
        // Two legitimate patterns: a collapsible settings section (details.psec) and an always-open workspace
        // section (section[data-jump] + h3) for regions that cannot sensibly collapse -- a preview monitor, a
        // clip grid. Both become jump chips, which is the consistency a host actually feels. An <h3> is only
        // stray when it heads neither.
        for (const h of Array.from(body.querySelectorAll('h3'))) {
          const owner = h.closest('[data-jump]');
          if (!owner) out.push({ panel: name, kind: 'stray-h3', detail: (h.textContent || '').trim().slice(0, 40) });
        }
        for (const j of jumps) {
          const named = j.querySelector('h3') || j.getAttribute('aria-label') || j.getAttribute('aria-labelledby');
          if (!named) out.push({ panel: name, kind: 'workspace-unlabelled', detail: j.getAttribute('data-jump') || '?' });
        }
      }
      return out;
    });

    const byPanel = new Map<string, Defect[]>();
    for (const d of defects) { if (!byPanel.has(d.panel)) byPanel.set(d.panel, []); byPanel.get(d.panel)!.push(d); }
    const kinds = new Map<string, number>();
    for (const d of defects) kinds.set(d.kind, (kinds.get(d.kind) || 0) + 1);

    console.log('\n=== defects by kind ===');
    for (const [k, n] of [...kinds.entries()].sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(4)}  ${k}`);
    console.log('\n=== defects by panel ===');
    for (const [panel, ds] of [...byPanel.entries()].sort((a, b) => b[1].length - a[1].length)) {
      console.log(`\n${panel} (${ds.length})`);
      const seen = new Map<string, string[]>();
      for (const d of ds) { if (!seen.has(d.kind)) seen.set(d.kind, []); seen.get(d.kind)!.push(d.detail); }
      for (const [k, items] of seen) console.log(`  ${k}: ${items.slice(0, 6).join(' | ')}${items.length > 6 ? ` … +${items.length - 6}` : ''}`);
    }
    console.log(`\ntotal defects: ${defects.length}`);
    if (defects.length) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
void main();
