const {spawn}=require('child_process'),http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert/strict'),crypto=require('crypto');
const candidate=path.resolve(__dirname),root=path.resolve(candidate,'../gather-repair'),{chromium}=require(path.join(root,'node_modules/playwright'));
const staticFiles=new Map(['app.js','index.html','chat-tools.js','chat-tools.css','studio-tools.js','designer.js','static-cover.js','audience-panel.css','panels.js','assistant.js','producer.js','sam-chat.js','gaming-panel.css','live-events.js'].map(n=>['/'+n,fs.readFileSync(path.join(candidate,'public',n))]));
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
let n=0; function check(name,pass){assert.ok(pass,name);console.log('PASS '+name);n++}
(async()=>{const port=await new Promise(r=>{const s=http.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p))})}),base='http://127.0.0.1:'+port;
const serv=spawn(process.execPath,['server.js'],{cwd:root,env:{PATH:process.env.PATH,HOME:process.env.HOME,PORT:String(port),NO_STORE_PERSIST:'1',ALLOW_ANON_STUDIOS:'1',GATHER_RELAY:'off'},stdio:'ignore'});let browser;
try{
 for(let i=0;i<100;i++){try{if((await fetch(base+'/health')).ok)break}catch{}if(i===99)throw Error('server start');await new Promise(r=>setTimeout(r,100))}
 browser=await chromium.launch({executablePath:process.env.GATHER_CHROMIUM||'/tmp/chromium',args:['--no-sandbox','--mute-audio']});
 const mapping={stage:'layouts',brand:'brand',clips:'highlights',analytics:'analytics',gaming:'gaming',audience:'show',shop:'shop',ai:'ai',control:'controller'};
 for(const width of (process.env.GATHER_WIDTHS||'320,390,768,1280,1920').split(',').map(Number)){
  const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'}),p=await ctx.newPage();let errors=[],post=0,mediaCalls=0,wsWrites=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('websocket',ws=>ws.on('framesent',({payload})=>{try{const m=JSON.parse(String(payload));wsWrites.push({type:m.type,act:m.act})}catch{}}));
  await p.addInitScript(({width})=>{if(width===320)localStorage.setItem('gather:streamType',JSON.stringify('gamer'));localStorage.setItem('gather:startMic','false');localStorage.setItem('gather:startCam','false');window.__mediaAttempts=0;for(const fn of ['getUserMedia','getDisplayMedia'])if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,fn,{value:async()=>{window.__mediaAttempts++;throw new DOMException('Inert fixture','NotAllowedError')}})},{width});
  await p.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin!==base)return r.abort();if(r.request().method()==='POST'&&/^\/api\/(ai|music|video|research|upload-doc|pay|checkout)(\/|$)/.test(u.pathname))post++;const f=staticFiles.get(u.pathname)||((u.pathname==='/'||u.pathname.startsWith('/s/'))&&r.request().isNavigationRequest()?staticFiles.get('/index.html'):null);if(f)return r.fulfill({contentType:u.pathname.endsWith('.css')?'text/css':u.pathname.endsWith('.js')?'application/javascript':'text/html',body:f});return r.continue()});
  await p.routeWebSocket(/.*/,ws=>ws.url().startsWith(base.replace('http','ws')+'/ws/room')?ws.connectToServer():ws.close());
  await p.goto(base+'/');await p.click('#enterStage');await p.click('#wGo');await p.waitForSelector('#enterDlg[open]');await p.fill('#enterName','Inert Chat widget fixture');if(await p.locator('#faceSafetyChk').isEnabled()&&await p.locator('#faceSafetyChk').isChecked())await p.uncheck('#faceSafetyChk');await p.click('#enterGo');
  await p.waitForFunction(()=>!!window.__gather?.studio&&!document.querySelector('#enterDlg')?.open,null,{timeout:15000});await p.waitForSelector('#chatStudioTools:visible');if(width===320)check('actual new gamer studio starts in Chat without auto-navigation',await p.evaluate(()=>window.__gather.state.streamType==='gamer'&&window.__gather.tab==='chat'));await p.locator('[data-tab="chat"]').click();await p.waitForTimeout(300);
  check(width+' real Chat has nine widgets and exactly one composer',await p.locator('#side .panel[data-panel="chat"] #chatStudioTools button[data-chat-tool]').count()===9&&await p.locator('#chatForm').count()===1);
  const compact=await p.evaluate(()=>({closed:!document.querySelector('#chatStudioTools').open,filterHidden:getComputedStyle(document.querySelector('#chatFilter')).display==='none',startersHidden:document.querySelector('#samStarters').hidden,synergyHidden:getComputedStyle(document.querySelector('[data-panel="chat"] .panel-synergy')).display==='none'}));console.log('compact '+width+' '+JSON.stringify(compact));check(width+' concise launcher starts collapsed and hides redundant pills',Object.values(compact).every(Boolean));
  const filter=p.locator('#chatCompactFilter');check(width+' real compact filter options',await filter.locator('option').count()===7);await filter.focus();await filter.press('Home');await filter.press('ArrowDown');await filter.press('Enter');await p.waitForFunction(()=>document.querySelector('#chatFilter [data-f="q"]').getAttribute('aria-selected')==='true');check(width+' compact keyboard filter delegates to existing Questions tab',true);await filter.selectOption('all');
  await p.locator('#chatInput').fill('Unsent fixture draft');
  const sphere=p.locator('#samBtn');check(width+' small Producer sphere visible, honest idle and not animated',await sphere.isVisible()&&await p.evaluate(()=>document.querySelector('#samBtn').textContent.includes('Producer')&&getComputedStyle(document.querySelector('#samBtn .orb')).animationName==='none'));
  await sphere.focus();await p.keyboard.press('Enter');await p.locator('[data-panel="ai"] .chat-tool-return').waitFor({state:'visible'});check(width+' Producer sphere opens actual disconnected panel',await p.textContent('#aiTitle')==='Producer'&&/not connected/i.test(await p.textContent('#aiSub')));await p.locator('[data-panel="ai"] .chat-tool-return').focus();await p.keyboard.press('Enter');check(width+' Producer returns to sphere without replacing manual draft',await p.evaluate(()=>document.activeElement?.id==='samBtn')&&await p.locator('#chatInput').inputValue()==='Unsent fixture draft');
  const launcher=p.locator('#chatStudioTools > summary');await launcher.focus();await p.keyboard.press('Enter');await p.waitForFunction(()=>document.querySelector('#chatStudioTools').open);

  const original=await p.evaluate(()=>({shop:JSON.stringify(window.__gather.state.shop),elements:JSON.stringify(window.__gather.state.elements),mic:window.__mediaAttempts})); const writesAt=wsWrites.length;
  check(width+' card grid fits Chat without horizontal clipping',await p.evaluate(()=>{const grid=document.querySelector('.chat-studio-tools-grid'),r=grid.getBoundingClientRect();return grid.scrollWidth<=grid.clientWidth+2&&[...grid.children].every(c=>{const q=c.getBoundingClientRect();return q.left>=r.left-1&&q.right<=r.right+1&&q.height>=44})}));
  if(width<=900){
    await p.locator('#chatStudioTools').scrollIntoViewIfNeeded();
    check(width+' expanded Chat workspace has enough visible area for full widget',await p.evaluate(()=>{const d=document.querySelector('#chatStudioTools');const r=d.getBoundingClientRect();return r.height>=280&&r.top>=0&&r.bottom<=innerHeight+1}));
    const summary=p.locator('#chatStudioTools > summary');await summary.focus();await p.keyboard.press('Enter');await p.waitForFunction(()=>!document.querySelector('#chatStudioTools').open);check(width+' keyboard collapse releases expanded layout',await p.evaluate(()=>document.querySelector('#chatStudioTools').getBoundingClientRect().height<75&&getComputedStyle(document.querySelector('.chat-studio-tools-grid')).display==='none'));await summary.focus();await p.keyboard.press('Enter');await p.waitForFunction(()=>document.querySelector('#chatStudioTools').open);
  }
  check(width+' Dojo card explicitly unavailable',/not connected/i.test(await p.locator('[data-chat-tool="ai"]').textContent()));
  if(width===390||width===1280)await p.locator('#chatStudioTools').screenshot({path:path.join(candidate,'chat-'+width+'.png')});
  for(const [card,expected] of Object.entries(mapping)){
   const b=p.locator('[data-chat-tool="'+card+'"]');await b.focus();await p.keyboard.press('Enter');
   const panel=p.locator('#side .panel[data-panel="'+expected+'"]');await panel.waitFor({state:'visible'});
   const back=panel.locator('.chat-tool-return');await back.waitFor({state:'visible'});
   check(width+' '+card+' expands real '+expected+' and focuses inside',await p.evaluate(expected=>document.activeElement?.closest('.panel')?.dataset.panel===expected,expected));
   if(card==='shop'){
    const links=panel.locator('[data-shop-jump]');await p.waitForFunction(()=>[...document.querySelectorAll('#shopWorkspaceNav [data-shop-jump]')].every(b=>!b.disabled));
    check(width+' all five real Shop sections and QR route',await links.count()===5&&await panel.locator('[data-shop-watch-qr]').count()===1);
    for(const key of ['shop-items','shop-sales','shop-orders','shop-promos','shop-shopify']){
      const button=panel.locator('[data-shop-jump="'+key+'"]');await button.focus();await p.keyboard.press('Enter');
      check(width+' Shop keyboard jump '+key,await p.evaluate(key=>{const d=document.querySelector('[data-panel="shop"] details[data-sec="'+key+'"]');return d?.open&&document.activeElement===d.querySelector('summary')},key));
    }
    const finder=panel.locator('.ph-find input');const hideJump=await p.evaluate(()=>{const input=document.querySelector('[data-panel="shop"] .ph-find input'),sec=document.querySelector('[data-panel="shop"] details[data-sec="shop-items"]');input.value='No matching fixture needle';input.dispatchEvent(new Event('input',{bubbles:true}));const wasHidden=sec.hidden;document.querySelector('[data-shop-jump="shop-items"]').click();return wasHidden&&!sec.hidden&&input.value===''&&document.activeElement===sec.querySelector('summary')});check(width+' explicit Shop jump clears only hiding Shop finder',hideJump);await panel.locator('[data-shop-jump="shop-orders"]').focus();await p.keyboard.press('Enter');
    check(width+' complete order status filter fits',await p.evaluate(()=>{const e=document.querySelector('#ordFilter');const rr=e.getBoundingClientRect();return e.scrollWidth<=e.clientWidth+2&&[...e.children].every(c=>{const r=c.getBoundingClientRect();return r.left>=rr.left-1&&r.right<=rr.right+1&&r.height>=36})}));
    const qr=panel.locator('[data-shop-watch-qr]');await qr.focus();await p.keyboard.press('Enter');await p.locator('[data-panel="show"] .chat-tool-return').waitFor({state:'visible'});
    check(width+' QR route focuses existing manual stage QR control, no apply',await p.evaluate(()=>document.activeElement?.id==='wpCard'&&window.__gather.state.elements.every(e=>e.type!=='callin')));
    await p.locator('[data-panel="show"] .chat-tool-return').focus();await p.keyboard.press('Enter');
   }else{await back.focus();await p.keyboard.press('Enter')}
   await p.locator('#chatStudioTools').waitFor({state:'visible'});await p.waitForFunction(card=>document.activeElement?.dataset.chatTool===card,card,{timeout:5000});
   check(width+' returns focus to '+card,await p.evaluate(card=>document.activeElement?.dataset.chatTool===card,card));
  }
  if(width===390){
    await p.evaluate(()=>{const S=window.__gather;window.__fixtureShop=S.state.shop;S.state.shop={...(S.state.shop||{}),items:[{id:'fixture-only',title:'Inert product'}],pinned:'fixture-only'};document.querySelector('#chatStudioTools > summary').focus()});
    await p.waitForFunction(()=>document.querySelector('[data-chat-tool="shop"]').textContent.includes('1 product · featured'));
    check('390 real widget reads synthetic featured-product state without pin action',true);
    await p.evaluate(()=>{window.__gather.state.shop=window.__fixtureShop;document.querySelector('#chatInput').focus();document.querySelector('#chatStudioTools > summary').focus()});
  }
  check(width+' unsent manual draft preserved',await p.locator('#chatInput').inputValue()==='Unsent fixture draft');
  check(width+' no media or shop/stage mutation triggered',await p.evaluate(o=>o.shop===JSON.stringify(window.__gather.state.shop)&&o.elements===JSON.stringify(window.__gather.state.elements)&&o.mic===window.__mediaAttempts,original));
  if(width===390){
    const code=await p.evaluate(()=>window.__gather.studio);const guest=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'}),gp=await guest.newPage();
    await gp.addInitScript(()=>{localStorage.setItem('gather:startMic','false');localStorage.setItem('gather:startCam','false');for(const fn of ['getUserMedia','getDisplayMedia'])if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,fn,{value:async()=>{throw new DOMException('Inert guest fixture','NotAllowedError')}})});
    await gp.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin!==base)return r.abort();const f=staticFiles.get(u.pathname)||((u.pathname==='/'||u.pathname.startsWith('/s/'))&&r.request().isNavigationRequest()?staticFiles.get('/index.html'):null);if(f)return r.fulfill({contentType:u.pathname.endsWith('.css')?'text/css':u.pathname.endsWith('.js')?'application/javascript':'text/html',body:f});return r.continue()});await gp.routeWebSocket(/.*/,ws=>ws.url().startsWith(base.replace('http','ws')+'/ws/room')?ws.connectToServer():ws.close());
    await gp.goto(base+'/s/'+code);await gp.waitForSelector('#enterDlg[open]');await gp.fill('#enterName','Inert invited guest');if(await gp.locator('#faceSafetyChk').isEnabled()&&await gp.locator('#faceSafetyChk').isChecked())await gp.uncheck('#faceSafetyChk');await gp.locator('#grAudioOnlyWrap').waitFor({state:'visible'});await gp.locator('#grAudioOnlyChk').check();await gp.click('#enterGo');
    await gp.waitForFunction(()=>!!window.__gather?.studio&&window.__gather.phase==='online'&&!document.querySelector('#enterDlg')?.open,null,{timeout:15000});
    check('390 genuine separately joined inert guest has ordinary Chat and no new admin widget/sphere',await gp.evaluate(()=>window.__gather.host!==window.__gather.id&&document.body.classList.contains('is-guest')&&document.querySelector('#chatStudioTools').hidden&&document.querySelector('#samBtn').hidden&&!document.querySelector('[data-panel="chat"]').hidden&&document.querySelector('#chatInput').getClientRects().length>0&&[...document.querySelectorAll('#chatCompactFilter option')].filter(o=>['paid','ai'].includes(o.value)).every(o=>o.hidden&&o.disabled)));
    check('390 new widget direct handler fails closed for genuine inert guest',await gp.evaluate(()=>{document.querySelector('[data-chat-tool="shop"]').click();document.querySelector('#samBtn').click();return !document.querySelector('[data-panel="chat"]').hidden&&document.querySelector('[data-panel="shop"]').hidden&&document.querySelector('[data-panel="ai"]').hidden}));
    await guest.close();
  }
  // role guard on synthetic local state; no network or actual customer data.
  await p.evaluate(()=>{window.__gather.host='synthetic-other-host';document.body.classList.add('is-guest')});await p.waitForSelector('#chatStudioTools',{state:'hidden'});
  check(width+' guest cannot see host widgets',!(await p.locator('#chatStudioTools').isVisible()));
  check(width+' no AI/payment endpoint POST or runtime exception',post===0&&errors.length===0);
  console.log('WS after navigation '+width+' '+JSON.stringify(wsWrites.slice(writesAt).filter(m=>m.type==='sales'||m.type==='orders')));
  await ctx.close();
 }
 console.log(JSON.stringify({checks:n,hashes:Object.fromEntries([...staticFiles].map(([k,v])=>[k,hash(v)]))}));
}finally{await browser?.close();serv.kill()}
})().catch(e=>{console.error(e);process.exitCode=1});

