const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]),candidateCSS=fs.readFileSync(process.argv[3],'utf8'),candidateJS=fs.readFileSync(process.argv[4],'utf8');
const {chromium}=require(path.join(root,'node_modules/playwright'));
const src=path.join(root,'public');
const h=fs.readFileSync(path.join(src,'index.html'),'utf8'),css=fs.readFileSync(path.join(src,'style.css'),'utf8'),panels=fs.readFileSync(path.join(src,'panels.js'),'utf8'),app=fs.readFileSync(path.join(src,'app.js'),'utf8');
const apply=app.slice(app.indexOf('function applyAudienceSub(sub)'),app.indexOf("document.addEventListener('gather:aud-jump'"));
const panelNames=['show','polls','gaming','shop','layouts','scene-ai','brand','overlays','music','controller','highlights','analytics','ai','chat'];
const groups=['watch','viewers','supers','stage','polls'];
const fixture=h.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace('<body class="pre">','<body class="is-host">').replace('</body>',()=>`<script type="module">
import {initPanels,refreshSections} from '/panels.js';
document.querySelector('#boot')?.remove();document.documentElement.classList.remove('booting');document.querySelectorAll('.main > :not(.side), #dock').forEach(e=>e.style.pointerEvents='none');
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)],S={audSub:'watch'};
${apply}
window.fixtureSelect=(name)=>{if(name.startsWith('show:'))applyAudienceSub(name.slice(5));else $$('.panel').forEach(p=>p.hidden=p.dataset.panel!==name)};
function setTab(name){window.fixtureSelect(name)}
document.addEventListener('gather:aud-jump',e=>applyAudienceSub(e.detail.group));document.addEventListener('gather:aud-sync',()=>applyAudienceSub(S.audSub));
for(const b of $$('.aud-seg [data-aud]'))b.addEventListener('click',()=>applyAudienceSub(b.dataset.aud));
for(const b of $$('.look-seg [data-look]'))b.addEventListener('click',()=>window.fixtureSelect(b.dataset.look));
localStorage.setItem('gather:panelFocus','false');
initPanels({});refreshSections();window.fixtureSelect('show:watch');
window.fixtureClicks=[];document.addEventListener('click',e=>{const b=e.target.closest('button');if(b?.id)window.fixtureClicks.push(b.id)},true);
$('#wpUrl').textContent='https://example.invalid/w/synthetic-audience-fixture';$('#wpHost').textContent='example.invalid/w/';
window.fixtureReady=true;
</script></body>`);
(async()=>{
 const browser=await chromium.launch({executablePath:'/tmp/chromium',args:['--no-sandbox','--mute-audio']});
 const results=[];let checks=0;const ok=(name,c)=>{checks++;assert.ok(c,name)};
 try{
 for(const width of [320,390,768,1280,1920]){
  for(const kind of ['baseline','candidate']){
   const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce',serviceWorkers:'block'});
   const page=await context.newPage();const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('PAGE',e.message)});
   await page.route('**/*',async route=>{
    const u=new URL(route.request().url());if(u.hostname!=='gather.fixture')return route.abort();
    if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:fixture.replace('<link rel="stylesheet" href="/style.css?v=20261219d">',kind==='candidate'?'<link rel="stylesheet" href="/style.css?v=20261219d"><link rel="stylesheet" href="/audience-panel.css">':'<link rel="stylesheet" href="/style.css?v=20261219d">')});
    if(u.pathname==='/style.css')return route.fulfill({contentType:'text/css',body:css});
    if(['/tokens.css','/ui.css','/panels.css'].includes(u.pathname))return route.fulfill({contentType:'text/css',body:fs.readFileSync(path.join(src,u.pathname.slice(1)),'utf8')});
    if(u.pathname==='/audience-panel.css')return route.fulfill({contentType:'text/css',body:candidateCSS});
    if(u.pathname==='/panels.js')return route.fulfill({contentType:'application/javascript',body:kind==='candidate'?candidateJS:panels});
    if(u.pathname==='/ui.js')return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(src,'ui.js'),'utf8')});
    if(u.pathname==='/icons.svg')return route.fulfill({contentType:'image/svg+xml',body:fs.readFileSync(path.join(src,'icons.svg'),'utf8')});
    return route.abort();
   });
   await page.goto('http://gather.fixture/');await page.waitForFunction(()=>window.fixtureReady===true,{}, {timeout:7000});
   const measure=async()=>page.evaluate(()=>{
    const p=[...document.querySelectorAll('#side > .panel')].find(x=>!x.hidden),tools=p?.querySelector('.ph-tools'),nav=tools?.querySelector('.ph-scroll-nav,.ph-chips'),find=tools?.querySelector('.ph-find'),rows=nav?[...nav.querySelectorAll('button:not([hidden])')]:[];
    const box=e=>e?e.getBoundingClientRect():null, nr=box(nav),pr=box(p);
    const hiddenText=rows.filter(b=>b.scrollWidth>b.clientWidth+2).length;
    const clipped=nr?rows.filter(b=>{const r=box(b);return r.left<nr.left-2||r.right>nr.right+2}).length:0;
    return {panel:p?.dataset.panel,panelWidth:pr?.width||0,findWidth:box(find)?.width||0,findHeight:box(find)?.height||0,toolsHeight:box(tools)?.height||0,navWidth:nr?.width||0,navOverflow:nav?Math.max(0,nav.scrollWidth-nav.clientWidth):0,clipped,hiddenText,bodyOverflow:p?.querySelector('.panel-body')?Math.max(0,p.querySelector('.panel-body').scrollWidth-p.querySelector('.panel-body').clientWidth):0};
   });
   const perPanel=[];
   for(const name of panelNames){await page.evaluate(n=>window.fixtureSelect(n),name==='show'?'show:watch':name);perPanel.push(await measure())}
   await page.evaluate(()=>window.fixtureSelect('show:watch'));
   const groupData=[];
   for(const g of groups){
    const active=page.locator('#side > .panel:not([hidden])');await active.locator('.aud-seg button[data-aud="'+g+'"]').evaluate(b=>b.click());
    const m=await measure();const info=await page.evaluate(()=>{const p=[...document.querySelectorAll('#side > .panel')].find(x=>!x.hidden);return {ids:[...p.querySelectorAll('details.psec:not([hidden])')].map(d=>d.dataset.sec),active:p.querySelector('.aud-seg [aria-selected=true]')?.dataset.aud,selected:p.dataset.panel,controlIds:[...p.querySelectorAll('button[id],input[id],select[id],textarea[id]')].map(x=>x.id).sort()}});
    groupData.push({g,...m,...info});
    ok(kind+' group '+g+' selected '+width,info.active===g&&info.selected===(g==='polls'?'polls':'show'));
   }
   if(kind==='candidate'){
    for(const a of groupData){ok('all Audience tabs visible horizontally '+width+a.g,a.navOverflow<=2&&a.clipped===0&&a.hiddenText===0)}
    for(const a of perPanel.filter(x=>x.panel!=='chat')){ok('shared nav horizontal fit '+width+a.panel,a.navOverflow<=2&&a.clipped===0&&a.hiddenText===0)}
    await page.evaluate(()=>window.fixtureSelect('show:watch'));
    const p=page.locator('[data-panel=show]');const search=p.locator('.ph-find input');await search.fill('Permanent name');
    ok('actual settings search finds Watch '+width,await p.locator('details[data-sec=watch]').isVisible()&&await p.locator('details[data-sec=schedule]').isHidden());
    await search.press('Escape');ok('Escape restores current group '+width,await p.locator('details[data-sec=schedule]').isVisible()&&await p.locator('details[data-sec=supers]').isHidden());
    await search.fill('Permanent name');await p.locator('.aud-seg button[data-aud=viewers]').click();ok('tab switch clears stale search '+width,(await search.inputValue())===''&&await p.locator('details[data-sec=viewers]').isVisible());
    await p.locator('.ph-fold-btn').click();ok('Fold all works '+width,await p.locator('details.psec:not([hidden])[open]').count()===0);
    await p.locator('.ph-fold-btn').click();ok('Open all works '+width,await p.locator('details.psec:not([hidden])[open]').count()>0);
    await p.locator('.aud-seg button[data-aud=viewers]').focus();await page.keyboard.press('End');await page.waitForTimeout(40);
    ok('keyboard End selects Polls and focuses visible counterpart '+width,await page.locator('[data-panel=polls]').isVisible()&&await page.evaluate(()=>document.activeElement?.dataset.aud==='polls'));
    await page.keyboard.press('Home');await page.waitForTimeout(40);
    ok('keyboard Home selects Watch and focuses counterpart '+width,await p.isVisible()&&await page.evaluate(()=>document.activeElement?.dataset.aud==='watch'));
    await p.locator('#audCmdHub summary').evaluate(e=>{if(!e.parentElement.open)e.click()});
    for(const id of ['audQuickCopy','audQuickQr','audQuickHype','audQuickWelcome'])await page.locator('#'+id).click();
    ok('existing quick controls reached inertly '+width,await page.evaluate(()=>['audQuickCopy','audQuickQr','audQuickHype','audQuickWelcome'].every(x=>window.fixtureClicks.includes(x))));
    await p.locator('details[data-sec=watch] > summary').evaluate(e=>{if(!e.parentElement.open)e.click()});
    ok('watch URL fully wraps '+width,await page.locator('#wpUrl').evaluate(e=>e.scrollWidth<=e.clientWidth+2));
   }
   ok(kind+' no page errors '+width,errors.length===0);
   results.push({width,kind,perPanel,groupData,errors});
   await context.close();
  }
 }
 for(const width of [320,390,768,1280,1920]){
  const a=results.find(r=>r.width===width&&r.kind==='baseline'),b=results.find(r=>r.width===width&&r.kind==='candidate');
  for(const ga of a.groupData){const gb=b.groupData.find(x=>x.g===ga.g);ok('all exact controls preserved '+width+ga.g,JSON.stringify(ga.controlIds)===JSON.stringify(gb.controlIds))}
 }
 console.log(JSON.stringify({checks,results},null,2));
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
