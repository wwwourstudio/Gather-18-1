import { replaceKids } from './ui.js';

// Stream-type deck: distinct Shopper (3D Stage, Lookbook Carousel, Quick-Buy, Slide-Out Bag, Linked Q&A)
// and Gamer (Telemetry Scoreboard, Action Bar, 3-Card Command Deck, Odds Predictions, Queue) experiences.
export function createStreamDeck(app) {
  const {
    $, $$, code, W, store, toast, likeMsg, setAsk, money, renderPollCard, renderQueueCard, renderPartyMe,
    renderPlayExtras, renderHotspot, buyProductInline, checkoutBag, openBountyDock, submitQuestion
  } = app;

  const MODE_CFG = {
    shopping: { icon: 'i-shopping-bag', title: 'Shop the live drop' },
    gamer: { icon: 'i-gamepad-2', title: 'Play along' },
  };

  let themeListenerBound = false;
  let qaSubBound = false;
  let bagUiBound = false;
  let lookbookUiBound = false;
  let gamerUiBound = false;

  const AV_COLORS = ['#38bdf8', '#f472b6', '#a78bfa', '#34d399', '#fbbf24', '#fb7185', '#60a5fa'];
  const avColor = (name) => {
    let h = 0; const s = String(name || 'G');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return AV_COLORS[h % AV_COLORS.length];
  };
  const avInitials = (name) => {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    return !parts.length ? '★' : parts.length > 1 ? (parts[0][0] + parts[1][0]).toUpperCase() : parts[0].slice(0, 2).toUpperCase();
  };

  function renderInteractive(info) {
    renderPollCard(info);
    renderQueueCard(info);
    if (W.modeType === 'gamer') {
      renderPollCard(info, $('#wModePoll'));
      renderQueueCard(info, $('#wModeQueue'));
      renderPlayExtras(info);
    }
    renderHotspot(info);
  }

  function scrollToMode(focusSel) {
    const box = $('#wMode'); if (!box || box.hidden) return;
    box.classList.remove('min');
    $('#wModeMin')?.setAttribute('aria-expanded', 'true');
    box.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
    box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash');
    if (focusSel) setTimeout(() => $(focusSel)?.focus(), 350);
  }

  const buyWithCode = (sale) => () => {
    if (sale?.code) navigator.clipboard?.writeText(sale.code).then(() => toast(`Code ${sale.code} copied. Paste it at checkout.`)).catch(() => {});
  };

  function skuThumb(p) {
    const im = document.createElement(p.img ? 'img' : 'div');
    if (p.img) { im.src = p.img; im.alt = ''; im.loading = 'lazy'; } else { im.className = 'ph'; im.textContent = '🛍'; }
    return im;
  }

  const parsePrice = (str) => { const m = String(str || '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)/); return m ? Number(m[1]) : NaN; };
  const priceSym = (str) => (String(str || '').match(/^[^\d\s]+/) || ['$'])[0];
  const fmtPrice = (n, like) => `${priceSym(like)}${n % 1 ? n.toFixed(2) : n}`;

  function salePriceOf(p, sale) {
    if (!sale || sale.id !== p.id || !sale.pct) return null;
    const n = parsePrice(p.price);
    return Number.isFinite(n) ? fmtPrice(Math.round(n * (100 - sale.pct)) / 100, p.price) : null;
  }

  const bagKey = () => 'bag:' + code;
  const getBag = () => { const b = store.get(bagKey(), []); return Array.isArray(b) ? b : []; };
  function setBag(b) {
    store.set(bagKey(), b);
    renderShopDrop(W.info, true);
    renderLookbook(W.info, true);
    renderBagDrawer();
  }

  const savedKey = () => 'saved:' + code;
  const getSaved = () => new Set(store.get(savedKey(), []));
  function toggleSaved(itemId) {
    const s = getSaved();
    if (s.has(itemId)) s.delete(itemId); else s.add(itemId);
    store.set(savedKey(), [...s]);
    renderLookbook(W.info, true);
  }

  function addToBag(p, openDrawer = false) {
    const b = getBag(), it = b.find((x) => x.id === p.id);
    if (it) it.qty = Math.min(9, it.qty + 1); else b.push({ id: p.id, qty: 1 });
    W.addedId = p.id;
    setTimeout(() => {
      if (W.addedId === p.id) {
        W.addedId = null;
        renderShopDrop(W.info, true);
        renderLookbook(W.info, true);
      }
    }, 1400);
    setBag(b);
    if (openDrawer) openBagDrawer(true);
    else toast(`Added ${p.title} to bag`);
  }

  function buyLink(p, sale, label, cls) {
    const a = document.createElement('a'); a.className = cls; a.href = p.url || '#';
    if (p.url) { a.target = '_blank'; a.rel = 'noopener'; }
    a.textContent = label;
    a.setAttribute('aria-label', `${label}: ${p.title} (opens the store)`);
    a.onclick = (e) => {
      if (!p.url) { e.preventDefault(); buyProductInline(p, sale?.id === p.id ? sale : null); return; }
      buyWithCode(sale?.id === p.id ? sale : null)();
    };
    return a;
  }

  function priceEl(p, sale, cls) {
    const box = document.createElement('span'); box.className = cls;
    const now = salePriceOf(p, sale);
    box.append(Object.assign(document.createElement('b'), { className: 'num', textContent: now || money(p.price) || '—' }));
    if (now) box.append(Object.assign(document.createElement('s'), { className: 'num', textContent: money(p.price) }));
    return box;
  }

  function activeShopItem(info) {
    const sh = info?.shop || {}, items = sh.items || [];
    if (!items.length) return null;
    if (W.dropId && items.some((p) => p.id === W.dropId)) return items.find((p) => p.id === W.dropId);
    return items.find((p) => p.id === sh.pinned) || items.find((p) => p.id === sh.sale?.id) || items[0];
  }

  function syncBagButtons(info) {
    const items = info?.shop?.items || [];
    const bag = getBag().filter((x) => items.some((p) => p.id === x.id));
    const count = bag.reduce((n, x) => n + x.qty, 0);
    const hasShop = W.modeType === 'shopping' && items.length > 0;
    if ($('#wBagBtn')) { $('#wBagBtn').hidden = !items.length; $('#wBagBtnTxt').textContent = `Bag (${count})`; }
    if ($('#wTopBagBtn')) { $('#wTopBagBtn').hidden = !hasShop; $('#wTopBagTxt').textContent = `Bag (${count})`; }
    if ($('#wLookbookBagTxt')) $('#wLookbookBagTxt').textContent = `Bag (${count})`;
    if ($('#wLookbookBagBtn')) $('#wLookbookBagBtn').hidden = !hasShop;
  }

  // ---------------------------------------------------------------- Live 3D Product Sync & Stage Lifecycle
  function build3dSyncPayload(info, drop) {
    const sc = info?.showcase3d && typeof info.showcase3d === 'object' ? info.showcase3d : {};
    const dropKind = typeof drop?.model3d === 'object' ? drop.model3d?.preset : drop?.model3d;
    const modelKind = (dropKind && dropKind !== 'auto')
      ? dropKind
      : (sc.itemId && drop?.id === sc.itemId && sc.preset)
        ? sc.preset
        : (drop ? null : sc.preset);
    return {
      model: modelKind || undefined,
      title: drop?.title || '',
      finish: sc.finish || info?.showcase3dFinish || 'obsidian',
      camPreset: sc.camPreset || '3/4',
      exploded: !!sc.exploded,
      autoSpin: sc.autoSpin !== false,
      highlightPart: sc.highlightPart || '',
    };
  }

  function handle3dCtrl(msg) {
    if (!msg || typeof msg !== 'object') return;
    W.host3dState = { ...(W.host3dState || {}), ...msg };
    if (W.shop3d) {
      W.shop3d.applySync(msg);
    } else if (msg.active && W.modeType === 'shopping') {
      W.show3d = true;
      renderShopDrop(W.info, true);
    }
  }

  function dispose3dStage() {
    if (W.shop3d) { try { W.shop3d.dispose(); } catch {} W.shop3d = null; }
    if (W.shop3dEl?.parentNode) W.shop3dEl.remove();
    W.shop3dEl = null;
    W.shop3dDropId = null;
  }

  function ensure3dStageHost(drop, info) {
    if (!themeListenerBound) {
      themeListenerBound = true;
      window.addEventListener('gather:theme', (ev) => {
        W.shop3d?.setTheme?.(ev.detail || document.documentElement.getAttribute('data-theme'));
      });
    }
    const payload = build3dSyncPayload(info, drop);
    W.host3dState = { ...(W.host3dState || {}), ...payload };

    if (W.shop3dEl && W.shop3d && W.shop3dDropId === drop.id) {
      W.shop3d.applySync(payload);
      return W.shop3dEl;
    }

    dispose3dStage();
    const stage3d = document.createElement('div');
    stage3d.className = 'wv-3d-stage';
    stage3d.id = 'wShop3dWrap';
    W.shop3dEl = stage3d;
    W.shop3dDropId = drop.id;
    W.viewerOrbited = false;

    queueMicrotask(async () => {
      if (!stage3d.isConnected || W.shop3dEl !== stage3d) return;
      try {
        const mod = await import('./shop3d.js');
        if (!stage3d.isConnected || W.shop3dEl !== stage3d) return;
        const kind = payload.model || mod.guessModelKind(drop.title);
        W.shop3d = mod.createProductStage(stage3d, {
          model: kind,
          title: drop.title,
          finish: payload.finish,
          onViewerOrbit(orbited) {
            W.viewerOrbited = !!orbited;
            const sb = $('#w3dSyncHost');
            if (sb) sb.hidden = !W.viewerOrbited;
          },
          onPartSelect(part) {
            const lbl = $('#w3dLblTxt');
            if (lbl) lbl.textContent = part?.name ? `Inspecting · ${part.name}` : 'Live 3D Stage';
          },
        });
        W.shop3d?.setTheme?.(document.documentElement.getAttribute('data-theme') || 'dark');
        W.shop3d?.applySync?.({ ...payload, model: kind });
      } catch {}
    });

    return stage3d;
  }

  // ---------------------------------------------------------------- Shopper: Featured Drop + 3D Stage (Above Chat)
  function renderShopDrop(info, force) {
    if (W.modeType !== 'shopping') return;
    const sh = info?.shop || {}, items = sh.items || [];
    const sale = sh.sale && sh.sale.until > Date.now() ? sh.sale : null;
    syncBagButtons(info);

    const drop = activeShopItem(info);
    W.activeItem = drop;
    if ($('#wModeSub')) $('#wModeSub').textContent = items.length ? `Live on ${sh.store || 'the seller’s store'}` : 'Products appear here as the host adds them';

    const body = $('#wModeBody');
    const tabs = $('#wModeTabs');
    if (tabs) tabs.hidden = true; // Lookbook Carousel & Product Q&A tab live cleanly in dedicated areas without shrinking chat

    if (!items.length || !drop) {
      dispose3dStage();
      replaceKids(body, Object.assign(document.createElement('p'), { className: 'wv-mode-empty', textContent: 'Nothing in the drop yet. Featured products and live 3D inspection appear right here.' }));
      return;
    }

    if (typeof W.show3d !== 'boolean') {
      W.show3d = !!(info?.showcase3d?.active || sh.showcase3d !== false);
    }

    const stockLeft = typeof drop.stock === 'number' && drop.stock > 0 ? Math.max(0, drop.stock - (drop.sold || 0)) : null;
    const stockPct = stockLeft !== null && drop.stock > 0 ? Math.max(4, Math.min(100, Math.round((stockLeft / drop.stock) * 100))) : 0;
    const dropUntil = (sale?.id === drop.id ? sale.until : 0) || (sh.dropUntil > Date.now() ? sh.dropUntil : 0);

    const key = JSON.stringify([drop.id, sh.pinned, sale, sh.dropUntil, items.map((x) => [x.id, x.stock, x.sold]), W.show3d, W.addedId === drop.id, info?.showcase3d]);
    if (!force && body.dataset.k === key) return;
    body.dataset.k = key;

    // Detach live 3D element safely before replaceKids so WebGL context stays intact!
    if (W.shop3dEl?.parentElement === body || body.contains(W.shop3dEl)) {
      W.shop3dEl.remove();
    }
    if (!W.show3d) dispose3dStage();

    const out = [];

    // Flash sale / Live drop countdown banner
    if ((sale && sale.id === drop.id) || dropUntil > Date.now()) {
      const bar = document.createElement('div'); bar.className = 'wv-drop-sale';
      const lbl = sale && sale.id === drop.id
        ? `⚡ Flash sale${sale.pct ? ' · ' + sale.pct + '% off' : ''}`
        : '⏱ Limited Drop Window';
      bar.append(Object.assign(document.createElement('span'), { textContent: lbl }));
      if (dropUntil > Date.now()) {
        const cd = document.createElement('span'); cd.className = 'num'; cd.dataset.until = dropUntil;
        bar.append(cd);
      }
      out.push(bar);
    }

    // Featured drop summary card
    const row = document.createElement('div'); row.className = 'wv-drop';
    const t = document.createElement('div'); t.className = 'wv-drop-t';
    t.append(
      Object.assign(document.createElement('h3'), { textContent: drop.title }),
      Object.assign(document.createElement('p'), { textContent: drop.id === sh.pinned ? 'Featured live right now' : `From ${sh.store || 'the seller’s store'}` }),
      priceEl(drop, sale, 'wv-drop-price')
    );
    if (stockLeft !== null) {
      t.append(Object.assign(document.createElement('span'), {
        className: 'wv-stock-pill' + (stockLeft <= 5 ? ' low' : ''),
        textContent: stockLeft === 0 ? 'Sold out' : `${stockLeft} left!`,
      }));
    }
    row.append(skuThumb(drop), t);
    out.push(row);

    // Stock remaining progress meter
    if (stockLeft !== null) {
      const sBar = document.createElement('div'); sBar.className = 'wv-drop-stock';
      sBar.innerHTML = `<span class="wv-drop-stock-bar"><i style="width:${stockPct}%"></i></span><b>${stockLeft} / ${drop.stock} in stock</b>`;
      out.push(sBar);
    }

    if (sale?.id === drop.id && sale.code) {
      const c = document.createElement('button'); c.type = 'button'; c.className = 'wv-sku-code';
      c.innerHTML = 'Use code <code></code> at checkout · tap to copy';
      c.querySelector('code').textContent = sale.code;
      c.onclick = buyWithCode(sale);
      out.push(c);
    }

    // Live 3D Showcase Bar + Connected Three.js Viewport
    const wrap3d = document.createElement('div'); wrap3d.className = 'wv-3d-wrap';
    const bar3d = document.createElement('div'); bar3d.className = 'wv-3d-bar';
    const lbl3d = document.createElement('span'); lbl3d.className = 'wv-3d-lbl'; lbl3d.id = 'w3dLblTxt';
    lbl3d.textContent = 'Live 3D Stage';

    const r3d = document.createElement('div'); r3d.style.display = 'inline-flex'; r3d.style.gap = '6px'; r3d.style.alignItems = 'center';
    const syncBtn = document.createElement('button');
    syncBtn.type = 'button'; syncBtn.className = 'wv-3d-sync'; syncBtn.id = 'w3dSyncHost';
    syncBtn.hidden = !(W.show3d && W.viewerOrbited);
    syncBtn.textContent = 'Sync with Host';
    syncBtn.onclick = () => {
      W.viewerOrbited = false;
      syncBtn.hidden = true;
      W.shop3d?.applySync?.({ ...(W.host3dState || {}), forceSync: true });
    };

    const toggle3d = document.createElement('button');
    toggle3d.type = 'button'; toggle3d.className = 'btn sm wv-3d-toggle' + (W.show3d ? ' on' : ''); toggle3d.id = 'wShop3dBtn';
    toggle3d.setAttribute('aria-pressed', String(!!W.show3d));
    toggle3d.innerHTML = '<svg class="i sm" aria-hidden="true"><use href="/icons.svg#i-box"/></svg><span></span>';
    toggle3d.querySelector('span').textContent = W.show3d ? 'Hide 3D' : 'Inspect 3D';
    toggle3d.onclick = () => {
      W.show3d = !W.show3d;
      if (!W.show3d) dispose3dStage();
      renderShopDrop(W.info, true);
    };

    r3d.append(syncBtn, toggle3d);
    bar3d.append(lbl3d, r3d);
    wrap3d.append(bar3d);
    if (W.show3d) wrap3d.append(ensure3dStageHost(drop, info));
    out.push(wrap3d);

    // Quick-buy CTA + Add to bag
    const acts = document.createElement('div'); acts.className = 'wv-drop-acts';
    const buyBtn = document.createElement('button');
    buyBtn.type = 'button'; buyBtn.className = 'btn primary wv-drop-buy';
    buyBtn.disabled = stockLeft === 0;
    buyBtn.textContent = stockLeft === 0 ? 'Sold out' : `Quick Buy · ${salePriceOf(drop, sale) || money(drop.price)}`;
    buyBtn.onclick = () => buyProductInline(drop, sale?.id === drop.id ? sale : null);

    const add = document.createElement('button');
    add.type = 'button'; add.className = 'btn wv-drop-add';
    add.textContent = W.addedId === drop.id ? 'Added ✓' : 'Add to bag';
    add.onclick = () => addToBag(drop, false);
    acts.append(buyBtn, add);
    out.push(acts);

    // Quick SKU switcher chips
    if (items.length > 1) {
      const sw = document.createElement('div'); sw.className = 'wv-drop-switch';
      replaceKids(sw, ...items.slice(0, 4).map((p) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'wv-drop-chip' + (p.id === drop.id ? ' on' : '');
        b.setAttribute('aria-pressed', String(p.id === drop.id)); b.setAttribute('aria-label', `Show ${p.title}`);
        const tx = document.createElement('span');
        tx.append(Object.assign(document.createElement('b'), { textContent: p.title }), Object.assign(document.createElement('small'), { className: 'num', textContent: salePriceOf(p, sale) || money(p.price) }));
        b.append(skuThumb(p), tx);
        b.onclick = () => {
          W.dropId = p.id;
          renderShopDrop(W.info, true);
          renderLookbook(W.info, true);
          renderShopQa(W.info, true);
        };
        return b;
      }));
      if (items.length > 4) {
        const more = document.createElement('button'); more.type = 'button'; more.className = 'wv-drop-more';
        more.textContent = `Browse all ${items.length} in Lookbook below`;
        more.onclick = () => $('#wShopLookbookShelf')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        sw.append(more);
      }
      out.push(sw);
    }

    replaceKids(body, ...out);
  }

  // ---------------------------------------------------------------- Shopper: Horizontal Product Lookbook Carousel
  function bindLookbookUi() {
    if (lookbookUiBound) return;
    lookbookUiBound = true;
    $('#wLookbookPrev')?.addEventListener('click', () => $('#wLookbookTrack')?.scrollBy({ left: -270, behavior: 'smooth' }));
    $('#wLookbookNext')?.addEventListener('click', () => $('#wLookbookTrack')?.scrollBy({ left: 270, behavior: 'smooth' }));
    $('#wLookbookBagBtn')?.addEventListener('click', () => openBagDrawer(true));
  }

  function renderLookbook(info, force) {
    bindLookbookUi();
    const shelf = $('#wShopLookbookShelf'), track = $('#wLookbookTrack');
    if (!shelf || !track) return;
    const sh = info?.shop || {}, items = sh.items || [];
    const show = W.modeType === 'shopping' && items.length > 0;
    shelf.hidden = !show;
    if (!show) return;

    const sale = sh.sale && sh.sale.until > Date.now() ? sh.sale : null;
    const saved = getSaved();
    const active = activeShopItem(info);
    syncBagButtons(info);
    if ($('#wLookbookCount')) $('#wLookbookCount').textContent = `${items.length} item${items.length === 1 ? '' : 's'}`;

    const key = JSON.stringify([items, sh.pinned, sale, active?.id, [...saved], W.addedId]);
    if (!force && track.dataset.k === key) return;
    track.dataset.k = key;

    replaceKids(track, ...items.map((p) => {
      const isSale = sale?.id === p.id;
      const isPinned = p.id === sh.pinned;
      const left = typeof p.stock === 'number' && p.stock > 0 ? Math.max(0, p.stock - (p.sold || 0)) : null;

      const li = document.createElement('li');
      li.className = 'wv-lb-card' + (isPinned ? ' is-pinned' : '') + (isSale ? ' is-sale' : '') + (active?.id === p.id ? ' is-active' : '');

      const media = document.createElement('div'); media.className = 'wv-lb-media';
      media.append(skuThumb(p));
      if (isSale || isPinned) {
        media.append(Object.assign(document.createElement('span'), {
          className: 'wv-lb-badge',
          textContent: isSale ? `-${sale.pct || 10}% Flash` : 'Featured',
        }));
      }
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'wv-lb-save' + (saved.has(p.id) ? ' is-on' : '');
      saveBtn.setAttribute('aria-pressed', String(saved.has(p.id)));
      saveBtn.setAttribute('aria-label', saved.has(p.id) ? `Remove ${p.title} from wishlist` : `Save ${p.title}`);
      saveBtn.innerHTML = saved.has(p.id) ? '♥' : '♡';
      saveBtn.onclick = () => toggleSaved(p.id);
      media.append(saveBtn);

      const inf = document.createElement('div'); inf.className = 'wv-lb-info';
      inf.append(Object.assign(document.createElement('b'), { textContent: p.title }));
      const priceRow = document.createElement('div'); priceRow.className = 'wv-lb-price';
      const now = salePriceOf(p, sale);
      priceRow.append(Object.assign(document.createElement('strong'), { textContent: now || money(p.price) || '—' }));
      if (now) priceRow.append(Object.assign(document.createElement('s'), { textContent: money(p.price) }));
      inf.append(priceRow);
      if (left !== null) {
        inf.append(Object.assign(document.createElement('span'), {
          className: 'wv-lb-stock' + (left <= 5 ? ' low' : ''),
          textContent: left === 0 ? 'Sold out' : `${left} left`,
        }));
      }

      const btns = document.createElement('div'); btns.className = 'wv-lb-btns';
      const inspect = document.createElement('button'); inspect.type = 'button'; inspect.className = 'btn sm';
      inspect.textContent = 'Inspect 3D';
      inspect.onclick = () => {
        W.dropId = p.id; W.show3d = true;
        renderShopDrop(W.info, true);
        renderLookbook(W.info, true);
        renderShopQa(W.info, true);
        $('#wShop3dWrap')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      };
      const add = document.createElement('button'); add.type = 'button'; add.className = 'btn sm';
      add.textContent = W.addedId === p.id ? 'Added ✓' : '+ Bag';
      add.onclick = () => addToBag(p, false);
      const buy = document.createElement('button'); buy.type = 'button'; buy.className = 'btn sm primary wv-lb-buy';
      buy.disabled = left === 0;
      buy.textContent = left === 0 ? 'Sold out' : 'Quick Buy';
      buy.onclick = () => buyProductInline(p, isSale ? sale : null);
      btns.append(inspect, add, buy);

      li.append(media, inf, btns);
      return li;
    }));
  }

  // ---------------------------------------------------------------- Shopper: Slide-Out Shopping Bag Drawer
  function bindBagUi() {
    if (bagUiBound) return;
    bagUiBound = true;
    $('#wTopBagBtn')?.addEventListener('click', () => openBagDrawer(true));
    $('#wBagBtn')?.addEventListener('click', () => openBagDrawer(true));
    $('#wBagClose')?.addEventListener('click', () => openBagDrawer(false));
    $('#wBagBack')?.addEventListener('click', () => openBagDrawer(false));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('#wBagDrawer') && !$('#wBagDrawer').hidden) openBagDrawer(false);
    });
  }

  function openBagDrawer(open) {
    bindBagUi();
    const wrap = $('#wBagDrawer');
    if (!wrap) return;
    wrap.hidden = !open;
    if (open) {
      renderBagDrawer();
      $('#wBagClose')?.focus();
    }
  }

  function renderBagDrawer() {
    bindBagUi();
    const body = $('#wBagDrawerBody');
    const info = W.info;
    if (!body || !info) return;
    const sh = info.shop || {}, items = sh.items || [];
    const sale = sh.sale && sh.sale.until > Date.now() ? sh.sale : null;
    const bag = getBag().filter((x) => items.some((p) => p.id === x.id));
    const count = bag.reduce((n, x) => n + x.qty, 0);
    syncBagButtons(info);

    if (!bag.length) {
      replaceKids(body, Object.assign(document.createElement('p'), { className: 'wv-mode-empty', textContent: 'Your bag is empty. Add items from the featured drop or Lookbook below to check out.' }));
      return;
    }

    const out = [];
    const ul = document.createElement('ul'); ul.className = 'wv-bag';
    const cardBag = !!info.watch?.shopCard;
    let rawSubtotal = 0, subtotalAfterItemSale = 0, sym = '$', known = true;

    // Best single non-stacking discount matching lib/watch.js wcartbuy
    const now = Date.now();
    const activeCoupons = (Array.isArray(sh.coupons) ? sh.coupons : []).filter((c) => c.active !== false && (!c.until || c.until > now));
    const enteredRaw = String(W.bagCoupon ?? store.get('bagCoupon', '') ?? '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20);
    const manualCoupon = enteredRaw ? activeCoupons.find((c) => c.code === enteredRaw) : null;
    const eligibleManual = manualCoupon && count >= (manualCoupon.minItems || 1) ? manualCoupon : null;
    const bestEligibleCoupon = activeCoupons
      .filter((c) => count >= (c.minItems || 1))
      .sort((a, b) => (Number(b.pct) || 0) - (Number(a.pct) || 0))[0] || null;
    const chosenCoupon = eligibleManual && (Number(eligibleManual.pct) || 0) >= (Number(bestEligibleCoupon?.pct) || 0)
      ? eligibleManual
      : bestEligibleCoupon;
    const bundleEligible = sh.bundle?.active && count >= (sh.bundle.minQty || 2) ? sh.bundle : null;
    const couponPct = chosenCoupon ? Number(chosenCoupon.pct) || 0 : 0;
    const bundlePct = bundleEligible ? Number(bundleEligible.pct) || 0 : 0;
    const orderPct = Math.max(couponPct, bundlePct);
    const appliedPromo = orderPct > 0
      ? (couponPct >= bundlePct && chosenCoupon
        ? { kind: 'coupon', code: chosenCoupon.code, pct: couponPct, auto: !eligibleManual }
        : { kind: 'bundle', label: bundleEligible.label || 'Bundle & save', pct: bundlePct, auto: true })
      : null;

    let finalTotal = 0;
    replaceKids(ul, ...bag.map((x) => {
      const p = items.find((q) => q.id === x.id);
      const baseUnit = parsePrice(p.price);
      const itemPct = sale && sale.id === p.id ? Number(sale.pct) || 0 : 0;
      const effPct = Math.max(itemPct, orderPct);
      if (Number.isFinite(baseUnit)) {
        rawSubtotal += baseUnit * x.qty;
        const saleUnit = parsePrice(salePriceOf(p, sale) || p.price);
        subtotalAfterItemSale += (Number.isFinite(saleUnit) ? saleUnit : baseUnit) * x.qty;
        const discountedUnit = Math.max(0.5, Math.round(baseUnit * (1 - effPct / 100) * 100) / 100);
        finalTotal += (cardBag || effPct > 0 ? discountedUnit : baseUnit) * x.qty;
        sym = priceSym(p.price);
      } else known = false;
      const li = document.createElement('li');
      const tx = document.createElement('div'); tx.className = 'wv-bag-t';
      const stockVal = p.stock != null && p.stock !== '' ? Math.max(0, Math.round(Number(p.stock) || 0)) : null;
      tx.append(Object.assign(document.createElement('b'), { textContent: p.title }), priceEl(p, sale, 'wv-look-price'));
      if (stockVal != null && stockVal <= 5) {
        const sb = document.createElement('span');
        sb.className = 'wv-bag-stock' + (stockVal === 0 ? ' out' : '');
        sb.textContent = stockVal === 0 ? 'Sold out' : `Only ${stockVal} left!`;
        tx.append(sb);
      }
      const q = document.createElement('div'); q.className = 'wv-qty';
      const minus = document.createElement('button'); minus.type = 'button'; minus.textContent = '−'; minus.setAttribute('aria-label', `One fewer ${p.title}`);
      minus.onclick = () => { const b = getBag(); const it = b.find((y) => y.id === p.id); if (it) { it.qty -= 1; setBag(b.filter((y) => y.qty > 0)); } };
      const maxQty = stockVal != null ? Math.max(1, Math.min(9, stockVal)) : 9;
      const plus = document.createElement('button'); plus.type = 'button'; plus.textContent = '+'; plus.setAttribute('aria-label', `One more ${p.title}`);
      if (stockVal != null && x.qty >= stockVal) plus.disabled = true;
      plus.onclick = () => {
        const b = getBag();
        const it = b.find((y) => y.id === p.id);
        if (it) {
          if (stockVal != null && it.qty >= stockVal) return toast(`Only ${stockVal} left in stock.`, true);
          it.qty = Math.min(maxQty, it.qty + 1);
          setBag(b);
        }
      };
      q.append(minus, Object.assign(document.createElement('span'), { className: 'num', textContent: String(x.qty) }), plus);
      li.append(skuThumb(p), tx, q, ...(cardBag ? [] : [buyLink(p, sale, 'Checkout', 'btn sm primary')]));
      return li;
    }));
    out.push(ul);

    // One-click upsell: suggest 1 in-stock product not yet in bag (preferring one that unlocks bundle/coupon threshold)
    const inBagIds = new Set(bag.map((x) => x.id));
    const upsellCand = items.find((p) => !inBagIds.has(p.id) && (p.stock == null || p.stock === '' || Number(p.stock) > 0));
    if (upsellCand) {
      const up = document.createElement('div');
      up.className = 'wv-bag-upsell';
      up.id = 'wBagUpsell';
      const upTxt = document.createElement('div');
      upTxt.className = 'grow';
      const needBundle = sh.bundle?.active && count < (sh.bundle.minQty || 2);
      const kicker = document.createElement('span');
      kicker.className = 'wv-bag-upsell-k';
      kicker.textContent = needBundle ? `Unlock ${sh.bundle.pct}% off bundle` : 'Pair it with';
      const uTitle = document.createElement('b');
      uTitle.textContent = upsellCand.title;
      const uPrice = document.createElement('small');
      uPrice.textContent = upsellCand.price || '';
      upTxt.append(kicker, uTitle, uPrice);
      const addUp = document.createElement('button');
      addUp.type = 'button';
      addUp.className = 'btn sm primary';
      addUp.id = 'wBagUpsellAdd';
      addUp.textContent = 'Add';
      addUp.onclick = () => {
        const b = getBag();
        const existing = b.find((y) => y.id === upsellCand.id);
        if (existing) existing.qty = Math.min(9, existing.qty + 1);
        else b.push({ id: upsellCand.id, qty: 1 });
        setBag(b);
        toast(`Added ${upsellCand.title} to your bag.`);
      };
      up.append(skuThumb(upsellCand), upTxt, addUp);
      out.push(up);
    }

    // Coupon input + auto-best-deal status
    if (activeCoupons.length || sh.bundle?.active || enteredRaw) {
      const cpBox = document.createElement('div');
      cpBox.className = 'wv-bag-coupon';
      const row = document.createElement('div');
      row.className = 'wv-bag-coupon-row';
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.id = 'wBagCouponIn';
      inp.className = 'input sm';
      inp.maxLength = 20;
      inp.placeholder = 'Coupon code';
      inp.setAttribute('aria-label', 'Coupon code');
      inp.value = enteredRaw;
      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.id = 'wBagCouponApply';
      applyBtn.className = 'btn sm';
      applyBtn.textContent = 'Apply';
      const submitCoupon = () => {
        const nextCode = inp.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20);
        W.bagCoupon = nextCode;
        store.set('bagCoupon', nextCode);
        if (nextCode) {
          const hit = activeCoupons.find((c) => c.code === nextCode);
          if (!hit) toast(`Code ${nextCode} isn’t active right now.`, true);
          else if (count < (hit.minItems || 1)) toast(`Add ${hit.minItems - count} more item${hit.minItems - count === 1 ? '' : 's'} to use ${nextCode}.`, true);
          else toast(`Best deal check updated with ${nextCode}.`);
        }
        renderBagDrawer();
      };
      applyBtn.onclick = submitCoupon;
      inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); submitCoupon(); } };
      row.append(inp, applyBtn);
      if (enteredRaw) {
        const clrCp = document.createElement('button');
        clrCp.type = 'button';
        clrCp.className = 'btn sm ghost';
        clrCp.id = 'wBagCouponClear';
        clrCp.textContent = 'Clear';
        clrCp.onclick = () => { W.bagCoupon = ''; store.set('bagCoupon', ''); renderBagDrawer(); };
        row.append(clrCp);
      }
      cpBox.append(row);

      const hint = document.createElement('div');
      hint.className = 'wv-bag-promo-hint';
      hint.id = 'wBagPromoHint';
      hint.setAttribute('aria-live', 'polite');
      if (appliedPromo) {
        hint.classList.add('on');
        hint.textContent = appliedPromo.kind === 'coupon'
          ? `${appliedPromo.auto ? 'Best deal auto-applied' : 'Coupon applied'}: ${appliedPromo.code} (${appliedPromo.pct}% off)`
          : `Best deal auto-applied: ${appliedPromo.label} (${appliedPromo.pct}% off)`;
      } else if (manualCoupon && count < (manualCoupon.minItems || 1)) {
        hint.textContent = `Add ${(manualCoupon.minItems || 1) - count} more item to unlock ${manualCoupon.code} (${manualCoupon.pct}% off).`;
      } else if (enteredRaw && !manualCoupon) {
        hint.classList.add('err');
        hint.textContent = `Coupon “${enteredRaw}” is invalid or expired.`;
      } else if (sh.bundle?.active && count < (sh.bundle.minQty || 2)) {
        const need = (sh.bundle.minQty || 2) - count;
        hint.textContent = `Add ${need} more item${need === 1 ? '' : 's'} to unlock ${sh.bundle.pct}% off bundle deal.`;
      }
      if (hint.textContent) cpBox.append(hint);
      out.push(cpBox);
    }

    const totalRounded = Math.round(finalTotal * 100) / 100;
    const rawRounded = Math.round(rawSubtotal * 100) / 100;
    const savings = Math.max(0, Math.round((rawRounded - totalRounded) * 100) / 100);
    if (known && savings > 0) {
      const subRow = document.createElement('div'); subRow.className = 'wv-bag-subrow';
      subRow.append(Object.assign(document.createElement('span'), { textContent: 'Subtotal' }), Object.assign(document.createElement('span'), { className: 'num', textContent: fmtPrice(rawRounded, sym) }));
      const saveRow = document.createElement('div'); saveRow.className = 'wv-bag-subrow save';
      saveRow.append(Object.assign(document.createElement('span'), { textContent: appliedPromo ? (appliedPromo.kind === 'coupon' ? `Savings (${appliedPromo.code})` : `Savings (${appliedPromo.label})`) : 'Flash sale savings' }), Object.assign(document.createElement('span'), { className: 'num', textContent: `−${fmtPrice(savings, sym)}` }));
      out.push(subRow, saveRow);
    }

    const sum = document.createElement('div'); sum.className = 'wv-bag-sum';
    sum.append(
      Object.assign(document.createElement('span'), { textContent: `${count} item${count === 1 ? '' : 's'}` }),
      Object.assign(document.createElement('b'), { className: 'num', id: 'wBagTotal', textContent: known ? fmtPrice(totalRounded, sym) : '' })
    );
    out.push(sum);

    const passCode = appliedPromo?.kind === 'coupon' ? appliedPromo.code : '';
    const hasSoldOut = bag.some((x) => {
      const p = items.find((q) => q.id === x.id);
      return p && p.stock != null && p.stock !== '' && Number(p.stock) === 0;
    });
    if (cardBag) {
      const pay = document.createElement('button'); pay.type = 'button'; pay.className = 'btn primary block wv-bag-pay'; pay.id = 'wBagPay';
      pay.disabled = hasSoldOut;
      pay.textContent = hasSoldOut ? 'Remove sold-out item to checkout' : known ? `Pay ${fmtPrice(totalRounded, sym)} · Express Checkout` : 'Pay for the bag';
      pay.onclick = () => { openBagDrawer(false); checkoutBag(bag, totalRounded, () => { setBag([]); W.bagCoupon = ''; store.set('bagCoupon', ''); }, passCode); };
      out.push(pay, Object.assign(document.createElement('p'), { className: 'wv-bag-note', textContent: 'Card, Apple Pay or Google Pay right here. Best eligible discount is enforced at checkout.' }));
    } else {
      out.push(Object.assign(document.createElement('p'), { className: 'wv-bag-note', textContent: `Checkout opens ${sh.store || 'the seller’s store'}${passCode ? ` with code ${passCode}` : sale?.code ? ` with code ${sale.code} copied` : ''}.` }));
    }

    const clr = document.createElement('button'); clr.type = 'button'; clr.className = 'btn sm ghost'; clr.textContent = 'Clear bag';
    clr.onclick = () => setBag([]);
    out.push(clr);
    replaceKids(body, ...out);
  }

  // ---------------------------------------------------------------- Shopper: Linked Product Q&A Tab
  function setShopChatSub(sub) {
    W.shopChatSub = sub === 'qa' ? 'qa' : 'chat';
    const isQa = W.modeType === 'shopping' && W.shopChatSub === 'qa' && W.tab === 'chat';
    $('#wSubTabChat')?.classList.toggle('is-on', !isQa);
    $('#wSubTabQa')?.classList.toggle('is-on', isQa);
    $('#wSubTabChat')?.setAttribute('aria-selected', String(!isQa));
    $('#wSubTabQa')?.setAttribute('aria-selected', String(isQa));
    if ($('#wMsgs')) $('#wMsgs').hidden = isQa;
    if ($('#wShopQaPane')) $('#wShopQaPane').hidden = !isQa;
    if (isQa) renderShopQa(W.info, true);
  }

  function bindShopQaSub() {
    if (qaSubBound) return;
    qaSubBound = true;
    $('#wSubTabChat')?.addEventListener('click', () => setShopChatSub('chat'));
    $('#wSubTabQa')?.addEventListener('click', () => setShopChatSub('qa'));
  }

  function findHostAnswer(q, msgs) {
    const qIdx = msgs.findIndex((m) => m.id === q.id);
    if (qIdx < 0) return null;
    const escaped = String(q.name || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const atRe = escaped ? new RegExp('@' + escaped + '\\b', 'i') : null;
    for (let i = qIdx + 1; i < msgs.length; i++) {
      const m = msgs[i];
      if (!m || (!m.host && !m.ai)) continue;
      if (m.re?.n && q.name && m.re.n.toLowerCase() === q.name.toLowerCase()) return m;
      if (atRe && atRe.test(m.text || '')) return m;
    }
    return null;
  }

  function renderShopQa(info, force) {
    bindShopQaSub();
    const subWrap = $('#wShopChatSub');
    const pane = $('#wShopQaPane');
    const isShop = W.modeType === 'shopping';
    if (subWrap) subWrap.hidden = !isShop;
    if (!isShop) {
      if (pane) pane.hidden = true;
      if ($('#wMsgs')) $('#wMsgs').hidden = false;
      return;
    }

    const msgs = W.recentChat || [];
    const qsAll = msgs.filter((m) => m.q && m.text).map((q) => ({ q, ans: findHostAnswer(q, msgs) }));
    const cnt = $('#wQaSubCnt');
    if (cnt) { cnt.hidden = !qsAll.length; cnt.textContent = String(qsAll.length); }

    if (!pane || pane.hidden) return;
    const drop = activeShopItem(info);
    const filter = W.qaFilter || 'all';
    const filtered = qsAll.filter((x) => (filter === 'open' ? !x.ans : filter === 'answered' ? !!x.ans : true))
      .sort((a, b) => (b.q.likes || 0) - (a.q.likes || 0) || (b.q.ts || 0) - (a.q.ts || 0));

    const key = JSON.stringify([drop?.id, filter, filtered.map((x) => [x.q.id, x.q.likes, W.liked.has(x.q.id), x.ans?.id])]);
    if (!force && pane.dataset.k === key) return;
    pane.dataset.k = key;

    const out = [];
    // Active SKU context + filter bar
    const ctx = document.createElement('div'); ctx.className = 'wv-qa-ctx';
    ctx.append(Object.assign(document.createElement('b'), { textContent: drop ? `Product: ${drop.title}` : 'Live Product Q&A' }));
    const filters = document.createElement('div'); filters.className = 'wv-qa-filters';
    for (const [fk, fl] of [['all', 'All'], ['open', 'Unanswered'], ['answered', 'Answered']]) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = fl;
      b.className = filter === fk ? 'is-on' : '';
      b.onclick = () => { W.qaFilter = fk; renderShopQa(W.info, true); };
      filters.append(b);
    }
    ctx.append(filters);
    out.push(ctx);

    // Linked ask form (sends straight to host chat highlighted with SKU tag!)
    const form = document.createElement('form'); form.className = 'wv-qa-ask';
    const inp = Object.assign(document.createElement('input'), {
      className: 'input', maxLength: 280,
      placeholder: drop ? `Ask the host about ${drop.title}…` : 'Ask about sizing, materials, shipping…',
    });
    inp.setAttribute('aria-label', 'Ask the host a product question');
    const go = Object.assign(document.createElement('button'), { type: 'submit', className: 'btn sm primary', textContent: 'Ask host' });
    form.append(inp, go);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const t = inp.value.trim();
      if (!t) return inp.focus();
      if (submitQuestion) {
        const sent = await submitQuestion(t, drop);
        if (sent) { inp.value = ''; renderShopQa(W.info, true); }
      } else {
        $('#wText').value = t; setAsk(true); $('#wCompose').requestSubmit(); inp.value = '';
      }
    };
    out.push(form);

    if (!filtered.length) {
      out.push(Object.assign(document.createElement('p'), {
        className: 'wv-mode-empty',
        textContent: qsAll.length ? 'No matching questions in this filter yet.' : 'No product questions yet. Ask about fit, finish, or shipping — your question goes straight to the host!',
      }));
    } else {
      const ul = document.createElement('ul'); ul.className = 'wv-qa';
      replaceKids(ul, ...filtered.map(({ q, ans }) => {
        const li = document.createElement('li');
        if (q.itemTitle) li.append(Object.assign(document.createElement('span'), { className: 'wv-qa-sku', textContent: q.itemTitle }));
        li.append(Object.assign(document.createElement('p'), { textContent: q.text }));
        if (ans) {
          const a = document.createElement('div'); a.className = 'wv-qa-ans';
          a.textContent = `${ans.name || 'Host'}: ${ans.text}`;
          li.append(a);
        }
        const meta = document.createElement('div'); meta.className = 'wv-qa-m';
        meta.append(Object.assign(document.createElement('span'), { textContent: q.name || 'Viewer' }));
        const up = document.createElement('button'); up.type = 'button'; up.className = 'wv-qa-up num';
        up.setAttribute('aria-pressed', String(W.liked.has(q.id)));
        up.setAttribute('aria-label', `Upvote this question (${q.likes || 0})`);
        up.textContent = `▲ ${q.likes || 0}`;
        up.onclick = async () => { if (W.liked.has(q.id)) return; await likeMsg(q.id, up); q.likes = (q.likes || 0) + 1; renderShopQa(W.info, true); };
        meta.append(up);
        li.append(meta);
        return li;
      }));
      out.push(ul);
    }

    replaceKids(pane, ...out);
  }

  // ---------------------------------------------------------------- Gamer: XP, Wagers, Telemetry Strip & Command Deck
  const xpKey = () => 'xp:' + code;
  W.xp = Number(store.get(xpKey(), 100)); if (!Number.isFinite(W.xp)) W.xp = 100;
  W.wagers = store.get('wagers:' + code, {});

  function awardXp(n) {
    W.xp = Math.max(0, W.xp + n); store.set(xpKey(), W.xp);
    if (typeof W.serverXp === 'number') W.serverXp = Math.max(0, W.serverXp + n);
    const shown = typeof W.serverXp === 'number' ? W.serverXp : W.xp;
    const label = `${shown.toLocaleString()} XP`;
    const b = $('#wXpBadge'); if (b) { b.textContent = label; b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump'); }
    const srv = $('#wXpServer'); if (srv && typeof W.serverXp === 'number') srv.textContent = label;
    renderPartyMe();
    const px = $('#wPtXp'); if (px) { px.classList.remove('bump'); void px.offsetWidth; px.classList.add('bump'); }
  }

  function placeWager(p, opt) {
    if (p.kind !== 'predict') { awardXp(10); return; }
    const stake = Math.min(W.wagerStake || 0, W.xp);
    W.wagers[p.id] = { opt, stake, settled: false };
    store.set('wagers:' + code, W.wagers);
    awardXp(10 - stake);
  }

  function wagerRow(p, canBet) {
    const row = document.createElement('div'); row.className = 'wv-wager';
    const w = W.wagers[p.id];
    if (w) { row.append(Object.assign(document.createElement('span'), { textContent: w.stake ? `${w.stake} XP on “${p.opts[w.opt]}”` : 'No XP wagered' })); return row; }
    if (!canBet) return row;
    row.append(Object.assign(document.createElement('span'), { textContent: 'Wager' }));
    for (const amt of [0, 25, 50, 100]) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'num' + ((W.wagerStake || 0) === amt ? ' on' : ''); b.textContent = amt ? `${amt} XP` : 'None';
      b.disabled = amt > W.xp; b.setAttribute('aria-pressed', String((W.wagerStake || 0) === amt));
      b.onclick = () => { W.wagerStake = amt; row.querySelectorAll('button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); }); };
      row.append(b);
    }
    return row;
  }

  function settleWagers(info) {
    const p = info.poll; if (!p || p.kind !== 'predict' || !(p.answer >= 0)) return;
    const w = W.wagers[p.id]; if (!w || w.settled) return;
    w.settled = true; store.set('wagers:' + code, W.wagers);
    if (w.opt === p.answer) { awardXp(w.stake * 2 + 25); toast(`🎯 You called it! +${w.stake * 2 + 25} XP`); }
    else if (w.stake) toast(`Not this time: ${w.stake} XP lost.`);
  }

  function hudElapsed(hud) {
    if (!hud) return 0;
    const base = Number(hud.elapsedMs) || 0;
    if (W.hudMs !== base || W.hudRun !== !!hud.running) { W.hudMs = base; W.hudRun = !!hud.running; W.hudAt = Date.now(); }
    if (!hud.running) return base;
    return base + Math.max(0, Date.now() - (W.hudAt || Date.now()));
  }

  const clockText = (ms) => {
    const t = Math.max(0, Math.floor(ms / 1000));
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };

  function renderGameStrip(info) {
    const strip = $('#wGameStrip');
    if (!strip) return;
    const hud = info.gamerHud;
    const sc = info.score;
    const hasHud = !!hud && !!(hud.game || hud.playing || hud.wins || hud.losses || hud.kills || hud.deaths || hud.running || hud.elapsedMs);
    const show = W.modeType === 'gamer' && (hasHud || !!sc);
    strip.hidden = !show;
    if (!show) return;

    const hype = W.hype || 0;
    const key = JSON.stringify([sc, hud?.game, hud?.mode, hud?.playing, hud?.wins, hud?.losses, hud?.kills, hud?.deaths, hud?.running, Math.round(hype / 2)]);
    if (strip.dataset.k !== key) {
      strip.dataset.k = key;
      const cell = (label, value, cls) => {
        const d = document.createElement('div'); d.className = 'wv-gs-cell' + (cls ? ' ' + cls : '');
        d.append(Object.assign(document.createElement('span'), { textContent: label }), Object.assign(document.createElement('b'), { textContent: value }));
        return d;
      };
      const parts = [];
      if (sc) {
        parts.push(cell(sc.round || 'Match Score', `${sc.a} ${sc.sa} – ${sc.sb} ${sc.b}`, 'wv-gs-game'));
      }
      if (hud?.game || hud?.mode) parts.push(cell('Playing', [hud.game, hud.mode].filter(Boolean).join(' · '), sc ? '' : 'wv-gs-game'));
      if (hud?.playing) parts.push(cell('On the sticks', hud.playing));
      if (hud?.wins || hud?.losses) parts.push(cell('W / L', `${hud.wins}–${hud.losses}`));
      if (hud?.kills || hud?.deaths) {
        const ratio = (hud.kills / Math.max(1, hud.deaths || 0)).toFixed(2);
        parts.push(cell('K / D', `${hud.kills}/${hud.deaths} (${ratio})`));
      }
      const clock = document.createElement('div');
      clock.className = 'wv-gs-cell wv-gs-clock';
      clock.hidden = !hud?.running && !hud?.elapsedMs;
      clock.append(Object.assign(document.createElement('span'), { textContent: 'Round' }), Object.assign(document.createElement('b'), { className: 'num', id: 'wGsClock', textContent: '00:00' }));
      parts.push(clock);

      const h = document.createElement('div');
      h.className = 'wv-gs-hype';
      h.title = 'How loud the watch room is right now';
      h.append(Object.assign(document.createElement('span'), { textContent: 'Hype' }), Object.assign(document.createElement('i'), {}), Object.assign(document.createElement('b'), { className: 'num', textContent: `${hype}%` }));
      parts.push(h);
      replaceKids(strip, ...parts);
    }
    const bar = strip.querySelector('.wv-gs-hype i');
    if (bar) bar.style.setProperty('--p', hype + '%');
    const pctEl = strip.querySelector('.wv-gs-hype b');
    if (pctEl) pctEl.textContent = `${hype}%`;
    const clk = strip.querySelector('#wGsClock');
    if (clk && hud) clk.textContent = clockText(hudElapsed(hud));
  }

  function bindGamerUi() {
    if (gamerUiBound) return;
    gamerUiBound = true;
    $('#wGmQuickQueue')?.addEventListener('click', () => {
      scrollToMode('#wModeQueue input');
    });
    $('#wGmInstantClip')?.addEventListener('click', () => {
      const clip = $('#wClip');
      if (clip && !clip.hidden) { clip.click(); awardXp(5); }
      else toast('30s Instant Clip activates as soon as the live video feed starts.');
    });
    $('#wGmQuickPredict')?.addEventListener('click', () => {
      scrollToMode('#wModePoll .wv-vote button');
    });
    $('#wGmFundBountyBtn')?.addEventListener('click', () => {
      if (openBountyDock) openBountyDock();
      else {
        $('#wTipBtn')?.click();
        if ($('#wBounty')) { $('#wBounty').checked = true; $('#wBounty').dispatchEvent(new Event('change')); }
      }
    });
  }

  function renderGamerDeck(info) {
    bindGamerUi();
    const gBar = $('#wGamerBar');
    const gDeck = $('#wGamerDeck');
    const isGamer = W.modeType === 'gamer';
    if (gBar) gBar.hidden = !isGamer;
    if (gDeck) gDeck.hidden = !isGamer;
    if (!isGamer || !info) return;

    // 1. Update Action Bar statuses
    const qi = info.queue || {};
    const qTxt = $('#wGmQuickQueueTxt');
    if (qTxt) {
      qTxt.textContent = W.called ? 'You’re up! Join Stage'
        : W.queued ? 'In Lobby Queue'
        : qi.open ? `Join Queue (${qi.size || 0})`
        : 'Lobby Queue';
    }
    const pTxt = $('#wGmQuickPredictTxt');
    if (pTxt) {
      const predOpen = info.poll && info.poll.until > Date.now();
      pTxt.textContent = predOpen ? `Vote Live · ${info.poll.kind === 'predict' ? 'Prediction' : 'Poll'}` : 'Predictions';
    }

    // 2. Host Bounties Tracker Card
    const bBody = $('#wGmBountiesBody');
    const bts = info.bounties || [];
    if (bBody) {
      const bk = JSON.stringify(bts);
      if (bBody.dataset.k !== bk) {
        bBody.dataset.k = bk;
        if (!bts.length) {
          replaceKids(bBody, Object.assign(document.createElement('p'), {
            className: 'wv-gd-empty',
            textContent: 'No active bounties right now. Fund a super chat bounty challenge for the host!',
          }));
        } else {
          replaceKids(bBody, ...bts.slice().reverse().map((x) => {
            const d = document.createElement('div');
            d.className = 'wv-gd-bounty ' + (x.status || 'active');
            const top = document.createElement('div'); top.className = 'wv-gd-bounty-top';
            const badge = x.status === 'done' ? '✓ Done' : x.status === 'failed' ? '✗ Missed' : (x.amount || 'Bounty');
            top.append(
              Object.assign(document.createElement('span'), { textContent: x.text || 'Challenge' }),
              Object.assign(document.createElement('strong'), { textContent: badge })
            );
            const prog = document.createElement('div'); prog.className = 'wv-gd-bounty-prog';
            const fillPct = x.status === 'done' ? 100 : x.status === 'failed' ? 0 : Math.min(100, Math.max(25, Number(x.progress) || 55));
            prog.append(Object.assign(document.createElement('i'), { style: `width:${fillPct}%` }));
            d.append(top, prog);
            return d;
          }));
        }
      }
    }

    // 3. Squad Roster Card
    const sBody = $('#wGmSquadBody'), sCnt = $('#wGmSquadCount');
    const rawSquad = Array.isArray(info.squad) && info.squad.length
      ? info.squad
      : (info.host?.name ? [{ name: info.host.name, role: 'IGL / Host', status: info.live?.on ? 'live' : 'ready' }] : []);
    if (sCnt) sCnt.textContent = rawSquad.length ? `${rawSquad.length} player${rawSquad.length === 1 ? '' : 's'}` : '';
    if (sBody) {
      const sk = JSON.stringify(rawSquad);
      if (sBody.dataset.k !== sk) {
        sBody.dataset.k = sk;
        if (!rawSquad.length) {
          replaceKids(sBody, Object.assign(document.createElement('p'), { className: 'wv-gd-empty', textContent: 'Squad roster appears as players join stage.' }));
        } else {
          const ul = document.createElement('ul'); ul.className = 'wv-squad-list';
          replaceKids(ul, ...rawSquad.map((p) => {
            const li = document.createElement('li'); li.className = 'wv-squad-row';
            const av = document.createElement('span'); av.className = 'wv-squad-av';
            av.style.background = avColor(p.name); av.textContent = avInitials(p.name);
            const id = document.createElement('div'); id.className = 'wv-squad-id';
            id.append(Object.assign(document.createElement('b'), { textContent: p.name }), Object.assign(document.createElement('small'), { textContent: p.role || 'Squad' }));
            const st = document.createElement('span'); st.className = 'wv-squad-stat'; st.textContent = p.status === 'ready' ? 'Ready' : 'Live';
            li.append(av, id, st);
            return li;
          }));
          replaceKids(sBody, ul);
        }
      }
    }

    // 4. Streamer Rig Specs Card
    const rBody = $('#wGmRigBody');
    const rigLines = String(info.watch?.rig || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 8);
    if (rBody) {
      const rk = rigLines.join('|');
      if (rBody.dataset.k !== rk) {
        rBody.dataset.k = rk;
        if (!rigLines.length) {
          replaceKids(rBody, Object.assign(document.createElement('p'), { className: 'wv-gd-empty', textContent: 'Rig specs appear here when the host shares their setup.' }));
        } else {
          const box = document.createElement('div'); box.className = 'wv-rig-rows';
          replaceKids(box, ...rigLines.map((ln) => {
            const i = ln.indexOf(':'), row = document.createElement('div'); row.className = 'wv-rig-row';
            if (i > 0) row.append(Object.assign(document.createElement('span'), { textContent: ln.slice(0, i) }), Object.assign(document.createElement('b'), { textContent: ln.slice(i + 1).trim() }));
            else row.append(Object.assign(document.createElement('b'), { textContent: ln }));
            return row;
          }));
          replaceKids(rBody, box);
        }
      }
    }
  }

  function renderArena(info) {
    renderGameStrip(info);
    renderGamerDeck(info);
    const w = info.watch || {}, top = $('#wArenaTop'); if (!top) return;
    const sc = info.score, bts = info.bounties || [];
    const key = JSON.stringify([w.lobby, !$('#wClip')?.hidden, sc, bts]);
    if (top.dataset.k !== key) {
      const prevSc = top.dataset.sc ? JSON.parse(top.dataset.sc) : null;
      top.dataset.k = key; top.dataset.sc = JSON.stringify(sc || null);
      const parts = [];
      if (sc) {
        const m = document.createElement('div'); m.className = 'wv-match';
        const side = (n, s, c, flash, right) => { const d = document.createElement('div'); d.className = 'wv-match-side' + (right ? ' r' : '') + (flash ? ' flash' : ''); d.style.setProperty('--c', c); d.append(Object.assign(document.createElement('b'), { textContent: n }), Object.assign(document.createElement('strong'), { className: 'num', textContent: String(s) })); return d; };
        const mid = document.createElement('div'); mid.className = 'wv-match-mid';
        mid.append(Object.assign(document.createElement('span'), { textContent: sc.round || 'Live' }), ...(sc.map ? [Object.assign(document.createElement('em'), { textContent: sc.map })] : []));
        m.append(side(sc.a, sc.sa, sc.ca, prevSc && prevSc.sa !== sc.sa), mid, side(sc.b, sc.sb, sc.cb, prevSc && prevSc.sb !== sc.sb, true));
        parts.push(m);
      }
      if (bts.length) {
        const bb = document.createElement('div'); bb.className = 'wv-bounties';
        bb.append(Object.assign(document.createElement('b'), { className: 'wv-bounties-h', textContent: '🎯 Bounties' }), ...bts.slice().reverse().map((x) => {
          const r = document.createElement('div'); r.className = 'wv-bounty ' + x.status;
          r.append(Object.assign(document.createElement('strong'), { className: 'num', textContent: x.status === 'done' ? '✓' : x.status === 'failed' ? '✗' : x.amount }), Object.assign(document.createElement('span'), { textContent: x.text }), Object.assign(document.createElement('em'), { textContent: x.name }));
          return r;
        }));
        parts.push(bb);
      }
      if (w.lobby) {
        const l = document.createElement('div'); l.className = 'wv-lobby';
        l.append(Object.assign(document.createElement('span'), { textContent: 'Lobby' }), Object.assign(document.createElement('code'), { textContent: w.lobby }));
        const cp = document.createElement('button'); cp.type = 'button'; cp.className = 'btn sm'; cp.textContent = 'Copy';
        cp.onclick = () => navigator.clipboard?.writeText(w.lobby).then(() => { toast('Lobby code copied.'); awardXp(2); }).catch(() => toast(w.lobby));
        l.append(cp); parts.push(l);
      }
      if ($('#wClip') && !$('#wClip').hidden) {
        const c = document.createElement('button'); c.type = 'button'; c.className = 'btn sm wv-clipit'; c.innerHTML = '<svg class="i sm" aria-hidden="true"><use href="/icons.svg#i-scissors"/></svg><span>Clip that</span>';
        c.onclick = () => { $('#wClip').click(); awardXp(5); }; parts.push(c);
      }
      replaceKids(top, ...parts); top.hidden = !parts.length;
    }
    const rig = $('#wArenaRig');
    if (rig) rig.hidden = true; // Now showcased cleanly in the 3-card Command Deck (#wGmRigCard)
  }

  bindBagUi();

  return {
    MODE_CFG, renderInteractive, scrollToMode, buyWithCode, skuThumb, salePriceOf,
    renderShopDrop, renderLookbook, renderShopQa, openBagDrawer, renderBagDrawer, handle3dCtrl, dispose3dStage,
    awardXp, placeWager, wagerRow, settleWagers, renderArena, renderGamerDeck
  };
}
