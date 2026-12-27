'use strict';
// Actual canonical /api/ai handler in synthetic isolated host, exact Matrix and
// loopback fixture. No network outside local HTTP.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),{pathToFileURL}=require('node:url');
process.env.NO_STORE_PERSIST='1';process.env.ALLOW_ANON_STUDIOS='1';process.env.GATHER_RELAY='off';
const realFetch=global.fetch;global.fetch=(u,opts)=>{if(!/^http:\/\/127\.0\.0\.1:[0-9]+\//.test(String(u)))throw Error('Outbound denied in fixture');return realFetch(u,opts)};
const route=require('../api/ai'),{handle}=require('../lib/studio'),{MODE,installProducerBinding}=require('../lib/dojo-producer-connection');
const root=process.env.AXIOM_FIXTURE_ROOT;
const exactImport=(p)=>import(pathToFileURL(path.join(root,p)).href);
test('actual scoped Gather API to pinned Axiom Matrix and loopback status, no model action',async()=>{
  assert.ok(root);
  const {OfflineRegistry,sampleManifests}=await exactImport('kits/axiom-site-dojo-runtime-v1/registry.mjs');
  const {OfflineMatrix}=await exactImport('kits/axiom-matrix-hierarchy-v1/matrix.mjs');
  const {startLoopbackHost,createLoopbackAdapter}=await exactImport('kits/axiom-site-dojo-loopback-v1/host.mjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gather-dojo-typed-'));fs.chmodSync(dir,0o700);
  const settings=(s)=>({statePath:path.join(dir,s),coreDir:dir,pythonPath:process.execPath});
  const registry=new OfflineRegistry(settings('loopback.db')),matrix=new OfflineMatrix(settings('matrix.db'));
  const manifest=sampleManifests().gather, owner='fixture-owner';let loop,server,uninstall;
  try{
    const r=registry.approveSite(owner,JSON.stringify(manifest));assert.equal(r.status,'approved');
    assert.equal(matrix.approveSite(owner,manifest).status,'approved');
    const branch=matrix.openSite(manifest.siteId,owner);assert.ok(branch);
    const session=registry.openLocalSession(manifest.siteId,owner);assert.ok(session);
    loop=await startLoopbackHost({registry,session,manifest});const adapter=createLoopbackAdapter(loop.url||loop.baseURL||loop.origin);
    const host=await handle('join',{studio:'fixture-producer',name:'Fixture host',intent:'create',dev:'a'.repeat(24)});
    const guest=await handle('join',{studio:'fixture-producer',name:'Fixture guest',intent:'join',dev:'b'.repeat(24)});
    const other=await handle('join',{studio:'fixture-other',name:'Other host',intent:'create',dev:'c'.repeat(24)});
    const make=(member,command='status',studio='fixture-producer')=>({mode:MODE,studio,id:member.id,tok:member.tok,command});
    server=http.createServer(async(req,res)=>{
      if(req.url==='/fixture'){res.writeHead(200,{'Content-Type':'text/html'}).end('<main id="fixture"><div id="cmdBar" role="dialog"><button id="cmdClose">Close</button><form id="cmdForm"><input id="cmdInput"><button type="button" id="cmdMic">Mic</button><button id="cmdGo" type="submit">Send</button></form><button id="cmdShow">Open</button></div><button id="aiDock">Producer</button><button id="aiMic">Mic</button><input id="aiName"><input id="aiWake" type="checkbox"><select id="aiVoiceName"></select><button id="aiVoiceTest">Test</button></main>');return}
      if(['/producer.js','/dojo-producer-preview.js','/ui.js'].includes(req.url)){
        res.writeHead(200,{'Content-Type':'application/javascript'}).end(fs.readFileSync(path.join(__dirname,'../public',req.url.slice(1))));return
      }
      if(req.url!=='/api/ai'){res.writeHead(404).end();return}
      let raw='';for await(const chunk of req)raw+=chunk;
      req.body=raw;await route(req,res);
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port+'/api/ai';
    async function post(body){const resp=await fetch(base,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return [resp.status,await resp.json()]}
    // Default behavior is fail closed; actual installation is host-side only.
    assert.equal((await post(make(host)))[0],503);
    let calls=0, last;
    const b={studio:'fixture-producer',hostSubject:host.id,siteId:manifest.siteId,sourceRevision:manifest.sourceRevision,status:async q=>{
      calls++;last=q;assert.deepEqual(q.inputs,{});assert.deepEqual(q.evidence,[]);assert.equal(q.kind,'status');
      const matrixStatus=branch.site.status(q);assert.equal(matrixStatus.status,'unavailable');assert.equal(matrixStatus.speaker,'Dojo');
      return adapter.status(q);
    }};
    uninstall=installProducerBinding({lookup:async ctx=>ctx.studio===b.studio&&ctx.sub===b.hostSubject?b:null});
    assert.equal((await post(make(guest)))[0],403);
    assert.equal((await post(make(other,'status','fixture-other')))[0],503);
    assert.equal((await post({...make(host),text:'Synthetic extra prompt'}))[0],400);
    assert.equal((await post(make(host,'unsupported')))[0],400);
    assert.equal(calls,0);
    let [code,s]=await post(make(host));assert.equal(code,200);assert.equal(s.available,false);assert.equal(s.preview,null);assert.equal(s.execution,'none');assert.match(s.receiptHash,/^[a-f0-9]{64}$/);
    assert.equal(s.connection,'local-synthetic-status');assert.equal(last.capability,'manual-help');
    for(const [command,p] of [['controller','controller'],['layouts','look:layouts'],['chat','chat']]){
      [code,s]=await post(make(host,command));assert.equal(code,200);assert.equal(s.preview,p);assert.equal(s.confirmationRequired,true);assert.equal(s.productionAuthorized,false);
    }
    const status=await fetch(base);assert.equal((await status.json()).available,false);
    assert.equal((await post({mode:'agent',provider:'dojo'}))[0],503);
    assert.equal(registry.snapshot(session).instances.length,0);
    assert.equal(matrix.inspect(branch.hostToken).tasks.length,0);
    if(process.env.GATHER_CHROMIUM){
      const {chromium}=require('playwright');const browser=await chromium.launch({headless:true,executablePath:process.env.GATHER_CHROMIUM,args:['--no-sandbox','--mute-audio']});
      try{
        for(const width of [390,1280]){
          const page=await browser.newPage({viewport:{width,height:800}}), origin=base.replace('/api/ai','');
          let outside=0;await page.route('**/*',r=>{if(new URL(r.request().url()).origin!==origin){outside++;return r.abort()}return r.continue()});
          await page.goto(origin+'/fixture');
          await page.evaluate(async c=>{
            const {createProducer}=await import('/producer.js');const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
            const S={...c,phase:'online',host:c.id};window.fixture={S,actions:[],messages:[]};
            createProducer({$, $$,store:{get:(_k,v)=>v,set:()=>{}},S,isHost:()=>S.host===S.id,toast:t=>window.fixture.messages.push(t),creds:()=>({studio:S.studio,id:S.id,tok:S.tok}),setTab:t=>window.fixture.actions.push(t),libLoad:()=>{},renderOffBg:()=>{}});
          },{studio:'fixture-producer',id:host.id,tok:host.tok});
          let accepts=false,dialogs=0;
          page.on('dialog',async d=>{dialogs++;assert.match(d.message(),/Open Controller manual controls/);await (accepts?d.accept():d.dismiss())});
          await page.locator('#cmdInput').fill('open controller');await page.locator('#cmdGo').click();
          await page.waitForFunction(()=>window.fixture.actions.length===0);
          for(let i=0;i<100&&dialogs===0;i++)await new Promise(r=>setTimeout(r,20));assert.equal(dialogs,1);
          assert.deepEqual(await page.evaluate(()=>window.fixture.actions),[]);
          assert.equal(await page.locator('#cmdInput').inputValue(),'open controller');
          accepts=true;await page.locator('#cmdGo').click();await page.waitForFunction(()=>window.fixture.actions.length===1);
          assert.deepEqual(await page.evaluate(()=>window.fixture.actions),['controller']);
          const n=calls;await page.locator('#cmdInput').fill('synthetic unsupported private text');await page.locator('#cmdGo').click();
          await page.waitForFunction(()=>window.fixture.messages.some(x=>x.includes('Producer accepts')));assert.equal(calls,n);assert.equal(outside,0);
          console.log('PASS actual Producer form + real API + Axiom loopback explicit manual preview at '+width);
          await page.close();
        }
      }finally{await browser.close();}
    }
    uninstall();uninstall=null;assert.equal((await post(make(host)))[0],503);
  }finally{
    uninstall?.();if(server)await new Promise(resolve=>server.close(resolve));await loop?.close?.();matrix.close();registry.close();fs.rmSync(dir,{recursive:true,force:true});
  }
});
