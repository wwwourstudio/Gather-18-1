// The studio's side panels, upgraded as one system: every panel gets the same header (its rail icon in the accent
// colour, a title and a one-line description), long panels get a "find a setting" box and jump chips, and the
// collapsible sections open and close smoothly and remember how you left them.
// Plus the new tools that live in the panels: brand themes, "brand from your logo", built-in music and AI quick
// actions. app.js hands over the few functions these need through initPanels().
import { replaceKids } from './ui.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const store = {
  get(k, d) { try { const v = localStorage.getItem('gather:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('gather:' + k, JSON.stringify(v)); } catch {} },
};

const PANEL_INFO = {
  chat: ['message-square', 'Studio chat, live feeds & AI co-host'],
  ai: ['sparkles', 'Built-in AI producer, voice & live vision'],
  show: ['clapperboard', 'Watch page, viewers, payments, studio & polls'],
  polls: ['clapperboard', 'Watch page, viewers, payments, studio & polls'],
  layouts: ['palette', 'Layouts, Scene AI, branding, overlays & music'],
  'scene-ai': ['palette', 'Layouts, Scene AI, branding, overlays & music'],
  brand: ['palette', 'Layouts, Scene AI, branding, overlays & music'],
  overlays: ['palette', 'Layouts, Scene AI, branding, overlays & music'],
  music: ['palette', 'Layouts, Scene AI, branding, overlays & music'],
  shop: ['shopping-bag', 'Live drops, stock counter & instant checkout'],
  gaming: ['gamepad-2', 'Scoreboard, live counters, timer, queue & bounties'],
  controller: ['layout-dashboard', '3D glass remote, multi-cam, AI & live alerts'],
  highlights: ['scissors', '30s clips, reel & stream export'],
  analytics: ['bar-chart-2', 'Viewer growth & super chat activity over time'],
};
const icon = (n) => `<svg class="i" aria-hidden="true"><use href="/icons.svg#i-${n}"/></svg>`;

function goTab(tab, sub) {
  const railBtn = $(`.rail-btn[data-tab="${tab}"]`);
  if (railBtn) railBtn.click();
  if (sub && tab === 'look') {
    requestAnimationFrame(() => {
      const target = $$(`.look-seg [data-look="${sub}"]`).find((x) => x.offsetParent) || $(`.look-seg [data-look="${sub}"]`);
      target?.click();
    });
  } else if (sub && tab === 'show') {
    requestAnimationFrame(() => {
      const target = $$(`.aud-seg [data-aud="${sub}"]`).find((x) => x.offsetParent) || $(`.aud-seg [data-aud="${sub}"]`);
      target?.click();
    });
  }
}

const SYNERGIES = {
  chat: [
    ['bar-chart-2', 'Polls', () => goTab('show', 'polls')],
    ['sparkles', 'Ask AI', () => goTab('ai')],
    ['scissors', 'Clips', () => goTab('highlights')],
  ],
  ai: [
    ['palette', 'Overlays', () => goTab('look', 'overlays')],
    ['bar-chart-2', 'Analytics', () => goTab('analytics')],
    ['radio', 'Checklist', () => $('#liveTop')?.click()],
  ],
  show: [
    ['radio', 'Checklist', () => $('#liveTop')?.click()],
    ['bar-chart-2', 'Full report', () => $('#anPanelReportBtn')?.click()],
    ['monitor-play', 'Watch page', () => $('#watchTop')?.click()],
  ],
  polls: [
    ['message-square', 'Chat', () => goTab('chat')],
    ['gamepad-2', 'Gaming', () => goTab('gaming')],
    ['bar-chart-2', 'Analytics', () => goTab('analytics')],
  ],
  layouts: [
    ['sparkles', 'Brand', () => goTab('look', 'brand')],
    ['radio', 'Checklist', () => $('#liveTop')?.click()],
    ['monitor-play', 'Watch page', () => $('#watchTop')?.click()],
  ],
  'scene-ai': [
    ['palette', 'Overlays', () => goTab('look', 'overlays')],
    ['sparkles', 'AI co-host', () => goTab('ai')],
    ['radio', 'Checklist', () => $('#liveTop')?.click()],
  ],
  brand: [
    ['palette', 'Overlays', () => goTab('look', 'overlays')],
    ['monitor-play', 'Watch page', () => $('#watchTop')?.click()],
    ['radio', 'Checklist', () => $('#liveTop')?.click()],
  ],
  overlays: [
    ['palette', 'Brand', () => goTab('look', 'brand')],
    ['scissors', 'Clips', () => goTab('highlights')],
    ['monitor-play', 'Watch page', () => $('#watchTop')?.click()],
  ],
  music: [
    ['palette', 'Layouts', () => goTab('look', 'layouts')],
    ['radio', 'Checklist', () => $('#liveTop')?.click()],
    ['layout-dashboard', 'Control', () => goTab('controller')],
  ],
  shop: [
    ['bar-chart-2', 'Full report', () => $('#anPanelReportBtn')?.click()],
    ['clapperboard', 'Schedule', () => { goTab('show', 'watch'); setTimeout(() => $('#schedTitle')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120); }],
    ['monitor-play', 'Watch page', () => $('#watchTop')?.click()],
  ],
  gaming: [
    ['bar-chart-2', 'Polls', () => goTab('show', 'polls')],
    ['scissors', 'Clips', () => goTab('highlights')],
    ['bar-chart-2', 'Analytics', () => goTab('analytics')],
  ],
  controller: [
    ['palette', 'Stage', () => goTab('look', 'layouts')],
    ['scissors', 'Clips', () => goTab('highlights')],
    ['radio', 'Checklist', () => $('#liveTop')?.click()],
  ],
  highlights: [
    ['clapperboard', 'Replays', () => { goTab('show', 'watch'); setTimeout(() => $('#schedTitle')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120); }],
    ['bar-chart-2', 'Analytics', () => goTab('analytics')],
    ['monitor-play', 'Watch page', () => $('#watchTop')?.click()],
  ],
  analytics: [
    ['shopping-bag', 'Shop', () => goTab('shop')],
    ['clapperboard', 'Schedule', () => { goTab('show', 'watch'); setTimeout(() => $('#schedTitle')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120); }],
    ['radio', 'Checklist', () => $('#liveTop')?.click()],
  ],
};

function addSynergies(p) {
  const key = p.dataset.panel || '';
  const items = SYNERGIES[key];
  if (!items?.length || $('.panel-synergy', p)) return;
  const body = $('.panel-body', p);
  if (!body) return;
  const nav = document.createElement('nav');
  nav.className = 'panel-synergy';
  nav.setAttribute('aria-label', 'Related studio tools');
  const lbl = document.createElement('span');
  lbl.className = 'ps-label';
  lbl.textContent = 'Next';
  nav.append(lbl);
  for (const [ic, label, fn] of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ps-link';
    b.innerHTML = `${icon(ic)}<span></span>`;
    $('span', b).textContent = label;
    b.addEventListener('click', fn);
    nav.append(b);
  }
  body.append(nav);
}

function getPanelJumpTargets(p) {
  const detailsSecs = $$('details.psec', p).filter((d) => !d.parentElement.closest('details.psec'));
  const jumpSecs = $$('[data-jump]', p).filter((el) => !el.closest('details.psec'));
  const combined = [...jumpSecs, ...detailsSecs];
  combined.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  return combined;
}

// ---------------------------------------------------------------- headers, search and jump chips
function upgradeHeaders() {
  for (const p of $$('.panel')) {
    const info = PANEL_INFO[p.dataset.panel], head = $('.panel-head', p);
    if (!info || !head || head.classList.contains('ph2')) continue;
    head.classList.add('ph2');
    const ic = document.createElement('span'); ic.className = 'ph-ic'; ic.innerHTML = icon(info[0]);
    const aiTitle = $('.ai-title', head);
    if (aiTitle) {
      // Preserve #aiTitle and #aiSub for live AI status updates while unifying header chrome.
      $('.orb', head)?.remove();
      aiTitle.className = 'ph-title';
      const sub = $('#aiSub', aiTitle);
      if (sub) { sub.classList.add('ph-sub'); if (!sub.textContent.trim()) sub.textContent = info[1]; }
      head.prepend(ic);
    } else {
      const h2 = $('h2', head);
      if (h2) {
        const wrap = document.createElement('div'); wrap.className = 'ph-title';
        h2.replaceWith(wrap); wrap.append(h2);
        const sub = document.createElement('small'); sub.className = 'ph-sub'; sub.textContent = info[1]; wrap.append(sub);
      }
      head.prepend(ic);
    }
    // Remove static subtitles now covered by the unified header line
    const meta = $('.panel-meta', head); if (meta && !meta.id) meta.remove();
    addFinder(p, getPanelJumpTargets(p));
    addSynergies(p);
  }
}

function saveSectionState(d, open) {
  const key = (d.closest('.panel')?.dataset.panel || '') + ':' + (d.dataset.sec || '');
  if (!key || key.endsWith(':')) return;
  const s = store.get('secOpen', {});
  s[key] = !!open;
  store.set('secOpen', s);
}

function syncFoldBtn(p) {
  const btn = $('.ph-fold-btn', p);
  if (!btn) return;
  const details = $$('details.psec', p).filter((d) => !d.hidden);
  if (!details.length) return;
  const anyOpen = details.some((d) => d.open);
  btn.textContent = anyOpen ? 'Fold all' : 'Open all';
  btn.setAttribute('aria-label', anyOpen ? 'Collapse all sections in this panel' : 'Expand all sections in this panel');
  btn.dataset.tip = anyOpen ? 'Collapse all sections' : 'Expand all sections';
  btn.dataset.foldAction = anyOpen ? 'fold' : 'open';
}

function addFinder(p, secs) {
  const head = $('.panel-head', p);
  if (!head) return;
  const panelName = p.dataset.panel || '';
  const isChat = panelName === 'chat';

  // Relocate built-in tab/filter navs (.look-seg, .aud-seg, #chatFilter) into the Shop-style horizontal scrolling bar
  const existingNav = $('.look-seg, .aud-seg, #chatFilter', p);
  const detailsSecs = $$('details.psec', p).filter((d) => !d.parentElement.closest('details.psec'));
  const showFind = isChat || secs.length >= 2;
  const showFold = !isChat && detailsSecs.length >= 3;

  // Panels with no searchable sections and no inline nav (e.g. Analytics) shouldn't render a dead search bar
  if (!isChat && !showFind && !existingNav && secs.length === 0) return;

  const bar = document.createElement('div');
  bar.className = 'ph-tools';
  const findRow = document.createElement('div');
  findRow.className = 'ph-find-row';
  const find = document.createElement('label');
  find.className = 'ph-find';
  const placeholder = isChat ? 'Search messages…' : 'Find a setting';
  find.innerHTML = `${icon('search')}<input type="search" placeholder="${placeholder}" aria-label="${placeholder}" spellcheck="false">`;
  if (!isChat && showFind) {
    findRow.append(find);
    if (showFold) {
      const foldBtn = document.createElement('button');
      foldBtn.type = 'button';
      foldBtn.className = 'ph-fold-btn';
      foldBtn.addEventListener('click', () => {
        const list = $$('details.psec', p).filter((d) => !d.hidden && !d.parentElement.closest('details.psec'));
        const open = foldBtn.dataset.foldAction === 'open';
        for (const d of list) {
          delete d.dataset.autoOpened;
          d.open = open;
          saveSectionState(d, open);
        }
        syncFoldBtn(p);
      });
      findRow.append(foldBtn);
    }
    bar.append(findRow);
  }

  let navRow = null, jumpSelect = null;
  if (existingNav) {
    existingNav.classList.add('ph-scroll-nav');
    bar.append(existingNav);
    navRow = existingNav;
  } else if (secs.length > 0) {
    const chips = document.createElement('div');
    chips.className = 'ph-chips';
    chips.setAttribute('role', 'list');
    for (const s of secs) {
      const label = s.dataset.jump || $('summary b', s)?.textContent.trim();
      if (!label) continue;
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'ph-chip';
      c.textContent = label.replace(/&amp;/g, '&');
      if (s.dataset.sec) c.dataset.sec = s.dataset.sec;
      if (s.dataset.jump) c.dataset.jumpTarget = s.dataset.jump;
      c.onclick = () => {
        if (s.hidden && s.dataset.audGroup) p.dispatchEvent(new CustomEvent('gather:aud-jump', { bubbles: true, detail: { group: s.dataset.audGroup } }));
        if (s.tagName === 'DETAILS' && !s.open) { toggle(s, true); saveSectionState(s, true); focusSection(s); syncFoldBtn(p); }
        markChip(p, c);
        requestAnimationFrame(() => s.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
        s.classList.remove('ph-flash'); void s.offsetWidth;
        s.classList.add('ph-flash'); setTimeout(() => s.classList.remove('ph-flash'), 1200);
      };
      chips.append(c);
    }
    if (chips.childElementCount > 0) {
      // One visible section navigator; delegate to the existing exact section
      // action (including cross-group Audience targets, disclosure focus and scroll).
      jumpSelect = document.createElement('select');
      jumpSelect.className = 'ph-jump-select';
      jumpSelect.setAttribute('aria-label', 'Jump to a section');
      const hint = document.createElement('option'); hint.value = ''; hint.textContent = 'Jump to a section';
      jumpSelect.append(hint);
      [...chips.children].forEach((c, i) => {
        const option = document.createElement('option'); option.value = String(i); option.textContent = c.textContent; jumpSelect.append(option);
      });
      jumpSelect.addEventListener('change', () => {
        const value = jumpSelect.value; jumpSelect.value = '';
        if (value !== '') chips.children[Number(value)]?.click();
      });
      // Keep the internal canonical action nodes for scroll spy / refresh.
      // They are not a second visible or keyboard-focusable navigation surface.
      chips.classList.add('ph-chip-source'); chips.inert = true; chips.setAttribute('aria-hidden','true');
      bar.append(jumpSelect, chips); navRow = chips;
    }
  }

  let chatDrawer = null;
  if (isChat) {
    chatDrawer = document.createElement('div');
    chatDrawer.className = 'chat-filter-drawer';
    chatDrawer.id = 'chatFilterDrawer';
    chatDrawer.hidden = true;
    chatDrawer.append(find);
    const tagBar = $('#chatTagBar', p);
    if (tagBar) {
      tagBar.hidden = false;
      chatDrawer.append(tagBar);
    }
    bar.append(chatDrawer);
    const activeSum = $('#chatActiveSummary', p);
    if (activeSum) bar.append(activeSum);
  }

  head.after(bar);
  if (showFold) syncFoldBtn(p);

  const empty = document.createElement('p');
  empty.className = 'ph-empty hint';
  empty.textContent = isChat ? 'No matching messages in chat.' : 'No matching settings in this panel.';
  empty.hidden = true;
  if (!isChat && showFind) $('.panel-body', p)?.append(empty);

  const input = $('input', find);
  // The tablists wrap in the compact rail; keyboard users can move between
  // tabs without horizontal scrolling, including Audience's separate Polls panel.
  if (navRow?.matches('.aud-seg, .look-seg')) {
    navRow.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      const tabs = $$('button[role="tab"]:not([hidden]):not(:disabled)', navRow);
      const at = tabs.indexOf(e.target);
      if (at < 0 || !tabs.length) return;
      e.preventDefault();
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1
        : (at + (['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 1) + tabs.length) % tabs.length;
      const target = tabs[next], attr = navRow.classList.contains('aud-seg') ? 'data-aud' : 'data-look';
      const value = target.getAttribute(attr);
      target.click();
      requestAnimationFrame(() => {
        const active = $$('button[' + attr + ']').find((b) => b.getAttribute(attr) === value &&
          b.closest('.panel') && !b.closest('.panel').hidden && b.getClientRects().length);
        (active || target).focus();
      });
    });
    if (navRow.classList.contains('aud-seg')) {
      navRow.addEventListener('click', (e) => {
        if (!e.target.closest('button[data-aud]')) return;
        // A different audience section must not inherit a stale cross-group filter.
        for (const panel of $$('.panel[data-panel="show"], .panel[data-panel="polls"]')) {
          const search = $('.ph-find input', panel);
          if (search?.value) { search.value = ''; search.dispatchEvent(new Event('input')); }
        }
      }, true);
    }
  }
  if (isChat && !$('#chatSearchToggle', head)) {
    const sBtn = document.createElement('button');
    sBtn.type = 'button';
    sBtn.className = 'icon-btn sm chat-search-btn';
    sBtn.id = 'chatSearchToggle';
    sBtn.setAttribute('aria-label', 'Search & filter tags');
    sBtn.setAttribute('aria-expanded', 'false');
    sBtn.setAttribute('aria-controls', 'chatFilterDrawer');
    sBtn.dataset.tip = 'Search & filter tags';
    sBtn.innerHTML = `${icon('search')}<i class="chat-filter-dot" hidden aria-hidden="true"></i>`;
    const optsBtn = $('#chatOptsBtn', head);
    if (optsBtn) head.insertBefore(sBtn, optsBtn);
    else head.append(sBtn);
    sBtn.addEventListener('click', () => {
      const opening = chatDrawer.hidden;
      chatDrawer.hidden = !opening;
      sBtn.setAttribute('aria-expanded', String(opening));
      sBtn.classList.toggle('on', opening);
      if (opening) {
        input.focus();
      } else if (input.value) {
        input.value = '';
        input.dispatchEvent(new Event('input'));
      }
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (input.value) {
          input.value = '';
          input.dispatchEvent(new Event('input'));
        }
        chatDrawer.hidden = true;
        sBtn.setAttribute('aria-expanded', 'false');
        sBtn.classList.remove('on');
        sBtn.focus();
      }
    });
  } else if (!isChat && showFind) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && input.value) {
        e.preventDefault();
        input.value = '';
        input.dispatchEvent(new Event('input'));
      }
    });
  }

  if (showFind) {
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      if (isChat) {
        if (window.__gatherSetChatSearch) {
          window.__gatherSetChatSearch(q);
        } else {
          const msgs = $$('#msgs > li.msg', p);
          for (const m of msgs) {
            const hit = !q || m.textContent.toLowerCase().includes(q);
            m.classList.toggle('chat-search-hide', !hit);
          }
        }
        return;
      }
      const liveTargets = getPanelJumpTargets(p);
      let hits = 0;
      for (const s of liveTargets) {
        const hit = !q || s.textContent.toLowerCase().includes(q);
        s.hidden = !hit;
        if (hit) hits++;
        if (s.tagName === 'DETAILS') {
          if (q && hit && !s.open) { s.open = true; s.dataset.autoOpened = '1'; }
          if (!q && s.dataset.autoOpened) { s.open = false; delete s.dataset.autoOpened; }
        }
      }
      const themes = $('#brandThemes', p);
      if (themes) {
        const thHit = !q || themes.textContent.toLowerCase().includes(q);
        themes.hidden = !thHit;
        if (thHit) hits++;
      }
      if (navRow && navRow.classList.contains('ph-chips')) navRow.hidden = !!q;
      if (jumpSelect) jumpSelect.hidden = !!q;
      empty.hidden = !q || hits > 0;
      syncFoldBtn(p);
      if (!q && p.dataset.panel === 'show') p.dispatchEvent(new CustomEvent('gather:aud-sync', { bubbles: true }));
    });
  }
}

// ---------------------------------------------------------------- focus: keep a panel above the fold
// Opening a section by hand folds its open siblings, so a panel stays about one screen tall instead of a 4,000px
// scroll. Programmatic opens (search results, "Open all", deep links) are untouched. Off: localStorage gather:panelFocus=false.
// Automated browsers (navigator.webdriver) keep every authored-open section open unless they opt in with
// gather:panelFocus=true, so scripted flows that fill a field don't depend on which section is in focus.
const focusOn = () => store.get('panelFocus', !navigator.webdriver) !== false;
function focusSection(d) {
  if (!focusOn() || d.parentElement.closest('details.psec')) return;
  const p = d.closest('.panel');
  if (!p) return;
  for (const o of $$('details.psec', p)) {
    if (o === d || !o.open || o.hidden || o.parentElement.closest('details.psec') || o.dataset.keepOpen != null) continue;
    toggle(o, false);
    saveSectionState(o, false);
  }
}
// First visit to a panel: only its first section starts open, so it opens on one screen of controls (Shop, AI,
// Gaming and Stage used to open 3,500-4,500px of expanded sections). Runs again the first time a panel is shown,
// because several panels build their sections after start-up. Once you open or fold anything, your choice is kept.
function focusDefault(p, saved = store.get('secOpen', {})) {
  const name = p.dataset.panel || '';
  if (!focusOn() || !name || p.dataset.focusDone) return;
  const top = $$('details.psec', p).filter((d) => !d.parentElement.closest('details.psec') && d.dataset.sec && !d.hidden);
  if (top.length < 2) return;
  if (!p.hidden) p.dataset.focusDone = '1';
  if (top.some((d) => (name + ':' + d.dataset.sec) in saved)) return;
  top.forEach((d, i) => { if (i > 0 && d.open && d.dataset.keepOpen == null) d.open = false; });
  if (!top.some((d) => d.open)) top[0].open = true; // never land on a wall of folded headers
  syncFoldBtn(p);
}
function markChip(p, chip) {
  for (const c of $$('.ph-chip', p)) {
    const on = c === chip;
    c.classList.toggle('on', on);
    if (on) c.setAttribute('aria-current', 'true'); else c.removeAttribute('aria-current');
  }
  chip?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
// The chip for the section you are looking at stays lit as you scroll a panel.
function chipScrollSpy() {
  for (const p of $$('.panel')) {
    const body = $('.panel-body', p);
    if (!body || body.dataset.spy) continue;
    body.dataset.spy = '1';
    let raf = 0;
    body.addEventListener('scroll', () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const chips = $$('.ph-chip', p);
        if (!chips.length) return;
        const top = body.getBoundingClientRect().top + 48;
        let best = null;
        for (const c of chips) {
          const sec = c.dataset.sec ? $(`details.psec[data-sec="${c.dataset.sec}"]`, p) : null;
          if (!sec || sec.hidden || !sec.offsetParent) continue;
          if (sec.getBoundingClientRect().top <= top) best = c; else break;
        }
        if (best && !best.classList.contains('on')) markChip(p, best);
      });
    }, { passive: true });
  }
}

// ---------------------------------------------------------------- smooth sections that remember their state
const secAnims = new WeakMap();
function toggle(d, open) {
  const body = $('.psec-body', d);
  const prev = secAnims.get(d);
  if (prev) { prev.cancel(); secAnims.delete(d); d.classList.remove('animating'); }
  if (!body || matchMedia('(prefers-reduced-motion: reduce)').matches) { d.open = open; return; }
  d.classList.add('animating');
  if (open) {
    d.open = true;
    const h = body.scrollHeight;
    const a = body.animate(
      [{ height: '0px', opacity: 0, transform: 'translateY(-4px)' }, { height: h + 'px', opacity: 1, transform: 'none' }],
      { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
    secAnims.set(d, a);
    const done = () => { if (secAnims.get(d) === a) { secAnims.delete(d); d.classList.remove('animating'); } };
    a.onfinish = done; a.oncancel = done;
  } else {
    const h = body.scrollHeight;
    const a = body.animate(
      [{ height: h + 'px', opacity: 1 }, { height: '0px', opacity: 0 }],
      { duration: 190, easing: 'cubic-bezier(.4,0,.2,1)' },
    );
    secAnims.set(d, a);
    a.onfinish = () => { if (secAnims.get(d) === a) { secAnims.delete(d); d.open = false; d.classList.remove('animating'); const p = d.closest('.panel'); if (p) syncFoldBtn(p); } };
    a.oncancel = () => { if (secAnims.get(d) === a) { secAnims.delete(d); d.classList.remove('animating'); } };
  }
}
function smoothSections() {
  const saved = store.get('secOpen', {});
  // First visit to a panel: only its first section starts open, so the panel opens on one screen of controls
  // (Shop, AI, Gaming and Stage used to open 3,500-4,500px of expanded sections). Your own choices are remembered.
  for (const p of $$('.panel')) focusDefault(p, saved);
  for (const d of $$('details.psec')) {
    const key = (d.closest('.panel')?.dataset.panel || '') + ':' + (d.dataset.sec || '');
    if (key in saved) d.open = !!saved[key];
    const sum = $('summary', d); if (!sum || sum.dataset.smooth) continue;
    sum.dataset.smooth = '1';
    sum.addEventListener('click', (e) => {
      e.preventDefault();
      const open = !d.open;
      delete d.dataset.autoOpened;
      toggle(d, open);
      saveSectionState(d, open);
      if (open) focusSection(d);
      const p = d.closest('.panel'); if (p) syncFoldBtn(p);
    });
  }
}

// panels slide in softly when you switch tabs
const panelAnims = new WeakMap();
function panelEnter() {
  const mo = new MutationObserver((list) => {
    for (const m of list) {
      const p = m.target;
      if (m.attributeName === 'hidden' && !p.hidden) focusDefault(p);
      if (m.attributeName === 'hidden' && !p.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        panelAnims.get(p)?.cancel();
        const a = p.animate(
          [{ opacity: 0, transform: 'translateX(10px)' }, { opacity: 1, transform: 'none' }],
          { duration: 230, easing: 'cubic-bezier(.2,.8,.2,1)' },
        );
        panelAnims.set(p, a);
      }
    }
  });
  for (const p of $$('.panel')) mo.observe(p, { attributes: true, attributeFilter: ['hidden'] });
}

// ---------------------------------------------------------------- brand themes: one tap restyles the whole show
export const THEMES = [
  { id: 'midnight', name: 'Midnight Pro', color: '#3b82f6', bg: 'dusk', font: 'jakarta', tag: 'glass', bannerStyle: 'glass', anim: 'slide', frame: 'none', panel: 'glass' },
  { id: 'creator', name: 'Creator Pop', color: '#ec4899', bg: 'dusk', font: 'onest', tag: 'solid', bannerStyle: 'bold', anim: 'pop', frame: 'corners', panel: 'glass' },
  { id: 'esports', name: 'Esports', color: '#22d3ee', bg: 'graphite', font: 'bebas', tag: 'solid', bannerStyle: 'bold', anim: 'wipe', frame: 'corners', panel: 'solid', panelColor: '#0b1220' },
  { id: 'luxe', name: 'Luxe', color: '#c8a45a', bg: 'graphite', font: 'playfair', tag: 'minimal', bannerStyle: 'minimal', anim: 'fade', frame: 'border', panel: 'solid', panelColor: '#111111' },
  { id: 'studio', name: 'Clean Studio', color: '#2563eb', bg: 'paper', font: 'jakarta', tag: 'outline', bannerStyle: 'classic', anim: 'fade', frame: 'none', panel: 'glass' },
  { id: 'shop', name: 'Live Shop', color: '#f97316', bg: 'ember', font: 'onest', tag: 'solid', bannerStyle: 'bold', anim: 'pop', frame: 'none', panel: 'glass' },
  { id: 'nature', name: 'Calm', color: '#10b981', bg: 'forest', font: 'serif', tag: 'glass', bannerStyle: 'glass', anim: 'fade', frame: 'vignette', panel: 'glass' },
  { id: 'terminal', name: 'Dev Stream', color: '#a3e635', bg: 'graphite', font: 'mono', tag: 'outline', bannerStyle: 'minimal', anim: 'type', frame: 'none', panel: 'solid', panelColor: '#0a0f0a' },
];
const FONT_CSS = { jakarta: '"Plus Jakarta Sans"', onest: 'Onest', playfair: '"Playfair Display"', bebas: '"Bebas Neue"', mono: '"JetBrains Mono"', serif: '"DM Serif Display"' };
const BG_CSS = { dusk: null, ember: '#3a1d24,#a0533a', forest: '#10291f,#3b6b4b', graphite: '#15181d,#3a404b', paper: '#f1efe9,#d4d0c4' };

function themeCard(t) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'bt-card'; b.dataset.theme = t.id;
  const bg = BG_CSS[t.bg] ? `linear-gradient(135deg,${BG_CSS[t.bg]})` : `linear-gradient(135deg, color-mix(in srgb, ${t.color} 22%, #05070d), color-mix(in srgb, ${t.color} 48%, #0b0f1e))`;
  b.innerHTML = `<span class="bt-prev" style="background:${bg}"><i class="bt-bar" style="background:${t.color}"></i><i class="bt-tag" style="font-family:${FONT_CSS[t.font]};color:${t.bg === 'paper' ? '#111' : '#fff'}">Aa</i><i class="bt-dot" style="background:${t.color}"></i></span><span class="bt-name"></span>`;
  $('.bt-name', b).textContent = t.name;
  b.setAttribute('aria-label', `Apply the ${t.name} theme`);
  return b;
}


// ---------------------------------------------------------------- brand from your logo: pull its colours
export async function paletteFrom(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const c = document.createElement('canvas'), n = 64; c.width = n; c.height = n;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, n, n);
    const d = g.getImageData(0, 0, n, n).data;
    const collect = (minSat, minMx, maxMn) => {
      const buckets = new Map();
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 128) continue;
        const r = d[i], gg = d[i + 1], b = d[i + 2], mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
        const sat = mx ? (mx - mn) / mx : 0;
        if (mx < minMx || mn > maxMn || sat < minSat) continue;
        const key = ((r >> 4) << 8) | ((gg >> 4) << 4) | (b >> 4);
        const e = buckets.get(key) || { r: 0, g: 0, b: 0, n: 0, s: 0 };
        e.r += r; e.g += gg; e.b += b; e.n++; e.s += sat; buckets.set(key, e);
      }
      const hex = (e) => '#' + [e.r, e.g, e.b].map((v) => Math.round(v / e.n).toString(16).padStart(2, '0')).join('');
      const out = [];
      for (const e of [...buckets.values()].sort((a, b) => b.n * (0.5 + b.s / b.n) - a.n * (0.5 + a.s / a.n))) {
        const h = hex(e), rgb = [e.r / e.n, e.g / e.n, e.b / e.n];
        if (out.every((o) => Math.hypot(o.rgb[0] - rgb[0], o.rgb[1] - rgb[1], o.rgb[2] - rgb[2]) > 56)) out.push({ hex: h, rgb });
        if (out.length >= 6) break;
      }
      return out.map((o) => o.hex);
    };
    const vivid = collect(0.18, 28, 232);
    return vivid.length ? vivid : collect(0.08, 36, 224);
  } finally { URL.revokeObjectURL(url); }
}

// ---------------------------------------------------------------- built-in music: loops rendered right in the browser
const MOODS = {
  lofi: { name: 'Lo-fi', sub: 'Warm keys, lazy beat', bpm: 78, chords: [[57, 60, 64, 67], [53, 57, 60, 64], [55, 59, 62, 65], [52, 55, 59, 62]], wave: 'triangle', kick: [0, 10], snare: [4, 12], hat: 2, swing: 0.12 },
  chill: { name: 'Chill', sub: 'Soft pads, no drums', bpm: 64, chords: [[50, 57, 62, 66], [47, 54, 59, 62], [43, 50, 55, 59], [45, 52, 57, 61]], wave: 'sine', kick: [], snare: [], hat: 0, swing: 0 },
  upbeat: { name: 'Upbeat', sub: 'Bright and bouncy', bpm: 116, chords: [[60, 64, 67, 72], [55, 59, 62, 67], [57, 60, 64, 69], [53, 57, 60, 65]], wave: 'sawtooth', kick: [0, 4, 8, 12], snare: [4, 12], hat: 1, swing: 0 },
  hype: { name: 'Hype', sub: 'Big drums for game time', bpm: 140, chords: [[45, 52, 57, 60], [41, 48, 53, 57], [43, 50, 55, 58], [40, 47, 52, 55]], wave: 'square', kick: [0, 3, 6, 8, 11, 14], snare: [4, 12], hat: 1, swing: 0 },
};
const moodCache = new Map();
const moodTrackName = (id) => `${MOODS[id].name} (gather)`;
const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);
export async function renderMood(id) {
  if (moodCache.has(id)) return moodCache.get(id);
  const m = MOODS[id], sr = 44100, beat = 60 / m.bpm, bar = beat * 4, bars = 8, len = bar * bars;
  const ctx = new OfflineAudioContext(2, Math.ceil(sr * len), sr);
  const master = ctx.createGain(); master.gain.value = 0.55;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = m.wave === 'sawtooth' || m.wave === 'square' ? 2400 : 3200;
  lp.connect(master); master.connect(ctx.destination);
  const noise = ctx.createBuffer(1, sr, sr); const nd = noise.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  for (let b = 0; b < bars; b++) {
    const t0 = b * bar, ch = m.chords[b % m.chords.length];
    // pad / keys
    for (const note of ch) {
      const o = ctx.createOscillator(), g = ctx.createGain(); o.type = m.wave; o.frequency.value = midi(note); o.detune.value = (Math.random() - 0.5) * 8;
      const peak = m.wave === 'sine' ? 0.1 : m.wave === 'triangle' ? 0.08 : 0.035;
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(peak, t0 + (m.hat ? 0.03 : 0.6)); g.gain.exponentialRampToValueAtTime(0.0001, t0 + bar * 0.98);
      o.connect(g).connect(lp); o.start(t0); o.stop(t0 + bar);
    }
    // bass on the root
    const bo = ctx.createOscillator(), bg = ctx.createGain(); bo.type = 'sine'; bo.frequency.value = midi(ch[0] - 12);
    bg.gain.setValueAtTime(0.0001, t0); bg.gain.exponentialRampToValueAtTime(0.22, t0 + 0.02); bg.gain.exponentialRampToValueAtTime(0.0001, t0 + bar * 0.9);
    bo.connect(bg).connect(master); bo.start(t0); bo.stop(t0 + bar);
    // drums on a 16-step grid
    for (let s = 0; s < 16; s++) {
      const t = t0 + s * beat / 4 + (s % 2 ? m.swing * beat / 4 : 0);
      if (m.kick.includes(s)) { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.setValueAtTime(130, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.12); g.gain.setValueAtTime(0.7, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3); o.connect(g).connect(master); o.start(t); o.stop(t + 0.32); }
      const hit = (dur, vol, freq) => { const src = ctx.createBufferSource(); src.buffer = noise; const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = freq; const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); src.connect(f).connect(g).connect(master); src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.02); };
      if (m.snare.includes(s)) hit(0.18, 0.28, 1500);
      if (m.hat && s % m.hat === 0 && !(m.hat === 1 && s % 2)) hit(0.04, 0.07, 7000);
    }
  }
  const buf = await ctx.startRendering();
  const file = new File([wav(buf)], `${moodTrackName(id)}.wav`, { type: 'audio/wav' });
  moodCache.set(id, file);
  return file;
}
function wav(buf) {
  const ch = buf.numberOfChannels, len = buf.length, out = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const w = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); out.setUint32(4, 36 + len * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true);
  out.setUint16(22, ch, true); out.setUint32(24, buf.sampleRate, true); out.setUint32(28, buf.sampleRate * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true);
  w(36, 'data'); out.setUint32(40, len * ch * 2, true);
  const data = [...Array(ch)].map((_, i) => buf.getChannelData(i));
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) { const v = Math.max(-1, Math.min(1, data[c][i])); out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2; }
  return out.buffer;
}


// ---------------------------------------------------------------- wiring
export function initPanels(api) {
  upgradeHeaders();
  smoothSections();
  chipScrollSpy();
  panelEnter();

  const applyBrand = api.applyBrand || ((patch) => api.setStage({ brand: patch }));

  // brand themes + brand from logo, at the top of Look → Brand
  const kit = $('#brandKitSec') || $('#brandKit');
  if (kit && !$('#brandThemes')) {
    const sec = document.createElement('details'); sec.className = 'psec bt-wrap'; sec.id = 'brandThemes'; sec.dataset.sec = 'brand-themes'; sec.open = true;
    sec.innerHTML = `<summary><b>Themes &amp; logo palette</b><span class="hint">one-tap show styling</span></summary><div class="psec-body"><div class="bt-grid" role="list"></div>
      <div class="bt-logo"><button type="button" class="btn sm" id="btLogoBtn">${icon('upload')}Brand from my logo</button><small>We pull your colours from it and set it as your on-stage logo</small><input type="file" id="btLogoFile" accept="image/*" hidden></div>
      <div class="bt-pal" id="btPal" hidden></div></div>`;
    kit.after(sec);
    const grid = $('.bt-grid', sec);
    for (const t of THEMES) {
      const c = themeCard(t);
      c.onclick = () => {
        if (!api.isHost()) return api.toast('Only the host can change the brand.', { err: true });
        const { id, name, ...brand } = t; void id;
        applyBrand({ ...brand, bgImage: '' });
        $$('.bt-card', grid).forEach((x) => { const on = x === c; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
        api.toast(`${name} theme applied. Fine-tune anything below.`);
      };
      grid.append(c);
    }
    $('#btLogoBtn').onclick = () => (api.isHost() ? $('#btLogoFile').click() : api.toast('Only the host can change the brand.', { err: true }));
    $('#btLogoFile').onchange = async (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      const ok = await api.brandImage('logo', f, { silent: true });
      if (ok === false) return;
      const cols = await paletteFrom(f).catch(() => []);
      const pal = $('#btPal'); pal.hidden = !cols.length;
      if (!cols.length) return api.toast('Logo set on stage. It has no strong colours, so pick an accent below.');
      replaceKids(pal, Object.assign(document.createElement('small'), { textContent: 'Colours from your logo — tap any to use as your accent:' }), ...cols.map((h, i) => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'bt-sw'; b.dataset.color = h;
          b.style.setProperty('--c', h); b.setAttribute('aria-label', 'Use ' + h); b.title = h;
          b.onclick = () => {
            if (!api.isHost()) return api.toast('Only the host can change the brand.', { err: true });
            applyBrand({ color: h });
            $$('.bt-sw', pal).forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
          };
          if (!i) { b.classList.add('on'); b.setAttribute('aria-pressed', 'true'); }
          return b;
        }));
      applyBrand({ color: cols[0] });
      api.toast('Logo set on stage and your accent now matches it.');
    };
  }

  // built-in music moods, above "Choose audio track"
  const music = $('#musicSec .psec-body');
  if (music && !$('#moodGrid')) {
    const box = document.createElement('div'); box.className = 'mood-wrap';
    box.innerHTML = `<div class="bt-head"><b>Built-in music</b><small>Made in your browser on the spot. Free to stream, no copyright strikes, ducks under speech.</small></div><div class="mood-grid" id="moodGrid"></div><div class="mood-or"><span>or use your own</span></div>`;
    music.prepend(box);
    for (const [id, m] of Object.entries(MOODS)) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'mood'; b.dataset.mood = id;
      b.innerHTML = `<span class="mood-eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span><b></b><small></small>`;
      $('b', b).textContent = m.name; $('small', b).textContent = `${m.sub} · ${m.bpm} bpm`;
      b.onclick = async () => {
        if (api.currentMusicName?.() === moodTrackName(id) && api.toggleMusic) {
          await api.toggleMusic();
          return;
        }
        b.classList.add('busy');
        try {
          const file = await renderMood(id);
          await api.playMusicFile(file);
        } catch (e) {
          api.toast('Couldn’t make that track: ' + (e.message || e), { err: true });
        } finally {
          b.classList.remove('busy');
        }
      };
      $('#moodGrid').append(b);
    }
  }

  // AI quick actions at the top of the AI panel
  const aiBody = $('.ai-body');
  if (aiBody && !$('#aiQuick')) {
    const q = document.createElement('details'); q.className = 'psec ai-quick host-only'; q.id = 'aiQuick'; q.dataset.sec = 'ai-quick'; q.open = true;
    q.innerHTML = '<summary><b>Manual studio tools</b><span class="hint">one place per task</span></summary><div class="psec-body"><p class="hint">One designer for logo, overlay, backdrop and cover. Other tools open their existing controls; general Dojo is unavailable.</p><div class="aq-grid"></div></div>';
    const acts = [
      ['sparkles', 'Artwork designer', () => api.designer('overlay'), 'artwork'],
      ['file-text', 'Show setup', () => api.openShowSetup(), 'show-setup'],
      ['bar-chart-2', 'Polls', () => api.openTab('show:polls'), 'polls'],
      ['presentation', 'Run of show', () => api.openRundown(), 'rundown'],
      ['message-square', 'Chat summary · unavailable', null, 'summary'],
    ];
    for (const [ic, label, fn, key] of acts) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'aq'; b.dataset.manualTool = key;
      b.innerHTML = `<span class="aq-ic">${icon(ic)}</span><span></span>`;
      $('span:last-child', b).textContent = label;
      if (fn) b.onclick = fn; else { b.disabled = true; b.title = 'Dojo chat summarization is not qualified.'; }
      $('.aq-grid', q).append(b);
    }
    aiBody.prepend(q);
  }
  smoothSections();
}

/** Run after other modules add sections (studio-tools, live-events): their sections get smooth folding, and each
    panel's "Find a setting" chips are rebuilt so they list every section, not just the ones in index.html. */
export function refreshSections() {
  smoothSections();
  for (const p of $$('.panel')) {
    const head = $('.panel-head.ph2', p);
    if (!head) continue;
    const old = $('.ph-tools', p);
    if (old && $('.ph-scroll-nav', old)) continue; // Panels with tab/filter nav keep their live nav intact
    const secs = getPanelJumpTargets(p);
    const expectedCount = secs.filter((s) => s.dataset.jump || $('summary b', s)?.textContent.trim()).length;
    if (!old && expectedCount === 0 && p.dataset.panel !== 'chat') continue;
    if (old && $$('.ph-chip', old).length === expectedCount) { syncFoldBtn(p); continue; }
    const q = $('.ph-tools input', p)?.value || '';
    old?.remove(); $('.ph-empty', p)?.remove();
    addFinder(p, secs);
    if (q) { const inp = $('.ph-tools input', p); if (inp) { inp.value = q; inp.dispatchEvent(new Event('input')); } }
    // Keep synergy strip pinned at the bottom of the panel body after rebuilds
    const syn = $('.panel-synergy', p);
    const body = $('.panel-body', p);
    if (syn && body) body.append(syn);
    else addSynergies(p);
  }
}
