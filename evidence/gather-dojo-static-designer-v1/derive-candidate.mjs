// Derives a local-only candidate from an exact pinned Gather designer module.
// This source is not installed into Gather/public. No production capability flags changed.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const pin='1740bc9c8b24e7b2c46e679878b85333fd13887d';
export function deriveCandidate(root){
 const bytes=readFileSync(join(root,'public/designer.js'));
 if(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')!==pin)throw Error('Pinned designer source changed');
 let s=bytes.toString('utf8');
 function replace(a,b){if(s.split(a).length!==2)throw Error('Expected exact single source seam');s=s.replace(a,b);}
 replace("  function aiImageSource() { return null; }",`
  // Explicit local synthetic operator fixture only. No app build or remote auth promotion.
  const staticFixture = app.dojoStaticFixture || null;
  let fixtureEpoch = 0;
  const staticReceipts = new Map();
  const staticTarget = t => !!staticFixture && ['overlay','backdrop'].includes(t);
  const currentContext = () => JSON.stringify(staticFixture?.context?.() || null);
  const draftKey = t => JSON.stringify([t,AID.prompt[t] ?? aidPromptFor(t),AID.style[t],$('#aidBrand').checked,AID.refs.length]);
  const receiptKey = (t,d) => t + ':' + d;
  const scopedNow = (t,epoch,context,brief) => AID.target===t && fixtureEpoch===epoch && $('#aidDlg').open && currentContext()===context && draftKey(t)===brief;
  const sha256 = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))].map(x=>x.toString(16).padStart(2,'0')).join('');
  async function verifyLocal(r, t, status) {
    if (!r || r.status!==status || r.target!==t || r.siteId!=='gather-offline' || r.speaker!=='Dojo' ||
      r.syntheticOnly!==true || r.productionAuthorized!==false || r.width!==1280 || r.height!==720 ||
      typeof r.speakerId!=='string' || typeof r.previewId!=='string' ||
      !/^[0-9a-f]{64}$/.test(r.assetHash||'') || !/^[0-9a-f]{64}$/.test(r.approvalDigest||'') ||
      !/^[0-9a-f]{64}$/.test(r.checkedSummaryHash||'') || typeof r.svg!=='string' || r.svg.length>32768 ||
      (await sha256(r.svg))!==r.assetHash) throw Error('Unverified local Dojo asset.');
    const doc=new DOMParser().parseFromString(r.svg,'image/svg+xml');
    if (doc.querySelector('parsererror,script,foreignObject,image,use,iframe') ||
      [...doc.querySelectorAll('*')].some(n=>[...n.attributes].some(a=>/^on/i.test(a.name)||(/https?:\\/\\//i.test(a.value)&&a.name!=='xmlns')))) throw Error('Unsupported local SVG.');
    return r;
  }
  async function staticData(r) {
    const png=await rasterizeSvg(r.svg,1280,720);
    const im=await loadImg(png),c=document.createElement('canvas');c.width=1280;c.height=720;
    c.getContext('2d').drawImage(im,0,0,1280,720);
    // Already safe transparent margins, so don't cut or blur the independently checked render.
    const data=fitCanvas(c,r.target==='overlay');
    if(data.length>=850000||!data.startsWith(r.target==='overlay'?'data:image/webp;base64,':'data:image/jpeg;base64,'))throw Error('Static asset format or budget invalid.');
    return data;
  }
  function aiImageSource() { return null; }`);
 replace("    $('#aidWho').textContent = src ? src.label : 'Dojo unavailable';",`
    const local=staticTarget(t);
    $('#aidWho').textContent = local ? 'Dojo local static fixture' : src ? src.label : 'Dojo unavailable';
    if(local){
      let brief=$('#aidStaticBrief');
      if(!brief){brief=document.createElement('p');brief.id='aidStaticBrief';brief.className='hint';$('#aidGo').before(brief);}
      brief.hidden=false;brief.textContent='Checked synthetic Field Notes brief · static illustration only. Manual prompt/style stay unchanged and are not sent to the fixture.';
    } else if($('#aidStaticBrief')) $('#aidStaticBrief').hidden=true;`);
 replace("    $('#aidGo').disabled = AID.busy || !src;","    $('#aidGo').disabled = AID.busy || (!src && !local);");
 replace("    $('#aidGo').querySelector('span').textContent = AID.busy ? 'Designing…' : pick ? `Generate another ${AID_TARGETS[t].label.toLowerCase()}` : `Generate ${AID_TARGETS[t].label.toLowerCase()}`;","    $('#aidGo').querySelector('span').textContent = local ? (AID.busy ? 'Checking…' : 'Preview checked static '+AID_TARGETS[t].label.toLowerCase()) : AID.busy ? 'Designing…' : pick ? `Generate another ${AID_TARGETS[t].label.toLowerCase()}` : `Generate ${AID_TARGETS[t].label.toLowerCase()}`;");
 replace("      b.onclick = () => { AID.target = k; aidRender(); };","      b.onclick = () => { if(AID.target!==k) fixtureEpoch++; AID.target = k; aidRender(); };");
 replace("    AID.targets = targets || AID.targets;","    fixtureEpoch++;\n    AID.targets = targets || AID.targets;");
 replace("  $('#aidGo').addEventListener('click', async () => {\n    const t = AID.target;",`
  $('#aidDlg').addEventListener('close',()=>{fixtureEpoch++;});
  $('#aidGo').addEventListener('click', async () => {
    const t = AID.target;
    if(staticTarget(t)){
      const epoch=fixtureEpoch,context=currentContext(),brief=draftKey(t);
      AID.busy=true;aidRender();
      try{
        const r=await verifyLocal(await staticFixture.preview({target:t,context:JSON.parse(context)}),t,'preview');
        const data=await staticData(r);
        if(!scopedNow(t,epoch,context,brief))throw Error('Designer context changed. Preview again.');
        staticReceipts.set(receiptKey(t,data),{r,epoch,context,brief});
        AID.results[t]=[data,...AID.results[t]].slice(0,6);AID.pick[t]=data;
      }catch(e){toast(e.message || 'Dojo static preview unavailable.',{err:true});}
      finally{AID.busy=false;aidRender();}
      return;
    }`);
 replace("    try { await AID.onUse(t, d); $('#aidDlg').close(); toast(`${AID_TARGETS[t].label} applied.`); }",`
    try {
      const local=staticReceipts.get(receiptKey(t,d));
      if(local){
        const {r,epoch,context,brief}=local;
        if(!scopedNow(t,epoch,context,brief))throw Error('Designer context changed. Preview again.');
        const approved=await verifyLocal(await staticFixture.approve({target:t,context:JSON.parse(context),previewId:r.previewId,approvalDigest:r.approvalDigest,approved:true}),t,'approved-local-candidate');
        if(approved.assetHash!==r.assetHash||approved.speakerId!==r.speakerId||approved.previewId!==r.previewId||approved.approvalDigest!==r.approvalDigest||approved.checkedSummaryHash!==r.checkedSummaryHash||!scopedNow(t,epoch,context,brief))throw Error('Local preview changed. Preview again.');
      }
      await AID.onUse(t,d); $('#aidDlg').close(); toast(\`\${AID_TARGETS[t].label} applied.\`);
    }`.replace(/\\\`/g,'\`'));
 return s;
}
