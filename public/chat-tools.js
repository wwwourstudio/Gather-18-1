// Compact single Studio panel navigation, preserving existing controllers and Chat draft.
const $ = (s, r = document) => r.querySelector(s);
const panelFor = (key) => $(`#side .panel[data-panel="${key}"]`);
const clean = (s) => String(s || '').trim().replace(/\s+/g, ' ').slice(0, 100);
const make = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
};
const VIEWS = [
  { id:'brand', title:'Branding', route:'look:brand', panel:'brand' },
  { id:'clips', title:'Clips', route:'highlights', panel:'highlights' },
  { id:'analytics', title:'Analytics', route:'analytics', panel:'analytics' },
  { id:'gaming', title:'Gaming', route:'gaming', panel:'gaming' },
  { id:'audience', title:'Audience', route:'show:watch', panel:'show' },
  { id:'ai', title:'Producer', route:'ai', panel:'ai' },
  { id:'control', title:'Control', route:'controller', panel:'controller' },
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
  if (!chat || !body || $('#studioMoreViews')) return;
  chat.classList.add('chat-tools-installed');
  // The rail is the single visible panel navigator. Its existing buttons remain the actual controllers.
  const rail=$('.main > .rail');
  const primary=new Set(['chat','look','shop']);
  const secondary=VIEWS;
  let menu=null;
  if(rail){
    const holder=make('div','studio-more-nav host-only'); holder.hidden=true;
    menu=make('select','studio-more-select'); menu.id='studioMoreViews';
    menu.setAttribute('aria-label','More studio views');
    const placeholder=make('option','','More'); placeholder.value=''; menu.append(placeholder);
    for(const c of secondary){const option=make('option','',c.title);option.value=c.id;menu.append(option);}
    holder.append(menu); rail.insertBefore(holder,$('#panelToggle',rail));
    for(const b of rail.querySelectorAll('.rail-btn[data-tab]'))if(!primary.has(b.dataset.tab))b.classList.add('studio-rail-secondary');
    menu.addEventListener('change',()=>{
      const c=secondary.find(c=>c.id===menu.value);menu.value='';
      if(!c||!canProduce())return;
      // Use the actual Studio navigation controller, never run its tools or mutate the draft.
      navigate(c.route);
      const p=panelFor(c.panel);if(p&&!p.hidden)focus($('.panel-head h2',p));
    });
  }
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
  // On explicit Chat navigation, reveal the existing composer in the
  // scrollable stacked workspace. Never resize/hide the stage, and never
  // scroll on message, role, state, resize, or initial boot updates.
  function revealChatComposer() {
    if(!matchMedia('(max-width:900px)').matches||chat.hidden)return;
    const main=$('.app > .main'), composer=$('#chatForm',chat);
    if(!main||!composer||!composer.getClientRects().length)return;
    const delta=composer.getBoundingClientRect().bottom-main.getBoundingClientRect().bottom;
    if(delta>1)main.scrollTop+=delta;
  }
  const chatTab=$('.rail-btn[data-tab="chat"]',rail || document);
  chatTab?.addEventListener('click',()=>requestAnimationFrame(revealChatComposer));
  function returnToChat() {
    if (!canProduce()) return;
    const g=++generation, from=origin;
    navigate('chat');
    if(g===generation && !chat.hidden && canProduce()){focus(from?.isConnected && from.getClientRects().length?from:$('.rail-btn[data-tab="chat"]'));requestAnimationFrame(revealChatComposer);}
  }
  function addBack(panel) {
    let b=$('.chat-tool-return',panel);
    if (!b) {
      b=make('button','chat-tool-return','← Back to Chat');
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
  // Restore one compact manual Polls entry in the existing Chat quick bar.
  // Navigate the single native Poll panel. Never launch, vote or post automatically.
  const quick=$('#chatQuickBar',chat), pollSummary=$('#pollLiveSummary');
  let pollBtn=null,pollStatus=null;
  const syncPoll=()=>{
    if(!quick||!pollBtn||!pollStatus)return;
    const allowed=!!canProduce(); if(quick.hidden!==!allowed)quick.hidden=!allowed;
    const poll=allowed&&getState?.()?.poll;
    const parts=String(pollSummary?.textContent||'').split(' · ');
    const status=poll&&parts.length>1?((poll.kind==='predict'?'Prediction':'Poll')+' · '+parts[0]+' · '+parts.at(-1)):'';
    if(pollStatus.hidden!==!status)pollStatus.hidden=!status;
    if(pollStatus.textContent!==status)pollStatus.textContent=status;
  };
  if(quick){
    pollBtn=make('button','cq-btn','Polls');pollBtn.id='chatQuickPoll';pollBtn.type='button';pollBtn.setAttribute('aria-label','Open existing Polls tools');
    pollStatus=make('span','chat-poll-status');pollStatus.id='chatPollStatus';pollStatus.hidden=true;pollStatus.setAttribute('role','status');
    quick.replaceChildren(pollBtn,pollStatus);
    pollBtn.addEventListener('click',()=>{
      if(!canProduce()||chat.hidden)return;
      open({route:'show:polls',panel:'polls',section:'poll-create'},pollBtn);
      requestAnimationFrame(()=>{
        const p=panelFor('polls');
        if(canProduce()&&p&&!p.hidden){const s=$('details[data-sec="poll-create"]',p);if(s&&!s.hidden)s.open=true;focus($('#pollQ',p));}
      });
    });
    if(pollSummary)new MutationObserver(syncPoll).observe(pollSummary,{childList:true,characterData:true,subtree:true});
  }
  const sphere=$('#samBtn',chat);
  if(sphere) sphere.hidden=!canProduce();
  if(sphere){sphere.addEventListener('click',()=>open(VIEWS.find(c=>c.id==='ai'),sphere));}
  // A native select is the compact visible surface for the existing filter controllers.
  const original=$('#chatFilter',chat);
  let compactSelect=null;
  if(original){
    const labels={all:'All messages',q:'Questions',pos:'Positive',neg:'Negative',viewers:'Viewers',paid:'Super chats',ai:'Producer'};
    const row=make('div','chat-compact-filter');
    const label=make('label','','Messages'); label.htmlFor='chatCompactFilter'; row.append(label);
    const select=make('select','chat-compact-select'); select.id='chatCompactFilter'; compactSelect=select; select.setAttribute('aria-label','Message filter');
    for(const button of original.querySelectorAll('button[data-f]')){
      const option=make('option','',labels[button.dataset.f]||button.textContent.trim());option.value=button.dataset.f;select.append(option);
    }
    row.append(select);original.parentElement.insertBefore(row,original);chat.classList.add('chat-filter-uses-menu');
    const searchButton=$('#chatSearchToggle',chat);
    if(searchButton){
      const anchor=document.createComment('chat search position'); searchButton.before(anchor);
      const mobile=matchMedia('(max-width: 720px)');
      let placedMobile=false, searchFocused=false;
      searchButton.addEventListener('focus',()=>{searchFocused=true;});
      searchButton.addEventListener('blur',e=>{
        // CSS can hide the old anchor just before the breakpoint callback.
        if(e.relatedTarget||placedMobile===mobile.matches)searchFocused=false;
      });
      const placeSearch=()=>{
        const moveToRow=mobile.matches;
        const target=moveToRow?row:anchor.parentElement;
        if(!target||searchButton.parentElement===target)return;
        const focused=document.activeElement===searchButton||(searchFocused&&document.activeElement===document.body);
        if(moveToRow)row.append(searchButton);else anchor.after(searchButton);
        placedMobile=moveToRow;
        if(focused&&searchButton.getClientRects().length)searchButton.focus({preventScroll:true});
        else searchFocused=false;
      };
      mobile.addEventListener('change',placeSearch);placeSearch();
    }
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
      const g=++generation; origin=$('.rail-btn[data-tab="chat"]');
      navigate('show:watch');
      const target=panelFor('show'); if(g!==generation||!canProduce()||!target||target.hidden)return;
      addBack(target);
      // First-visit disclosure focus runs when the Audience panel becomes visible.
      // Wait until that pass settles, then focus the requested existing QR tool.
      requestAnimationFrame(()=>{
        if(g!==generation||!canProduce()||target.hidden)return;
        const qrControl=$('#wpCard',target), details=qrControl?.closest('details');
        if(details&&!details.hidden)details.open=true;
        focus(qrControl&&!qrControl.disabled?qrControl:$('.panel-head h2',target));
      });
    });
    links.append(qr);
    nav.append(links); shopBody.prepend(nav);
  }
  function sync(){
    syncPoll();
    const allowed=!!canProduce();
    if(rail && menu){
      const holder=menu.parentElement;
      if(holder.hidden!==!allowed)holder.hidden=!allowed;
      rail.classList.add('studio-rail-compact');
      rail.classList.toggle('studio-rail-qualified',allowed);
      const active=$('.rail-btn.on[data-tab]',rail)?.dataset.tab;
      const card=secondary.find(c=>c.route.split(':')[0]===active);
      holder.classList.toggle('studio-more-active',!!card&&!primary.has(active));
      const label=card&&!primary.has(active)?'More studio views — current '+card.title:'More studio views';
      if(menu.getAttribute('aria-label')!==label)menu.setAttribute('aria-label',label);
      menu.disabled=!allowed;
    }
    if(sphere&&sphere.hidden!==!allowed)sphere.hidden=!allowed;
    const shopNav=$('#shopWorkspaceNav');if(shopNav&&shopNav.hidden!==!allowed)shopNav.hidden=!allowed;
    if(compactSelect){
      for(const o of compactSelect.options){const protectedFilter=['paid','ai'].includes(o.value);if(protectedFilter){o.hidden=!allowed;o.disabled=!allowed;}}
      if(!allowed&&['paid','ai'].includes(compactSelect.value)){original.querySelector('[data-f="all"]')?.click();compactSelect.value='all';}
    }
    if(!allowed){
      for(const back of document.querySelectorAll('#side .chat-tool-return'))back.hidden=true;
      return;
    }
    for(const b of document.querySelectorAll('#shopWorkspaceNav [data-shop-jump]')){
      const enabled=!!(shop&&$(`details[data-sec="${b.dataset.shopJump}"]`,shop));
      if(b.disabled===enabled)b.disabled=!enabled;
    }
  }
  const observer=new MutationObserver(sync);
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
  sync();
  return sync;
}

