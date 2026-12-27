// Original typed fixture interview and matching static vector kit; never interprets free-form prompts as actions.
import {createHash} from 'node:crypto';
import {preview,accept,themes} from './overlay-prototype.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const canonical=x=>JSON.stringify(x,function(_k,v){return v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v});
const digest=x=>sha(canonical(x));
const esc=x=>String(x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
const id=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9_-]{0,47}$/.test(s);
const literal=s=>typeof s==='string'&&s.trim()&&s.length<=36&&/^[\x20-\x7e]+$/.test(s);
const exact=(s,keys)=>s&&typeof s==='object'&&!Array.isArray(s)&&Object.keys(s).length===keys.length&&keys.every(k=>Object.hasOwn(s,k));
const box=s=>exact(s,['x','y','w','h'])&&Object.values(s).every(Number.isInteger)&&s.x>=0&&s.y>=0&&s.w>0&&s.h>0&&s.x+s.w<=10000&&s.y+s.h<=10000;
const choices=Object.freeze({
 layout:['editorial','corner','centered'],palette:['midnight','copper','verdant'],tone:['calm','formal','energetic'],typeface:['sans','mono','serif'],
 format:['1280x720','1920x1080','720x1280'],transparency:['transparent-overlay-opaque-backdrop'],
 items:['overlay','backdrop','logo','alert'],
});
const required=['layout','palette','channel','tone','typeface','format','webcamSafe','captionSafe','transparency','items'];
const prompts={
 layout:'Which style/layout: Editorial, Corner or Centered?',
 palette:'Which exact offered palette? The displayed swatches are the actual render colours.',
 channel:'What literal channel/show name should appear?',
 tone:'Calm, formal or energetic?',
 typeface:'Sans, mono or serif?',
 format:'1280×720, 1920×1080 or 720×1280?',
 webcamSafe:'What normalized camera rectangle must stay clear? (basis points x,y,w,h)',
 captionSafe:'What normalized caption rectangle must stay clear? (basis points x,y,w,h)',
 transparency:'Confirm transparent overlay/alert and opaque backdrop/logo.',
 items:'Which static kit items: overlay, backdrop, logo or visual alert? Video is not qualified.',
 alertText:'Which exact literal visual alert title? No sound will be generated.',
};
function valid(k,v){
 if(k==='channel'||k==='alertText')return !!literal(v);
 if(k==='webcamSafe'||k==='captionSafe')return box(v);
 if(k==='items')return Array.isArray(v)&&v.length>0&&v.length<=4&&new Set(v).size===v.length&&v.every(x=>choices.items.includes(x));
 return choices[k]?.includes(v)===true;
}
export function nextQuestion(answers) {
 if(!answers||typeof answers!=='object'||Array.isArray(answers)||Object.keys(answers).some(k=>![...required,'alertText'].includes(k)))return {status:'rejected',reason:'invalid-brief-schema',execution:'none'};
 const fields=[...required,...(Array.isArray(answers.items)&&answers.items.includes('alert')?['alertText']:[])];
 for(const field of fields)if(!Object.hasOwn(answers,field)||!valid(field,answers[field]))return {status:'needs-input',field,prompt:prompts[field],choices:field==='palette'?Object.fromEntries(Object.entries(themes).map(([k,v])=>[k,v])):choices[field]??null,execution:'none'};
 if(Object.hasOwn(answers,'alertText')&&!fields.includes('alertText'))return {status:'rejected',reason:'unexpected-alert-text',execution:'none'};
 const brief=Object.fromEntries(fields.map(k=>[k,answers[k]]));
 return {status:'checked-brief',brief,briefHash:digest(brief),execution:'none',productionAuthorized:false};
}
function union(a,b){const x=Math.min(a.x,b.x),y=Math.min(a.y,b.y);return {x,y,w:Math.max(a.x+a.w,b.x+b.w)-x,h:Math.max(a.y+a.h,b.y+b.h)-y};}
function logo(brief,requestId,revision){
 const p=themes[brief.palette];
 const initials=brief.channel.trim().split(/\s+/).map(x=>x.match(/[A-Za-z0-9]/)?.[0]||'').filter(Boolean).join('').slice(0,2).toUpperCase();
 if(!initials)return null;
 const fam={sans:'DejaVu Sans, sans-serif',mono:'DejaVu Sans Mono, monospace',serif:'DejaVu Serif, serif'}[brief.typeface];
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" rx="0" fill="'+p.base+'"/><rect x="44" y="44" width="424" height="424" rx="28" fill="'+p.panel+'"/><path d="M80 138 V80 H138 M374 80 H432 V138 M80 374 V432 H138 M374 432 H432 V374" stroke="'+p.accent+'" stroke-width="9" stroke-linecap="round" fill="none"/><circle cx="256" cy="236" r="112" fill="'+p.deep+'"/><circle cx="256" cy="236" r="112" fill="none" stroke="'+p.accent+'" stroke-width="4"/><text id="monogram" x="256" y="236" text-anchor="middle" dominant-baseline="central" font-size="100" font-family="'+fam+'" font-weight="700" fill="'+p.ink+'">'+esc(initials)+'</text><path d="M208 378 H304" stroke="'+p.accent+'" stroke-width="8" stroke-linecap="round"/></svg>';
 const assetHash=sha(svg);return {status:'preview',kind:'logo',width:512,height:512,svg,assetHash,requestId,revision,execution:'none',productionAuthorized:false};
}
export function previewKit(answers,requestId,revision) {
 const r=nextQuestion(answers);if(r.status!=='checked-brief')return r;
 if(!id(requestId)||typeof revision!=='string'||!/^[a-f0-9]{64}$/.test(revision))return {status:'rejected',reason:'invalid-request-revision',execution:'none'};
 const brief=r.brief,[width,height]=brief.format.split('x').map(Number),safeArea=union(brief.webcamSafe,brief.captionSafe),assets=[];
 for(const kind of brief.items){
  const asset=kind==='logo'?logo(brief,requestId,revision):preview({schema:'gather.dojo.overlay.offline.v1',requestId,revision,kind,layout:brief.layout,theme:brief.palette,tone:brief.tone,typeface:brief.typeface,title:kind==='alert'?brief.alertText:brief.channel,width,height,safeArea});
  if(asset?.status!=='preview')return {status:'needs-input',field:'layout-or-safe-area',reason:asset?.reason||'missing-logo-initials',execution:'none'};
  assets.push({...asset,kind,width:kind==='logo'?512:width,height:kind==='logo'?512:height});
 }
 const assetHashes=assets.map(a=>({kind:a.kind,hash:a.assetHash}));
 return {status:'preview-kit',briefHash:r.briefHash,requestId,revision,assets,assetHashes,
  approvalDigest:digest({briefHash:r.briefHash,requestId,revision,assetHashes}),execution:'none',productionAuthorized:false};
}
export function approveKit(answers,requestId,revision,receipt) {
 if(!exact(receipt,['approved','approvalDigest'])||receipt.approved!==true)return {status:'rejected',reason:'explicit-approval-required',execution:'none'};
 const current=previewKit(answers,requestId,revision);
 return current.status==='preview-kit'&&receipt.approvalDigest===current.approvalDigest?
 {status:'approved-local-kit',assetHashes:current.assetHashes,execution:'none',productionAuthorized:false}:
 {status:'rejected',reason:'stale-or-changed-brief',execution:'none'};
}
