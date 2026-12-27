'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../public/dojo-producer-preview.js'),'utf8');
const {createDojoProducerPreview}=new Function(source.replace('export function createDojoProducerPreview','function createDojoProducerPreview')+';return {createDojoProducerPreview}')();
const response=(command,preview)=>({ok:true,json:async()=>({schema:'gather.dojo.producer-preview.v1',provider:'dojo',connection:'local-synthetic-status',available:false,capabilityStatus:'unavailable',productionAuthorized:false,execution:'none',command,preview,confirmationRequired:preview!==null,receiptHash:'a'.repeat(64)})});
test('typed navigation only after explicit confirmation; raw prompt never transmitted',async()=>{
 let host=true,c={studio:'fixture',id:'abc',tok:'fixture'},requests=[],actions=[],logs=[],answer=false;
 const preview=createDojoProducerPreview({credentials:()=>({...c}),confirmedHost:()=>host,navigate:x=>actions.push(x),toast:x=>logs.push(x),confirmAction:()=>answer,
 request:async(url,opt)=>{requests.push([url,JSON.parse(opt.body)]);return response('controller','controller')}});
 assert.equal(await preview.ask('private unsupported freeform'),false);assert.equal(requests.length,0);
 assert.equal(await preview.ask('open controller'),false);assert.equal(requests.length,1);assert.deepEqual(requests[0][1],{mode:'dojo-producer-status-preview',...c,command:'controller'});assert.deepEqual(actions,[]);
 answer=true;assert.equal(await preview.ask('open controller'),true);assert.deepEqual(actions,['controller']);
 host=false;assert.equal(await preview.ask('open controller'),false);assert.equal(requests.length,2);
});
test('stale result and malformed status cannot navigate',async()=>{
 let host=true,c={studio:'fixture',id:'abc',tok:'fixture'},done,actions=[];
 const preview=createDojoProducerPreview({credentials:()=>({...c}),confirmedHost:()=>host,navigate:x=>actions.push(x),toast:()=>{},confirmAction:()=>true,
 request:()=>new Promise(r=>done=r)});
 let p=preview.ask('open layouts');c={...c,id:'changed'};done(response('layouts','look:layouts'));assert.equal(await p,false);
 p=preview.ask('open layouts');done(response('layouts','controller'));assert.equal(await p,false);assert.deepEqual(actions,[]);
});
test('manual open polls does not call model or endpoint and requires current host confirmation',async()=>{
 let host=true,c={studio:'fixture',id:'host',tok:'fixture'},allow=false,actions=[],requests=0,logs=[],change=false;
 const p=createDojoProducerPreview({credentials:()=>({...c}),confirmedHost:()=>host,navigate:x=>actions.push(x),toast:x=>logs.push(x),
  confirmAction:message=>{assert.match(message,/Manual shortcut \(not AI\)/);if(change)c={...c,id:'other'};return allow},
  request:()=>{requests++;throw Error('No request permitted')}});
 assert.equal(await p.ask('open polls'),false);assert.deepEqual(actions,[]);
 allow=true;assert.equal(await p.ask('open polls'),true);assert.deepEqual(actions,['show:polls']);
 host=false;assert.equal(await p.ask('open polls'),false);assert.equal(requests,0);
 host=true;change=true;assert.equal(await p.ask('open polls'),false);assert.deepEqual(actions,['show:polls']);
 assert.equal(await p.ask('open polls and start'),false);assert.equal(requests,0);
});
