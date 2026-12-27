const crypto=require('node:crypto');
function derive(s){if(crypto.createHash('sha1').update('blob '+Buffer.byteLength(s)+'\0').update(s).digest('hex')!=='1740bc9c8b24e7b2c46e679878b85333fd13887d')throw Error('Pinned designer mismatch');const replace=(a,b)=>{if(s.split(a).length!==2)throw Error('Seam changed');s=s.replace(a,b)};
 replace("import { busy, replaceKids } from './ui.js';","import { busy, replaceKids } from './ui.js';\nimport { staticCoverBackground, COVER_STYLES } from './static-cover.js';");
 replace("  function aiImageSource() { return null; }",`  let coverEpoch=0, wizardCover=false;
  const coverReceipts=new Map();
  window.addEventListener('gather:user-change',()=>{coverEpoch++;});
  const localCover=t=>wizardCover&&t==='cover';
  function coverContext(){return {epoch:coverEpoch,owner:acct?.user?.id||'',studio:S.studio,id:S.id,headline:$('#wHeadline').value,title:$('#wTitle').value,style:AID.style.cover,brand:$('#aidBrand').checked,accent:$('#aidBrand').checked?normalizeHex(S.state.brand.color):'#5c91c4',prompt:AID.prompt.cover??aidPromptFor('cover'),refs:AID.refs.length,upload:wiz.upload,aiBg:wiz.aiBg,photo:wiz.photo};}
  const coverReady=c=>!!(c.headline||c.title).trim()&&COVER_STYLES.includes(c.style)&&/^#[0-9a-f]{6}$/i.test(c.accent||'');
  const sameCover=c=>$('#aidDlg').open&&localCover(AID.target)&&Object.entries(coverContext()).every(([k,v])=>v===c[k]);
  const checkCover=c=>{if(!sameCover(c))throw new Error('Cover draft or account changed. Create a new static preview.');};
  function aiImageSource() { return null; }`);
 replace("      b.onclick = () => { AID.target = k; aidRender(); };","      b.onclick = () => { if(AID.target!==k)coverEpoch++; AID.target = k; aidRender(); };");
 replace("    $('#aidWho').textContent = src ? src.label : 'Dojo unavailable';",`    const local=localCover(t), context=local?coverContext():null;
    $('#aidWho').textContent = local ? 'Dojo unavailable · Local static designer' : src ? src.label : 'Dojo unavailable';
    let hint=$('#aidLocalCoverHint');
    if(local){if(!hint){hint=document.createElement('p');hint.id='aidLocalCoverHint';hint.className='hint';$('#aidGo').before(hint);}hint.hidden=false;hint.textContent=coverReady(context)?'Creates an original static background using the selected style and '+(context.brand?'your brand colour.':'a neutral blue palette.')+' Your editable headline/photo stay in the wizard. Prompt and references are not used.':'Enter a show title or headline in the wizard and choose a style. No image model is connected.';}
    else if(hint)hint.hidden=true;`);
 replace("    $('#aidGo').disabled = AID.busy || !src;","    $('#aidGo').disabled = AID.busy || (!src && (!local || !coverReady(context)));");
 replace("    $('#aidGo').querySelector('span').textContent = AID.busy ? 'Designing…' : pick ? `Generate another ${AID_TARGETS[t].label.toLowerCase()}` : `Generate ${AID_TARGETS[t].label.toLowerCase()}`;","    $('#aidGo').querySelector('span').textContent = local ? (AID.busy ? 'Creating…' : 'Create static cover background') : AID.busy ? 'Designing…' : pick ? `Generate another ${AID_TARGETS[t].label.toLowerCase()}` : `Generate ${AID_TARGETS[t].label.toLowerCase()}`;");
 replace("  function openDesigner({ target, targets, onUse, title, kind, keys } = {}) {","  function openDesigner({ target, targets, onUse, title, kind, keys, staticWizardCover=false } = {}) {\n    coverEpoch++; wizardCover=staticWizardCover===true;");
 replace("  $('#aidPrompt').addEventListener('input', () => { AID.prompt[AID.target] = $('#aidPrompt').value; });","  $('#aidDlg').addEventListener('close',()=>{coverEpoch++;});\n  $('#aidBrand').addEventListener('change',()=>{if(localCover(AID.target))aidRender();});\n  $('#aidPrompt').addEventListener('input', () => { AID.prompt[AID.target] = $('#aidPrompt').value; });");
 replace("  $('#aidGo').addEventListener('click', async () => {\n    const t = AID.target;",`  $('#aidGo').addEventListener('click', async () => {
    const t = AID.target;
    if(localCover(t)){
      const c=coverContext();if(!coverReady(c))return;
      AID.busy=true;aidRender();
      try{
        const svg=staticCoverBackground({style:c.style,accent:c.accent});
        const data=await fitImage(await rasterizeSvg(svg,1280,720));
        if(!data.startsWith('data:image/jpeg;base64,')||data.length>=850000)throw Error('Static cover background exceeds the image budget.');
        checkCover(c);coverReceipts.set(data,c);AID.results[t]=[data,...AID.results[t]].slice(0,6);AID.pick[t]=data;
        for(const key of coverReceipts.keys())if(!AID.results.cover.includes(key)&&AID.pick.cover!==key)coverReceipts.delete(key);
      }catch(e){toast(e.message||'Static cover unavailable.',{err:true});}finally{AID.busy=false;aidRender();}
      return;
    }`);
 replace("    try { await AID.onUse(t, d); $('#aidDlg').close(); toast(`${AID_TARGETS[t].label} applied.`); }",`    try {
      const c=t==='cover'?coverReceipts.get(d):null;
      if(c)checkCover(c);
      await AID.onUse(t, d, c?()=>checkCover(c):undefined);
      $('#aidDlg').close(); toast(\`\${AID_TARGETS[t].label} applied.\`);
    }`);
 replace("  async function wizApply(t, data) {\n    if (t === 'cover') { wiz.upload = null; wiz.aiBg = await loadImg(data); drawThumb(); thumbState(); return; }","  async function wizApply(t, data, verify) {\n    if (t === 'cover') { const image=await loadImg(data); verify?.(); wiz.upload = null; wiz.aiBg = image; drawThumb(); thumbState(); return; }");
 replace("    target, targets: ['cover', 'logo', 'overlay'], onUse: wizApply,","    target, targets: ['cover', 'logo', 'overlay'], onUse: wizApply, staticWizardCover:true,");
 replace("  $('#wThumbAiBtn')?.addEventListener('click', () => wizDesigner('cover'));","  const coverOpenButton=$('#wThumbAiBtn');\n  if(coverOpenButton?.lastChild?.nodeType===Node.TEXT_NODE)coverOpenButton.lastChild.textContent='Design cover';\n  coverOpenButton?.addEventListener('click', () => wizDesigner('cover'));");
 return s;}
module.exports={derive};
