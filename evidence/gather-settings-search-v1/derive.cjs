const fs=require('fs');
function derive(source){
 const once=(a,b)=>{if(source.split(a).length!==2)throw Error('exact settings seam changed: '+a.slice(0,80));source=source.replace(a,b)};
 once("function helpGo(row) {\n  const [, , tab, sel] = row;",`// Keep Help results within the current role's visible studio destinations.
function helpAvailable(row) {
  const [, , tab, sel] = row;
  const target = $(sel);
  if (target?.closest('.strict-host-only') && !isHost()) return false;
  if (!canProduce()) {
    if (target?.closest('.host-only') || ['#rosPresets','#rosCrewLogWrap','#livePreflight','#wizOpen'].includes(sel)) return false;
    const route = TAB_ALIAS[tab] || tab || '';
    const rail = route.split(':')[0];
    if ($('.rail-btn[data-tab="'+rail+'"]')?.classList.contains('host-only') || route === 'dlg:liveDlg') return false;
  }
  return true;
}
function helpGo(row) {
  const [, , tab, sel] = row;
  if (!helpAvailable(row)) return;`);
 once("  if (sel === '#wizOpen') { setTab('stream'); return openWizard(); }\n  const el = $(sel);",`  if (sel === '#wizOpen') { setTab('stream'); return openWizard(); }
  // The rundown sits in an independently selected deck, not the sidebar.
  if (sel === '#rosPresets' || sel === '#rosCrewLogWrap') {
    if (!canProduce()) return;
    cancelDeckPeek(true); setDeck('rundown'); openDeck();
    if (sel === '#rosCrewLogWrap') $(sel).open = true;
  }
  const el = $(sel);`);
 once("    if (el.focus) el.focus({ preventScroll: true });","    const focus = el.matches('button,input,select,textarea,a[href],summary,[tabindex]') ? el : el.querySelector('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary');\n    focus?.focus({ preventScroll: true });");
 once(".filter((r, i, a) => a.indexOf(r) === i)\n    .sort((a, b) => (hits[b[0]] || 0) - (hits[a[0]] || 0)).slice(0, 6);",".filter((r, i, a) => a.indexOf(r) === i && helpAvailable(r))\n    .sort((a, b) => (hits[b[0]] || 0) - (hits[a[0]] || 0)).slice(0, 6);");
 once("HELP.filter((r) => words.every((w) => (r[0] + ' ' + r[1] + ' ' + r[4]).toLowerCase().includes(w)))","HELP.filter((r) => helpAvailable(r) && words.every((w) => (r[0] + ' ' + r[1] + ' ' + r[4]).toLowerCase().includes(w)))");
 once("if (e.key === 'Enter') { const first = $('#helpResults .help-item'); first?.click(); }","if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); const first = $('#helpResults .help-item'); first?.click(); }");
 const start=source.indexOf('// Settings: one scrolling column'),end=source.indexOf("$('#liveTop').onclick",start);
 if(start<0||end<0||!source.slice(start,end).includes("mark('general');"))throw Error('Settings nav changed');
 source=source.slice(0,start)+`// Settings sections are scrolling destinations, not hidden tab panels.
{
  const dlg = $('#settingsDlg'), body = $('#settingsBody'), nav = dlg.querySelector('.set-nav'), btns = $$('.set-nav-btn');
  const visible = b => b.getClientRects().length > 0;
  const tabs = document.createElement('div'); tabs.className = 'settings-tabs';
  btns.forEach(b => { b.setAttribute('aria-controls','set-'+b.dataset.set); tabs.append(b); });
  const search = document.createElement('div'); search.className = 'settings-find';
  const label = document.createElement('label'); label.htmlFor='settingsFind'; label.textContent='Search settings';
  const input = document.createElement('input'); input.id='settingsFind'; input.type='search'; input.placeholder='Search settings'; input.autocomplete='off';
  const list = document.createElement('div'); list.className='settings-find-results'; list.hidden=true;
  const none = document.createElement('p'); none.id='settingsFindNone'; none.className='hint'; none.textContent='No matching settings. Try a different word.'; none.hidden=true; none.setAttribute('role','status');
  search.append(label,input,list,none); nav.append(search,tabs);
  const mark = k => btns.forEach(b => { const on=b.dataset.set===k; b.classList.toggle('on',on); if(on)b.setAttribute('aria-current','true');else b.removeAttribute('aria-current'); });
  const targetTop = el => el.getBoundingClientRect().top-body.getBoundingClientRect().top+body.scrollTop;
  const jump = (el,focus=false) => {
    if(!el || !visible(el))return;
    body.scrollTo({top:Math.max(0,targetTop(el)-8),behavior:'auto'});
    const sec=el.closest('.set-sec'); if(sec)mark(sec.dataset.set);
    if(focus){const f=el.matches('button,input,select,textarea,summary')?el:el.querySelector('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary'); f?.focus({preventScroll:true})}
  };
  btns.forEach(b => b.addEventListener('click',()=>jump($('#set-'+b.dataset.set))));
  tabs.addEventListener('keydown', e => {
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
    const choices=btns.filter(visible); let i=choices.indexOf(document.activeElement); if(i<0)return;
    e.preventDefault(); i=e.key==='Home'?0:e.key==='End'?choices.length-1:(i+(['ArrowRight','ArrowDown'].includes(e.key)?1:-1)+choices.length)%choices.length;
    choices[i].focus(); choices[i].click();
  });
  body.addEventListener('scroll',()=>{
    const choices=btns.filter(visible); if(!choices.length)return;
    if(body.scrollTop+body.clientHeight>=body.scrollHeight-4)return mark(choices.at(-1).dataset.set);
    let cur=choices[0].dataset.set;
    for(const b of choices){const sec=$('#set-'+b.dataset.set);if(targetTop(sec)-40<=body.scrollTop)cur=b.dataset.set}
    mark(cur);
  },{passive:true});
  const refresh=()=>{
    const words=input.value.trim().toLowerCase().split(/\\s+/).filter(Boolean);
    list.replaceChildren(); list.hidden=true; none.hidden=true; if(!words.length)return;
    const rows=HELP.filter(r=>r[2]==='settings'&&helpAvailable(r)).map(r=>({label:r[0],search:r.slice(0,2).join(' ')+' '+r[4],el:$(r[3])}));
    for(const b of btns.filter(visible))rows.push({label:b.textContent.trim(),search:b.textContent.trim(),el:$('#set-'+b.dataset.set)});
    // Search the existing visible field labels as well as the curated Help topics.
    // Read static label text only, never input values, credentials or user records.
    for(const sec of body.querySelectorAll('.set-sec')) {
      if(!visible(sec))continue;
      const title=sec.querySelector('.set-sec-h h3')?.textContent||'';
      for(const label of sec.querySelectorAll('label')) {
        const el=label.querySelector('input:not([type=password]):not([type=hidden]):not([type=file]),select,textarea');
        const span=label.querySelector(':scope > span');
        if(!el||!span||!visible(el)||!visible(label))continue;
        const text=(span.querySelector(':scope > b')?.textContent||Array.from(span.childNodes).filter(n=>n.nodeType===3).map(n=>n.textContent).join(' ')).trim();
        if(text)rows.push({label:text,search:title+' '+text,el});
      }
    }
    const seen=new Set();

    for(const r of rows.filter(r=>r.el&&visible(r.el)&&words.every(w=>r.search.toLowerCase().includes(w)))) {
      if(seen.has(r.el))continue;seen.add(r.el);
      const b=document.createElement('button');b.type='button';b.className='btn ghost sm';b.textContent=r.label;
      b.addEventListener('click',()=>{input.value='';refresh();jump(r.el,true)});list.append(b);
    }
    list.hidden=!list.childElementCount;none.hidden=!!list.childElementCount;
  };
  input.addEventListener('input',refresh);
  input.addEventListener('keydown',e=>{if(e.key==='Enter'&&list.firstElementChild){e.preventDefault();list.firstElementChild.click()}if(e.key==='Escape'&&input.value){e.preventDefault();e.stopPropagation();input.value='';refresh()}});
  dlg.addEventListener('close',()=>{input.value='';refresh()});
  mark('general');
}
`+source.slice(end);
 return source;
}
module.exports={derive};
if(require.main===module){fs.writeFileSync(process.argv[3],derive(fs.readFileSync(process.argv[2],'utf8')))}
