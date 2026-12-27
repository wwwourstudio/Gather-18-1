'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
process.env.NO_STORE_PERSIST='1';
process.env.ALLOW_ANON_STUDIOS='1';
global.fetch=async()=>{throw Error('Unexpected external transport')};
const {store}=require('../lib/store');
const makeWatch=require('../lib/watch');
const {createVisitorLifecycle}=require('../lib/visitor-lifecycle');
class HttpError extends Error { constructor(status,message){super(message);this.status=status;} }
const parse=x=>{try{return JSON.parse(x);}catch{return null;}};
test('actual in-memory Watch records yield a purpose-limited read-only visitor feed',async()=>{
  assert.equal(store.kind,'memory');
  const studio='visitor-fixture';
  const state={title:'Fixture live',live:{on:true,since:10,links:[{kind:'youtube',url:'https://www.youtube.com/watch?v=abcdefghijk',private:'PRIVATE'}]},
    watch:{chat:true,pay:{private:'PRIVATE'}},mod:{hidden:['hidden'],blocked:[{user:'blocked',src:'watch'}],timeouts:[{user:'timed',until:Date.now()+60000}]},
    shop:{private:'PRIVATE'},orders:{private:'PRIVATE'}};
  const m=(id,extras={})=>({id,src:'watch',name:'Viewer',text:'Public text',ts:10,...extras});
  await store.pipe([
    ['SET',`g:${studio}:state`,JSON.stringify(state)],
    ['RPUSH',`g:${studio}:wchat`,...[
      m('ordinary',{attachment:{private:'PRIVATE'},uid:'PRIVATE'}),m('hidden'),m('deleted'),m('reported'),
      m('blocked',{name:'Blocked'}),m('timed',{name:'Timed'}),m('paid',{paid:'$1',text:'PRIVATE'}),
      m('system',{sys:true,text:'PRIVATE'}),m('internal',{scope:'guests',text:'PRIVATE'}),m('producer',{producer:true,text:'PRIVATE'}),
    ].map(JSON.stringify)],
    ['HSET',`g:${studio}:wdel`,'deleted','1'],
    ['HSET',`g:${studio}:wrep`,'reported','3'],
  ]);
  const reads=[];
  const reader={...store,pipe:async commands=>{
    assert.ok(commands.every(c=>['GET','LRANGE','HGETALL'].includes(c[0])));
    reads.push(commands);
    return store.pipe(commands);
  }};
  const watch=makeWatch({store:reader,K:code=>({state:`g:${code}:state`}),clean:(x,n)=>String(x??'').slice(0,n),parse,
    HttpError,cleanCode:x=>typeof x==='string'&&/^[a-z0-9-]+$/.test(x)?x:'',rid:()=>{throw Error('Unexpected ID issuance');},
    num:(x,min,max,d)=>Number.isFinite(Number(x))?Math.min(max,Math.max(min,Number(x))):d,issueWsToken:()=>{throw Error('Unexpected token issuance');},
    deliver:()=>{throw Error('Unexpected broadcast');},loadMembers:()=>{throw Error('Unexpected membership read');},db:{}});
  const lifecycle=createVisitorLifecycle({now:()=>100,resolveVisitor:async()=>({kind:'visitor',studio,subject:'fixture-subject',active:true,expiresAt:200}),
    readPublishedLiveChat:watch.readVisitorPublishedLiveChat,writeOrdinaryChat:async()=>{throw Error('Unexpected write')}});
  const feed=await lifecycle.dispatch({action:'initial',studio,session:'synthetic-fixture'});
  assert.equal(feed.title,'Fixture live');
  assert.equal(feed.live.on,true);
  assert.equal(feed.live.links.length,1);
  assert.deepEqual(feed.chat.map(x=>x.id),['ordinary']);
  assert.deepEqual(new Set(feed.gone),new Set(['hidden','deleted','reported']));
  assert.equal(JSON.stringify(feed).includes('PRIVATE'),false);
  assert.equal(feed.chatEnabled,true);
  assert.equal(reads.length,1);
  assert.deepEqual(reads[0].map(c=>c[0]),['GET','LRANGE','HGETALL','HGETALL']);
  await assert.rejects(watch.readVisitorPublishedLiveChat({studio}),{status:400});
  assert.equal(reads.length,1);
  const offline=await watch.readVisitorPublishedLiveChat({studio:'offline-fixture',subject:'fixture-subject'});
  assert.equal(offline.found,false);
  assert.equal(reads.length,2);
});
