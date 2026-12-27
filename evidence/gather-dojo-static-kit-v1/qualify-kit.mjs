import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,chmodSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {preview,accept,themes} from './overlay-prototype.mjs';
import {nextQuestion,previewKit,approveKit} from './kit-interview.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const hashObject=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
const digest=x=>sha(JSON.stringify(x));
const root=process.env.GATHER_SOURCE_DIR, axiom=process.env.AXIOM_SOURCE_DIR, out=process.env.OUTPUT_DIR;
assert.ok([root,axiom,out].every(p=>isAbsolute(p||'')));
const pin=(path,hash)=>{const b=readFileSync(path);assert.equal(hashObject(b),hash,path);return b;};
const appSource=pin(join(root,'public/app.js'),'a9ebe8dc26afff561b10141dccd170c1e56fbd30').toString('utf8');
const broadcast=pin(join(root,'public/broadcast.js'),'a97389d936d4adfd128723e641769506988483db').toString('utf8');
pin(join(root,'public/designer.js'),'1740bc9c8b24e7b2c46e679878b85333fd13887d');
pin(join(root,'public/index.html'),'a1473ee90ba58d7337e9edc5221b089333d92a79');
const pins={
 'kits/axiom-site-dojo-runtime-v1/registry.mjs':'6a545fc97c48ec0ff45cd92cb0d497504c3d2d5d',
 'kits/axiom-site-v1/contract.mjs':'6e659b54f05b3a14321274c1fd4c9c292a6c550a',
 'integrations/website-orchestration-v1/evidence-frontier.mjs':'67051edd3748fbe1fc14f15ca339de0d79cfa78c',
 'integrations/website-orchestration-v1/plan.mjs':'8a8cc594812141a3898c90b6dbae5e2450cc3cf5',
 'experiments/jepa-structured-worker-notes/checkpoint.json':'f8a58b597e256d19795347d27abdc508d9a00565'
};
for(const [f,h] of Object.entries(pins))pin(join(axiom,f),h);
const {OfflineRegistry,sampleManifests}=await import(pathToFileURL(join(axiom,'kits/axiom-site-dojo-runtime-v1/registry.mjs')).href);
const {createEvidencePlanner,claimBinding}=await import(pathToFileURL(join(axiom,'integrations/website-orchestration-v1/evidence-frontier.mjs')).href);
const checkpoint=JSON.parse(readFileSync(join(axiom,'experiments/jepa-structured-worker-notes/checkpoint.json'),'utf8'));
assert.equal(digest(checkpoint.model),'ceb9b50b5e59f14df5a2c7c6c96741db2e0eb4f3c65b4a7fef83a234d5e0be69');assert.equal(checkpoint.eligibleForRelease,false);
const names=['retain','request','omit'],enc=x=>[(x[0]+x[1])/2,(x[0]-x[1]+1)/2,(x[2]+x[3])/2,(x[2]-x[3]+1)/2],dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
function infer(before){const m=checkpoint.model,x=[...enc(before),0,0,0],h=m.w.map((w,i)=>Math.tanh(dot(w,x)+m.b[i])),y=m.v.map((w,i)=>dot(w,h)+m.c[i]);const ranked=names.map((name,i)=>({name,cost:enc(Array.from({length:4},(_,j)=>+(i===j))).reduce((s,a,j)=>s+(a-y[j])**2,0)})).sort((a,b)=>a.cost-b.cost);return {selected:ranked[0].name,latent:y,ranked};}
let checks=0;const check=(name,ok)=>{assert.ok(ok,name);checks++;console.log('PASS '+name)};
mkdirSync(out,{recursive:true});
const revision=sha('original-synthetic-gather-brand-fixtures-v1');
const common={webcamSafe:{x:750,y:1000,w:8500,h:6800},captionSafe:{x:750,y:7900,w:8500,h:1100},transparency:'transparent-overlay-opaque-backdrop',items:['overlay','backdrop','logo','alert']};
const brands=[
 {id:'field-notes',layout:'editorial',palette:'midnight',channel:'FIELD NOTES',tone:'calm',typeface:'sans',alertText:'NEXT SEGMENT'},
 {id:'maker-session',layout:'corner',palette:'copper',channel:'MAKER SESSION',tone:'energetic',typeface:'mono',alertText:'WORKBENCH Q&A'},
 {id:'open-table',layout:'centered',palette:'verdant',channel:'THE OPEN TABLE',tone:'formal',typeface:'serif',alertText:'QUESTIONS OPEN'},
];
const formats=['1280x720','1920x1080','720x1280'];
const req=createRequire(join(root,'package.json'));const {chromium}=req('playwright');
const browser=await chromium.launch({executablePath:process.env.GATHER_CHROMIUM,args:['--no-sandbox','--mute-audio']});
const ctx=await browser.newContext({viewport:{width:1600,height:1540},serviceWorkers:'block'});
const page=await ctx.newPage();let outbound=0;await page.route('**/*',r=>{outbound++;return r.abort()});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
const rows=[],media={};
const privateDir=mkdtempSync(join(tmpdir(),'gather-kit-offline-'));chmodSync(privateDir,0o700);
const registry=new OfflineRegistry({statePath:join(privateDir,'state.sqlite'),coreDir:privateDir,pythonPath:process.execPath});
const site=sampleManifests().gather,owner='gather-kit-fixture-owner';
assert.equal(registry.approveSite(owner,JSON.stringify(site)).status,'approved');const token=registry.openLocalSession(site.siteId,owner);const scope=registry.snapshot(token);
try {
 // Interview state starts empty, and validates each actual answer, never inventing values.
 const answer={};const full={...common,...brands[0],format:formats[0]};delete full.id;
 const expected=['layout','palette','channel','tone','typeface','format','webcamSafe','captionSafe','transparency','items','alertText'];
 for(const f of expected){const q=nextQuestion(answer);check('interview requests '+f,q.status==='needs-input'&&q.field===f);answer[f]=full[f];}
 check('confirmed brief from explicit answers',nextQuestion(answer).status==='checked-brief');
 check('unsupported video requests clarification',nextQuestion({...answer,items:['video']}).status==='needs-input');
 check('unsupported custom palette requests exact supported choice',nextQuestion({...answer,palette:'#abcdef'}).field==='palette');
 check('invalid webcam rectangle rejected for correction',nextQuestion({...answer,webcamSafe:{x:0,y:0,w:11000,h:1000}}).field==='webcamSafe');
 check('untrusted free-form field blocked',nextQuestion({...answer,arbitrary:'draw whatever'}).status==='rejected');
 check('missing alert text requests clarification',nextQuestion({...answer,alertText:''}).field==='alertText');
 const over=previewKit({...answer,captionSafe:{x:0,y:8000,w:10000,h:2000}},'overlap',revision);
 check('unsafe bottom caption collision produces no kit preview',over.status==='needs-input'&&!over.assets);
 const base=previewKit(answer,'field-notes',revision);assert.equal(base.status,'preview-kit');
 check('preview has no permission or side effect',base.execution==='none'&&!base.productionAuthorized);
 check('missing explicit approval refuses',approveKit(answer,'field-notes',revision,{approved:false,approvalDigest:base.approvalDigest}).status==='rejected');
 check('correct exact approval returns asset hashes only',approveKit(answer,'field-notes',revision,{approved:true,approvalDigest:base.approvalDigest}).status==='approved-local-kit');
 check('changed title invalidates approval',approveKit({...answer,channel:'CHANGED TITLE'},'field-notes',revision,{approved:true,approvalDigest:base.approvalDigest}).status==='rejected');
 check('changed revision invalidates approval',approveKit(answer,'field-notes','f'.repeat(64),{approved:true,approvalDigest:base.approvalDigest}).status==='rejected');
 // Full literal escape control, not actual user's content.
 const literal=previewKit({...answer,channel:'A < B & "C"'},'escape-check',revision);
 check('literal title XML escaped',literal.status==='preview-kit'&&literal.assets.find(a=>a.kind==='overlay').svg.includes('A &lt; B &amp; &quot;C&quot;'));
 check('control chars rejected',nextQuestion({...answer,channel:'A\u0000B'}).status==='needs-input');
 const fit=(r,s)=>r.x>=s.x&&r.y>=s.y&&r.x+r.w<=s.x+s.w&&r.y+r.h<=s.y+s.h;
 // Actual Chromium renders SVG into PNG, checks all central alpha pixels and actual text bbox.
 async function raster(asset){
  return await page.evaluate(async a=>{
    const d=new DOMParser().parseFromString(a.svg,'image/svg+xml'),svg=d.documentElement;
    if(d.querySelector('parsererror,script,foreignObject,image,use,iframe')||[...d.querySelectorAll('*')].some(n=>[...n.attributes].some(x=>/^on/i.test(x.name)||/https?:\/\//i.test(x.value)&&x.name!=='xmlns')))throw Error('unsafe SVG');
    document.body.replaceChildren();const host=document.createElement('div');host.style.cssText='position:absolute;left:0;top:0';host.append(document.importNode(svg,true));document.body.append(host);
    await document.fonts.ready;const txt=host.querySelector('#headline,#monogram'),bbox=txt?.getBBox();const tb=bbox?{x:bbox.x,y:bbox.y,w:bbox.width,h:bbox.height}:null;host.remove();
    const img=new Image();img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(a.svg);await img.decode();
    const c=document.createElement('canvas');c.width=a.width;c.height=a.height;const g=c.getContext('2d',{willReadFrequently:true});g.drawImage(img,0,0,a.width,a.height);
    const pixels=g.getImageData(0,0,a.width,a.height).data;
    let opaque=0,nonzero=0,safeNonzero=0,safePixels=0,lo=255,hi=0;
    const safe=a.plan?.safeArea;
    for(let y=0;y<a.height;y++)for(let x=0;x<a.width;x++){
      const i=(y*a.width+x)*4,alpha=pixels[i+3];if(alpha===255)opaque++;if(alpha!==0)nonzero++;
      if(safe&&x>=Math.ceil(safe.x)&&x<Math.floor(safe.x+safe.w)&&y>=Math.ceil(safe.y)&&y<Math.floor(safe.y+safe.h)){
        safePixels++;if(alpha!==0)safeNonzero++;const l=.2126*pixels[i]+.7152*pixels[i+1]+.0722*pixels[i+2];lo=Math.min(lo,l);hi=Math.max(hi,l);
      }
    }
    const alphaKind=['overlay','alert'].includes(a.kind),mime=alphaKind?'image/webp':'image/jpeg';let fitUrl='',quality=0;
    for(const q of [.9,.82,.72,.6,.5,.4]){fitUrl=c.toDataURL(mime,q);quality=q;if(fitUrl.length<850000)break;}
    const fitImg=new Image();fitImg.src=fitUrl;await fitImg.decode();
    g.clearRect(0,0,a.width,a.height);g.drawImage(fitImg,0,0,a.width,a.height);
    const fitPixels=g.getImageData(0,0,a.width,a.height).data;
    let encodedSafeNonzero=0,encodedOpaque=0;
    for(let y=0;y<a.height;y++)for(let x=0;x<a.width;x++){
      const a8=fitPixels[(y*a.width+x)*4+3];if(a8===255)encodedOpaque++;
      if(safe&&x>=Math.ceil(safe.x)&&x<Math.floor(safe.x+safe.w)&&y>=Math.ceil(safe.y)&&y<Math.floor(safe.y+safe.h)&&a8!==0)encodedSafeNonzero++;
    }
    // Restore exact PNG master from the original SVG raster.
    g.clearRect(0,0,a.width,a.height);g.drawImage(img,0,0,a.width,a.height);
    return {width:img.naturalWidth,height:img.naturalHeight,opaque,nonzero,safeNonzero,safePixels,safeLumaMin:lo,safeLumaMax:hi,textBBox:tb,png:c.toDataURL('image/png'),fitMime:fitUrl.slice(5,fitUrl.indexOf(';')),fitQuality:quality,fitDataUrlLength:fitUrl.length,fitWidth:fitImg.naturalWidth,fitHeight:fitImg.naturalHeight,encodedSafeNonzero,encodedOpaque};
  },asset);
 }
 // Baselines from exact trusted source functions. Only the pinned function code executes in isolated VM,
 // with fixed validated palette and no require, network, filesystem or user-supplied code.
 const b1=broadcast.slice(broadcast.indexOf('  function buildOverlaySvg()'),broadcast.indexOf('  function updateWizReadySummary'));
 const b2=appSource.slice(appSource.indexOf('function buildBgSvg('),appSource.indexOf('function segWire(',appSource.indexOf('function buildBgSvg(')));
 const sandbox={normalizeHex:x=>/^#[0-9a-f]{6}$/i.test(x)?x:null,hexRgb:x=>x.slice(1).match(/../g).map(t=>parseInt(t,16))};
 vm.runInNewContext(b1+b2+';this.templateOverlay=buildOverlaySvg;this.templateBg=buildBgSvg;',sandbox,{timeout:1000});
 const manualOverlay=await raster({svg:sandbox.templateOverlay(),width:1280,height:720,kind:'overlay',plan:{safeArea:{x:96,y:72,w:1088,h:576}}});
 const manualBackdrop=await raster({svg:sandbox.templateBg(themes.midnight.accent,'FIELD NOTES'),width:1280,height:720,kind:'backdrop',plan:{safeArea:{x:96,y:72,w:1088,h:576}}});
 check('actual manual transparent baseline intentionally empty',manualOverlay.nonzero===0);
 check('actual manual backdrop opaque',manualBackdrop.opaque===1280*720);
 for(const b of brands)for(const format of formats){
   const {id:brandId,...brand}=b;const brief={...common,...brand,format},id=brandId+'-'+format,kit=previewKit(brief,id,revision);check('complete matching kit '+id,kit.status==='preview-kit'&&kit.assets.length===4);
   const noteGraph={id,revision:0,nodes:[],premises:[],checks:[],failures:[]};const catalog=new Map();
   const pp=createEvidencePlanner({registry,readReceipt:i=>catalog.get(i)});
   const scoped=(nid,rest)=>catalog.set(nid,{siteId:scope.siteId,principalId:scope.principalId,dojoId:scope.dojoId,manifestDigest:scope.manifestDigest,graphId:id,id:nid,...rest});
   const records=[],notes=[];
   const computed=[];
   for(const a of kit.assets){
     const res=await raster(a),png=Buffer.from(res.png.split(',')[1],'base64');delete res.png;
     const total=a.width*a.height,transparent=['overlay','alert'].includes(a.kind);
     check('actual raster dimensions '+id+'/'+a.kind,res.width===a.width&&res.height===a.height);
     check('actual alpha '+id+'/'+a.kind,transparent?res.safePixels>0&&res.safeNonzero===0&&res.nonzero>0&&res.nonzero<total*.13:res.opaque===total);
     check('actual Gather-format data URL budget '+id+'/'+a.kind,res.fitDataUrlLength<850000&&res.fitWidth===a.width&&res.fitHeight===a.height&&res.fitMime===(transparent?'image/webp':'image/jpeg'));
     check('actual encoded alpha '+id+'/'+a.kind,transparent?res.encodedSafeNonzero===0:res.encodedOpaque===total);
     if(transparent)check('actual headline fits checked plaque '+id+'/'+a.kind,!!res.textBBox&&fit(res.textBBox,a.plan.titleRegion)&&a.plan.contrast>=7);
     if(a.kind==='logo'){
       const {ink,deep}=themes[brief.palette];
       const lum=hex=>hex.slice(1).match(/../g).map(d=>parseInt(d,16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((z,c,i)=>z+c*[.2126,.7152,.0722][i],0);
       const tb=res.textBBox,rad=112,inside=tb&&[[tb.x,tb.y],[tb.x+tb.w,tb.y],[tb.x,tb.y+tb.h],[tb.x+tb.w,tb.y+tb.h]].every(([x,y])=>(x-256)**2+(y-236)**2<rad**2);
       check('actual logo monogram bbox and contrast '+id,inside&&(Math.max(lum(ink),lum(deep))+.05)/(Math.min(lum(ink),lum(deep))+.05)>=7);
     }
     if(a.kind==='backdrop')check('actual quiet central backdrop '+id,res.safeLumaMax<100&&res.safeLumaMax-res.safeLumaMin<65);
     const row={kind:a.kind,svgSha256:a.assetHash,pngSha256:sha(png),pngBytes:png.length,...res};
     computed.push(row);
     if(format==='1280x720'){
       const filename=brandId+'-'+a.kind;writeFileSync(join(out,filename+'.svg'),a.svg);writeFileSync(join(out,filename+'.png'),png);if(brandId==='field-notes')media[a.kind]='data:image/png;base64,'+png.toString('base64');
     }
   }
   // Host-synthesized scoped notes. Independent validation uses actual raster geometry, typed interview and exact palette.
   const facts=[
     {id:'layout',value:{layout:brief.layout,format,assetKinds:kit.assets.map(x=>x.kind)},checker:'layout-checker'},
     {id:'theme',value:{palette:brief.palette,colors:themes[brief.palette],tone:brief.tone,typeface:brief.typeface},checker:'palette-checker'},
     {id:'title',value:{channel:brief.channel,alertText:brief.alertText,escaped:true},checker:'literal-checker'},
     {id:'safe-area',value:{camera:brief.webcamSafe,captions:brief.captionSafe,rendered:computed.filter(a=>a.kind==='overlay'||a.kind==='alert').map(a=>({kind:a.kind,safeNonzero:a.safeNonzero,safePixels:a.safePixels}))},checker:'raster-checker'},
   ];
   for(const f of facts){const node={id:f.id,kind:'render',goal:f.id,claim:digest({id,f}),producer:f.id+'-note',deps:[],required:[],childOf:null};noteGraph.nodes.push(node);const rid=f.id+'-checked';noteGraph.checks.push(rid);scoped(rid,{type:'claim',node:f.id,outcome:'verified',artifact:digest({id,f}),checker:f.checker,binding:claimBinding(scope,noteGraph,node,[],[])});const nid=f.id+'-draft';scoped(nid,{type:'worker-note',node:f.id,fact:f.id,value:digest(f.value),artifact:digest({id,f}),checker:f.checker,producer:f.id+'-note',claimReceipt:rid,outcome:'verified'});notes.push(nid);}
   noteGraph.nodes.push({id:'publication',kind:'documentation',goal:'production-approval',claim:digest({id,publication:false}),producer:'publish-note',deps:facts.map(x=>x.id),required:['production-authorization'],childOf:null});
   const missing='unused-publish';scoped(missing,{type:'worker-note',node:'publication',fact:'production-ready',value:digest(true),artifact:digest({id,missing}),checker:'publish-checker',producer:'publish-note',claimReceipt:'missing-check',outcome:'verified'});notes.push(missing);
   for(const nid of notes){const f=catalog.get(nid),valid=+noteGraph.checks.includes(f.claimReceipt),flags=[1,valid,0,0],model=infer(flags);check('frozen note selection '+id+'/'+nid,model.selected===(valid?'retain':'request'));records.push({noteId:nid,flags,model});}
   const sum=pp.summarize(token,noteGraph,notes);const rev=pp.review(token,noteGraph);
   check('complete scoped Dojo summary '+id,sum.status==='summary'&&sum.checked.length===4&&sum.held.length===1&&sum.missing.some(x=>x.premise==='production-authorization')&&rev.frontier.proposals.some(x=>x.action==='needs_clarification')&&sum.execution==='none'&&!sum.productionAuthorized);
   rows.push({id,briefHash:kit.briefHash,approvalDigest:kit.approvalDigest,raster:computed,modelNotes:records,summary:sum});
 }
 check('no site worker instance or production grant',registry.snapshot(token).instances.length===0&&!registry.snapshot(token).productionAuthorized);
 // Exact same actual generated PNGs as tested, visual contact sheet no external assets.
 const sheet='<html><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;background:#0b101c;color:#f3f7fb;font-family:DejaVu Sans,sans-serif;padding:52px;width:1600px}.header{display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:34px;border-bottom:1px solid #24364c;padding-bottom:26px}.eyebrow{font-size:15px;letter-spacing:4px;color:#66bcff;font-weight:700}h1{font-size:62px;letter-spacing:-2px;line-height:1;margin:12px 0 8px}p{font-size:18px;color:#b1ccdf;margin:0}.swatches{display:flex;gap:9px}.swatches i{width:40px;height:40px;border-radius:8px;border:1px solid #52657c}.grid{display:grid;grid-template-columns:1fr 1fr;gap:24px}.card{padding:18px;background:#111c2d;border:1px solid #24364c;border-radius:16px}.label{font-size:17px;letter-spacing:1px;font-weight:700;margin:0 0 12px;color:#e7f3ff}.frame{position:relative;width:100%;aspect-ratio:16/9;background:#101c2b;overflow:hidden;border:1px solid #293b52}.frame img{width:100%;height:100%;position:absolute;inset:0;object-fit:contain}.check{background-color:#1d3042;background-image:linear-gradient(45deg,#253e53 25%,transparent 25%),linear-gradient(-45deg,#253e53 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#253e53 75%),linear-gradient(-45deg,transparent 75%,#253e53 75%);background-size:32px 32px;background-position:0 0,0 16px,16px -16px,-16px 0}.logo{display:grid;place-items:center}.logo img{position:relative;width:55%;height:96%;object-fit:contain}.foot{font-size:16px;color:#91a8bf;margin-top:22px}.footer-grid{grid-column:1/-1;display:grid;grid-template-columns:1fr 1fr;gap:24px}.short{margin-top:8px}</style></head><body><header class="header"><div><div class="eyebrow">GATHER / DOJO • STATIC KIT PROTOTYPE</div><h1>FIELD NOTES</h1><p>Midnight palette · Editorial · 1280 × 720 · Transparent safe zones</p></div><div class="swatches"><i style="background:#080d19"></i><i style="background:#101e35"></i><i style="background:#66bcff"></i><i style="background:#f3f8ff"></i></div></header><main class="grid"><section class="card"><div class="label">01 / BRANDED BACKDROP</div><div class="frame"><img src="'+media.backdrop+'"></div></section><section class="card"><div class="label">02 / OVERLAY COMPOSITED ON BACKDROP</div><div class="frame"><img src="'+media.backdrop+'"><img src="'+media.overlay+'"></div></section><section class="card"><div class="label">03 / CHANNEL MONOGRAM</div><div class="frame logo"><img src="'+media.logo+'"></div></section><section class="card"><div class="label">04 / SILENT VISUAL ALERT (ALPHA)</div><div class="frame check"><img src="'+media.alert+'"></div></section><section class="card" style="grid-column:1/-1"><div class="label">05 / OVERLAY ALPHA — CHECKERBOARD IS NOT PART OF THE ASSET</div><div class="frame check" style="width:60%;margin:auto"><img src="'+media.overlay+'"></div></section></main><div class="foot">Actual rendered SVG/PNG assets · Owner approval required · No live stream, audio, video or external generative model.</div></body></html>';
 await page.setContent(sheet);await page.evaluate(()=>Promise.all([...document.images].map(x=>x.decode())));await page.screenshot({path:join(out,'field-notes-kit-preview-qualified.png'),fullPage:true});
 check('no network or page errors during actual render',outbound===0&&errors.length===0);
 const receipt={schema:'gather.dojo.static-kit-research.v1',sourceCommit:'fa803a9e054c613b88f7aabcb38e2b1bd1fa092f',axiomReference:'205b244c67584dfb3cbcf3c280c2e3938b0bd547',model:checkpoint.modelSha256,modelEligibleForRelease:false,checks,manualBaseline:{overlay:{nonzero:manualOverlay.nonzero,safePixels:manualOverlay.safePixels},backdrop:{opaque:manualBackdrop.opaque,safeLumaMin:manualBackdrop.safeLumaMin,safeLumaMax:manualBackdrop.safeLumaMax}},rows,contactSheet:{sha256:sha(readFileSync(join(out,'field-notes-kit-preview-qualified.png')))},scope:'Original deterministic static design from synthetic explicit typed answers; actual frozen metadata selection + independently checked receipt pool, not creative Neo deployment',execution:'none',productionAuthorized:false};
 writeFileSync(join(out,'qualification-hardened.json'),JSON.stringify(receipt,null,2)+'\n');
 console.log('PASS total '+checks+' actual checks, '+rows.length+' matching kits, '+rows.reduce((s,r)=>s+r.raster.length,0)+' actual PNG renders');
}finally{await browser.close();registry.close();rmSync(privateDir,{recursive:true,force:true});}
