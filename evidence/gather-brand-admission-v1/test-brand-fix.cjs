const assert=require('node:assert/strict');const fs=require('node:fs');const {deriveBrandFix}=require('./derive-brand-fix.cjs');
const old=fs.readFileSync(process.argv[2],'utf8'),fresh=deriveBrandFix(old);let n=0;
const check=(label,p)=>{assert.ok(p,label);console.log('PASS '+label);n++};
function factory(code,{studio='room',fail=false,decode=true,pending=false}={}){
 const from=code.indexOf(code.includes('let brandAccountEpoch = 0;')?'let brandAccountEpoch = 0;':'async function brandDataUrl('),to=code.indexOf('async function brandImage(',from);
 let cache={overlay:'old',logo:'oldlogo'},events=[],listeners={},release;const S={studio,id:'id',tok:'tok',state:{brand:{overlay:'prior',logo:'priorlogo'}}};const acct={user:{id:'ownerA'},token:'synthetic-token'};
 const api=async(action,body)=>{events.push(['put',action,body.studio]);if(fail)throw Error('store rejected');if(pending)await new Promise(r=>release=r);return {id:'qual-new'}};
 const setAssetData=async(id,data)=>{events.push(['decode',id,data]);return decode?{}:null};
 const storeAsset=async data=>(await api('assetPut',{studio:S.studio,data})).id;
 const fn=new Function('savedBrandImgs','rawSet','S','acct','api','storeAsset','preloadAsset','setAssetData','setStage','window','uid','canProduce',code.slice(from,to)+`;return {apply:brandDataUrl,scope:${code.includes('let brandAccountEpoch = 0;')?'captureBrandScope':'()=>null'}}`)(()=>cache,(k,v)=>{cache=v;events.push(['cache',v.overlay])},S,acct,api,storeAsset,async()=>{},setAssetData,p=>{S.state.brand={...S.state.brand,...p.brand};events.push(['stage',p.brand])},{addEventListener:(k,f)=>listeners[k]=f},()=> 'unique-local',()=>true);
 return {...fn,S,acct,events,cache:()=>cache,release:()=>release(),retire:()=>listeners['gather:user-change']?.()};
}
(async()=>{
 let f=factory(old,{fail:true});await assert.rejects(f.apply('overlay','new'));check('actual baseline rejected upload overwrites prior local cache',f.cache().overlay==='new'&&f.S.state.brand.overlay==='prior');
 f=factory(fresh,{fail:true});await assert.rejects(f.apply('overlay','new'));check('candidate rejected upload preserves old cache and stage',f.cache().overlay==='old'&&f.S.state.brand.overlay==='prior'&&f.events.length===1);
 f=factory(fresh);await f.apply('overlay','new');check('success sequence put, decode, local stage, preference',f.events.map(e=>e[0]).join()==='put,decode,stage,cache'&&f.cache().overlay==='new'&&f.cache().logo==='oldlogo');
 f=factory(fresh,{decode:false});await assert.rejects(f.apply('overlay','new'));check('decode failure retains previous asset and cache',f.cache().overlay==='old'&&f.S.state.brand.overlay==='prior');
 f=factory(fresh,{studio:null});await f.apply('overlay','new');check('guest offline path never puts and new surface distinct',f.events.map(e=>e[0]).join()==='decode,stage,cache'&&f.S.state.brand.overlay==='local-unique-local');
 f=factory(fresh,{studio:null,decode:false});await assert.rejects(f.apply('overlay','new'));check('guest failed decode preserves original',f.cache().overlay==='old'&&f.S.state.brand.overlay==='prior');
 f=factory(fresh,{pending:true});let p=f.apply('overlay','new');f.acct.user={id:'ownerB'};f.acct.token='other-test';f.retire();f.release();await assert.rejects(p);check('changed owner during put prevents local apply or decode',f.events.length===1&&f.cache().overlay==='old');
 f=factory(fresh,{pending:true});p=f.apply('overlay','new');f.S.studio='new-room';f.release();await assert.rejects(p);check('changed room during put prevents local apply or decode',f.events.length===1&&f.cache().overlay==='old');
 f=factory(fresh);let scope=f.scope();f.S.state.brand.overlay='manual-newer';await assert.rejects(f.apply('overlay','new',scope));check('changed stage since dialog open fails before store',f.events.length===0&&f.S.state.brand.overlay==='manual-newer');
 f=factory(fresh);scope=f.scope();f.acct.user={id:'ownerB'};f.retire();await assert.rejects(f.apply('overlay','new',scope));check('changed owner since dialog open fails before store',f.events.length===0);
 const verifyAlias=(code)=>{const from=code.indexOf('function ensureAssetEntry('),to=code.indexOf('/** Backward-compatible',from);const S={studio:null,assets:new Map([['local-brand-overlay',{data:'old',ready:true}]])};const result=new Function('S','store','setAssetData','assetPool','performance','api',code.slice(from,to)+';return ensureAssetEntry("local-brand-overlay")')(S,{get:()=>({overlay:'new'})},(id,data)=>S.assets.set(id,{data,ready:true}),{pinnedAssetIds:new Set()},performance,()=>{throw Error('no network')});return result.data};
 check('baseline canonical guest alias stale after same-page cached preference change',verifyAlias(old)==='old');check('candidate canonical guest alias refreshes from saved preference',verifyAlias(fresh)==='new');
 console.log('checks='+n);
})().catch(e=>{console.error(e);process.exitCode=1});
