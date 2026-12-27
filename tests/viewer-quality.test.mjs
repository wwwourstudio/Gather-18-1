import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isViewerQuality,viewerVideoProfile,viewerEncodingParameters,applyViewerQuality} from '../public/viewer-quality.mjs';
const gates=[];async function test(n,f){await f();gates.push(n)}
const Q=['360','480','720','1080','auto'];
const triple={transactionId:'fixture-transaction',rtcp:{cname:'fixture'},encodings:[{rid:'l',maxBitrate:250000,scaleResolutionDownBy:4,active:true},{rid:'m',maxBitrate:900000,scaleResolutionDownBy:2,active:true},{rid:'h',maxBitrate:2500000,scaleResolutionDownBy:1,active:true}]};
const single={transactionId:'fixture-one',encodings:[{active:false,maxBitrate:2500000,scaleResolutionDownBy:1}]};
function mock(initial,{reject=false}={}){let writes=[];return {writes,getParameters:()=>structuredClone(initial),async setParameters(p){writes.push(p);if(reject)throw Error('fixture rejects')}}}
for(const height of [540,720,1080,2160])for(const game of [false,true])for(const q of Q){
 await test('triple '+height+' '+game+' '+q,async()=>{const m=mock(triple);assert.equal(await applyViewerQuality(m,{game,sourceHeight:height,quality:q}),true);assert.equal(m.writes.length,1);const p=m.writes[0];
  assert.equal(p.transactionId,triple.transactionId);assert.deepEqual(p.rtcp,triple.rtcp);assert.deepEqual(p.encodings.map(x=>x.rid),['l','m','h']);assert.deepEqual(p.encodings.map(x=>x.active),q==='auto'?[true,true,true]:[false,false,true]);
  assert.equal(p.degradationPreference,game?'maintain-framerate':'maintain-resolution');const a=p.encodings[2];assert.equal(a.maxFramerate,game?60:30);
  const expected=q==='auto'?height:Math.min(height,Number(q));assert.ok(Math.abs(height/a.scaleResolutionDownBy-expected)<1e-8);
  assert.ok(p.encodings[0].scaleResolutionDownBy>=p.encodings[1].scaleResolutionDownBy&&p.encodings[1].scaleResolutionDownBy>=a.scaleResolutionDownBy);
  assert.ok(a.maxBitrate>0&&a.maxBitrate<=(game?4000000:2500000));
 });
 await test('single '+height+' '+game+' '+q,async()=>{const m=mock(single);assert.equal(await applyViewerQuality(m,{game,sourceHeight:height,quality:q}),true);const a=m.writes[0].encodings[0];assert.equal(a.active,true);assert.equal(a.maxFramerate,game?60:30);const expected=q==='auto'?height:Math.min(height,Number(q));assert.ok(Math.abs(height/a.scaleResolutionDownBy-expected)<1e-8)});
}
await test('auto restores all original simulcast layers after 480',async()=>{const explicit=viewerEncodingParameters(triple,{quality:'480',sourceHeight:720});const m=mock(explicit);assert.equal(await applyViewerQuality(m,{quality:'auto',sourceHeight:720}),true);assert.deepEqual(m.writes[0].encodings.map(x=>x.active),[true,true,true]);assert.deepEqual(m.writes[0].encodings.map(x=>x.scaleResolutionDownBy),[4,2,1])});
await test('valid two-layer negotiation stays same RIDs',async()=>{const m=mock({...triple,encodings:triple.encodings.slice(0,2)});assert.equal(await applyViewerQuality(m,{quality:'480',sourceHeight:720}),true);assert.deepEqual(m.writes[0].encodings.map(x=>x.active),[false,true]);assert.equal(m.writes[0].encodings[1].scaleResolutionDownBy,1.5)});
await test('invalid qualities denied before write',async()=>{for(const q of ['','999','720p','AUTO',720,null,{},[],true]){assert.equal(isViewerQuality(q),false);const m=mock(triple);assert.equal(await applyViewerQuality(m,{quality:q}),false);assert.equal(m.writes.length,0)}});
await test('empty / missing / duplicate / unknown multi-layer denied',async()=>{for(const encodings of [[],null,undefined,[null],[{rid:'x'},{rid:'h'}],[{rid:'h'},{rid:'h'}]]){const m=mock({...triple,encodings});assert.equal(await applyViewerQuality(m,{quality:'auto'}),false);assert.equal(m.writes.length,0)}});
await test('browser rejection is safe false, no retries',async()=>{const m=mock(triple,{reject:true});assert.equal(await applyViewerQuality(m,{quality:'480'}),false);assert.equal(m.writes.length,1)});
await test('initial default auto and fallback 720 height',()=>{assert.equal(viewerVideoProfile().scaleResolutionDownBy,1);assert.equal(viewerVideoProfile({quality:'480',sourceHeight:0}).scaleResolutionDownBy,1.5)});
await test('input object unchanged and transaction preserved',()=>{const old=structuredClone(triple),p=viewerEncodingParameters(triple,{quality:'480',sourceHeight:1080});assert.deepEqual(triple,old);assert.equal(p.transactionId,old.transactionId);assert.notEqual(p.encodings,old.encodings)});
await test('actual host signal validates explicit input and retunes after answer; no old all-inactive mapping',()=>{const src=readFileSync(new URL('../public/audience.js',import.meta.url),'utf8');assert.ok(src.includes("quality: typeof q === 'number' ? String(q) : q"));assert.ok(src.includes("if (Object.hasOwn(d, 'quality'))"));assert.ok(src.includes('if (!isViewerQuality(d.quality)) return;'));assert.ok(src.includes("if (d.sdp.type === 'answer') for (const sender"));assert.ok(src.includes("return applyViewerQuality(sender, { game: gameSourceActive(), sourceHeight: canvas.height, quality: q })"));assert.ok(!src.includes("active: !q || q === '360'"));});
console.log(JSON.stringify({node:process.version,passed:gates.length,qualityVariants:Q,gates,mockedOnly:true,liveMedia:false,productionDeployment:false},null,2));
