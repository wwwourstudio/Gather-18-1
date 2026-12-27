'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {createVisitorLifecycle}=require('../lib/visitor-lifecycle');
function fixture(){
  let clock=100, active=true, enabled=true, removed=false;
  const writes=[],reads=[];
  const lifecycle=createVisitorLifecycle({
    now:()=>clock,
    // Synthetic authoritative resolver: no actual credential or live account.
    resolveVisitor:async({studio,session})=>session==='fixture-visitor'?{kind:'visitor',studio:'fixture-show',subject:'visitor-local',active,expiresAt:200}:session==='fixture-watch'?{kind:'watch',studio,subject:'public-watch',active:true,expiresAt:200}:null,
    readPublishedLiveChat:async(scope)=>{reads.push(scope);return {found:true,title:'Fixture Live',at:clock,live:{on:true,since:50,links:[]},watch:{chat:enabled,private:'not visible'},chat:[{id:'public',src:'watch',name:'Host',text:'Welcome',ts:55,host:true}],gone:removed?['public']:[],shop:{secret:'not visible'}}},
    writeOrdinaryChat:async(scope)=>{writes.push(scope);return {accepted:enabled&&active}},
  });
  const req=(action,extras={})=>lifecycle.dispatch({studio:'fixture-show',session:'fixture-visitor',action,...extras});
  return {req,reads,writes,retire:()=>{active=false},expire:()=>{clock=200},disable:()=>{enabled=false},remove:()=>{removed=true}};
}
test('initial poll reconnect produce the same purpose-limited snapshot and removal',async()=>{
  const f=fixture(), x=await f.req('initial');
  assert.equal(x.title,'Fixture Live');
  assert.deepEqual(await f.req('poll'),x);
  assert.deepEqual(await f.req('reconnect'),x);
  assert.equal('shop' in x,false);
  f.remove();
  const y=await f.req('poll');
  assert.deepEqual(y.chat,[]);
  assert.deepEqual(y.gone,['public']);
  assert.equal(f.reads.length,4);
});
test('authoritative dedicated scope, expiry and retirement enforced for each action',async()=>{
  const f=fixture();
  await assert.rejects(f.req('initial',{session:'fixture-watch'}),{status:401});
  await assert.rejects(f.req('poll',{studio:'another-show'}),{status:401});
  await assert.rejects(f.req('reconnect',{session:''}),{status:401});
  assert.equal(f.reads.length,0);
  await f.req('initial');
  f.retire();
  await assert.rejects(f.req('poll'),{status:401});
  await assert.rejects(f.req('chat',{text:'Hello'}),{status:401});
  assert.equal(f.writes.length,0);
  const g=fixture();g.expire();
  await assert.rejects(g.req('reconnect'),{status:401});
  assert.equal(g.reads.length,0);
});
test('ordinary explicit chat only; all other operation shapes are excluded',async()=>{
  const f=fixture();
  assert.deepEqual(await f.req('chat',{text:'<Hi>\u0000',extra:{provider:'fixture',payment:500}}),{accepted:true});
  assert.deepEqual(f.writes,[{studio:'fixture-show',subject:'visitor-local',text:'Hi'}]);
  await assert.rejects(f.req('orders'),{status:400});
  await assert.rejects(f.req('chat',{text:{message:'wrong type'}}),{status:400});
  f.disable();
  await assert.rejects(f.req('chat',{text:'Unavailable'}),{status:403});
  assert.equal(f.writes.length,1);
});

test('a session retired during a delayed read cannot return data or dispatch chat',async()=>{
  let active=true,writes=0;
  const service=createVisitorLifecycle({now:()=>100,resolveVisitor:async()=>({kind:'visitor',studio:'fixture-show',subject:'visitor-local',active,expiresAt:200}),
    readPublishedLiveChat:async()=>{active=false;return {found:true,title:'Public fixture',watch:{chat:true}};},writeOrdinaryChat:async()=>{writes++;return{accepted:true};}});
  const req=action=>service.dispatch({studio:'fixture-show',session:'fixture',action,text:'Hello'});
  await assert.rejects(req('poll'),{status:401});
  active=true;
  await assert.rejects(req('chat'),{status:401});
  assert.equal(writes,0);
});
