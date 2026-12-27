'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const {createVisitorLifecycle}=require('../../lib/visitor-lifecycle');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.GATHER_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--mute-audio']});
  let checks=0;
  function check(x){assert.ok(x);checks++;}
  try{
    for(const width of [390,1280]){
      const p=await browser.newPage({viewport:{width,height:800}});
      let active=true, enabled=true, removed=false, writes=[], requests=0, release=null, defer=false, transient=false, instance='fixture-instance-a';
      const service=createVisitorLifecycle({now:()=>100,resolveVisitor:async()=>({kind:'visitor',studio:'fixture-show',subject:'local-visitor',active,expiresAt:200}),
        readPublishedLiveChat:async()=>({found:true,title:'Fixture Show',live:{on:true,since:1,links:[]},watch:{chat:enabled},chat:[{id:'h-hi',src:'watch',name:'Host',text:'<welcome>',ts:1}],gone:removed?['h-hi']:[],shop:{private:'fixture-private'}}),
        writeOrdinaryChat:async scope=>{writes.push(scope);if(defer)return new Promise(r=>{release=r});return {accepted:active&&enabled}}});
      await p.route('**/*',route=>{requests++;return route.abort();});
      await p.exposeFunction('fixtureRead',async action=>{
        const identity=instance;
        if(transient)return {identity,state:'transient'};
        try{return {identity,state:'ok',feed:await service.dispatch({studio:'fixture-show',session:'fixture',action})};}
        catch(e){return {identity,state:e.status===401?'retired':'transient'};}
      });
      await p.exposeFunction('fixtureSend',async text=>{
        const identity=instance;
        try{return {identity,state:'ok',...await service.dispatch({studio:'fixture-show',session:'fixture',action:'chat',text})};}
        catch(e){return {identity,state:e.status===401?'retired':'transient'};}
      });
      await p.setContent('<main id="visitor"></main><style>main{max-width:800px;margin:auto}video,textarea{width:100%;box-sizing:border-box}li{overflow-wrap:anywhere}</style>');
      const source=fs.readFileSync(path.join(__dirname,'../../public/visitor-shell.js'),'utf8').replace('export function createVisitorShell','function createVisitorShell');
      await p.evaluate(source=>{window.eval(source+'\nwindow.makeVisitorShell=createVisitorShell;window.shell=window.makeVisitorShell(document.getElementById("visitor"),{identity:"fixture-instance-a",read:window.fixtureRead,send:window.fixtureSend})')},source);
      await p.evaluate(()=>window.shell.refresh('initial'));
      check(await p.locator('h1').textContent()==='Fixture Show');
      check(await p.locator('video').count()===1);
      check(await p.locator('video').getAttribute('src')===null);
      check(await p.locator('ul').textContent()==='Host welcome');
      check(await p.locator('button').count()===1);
      check(!(await p.locator('main').textContent()).includes('fixture-private'));
      await p.locator('textarea').fill('Fixture draft');
      await p.evaluate(()=>window.shell.refresh('poll'));
      check(await p.locator('textarea').inputValue()==='Fixture draft');
      transient=true;
      await p.evaluate(()=>window.shell.refresh('poll'));
      check(await p.locator('textarea').inputValue()==='Fixture draft');
      check(await p.getByText('Temporarily unavailable in this visitor session',{exact:true}).isVisible());
      check(await p.getByRole('button',{name:'Send'}).isDisabled());
      transient=false;
      await p.evaluate(()=>window.shell.refresh('reconnect'));
      check(await p.locator('textarea').inputValue()==='Fixture draft');
      check(await p.getByRole('button',{name:'Send'}).isEnabled());
      await p.getByRole('button',{name:'Send'}).click();
      await p.getByText('Message sent',{exact:true}).waitFor();
      check(writes.length===1&&writes[0].text==='Fixture draft');
      check(await p.locator('textarea').inputValue()==='');
      removed=true;enabled=false;
      await p.evaluate(()=>window.shell.refresh('reconnect'));
      check(await p.locator('li').count()===0);
      check(await p.getByRole('button',{name:'Send'}).isDisabled());
      // Stale transport result must not restore or acknowledge a draft after
      // authoritative visitor retirement.
      enabled=true;
      await p.evaluate(()=>window.shell.refresh('poll'));
      defer=true;
      await p.locator('textarea').fill('Retained second draft');
      await p.getByRole('button',{name:'Send'}).click();
      for(let i=0;i<100&&!release;i++)await new Promise(r=>setTimeout(r,10));
      check(typeof release==='function');
      active=false;
      await p.evaluate(()=>window.shell.refresh('poll'));
      release({accepted:true});
      await p.waitForFunction(()=>document.querySelector('button').disabled);
      await p.waitForTimeout(100);
      check(await p.locator('textarea').inputValue()==='');
      check(!(await p.locator('main').textContent()).includes('Message sent'));
      check(await p.getByText('Visitor session ended',{exact:true}).isVisible());
      check(await p.getByRole('button',{name:'Send'}).isDisabled());
      // A new mount is required for a new visitor; a response whose identity
      // differs from that mount clears the draft and closes the old surface.
      active=true;defer=false;instance='fixture-instance-a';
      await p.evaluate(()=>{window.shell=window.makeVisitorShell(document.getElementById('visitor'),{identity:'fixture-instance-a',read:window.fixtureRead,send:window.fixtureSend})});
      await p.evaluate(()=>window.shell.refresh('initial'));
      await p.locator('textarea').fill('Previous visitor draft');
      instance='fixture-instance-b';
      await p.evaluate(()=>window.shell.refresh('poll'));
      check(await p.locator('textarea').inputValue()==='');
      check(await p.getByText('Visitor session ended',{exact:true}).isVisible());
      check(await p.locator('li').count()===0);
      check(await p.getByRole('button',{name:'Send'}).isDisabled());
      check(writes.length===2);
      check(await p.locator('h1').textContent()==='Live stream');
      // An older pending authority retirement still destroys this exact mount
      // even after a newer snapshot completed successfully.
      await p.evaluate(()=>{
        window.shell=window.makeVisitorShell(document.getElementById('visitor'),{identity:'fixture-instance-c',read:action=>window.overlapRead(action),send:window.fixtureSend});
      });
      await p.evaluate(()=>{
        const good={identity:'fixture-instance-c',state:'ok',feed:{schema:'gather.visitor-feed.v1',found:true,title:'Fixture overlap',live:null,chatEnabled:true,chat:[]}};
        window.overlapRead=action=>action==='poll'?new Promise(r=>{window.releaseOld=r;}):Promise.resolve(good);
      });
      await p.evaluate(()=>window.shell.refresh('initial'));
      await p.locator('textarea').fill('Must clear on late retirement');
      await p.evaluate(()=>{window.oldRefresh=window.shell.refresh('poll');});
      await p.evaluate(()=>window.shell.refresh('reconnect'));
      check(await p.locator('textarea').inputValue()==='Must clear on late retirement');
      await p.evaluate(async()=>{window.releaseOld({identity:'fixture-instance-c',state:'retired'});await window.oldRefresh;});
      check(await p.locator('textarea').inputValue()==='');
      check(await p.getByText('Visitor session ended',{exact:true}).isVisible());
      // Replacement of the same mount without a prior retirement response
      // must explicitly destroy the detached old draft too.
      await p.evaluate(()=>{
        const reader=identity=>()=>Promise.resolve({identity,state:'ok',feed:{schema:'gather.visitor-feed.v1',found:true,title:'Fixture remount',chatEnabled:true,chat:[]}});
        window.shell=window.makeVisitorShell(document.getElementById('visitor'),{identity:'fixture-instance-d',read:reader('fixture-instance-d'),send:window.fixtureSend});
        window.mountReader=reader;
      });
      await p.evaluate(()=>window.shell.refresh('initial'));
      await p.locator('textarea').fill('Old detached private draft');
      await p.evaluate(()=>{
        window.previousDraft=document.querySelector('textarea');
        window.previousShell=window.shell;
        window.shell=window.makeVisitorShell(document.getElementById('visitor'),{identity:'fixture-instance-e',read:window.mountReader('fixture-instance-e'),send:window.fixtureSend});
      });
      check(await p.evaluate(()=>window.previousDraft.value===''&&window.previousDraft.disabled));
      await p.evaluate(()=>window.shell.refresh('initial'));
      check(await p.locator('textarea').inputValue()==='');
      check(await p.getByRole('button',{name:'Send'}).isEnabled());
      check(requests===0);
      await p.close();
    }
    console.log(JSON.stringify({checks,fixture:'mock authoritative visitor lifecycle; no media or external requests'}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
