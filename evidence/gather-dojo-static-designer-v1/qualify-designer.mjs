import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {deriveCandidate} from './derive-candidate.mjs';
const root=resolve(process.env.GATHER_ROOT||'gather-repair');
const {chromium}=createRequire(join(root,'package.json'))('playwright');
const {createGatherStaticFixture}=await import(pathToFileURL(resolve(process.env.STATIC_FIXTURE)).href);
const host=await createGatherStaticFixture({gatherRoot:resolve(process.env.QUALIFIED_GATHER_ROOT),statePath:resolve(process.env.STATE_PATH),coreDir:resolve(process.env.CORE_DIR),pythonPath:process.env.PYTHON_PATH||'python3',approved:true,ownerId:'synthetic-gather-owner',siteId:'gather-offline'});
assert.equal(host.status,'started');
const pub=f=>readFileSync(join(root,'public',f),'utf8');
const html=pub('index.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<link\b[^>]*https?:[^>]*>/gi,'');
const src=deriveCandidate(root),base=pub('designer.js');
const broadcast=pub('broadcast.js'),helpers=broadcast.slice(broadcast.indexOf('  function svgDataUrl('),broadcast.indexOf('  function buildLogoSvg('))+broadcast.slice(broadcast.indexOf('  function buildOverlaySvg('),broadcast.indexOf('  function updateWizReadySummary('));
const sha=s=>createHash('sha256').update(s).digest('hex');
const browser=await chromium.launch({executablePath:process.env.GATHER_CHROMIUM||'/tmp/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
let checks=0;const check=(name,pass)=>{assert.ok(pass,name);checks++;console.log('PASS '+name)};
try {
 for(const [width,candidate] of [[1280,false],...[320,390,768,1280,1920].map(w=>[w,true])]){
  const ctx=await browser.newContext({viewport:{width,height:900}}),page=await ctx.newPage();let calls=[],errs=[],outside=[],hold=null;
  page.on('pageerror',e=>errs.push(e.message));
  const origin='https://gather-fixture.invalid';
  await page.route('**/*',async route=>{
   const url=new URL(route.request().url()); if(url.origin!==origin){outside.push(url.origin);return route.abort();}
   const f=url.pathname.slice(1); if(!f)return route.fulfill({contentType:'text/html',body:html});
   if(f==='designer.js')return route.fulfill({contentType:'application/javascript',body:candidate?src:base});
   if(f==='google.js')return route.fulfill({contentType:'application/javascript',body:'export const googleConfigured=()=>false; export const setYouTubeThumbnail=()=>{throw Error("inert")};'});
   if(['ui.js','tokens.css','ui.css','style.css','panels.css','icons.svg'].includes(f))return route.fulfill({contentType:f.endsWith('.js')?'application/javascript':f.endsWith('.css')?'text/css':'image/svg+xml',body:pub(f)});
   return route.fulfill({status:404,body:''});
  });
  const expected={owner:'synthetic-gather-owner',siteId:'gather-offline',revision:'fixture-revision'};
  await page.exposeFunction('fixtureRequest',async(kind,payload)=>{
   const {context,...request}=payload;calls.push({kind,request,context});
   if(JSON.stringify(context)!==JSON.stringify(expected))throw Error('Synthetic scope mismatch');
   if(hold){const gate=hold;hold=null;await gate;}
   return host.site[kind](request);
  });
  await page.goto(origin+'/');
  await page.evaluate(async({helpers,expected,candidate})=>{
   const {createDesigner}=await import('/designer.js');const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
   const {rasterizeSvg,buildOverlaySvg}=new Function(helpers+'\nreturn {rasterizeSvg,buildOverlaySvg}')();
   window.ctx=expected;window.applied=[];window.toasts=[];
   const app={$,$$,S:{state:{brand:{color:'#167a90'},title:'Synthetic Show',streamType:'live'}},wiz:{},savedBrandImgs:()=>({}),toast:m=>window.toasts.push(String(m)),rasterizeSvg,buildOverlaySvg};
   if(candidate)app.dojoStaticFixture={context:()=>window.ctx,preview:p=>window.fixtureRequest('preview',p),approve:p=>window.fixtureRequest('approve',p)};
   const designer=createDesigner(app);window.openTest=()=>designer.openDesigner({target:'overlay',targets:['overlay','backdrop','logo','cover'],onUse:async(t,d)=>window.applied.push({t,d})});window.openTest();
  },{helpers,expected,candidate});
  await page.locator('#aidDlg').waitFor({state:'visible'});
  if(!candidate){check('baseline disabled AI and manual available',await page.locator('#aidGo').isDisabled()&&await page.locator('#aidTemplate').isVisible());await page.locator('#aidTemplate').click();await page.locator('#aidImg').waitFor({state:'visible'});check('baseline manual original SVG raster appears',await page.locator('#aidUse').isEnabled());await ctx.close();continue;}
  let p=width+': ';await page.locator('#aidPrompt').fill('  original unsent draft  ');
  check(p+'existing controls and explicit fixed brief',await page.locator('#aidGo').isEnabled()&&await page.locator('#aidTemplate').isVisible()&&/synthetic Field Notes/.test(await page.locator('#aidStaticBrief').innerText()));
  await page.locator('#aidGo').click();await page.locator('#aidImg').waitFor({state:'visible'});await page.locator('#aidGo').waitFor({state:'visible'});
  check(p+'preview not applied; prompt unchanged',await page.evaluate(()=>applied.length===0&&document.querySelector('#aidPrompt').value==='  original unsent draft  '));
  const pixels=await page.locator('#aidImg').evaluate(async im=>{await im.decode();const c=document.createElement('canvas');c.width=im.naturalWidth;c.height=im.naturalHeight;const x=c.getContext('2d');x.drawImage(im,0,0);const a=x.getImageData(0,0,c.width,c.height).data;let nonzero=0,bad=0;for(let y=0;y<c.height;y++)for(let xx=0;xx<c.width;xx++){const k=(y*c.width+xx)*4+3;if(a[k]){nonzero++;if(xx>=96&&xx<1184&&((y>=72&&y<561)||(y>=569&&y<648)))bad++;}}return {w:c.width,h:c.height,nonzero,bad,prefix:im.src.slice(0,23),len:im.src.length};});
  check(p+'actual overlay raster alpha and budget',pixels.w===1280&&pixels.h===720&&pixels.nonzero>0&&pixels.bad===0&&pixels.prefix.startsWith('data:image/webp')&&pixels.len<850000);
  await page.locator('#aidUse').click();await page.locator('#aidDlg').waitFor({state:'hidden'});
  check(p+'explicit approval exactly one local apply',await page.evaluate(()=>applied.length===1&&applied[0].t==='overlay'));
  await page.evaluate(()=>openTest());await page.getByRole('tab',{name:'Backdrop',exact:true}).click();await page.locator('#aidGo').click();await page.locator('#aidImg').waitFor({state:'visible'});
  check(p+'actual backdrop JPEG budget',await page.locator('#aidImg').evaluate(async im=>{await im.decode();return im.naturalWidth===1280&&im.naturalHeight===720&&im.src.startsWith('data:image/jpeg;base64,')&&im.src.length<850000}));
  await page.evaluate(()=>{ctx={...ctx,revision:'changed'};});await page.locator('#aidUse').click();await page.waitForFunction(()=>toasts.some(s=>s.includes('context changed')));check(p+'changed revision refuses before local apply',await page.evaluate(()=>applied.length===1&&document.querySelector('#aidDlg').open));
  await page.evaluate(e=>ctx=e,expected);await page.locator('#aidPrompt').fill('new unsent backdrop draft');
  await page.locator('#aidUse').click();await page.waitForFunction(()=>toasts.filter(s=>s.includes('context changed')).length===2);check(p+'changed prompt refuses stale preview',await page.evaluate(()=>applied.length===1));
  await page.locator('#aidGo').click();await page.waitForFunction(()=>!document.querySelector('#aidGo').disabled);await page.locator('#aidUse').click();await page.locator('#aidDlg').waitFor({state:'hidden'});check(p+'explicit backdrop approval exactly one local apply',await page.evaluate(()=>applied.length===2&&applied[1].t==='backdrop'));
  await page.evaluate(()=>openTest());await page.evaluate(()=>{ctx={...ctx,owner:'other-synthetic-owner'};});await page.locator('#aidUse').click();await page.waitForFunction(()=>toasts.filter(s=>s.includes('context changed')).length===3);check(p+'changed owner rejects old approved pick',await page.evaluate(()=>applied.length===2));
  await page.evaluate(e=>ctx=e,expected);let release;hold=new Promise(r=>release=r);await page.locator('#aidGo').click();await page.getByRole('tab',{name:'Logo',exact:true}).click();release();await page.waitForFunction(()=>toasts.filter(s=>s.includes('context changed')).length===4);check(p+'in-flight target switch does not apply or replace other target',await page.evaluate(()=>applied.length===2&&document.querySelector('#aidImg').hidden));
  await page.getByRole('tab',{name:'Logo',exact:true}).click();check(p+'unsupported logo remains disabled/manual',await page.locator('#aidGo').isDisabled()&&await page.locator('#aidTemplate').isVisible());
  check(p+'host receives only typed target/approval no prompt',calls.every(c=>Object.keys(c.request).sort().join(',')===(c.kind==='preview'?'target':'approvalDigest,approved,previewId,target')));
  check(p+'no external requests or JS errors',outside.length===0&&errs.length===0);
  await ctx.close();
 }
 console.log(JSON.stringify({checks,baseSha:sha(base),candidateSha:sha(src),productionAuthorized:false}));
}finally{await browser.close();await host.close();}
