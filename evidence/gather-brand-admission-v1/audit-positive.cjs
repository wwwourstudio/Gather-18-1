const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
const root=path.resolve(process.argv[2]), png=fs.readFileSync(path.resolve(process.argv[3]));const source=fs.readFileSync(path.join(root,'public/app.js'),'utf8');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');let n=0;function check(label,ok){assert.ok(ok,label);console.log('PASS '+label);n++}
(async()=>{
 assert.equal(process.env.NO_STORE_PERSIST,'1');let external=0;global.fetch=async()=>{external++;throw Error('External transport forbidden')};
 const {store}=require(path.join(root,'lib/store.js'));assert.equal(store.kind,'memory');
 const {handleAccount,authUser}=require(path.join(root,'lib/accounts.js'));const {handle}=require(path.join(root,'lib/studio.js'));
 const owner=await handleAccount('signup',{email:'fixture-owner@example.invalid',password:'synthetic fixture password',name:'Fixture Owner',agree:true},{ip:'127.0.0.1'});
 check('actual synthetic account issued and verified', (await authUser(owner.token)).id===owner.user.id);
 const room=await handle('join',{studio:'static-admission-fixture',name:'Fixture Owner',acct:owner.token,mic:false,cam:false});
 check('actual signed-in owner host joined, no live camera/mic',room.type==='joined'&&room.id===room.host);
 const roomScope={studio:room.studio,id:room.id,tok:room.tok};
 const manual='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
 const prior=await handle('assetPut',{...roomScope,data:manual});
 check('actual storage readback prior manual asset', (await handle('assetGet',{...roomScope,asset:prior.id})).data===manual);
 const apply=async(state,asset)=>{const r=await handle('send',{...roomScope,ops:[{type:'state',state:{...state,brand:{...state.brand,overlay:asset}}}]});return r.results.find(x=>x.type==='state').state;};
 const a=await apply(room.state,prior.id);check('actual host stage acknowledges prior manual asset',a.brand.overlay===prior.id);
 const qualified='data:image/png;base64,'+png.toString('base64');const saved=await handle('assetPut',{...roomScope,data:qualified});
 check('actual storage readback qualified static PNG', (await handle('assetGet',{...roomScope,asset:saved.id})).data===qualified);
 check('stored asset distinct from prior manual asset',saved.id!==prior.id);
 const b=await apply(a,saved.id);check('actual host stage acknowledges static PNG',b.brand.overlay===saved.id);
 check('prior manual asset still available after replacement',(await handle('assetGet',{...roomScope,asset:prior.id})).data===manual);
 // Real existing browser function only; inert exact failure of a legitimate asset operation.
 const start=source.indexOf('async function brandDataUrl('),end=source.indexOf('async function brandImage(',start);const actual=source.slice(start,end);
 let browserData={overlay:manual},calls=0,stage={brand:{overlay:prior.id}};
 const f=new Function('savedBrandImgs','rawSet','S','storeAsset','preloadAsset','setAssetData','setStage',actual+';return brandDataUrl')(()=>browserData,(_key,value)=>{browserData=value;calls++},{studio:'synthetic'},async()=>{throw Error('synthetic store unavailable')},async()=>{},async()=>{},p=>{stage=p});
 await assert.rejects(f('overlay',qualified),/synthetic store unavailable/);
 check('confirmed existing browser cache changes despite rejected upload',browserData.overlay===qualified&&calls===1&&stage.brand.overlay===prior.id);
 check('no external fetch called',external===0);
 console.log(JSON.stringify({checks:n,appSha:sha(source),qualifiedPngSha:sha(png),store:'actual process memory',productionAuthorized:false}));
})().catch(e=>{console.error(e.message);process.exitCode=1});
