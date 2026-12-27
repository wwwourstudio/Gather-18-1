'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{chromium}=require('playwright');
(async()=>{
 const source=fs.readFileSync(process.env.GATHER_APP_SOURCE||path.join(__dirname,'../public/app.js'),'utf8');
 const begin=source.indexOf("$('#chatForm').addEventListener('submit'"),end=source.indexOf('// ---------------------------------------------------------------- rendering',begin);
 assert.ok(begin>=0&&end>begin);
 const exact=source.slice(begin,end);
 const browser=await chromium.launch({headless:true,executablePath:process.env.GATHER_CHROMIUM||'/tmp/chromium',args:['--no-sandbox','--mute-audio']});
 let count=0;
 function check(x){assert.ok(x);count++;}
 try{
  for(const width of [390,1280]){
   const p=await browser.newPage({viewport:{width,height:700}});let network=0;
   await p.route('**/*',r=>{network++;return r.abort()});
   await p.setContent('<form id="chatForm"><input id="chatInput"><button type="submit">Send</button></form>');
   await p.evaluate(code=>{
    const S={studio:'fixture',phase:'online',id:'host-id',tok:'fixture',host:'host-id',aiName:'Sam',state:{},pendingChatFile:null};
    window.fixture={S,commands:[],ordinary:[],toasts:[]};
    const $=s=>document.querySelector(s), canProduce=()=>S.id===S.host||S.id==='producer-id',
      askProducer=t=>window.fixture.commands.push(t),wsSend=x=>window.fixture.ordinary.push(x),toast=t=>window.fixture.toasts.push(t),autoGrow=()=>{},renderChatOpts=()=>{};
    eval(code);
   },exact);
   const send=async text=>{await p.locator('#chatInput').fill(text);await p.getByRole('button',{name:'Send'}).click();return p.evaluate(()=>({commands:[...window.fixture.commands],ordinary:[...window.fixture.ordinary],toasts:[...window.fixture.toasts],draft:document.querySelector('#chatInput').value}))};
   let r=await send('@Dojo open controller');check(r.commands[0]==='open controller'&&r.ordinary.length===0&&r.draft==='@Dojo open controller');
   r=await send('@DOJO: status');check(r.commands[1]==='status'&&r.ordinary.length===0);
   r=await send('@Sam open layouts');check(r.commands[2]==='open layouts'&&r.ordinary.length===0);
   r=await send('@Dojo');check(r.commands.length===3&&r.ordinary.length===0&&r.draft==='@Dojo'&&r.toasts.at(-1).includes('Try @Dojo'));
   await p.evaluate(()=>window.fixture.S.pendingChatFile={kind:'fixture'});
   r=await send('@Dojo status');check(r.commands.length===3&&r.ordinary.length===0&&r.draft==='@Dojo status'&&r.toasts.at(-1).includes('attachment'));
   await p.evaluate(()=>{window.fixture.S.pendingChatFile=null;window.fixture.S.id='guest-id'});
   r=await send('@Dojo private synthetic command');check(r.commands.length===3&&r.ordinary.length===0&&r.draft.startsWith('@Dojo')&&r.toasts.at(-1).includes('confirmed studio host'));
   r=await send('@Sam hello');check(r.ordinary.length===1&&r.ordinary[0].text==='@Sam hello'&&r.draft==='');
   await p.evaluate(()=>window.fixture.S.id='producer-id');
   r=await send('@Sam status');check(r.commands.length===3&&r.ordinary.length===1&&r.draft==='@Sam status');
   r=await send('ordinary fixture chat');check(r.ordinary.length===2&&r.ordinary.at(-1).text==='ordinary fixture chat'&&r.draft==='');
   await p.evaluate(()=>{window.fixture.S.id='host-id';window.fixture.S.phase='reconnecting'});
   r=await send('@Dojo status');check(r.commands.length===3&&r.ordinary.length===2&&r.draft==='@Dojo status');
   check(network===0);await p.close();
  }
  console.log('PASS exact actual Studio chat submit handler, '+count+'/'+count+' inert browser assertions at 390/1280. Zero network or dispatch.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
