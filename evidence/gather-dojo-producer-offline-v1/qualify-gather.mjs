import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,mkdtempSync,chmodSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';

const sha=v=>createHash('sha256').update(v).digest('hex');
const digest=v=>sha(JSON.stringify(v));
const root=process.env.GATHER_SOURCE_DIR,axiom=process.env.AXIOM_SOURCE_DIR;
assert.ok(isAbsolute(root||'')&&isAbsolute(axiom||''),'Trusted absolute local source directories required');
const pins={
 'kits/axiom-site-dojo-runtime-v1/registry.mjs':'6a545fc97c48ec0ff45cd92cb0d497504c3d2d5d',
 'kits/axiom-site-v1/contract.mjs':'6e659b54f05b3a14321274c1fd4c9c292a6c550a',
 'integrations/website-orchestration-v1/evidence-frontier.mjs':'67051edd3748fbe1fc14f15ca339de0d79cfa78c',
 'integrations/website-orchestration-v1/plan.mjs':'8a8cc594812141a3898c90b6dbae5e2450cc3cf5',
 'experiments/jepa-structured-worker-notes/checkpoint.json':'f8a58b597e256d19795347d27abdc508d9a00565'
};
for(const [file,wanted] of Object.entries(pins)){
 const b=readFileSync(join(axiom,file));assert.equal(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),wanted,file);
}
const {OfflineRegistry,sampleManifests}=await import(pathToFileURL(join(axiom,'kits/axiom-site-dojo-runtime-v1/registry.mjs')).href);
const {createEvidencePlanner,claimBinding}=await import(pathToFileURL(join(axiom,'integrations/website-orchestration-v1/evidence-frontier.mjs')).href);
const checkpoint=JSON.parse(readFileSync(join(axiom,'experiments/jepa-structured-worker-notes/checkpoint.json'),'utf8'));
assert.equal(checkpoint.modelSha256,'ceb9b50b5e59f14df5a2c7c6c96741db2e0eb4f3c65b4a7fef83a234d5e0be69');
assert.equal(digest(checkpoint.model),checkpoint.modelSha256);assert.equal(checkpoint.eligibleForRelease,false);
const names=['retain','request','omit'];
const enc=x=>[(x[0]+x[1])/2,(x[0]-x[1]+1)/2,(x[2]+x[3])/2,(x[2]-x[3]+1)/2];
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
function inference(before){
 const m=checkpoint.model,x=[...enc(before),0,0,0],h=m.w.map((w,i)=>Math.tanh(dot(w,x)+m.b[i]));
 const y=m.v.map((w,i)=>dot(w,h)+m.c[i]);const ranked=names.map((name,i)=>({name,cost:enc(Array.from({length:4},(_,j)=>+(i===j))).reduce((z,a,j)=>z+(a-y[j])**2,0)})).sort((a,b)=>a.cost-b.cost);
 return {action:ranked[0].name,latent:y,ranked};
}
let count=0;const test=(name,ok)=>{assert.ok(ok,name);count++;console.log('PASS '+name);};
const tree=spawnSync('git',['rev-parse','HEAD^{tree}'],{cwd:root,encoding:'utf8'}).stdout.trim();
assert.equal(spawnSync('git',['diff','--quiet','HEAD','--'],{cwd:root}).status,0,'Tracked source must match checked tree');
assert.ok(!existsSync(join(root,'.env'))&&!existsSync(join(root,'.env.local')),'Use a clean inert checkout without local provider or customer config');
for(const [file,wanted] of [['server.js','c6ea4477e1c387c08d771c98d9ee761f5cf3222a'],['lib/dojo-ai.js','9b915e066d233a9dbdf3371c60d61a1ffd7af44a']]){
 const b=readFileSync(join(root,file));assert.equal(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),wanted,file);
}
test('exact tested Gather tree',tree==='e3edd62d664db6fa5cd23595fef474dc11414f60');
const dir=mkdtempSync(join(tmpdir(),'gather-dojo-qualification-'));chmodSync(dir,0o700);
const registry=new OfflineRegistry({statePath:join(dir,'local.sqlite'),coreDir:dir,pythonPath:process.execPath});
const site=sampleManifests().gather,owner='gather-synthetic-owner';
const approved=registry.approveSite(owner,JSON.stringify(site));
test('actual isolated Gather logical Dojo registered locally',approved.status==='approved');
const token=registry.openLocalSession(site.siteId,owner),scope=registry.snapshot(token);
test('opaque scoped local session',scope.siteId===site.siteId && scope.productionAuthorized===false && !registry.openLocalSession(site.siteId,'another-owner'));
const port=await new Promise(resolve=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>resolve(n));});});
const server=spawn(process.execPath,['server.js'],{cwd:root,env:{PATH:process.env.PATH,HOME:process.env.HOME,PORT:String(port),NO_STORE_PERSIST:'1',ALLOW_ANON_STUDIOS:'1',GATHER_RELAY:'off'},stdio:'ignore'});
try{
 const base='http://127.0.0.1:'+port;for(let n=0;n<100;n++){try{if((await fetch(base+'/health')).ok)break;}catch{};if(n===99)throw Error('server not ready');await new Promise(r=>setTimeout(r,100));}
 let response=await fetch(base+'/api/ai');const status=await response.json();
 const require=createRequire(join(root,'package.json')); const direct=require('./lib/dojo-ai').status();
 test('actual HTTP status independently agrees with direct source',response.status===200&&digest(status)===digest(direct)&&status.provider==='dojo'&&!status.available);
 response=await fetch(base+'/api/ai',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mode:'agent',provider:'dojo',messages:[{role:'user',text:'inert fixture only'}]})});
 const refusal=await response.json();test('actual local agent refuses',response.status===503&&refusal.code==='dojo_unavailable');
 const nodes=[{id:'status',kind:'configuration',goal:'provider-status',claim:digest(['status',tree,status]),producer:'status-probe',deps:[],required:[],childOf:null},
 {id:'refusal',kind:'configuration',goal:'execution-refusal',claim:digest(['refusal',tree,503,refusal]),producer:'http-probe',deps:[],required:[],childOf:null},
 {id:'chat-qualification',kind:'documentation',goal:'chat-head',claim:digest(['chat-qualified',tree]),producer:'chat-worker',deps:['status','refusal'],required:['gather-chat-head-qualified'],childOf:null}];
 let graph={id:'gather-readiness',revision:0,nodes,premises:[],checks:[],failures:[]};
 const ledger=new Map(),p=createEvidencePlanner({registry,readReceipt:id=>ledger.get(id)});
 function record(id,rest){ledger.set(id,{siteId:scope.siteId,principalId:scope.principalId,dojoId:scope.dojoId,manifestDigest:scope.manifestDigest,graphId:graph.id,id,...rest});}
 record('status-checked',{type:'claim',node:'status',outcome:'verified',artifact:digest({tree,status}),checker:'source-status-check',binding:claimBinding(scope,graph,nodes[0],[],[])});
 record('refusal-checked',{type:'claim',node:'refusal',outcome:'verified',artifact:digest({tree,statusCode:503,refusal}),checker:'response-checker',binding:claimBinding(scope,graph,nodes[1],[],[])});
 graph={...graph,checks:['status-checked','refusal-checked']};
 const frontier=p.review(token,graph);
 test('actual prior receipts unlock only missing chat qualification',frontier.status==='proposed'&&frontier.frontier.proposals.some(x=>x.nodeId==='chat-qualification'&&x.action==='needs_clarification'));
 const makeNote=(id,node,fact,value,claimReceipt,checker,producer)=>record(id,{type:'worker-note',node,fact,value:digest(value),artifact:digest({tree,node,value}),claimReceipt,checker,producer,outcome:'verified'});
 makeNote('status-note','status','dojo-offline',status,'status-checked','source-status-check','status-probe');
 makeNote('status-duplicate','status','dojo-offline',status,'status-checked','source-status-check','http-probe');
 makeNote('refusal-note','refusal','agent-refused',refusal,'refusal-checked','response-checker','http-probe');
 makeNote('missing-note','chat-qualification','chat-head-qualified',false,'missing-check','response-checker','chat-worker');
 // Typed inputs only, derived from exact independent receipt bindings and duplicate content; no prose.
 const pool=[],receipts=[];
 for(const id of ['status-note','status-duplicate','refusal-note','missing-note']){
  const n=ledger.get(id),valid=+(graph.checks.includes(n.claimReceipt)&&ledger.get(n.claimReceipt)?.node===n.node&&n.checker!==n.producer),relevant=+nodes.some(x=>x.id===n.node),duplicate=+(valid&&pool.some(i=>ledger.get(i).fact===n.fact&&ledger.get(i).value===n.value)),conflict=+(pool.some(i=>ledger.get(i).fact===n.fact&&ledger.get(i).value!==n.value));
  const before=[relevant,valid,duplicate,conflict],decision=inference(before),expected=!relevant?'omit':!valid?'request':duplicate?'omit':'retain';
  test('actual frozen numeric inference '+id,decision.action===expected);
  if(decision.action==='retain'&&valid)pool.push(id);
  receipts.push({noteId:id,before,selected:decision.action,latent:decision.latent,ranked:decision.ranked,execution:'none'});
 }
 const summary=p.summarize(token,graph,['status-note','status-duplicate','refusal-note','missing-note']);
 test('complete pool source-linked summary, missing note withheld',summary.status==='summary'&&summary.checked.length===2&&summary.checked.find(x=>x.fact==='dojo-offline').sources.length===2&&summary.held.length===1&&summary.missing.some(x=>x.premise==='gather-chat-head-qualified'));
 const duplicateSummary=p.summarize(token,graph,[...pool,'status-duplicate']);
 test('independent deterministic duplicate pool retains source custody',duplicateSummary.checked.length===2&&duplicateSummary.checked.find(x=>x.fact==='dojo-offline').sources.length===2);
 // Inject a deliberately contradictory synthetic trusted-catalog note, never treated as actual observed data.
 makeNote('conflict-note','status','dojo-offline',{provider:'dojo',available:true},'status-checked','source-status-check','conflict-fixture');
 const conflictModel=inference([1,1,0,1]);const conflictSummary=p.summarize(token,graph,['status-note','status-duplicate','refusal-note','conflict-note','missing-note']);
 test('frozen model retains conflict flag; independently complete pool holds conflict',conflictModel.action==='retain'&&conflictSummary.held.some(x=>x.fact==='dojo-offline'&&x.reason==='contradictory-checked-notes')&&!conflictSummary.checked.some(x=>x.fact==='dojo-offline'));
 const forged=p.summarize({},graph,pool);
 test('invalid session rejected',forged.status==='rejected');
 test('no execution or production grant',summary.execution==='none'&&!summary.productionAuthorized&&registry.snapshot(token).instances.length===0);
 // Fresh domain-shaped synthetic producer facts; same learned structural flags, not a new semantic model.
 // All proposed durations and show IDs are caller-supplied fixtures; no creative output or site mutation.
 const scenarios=[
   {id:'science-panel',limit:1800,segments:[420,720,540],unknown:false},
   {id:'makers-show',limit:1200,segments:[300,480,480],unknown:false},
   {id:'interview',limit:1500,segments:[300,500,700],unknown:false},
   {id:'community',limit:2400,segments:[600,700],unknown:true}
 ];
 const producerResults=[];
 for(const q of scenarios){
   const modelNotes=[],local=new Map();
   const actualTotal=q.segments.reduce((a,b)=>a+b,0);
   // Separate BigInt check, not Lean; integer-only inputs with no text-derived arithmetic.
   const checkTotal=q.segments.map(BigInt).reduce((a,b)=>a+b,0n),remaining=BigInt(q.limit)-checkTotal;
   test('independent producer duration '+q.id,Number.isSafeInteger(actualTotal)&&BigInt(actualTotal)===checkTotal);
   const totalValue={scheduledSeconds:actualTotal,slotSeconds:q.limit,knownRemainingSeconds:Number(remaining),complete:!q.unknown};
   const pn={id:'timing',kind:'configuration',goal:'show-duration',claim:digest({fixture:q,totalValue}),producer:'timing-probe',deps:[],required:[],childOf:null};
   const rn={id:'readiness',kind:'documentation',goal:'show-readiness',claim:digest({fixture:q.id}),producer:'checklist-probe',deps:['timing'],required:q.unknown?['remaining-segment-duration']:['host-creative-content-approved'],childOf:null};
   const g={id:q.id,revision:0,nodes:[pn,rn],premises:[],checks:['timing-checked'],failures:[]};
   const scoped=(id,obj)=>local.set(id,{siteId:scope.siteId,principalId:scope.principalId,dojoId:scope.dojoId,manifestDigest:scope.manifestDigest,graphId:g.id,id,...obj});
   scoped('timing-checked',{type:'claim',node:'timing',outcome:'verified',artifact:digest({fixture:q,totalValue}),checker:'bigint-checker',binding:claimBinding(scope,g,pn,[],[])});
   const note=(id,node,fact,value,receipt,checker,producer)=>scoped(id,{type:'worker-note',node,fact,value:digest(value),artifact:digest({fixture:q.id,node,fact,value}),checker,producer,claimReceipt:receipt,outcome:'verified'});
   note('timing-note','timing','rundown-timing',totalValue,'timing-checked','bigint-checker','timing-probe');
   note('timing-duplicate','timing','rundown-timing',totalValue,'timing-checked','bigint-checker','second-probe');
   note('unverified-ready','readiness','show-ready',true,'unverified','readiness-checker','checklist-probe');
   const pp=createEvidencePlanner({registry,readReceipt:id=>local.get(id)});
   const ordered=['timing-note','timing-duplicate','unverified-ready'];const considered=[];
   for(const id of ordered){
     const n=local.get(id);const valid=+(g.checks.includes(n.claimReceipt)&&local.get(n.claimReceipt)?.node===n.node&&n.producer!==n.checker);
     const before=[1,valid,+(valid&&considered.some(x=>local.get(x).fact===n.fact&&local.get(x).value===n.value)),0];
     const prediction=inference(before);test('frozen producer note '+q.id+'/'+id,prediction.action===(valid?(before[2]?'omit':'retain'):'request'));
     modelNotes.push({noteId:id,before,prediction});considered.push(id);
   }
   const sum=pp.summarize(token,g,ordered),review=pp.review(token,g);
   test('actual controller producer pool '+q.id,sum.status==='summary'&&sum.checked.length===1&&sum.checked[0].sources.length===2&&sum.held.length===1&&sum.missing.length===1&&review.frontier.proposals.some(x=>x.action==='needs_clarification'));
   producerResults.push({id:q.id,fixture:q,totalValue,modelNotes,summary:sum,execution:'none'});
 }
 console.log(JSON.stringify({schema:'gather.offline-readiness-evidence.v1',sourceCommit:'e71bba454b702c28a8d6bb989689e05f8cb4f407',tree,axiomCommit:'205b244c67584dfb3cbcf3c280c2e3938b0bd547',model:checkpoint.modelSha256,eligibleForRelease:false,checks:count,modelReceipts:receipts,summary,producerResults,conflictControl:{model:conflictModel.action,held:conflictSummary.held},scope:'synthetic owner/local fixture; actual HTTP evidence; no Neo general conversation or production dispatch',execution:'none'},null,2));
}finally{server.kill();registry.close();rmSync(dir,{recursive:true,force:true});}
