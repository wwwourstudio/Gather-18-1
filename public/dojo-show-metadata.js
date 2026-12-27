// Local deterministic preparation only. No provider, model, account, upload,
// media, credential, scheduling or broadcast actions. Dojo inference unqualified.
const FORMATS = Object.freeze({ live: 'Live', shopping: 'Shopping', gamer: 'Gaming' });
const ALLOWED = new Set(['format','titleMode','topic','descriptionMode','facts','tagMode','tags','headlineMode','headline']);
const exact = (x, keys) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x,k));
const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max && !/[\x00-\x1f\x7f]/.test(v);
const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const envelope = (payload) => ({ schema:'gather.dojo.metadata.local.v1', method:'deterministic-structured-formatter', modelQualified:false, execution:'none', productionAuthorized:false, ...payload });
const missing = (field, message) => envelope({status:'needs-input', field, message});
const reject = message => envelope({status:'rejected',message});

export function formatShowMetadata(answers, wholeKit = false) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers) || Object.keys(answers).some(k => !ALLOWED.has(k))) return reject('Invalid interview fields. No draft was changed.');
  if (!Object.hasOwn(FORMATS,answers.format)) return missing('format','Confirm Live, Shopping or Gaming.');
  if (!['literal','format-prefix'].includes(answers.titleMode)) return missing('titleMode','Choose the literal title or a format-prefixed title.');
  if (!text(answers.topic,100)) return missing('topic','Enter the exact topic or title; maximum 100 characters.');
  const title = answers.titleMode === 'literal' ? answers.topic.trim() : `${FORMATS[answers.format]}: ${answers.topic.trim()}`;
  if (title.length > 100) return missing('topic','The proposed title is over 100 characters. Shorten the topic or choose a literal title.');
  if (!['facts','empty'].includes(answers.descriptionMode)) return missing('descriptionMode','Choose supplied facts or an explicitly empty description.');
  if (!Array.isArray(answers.facts) || answers.facts.length > 8 || answers.facts.some(v => !text(v,200))) return missing('facts','Enter up to eight literal description lines (200 characters each), or leave explicitly empty.');
  if (answers.descriptionMode === 'facts' && !answers.facts.length) return missing('facts','What should viewers know? Enter an exact fact or sentence.');
  if (answers.descriptionMode === 'empty' && answers.facts.length) return missing('descriptionMode','Description lines are present. Choose supplied facts or clear the lines.');
  const description = answers.facts.map(v => v.trim()).join('\n');
  if (description.length > 1000) return missing('facts','Shorten the supplied description to 1,000 characters.');
  if (!['literal','none'].includes(answers.tagMode)) return missing('tagMode','Choose supplied hashtags or explicitly use none.');
  if (!Array.isArray(answers.tags) || answers.tags.length > 8 || answers.tags.some(v => !text(v,31) || !/^#?[\p{L}\p{N}_]+$/u.test(v.trim()))) return missing('tags','Enter up to eight literal tags using letters, numbers or underscores.');
  if (answers.tagMode === 'literal' && !answers.tags.length) return missing('tags','Enter the exact hashtags, or choose none.');
  if (answers.tagMode === 'none' && answers.tags.length) return missing('tagMode','Hashtags are present. Choose supplied hashtags or clear them.');
  const hashtags = answers.tags.map(t => '#' + t.trim().replace(/^#/,''));
  if (new Set(hashtags.map(t => t.toLocaleLowerCase())).size !== hashtags.length || hashtags.join(', ').length > 140) return missing('tags','Remove duplicate hashtags or shorten the total to 140 characters.');
  let headline = null;
  if (wholeKit) {
    if (!['title','literal'].includes(answers.headlineMode)) return missing('headlineMode','Choose the approved title or an exact cover headline.');
    if (answers.headlineMode === 'literal' && !text(answers.headline,80)) return missing('headline','Enter the exact cover headline; maximum 80 characters.');
    headline = answers.headlineMode === 'title' ? title : answers.headline.trim();
    if (headline.length > 80) return missing('headline','The title is over 80 characters. Enter a shorter exact cover headline.');
  }
  return envelope({status:'metadata-preview',format:answers.format,preview:{title,description,hashtags,headline},message:'Review the literal, locally formatted metadata. No AI model generated it.'});
}

// Offline-only composition with a *trusted fixture catalog*, never client/model
// authentication claims or a live asset lookup. No media is opened or applied.
export function composeLocalKitIntent(metadata, references, trustedFixtureCatalog) {
  if (!metadata || metadata.status !== 'metadata-preview' || metadata.modelQualified !== false || metadata.execution !== 'none' || metadata.productionAuthorized !== false || !exact(metadata.preview,['title','description','hashtags','headline']) || !text(metadata.preview.title,100) || typeof metadata.preview.description !== 'string' || metadata.preview.description.length > 1000 || !Array.isArray(metadata.preview.hashtags) || !text(metadata.preview.headline,80)) return envelope({status:'rejected',message:'Review complete metadata and a cover headline first.'});
  if (!Array.isArray(references) || references.length > 3 || references.some(r => !exact(r,['kind','digest']) || !['cover','logo','overlay'].includes(r.kind) || !hash(r.digest)) || new Set(references.map(r=>r.kind)).size !== references.length) return reject('Invalid static asset references.');
  const required=['cover','logo','overlay'];
  const checked=[];
  for(const kind of required){ const chosen=references.find(r=>r.kind===kind); if(!chosen)continue;
    const admitted=Array.isArray(trustedFixtureCatalog) && trustedFixtureCatalog.find(a=>exact(a,['kind','digest','headline','qualificationDigest']) && a.kind===kind && a.digest===chosen.digest && a.headline===metadata.preview.headline && hash(a.qualificationDigest));
    if(!admitted) return reject('Asset reference is not independently admitted for this exact headline.'); checked.push({...chosen,qualificationDigest:admitted.qualificationDigest});
  }
  const pending=required.filter(kind=>!checked.some(a=>a.kind===kind));
  return envelope({status:pending.length?'visuals-pending':'static-intent-preview',checkedReferences:checked,pending,metadata:metadata.preview,message:pending.length?'The whole kit is not ready; independently review the remaining visual assets.':'Static reference intent only; no asset was generated or applied.'});
}

export function openShowMetadataInterview({document:doc=globalThis.document,anchor,getFormat,wholeKit=false,onApplied=()=>{},onVisualReview}={}) {
  const title=doc?.getElementById('wTitle'),desc=doc?.getElementById('wDesc'),tags=doc?.getElementById('wTags'),headline=doc?.getElementById('wHeadline');
  if(!anchor || !title || !desc || !tags || !headline || typeof getFormat !== 'function')return null;
  doc.getElementById('dojo-local-show-interview')?.remove();
  const before=[title.value,desc.value,tags.value,headline.value,getFormat()];
  const panel=doc.createElement('section');panel.id='dojo-local-show-interview';panel.className='wiz-block';panel.setAttribute('aria-label','Local show metadata interview');
  const make=(tag,str,cls)=>{const el=doc.createElement(tag);if(str)el.textContent=str;if(cls)el.className=cls;return el;};
  panel.append(make('h3','Dojo unavailable · local show preparation'),make('p','This structured formatter uses only your choices and text. It is not AI-generated copy. Nothing is changed until you review and choose Use metadata.','hint'));
  const field=(name,control)=>{const label=make('label',name,'fld');control.setAttribute('aria-label',name);label.append(control);panel.append(label);return control;};
  const select=(name,options)=>{const el=doc.createElement('select');el.className='input sm';for(const [value,label] of [['','Choose…'],...options]){const option=make('option',label);option.value=value;el.append(option);}return field(name,el);};
  const input=(name,value,max)=>{const el=doc.createElement('input');el.className='input sm';el.maxLength=max;el.value=value;return field(name,el);};
  const area=(name,value,max)=>{const el=doc.createElement('textarea');el.className='input';el.rows=3;el.maxLength=max;el.value=value;return field(name,el);};
  const format=select('Confirm the existing stream format',Object.entries(FORMATS));
  const mode=select('Title style',[['literal','Use my exact title'],['format-prefix','Add the selected format label']]);
  const topic=input('Literal title or topic',before[0],100);
  const dm=select('Description',[['facts','Use supplied lines'],['empty','Deliberately leave empty']]);
  const facts=area('What viewers should know (one exact line each)',before[1],1000);
  const tm=select('Hashtags',[['literal','Use supplied tags'],['none','Deliberately use none']]);
  const tag=input('Literal tags, separated by commas',before[2],140);
  const hm=wholeKit?select('Cover headline',[['title','Use title as headline'],['literal','Use my exact headline']]):null;
  const hl=wholeKit?input('Exact cover headline',before[3],80):null;
  const status=make('p','','hint');status.setAttribute('role','status');const summary=make('pre','');summary.hidden=true;summary.style.whiteSpace='pre-wrap';
  const actions=make('div','','row3');const previewBtn=make('button','Preview metadata','btn sm primary'),useBtn=make('button','Use metadata','btn sm'),closeBtn=make('button','Close','btn sm ghost');for(const b of [previewBtn,useBtn,closeBtn])b.type='button';useBtn.disabled=true;actions.append(previewBtn,useBtn,closeBtn);
  if(wholeKit)panel.append(make('p','Whole kit visual generation remains unqualified. Use the existing designer to review cover, logo and overlay separately.','hint'));
  panel.append(status,summary,actions);let frozen=null;
  const read=()=>({format:format.value,titleMode:mode.value,topic:topic.value,descriptionMode:dm.value,facts:facts.value.trim()?facts.value.trim().split(/\r?\n/).filter(v=>v.trim()):[],tagMode:tm.value,tags:tag.value.trim()?tag.value.split(',').map(v=>v.trim()):[],...(wholeKit?{headlineMode:hm.value,headline:hl.value}:{})});
  const invalidate=()=>{frozen=null;useBtn.disabled=true;summary.hidden=true;status.textContent=''};
  panel.addEventListener('input',invalidate);panel.addEventListener('change',invalidate);
  previewBtn.addEventListener('click',()=>{const result=formatShowMetadata(read(),wholeKit);frozen=result.status==='metadata-preview'?result:null;useBtn.disabled=!frozen;status.textContent=result.message||'';summary.hidden=!frozen;if(frozen)summary.textContent=`Title: ${frozen.preview.title}\nDescription: ${frozen.preview.description}\nHashtags: ${frozen.preview.hashtags.join(', ')}${wholeKit?'\nHeadline: '+frozen.preview.headline:''}`;});
  useBtn.addEventListener('click',()=>{
    if(!frozen || JSON.stringify(frozen)!==JSON.stringify(formatShowMetadata(read(),wholeKit)))return invalidate();
    if([title.value,desc.value,tags.value,headline.value,getFormat()].some((v,i)=>v!==before[i])||frozen.format!==getFormat()){status.textContent='The existing draft or stream format changed. Close and reopen to review the latest values.';useBtn.disabled=true;return;}
    title.value=frozen.preview.title;desc.value=frozen.preview.description;tags.value=frozen.preview.hashtags.join(', ');if(wholeKit){headline.value=frozen.preview.headline;headline.dataset.touched='1';}
    const p=frozen.preview;panel.remove();onApplied(p);if(wholeKit && typeof onVisualReview==='function')onVisualReview({status:'visuals-pending',headline:p.headline,execution:'none',productionAuthorized:false});
  });
  closeBtn.addEventListener('click',()=>panel.remove());anchor.after(panel);topic.focus();return panel;
}
