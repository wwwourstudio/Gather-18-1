'use strict';
const {spawn}=require('child_process'),http=require('http'),path=require('path'),fs=require('fs'),assert=require('assert/strict');
const root=path.resolve(__dirname,'../gather-ai-boundary-current'),{chromium}=require(path.join(root,'node_modules/playwright'));
const actualApp=path.resolve(__dirname,'../gather-dojo-connected-fixture/public/app.js');
const mode=process.argv[2]||'baseline',widths=(process.env.WIDTHS||'390,1280').split(',').map(Number);
const panelRoutes=[['chat','chat'],['look','layouts'],['brand','brand'],['look','scene-ai'],['look','overlays'],['look','music'],['clips','highlights'],['analytics','analytics'],['gaming','gaming'],['audience','show'],['shop','shop'],['ai','ai'],['control','controller']];
const metrics=[];let checks=0,stage='boot';const pass=(name,x)=>{assert.ok(x,name);checks++;console.log('PASS '+name)};
(async()=>{
 const port=await new Promise(resolve=>{const s=http.createServer();s.listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>resolve(n))})}),base='http://127.0.0.1:'+port;
 const bootstrap="const net=require('node:net');const listen=net.Server.prototype.listen;net.Server.prototype.listen=function(...a){if(typeof a[0]==='number'){if(typeof a[1]==='string')a[1]='127.0.0.1';else a.splice(1,0,'127.0.0.1')}return listen.apply(this,a)};global.fetch=async()=>{throw Error('fixture server external fetch denied')};require('./server.js')";
 const server=spawn(process.execPath,['-e',bootstrap],{cwd:root,env:{PATH:process.env.PATH,HOME:'/tmp',PORT:String(port),NO_STORE_PERSIST:'1',GATHER_RELAY:'off'},stdio:['ignore','ignore','pipe']});server.stderr.on('data',b=>console.log('SERVER '+b.toString().slice(0,400)));
 let browser;
 async function newPage(width){
  const ctx=await browser.newContext({viewport:{width,height:width<500?844:900},serviceWorkers:'block'}),p=await ctx.newPage(),errors=[],blocked=[],requests=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('response',r=>{const u=new URL(r.url());if(u.origin===base&&u.pathname.startsWith('/api/'))requests.push([u.pathname,u.searchParams.get('action'),r.status()])});
  await p.addInitScript(()=>{localStorage.setItem('gather:panelFocus','true');localStorage.setItem('gather:startMic','false');localStorage.setItem('gather:startCam','false');window.__fixtureMedia=0;for(const f of ['getUserMedia','getDisplayMedia'])if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,f,{value:async()=>{window.__fixtureMedia++;throw new DOMException('Inert fixture','NotAllowedError')}})});
  await p.routeWebSocket(/.*/,ws=>ws.close());
  await p.route('**/*',async r=>{
   const req=r.request(),u=new URL(req.url());if(u.origin!==base)return r.abort();
   if(u.pathname==='/app.js')return r.fulfill({contentType:'application/javascript',body:fs.readFileSync(mode==='candidate'?path.join(__dirname,'candidate-app.mjs'):actualApp)});if(mode==='candidate'&&u.pathname==='/panels.js')return r.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(__dirname,'candidate-panels.mjs'))});
   if(process.env.MERGED==='1'&&['/broadcast.js','/designer.js','/account.js','/broadcast-compact.css'].includes(u.pathname))return r.fulfill({contentType:u.pathname.endsWith('.css')?'text/css':'application/javascript',body:fs.readFileSync(path.join(__dirname,'../gather-broadcast-compact-candidate',u.pathname.slice(1)))});
   if(process.env.SHOP_ONLY==='1'&&u.pathname==='/chat-tools.js')return r.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(__dirname,'shop-chat-tools.mjs'))});
   if(process.env.MERGED==='1'&&u.pathname==='/static-brand.js')return r.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(__dirname,'../gather-static-brand-layout-candidate/static-brand.mjs'))});
   if(u.pathname==='/'||u.pathname.startsWith('/s/')){let html=fs.readFileSync(path.join(root,'public/index.html'),'utf8');if(process.env.MERGED==='1'){const a=html.indexOf('<dialog class="modal" id="wizDlg"'),b=html.indexOf('</dialog>',a)+9;html=(html.slice(0,a)+fs.readFileSync(path.join(__dirname,'../gather-broadcast-compact-candidate/wizard.html'),'utf8')+html.slice(b)).replace('</head>','<link rel="stylesheet" href="/broadcast-compact.css?v=1">\n</head>');}if(mode==='candidate')html=html.replace('</head>','<link rel="stylesheet" href="/studio-interiors-compact.css?v=2">\n</head>');return r.fulfill({contentType:'text/html',body:html});}
   if(u.pathname==='/studio-interiors-compact.css'&&mode==='candidate')return r.fulfill({contentType:'text/css',body:fs.readFileSync(path.join(__dirname,'studio-interiors-compact.css'))});
   const action=u.searchParams.get('action')||'';
   if(req.method()==='POST'&&(/^\/api\/(ai|video|music|research|upload-doc|payments|pay|checkout)(\/|$)/.test(u.pathname)||/^(live|relay|wshopbuy|wconfirm|wsam|wsend|notify|subscribe|faceEnroll|faceLogin|faceVerify|wcartbuy)$/.test(action))){blocked.push(action||u.pathname);return r.abort()}
   if(action==='send'){const data=req.postDataJSON();if(data.ops?.some(o=>o.type==='state'&&o.state?.live?.on||o.type==='recording'&&o.on)){blocked.push('live/record');return r.abort()}}
   return r.continue();
  });
  return {ctx,p,errors,blocked,requests};
 }
 async function hostJoin(f,width){
  const {p,requests}=f;await p.goto(base+'/');await p.waitForFunction(()=>!!window.__gather);
  await p.locator('#userBtn').click();if(await p.locator('#umSignUpBtn').isVisible())await p.locator('#umSignUpBtn').click();else{await p.locator('#acctDlg').waitFor({state:'visible'});await p.locator('#acTabs [data-ac=up]').click()}
  await p.locator('#acName').fill('Synthetic creator');await p.locator('#acEmail').fill(mode+'-'+width+'@example.invalid');await p.locator('#acPass').fill('SYNTHETIC-only-password-123!');await p.locator('#acAgree').check();await p.locator('#acGo').click();await p.locator('#acIn').waitFor({state:'visible'});await p.locator('#acctDlg .modal-close').click();await p.screenshot({path:path.join(__dirname,mode+'-reference-home-'+width+'.png')});pass(width+' actual fixture account signup',requests.some(r=>r[1]==='signup'&&r[2]===200));
  await p.locator('#enterStage').click();await p.locator('#wizDlg').waitFor({state:'visible'});await p.screenshot({path:path.join(__dirname,mode+'-reference-wizard-'+width+'.png')});await p.locator('#wTitle').fill('Synthetic studio fixture');if(await p.locator('#wProductionFold').count()&&!(await p.locator('#wProductionFold').evaluate(e=>e.open)))await p.locator('#wProductionFold > summary').click();await p.locator('#wOptPrivacy').selectOption('public');await p.locator('#wOptAutoRec').uncheck();await p.locator('#wOptCountdown').uncheck();await p.locator('#wGo').click();await p.locator('#enterDlg').waitFor({state:'visible'});if(await p.locator('#faceSafetyChk').isChecked())await p.locator('#faceSafetyChk').uncheck();await p.locator('#enterName').fill('Synthetic creator');await p.locator('#enterGo').click();await p.waitForFunction(()=>window.__gather?.phase==='online'&&window.__gather.studio&&!document.querySelector('#enterDlg').open,null,{timeout:15000});
  if(await p.locator('#inviteDlg').isVisible())await p.keyboard.press('Escape');
  pass(width+' real fixture owner joined, no broadcast',await p.evaluate(()=>window.__gather.host===window.__gather.id&&!window.__gather.state.live?.on));
 }
 async function openPanel(p,route,id){
  if(route==='chat'||route==='look'||route==='shop')await p.locator('.rail-btn[data-tab="'+route+'"]').click();
  else await p.locator('#studioMoreViews').selectOption(route);
  if(route==='look'&&!(await p.locator('#side .panel[data-panel="'+id+'"]').isVisible()))await p.locator('#side .panel:visible [data-look="'+id+'"]').click();
  await p.locator('#side .panel[data-panel="'+id+'"]').waitFor({state:'visible',timeout:7000});
  await p.waitForTimeout(240);
 }


 async function shopOnly(p,width){
  await openPanel(p,'shop','shop');
  const panel=p.locator('#side .panel[data-panel=shop]'),nav=p.locator('#shopWorkspaceNav'),sel=panel.locator('.ph-jump-select'),q=panel.locator('.ph-find input[type=search]');
  const rows=[['shop-items','Live catalogue'],['shop-sales','Sales this show'],['shop-orders','Orders'],['shop-promos','Coupons & bundle deals'],['shop-shopify','Connect Shopify']];
  pass(width+' one canonical section selector visible',await sel.isVisible());
  const options=await sel.locator('option').allTextContents();
  for(const [key,label] of rows){
    const old=nav.locator('[data-shop-jump="'+key+'"]'),detail=panel.locator('details[data-sec="'+key+'"]');
    pass(width+' duplicate '+key+' hidden only with canonical target',!(await old.isVisible())&&options.includes(label)&&await detail.count()===1);
    await sel.selectOption({label});await p.waitForTimeout(350);
    pass(width+' canonical '+key+' opens original details',await detail.evaluate(e=>e.open&&!e.hidden));
  }
  const item=panel.locator('details[data-sec=shop-items]');
  await sel.selectOption({label:'Live catalogue'});await p.waitForTimeout(350);const form=item.locator('details.more');if(!(await form.evaluate(e=>e.open)))await form.locator('summary').click();await p.locator('#shopTitle').fill('Synthetic unsent draft');
  await q.fill('zz-no-match-finder');await p.waitForTimeout(200);
  pass(width+' search hides replacement and restores older shortcuts',!(await sel.isVisible())&&await nav.locator('[data-shop-jump=shop-items]').isVisible());
  await nav.locator('[data-shop-jump=shop-items]').click();await p.waitForTimeout(300);
  pass(width+' old fallback clears only finder, opens catalogue',await q.inputValue()===''&&await item.evaluate(e=>e.open&&!e.hidden)&&await sel.isVisible());
  pass(width+' unsaved product draft preserved',await p.locator('#shopTitle').inputValue()==='Synthetic unsent draft');
  const qr=nav.locator('[data-shop-watch-qr]');
  pass(width+' distinct Watch link / QR still visible',await qr.isVisible());
  await qr.click();await p.locator('#side .panel[data-panel=show]').waitFor({state:'visible'});
  await p.waitForTimeout(350);console.log('QR-STATE',await p.locator('#wpCard').evaluate(e=>({disabled:e.disabled,visible:e.getClientRects().length,detail:e.closest('details').open,hidden:e.closest('[hidden]')?.outerHTML.slice(0,130),selected:document.querySelector('#side .panel[data-panel=show] [data-aud=watch]').getAttribute('aria-selected'),url:location.pathname})));pass(width+' distinct QR opens actual Audience watch panel, not external URL',await p.locator('#side .panel[data-panel=show] [data-aud=watch]').getAttribute('aria-selected')==='true'&&await p.locator('#wpCard').count()===1&&(await p.locator('#wpCard').evaluate(e=>e.closest('details').open&&!e.closest('details').hidden)));
  await openPanel(p,'shop','shop');pass(width+' Shop still navigable after QR',await panel.isVisible());
  await measure(p,'shop',width,'host');
 }

 async function actions(p,width){
  const panel=id=>p.locator('#side .panel[data-panel="'+id+'"]');
  const open=async(r,i=r)=>openPanel(p,r,i);
  const ensure=async(sec)=>{if(!(await sec.evaluate(e=>e.open)))await sec.locator(':scope>summary').click();};
  const jump=async(id,label,sec)=>{const j=panel(id).locator('.ph-jump-select');if(await j.count()){await j.selectOption({label});await p.waitForTimeout(250);pass(width+' '+id+' jump opens canonical '+label,await sec.evaluate(e=>e.open));}else await ensure(sec);};
  await open('chat');await p.locator('#chatInput').fill('Synthetic unsent draft');const filter=p.locator('#chatCompactFilter');
  if(await filter.isVisible()){const opts=await filter.locator('option').evaluateAll(a=>a.map(e=>e.value));await filter.selectOption(opts.at(-1));pass(width+' Chat message filter updates',await filter.inputValue()===opts.at(-1));}
  await open('look','layouts');const add=panel('layouts').locator('[data-sec=add]');await ensure(add);pass(width+' Stage add layer controls accessible',await add.locator('button').count()>3&&await add.locator('button').first().isVisible());
  await open('brand');const brand=panel('brand').locator('details.psec').first();await ensure(brand);pass(width+' Branding controls accessible',await brand.locator(':scope>summary').isVisible()&&await brand.evaluate(e=>e.open));
  await open('clips','highlights');const trans=p.locator('#hlTransitionSel');const choices=await trans.locator('option').evaluateAll(a=>a.map(x=>x.value));await trans.selectOption(choices.at(-1));pass(width+' Clips transition remains selectable',await trans.inputValue()===choices.at(-1));
  await open('analytics');await p.locator('#anPanelReportBtn').click();pass(width+' Analytics full report opens',await p.locator('dialog[open]').count()>0);await p.keyboard.press('Escape');
  await open('gaming');const score=panel('gaming').locator('details[data-sec=gaming-score]');await jump('gaming','Scoreboard',score);pass(width+' Gaming existing scoreboard reachable',await score.locator('button').count()>0);
  await open('audience','show');await panel('show').locator('[data-aud=polls]').click();await panel('polls').waitFor({state:'visible'});pass(width+' Audience Polls opens existing panel',await panel('polls').isVisible());
  await open('shop');const catalog=panel('shop').locator('details[data-sec=shop-items]');await jump('shop','Live catalogue',catalog);await ensure(catalog.locator('details.more'));await p.locator('#shopTitle').fill('Synthetic unsaved item');pass(width+' Shop draft editable without listing',await p.locator('#shopTitle').inputValue()==='Synthetic unsaved item');
  await open('ai');const quick=p.locator('#aiQuick');await jump('ai','Manual studio tools',quick);await p.waitForTimeout(750);
  if(mode==='candidate'){
   const btn=k=>quick.locator('[data-manual-tool="'+k+'"]');
   console.log('PRODUCER-HIT',await btn('artwork').evaluate(e=>{const r=e.getBoundingClientRect(),d=e.closest('details'),b=d.querySelector('.psec-body');return {button:r.toJSON(),section:d.getBoundingClientRect().toJSON(),body:b.getBoundingClientRect().toJSON(),sectionShrink:getComputedStyle(d).flexShrink,bodyScroll:b.scrollHeight,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.outerHTML.slice(0,150)}}));await btn('artwork').click({timeout:8000});await p.locator('#aidDlg').waitFor({state:'visible'});const labels=await p.locator('#aidTarget button').allTextContents();pass(width+' merged Artwork designer retains all four targets',labels.length===4);await p.keyboard.press('Escape');
   await btn('show-setup').click();await p.locator('#wizDlg').waitFor({state:'visible'});pass(width+' Producer opens existing Show setup',await p.locator('#wizDlg').isVisible());await p.keyboard.press('Escape');
   await btn('polls').click();await panel('polls').waitFor({state:'visible'});pass(width+' Producer manual Polls routes without sending',await panel('polls').isVisible());
   await open('ai');await jump('ai','Manual studio tools',quick);await p.waitForTimeout(750);await btn('rundown').click();pass(width+' Producer manual Run of show opens actual deck',await p.locator('#rundownDeckTab').getAttribute('aria-selected')==='true');
   pass(width+' unavailable chat summary remains disabled',await btn('summary').isDisabled());
  }
  if(await p.locator('body').evaluate(e=>!e.classList.contains('deck-closed'))&&width<=900){await p.locator('#deckToggle').click();pass(width+' manual deck can close after Run of show',await p.locator('body').evaluate(e=>e.classList.contains('deck-closed')));}
  await open('control','controller');const ctrl=p.locator('#ctrlAiDeck');await ensure(ctrl);pass(width+' Control existing director disclosure retained',await ctrl.evaluate(e=>e.open));
  await open('chat');pass(width+' unsent Chat draft retained through panels',await p.locator('#chatInput').inputValue()==='Synthetic unsent draft');
 }

 async function measure(p,id,width,role){
  const val=await p.evaluate(({id,role})=>{
   const panel=document.querySelector('#side .panel[data-panel="'+id+'"]'),body=panel.querySelector('.panel-body')||panel.querySelector('.chat-body')||panel,head=panel.querySelector('.panel-head'),rect=body.getBoundingClientRect();
   const visible=n=>{
     if(!n.getClientRects().length||getComputedStyle(n).visibility==='hidden'||getComputedStyle(n).display==='none'||n.closest('[hidden],[inert]'))return false;
     let d=n.closest('details:not([open])');while(d){if(!d.querySelector(':scope>summary')?.contains(n)&&n!==d)return false;d=d.parentElement.closest('details:not([open])');}
     return true;
   };
   const all=[...panel.querySelectorAll('button,input,select,textarea,a[href],summary')];
   const rendered=all.filter(visible);
   const visibleSection=[...panel.querySelectorAll('details.psec')].filter(visible).map(e=>({id:e.dataset.sec||e.id,title:e.querySelector('summary b')?.textContent||e.querySelector('summary')?.textContent?.trim(),open:e.open}));
   const clipped=rendered.filter(n=>{const b=n.getBoundingClientRect();return b.width>0&&(b.left<rect.left-2||b.right>rect.right+2)}).map(n=>n.id||n.textContent.trim().slice(0,35));
   const overflow=[...body.querySelectorAll('div,section,article,ul,fieldset')].filter(n=>visible(n)&&n.clientWidth>0&&n.scrollWidth>n.clientWidth+3&&getComputedStyle(n).overflowX==='visible').map(n=>({id:n.id||n.className?.toString().slice(0,45),delta:n.scrollWidth-n.clientWidth})).sort((a,b)=>b.delta-a.delta).slice(0,12);
   const cards=[...body.querySelectorAll('details.psec,.card,.glass,.raised')].filter(visible).slice(0,30).map(n=>({id:n.id||n.dataset.sec||n.className?.toString().slice(0,40),bg:getComputedStyle(n).backgroundColor,border:getComputedStyle(n).borderColor,h:Math.round(n.getBoundingClientRect().height)}));
   return {role,id,glass:{side:getComputedStyle(document.querySelector('#side')).backgroundColor,blur:getComputedStyle(document.querySelector('#side')).backdropFilter,header:getComputedStyle(head||panel).backgroundColor},scroll:Math.round(body.scrollHeight),bodyHeight:Math.round(rect.height),bodyWidth:Math.round(rect.width),bodyOverflow:Math.max(0,body.scrollWidth-body.clientWidth),headerHeight:Math.round(head?.getBoundingClientRect().height||0),all:all.length,rendered:rendered.length,disabled:rendered.filter(n=>n.disabled).length,controlIds:all.map(n=>n.id).filter(Boolean).sort(),visibleSection,clipped,overflow,cards,docOverflow:document.documentElement.scrollWidth-innerWidth};
  },{id,role});
  const dest=path.join(__dirname,mode+'-'+role+'-'+id+'-'+width+'.png');
  await p.screenshot({path:dest});metrics.push({width,...val});console.log('MEASURE '+width+' '+role+' '+id+' '+JSON.stringify({bodyHeight:val.bodyHeight,scroll:val.scroll,overflow:val.bodyOverflow,clipped:val.clipped.length,visible:val.rendered,cards:val.cards.length,sections:val.visibleSection.length}));
 }
 try{
  for(let i=0;i<120;i++){try{if((await fetch(base+'/health')).ok)break}catch{}if(i===119)throw Error('server start');await new Promise(r=>setTimeout(r,100))}
  browser=await chromium.launch({executablePath:process.env.GATHER_CHROMIUM||'/tmp/chromium',args:['--no-sandbox','--mute-audio']});
  for(const width of widths){
   const f=await newPage(width),p=f.p;stage='host '+width;await hostJoin(f,width);
   if(process.env.SHOP_ONLY==='1'){stage='shop isolated '+width;await shopOnly(p,width)}
   else if(process.env.ACTION_ONLY!=='1')for(const [route,id] of panelRoutes){stage=id+' '+width;await openPanel(p,route,id);await measure(p,id,width,'host')}
   if(process.env.ACTIONS==='1'){stage='actions '+width;await actions(p,width)}
   stage='guest '+width;const code=await p.evaluate(()=>window.__gather.studio),g=await newPage(width);await g.p.goto(base+'/s/'+code);await g.p.locator('#enterDlg').waitFor({state:'visible'});await g.p.fill('#enterName','Synthetic guest');if(await g.p.locator('#faceSafetyChk').isChecked())await g.p.uncheck('#faceSafetyChk');if(await g.p.locator('#grAudioOnlyWrap').isVisible()){await g.p.locator('#grAudioOnlyChk').check();await g.p.waitForTimeout(250);if(!(await g.p.locator('#enterGo').isEnabled())){await g.p.locator('#grAudioOnlyChk').uncheck();await g.p.locator('#grAudioOnlyChk').check()}}await g.p.locator('#enterGo').click();await g.p.waitForFunction(()=>window.__gather?.phase==='online'&&window.__gather.studio&&!document.querySelector('#enterDlg').open,null,{timeout:15000});
   pass(width+' real fixture guest has chat only',await g.p.evaluate(()=>document.body.classList.contains('is-guest')&&[...document.querySelectorAll('.rail-btn.host-only')].every(e=>!e.getClientRects().length)&&document.querySelector('#studioMoreViews').disabled&&!document.querySelector('[data-panel="chat"]').hidden));
   await measure(g.p,'chat',width,'guest');
   pass(width+' no page exceptions or blocked media/payment/AI requests',f.errors.length===0&&g.errors.length===0&&f.blocked.length===0&&g.blocked.length===0);
   await g.ctx.close();await f.ctx.close();
  }
  fs.writeFileSync(path.join(__dirname,mode+'-metrics.json'),JSON.stringify(metrics,null,2)+'\n');
  console.log('TOTAL '+checks+' '+mode);
 }catch(e){console.error('STAGE '+stage,e);process.exitCode=1}finally{await browser?.close();server.kill()}
})();
