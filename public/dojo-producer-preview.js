// Typed manual navigation, not generative chat. Exact text is interpreted locally
// and never sent to Dojo. No dynamic route, source data or action execution.
const commands=Object.freeze({'status':'status','dojo status':'status','open controller':'controller','open layouts':'layouts','open chat':'chat'});
const routes=Object.freeze({status:null,controller:'controller',layouts:'look:layouts',chat:'chat'});
const labels=Object.freeze({controller:'Controller',layouts:'Layouts',chat:'Chat'});
const validHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function createDojoProducerPreview({credentials,confirmedHost,navigate,toast,request=globalThis.fetch,confirmAction=globalThis.confirm}){
 let epoch=0;
 async function ask(text){
   const input=String(text||'').trim().toLowerCase();
   // One explicit local shortcut, not a model call. Keep general Dojo
   // status separate; opening the existing control does not launch a poll.
   if(input==='open polls'){
     if(!confirmedHost()){toast('Only the confirmed studio host can open Producer tools.',{err:true});return false}
     const c=credentials(),generation=++epoch;
     const current=()=>{const x=credentials();return generation===epoch&&confirmedHost()&&x.studio===c.studio&&x.id===c.id&&x.tok===c.tok};
     if(confirmAction('Manual shortcut (not AI): open the existing Polls controls? You still review and launch the poll yourself.')&&current()){
       navigate('show:polls');return true;
     }
     return false;
   }
   const command=commands[input];
   if(!Object.hasOwn(routes,command)){toast('Producer accepts: status, open controller, open layouts, open chat, or open polls (manual shortcut). General Dojo chat is not connected.',{err:true});return false}
   if(!confirmedHost()){toast('Only the confirmed studio host can direct Producer.',{err:true});return false}
   const c=credentials(),generation=++epoch;
   const current=()=>{const x=credentials();return generation===epoch&&confirmedHost()&&x.studio===c.studio&&x.id===c.id&&x.tok===c.tok};
   try{
     const r=await request('/api/ai',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'dojo-producer-status-preview',studio:c.studio,id:c.id,tok:c.tok,command})});
     const v=await r.json();
     if(!current())return false;
     if(!r.ok||v?.schema!=='gather.dojo.producer-preview.v1'||v.provider!=='dojo'||v.connection!=='local-synthetic-status'||
        v.available!==false||v.capabilityStatus!=='unavailable'||v.productionAuthorized!==false||v.execution!=='none'||
        v.command!==command||v.preview!==routes[command]||v.confirmationRequired!==(routes[command]!==null)||!validHash(v.receiptHash)){
       toast('Dojo runtime is not connected for this studio. Your draft is retained; manual controls remain available.',{err:true});return false;
     }
     if(command==='status'){toast('Local Dojo status receipt verified. General AI remains unavailable.');return true}
     if(confirmAction('Local Dojo status checked; general AI is unavailable. Open '+labels[command]+' manual controls?')&&current()){
       navigate(routes[command]);return true;
     }
     return false;
   }catch{if(current())toast('Dojo connection could not be verified. Your draft is retained.',{err:true});return false}
 }
 return Object.freeze({ask});
}
