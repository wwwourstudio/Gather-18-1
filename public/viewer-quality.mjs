// Pure host-side direct viewer encoding policy; no media creation, signaling, network or playback.
const QUALITY_HEIGHT=Object.freeze({'360':360,'480':480,'720':720,'1080':1080});
const RID_RANK=Object.freeze({l:0,m:1,h:2});
export function isViewerQuality(value){return typeof value==='string'&&(value==='auto'||Object.hasOwn(QUALITY_HEIGHT,value));}
export function viewerVideoProfile({game=false,sourceHeight=720,quality='auto'}={}){
 if(!isViewerQuality(quality))return null;
 const source=Number.isFinite(sourceHeight)&&sourceHeight>0?sourceHeight:720;
 const target=quality==='auto'?source:Math.min(source,QUALITY_HEIGHT[quality]);
 const scale=Math.max(1,source/target);
 const nominal=Math.min(1,target/720);
 return {game:game===true,captureFps:game===true?60:30,contentHint:game===true?'motion':'detail',
  maxFramerate:game===true?60:30,maxBitrate:Math.round((game===true?4000000:2500000)*nominal*nominal),
  scaleResolutionDownBy:scale,degradationPreference:game===true?'maintain-framerate':'maintain-resolution'};
}
// Preserve transaction/read-only fields in the browser parameters. No synthetic
// encoding is added if the sender has none yet: retry after SDP negotiation.
export function viewerEncodingParameters(params,{game=false,sourceHeight=720,quality='auto'}={}){
 const profile=viewerVideoProfile({game,sourceHeight,quality});
 if(!profile||!params||!Array.isArray(params.encodings)||!params.encodings.length||params.encodings.length>3||
  params.encodings.some(e=>!e||typeof e!=='object'||Array.isArray(e)))return null;
 let encodings;
 if(params.encodings.length===1){
  encodings=[{...params.encodings[0],active:true,maxBitrate:profile.maxBitrate,maxFramerate:profile.maxFramerate,scaleResolutionDownBy:profile.scaleResolutionDownBy}];
 }else{
  const rid=params.encodings.map(e=>e.rid);
  if(rid.some(r=>!Object.hasOwn(RID_RANK,r))||new Set(rid).size!==rid.length)return null;
  const highest=Math.max(...rid.map(r=>RID_RANK[r]));
  encodings=params.encodings.map(e=>{
   const rank=RID_RANK[e.rid];
   if(quality==='auto'){
    const base={l:{maxBitrate:250000,scaleResolutionDownBy:4},m:{maxBitrate:900000,scaleResolutionDownBy:2},h:{maxBitrate:profile.maxBitrate,maxFramerate:profile.maxFramerate,scaleResolutionDownBy:1}}[e.rid];
    return {...e,...base,active:true};
   }
   // Explicit quality uses one negotiated highest layer scaled to the requested
   // source-relative height, including 480p. Keep inactive lower layers ordered
   // by scale; do not add/remove negotiated RIDs or permit all-inactive output.
   const active=rank===highest;
   return {...e,active,...(active?{maxBitrate:profile.maxBitrate,maxFramerate:profile.maxFramerate}:{}),
    scaleResolutionDownBy:profile.scaleResolutionDownBy*(2**(highest-rank))};
  });
 }
 return {...params,encodings,degradationPreference:profile.degradationPreference};
}
export async function applyViewerQuality(sender,options){
 if(!sender||typeof sender.getParameters!=='function'||typeof sender.setParameters!=='function')return false;
 try{
  const params=viewerEncodingParameters(sender.getParameters(),options);
  if(!params)return false;
  await sender.setParameters(params);return true;
 }catch{return false;}
}
