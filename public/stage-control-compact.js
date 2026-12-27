// Stage / Control / deck presentation only. Original DOM nodes, IDs and handlers stay intact.
// Runs before app module initializes panels and the shared finder.
const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>[...r.querySelectorAll(s)];
const panelBody=name=>$(`#side .panel[data-panel="${name}"] > .panel-body`);
const section=(root,name)=>$(`:scope > [data-sec="${name}"]`,root);
const summaryTitle=(root,name,title)=>{const b=$(':scope > summary > b',section(root,name)||root);if(b)b.textContent=title;};
function after(node,items){if(!node)return;let previous=node;for(const item of items)if(item&&item!==previous){previous.after(item);previous=item;}}
function defaultClosed(root,names){for(const name of names){const el=section(root,name);if(el)el.open=false;}}
function hint(parent,text,cls='sc-compact-note'){const p=document.createElement('p');p.className='hint '+cls;p.textContent=text;parent.prepend(p);return p;}
const layouts=panelBody('layouts');
if(layouts&&!layouts.dataset.stageCompact){layouts.dataset.stageCompact='1';const edit=$('.stage-edit-bar',layouts),toolbar=$('#stageToolbar'),oldHint=$('#layoutsHint');
 if(edit&&toolbar&&oldHint){const details=document.createElement('details');details.className='sc-layer-tools';const summary=document.createElement('summary'),label=document.createElement('b'),state=document.createElement('span');label.textContent='Layer alignment & order';state.className='hint';summary.append(label,state);details.append(summary,toolbar,oldHint);edit.append(details);const names={'align-l':'Align left','align-cx':'Center X','align-r':'Align right','align-cy':'Center Y','fit-safe':'Fit safe area','toggle-stack':'Overlap','layer-up':'Bring forward','layer-down':'Send back','duplicate':'Duplicate','reset':'Reset layer'};for(const btn of $$('[data-tb]',toolbar)){const text=document.createElement('span');text.className='sc-tool-label';text.textContent=names[btn.dataset.tb]||btn.getAttribute('aria-label');btn.append(text);}let last=null;function refresh(){const available=$$('[data-tb]',toolbar).some(b=>!b.disabled);state.textContent=available?'Layer selected':'Select a layer to enable';if(last!==null&&last!==available){if(available)details.open=true;else if(!details.contains(document.activeElement))details.open=false;}last=available;}refresh();new MutationObserver(refresh).observe(toolbar,{subtree:true,attributes:true,attributeFilter:['disabled']});}
 // Primary local creation first; recovery notification remains before controls if present.
 const recovery=$('#opfsRecoveryBar',layouts);after(recovery||edit,[section(layouts,'add'),section(layouts,'layers'),section(layouts,'templates'),section(layouts,'ai-suggest'),section(layouts,'stage-render'),section(layouts,'save'),section(layouts,'library')]);
 defaultClosed(layouts,['add','layers','ai-suggest','stage-render','save','library']);
 summaryTitle(layouts,'ai-suggest','Layout suggestions');const ai=section(layouts,'ai-suggest');if(ai)hint($(':scope > .psec-body',ai),'Local layout rules based on studio context. Apply a suggestion yourself; no image model is involved.');
 summaryTitle(layouts,'stage-render','Colour grade & video');const vid=$('#omniVidBtn');if(vid){vid.textContent='Dojo B-roll unavailable';vid.setAttribute('aria-label','Dojo B-roll unavailable');}
 summaryTitle(layouts,'save','Save scene');const save=section(layouts,'save');if(save){const h=$(':scope > summary > .hint',save);if(h)h.textContent='save and describe';}
}
for(const tab of $$('.look-seg [data-look="scene-ai"]'))tab.textContent='Scene rules';
const deckRule=$('#deckAiSuggest .das-title');if(deckRule)deckRule.textContent='Layout suggestions';
$('#deckAiSuggest')?.setAttribute('aria-label','Local scene layout suggestions');
$('#deckAiSuggestList')?.setAttribute('aria-label','Locally recommended scene layouts');
const rules=panelBody('scene-ai');if(rules){summaryTitle(rules,'scene-ai-rules','Automatic scene rules');const toggle=$('#saiEnabled',rules)?.closest('label');const b=toggle&&$('b',toggle);if(b)b.textContent='Enable automatic scene rules';}
const brand=panelBody('brand');if(brand){defaultClosed(brand,['bg','logo','text','banners','panels']);const body=$('#brandKitSec > .psec-body',brand);if(body)hint(body,'Choose an existing asset, colour or upload. Dojo image generation is not connected.');const button=$('#brandKitAi',brand);if(button?.lastChild?.nodeType===Node.TEXT_NODE)button.lastChild.textContent='Design assets';}
const overlays=panelBody('overlays');if(overlays){for(const el of $$(':scope > details.psec',overlays))if(el.dataset.sec!=='stage-overlay')el.open=false;const body=$('[data-sec="stage-overlay"] > .psec-body',overlays);if(body)hint(body,'Manual transparent artwork and overlay controls remain available. Dojo image generation is not connected.');}
const control=panelBody('controller'),deck=$('#streamCtrlDeck');if(control&&deck&&!deck.dataset.stageCompact){deck.dataset.stageCompact='1';const float=$('#ctrlPopFloat');if(float){float.classList.remove('primary');float.classList.add('ghost');float.setAttribute('aria-label','Float native controls');const label=$('span',float);if(label)label.textContent='Float controls';const syncFloat=()=>{const text=float.textContent.trim();if(text==='Pop out floating window')float.textContent='Float controls';float.setAttribute('aria-label',text==='Floating (open)'?'Dock native controls':'Float native controls');};new MutationObserver(syncFloat).observe(float,{childList:true,subtree:true});}$('#ctrlFloatWin')?.setAttribute('aria-label','Floating native controls');
 const transport=section(deck,'ctrl-remote'),header=$(':scope > .ctrl-deck-head',deck),superBar=$('#ctrlSuperBar');after(header,[transport,superBar,$('#ctrlTicker'),section(deck,'ctrl-scenes'),section(deck,'ctrl-banner'),section(deck,'ctrl-multicam'),section(deck,'ctrl-ai'),$('#ctrlGaming'),$('#ctrlSupersSec')]);
 defaultClosed(deck,['ctrl-scenes','ctrl-banner','ctrl-multicam','ctrl-ai']);summaryTitle(deck,'ctrl-remote','Broadcast controls');summaryTitle(deck,'ctrl-ai','Scene suggestions & workflow');const ai=$('#ctrlAiDeck > .psec-body',deck);if(ai)hint(ai,'Layout suggestions use local rules. Sam and Stage Vision need Dojo; Poll and Hype remain manual actions.');
}
// Retired optional OBS surface. The app deckLayers excludes it and never constructs its integration.
for(const node of [$('#obsDeckTab'),$('#obsDeckLayer')])if(node){node.hidden=true;node.inert=true;node.setAttribute('aria-hidden','true');if(node.tagName==='BUTTON')node.disabled=true;}

// Shared panel header hydration happens later. Replace only legacy descriptions, once per header.
for(const name of ['layouts','scene-ai','brand','overlays','controller']){
 const head=$(`#side [data-panel="${name}"] .panel-head`);if(!head)continue;
 const apply=()=>{const sub=$('.ph-sub',head);if(!sub)return false;sub.textContent=name==='controller'?'Native controls, scenes, audience alerts and manual workflow':'Layouts, scene rules, brand and overlays';return true;};
 if(!apply()){const observer=new MutationObserver(()=>{if(apply())observer.disconnect()});observer.observe(head,{childList:true,subtree:true});setTimeout(()=>observer.disconnect(),10000);}
}
