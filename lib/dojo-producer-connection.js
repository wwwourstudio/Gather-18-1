'use strict';
// Narrow, opt-in, host-managed site Dojo adapter. No public remote address,
// raw prompts, arbitrary actions or supplied authorization flags.
const {randomUUID,createHash}=require('node:crypto');
const MODE='dojo-producer-status-preview';
const COMMANDS=Object.freeze({status:null,controller:'controller',layouts:'look:layouts',chat:'chat'});
const own=(x,k)=>Object.hasOwn(x,k);
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>own(x,k));
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(x);
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const digest=x=>createHash('sha256').update(JSON.stringify(x,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)).digest('hex');
function validSummary(s){
  if(!exact(s,['version','speaker','audience','siteId','sourceRevision','requestId','kind','status','reason','execution','proofVerified','productionAuthorized','boundaryReceiptHash','evidence','summaryHash','replayed']))return false;
  const {summaryHash,replayed,...base}=s;
  return typeof replayed==='boolean'&&base.evidence===null&&base.reason==='no_qualified_private_runtime'&&hash(summaryHash)&&summaryHash===digest(base);
}
const fail=(status,code)=>({httpStatus:status,body:{provider:'dojo',code,available:false,execution:'none'}});
// Only local trusted host code can install a binding; HTTP callers cannot.
// An installed provider must have exact approved studio+host-subject scope.
let installed=null;
function installProducerBinding(binding){
  if(installed||!binding||typeof binding.lookup!=='function')throw Error('Explicit single local binding required');
  installed=binding;
  return ()=>{if(installed===binding)installed=null};
}
function createProducerConnection({verifyStudioAuth,lookup=async ctx=>installed?.lookup(ctx)}){
  if(typeof verifyStudioAuth!=='function')throw Error('Authoritative studio auth required');
  return async body=>{
    if(!exact(body,['mode','studio','id','tok','command'])||body.mode!==MODE||
       !id(body.studio)||!id(body.id)||typeof body.tok!=='string'||body.tok.length<1||body.tok.length>512||
       typeof body.command!=='string'||!own(COMMANDS,body.command))return fail(400,'dojo_typed_request_required');
    const authInput={studio:body.studio,id:body.id,tok:body.tok};
    const valid=async()=>{try{const ctx=await verifyStudioAuth(authInput);
      return ctx?.role==='host'&&ctx.studio===body.studio&&ctx.sub===body.id?ctx:null}catch{return null}};
    const ctx=await valid();
    if(!ctx)return fail(403,'dojo_host_required');
    try{
      const b=await lookup(ctx);
      // Explicit owner-approved local binding is separate from role authentication.
      if(!b||b.studio!==ctx.studio||b.hostSubject!==ctx.sub||b.siteId!=='gather-offline'||
         !hash(b.sourceRevision)||typeof b.status!=='function')return fail(503,'dojo_connection_unavailable');
      const requestId=randomUUID(), q={version:'axiom.site.v1',requestId,siteId:b.siteId,sourceRevision:b.sourceRevision,
        page:'workspace',component:'assistant',capability:'manual-help',kind:'status',inputs:{},evidence:[]};
      // The trusted adapter is pinned local host code, not a browser-configurable endpoint.
      const reply=await b.status(q);
      const cur=await valid();
      if(!cur||await lookup(cur)!==b)return fail(403,'dojo_host_scope_changed');
      const s=reply?.body;
      if(reply?.httpStatus!==200||s?.version!=='axiom.site-dojo.loopback-fixture.v1'||
         s.speaker!=='site-dojo-controller'||s.audience!=='bound-synthetic-loopback-only'||
         s.siteId!==q.siteId||s.sourceRevision!==q.sourceRevision||s.requestId!==requestId||
         s.kind!=='status'||s.status!=='unavailable'||s.execution!=='none'||s.productionAuthorized!==false||
         s.proofVerified!==false||!hash(s.boundaryReceiptHash)||!validSummary(s))return fail(503,'dojo_checked_status_unavailable');
      // Axiom receipt reports capability unavailable. Navigation is a manual,
      // statically allowlisted suggestion, NEVER a model-selected or live action.
      return {httpStatus:200,body:{schema:'gather.dojo.producer-preview.v1',provider:'dojo',connection:'local-synthetic-status',
        available:false,capabilityStatus:'unavailable',productionAuthorized:false,requestId,receiptHash:s.summaryHash,
        command:body.command,preview:COMMANDS[body.command],execution:'none',confirmationRequired:COMMANDS[body.command]!==null}};
    }catch{return fail(503,'dojo_checked_status_unavailable')}
  };
}
const run=createProducerConnection({verifyStudioAuth:body=>require('./studio').verifyStudioAuth(body)});
async function handleProducerConnection(_req,res,body){
  const result=await run(body);
  res.statusCode=result.httpStatus;res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json; charset=utf-8');
  return res.end(JSON.stringify(result.body));
}
module.exports={MODE,installProducerBinding,createProducerConnection,handleProducerConnection};
