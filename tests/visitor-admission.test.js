'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const crypto=require('node:crypto');
process.env.NO_STORE_PERSIST='1';
global.fetch=async()=>{throw Error('Unexpected external transport')};
const {store}=require('../lib/store');
const {handleAccount}=require('../lib/accounts');
const {handle,verifyStudioAuth}=require('../lib/studio');
const {createVisitorAdmission}=require('../lib/visitor-admission');
const {createVisitorLifecycle}=require('../lib/visitor-lifecycle');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
let sequence=0;
async function trustedCreationProof(studio,host,creator){
  // Test-only mismatching record for negative coverage; no production migration.
  const value={kind:'visitor-creation-owner.v1',studio,host:host.id,creator,creationId:crypto.randomUUID()};
  const [ok]=await store.pipe([['SET','g:visitor-v1:creation-owner:'+studio+':'+host.id,JSON.stringify(value),'NX']]);
  assert.equal(ok,'OK');
}
async function fixture({trusted=true}={}){
  const id=++sequence,studio='visitor-owner-fixture-'+id;
  const account=await handleAccount('signup',{email:'fixture-owner-'+id+'@example.invalid',password:'synthetic-password-owner',name:'Fixture Owner',agree:true},{ip:'fixture-owner-'+id});
  const other=await handleAccount('signup',{email:'fixture-other-'+id+'@example.invalid',password:'synthetic-password-other',name:'Fixture Other',agree:true},{ip:'fixture-other-'+id});
  const host=await handle('join',{studio,name:'Fixture Owner',acct:account.token,intent:trusted?'create':'legacy',dev:'a'.repeat(24)});
  return {studio,account,other,host};
}
test('actual account owner issues distinct visitor-only invite and session in local store',async()=>{
  assert.equal(store.kind,'memory');
  const f=await fixture(),a=createVisitorAdmission();
  const [creationRaw]=await store.pipe([['GET','g:visitor-v1:creation-owner:'+f.studio+':'+f.host.id]]);
  const creation=JSON.parse(creationRaw);
  assert.equal(creation.creator,f.account.user.id);assert.equal(creation.host,f.host.id);
  assert.equal(creation.kind,'visitor-creation-owner.v1');
  await assert.rejects(a.issueInvite({studio:f.studio,acct:f.other.token}),{status:403});
  const i=await a.issueInvite({studio:f.studio,acct:f.account.token});
  const v=await a.redeemInvite({studio:f.studio,invite:i.invite,name:'Visitor'});
  assert.ok(v.expiresAt<=i.expiresAt);
  const r=await a.resolveVisitor({studio:f.studio,session:v.session});
  assert.equal(r.kind,'visitor');assert.ok(r.active);assert.equal(r.identity,v.identity);assert.equal(r.name,'Visitor');
  assert.equal(r.studio,f.studio);assert.notEqual(v.session,i.invite);assert.notEqual(v.identity,v.session);
  const [inviteRaw,sessionRaw]=await store.pipe([['GET','g:visitor-v1:invite:'+sha(i.invite)],['GET','g:visitor-v1:session:'+sha(v.session)]]);
  assert.ok(inviteRaw&&sessionRaw);assert.equal((inviteRaw+sessionRaw).includes(i.invite),false);assert.equal((inviteRaw+sessionRaw).includes(v.session),false);
  // Existing actual studio/member and Watch viewer authority remain separate.
  assert.equal(await verifyStudioAuth({studio:f.studio,vid:r.subject,vtok:v.session}),null);
  assert.equal(await verifyStudioAuth({studio:f.studio,token:v.session}),null);
  assert.equal(await a.resolveVisitor({studio:f.studio,session:i.invite}),null);
  assert.equal(await a.resolveVisitor({studio:'another-fixture',session:v.session}),null);
  const lifecycle=createVisitorLifecycle({resolveVisitor:a.resolveVisitor,readPublishedLiveChat:async scope=>({found:true,title:scope.studio,watch:{chat:false},chat:[]}),writeOrdinaryChat:async()=>{throw Error('No chat write fixture')}});
  assert.equal((await lifecycle.dispatch({action:'initial',studio:f.studio,session:v.session})).title,f.studio);
  assert.deepEqual(await a.retireVisitor({studio:f.studio,session:v.session}),{retired:true});
  assert.equal(await a.resolveVisitor({studio:f.studio,session:v.session}),null);
});
test('owner revocation invalidates all sessions, independent self retirement does not affect parent',async()=>{
  const f=await fixture(),a=createVisitorAdmission();
  const i=await a.issueInvite({studio:f.studio,acct:f.account.token});
  const one=await a.redeemInvite({studio:f.studio,invite:i.invite,name:'One'});
  const two=await a.redeemInvite({studio:f.studio,invite:i.invite,name:'Two'});
  assert.notEqual(one.identity,two.identity);
  await a.retireVisitor({studio:f.studio,session:one.session});
  assert.equal(await a.resolveVisitor({studio:f.studio,session:one.session}),null);
  assert.ok(await a.resolveVisitor({studio:f.studio,session:two.session}));
  await assert.rejects(a.revokeInvite({studio:f.studio,acct:f.other.token,invite:i.invite}),{status:403});
  await a.revokeInvite({studio:f.studio,acct:f.account.token,invite:i.invite});
  assert.equal(await a.resolveVisitor({studio:f.studio,session:two.session}),null);
  await assert.rejects(a.redeemInvite({studio:f.studio,invite:i.invite,name:'Three'}),{status:401});
});
test('closed and reopened studio cannot reuse old visitor invitation or mount identity',async()=>{
  const f=await fixture(),a=createVisitorAdmission();
  const i=await a.issueInvite({studio:f.studio,acct:f.account.token});
  const v=await a.redeemInvite({studio:f.studio,invite:i.invite,name:'Visitor'});
  await handle('leave',{studio:f.studio,id:f.host.id,tok:f.host.tok,why:'left'});
  assert.equal(await a.resolveVisitor({studio:f.studio,session:v.session}),null);
  const replacement=await handle('join',{studio:f.studio,acct:f.account.token,name:'Fixture Owner',intent:'create',dev:'a'.repeat(24)});
  assert.notEqual(replacement.id,f.host.id);
  await assert.rejects(a.redeemInvite({studio:f.studio,invite:i.invite,name:'Visitor'}),{status:401});
  assert.equal(await a.resolveVisitor({studio:f.studio,session:v.session}),null);
  await assert.rejects(a.issueInvite({studio:f.studio,acct:f.account.token}),{status:403});
  const newlyCreated=await fixture();
  const fresh=await a.issueInvite({studio:newlyCreated.studio,acct:newlyCreated.account.token});
  const next=await a.redeemInvite({studio:newlyCreated.studio,invite:fresh.invite,name:'Visitor'});
  assert.notEqual(next.identity,v.identity);
});
test('bounded recorded deadline and unqualified production backends fail closed',async()=>{
  const f=await fixture();
  let advance=0;const a=createVisitorAdmission({now:()=>Date.now()+advance});
  const i=await a.issueInvite({studio:f.studio,acct:f.account.token});
  const v=await a.redeemInvite({studio:f.studio,invite:i.invite,name:'Visitor'});
  advance=15*60_000+1;
  assert.equal(await a.resolveVisitor({studio:f.studio,session:v.session}),null);
  await assert.rejects(a.redeemInvite({studio:f.studio,invite:i.invite,name:'Visitor'}),{status:401});
  let calls=0;const other=createVisitorAdmission({backend:{kind:'redis-rest',pipe:async()=>{calls++;throw Error('Unexpected')}},authenticateOwner:async()=>{calls++;throw Error('Unexpected')}});
  await assert.rejects(other.issueInvite({studio:f.studio,acct:f.account.token}),{status:503});
  await assert.rejects(other.resolveVisitor({studio:f.studio,session:v.session}),{status:503});
  assert.equal(calls,0);
});
test('a temporary inherited host seat does not establish owner invite authority',async()=>{
  const f=await fixture(),a=createVisitorAdmission();
  const i=await a.issueInvite({studio:f.studio,acct:f.account.token});
  const v=await a.redeemInvite({studio:f.studio,invite:i.invite,name:'Visitor'});
  const guest=await handle('join',{studio:f.studio,acct:f.other.token,name:'Fixture Other',intent:'join',dev:'b'.repeat(24)});
  // Existing dropped-connection behavior temporarily hands the host seat over
  // while retaining the recorded owner. That seat alone cannot issue invites.
  await handle('leave',{studio:f.studio,id:f.host.id,tok:f.host.tok});
  assert.equal((await verifyStudioAuth({studio:f.studio,id:guest.id,tok:guest.tok})).role,'host');
  await assert.rejects(a.issueInvite({studio:f.studio,acct:f.other.token}),{status:403});
  await assert.rejects(a.issueInvite({studio:f.studio,acct:f.account.token}),{status:403});
  assert.equal(await a.resolveVisitor({studio:f.studio,session:v.session}),null);
  const restored=await handle('join',{studio:f.studio,acct:f.account.token,name:'Fixture Owner',intent:'join',dev:'a'.repeat(24)});
  assert.equal(restored.host,restored.id);
  await assert.rejects(a.redeemInvite({studio:f.studio,invite:i.invite,name:'Visitor'}),{status:401});
  // No inference from restored host seat: only a verified lifetime continuation
  // can install the new host-instance receipt in future production.
  await assert.rejects(a.issueInvite({studio:f.studio,acct:f.account.token}),{status:403});
});
test('completed owner revocation prevents any concurrent redemption from remaining valid',async()=>{
  const f=await fixture(),a=createVisitorAdmission();
  const i=await a.issueInvite({studio:f.studio,acct:f.account.token}); 
  const [redeem,revoke]=await Promise.allSettled([
    a.redeemInvite({studio:f.studio,invite:i.invite,name:'Visitor'}),
    a.revokeInvite({studio:f.studio,acct:f.account.token,invite:i.invite}),
  ]);
  assert.equal(revoke.status,'fulfilled');
  if(redeem.status==='fulfilled')assert.equal(await a.resolveVisitor({studio:f.studio,session:redeem.value.session}),null);
  else assert.equal(redeem.reason.status,401);
  await assert.rejects(a.redeemInvite({studio:f.studio,invite:i.invite,name:'Visitor'}),{status:401});
});

test('legacy creator proof absent and mutable-owner transfer both fail closed',async()=>{
  const legacy=await fixture({trusted:false}),a=createVisitorAdmission();
  await assert.rejects(a.issueInvite({studio:legacy.studio,acct:legacy.account.token}),{status:403});
  const f=await fixture();
  const i=await a.issueInvite({studio:f.studio,acct:f.account.token});
  const v=await a.redeemInvite({studio:f.studio,invite:i.invite,name:'Visitor'});
  const guest=await handle('join',{studio:f.studio,acct:f.other.token,name:'Fixture Other',intent:'join',dev:'b'.repeat(24)});
  await handle('leave',{studio:f.studio,id:f.host.id,tok:f.host.tok,why:'left'});
  const [own]=await store.pipe([['GET','g:'+f.studio+':owner']]);
  assert.equal(JSON.parse(own).u,f.other.user.id);
  assert.equal(await a.resolveVisitor({studio:f.studio,session:v.session}),null);
  await assert.rejects(a.issueInvite({studio:f.studio,acct:f.other.token}),{status:403});
  // Even a typed continuation bound to the original creator must not give the
  // new mutable owner authority. An actual new authenticated creation is
  // required; we do not migrate or grant this legacy ownership transfer.
  await trustedCreationProof(f.studio,guest,f.account.user.id);
  await assert.rejects(a.issueInvite({studio:f.studio,acct:f.other.token}),{status:403});
  await assert.rejects(a.issueInvite({studio:f.studio,acct:f.account.token}),{status:403});
});
test('memory resolver final authority snapshot contains every record and rejects intervening retirement',async()=>{
  const f=await fixture(),a=createVisitorAdmission(),i=await a.issueInvite({studio:f.studio,acct:f.account.token});
  const v=await a.redeemInvite({studio:f.studio,invite:i.invite,name:'Visitor'});
  const calls=[];
  const adapter={kind:'memory',pipe:async commands=>{calls.push(commands);return store.pipe(commands)}};
  const check=createVisitorAdmission({backend:adapter});
  assert.ok(await check.resolveVisitor({studio:f.studio,session:v.session}));
  assert.equal(calls.length,2);
  assert.equal(calls[0].length,1);
  assert.deepEqual(calls[1].map(c=>c[0]),['GET','GET','GET','GET','GET','HGET','GET']);
  assert.equal(calls[1].length,7);
  const mutations=[
    async x=>store.pipe([['DEL','g:visitor-v1:invite:'+sha(x.invite)]]),
    async x=>store.pipe([['DEL','g:visitor-v1:session:'+sha(x.session)]]),
    async x=>store.pipe([['DEL','g:'+x.studio+':state']]),
    async x=>store.pipe([['SET','g:'+x.studio+':state','invalid fixture state']]),
    async x=>store.pipe([['HDEL','g:'+x.studio+':m',x.host.id]]),
    async x=>store.pipe([['DEL','g:visitor-v1:creation-owner:'+x.studio+':'+x.host.id]]),
    async x=>store.pipe([['SET','g:'+x.studio+':owner',JSON.stringify({u:x.other.user.id})]]),
    async x=>store.pipe([['SET','g:'+x.studio+':host','fixture-retired-host']]),
  ];
  for(const mutate of mutations){
    const x=await fixture(), adm=createVisitorAdmission(), invite=await adm.issueInvite({studio:x.studio,acct:x.account.token}),
      session=await adm.redeemInvite({studio:x.studio,invite:invite.invite,name:'Visitor'});
    let count=0;
    const interleaved={kind:'memory',pipe:async commands=>{
      count++;const result=await store.pipe(commands);
      if(count===1)await mutate({...x,invite:invite.invite,session:session.session});
      return result;
    }};
    assert.equal(await createVisitorAdmission({backend:interleaved}).resolveVisitor({studio:x.studio,session:session.session}),null);
    assert.equal(count,2);
  }
});
test('concurrent explicit fresh creation has exactly one actual creator and immutable receipt',async()=>{
  const n=++sequence,studio='visitor-race-fixture-'+n;
  const users=await Promise.all([
    handleAccount('signup',{email:'race-a-'+n+'@example.invalid',password:'synthetic-race-password',name:'Race A',agree:true},{ip:'race-a-'+n}),
    handleAccount('signup',{email:'race-b-'+n+'@example.invalid',password:'synthetic-race-password',name:'Race B',agree:true},{ip:'race-b-'+n}),
  ]);
  const results=await Promise.allSettled(users.map((u,i)=>handle('join',{studio,name:'Race fixture',acct:u.token,intent:'create',dev:String(i+1).repeat(24)})));
  const fulfilled=results.filter(x=>x.status==='fulfilled');
  assert.equal(fulfilled.length,1);
  assert.equal(results.filter(x=>x.status==='rejected')[0].reason.status,409);
  const winner=fulfilled[0].value, winIndex=results.indexOf(fulfilled[0]), account=users[winIndex];
  const [owner,host,state,members,proof]=await store.pipe([
    ['GET','g:'+studio+':owner'],['GET','g:'+studio+':host'],['GET','g:'+studio+':state'],['HGETALL','g:'+studio+':m'],
    ['GET','g:visitor-v1:creation-owner:'+studio+':'+winner.id],
  ]);
  assert.equal(host,winner.id);assert.equal(JSON.parse(owner).u,account.user.id);
  assert.deepEqual(JSON.parse(state).stage,[winner.id]);assert.equal(members.length,2);
  const r=JSON.parse(proof);assert.equal(r.creator,account.user.id);assert.equal(r.host,winner.id);
  const a=createVisitorAdmission();
  assert.ok((await a.issueInvite({studio,acct:account.token})).invite);
  await assert.rejects(a.issueInvite({studio,acct:users[1-winIndex].token}),{status:403});
});
test('anonymous and pre-reserved creation do not receive unverified creator proof',async()=>{
  const original=process.env.ALLOW_ANON_STUDIOS;
  process.env.ALLOW_ANON_STUDIOS='1';
  try{
    const studio='visitor-anon-fixture', host=await handle('join',{studio,name:'Anonymous fixture',intent:'create',dev:'a'.repeat(24)});
    assert.equal((await store.pipe([['GET','g:visitor-v1:creation-owner:'+studio+':'+host.id]]))[0],null);
  }finally{if(original===undefined)delete process.env.ALLOW_ANON_STUDIOS;else process.env.ALLOW_ANON_STUDIOS=original;}
  const f=await fixture(),reserved='visitor-reserved-fixture';
  await store.pipe([['SET','g:'+reserved+':reserved',f.account.user.id]]);
  const host=await handle('join',{studio:reserved,acct:f.account.token,intent:'create',name:'Reserved fixture',dev:'b'.repeat(24)});
  assert.equal((await store.pipe([['GET','g:visitor-v1:creation-owner:'+reserved+':'+host.id]]))[0],null);
  await assert.rejects(createVisitorAdmission().issueInvite({studio:reserved,acct:f.account.token}),{status:403});
});
