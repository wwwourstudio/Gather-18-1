// Offline-compatible visitor UI. No production route is wired. No provider,
// connection, camera, microphone, checkout or privileged controls.
const mounted = new WeakMap();
export function createVisitorShell(root, {identity, read, send}) {
  // Non-secret session-instance identity supplied by the trusted transport,
  // never a credential, display label, user-chosen role, or DOM attribute.
  if (!root || typeof identity !== 'string' || !identity || typeof read !== 'function' || typeof send !== 'function') throw Error('Explicit visitor scope and transport required');
  // A replacement mount always retires its predecessor before detaching DOM.
  mounted.get(root)?.();
  const el=(tag,attrs={},text='')=>{const node=document.createElement(tag);for(const [k,v] of Object.entries(attrs))node.setAttribute(k,v);node.textContent=text;return node;};
  const title=el('h1',{},'Live stream');
  const live=el('p',{'role':'status'},'Waiting for published live information');
  const playback=el('video',{'controls':'','playsinline':'','aria-label':'Live playback'});
  const playbackStatus=el('p',{},'Playback transport is not connected in this fixture.');
  const feed=el('ul',{'aria-label':'Public chat','aria-live':'polite'});
  const form=el('form');
  const label=el('label',{'for':'visitorChatDraft'},'Chat message');
  const draft=el('textarea',{'id':'visitorChatDraft','maxlength':'300','rows':'3','disabled':''});
  const submit=el('button',{'type':'submit','disabled':''},'Send');
  const status=el('p',{'role':'status'});
  form.append(label,draft,submit,status);
  root.replaceChildren(title,live,playback,playbackStatus,el('h2',{},'Chat'),feed,form);
  let closed=false, enabled=false, pending=false, generation=0, scopeEpoch=0;
  const controls=()=>{draft.disabled=closed||!enabled||pending;submit.disabled=draft.disabled;};
  function temporary(){
    scopeEpoch++; enabled=false; status.textContent=''; title.textContent='Live stream'; live.textContent='Temporarily unavailable in this visitor session';
    feed.replaceChildren();controls();
  }
  function close(){
    if(closed)return;
    closed=true; generation++; scopeEpoch++; pending=false; enabled=false;
    draft.value=''; feed.replaceChildren(); title.textContent='Live stream';
    live.textContent='Visitor session ended'; status.textContent='Session ended';
    controls();
    if(mounted.get(root)===close)mounted.delete(root);
  }
  function authorityLost(value){
    return !value||value.identity!==identity||value.state==='retired';
  }
  function envelope(value){
    // Only an explicit same-session transient outcome keeps a draft.
    if(authorityLost(value)){close();return false;}
    if(value.state==='transient'){temporary();return false;}
    if(value.state!=='ok'){close();return false;}
    return true;
  }
  async function refresh(action='poll'){
    if(closed||!['initial','poll','reconnect'].includes(action))return;
    const current=++generation;
    try{
      const response=await read(action);
      if(closed)return;
      // Retirement or an identity mismatch remains binding even when a newer
      // refresh has finished; mount identities must never be reused.
      if(authorityLost(response)){close();return;}
      if(current!==generation||!envelope(response))return;
      const value=response.feed;
      if(value?.schema!=='gather.visitor-feed.v1'){close();return;}
      if(value.found!==true){temporary();return;}
      title.textContent=typeof value.title==='string'&&value.title?value.title:'Live stream';
      live.textContent=value.live?.on===true?'Live':'Not live';
      enabled=value.chatEnabled===true;
      const rows = Array.isArray(value.chat) ? value.chat : [];
      feed.replaceChildren(...rows.map(row=>{
        const item=el('li');
        item.append(el('strong',{},typeof row?.name==='string'?row.name:''),el('span',{},typeof row?.text==='string'?' '+row.text:''));
        return item;
      }));
      controls();
    }catch{if(!closed&&current===generation)close();}
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(closed||!enabled||pending)return;
    const text=draft.value.trim();
    if(!text)return;
    const epoch=scopeEpoch; pending=true;controls();status.textContent='Sending…';
    try{
      const result=await send(text);
      if(closed)return;
      if(authorityLost(result)){close();return;}
      if(epoch!==scopeEpoch||!envelope(result))return;
      if(result.accepted===true){draft.value='';status.textContent='Message sent';}
      else status.textContent='Message not accepted; draft retained.';
    }catch{if(!closed&&epoch===scopeEpoch)close();}
    finally{pending=false;controls();}
  });
  mounted.set(root,close);
  return Object.freeze({refresh,close});
}
