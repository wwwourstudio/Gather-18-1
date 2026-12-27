import test from 'node:test';
import assert from 'node:assert/strict';
import {formatShowMetadata,composeLocalKitIntent,openShowMetadataInterview} from '../public/dojo-show-metadata.js';
const exact={format:'live',titleMode:'literal',topic:'FIELD NOTES',descriptionMode:'facts',facts:['Discuss the sample workflow.','Questions follow the demonstration.'],tagMode:'literal',tags:['field_notes','QandA'],headlineMode:'title',headline:''};
const scope=r=>{assert.equal(r.execution,'none');assert.equal(r.productionAuthorized,false);assert.equal(r.modelQualified,false)};
test('literal metadata from explicit choices; no invented facts, tags or cover',()=>{
 const before=JSON.stringify(exact),r=formatShowMetadata(exact,true);scope(r);
 assert.deepEqual(r.preview,{title:'FIELD NOTES',description:'Discuss the sample workflow.\nQuestions follow the demonstration.',hashtags:['#field_notes','#QandA'],headline:'FIELD NOTES'});
 assert.equal(JSON.stringify(exact),before);assert.equal(formatShowMetadata(exact).preview.headline,null);
 for(const [format,prefix] of [['live','Live'],['shopping','Shopping'],['gamer','Gaming']])assert.equal(formatShowMetadata({...exact,format,titleMode:'format-prefix'}).preview.title,prefix+': FIELD NOTES');
});
test('all missing and invalid choices are explicit, including empty facts and tags',()=>{
 const keys=['format','titleMode','topic','descriptionMode','facts','tagMode','tags','headlineMode'];
 for(const key of keys){const a={...exact};delete a[key];const r=formatShowMetadata(a,true);scope(r);assert.equal(r.status,'needs-input',key);assert.equal(r.field,key);}
 assert.equal(formatShowMetadata({...exact,headlineMode:'literal'},true).field,'headline');
 assert.equal(formatShowMetadata({...exact,format:'unknown'}).field,'format');
 assert.equal(formatShowMetadata({...exact,topic:'\u0000bad'}).field,'topic');
 assert.equal(formatShowMetadata({...exact,topic:'x'.repeat(100),titleMode:'format-prefix'}).field,'topic');
 assert.equal(formatShowMetadata({...exact,facts:[]}).field,'facts');
 assert.equal(formatShowMetadata({...exact,descriptionMode:'empty'}).field,'descriptionMode');
 assert.equal(formatShowMetadata({...exact,facts:Array(8).fill('x'.repeat(200))}).field,'facts');
 assert.equal(formatShowMetadata({...exact,tags:[]}).field,'tags');
 assert.equal(formatShowMetadata({...exact,tagMode:'none'}).field,'tagMode');
 assert.equal(formatShowMetadata({...exact,tags:['one','#One']}).field,'tags');
 assert.equal(formatShowMetadata({...exact,tags:['wrong tag']}).field,'tags');
 assert.equal(formatShowMetadata({...exact,topic:'x'.repeat(81)},true).field,'headline');
 assert.equal(formatShowMetadata({...exact,headlineMode:'literal',headline:'x'.repeat(81)},true).field,'headline');
 assert.equal(formatShowMetadata({...exact,provider:'untrusted'}).status,'rejected');
 assert.deepEqual(formatShowMetadata({...exact,descriptionMode:'empty',facts:[],tagMode:'none',tags:[]}).preview,{title:'FIELD NOTES',description:'',hashtags:[],headline:null});
});
// Exact independently reviewed Gather 9c81c9d static fixture, verified against
// SHA256 of the tracked SVG source bytes; no cover-qualified asset exists.
const qualificationDigest='4c171a67544b04677699fa756ed3554f1f7401231d4869ae50d73ae9cacbf3d9';
const catalog=[{kind:'logo',digest:'20bede797087d5405ddc4fdcb03805052c7a17fdad08ebef68c217efaf9aac10',headline:'FIELD NOTES',qualificationDigest},{kind:'overlay',digest:'90b9727775b068d3b7058a3cc0d2eb15db5054f416e07a71300afb8978d6c3c3',headline:'FIELD NOTES',qualificationDigest}];
const refs=catalog.map(({kind,digest})=>({kind,digest}));
test('whole-kit intent retains only verified exact static references and explicitly holds missing cover',()=>{
 const metadata=formatShowMetadata(exact,true);const r=composeLocalKitIntent(metadata,refs,catalog);scope(r);assert.equal(r.status,'visuals-pending');assert.deepEqual(r.pending,['cover']);assert.equal(r.checkedReferences.length,2);
 assert.equal(composeLocalKitIntent(metadata,[...refs,{kind:'cover',digest:'0'.repeat(64)}],catalog).status,'rejected');
 assert.equal(composeLocalKitIntent(metadata,refs,[]).status,'rejected');
 assert.equal(composeLocalKitIntent(formatShowMetadata({...exact,topic:'OTHER SHOW'},true),refs,catalog).status,'rejected');
 assert.equal(composeLocalKitIntent(metadata,[{...refs[0],url:'external'}],catalog).status,'rejected');
 assert.equal(composeLocalKitIntent({...metadata,productionAuthorized:true},refs,catalog).status,'rejected');
 assert.equal(composeLocalKitIntent({...metadata,preview:{...metadata.preview,secret:'x'}},refs,catalog).status,'rejected');
 assert.deepEqual(composeLocalKitIntent(metadata,[],catalog).pending,['cover','logo','overlay']);
});
// Minimal synthetic DOM harness for actual event handlers; not browser layout.
class El {constructor(tag){this.tagName=tag;this.children=[];this.events={};this.value='';this.style={};this.dataset={};this.hidden=false;this.disabled=false;this.textContent='';}append(...xs){for(const x of xs){this.children.push(x);x.parent=this}}setAttribute(){}addEventListener(k,f){this.events[k]=f}focus(){}after(el){this.parent.append(el)}remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this)}click(){if(!this.disabled)this.events.click?.()}}
const tree=e=>[e,...e.children.flatMap(x=>tree(x))];
function harness(withVisuals){const root=new El('root'),anchor=new El('anchor');root.append(anchor);const fields={wTitle:new El('input'),wDesc:new El('textarea'),wTags:new El('input'),wHeadline:new El('input')};[fields.wTitle.value,fields.wDesc.value,fields.wTags.value,fields.wHeadline.value]=['FIELD NOTES','Original facts.','#existing','Original headline'];let format='live',applies=0,visual=0;const doc={createElement:t=>new El(t),getElementById:id=>fields[id]||tree(root).find(x=>x.id===id)};const panel=openShowMetadataInterview({document:doc,anchor,getFormat:()=>format,wholeKit:withVisuals,onApplied:()=>applies++,onVisualReview:()=>visual++});const control=name=>tree(panel).find(x=>x.tagName==='label'&&x.textContent===name).children[0];const button=name=>tree(panel).find(x=>x.tagName==='button'&&x.textContent===name);const fill=()=>{control('Confirm the existing stream format').value='live';control('Title style').value='literal';control('Literal title or topic').value='NEW TITLE';control('Description').value='facts';control('What viewers should know (one exact line each)').value='New exact facts.';control('Hashtags').value='literal';control('Literal tags, separated by commas').value='newtag';if(withVisuals)control('Cover headline').value='title';};return {fields,panel,control,button,fill,setFormat:v=>format=v,counts:()=>({applies,visual})}}
test('actual local click handlers never mutate before review; stale draft and format block',()=>{
 for(const whole of [false,true]){const h=harness(whole);assert.equal(h.button('Use metadata').disabled,true);h.fill();h.button('Preview metadata').click();assert.equal(h.fields.wTitle.value,'FIELD NOTES');assert.equal(h.fields.wDesc.value,'Original facts.');assert.equal(h.button('Use metadata').disabled,false);h.button('Use metadata').click();assert.equal(h.fields.wTitle.value,'NEW TITLE');assert.equal(h.fields.wDesc.value,'New exact facts.');assert.equal(h.fields.wTags.value,'#newtag');assert.equal(h.fields.wHeadline.value,whole?'NEW TITLE':'Original headline');assert.deepEqual(h.counts(),{applies:1,visual:whole?1:0});}
 const stale=harness(false);stale.fill();stale.button('Preview metadata').click();stale.fields.wDesc.value='Owner changed draft';stale.button('Use metadata').click();assert.equal(stale.fields.wDesc.value,'Owner changed draft');assert.equal(stale.fields.wTitle.value,'FIELD NOTES');assert.deepEqual(stale.counts(),{applies:0,visual:0});
 const fmt=harness(true);fmt.fill();fmt.button('Preview metadata').click();fmt.setFormat('shopping');fmt.button('Use metadata').click();assert.equal(fmt.fields.wTitle.value,'FIELD NOTES');assert.deepEqual(fmt.counts(),{applies:0,visual:0});
 const changed=harness(false);changed.fill();changed.button('Preview metadata').click();changed.control('Literal title or topic').value='Tampered after preview';changed.button('Use metadata').click();assert.equal(changed.fields.wTitle.value,'FIELD NOTES');assert.deepEqual(changed.counts(),{applies:0,visual:0});
 const cancelled=harness(false);cancelled.fill();cancelled.button('Preview metadata').click();cancelled.button('Close').click();assert.equal(cancelled.fields.wTitle.value,'FIELD NOTES');assert.deepEqual(cancelled.counts(),{applies:0,visual:0});
});
