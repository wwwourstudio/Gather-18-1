'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
process.env.NO_STORE_PERSIST='1';
const {store}=require('../lib/store');
const mailPath=require.resolve('../lib/mail');
const originalMail=require(mailPath);
let record, sent=[], cancelled=[], deferred=false, release, observeCancel;
async function reservationBeforeMail(){
  assert.ok(record);
  const [stream,proof,reserved]=await store.pipe([['GET','str:'+record.id],['GET','g:visitor-v1:reservation:'+record.studio],['GET','g:'+record.studio+':reserved']]);
  assert.ok(stream&&proof);assert.equal(reserved,record.owner);
}
// Completely inert local notification providers. No actual mail, network,
// credentials or provider call; count only dispatch attempts.
require.cache[mailPath].exports={...originalMail,mailReady:true,sendMail:async()=>{
  await reservationBeforeMail();const id='fixture-reminder-'+(sent.length+1);sent.push(id);
  if(deferred)return new Promise(r=>{release=()=>r(id);});return id;
},cancelMail:async id=>{cancelled.push(id);if(observeCancel)await observeCancel();return true;}};
global.fetch=async url=>{
  assert.equal(String(url),'https://api.resend.com/emails');
  await reservationBeforeMail();sent.push('fixture-invitation');
  return {ok:true,status:200,json:async()=>({id:'fixture-invitation'})};
};
const {route}=require('../api/account');
const originalClaim=store.claimVisitorReservation;
const base={title:'Fixture scheduled',when:Date.now()+3600_000,notify:true,invites:['visitor@example.invalid'],notifyPrefs:{dayBefore:false,min15:true,emailInvites:true}};
test('reservation rejection precedes every notification; accepted reservation is visible before inert notification',async()=>{
  const account=await route('signup',{email:'mail-fixture-owner@example.invalid',password:'synthetic-mail.password',name:'Owner',agree:true},{ip:'mail-fixture'});
  const ctx={token:account.token,ip:'mail-fixture',mailOrigin:'http://127.0.0.1'};
  store.claimVisitorReservation=()=>false;
  try{
    await assert.rejects(route('streamCreate',base,ctx),{status:409});
    assert.deepEqual(sent,[]);assert.deepEqual(cancelled,[]);
  }finally{store.claimVisitorReservation=originalClaim;}
  store.claimVisitorReservation=function(args){record=args.record;return originalClaim.call(store,args);};
  try{
    const result=await route('streamCreate',base,ctx);
    assert.equal(result.stream.id,record.id);
    assert.equal(result.stream.mail.sent,1);
    assert.equal(result.stream.mail.scheduled,2);
    assert.equal(sent.length,3);
    const current=(await route('streamList',{},ctx)).streams.find(x=>x.id===record.id);
    assert.deepEqual(current.mail,JSON.parse(JSON.stringify(result.stream.mail)));
  }finally{store.claimVisitorReservation=originalClaim;}
});
test('cancellation during inert reminder scheduling does not resurrect show or leave newly scheduled reminder',async()=>{
  sent=[];cancelled=[];deferred=true;release=null;
  const account=await route('signup',{email:'mail-fixture-cancel@example.invalid',password:'synthetic-mail.password',name:'Owner',agree:true},{ip:'mail-fixture-cancel'});
  const ctx={token:account.token,ip:'mail-fixture-cancel',mailOrigin:'http://127.0.0.1'};
  store.claimVisitorReservation=function(args){record=args.record;return originalClaim.call(store,args);};
  try{
    const pending=route('streamCreate',{...base,notifyPrefs:{dayBefore:false,min15:true,emailInvites:false}},ctx);
    for(let n=0;n<100&&!release;n++)await new Promise(r=>setTimeout(r,10));
    assert.equal(typeof release,'function');
    assert.equal((await route('streamCancel',{id:record.id,notify:false},ctx)).stream.status,'cancelled');
    release();
    const result=await pending;
    assert.equal(result.stream.status,'cancelled');
    assert.equal(sent.length,1);
    assert.deepEqual(cancelled,sent);
    const [raw,proof]=await store.pipe([['GET','str:'+record.id],['GET','g:visitor-v1:reservation:'+record.studio]]);
    assert.equal(JSON.parse(raw).status,'cancelled');assert.deepEqual(JSON.parse(raw).mailIds,[]);assert.equal(proof,null);
  }finally{deferred=false;store.claimVisitorReservation=originalClaim;}
});

async function withUnfinalizedReservation(label, exercise) {
  sent=[];cancelled=[];deferred=true;release=null;
  const account=await route('signup',{email:label+'@example.invalid',password:'synthetic-mail.password',name:'Owner',agree:true},{ip:label});
  const ctx={token:account.token,ip:label,mailOrigin:'http://127.0.0.1'};
  store.claimVisitorReservation=function(args){record=args.record;return originalClaim.call(store,args);};
  const originalPipe=store.pipe;
  try {
    const pending=route('streamCreate',{...base,invites:[],notifyPrefs:{dayBefore:false,min15:true,emailInvites:false}},ctx);
    for(let n=0;n<100&&!release;n++)await new Promise(r=>setTimeout(r,10));
    assert.equal(typeof release,'function');
    let captured, resume;
    const ready=new Promise(r=>{captured=r});
    let armed=true;
    store.pipe=async function(cmds){
      const values=await originalPipe.call(store,cmds);
      if(armed&&cmds.length===1&&cmds[0][0]==='GET'&&cmds[0][1]==='str:'+record.id){
        armed=false;assert.deepEqual(JSON.parse(values[0]).mailIds,[]);
        await new Promise(r=>{resume=r;captured();});
      }
      return values;
    };
    await exercise(ctx, pending, ready, ()=>resume());
  } finally {deferred=false;observeCancel=null;store.pipe=originalPipe;store.claimVisitorReservation=originalClaim;}
}
test('stale metadata update preserves concurrently finalized reminder IDs',async()=>{
  await withUnfinalizedReservation('mail-stale-update',async(ctx,pending,ready,resume)=>{
    const editing=route('streamUpdate',{id:record.id,title:'Edited title'},ctx);
    await ready; deferred=false;release();await pending;resume();
    const result=await editing;
    assert.equal(result.stream.title,'Edited title');
    const [raw]=await store.pipe([['GET','str:'+record.id]]);
    assert.deepEqual(JSON.parse(raw).mailIds,sent);
    assert.equal(JSON.parse(raw).mail.scheduled,1);
    assert.deepEqual(cancelled,[]);
  });
});
test('stale cancellation captures latest finalized reminder IDs and retires reservation',async()=>{
  await withUnfinalizedReservation('mail-stale-cancel',async(ctx,pending,ready,resume)=>{
    let retiredBeforeProvider=false;observeCancel=async()=>{
      const [raw,proof]=await store.pipe([['GET','str:'+record.id],['GET','g:visitor-v1:reservation:'+record.studio]]);
      retiredBeforeProvider=JSON.parse(raw).status==='cancelled'&&JSON.parse(raw).mailIds.length===0&&proof===null;
    };
    const cancelling=route('streamCancel',{id:record.id,notify:false},ctx);
    await ready; deferred=false;release();await pending;resume();
    const result=await cancelling;
    assert.equal(result.stream.status,'cancelled');
    const [raw,proof]=await store.pipe([['GET','str:'+record.id],['GET','g:visitor-v1:reservation:'+record.studio]]);
    assert.deepEqual(cancelled,sent);assert.equal(sent.length,1);assert.equal(retiredBeforeProvider,true);
    assert.deepEqual(JSON.parse(raw).mailIds,[]);assert.equal(proof,null);
  });
});
test('reschedule cancels latest finalized prior IDs and records new reminders',async()=>{
  await withUnfinalizedReservation('mail-stale-reschedule',async(ctx,pending,ready,resume)=>{
    const editing=route('streamUpdate',{id:record.id,when:Date.now()+7200_000},ctx);
    await ready; deferred=false;release();await pending;resume();
    const result=await editing;
    const [raw]=await store.pipe([['GET','str:'+record.id]]);
    assert.equal(result.stream.mail.scheduled,1);
    assert.equal(sent.length,2);assert.deepEqual(cancelled,sent.slice(0,1));
    assert.deepEqual(JSON.parse(raw).mailIds,sent.slice(1));
  });
});
