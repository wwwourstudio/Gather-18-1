'use strict';
const fs=require('fs'),path=require('path'),http=require('http'),assert=require('assert/strict'),{spawn}=require('child_process');
const root=path.resolve(__dirname,'..'),{chromium}=require('playwright');
const check=(label,value)=>{assert.ok(value,label);console.log('PASS '+label)};
(async()=>{const port=await new Promise(r=>{let s=http.createServer();s.listen(0,'127.0.0.1',()=>{let n=s.address().port;s.close(()=>r(n))})}),base='http://127.0.0.1:'+port;const src="const net=require('node:net');const listen=net.Server.prototype.listen;net.Server.prototype.listen=function(...a){if(typeof a[0]==='number'){if(typeof a[1]==='string')a[1]='127.0.0.1';else a.splice(1,0,'127.0.0.1')}return listen.apply(this,a)};global.fetch=async()=>{throw Error('fixture server external fetch denied')};require('./server.js')";const server=spawn(process.execPath,['-e',src],{cwd:root,env:{PATH:process.env.PATH,HOME:'/tmp',PORT:String(port),NO_STORE_PERSIST:'1',GATHER_RELAY:'off'},stdio:'ignore'});let browser;try{
for(let i=0;i<100;i++){try{if((await fetch(base+'/health')).ok)break}catch{}if(i===99)throw Error('server start');await new Promise(r=>setTimeout(r,100))}
browser=await chromium.launch({...(process.env.GATHER_CHROMIUM ? {executablePath:process.env.GATHER_CHROMIUM} : {}),args:['--no-sandbox','--mute-audio']});
async function page(width){const ctx=await browser.newContext({viewport:{width,height:width<500?844:900},serviceWorkers:'block'}),p=await ctx.newPage(),errors=[],requests=[],attempts=[];p.on('pageerror',e=>errors.push(e.message));p.on('response',r=>{let u=new URL(r.url());if(u.origin===base&&u.pathname.startsWith('/api/'))requests.push([u.searchParams.get('action'),r.status()])});
await p.addInitScript(()=>{localStorage.setItem('gather:startCam','false');localStorage.setItem('gather:startMic','false');for(const f of ['getUserMedia','getDisplayMedia'])if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,f,{value:async()=>{throw new DOMException('Inert fixture','NotAllowedError')}})});
await p.routeWebSocket(/.*/,ws=>ws.close());await p.route('**/*',r=>{let req=r.request(),u=new URL(req.url());if(u.origin!==base)return r.abort();
if(u.pathname==='/api/ai')attempts.push('ai');
if(req.method()==='POST'&&u.searchParams.get('action')==='send'&&req.postDataJSON()?.ops?.some(o=>o.type==='chat'||o.type==='state'&&Object.hasOwn(o.state||{},'poll')))attempts.push('send');
let act=u.searchParams.get('action')||'';if(req.method()==='POST'&&(/^\/api\/(ai|video|music|research|upload-doc|payments|pay|checkout)(\/|$)/.test(u.pathname)||/^(live|relay|wshopbuy|wconfirm|wsam|notify|subscribe|faceEnroll|faceLogin|faceVerify|wcartbuy)$/.test(act)))return r.abort();
if(act==='send'){let data=req.postDataJSON();if(data.ops?.some(o=>o.type==='state'&&o.state?.live?.on||o.type==='recording'&&o.on))return r.abort()}
if(act==='wsend'&&req.method()==='POST'){let data=req.postDataJSON();if(!['vote','chat'].includes(data.type))return r.abort()}
return r.continue()});return {p,ctx,errors,requests,attempts}}
async function hostJoin(f,width){let p=f.p;await p.goto(base+'/');await p.waitForFunction(()=>!!window.__gather);await p.locator('#userBtn').click();if(await p.locator('#umSignUpBtn').isVisible())await p.locator('#umSignUpBtn').click();else{await p.locator('#acctDlg').waitFor({state:'visible'});await p.locator('#acTabs [data-ac=up]').click()}await p.locator('#acName').fill('Synthetic host');await p.locator('#acEmail').fill('studio-chat-'+width+'@example.invalid');await p.locator('#acPass').fill('synthetic-only-password-123!');await p.locator('#acAgree').check();await p.locator('#acGo').click();await p.locator('#acIn').waitFor({state:'visible'});await p.locator('#acctDlg .modal-close').click();await p.locator('#enterStage').click();await p.locator('#wizDlg').waitFor({state:'visible'});await p.locator('#wTitle').fill('Synthetic Studio');await p.locator('#wOptPrivacy').selectOption('public');await p.locator('#wOptAutoRec').uncheck();await p.locator('#wOptCountdown').uncheck();await p.locator('#wGo').click();await p.locator('#enterDlg').waitFor({state:'visible'});if(await p.locator('#faceSafetyChk').isEnabled()&&await p.locator('#faceSafetyChk').isChecked())await p.locator('#faceSafetyChk').uncheck();await p.locator('#enterName').fill('Synthetic host');await p.locator('#enterGo').click();await p.waitForFunction(()=>!!window.__gather?.studio&&!document.querySelector('#enterDlg').open);if(await p.locator('#inviteDlg').isVisible())await p.keyboard.press('Escape');check(width+' actual signed-in host, no live broadcast',await p.evaluate(()=>window.__gather.host===window.__gather.id&&!window.__gather.state.live?.on));}
async function guestJoin(f,code){let p=f.p;await p.goto(base+'/s/'+code);await p.locator('#enterDlg').waitFor({state:'visible'});await p.locator('#enterName').fill('Synthetic guest');if(await p.locator('#faceSafetyChk').isEnabled()&&await p.locator('#faceSafetyChk').isChecked())await p.locator('#faceSafetyChk').uncheck();await p.locator('#grAudioOnlyWrap').waitFor({state:'visible'});await p.locator('#grAudioOnlyChk').check();const requestProducer=p.locator('#enterProducerChk');await requestProducer.waitFor({state:'visible'});await requestProducer.check();await p.locator('#enterGo').click();await p.waitForFunction(()=>!!window.__gather?.studio&&!document.querySelector('#enterDlg').open);check('genuine separately joined guest cannot self-grant Producer',await p.evaluate(()=>window.__gather.host!==window.__gather.id&&window.__gather.state.roles?.[window.__gather.id]!=='producer'&&document.body.classList.contains('is-guest')))}
for(const width of [390,1280]){
 const host=await page(width);await hostJoin(host,width);let p=host.p,code=await p.evaluate(()=>window.__gather.studio);
 const guest=await page(width),g=guest.p;await guestJoin(guest,code);
 // New compact navigation is the actual user path, not clicking hidden legacy rails.
 for(const [item,panel] of [['audience','show'],['ai','ai'],['gaming','gaming'],['analytics','analytics'],['control','controller']]){
   await p.locator('#studioMoreViews').selectOption(item);
   await p.locator('#side .panel[data-panel='+panel+']').waitFor({state:'visible'});
   check(width+' host visible More opens '+item,await p.locator('#side .panel[data-panel='+panel+']').isVisible());
 }
 check(width+' guest lacks host More and production rundown',!(await g.locator('#studioMoreViews').isVisible())&&!(await g.locator('#rundownDeckTab').isVisible()));
 // Host switches to current real People deck, then grants a specific human collaborator.
 await p.locator('.rail-btn[data-tab=chat]').click();
 if(await p.locator('#deckToggle').getAttribute('aria-expanded')==='false')await p.locator('#deckToggle').click();
 await p.locator('#deckTabPeople').click();await p.locator('#peopleDeckLayer.on').waitFor({state:'visible'});
 const guestId=await g.evaluate(()=>window.__gather.id);
 const crew=p.locator('#crewList .crew-card[data-id="'+guestId+'"]');
 await crew.waitFor({state:'visible'});await crew.hover();await crew.locator('.ct-producer').click();
 await g.waitForFunction(()=>window.__gather.state.roles?.[window.__gather.id]==='producer');
 check(width+' host grants actual collaborator role',await g.evaluate(()=>window.__gather.state.roles[window.__gather.id]==='producer'&&window.__gather.host!==window.__gather.id));
 // Host opens normal rundown and adds one synthetic segment, collaborator receives it.
 if(await p.locator('#deckToggle').getAttribute('aria-expanded')==='false')await p.locator('#deckToggle').click();
 await p.locator('#rundownDeckTab').click();
 await p.locator('#rosTitle').fill('Synthetic rundown');await p.locator('#rosAddBtn').click();
 await p.locator('#rosList .ros-item').waitFor({state:'visible'});
 if(await g.locator('#deckToggle').getAttribute('aria-expanded')==='false')await g.locator('#deckToggle').click();
 await g.locator('#rundownDeckTab').click();
 await g.locator('#rosList .ros-item').waitFor({state:'visible'});
 check(width+' explicitly invited collaborator accesses actual synchronized rundown',await g.locator('#rosList').textContent().then(x=>x.includes('Synthetic rundown')));
 // Return to People and revoke via same actual host control.
 await p.locator('#deckTabPeople').click();await crew.hover();await crew.locator('.ct-producer').click();
 await g.waitForFunction(()=>window.__gather.state.roles?.[window.__gather.id]!=='producer');
 check(width+' host revocation removes production rundown',!(await g.locator('#rundownDeckTab').isVisible()));
 check(width+' no AI calls/runtime errors',!host.attempts.includes('ai')&&!guest.attempts.includes('ai')&&host.errors.length===0&&guest.errors.length===0);
 await guest.ctx.close();await host.ctx.close();
}
}finally{await browser?.close();server.kill()}})().catch(e=>{console.error(e);process.exitCode=1});
