'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {projectVisitorFeed, projectVisitorChatEvent} = require('../lib/visitor-feed');
const ordinary = {id:'w-first',src:'watch',name:'Visitor',text:'Hello live audience',ts:123,host:false};
const sentinel='PRIVATE_FIXTURE_NOT_VISIBLE';
const privateGroup={secret:sentinel,amount:500,token:sentinel};
test('only the explicit visitor stream and ordinary-chat DTO survives rich public feed',()=>{
  const x={found:true,at:1000,title:'Show',live:{on:true,since:100,links:[{kind:'youtube',url:'https://www.youtube.com/watch?v=abcdefghijk',key:sentinel}],private:privateGroup},
    watch:{chat:true,pay:privateGroup},chat:[{...ordinary,user:privateGroup,av:sentinel,re:{private:sentinel},uid:sentinel}],gone:[],
    shop:privateGroup,account:privateGroup,mod:privateGroup,roles:privateGroup,settings:privateGroup,crewLog:[privateGroup],schedule:[privateGroup],
    auction:privateGroup,orders:[privateGroup],sales:privateGroup,purchaseAlert:privateGroup,aiSpotlight:privateGroup,pay:privateGroup};
  const before=JSON.stringify(x), out=projectVisitorFeed(x);
  assert.deepEqual(out,{schema:'gather.visitor-feed.v1',found:true,at:1000,title:'Show',live:{on:true,since:100,links:[{kind:'youtube',url:'https://www.youtube.com/watch?v=abcdefghijk'}]},chatEnabled:true,chat:[{id:'w-first',name:'Visitor',text:'Hello live audience',ts:123,host:false}],gone:[]});
  assert.equal(JSON.stringify(x),before);
  assert.equal(JSON.stringify(out).includes(sentinel),false);
});
test('explicitly exclude transaction/reward/system/AI, nonpublic and producer content; preserve public host text',()=>{
  const mutedVariants = [
    {paid:'$10',text:sentinel},{amount:1,text:sentinel},{sc:'sc-1',text:sentinel},{status:'confirmed',text:sentinel},
    {bounty:true,text:sentinel},{reward:'reward',text:sentinel},{sys:true,text:sentinel},{ai:true,text:sentinel},{samQ:true,text:sentinel},{producer:true,text:sentinel},
    {scope:'guests',text:sentinel},{src:'studio',text:sentinel}
  ].map((v,i)=>({...ordinary,id:'w-blocked-'+i,...v}));
  const out=projectVisitorFeed({found:true,watch:{chat:false},chat:[ordinary,...mutedVariants,{...ordinary,id:'w-host',name:'Host',host:true,text:'Welcome'}]});
  assert.equal(out.chatEnabled,false);
  assert.deepEqual(out.chat.map(m=>m.id),['w-first','w-host']);
  assert.equal(out.chat[1].host,true);
  assert.equal(JSON.stringify(out).includes(sentinel),false);
});
test('invalid/offline payload fails closed, removed IDs and duplicates do not reappear',()=>{
  assert.deepEqual(projectVisitorFeed({found:false,title:sentinel,live:{on:true},chat:[ordinary]}),{schema:'gather.visitor-feed.v1',found:false,at:0,title:'',live:null,chatEnabled:false,chat:[],gone:[]});
  assert.equal(projectVisitorFeed(null).found,false);
  const out=projectVisitorFeed({found:true,live:{on:false,links:[]},chat:[ordinary,ordinary,{...ordinary,id:'gone'},{...ordinary,id:{private:sentinel}},null],gone:['gone','gone',{}]});
  assert.equal(out.live,null);
  assert.equal(out.chatEnabled,false);
  assert.equal(projectVisitorFeed({found:true,watch:{}}).chatEnabled,false);
  assert.deepEqual(out.chat.map(x=>x.id),['w-first']);
  assert.deepEqual(out.gone,['gone']);
});
test('published link and user text shape guards; no attachment or arbitrary object conversion',()=>{
  const out=projectVisitorFeed({found:true,title:'<Show>\u0000',live:{on:true,since:'12',links:[{kind:'youtube',url:'https://www.youtube.com/watch?v=abcdefghijk'},{kind:'custom',url:'http://example.invalid'},{kind:'custom',url:'https://user:pass@example.invalid/'},{kind:'custom',url:'https://example.invalid/#fragment'},{kind:'unknown',url:'https://example.invalid/'},{kind:'custom',url:{secret:sentinel}}]},
    chat:[{...ordinary,text:'<hello>\u0000'},{...ordinary,id:'bad',text:{secret:sentinel}}]});
  assert.equal(out.title,'Show');
  assert.equal(out.live.since,0);
  assert.equal(out.live.links.length,1);
  assert.equal(out.chat.length,1);
  assert.equal(out.chat[0].text,'hello');
});
test('narrow realtime event DTO only accepts ordinary public chat feed',()=>{
  assert.equal(projectVisitorChatEvent({type:'state',state:privateGroup}),null);
  assert.equal(projectVisitorChatEvent({type:'orders',items:[ordinary]}),null);
  assert.equal(projectVisitorChatEvent({type:'feed',items:[{...ordinary,paid:'$1'}]}),null);
  assert.deepEqual(projectVisitorChatEvent({type:'feed',items:[{...ordinary,metadata:privateGroup}],internal:privateGroup}),{type:'feed',items:[{id:'w-first',name:'Visitor',text:'Hello live audience',ts:123,host:false}]});
});
