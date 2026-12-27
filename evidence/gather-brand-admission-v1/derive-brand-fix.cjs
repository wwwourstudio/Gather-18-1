const crypto=require('node:crypto');
function deriveBrandFix(source){
 if(crypto.createHash('sha256').update(source).digest('hex')!=='c3688526de54c446f1b2093171ad62867fd53956d083be1b0b6b8d7c45c7e65a')throw Error('Exact base changed');
 const replace=(a,b)=>{if(source.split(a).length!==2)throw Error('Exact source seam changed');source=source.replace(a,b)};
 replace("  if (!a && id.startsWith('local-brand-')) {\n    const data = store.get('brandImgs', {})[id.slice(12)];\n    if (data) {","  if (id.startsWith('local-brand-')) {\n    const data = store.get('brandImgs', {})[id.slice(12)];\n    if (data && (!a || a.data !== data)) {");
 const start=source.indexOf('async function brandDataUrl('),end=source.indexOf('function clearBrandImage(',start);if(start<0||end<0)throw Error('source seam missing');
 replace(source.slice(start,end),`let brandAccountEpoch = 0;
window.addEventListener('gather:user-change', () => { brandAccountEpoch++; });
const brandApplyEpoch = new Map();
function captureBrandScope() {
  return { studio: S.studio, id: S.id, tok: S.tok, accountId: acct.user?.id || '', accountToken: acct.token, accountEpoch: brandAccountEpoch, priorBrand: { ...S.state.brand }, priorImages: { ...savedBrandImgs() } };
}
function brandScopeCurrent(scope) {
  return scope.studio === S.studio && scope.id === S.id && scope.tok === S.tok && scope.accountId === (acct.user?.id || '') && scope.accountToken === acct.token && scope.accountEpoch === brandAccountEpoch && canProduce();
}
async function brandDataUrl(kind, data, scope = captureBrandScope()) {
  if (!['bgImage', 'overlay', 'logo'].includes(kind) || !brandScopeCurrent(scope)) throw new Error('The studio or account changed. Reopen the brand editor and try again.');
  const priorAsset = scope.priorBrand[kind], priorData = scope.priorImages[kind];
  if (S.state.brand?.[kind] !== priorAsset || savedBrandImgs()[kind] !== priorData) throw new Error('The brand image changed. Reopen the editor and try again.');
  const epoch = (brandApplyEpoch.get(kind) || 0) + 1;
  brandApplyEpoch.set(kind, epoch);
  const current = () => brandScopeCurrent(scope) && brandApplyEpoch.get(kind) === epoch && S.state.brand?.[kind] === priorAsset && savedBrandImgs()[kind] === priorData;
  const verifyCurrent = () => { if (!current()) throw new Error('The studio, account or brand image changed. Reopen the editor and try again.'); };
  // Never replace the currently referenced image surface until the new image is decoded.
  let id;
  if (scope.studio) {
    const result = await api('assetPut', { studio: scope.studio, id: scope.id, tok: scope.tok, data });
    verifyCurrent();
    id = result.id;
  } else {
    id = 'local-' + uid();
  }
  if (!id || !(await setAssetData(id, data))) throw new Error('The image could not be loaded. Your previous brand image was kept.');
  verifyCurrent();
  setStage({ brand: { [kind]: id } });
  // This is the browser preference, not a durable acknowledgement of the separate stage message.
  try { rawSet('brandImgs', { ...savedBrandImgs(), [kind]: data }); } catch {}
}
async function brandImage(kind, file) {
  const scope = captureBrandScope();
  try {
    const data = await compressImage(file);
    await brandDataUrl(kind, data, scope);
    toast({ bgImage: 'Background image set.', overlay: 'Overlay added.', logo: 'Logo added.' }[kind]);
  } catch (err) { toast(err.message, { err: true }); }
}
`);
 replace("  openDesigner({ target, targets: ['backdrop', 'logo', 'overlay'], onUse: (t, data) => brandDataUrl(LOOK_KIND[t], data) });","  const scope = captureBrandScope();\n  openDesigner({ target, targets: ['backdrop', 'logo', 'overlay'], onUse: (t, data) => brandDataUrl(LOOK_KIND[t], data, scope) });");
 replace("    openDesigner({ target, targets: ['cover', 'backdrop', 'logo', 'overlay'], onUse: (k, data) => {","    const scope = captureBrandScope();\n    openDesigner({ target, targets: ['cover', 'backdrop', 'logo', 'overlay'], onUse: (k, data) => {");
 replace("      return brandDataUrl(LOOK_KIND[k], data);","      return brandDataUrl(LOOK_KIND[k], data, scope);");
 return source;
}
module.exports={deriveBrandFix};
