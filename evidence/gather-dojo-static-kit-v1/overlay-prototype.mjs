// Experimental deterministic vector renderer. No assets, external APIs, model-generated pixels or site execution.
import { createHash } from 'node:crypto';
const sha = x => createHash('sha256').update(x).digest('hex');
const digest = x => sha(JSON.stringify(x));
const canonical = x => JSON.stringify(x, function(_k,v){return v && typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v});
const specDigest = x => sha(canonical(x));
const fields = ['schema','requestId','revision','kind','layout','theme','tone','typeface','title','width','height','safeArea'];
const keys = (v,list)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===list.length&&list.every(k=>Object.hasOwn(v,k));
const id = x=>typeof x==='string'&&/^[a-z0-9][a-z0-9_-]{0,47}$/.test(x);
export const themes=Object.freeze({
 midnight:Object.freeze({base:'#080d19',deep:'#101e35',accent:'#66bcff',ink:'#f3f8ff',panel:'#111c2d',sub:'#b1ccdf'}),
 copper:Object.freeze({base:'#110e15',deep:'#302021',accent:'#ffbe76',ink:'#fff7ed',panel:'#241b23',sub:'#e5c7b2'}),
 verdant:Object.freeze({base:'#071718',deep:'#103033',accent:'#6de0c4',ink:'#eefdfa',panel:'#10282b',sub:'#badbd6'}),
});
const layouts=new Set(['editorial','corner','centered']);
const sizes=new Set(['1280x720','1920x1080','720x1280']);
const esc=x=>String(x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
const n=x=>Math.round(x*1000)/1000;
const rgb=x=>x.slice(1).match(/../g).map(v=>parseInt(v,16)/255);
const luminance=x=>rgb(x).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
const contrast=(a,b)=>(Math.max(luminance(a),luminance(b))+.05)/(Math.min(luminance(a),luminance(b))+.05);
const overlaps=(a,b)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;
const area=(x,y,w,h)=>({x:n(x),y:n(y),w:n(w),h:n(h)});
const blocked=reason=>({status:'rejected',reason,execution:'none',productionAuthorized:false});

function validate(s) {
  if(!keys(s,fields)||s.schema!=='gather.dojo.overlay.offline.v1'||!id(s.requestId)||typeof s.revision!=='string'||! /^[a-f0-9]{64}$/.test(s.revision))return 'invalid-schema-or-revision';
  if(!['overlay','backdrop','alert'].includes(s.kind)||!layouts.has(s.layout)||!Object.hasOwn(themes,s.theme)||!sizes.has(s.width+'x'+s.height))return 'unsupported-kind-layout-theme-resolution';
  if(!['calm','formal','energetic'].includes(s.tone)||!['sans','mono','serif'].includes(s.typeface))return 'unsupported-tone-or-typeface';
  if(typeof s.title!=='string'||!s.title.trim()||s.title.length>36||!/^[\x20-\x7e]+$/.test(s.title))return 'missing-or-invalid-literal-title';
  if(!keys(s.safeArea,['x','y','w','h'])||!Object.values(s.safeArea).every(Number.isInteger))return 'invalid-safe-area';
  const {x,y,w,h}=s.safeArea;
  if(x<0||y<0||w<6500||h<6000||x+w>10000||y+h>10000)return 'invalid-safe-area';
  return null;
}
export function preview(spec) {
  if(!spec||typeof spec!=='object')return blocked('missing-spec');
  const missing=fields.filter(k=>!Object.hasOwn(spec,k)||spec[k]===null||spec[k]==='');
  if(missing.length)return {status:'needs-input',missing,execution:'none',productionAuthorized:false};
  const reason=validate(spec);if(reason)return blocked(reason);
  const W=spec.width,H=spec.height,portrait=H>W,p=themes[spec.theme],safe=area(W*spec.safeArea.x/10000,H*spec.safeArea.y/10000,W*spec.safeArea.w/10000,H*spec.safeArea.h/10000);
  const titleW=portrait?W*.86:W*.48,titleH=H*.065,left=spec.layout==='editorial'?W*.024:spec.layout==='corner'?W*.976-titleW:(W-titleW)/2,top=H*(spec.kind==='alert'?.917:.018);
  const title=area(left,top,titleW,titleH);
  const unit=Math.min(W,H);
  const barW=unit*.070,barH=H*.006;
  const markers=spec.layout==='editorial'?[area(W*.956-barW,H*.956,barW,barH),area(W*.956-barW*.58,H*.972,barW*.58,barH)]:
    spec.layout==='corner'?[area(W*.026,H*.956,barW,barH),area(W*.974-barW,H*.956,barW,barH)]:[area(W*.5-barW*1.1,H*.961,barW,barH),area(W*.5+barW*.1,H*.961,barW,barH)];
  const cueMarkers=spec.kind==='alert'?markers.map(r=>area(r.x,H*.028,r.w,r.h)):markers;
  const regions=[title,...cueMarkers];
  if(spec.kind!=='backdrop'&&regions.some(r=>overlaps(r,safe)))return blocked('camera-safe-overlap');
  if(contrast(p.ink,p.panel)<7||contrast(p.sub,p.panel)<4.5)return blocked('insufficient-text-contrast');
  const family={sans:'DejaVu Sans, sans-serif',mono:'DejaVu Sans Mono, monospace',serif:'DejaVu Serif, serif'}[spec.typeface];
  const font=Math.min(H*({calm:.028,formal:.026,energetic:.030}[spec.tone]),(title.w-unit*.060)/(Math.max(8,spec.title.length)*.67));
  if(font<Math.min(W,H)*.014)return blocked('title-does-not-fit');
  const stripe=unit*.008, pad=unit*.026, tx=title.x+pad+stripe,ty=title.y+title.h*.51;
  const defs='<defs><linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="'+p.base+'"/><stop offset=".55" stop-color="'+p.deep+'"/><stop offset="1" stop-color="'+p.base+'"/></linearGradient><radialGradient id="edge"><stop stop-color="'+p.accent+'" stop-opacity=".21"/><stop offset="1" stop-color="'+p.accent+'" stop-opacity="0"/></radialGradient></defs>';
  const rect=(r,fill,extra='')=>'<rect x="'+r.x+'" y="'+r.y+'" width="'+r.w+'" height="'+r.h+'" fill="'+fill+'" '+extra+'/>';
  let shape='';
  if(spec.kind!=='backdrop'){
    shape+=rect(title,p.panel,'rx="'+n(unit*.012)+'"');
    shape+=rect(area(title.x,title.y+title.h*.16,stripe,title.h*.68),p.accent,'rx="'+n(stripe*.5)+'"');
    shape+='<text id="headline" x="'+n(tx)+'" y="'+n(ty)+'" dominant-baseline="central" fill="'+p.ink+'" font-family="'+family+'" font-size="'+n(font)+'" font-weight="700">'+esc(spec.title)+'</text>';
    // Fine two-color cue markings in the bottom gutter only; no enclosing frame or false ON AIR badge.
    for(const [i,r] of cueMarkers.entries())shape+=rect(r,i?p.sub:p.accent,'rx="'+n(barH*.5)+'"');
  }else{
    // Original low-contrast stage backdrops, not image reconstruction. The camera centre remains unobstructed.
    shape+=rect(area(0,0,W,H),'url(#base)');
    const side=portrait?W*.12:W*.17;
    if(spec.layout==='editorial'){
      shape+='<circle cx="'+n(-W*.02)+'" cy="'+n(H*.10)+'" r="'+n(Math.min(W,H)*.78)+'" fill="url(#edge)"/>';
      shape+='<path d="M0 0 H'+n(side)+' L0 '+n(H*.47)+' Z" fill="'+p.accent+'" opacity=".12"/>';
      shape+='<path d="M'+n(W-side)+' '+n(H)+' L'+W+' '+n(H*.68)+' V'+H+' Z" fill="'+p.accent+'" opacity=".15"/>';
      for(let i=0;i<4;i++)shape+=rect(area(W*.022+i*unit*.009,H*.12,unit*.003,H*.29),p.accent,'opacity="'+(0.13-i*.025)+'"');
      shape+=rect(area(W*.85,H*.91,W*.115,H*.004),p.accent,'opacity=".52"');
    }else if(spec.layout==='corner'){
      shape+='<circle cx="'+W+'" cy="0" r="'+n(unit*.84)+'" fill="url(#edge)"/>';
      for(let i=0;i<4;i++){
        const x=W-(i+1)*unit*.022,y=(i+1)*unit*.022;
        shape+='<path d="M'+n(x)+' 0 V'+n(y)+' H'+W+'" fill="none" stroke="'+p.accent+'" stroke-opacity="'+(0.25-i*.045)+'" stroke-width="'+n(unit*.003)+'"/>';
        shape+='<path d="M0 '+n(H-y)+' H'+n(W-x)+' V'+H+'" fill="none" stroke="'+p.accent+'" stroke-opacity="'+(0.25-i*.045)+'" stroke-width="'+n(unit*.003)+'"/>';
      }
      shape+=rect(area(W*.04,H*.9,W*.10,H*.004),p.accent,'opacity=".5"');
    }else{
      shape+='<circle cx="'+n(W*.5)+'" cy="'+n(H*1.12)+'" r="'+n(unit*.80)+'" fill="url(#edge)"/>';
      for(let i=0;i<3;i++){
        const rx=W*(.31+i*.095),ry=H*(.10+i*.043);
        shape+='<ellipse cx="'+n(W*.5)+'" cy="'+n(H*1.015)+'" rx="'+n(rx)+'" ry="'+n(ry)+'" fill="none" stroke="'+p.accent+'" stroke-width="'+n(unit*.0025)+'" opacity="'+(0.23-i*.055)+'"/>';
      }
      shape+=rect(area(W*.06,H*.065,W*.075,H*.004),p.accent,'opacity=".42"');
      shape+=rect(area(W*.865,H*.065,W*.075,H*.004),p.accent,'opacity=".42"');
    }
    // Naturally quiet central gradient; no solid camera-shaped rectangle or external imagery.
  }
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+W+'" height="'+H+'" viewBox="0 0 '+W+' '+H+'">'+defs+shape+'</svg>';
  const sd=specDigest(spec),ad=sha(svg),plan={kind:spec.kind,layout:spec.layout,theme:spec.theme,tone:spec.tone,typeface:spec.typeface,width:W,height:H,safeArea:safe,titleRegion:spec.kind!=='backdrop'?title:null,markers:spec.kind!=='backdrop'?cueMarkers:[],titleText:spec.kind!=='backdrop'?spec.title:null,fontPx:n(font),contrast:contrast(p.ink,p.panel)};
  return {status:'preview',schema:spec.schema,requestId:spec.requestId,revision:spec.revision,specDigest:sd,assetHash:ad,plan,svg,approvalDigest:digest([spec.requestId,spec.revision,sd,ad]),execution:'none',productionAuthorized:false};
}
export function accept(currentSpec,proof) {
  if(!keys(proof,['approved','requestId','revision','specDigest','assetHash','approvalDigest'])||proof.approved!==true)return blocked('explicit-approval-required');
  const current=preview(currentSpec);
  if(current.status!=='preview'||['requestId','revision','specDigest','assetHash','approvalDigest'].some(k=>proof[k]!==current[k]))return blocked('stale-or-mismatched-approval');
  return {status:'approved-local-candidate',assetHash:current.assetHash,svg:current.svg,execution:'none',productionAuthorized:false};
}
