'use strict';
// Offline-qualified lifecycle seam. No production route or credential issuer exists
// here. Every action requires an authoritative resolver for a dedicated visitor
// session, separate from studio-member and commerce-capable Watch credentials.
const {projectVisitorFeed}=require('./visitor-feed');
const err=(status,message)=>Object.assign(new Error(message),{status});
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const studioId=x=>typeof x==='string'&&/^[a-z0-9-]{3,64}$/.test(x)?x:'';
const ordinaryText=x=>typeof x==='string'?x.replace(/[\u0000-\u001f\u007f<>]/g,'').trim().slice(0,300):'';
function createVisitorLifecycle({resolveVisitor,readPublishedLiveChat,writeOrdinaryChat,now=Date.now}){
  if(typeof resolveVisitor!=='function'||typeof readPublishedLiveChat!=='function'||typeof writeOrdinaryChat!=='function')throw Error('Explicit authoritative adapters are required');
  async function admitted(body){
    if(!object(body)||!studioId(body.studio)||typeof body.session!=='string'||!body.session||body.session.length>512)throw err(401,'Visitor session required');
    const v=await resolveVisitor({studio:body.studio,session:body.session});
    const at=now();
    if(!object(v)||v.kind!=='visitor' || v.studio!==body.studio || typeof v.subject!=='string'||!v.subject||
      v.active!==true || !Number.isSafeInteger(v.expiresAt)||v.expiresAt<=at)throw err(401,'Visitor session expired or unavailable');
    // The returned subject is a trusted unique visitor-session identity, not an
    // account ID or request-assigned role. The writer rechecks that identity.
    return {studio:v.studio,subject:v.subject};
  }
  async function stillAdmitted(request,scope){
    const current=await admitted(request);
    if(current.studio!==scope.studio||current.subject!==scope.subject)throw err(401,'Visitor session changed');
  }
  async function dispatch(request){
    if(!object(request)||!['initial','poll','reconnect','chat'].includes(request.action))throw err(400,'Unsupported visitor action');
    const scope=await admitted(request);
    if(request.action==='chat'){
      // No attachment, reward, payment, destination or action object ever enters writer.
      const body=ordinaryText(request.text);
      if(!body)throw err(400,'Type a message');
      const raw=await readPublishedLiveChat(scope);
      await stillAdmitted(request,scope);
      const view=projectVisitorFeed(raw);
      if(!view.found||!view.chatEnabled)throw err(403,'Chat unavailable');
      // The authoritative writer must also recheck enabled/moderated admission atomically.
      // No higher authority is exposed through this callback.
      const result=await writeOrdinaryChat({...scope,text:body});
      if(result?.accepted!==true)throw err(403,'Message not accepted');
      return {accepted:true};
    }
    const raw=await readPublishedLiveChat(scope);
    await stillAdmitted(request,scope);
    return projectVisitorFeed(raw);
  }
  return Object.freeze({dispatch});
}
module.exports={createVisitorLifecycle};
