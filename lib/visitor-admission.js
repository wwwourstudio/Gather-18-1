'use strict';
// Bounded real account/owner/store admission capability. No HTTP action,
// playback, chat writer or route is activated. Only local memory-store atomic
// single-key operations are qualified; other backends stay unavailable.
const crypto=require('node:crypto');
const {store}=require('./store');
const {authUser}=require('./accounts');
const INVITE_TTL=15*60_000, SESSION_TTL=15*60_000, HOST_STALE=20_000;
const error=(status,message)=>Object.assign(new Error(message),{status});
const code=x=>typeof x==='string'&&/^[a-z0-9-]{3,32}$/.test(x)?x:'';
const parse=x=>{try{return typeof x==='string'?JSON.parse(x):x}catch{return null}};
const token=(prefix)=>prefix+crypto.randomBytes(32).toString('base64url');
const digest=x=>crypto.createHash('sha256').update(x).digest('hex');
const valid=(x,prefix)=>typeof x==='string'&&x.startsWith(prefix)&&/^[A-Za-z0-9_-]{43}$/.test(x.slice(prefix.length));
const inviteKey=h=>'g:visitor-v1:invite:'+h;
const sessionKey=h=>'g:visitor-v1:session:'+h;
// Written ONLY by a future trusted verified creation/lifetime seam. No migration
// or inference of an original creator from a mutable current owner.
const creatorKey=(studio,host)=>'g:visitor-v1:creation-owner:'+studio+':'+host;
const present=x=>typeof x==='string'&&x.length>0;
const creationId=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const creatorProof=x=>!!x&&typeof x==='object'&&!Array.isArray(x)&&
  Object.keys(x).length===5&&['kind','studio','creator','host','creationId'].every(k=>Object.hasOwn(x,k));
function createVisitorAdmission({backend=store,authenticateOwner=authUser,now=Date.now}={}) {
  // Keep production Redis and serverless explicitly unqualified until the
  // authoritative transaction and backing capacity are independently checked.
  const requireBackend=()=>{if(backend?.kind!=='memory'||typeof backend.pipe!=='function')throw error(503,'Visitor admission backend is not qualified');};
  const pipe=cmds=>backend.pipe(cmds);
  const stateKeys=studio=>({owner:'g:'+studio+':owner',host:'g:'+studio+':host',state:'g:'+studio+':state',members:'g:'+studio+':m'});
  function scopeCommands(studio,host){
    const k=stateKeys(studio);
    return [['GET',k.owner],['GET',k.host],['GET',k.state],['HGET',k.members,host],['GET',creatorKey(studio,host)]];
  }
  function scopeSnapshot(studio,expectedHost,values,at){
    const [ownerRaw,host,state,memberRaw,creatorRaw]=values;
    const owner=parse(ownerRaw), member=parse(memberRaw), creator=parse(creatorRaw), room=parse(state);
    if(!room||typeof room!=='object'||Array.isArray(room)||host!==expectedHost||!present(owner?.u)||member?.id!==host||member?.u!==owner.u||
      !Number.isSafeInteger(member.seen)||member.seen>at||at-member.seen>HOST_STALE||
      !creatorProof(creator)||creator.kind!=='visitor-creation-owner.v1'||creator.studio!==studio||creator.host!==host||
      creator.creator!==owner.u||!creationId(creator.creationId))return null;
    return {studio,owner:owner.u,host,creationId:creator.creationId};
  }
  async function ownerScope(studio) {
    const [host]=await pipe([['GET',stateKeys(studio).host]]);
    if(!present(host))return null;
    const snapshot=await pipe(scopeCommands(studio,host));
    return scopeSnapshot(studio,host,snapshot,now());
  }
  async function authenticatedOwner(studio,acct) {
    requireBackend();
    if(!code(studio)||typeof acct!=='string'||!acct||acct.length>512)throw error(401,'Owner sign-in required');
    let account; try{account=await authenticateOwner(acct)}catch{throw error(401,'Owner sign-in required')}
    const scope=await ownerScope(studio);
    // Role/host-seat assertion alone is insufficient. The active host member
    // must be the signed-in account recorded as authoritative studio owner.
    if(!scope||account?.id!==scope.owner)throw error(403,'Only the active signed-in studio owner may manage visitor invites');
    return scope;
  }
  const sameScope=(a,b)=>!!a&&!!b&&a.studio===b.studio&&a.owner===b.owner&&a.host===b.host&&a.creationId===b.creationId;
  const liveRecord=(r,kind,at=now())=>r?.kind===kind&&code(r.studio)&&present(r.owner)&&present(r.host)&&creationId(r.creationId)&&Number.isSafeInteger(r.expiresAt)&&r.expiresAt>at;
  async function saveNew(key,record) {
    const seconds=Math.max(1,Math.ceil((record.expiresAt-now())/1000));
    const [ok]=await pipe([['SET',key,JSON.stringify(record),'NX','EX',seconds]]);
    if(ok!=='OK')throw error(503,'Visitor credential unavailable');
  }
  async function issueInvite({studio,acct}={}) {
    const scope=await authenticatedOwner(studio,acct);
    const invite=token('gvi_'), h=digest(invite), record={kind:'visitor-invite',...scope,expiresAt:now()+INVITE_TTL};
    await saveNew(inviteKey(h),record);
    try { if(!sameScope(await authenticatedOwner(studio,acct),scope))throw error(403,'Owner scope changed'); }
    catch(e){await pipe([['DEL',inviteKey(h)]]);throw e}
    return {invite,expiresAt:record.expiresAt};
  }
  async function readInvite(studio,h) {
    const [raw]=await pipe([['GET',inviteKey(h)]]);
    const r=parse(raw);
    if(!liveRecord(r,'visitor-invite')||r.studio!==studio)return null;
    // Initial read only identifies immutable keys. The final memory pipeline
    // is a synchronous snapshot, not an asserted distributed transaction.
    const [again,...scope]=await pipe([['GET',inviteKey(h)],...scopeCommands(studio,r.host)]);
    const at=now();
    return again===raw&&liveRecord(r,'visitor-invite',at)&&sameScope(r,scopeSnapshot(studio,r.host,scope,at))?r:null;
  }
  async function redeemInvite({studio,invite,name}={}) {
    requireBackend();
    if(!code(studio)||!valid(invite,'gvi_'))throw error(401,'Visitor invite unavailable');
    const display=typeof name==='string'?name.replace(/[\u0000-\u001f\u007f<>]/g,'').trim().slice(0,24):'';
    if(!display||/^(host|admin|mod|moderator|gather|producer|dojo)$/i.test(display))throw error(400,'Choose an ordinary visitor chat name');
    const parent=digest(invite), i=await readInvite(studio,parent);
    if(!i)throw error(401,'Visitor invite unavailable');
    const session=token('gvs_'), h=digest(session);
    const record={kind:'visitor-session',studio:i.studio,owner:i.owner,host:i.host,creationId:i.creationId,parent,subject:crypto.randomUUID(),
      identity:crypto.randomUUID(),name:display,expiresAt:Math.min(i.expiresAt,now()+SESSION_TTL)};
    await saveNew(sessionKey(h),record);
    if(!(await resolveVisitor({studio,session}))){
      await pipe([['DEL',sessionKey(h)]]);throw error(401,'Visitor invite unavailable');
    }
    return {session,identity:record.identity,expiresAt:record.expiresAt};
  }
  async function resolveVisitor({studio,session}={}) {
    requireBackend();
    if(!code(studio)||!valid(session,'gvs_'))return null;
    const h=digest(session), [raw]=await pipe([['GET',sessionKey(h)]]), r=parse(raw);
    if(!liveRecord(r,'visitor-session')||r.studio!==studio||!present(r.subject)||!present(r.identity)||!present(r.name)||
      typeof r.parent!=='string'||!/^[a-f0-9]{64}$/.test(r.parent))return null;
    // This final memory pipe reads every authority-bearing record together;
    // no asynchronous operation follows the snapshot before returning scope.
    const [again,parentRaw,...scope]=await pipe([
      ['GET',sessionKey(h)],['GET',inviteKey(r.parent)],...scopeCommands(studio,r.host),
    ]);
    const at=now(), parent=parse(parentRaw), current=scopeSnapshot(studio,r.host,scope,at);
    if(again!==raw||!liveRecord(r,'visitor-session',at)||!liveRecord(parent,'visitor-invite',at)||
      !sameScope(r,parent)||!sameScope(r,current)||r.expiresAt>parent.expiresAt)return null;
    // Internal trusted scope, not a studio member or commerce Watch viewer.
    return {kind:'visitor',studio:r.studio,subject:r.subject,identity:r.identity,name:r.name,active:true,expiresAt:r.expiresAt};
  }
  async function revokeInvite({studio,acct,invite}={}) {
    const scope=await authenticatedOwner(studio,acct);
    if(!valid(invite,'gvi_'))throw error(400,'Visitor invite unavailable');
    const h=digest(invite), [raw]=await pipe([['GET',inviteKey(h)]]), r=parse(raw);
    if(!r)return {revoked:true};
    if(!sameScope(r,scope))throw error(403,'Invite belongs to another owner scope');
    if(!sameScope(await authenticatedOwner(studio,acct),scope))throw error(403,'Owner scope changed');
    await pipe([['DEL',inviteKey(h)]]);
    return {revoked:true};
  }
  async function retireVisitor({studio,session}={}) {
    requireBackend();
    if(!code(studio)||!valid(session,'gvs_'))return {retired:true};
    const h=digest(session),[raw]=await pipe([['GET',sessionKey(h)]]),r=parse(raw);
    if(r?.studio===studio&&r.kind==='visitor-session')await pipe([['DEL',sessionKey(h)]]);
    return {retired:true};
  }
  return Object.freeze({issueInvite,redeemInvite,resolveVisitor,revokeInvite,retireVisitor});
}
module.exports={createVisitorAdmission};
