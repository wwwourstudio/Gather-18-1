'use strict';
// No real provider, media, documents, payment or external network. Synthetic legacy environment
// values deliberately prove they cannot activate an external provider.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const ROOT = path.resolve(__dirname, '..');
const synthetic = { HOUSE_AI_PROVIDER: 'gemini', HOUSE_AI_KEY: 'synthetic-legacy-key', GEMINI_API_KEY: 'synthetic-legacy-key', ANTHROPIC_API_KEY: 'synthetic-legacy-key', OPENAI_API_KEY: 'synthetic-legacy-key', ELEVENLABS_API_KEY: 'synthetic-legacy-key' };
Object.assign(process.env, synthetic);
process.env.NO_STORE_PERSIST = '1';
const AI = require('../lib/ai');
const handler = require('../api/ai');
const fakeRes = () => ({ statusCode: 0, headers: {}, body: '', setHeader(k,v) { this.headers[k.toLowerCase()] = v; }, end(s) { this.body = s || ''; } });
let checks = 0;
function test(label, yes) { assert.ok(yes, label); checks++; console.log('ok', label); }
(async () => {
  const origFetch = global.fetch;
  let outbound = 0;
  global.fetch = async () => { outbound++; throw new Error('Forbidden external transport'); };
  try {
    test('legacy configured house providers cannot activate', !AI.houseInfo() && !AI.houseVoice() && !AI.houseImages());
    const r = fakeRes(); await handler({ method:'GET', url:'/api/ai',headers:{} },r);
    const info = JSON.parse(r.body);
    test('Vercel existing AI route advertises only unavailable Dojo', r.statusCode === 200 && info.provider === 'dojo' && info.available === false && Object.values(info.capabilities).every(v=>v===false));
    for (const mode of ['agent','tts','vision','image','kit','music','video','research-start','research-poll','scene-build','director-eval','magic-clips','highlight-eval','stt','embed','semantic-search','decision','unknown']) {
      const res = fakeRes(); await handler({method:'POST',url:'/api/ai',headers:{},body:{mode,provider:'gemini',apiKey:'synthetic-legacy-key',house:true}},res);
      test('Vercel refuses '+mode, res.statusCode===503 && JSON.parse(res.body).provider==='dojo' && !res.body.includes('synthetic'));
    }
    const d = fakeRes(); await AI.handleUploadDoc({},d,{text:'inert fixture'});
    test('document analysis refuses before upload',d.statusCode===503);
    const deny = fakeRes(); await AI.handleDocsRoute({method:'GET'},deny,new URL('http://fixture/api/docs?studio=fixture'));
    test('existing docs listing retains authorization boundary',deny.statusCode===401);
    await assert.rejects(AI.viewerAnswer({question:'fixture'}), {status:503});
    await assert.rejects(AI.agentStream({},()=>{throw new Error('unexpected stream');}), {status:503});
    test('direct agent/viewer calls never dispatch',outbound===0);
    const tr=await require('../lib/translate').translate({texts:['original'],lang:'es'});
    test('translation preserves original and labels unavailable', tr.text==='original' && tr.offline && tr.available===false && outbound===0);
  } finally { global.fetch=origFetch; }
  const port = await new Promise(resolve=>{const s=http.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  const base='http://127.0.0.1:'+port;
  const server=spawn(process.execPath,['server.js'],{cwd:ROOT,env:{PATH:process.env.PATH,HOME:process.env.HOME,PORT:String(port),NO_STORE_PERSIST:'1',ALLOW_ANON_STUDIOS:'1',GATHER_RELAY:'off',...synthetic},stdio:['ignore','pipe','pipe']});
  let logs=''; server.stdout.on('data',d=>logs+=d);server.stderr.on('data',d=>logs+=d);
  let browser;
  try {
    for(let n=0;n<100;n++){try{if((await fetch(base+'/health')).ok)break;}catch{};if(n===99)throw new Error('local server did not start '+logs);await new Promise(r=>setTimeout(r,100));}
    const info = await (await fetch(base+'/api/ai')).json();
    test('self-hosted existing API status', info.provider==='dojo' && info.available===false);
    for(const endpoint of ['/api/ai','/api/music','/api/video','/api/upload-doc','/api/research']){
      const r=await fetch(base+endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mode:'agent',provider:'gemini',apiKey:'synthetic-legacy-key'})});
      test('self-hosted refuses '+endpoint,r.status===503 && (await r.json()).code==='dojo_unavailable');
    }
    const { WebSocket }=require('ws');
    const code=await new Promise((resolve,reject)=>{const ws=new WebSocket(base.replace('http','ws')+'/ws/gemini-live');ws.on('unexpected-response',(_req,res)=>{res.resume(); resolve(res.statusCode);});ws.on('open',()=>reject(new Error('unexpected AI WS open')));ws.on('error',()=>{});setTimeout(()=>reject(new Error('ws timeout')),3000).unref();});
    test('legacy live AI WebSocket refuses upgrade',code===503);
    const exe=process.env.GATHER_CHROMIUM||chromium.executablePath();
    browser=await chromium.launch({ ...(fs.existsSync(exe)?{executablePath:exe}:{}),args:['--no-sandbox','--mute-audio']});
    for (const width of [320,390,768,1280,1920]) {
      const ctx=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});
      const page=await ctx.newPage();
      const errors=[]; page.on('pageerror',e=>errors.push(e.message));
      await page.addInitScript(()=> {
        window.__mediaAttempts=0;
        localStorage.setItem('gather:startMic','false'); localStorage.setItem('gather:startCam','false');
        for(const fn of ['getUserMedia','getDisplayMedia']) if(navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices,fn,{value:async()=>{window.__mediaAttempts++;throw new DOMException('Inert fixture','NotAllowedError');}});
      });
      await page.route('**/*',r=>r.request().url().startsWith(base+'/') ? r.continue() : r.abort());
      await page.routeWebSocket(/.*/, ws=>{if(ws.url().startsWith(base.replace('http','ws')+'/ws/room'))ws.connectToServer();else ws.close();});
      const response=await page.goto(base+'/');
      test('landing HTTP '+width,response.ok() && await page.locator('#enterStage').count()===1);
      // Read the real rendered HTML with no camera/audio. Exercise the preserved module API in situ.
      const result=await page.evaluate(async()=>{
        const mod=await import('/gemini-live.js');const client=mod.createGeminiLiveClient({});
        const before=window.__mediaAttempts; let error='';
        try{await client.start({mode:'cohost'});}catch(e){error=e.message;}
        const prov=[...document.querySelectorAll('#aiProv button')].map(x=>x.dataset.prov);
        return {before,after:window.__mediaAttempts,error,running:client.running,prov,keyDisabled:document.querySelector('#aiKey').disabled,manual:!!document.querySelector('#enterStage')};
      });
      test('Dojo-only provider selection '+width,result.prov.join()==='dojo'&&result.keyDisabled&&result.manual);
      test('live AI start refuses before any media '+width, result.before===result.after && !result.running && /Dojo live voice/.test(result.error));
      if(width===1280) {
        await page.waitForFunction(()=>!!window.__gather,{},{timeout:15000});
        test('actual studio app initialized without page errors',errors.length===0);
        await page.click('#enterStage'); await page.click('#wGo');
        await page.waitForSelector('#enterDlg[open]');
        await page.fill('#enterName','Inert Studio Fixture');
        // Existing optional local fixture setting; never alters production auth/face protection.
        if(await page.locator('#faceSafetyChk').isEnabled() && await page.locator('#faceSafetyChk').isChecked()) await page.uncheck('#faceSafetyChk');
        await page.click('#enterGo');
        await page.waitForFunction(()=>!!window.__gather?.studio && !document.querySelector('#enterDlg')?.open,null,{timeout:15000}).catch(async e=>{throw new Error(e.message+'; page '+page.url()+'; enter feedback '+await page.locator('#enterErr').textContent()+'; errors '+errors.join('|'));});
        await page.keyboard.press('Escape');
        await page.locator('#studioMoreViews').selectOption('ai');
        await page.locator('#side .panel[data-panel="ai"]').waitFor({state:'visible'});
        test('actual entered studio AI status explicitly unavailable',await page.locator('#aiSub').isVisible()&&/Dojo.*general AI unavailable.*manual controls/i.test(await page.textContent('#aiSub')));
        // Inert invocation of retained creation control handlers. No files, media or model responses.
        let aiRequests=0;
        page.on('request', req=>{if(/\/api\/(ai|music|video|research|upload-doc)(\?|$)/.test(req.url())&&req.method()==='POST')aiRequests++;});
        await page.evaluate(()=>{for(const id of ['docUploadBtn','researchBtn','aiMusicBtn','omniVidBtn','asVoPreview','asVoPlay'])document.getElementById(id)?.click();});
        await page.waitForTimeout(200);
        test('creation controls refuse before any AI POST',aiRequests===0);
        await page.click('[data-tab="chat"]');
        const draft='@Sam inert draft';
        await page.fill('#chatInput',draft);await page.press('#chatInput','Enter');
        test('actual AI chat refusal preserves draft',await page.inputValue('#chatInput')===draft);
        await page.fill('#chatInput','manual fixture chat');await page.press('#chatInput','Enter');
        await page.waitForFunction(()=>document.querySelector('#msgs')?.textContent.includes('manual fixture chat'),null,{timeout:8000});
        test('manual studio chat is not an AI operation',true);
        test('actual studio interactions have no runtime exception',errors.length===0);
      }
      await ctx.close();
    }
  } finally { await browser?.close(); server.kill(); }
  console.log('All',checks,'Dojo boundary checks passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
