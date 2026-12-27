// Chat-only navigation/status widgets. All expanded views are the existing studio panels.
const $ = (s, r = document) => r.querySelector(s);
const panelFor = (key) => $(`#side .panel[data-panel="${key}"]`);
const clean = (s) => String(s || '').trim().replace(/\s+/g, ' ').slice(0, 100);
const txt = (id) => clean(document.getElementById(id)?.textContent);
const make = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
};
function icon(name) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('class', 'i'); el.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '/icons.svg#i-' + name); el.append(use);
  return el;
}
const CARDS = [
  { id:'stage', title:'Stage', icon:'palette', route:'look:layouts', panel:'layouts', status:() => txt('stageAirText') || 'Layout & scenes' },
  { id:'brand', title:'Branding', icon:'image', route:'look:brand', panel:'brand', status:(s) => {
    const b=s?.brand||{}; const count=['logo','bgImage','overlay'].filter(k=>!!b[k]).length;
    return count ? count + ' brand asset' + (count===1?'':'s') : 'Logo, colors & overlays';
  }},
  { id:'clips', title:'Clips', icon:'scissors', route:'highlights', panel:'highlights', status:() => txt('hlHeaderMeta') || 'Capture & reel' },
  { id:'analytics', title:'Analytics', icon:'bar-chart-2', route:'analytics', panel:'analytics', status:() => 'Viewers & trends' },
  { id:'gaming', title:'Gaming', icon:'gamepad-2', route:'gaming', panel:'gaming', status:() => txt('gmSourceState') || 'Game source & scores' },
  { id:'audience', title:'Audience', icon:'clapperboard', route:'show:watch', panel:'show', status:() => 'Watch, viewers & polls' },
  { id:'shop', title:'Shop', icon:'shopping-bag', route:'shop', panel:'shop', section:'shop-items', status:(s) => {
    const items=s?.shop?.items, pinned=s?.shop?.pinned;
    if(!Array.isArray(items))return 'Catalogue, sales & orders';
    return items.length+' product'+(items.length===1?'':'s')+(items.some(x=>x?.id===pinned)?' · featured':'');
  } },
  { id:'ai', title:'Producer', icon:'sparkles', route:'ai', panel:'ai', status:() => 'Dojo not connected' },
  { id:'control', title:'Control', icon:'layout-dashboard', route:'controller', panel:'controller', status:() => 'Broadcast & live tools' },
];
const SHOP = [
  ['Catalogue', 'shop-items'],
  ['Sales', 'shop-sales'],
  ['Orders', 'shop-orders'],
  ['Offers', 'shop-promos'],
  ['Store connection', 'shop-shopify'],
];
export function initChatTools({ navigate, canProduce, getState }) {
  const chat = panelFor('chat'), body = $('.chat-body', chat || document);
  if (!chat || !body || $('#chatStudioTools')) return;
  const root=make('details','chat-studio-tools host-only');
  root.id='chatStudioTools'; root.open=false; root.hidden=!canProduce();
  const summary=make('summary','chat-studio-tools-summary');
  summary.append(make('b','','Studio tools'),make('span','chat-tools-sub','9 tools · expand'));
  root.append(summary);
  const grid=make('div','chat-studio-tools-grid'); grid.setAttribute('role','group'); grid.setAttribute('aria-label','Studio tools');
  root.append(grid); chat.insertBefore(root,body); chat.classList.add('chat-tools-installed');
  const statusByCard=new Map();
  let origin=null, generation=0;
  function focus(el) {
    if (!el || !el.isConnected || !el.getClientRects().length) return;
    if (!el.matches('button, summary, a[href], input, select, textarea, [tabindex]')) el.setAttribute('tabindex','-1');
    el.focus({preventScroll:true});
    el.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  }
  function focusSection(panel, key) {
    const sec = key && $(`details[data-sec="${key}"]`,panel);
    // An explicit Shop jump clears only the Shop finder if it hid this target.
    if(sec?.hidden && panel.dataset.panel==='shop'){
      const input=$('.ph-find input[type="search"]',panel);
      if(input?.value){input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));}
    }
    if (sec && !sec.hidden) { sec.open=true; focus($('summary',sec)); return true; }
    return false;
  }
  function returnToChat() {
    if (!canProduce()) return;
    const g=++generation, from=origin;
    navigate('chat');
    if(g===generation && !chat.hidden && canProduce())focus(from?.isConnected?from:summary);
  }
  function addBack(panel) {
    let b=$('.chat-tool-return',panel);
    if (!b) {
      b=make('button','chat-tool-return','← Back to Chat tools');
      b.type='button'; b.addEventListener('click',returnToChat);
      const pBody=$('.panel-body',panel);
      if(pBody) panel.insertBefore(b,pBody); else return;
    }
    b.hidden=false;
  }
  function open(card,button) {
    if (!canProduce() || chat.hidden) return;
    origin=button; const g=++generation;
    navigate(card.route);
    if(g!==generation || !canProduce())return;
    const panel=panelFor(card.panel);
    if(!panel||panel.hidden)return;
    addBack(panel);
    if(!focusSection(panel,card.section))focus($('.panel-head h2',panel)||$('.chat-tool-return',panel));
  }
  for (const c of CARDS) {
    const b=make('button','chat-tool-card'); b.type='button'; b.dataset.chatTool=c.id;
    const title=make('span','chat-tool-card-title'); title.append(icon(c.icon),make('b','',c.title));
    const status=make('span','chat-tool-card-status'); status.id='chat-tool-status-'+c.id;
    b.setAttribute('aria-label','Open '+c.title+' panel'); b.setAttribute('aria-describedby',status.id);
    b.append(title,status); b.addEventListener('click',()=>open(c,b)); statusByCard.set(c.id,status); grid.append(b);
  }
  const sphere=$('#samBtn',chat);
  if(sphere) sphere.hidden=!canProduce();
  if(sphere){sphere.addEventListener('click',()=>open(CARDS.find(c=>c.id==='ai'),sphere));}
  // A native select is the compact visible surface for the existing filter controllers.
  const original=$('#chatFilter',chat);
  let compactSelect=null;
  if(original){
    const labels={all:'All messages',q:'Questions',pos:'Positive',neg:'Negative',viewers:'Viewers',paid:'Super chats',ai:'Producer'};
    const row=make('label','chat-compact-filter'); row.append(make('span','','Messages'));
    const select=make('select','chat-compact-select'); select.id='chatCompactFilter'; compactSelect=select; select.setAttribute('aria-label','Message filter');
    for(const button of original.querySelectorAll('button[data-f]')){
      const option=make('option','',labels[button.dataset.f]||button.textContent.trim());option.value=button.dataset.f;select.append(option);
    }
    row.append(select);original.parentElement.insertBefore(row,original);chat.classList.add('chat-filter-uses-menu');
    const syncFilter=()=>{
      for(const option of select.options){
        const button=original.querySelector(`button[data-f="${option.value}"]`);if(!button)continue;
        if(button.classList.contains('on')||button.getAttribute('aria-selected')==='true')select.value=option.value;
        const count=button.querySelector('.cf-cnt'); const next=(labels[option.value]||option.value)+(count&&!count.hidden?' ('+clean(count.textContent)+')':'');
        if(option.textContent!==next)option.textContent=next;
      }
    };
    select.addEventListener('change',()=>{const b=original.querySelector(`button[data-f="${select.value}"]`);b?.click();syncFilter();});
    new MutationObserver(syncFilter).observe(original,{attributes:true,attributeFilter:['aria-selected','class','hidden'],subtree:true,childList:true,characterData:true});syncFilter();
  }
  // Shop navigation is an index into real details sections, not duplicate checkout/order controls.
  const shop=panelFor('shop'), shopBody=shop&&$('#shopSec',shop);
  if(shopBody && !$('#shopWorkspaceNav')){
    const nav=make('nav','shop-workspace-nav host-only'); nav.id='shopWorkspaceNav';
    nav.setAttribute('aria-label','Shop sections');
    nav.append(make('b','shop-workspace-title','Shop sections'));
    const links=make('div','shop-workspace-links');
    for(const [label,key] of SHOP){
      const b=make('button','shop-workspace-link',label); b.type='button'; b.dataset.shopJump=key;
      b.addEventListener('click',()=>{if(canProduce()&&!shop.hidden)focusSection(shop,key);});
      links.append(b);
    }
    const qr=make('button','shop-workspace-link','Watch link / QR tool'); qr.type='button'; qr.dataset.shopWatchQr='';
    qr.addEventListener('click',()=>{
      if(!canProduce()||shop.hidden)return;
      const g=++generation; origin=grid.querySelector('[data-chat-tool="shop"]');
      navigate('show:watch');
      const target=panelFor('show'); if(g!==generation||!canProduce()||!target||target.hidden)return;
      addBack(target); const qrControl=$('#wpCard',target);
      const details=qrControl?.closest('details'); if(details)details.open=true;
      focus(qrControl&&!qrControl.disabled?qrControl:$('.panel-head h2',target));
    });
    links.append(qr);
    nav.append(links); shopBody.prepend(nav);
  }
  function sync(){
    const allowed=!!canProduce();
    if(root.hidden!==!allowed)root.hidden=!allowed;
    if(sphere&&sphere.hidden!==!allowed)sphere.hidden=!allowed;
    const shopNav=$('#shopWorkspaceNav');if(shopNav&&shopNav.hidden!==!allowed)shopNav.hidden=!allowed;
    if(compactSelect){
      for(const o of compactSelect.options){const protectedFilter=['paid','ai'].includes(o.value);if(protectedFilter){o.hidden=!allowed;o.disabled=!allowed;}}
      if(!allowed&&['paid','ai'].includes(compactSelect.value)){original.querySelector('[data-f="all"]')?.click();compactSelect.value='all';}
    }
    if(!allowed){
      for(const back of document.querySelectorAll('#side .chat-tool-return'))back.hidden=true;
      for(const [id,el] of statusByCard){if(el.textContent)el.textContent='';}
      return;
    }
    const state=getState();
    for(const c of CARDS){
      const target=statusByCard.get(c.id);
      const next=clean(c.status(state));
      if(target.textContent!==next)target.textContent=next;
    }
    for(const b of document.querySelectorAll('#shopWorkspaceNav [data-shop-jump]')){
      const enabled=!!(shop&&$(`details[data-sec="${b.dataset.shopJump}"]`,shop));
      if(b.disabled===enabled)b.disabled=!enabled;
    }
  }
  const observer=new MutationObserver(sync);
  for(const id of ['stageAirText','hlHeaderMeta','gmSourceState','shopCount','brandKit']){
    const el=document.getElementById(id);
    if(el)observer.observe(el,{subtree:true,childList:true,characterData:true,attributes:id==='brandKit'});
  }
  observer.observe(document.body,{attributes:true,attributeFilter:['class']});
  for(const panel of document.querySelectorAll('#side .panel')){
    // Update after the real controller changes active pane. Hide stale return links.
    const obs=new MutationObserver(()=>{
      if(panel.hidden){const back=$('.chat-tool-return',panel);if(back)back.hidden=true;}
      sync();
    });
    obs.observe(panel,{attributes:true,attributeFilter:['hidden']});
  }
  // Existing live-events builds Shop Sales and Orders after initPanels; observe only its direct children.
  if(shopBody)observer.observe(shopBody,{childList:true});
  summary.addEventListener('focus',sync);
  root.addEventListener('toggle',sync);
  sync();
  return sync;
}

