import { busy, replaceKids } from './ui.js';
import { formatShowMetadata } from './dojo-show-metadata.js';
import { staticCoverBackground, COVER_STYLES } from './static-cover.js';
import { staticBrandSvg, LOGO_STYLES, OVERLAY_STYLES } from './static-brand.js';
import { googleConfigured, setYouTubeThumbnail } from './google.js';

// AI designer: one window for covers, backdrops, logos and overlays, and the broadcast dialog's targets.
// Created by app.js through createDesigner(app): `app` carries the studio state and helpers this part uses.
export function createDesigner(app) {
  const {
    $, $$, store, autoTitle, S, myId, normalizeHex, hexLuminance, toast, newCode, copy, cssId, setStage,
    stageFont, hexA, setAssetData, compressImage, AI_NAME, acct, acctApi, rawSet, pushSettings,
    needAccountThen, savedBrandImgs, buildBgSvg, fmtLocal, renderUpcoming, downloadIcs, wiz, tc, tg, wErr,
    wWhen, parseHashtags, syncWizAiBar, renderKitVisualPreviews, rasterizeSvg, buildLogoSvg, buildOverlaySvg,
    openWizard, renderWizard, openEnter
  } = app;
  // ---------------------------------------------------------------- AI designer: one window for covers, backdrops, logos and overlays
  // Prompt, style, up to three reference images (screenshots, mock-ups, photos: drag, paste or browse), a big preview,
  // history and "Use this". Gemini's image model by default: the server's built-in Google key when there is one (Google
  // AI Studio provides it), else the host's own key; ChatGPT and Grok keys work too. The broadcast dialog and the Look tab
  // both open it, each with its own targets and its own way of using the result.
  const AI_IMG_PROVS = ['gemini', 'openai', 'grok'];
  const AID_TARGETS = {
    cover: { label: 'Cover', purpose: 'thumb', ar: '16 / 9' },
    backdrop: { label: 'Backdrop', purpose: 'backdrop', ar: '16 / 9' },
    logo: { label: 'Logo', purpose: 'logo', ar: '1 / 1' },
    overlay: { label: 'Overlay', purpose: 'overlay', ar: '16 / 9' },
  };
  const AID_STYLES = {
    cover: ['Cinematic studio', 'Neon night', 'Clean minimal', 'Bold gradient', 'Retro VHS', 'Natural daylight'],
    backdrop: ['Cozy studio', 'Neon city night', 'Soft gradient', 'Retro arcade', 'Lush greenery', 'Deep space'],
    logo: LOGO_STYLES,
    overlay: OVERLAY_STYLES,
  };
  const AID = {
    target: 'cover', targets: ['cover', 'logo', 'overlay'], onUse: null, title: () => '', kind: () => 'live show',
    refs: [], prompt: {}, style: { cover: 'Cinematic studio', backdrop: 'Cozy studio', logo: 'Monogram', overlay: 'Corner accents' },
    results: { cover: [], backdrop: [], logo: [], overlay: [] }, pick: { cover: null, backdrop: null, logo: null, overlay: null }, busy: false,
  };
  let coverEpoch=0, wizardCover=false;
  const coverReceipts=new Map(), brandReceipts=new Map();
  const localBrand=t=>t==='logo'||t==='overlay';
  function brandContext(t){return {epoch:coverEpoch,target:t,wizard:wizardCover,owner:acct?.user?.id||'',studio:S.studio,id:S.id,title:AID.title()||S.name||'Gather',style:AID.style[t],accent:$('#aidBrand').checked?normalizeHex(S.state.brand.color):'#5c91c4',prior:S.state.brand?.[t],saved:savedBrandImgs()[t],draft:wizardCover?wiz[t+'Data']:undefined};}
  const brandReady=c=>AID_STYLES[c.target]?.includes(c.style)&&/^#[0-9a-f]{6}$/i.test(c.accent||'');
  const sameBrand=c=>$('#aidDlg').open&&AID.target===c.target&&(!c.wizard||$('#wizDlg').open)&&Object.entries(brandContext(c.target)).every(([k,v])=>v===c[k]);
  const checkBrand=c=>{if(!sameBrand(c))throw Error('Studio, account, style or brand draft changed. Create a new static preview.');};
  window.addEventListener('gather:user-change',()=>{coverEpoch++;});
  const localCover=t=>wizardCover&&t==='cover';
  function coverContext(){return {epoch:coverEpoch,owner:acct?.user?.id||'',studio:S.studio,id:S.id,headline:$('#wHeadline').value,title:$('#wTitle').value,style:AID.style.cover,brand:$('#aidBrand').checked,accent:$('#aidBrand').checked?normalizeHex(S.state.brand.color):'#5c91c4',prompt:AID.prompt.cover??aidPromptFor('cover'),refs:AID.refs.length,upload:wiz.upload,aiBg:wiz.aiBg,photo:wiz.photo};}
  const coverReady=c=>!!(c.headline||c.title).trim()&&COVER_STYLES.includes(c.style)&&/^#[0-9a-f]{6}$/i.test(c.accent||'');
  const sameCover=c=>$('#aidDlg').open&&localCover(AID.target)&&Object.entries(coverContext()).every(([k,v])=>v===c[k]);
  const checkCover=c=>{if(!sameCover(c))throw new Error('Cover draft or account changed. Create a new static preview.');};
  function aiImageSource() { return null; }
  const imgToDataUrl = (src, max = 768) => new Promise((resolve) => {
    const go = (im) => { const w0 = im.naturalWidth || im.width, h0 = im.naturalHeight || im.height, k = Math.min(1, max / Math.max(w0, h0)); const c = document.createElement('canvas'); c.width = Math.round(w0 * k); c.height = Math.round(h0 * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); resolve(c.toDataURL('image/jpeg', 0.84)); };
    if (typeof src === 'string') loadImg(src).then(go).catch(() => resolve('')); else go(src);
  });
  // AI images come back as big PNGs; the studio's asset store takes about 900 KB. Opaque art becomes JPEG, see-through
  // art (overlays) WebP, stepping quality down until it fits.
  function fitCanvas(c, alpha) {
    for (const q of [0.9, 0.82, 0.72, 0.6, 0.5]) { const d = c.toDataURL(alpha ? 'image/webp' : 'image/jpeg', q); if (d.length < 850_000) return d; }
    return c.toDataURL(alpha ? 'image/webp' : 'image/jpeg', 0.4);
  }
  async function fitImage(data, w = 1280, h = 720) {
    const im = await loadImg(data), c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(im, 0, 0, w, h); return fitCanvas(c, false);
  }
  // An overlay must let the video through: keep the art in a band around the edges and cut a soft hole in the middle.
  async function cutOverlay(data) {
    const im = await loadImg(data), W = 1280, H = 720, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g2 = c.getContext('2d'); g2.drawImage(im, 0, 0, W, H);
    g2.globalCompositeOperation = 'destination-out';
    const x = W * 0.075, y = H * 0.1, w = W - x * 2, h = H - y * 2, r = 22, f = 26;
    g2.filter = `blur(${f / 2}px)`; g2.fillStyle = '#000'; g2.beginPath(); g2.roundRect(x, y, w, h, r); g2.fill();
    g2.filter = 'none'; g2.beginPath(); g2.roundRect(x + f / 2, y + f / 2, w - f, h - f, r); g2.fill();
    return fitCanvas(c, true);
  }
  async function squareLogo(data) {
    const im = await loadImg(data), c = document.createElement('canvas'); c.width = c.height = 512;
    const sq = Math.min(im.naturalWidth, im.naturalHeight);
    c.getContext('2d').drawImage(im, (im.naturalWidth - sq) / 2, (im.naturalHeight - sq) / 2, sq, sq, 0, 0, 512, 512);
    return c.toDataURL('image/png');
  }
  /** The image engine everything uses: returns a ready-to-use data URL for the target. */
  async function designImage(t, prompt, refs = []) {
    const src = aiImageSource();
    if (!src) throw new Error('Dojo visual generation is not connected yet. Use a manual template or upload.');
    const finalPrompt = t === 'logo' ? `${prompt}. Strict 1:1 square icon/emblem layout, centered composition with balanced padding, crisp vector-style edges.` : prompt;
    const res = await fetch('/api/ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'image', provider: src.provider, apiKey: src.apiKey, prompt: finalPrompt, purpose: AID_TARGETS[t].purpose, ...(refs.length ? { refs } : {}) }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.data) throw new Error(j.error || 'The image request failed. Try again.');
    return t === 'overlay' ? cutOverlay(j.data) : t === 'logo' ? squareLogo(j.data) : fitImage(j.data);
  }
  /** No key and no built-in one: the drawn templates, so a click never dead-ends. */
  async function templateImage(t) {
    const col = S.state.brand.color, title = AID.title() || S.name || 'Live';
    if (t === 'logo') return rasterizeSvg(buildLogoSvg(col, title), 512, 512);
    if (t === 'overlay') return rasterizeSvg(buildOverlaySvg(col, S.state.streamType || wiz.streamType || 'live', title), 1280, 720);
    return rasterizeSvg(buildBgSvg(col, AID.prompt[t] || title), 1280, 720);
  }
  const aidPromptFor = (t) => AID.prompt[t] ?? `${{ cover: 'Cover art', backdrop: 'A studio backdrop', logo: 'A 1:1 square emblem logo', overlay: 'A stage frame' }[t]} for “${AID.title() || 'my show'}”, a ${AID.kind()}`;
  function aidRender() {
    const t = AID.target, src = aiImageSource();
    replaceKids($('#aidTarget'), ...AID.targets.map((k) => {
      const b = document.createElement('button'); b.type = 'button'; b.role = 'tab'; b.textContent = AID_TARGETS[k].label;
      b.classList.toggle('on', k === t); b.setAttribute('aria-selected', String(k === t));
      b.disabled=AID.busy; b.onclick = () => { if(AID.target!==k)coverEpoch++; AID.target = k; aidRender(); };
      return b;
    }));
    if (document.activeElement !== $('#aidPrompt')) $('#aidPrompt').value = aidPromptFor(t);
    $('#aidPrompt').placeholder = `Describe the ${AID_TARGETS[t].label.toLowerCase()} you want`;
    replaceKids($('#aidChips'), ...AID_STYLES[t].map((st) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'wiz-ai-chip' + (AID.style[t] === st ? ' on' : ''); b.textContent = st;
      b.disabled=AID.busy; b.setAttribute('aria-pressed', String(AID.style[t] === st)); b.onclick = () => { AID.style[t] = AID.style[t] === st ? '' : st; aidRender(); };
      return b;
    }));
    // references
    const tiles = AID.refs.map((r, i) => {
      const d = document.createElement('div'); d.className = 'aid-ref';
      const im = document.createElement('img'); im.src = r; im.alt = `Reference ${i + 1}`;
      const x = document.createElement('button'); x.type = 'button'; x.className = 'aid-ref-x'; x.setAttribute('aria-label', `Remove reference ${i + 1}`); x.textContent = '×';
      x.onclick = () => { AID.refs.splice(i, 1); aidRender(); };
      d.append(im, x); return d;
    });
    if (AID.refs.length < 3) {
      const add = document.createElement('button'); add.type = 'button'; add.className = 'aid-ref-add';
      add.innerHTML = '<svg class="i sm" aria-hidden="true"><use href="/icons.svg#i-upload"/></svg><span>Add image</span><small>drop · paste · browse</small>';
      add.onclick = () => $('#aidFile').click(); tiles.push(add);
    }
    replaceKids($('#aidRefs'), ...tiles);
    const mine = savedBrandImgs().logo || wiz.logoData;
    $('#aidUseLogo').hidden = !mine || AID.refs.length >= 3;
    // preview + history
    const pick = AID.pick[t];
    $('#aidPreview').style.aspectRatio = AID_TARGETS[t].ar;
    $('#aidPreview').dataset.t = t;
    $('#aidImg').hidden = !pick; if (pick) $('#aidImg').src = pick;
    $('#aidEmpty').hidden = !!pick || AID.busy;
    $('#aidBusy').hidden = !AID.busy;
    const hist = AID.results[t];
    $('#aidHistory').hidden = !hist.length;
    replaceKids($('#aidHistory'), ...hist.map((d, i) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'aid-hist' + (d === pick ? ' on' : ''); b.style.aspectRatio = AID_TARGETS[t].ar;
      b.disabled=AID.busy; b.setAttribute('aria-label', `Result ${i + 1}`); b.innerHTML = `<img alt="" src="${d}">`; b.onclick = () => { AID.pick[t] = d; aidRender(); };
      return b;
    }));
    const brand=localBrand(t), local=localCover(t)||brand, context=brand?brandContext(t):local?coverContext():null, ready=brand?brandReady(context):local&&coverReady(context);
    $('#aidPrompt').disabled=brand; $('#aidRefs').closest('.aid-refs-wrap').hidden=brand;
    $('#aidPrompt').closest('label').hidden=brand; $('#aidBrand').disabled=AID.busy;
    $('#aidH').textContent=brand?'Static designer':'AI designer';
    $('#aidEmpty b').textContent=local?'Choose a style and preview.':'Preview a manual template.';
    $('#aidEmpty span').textContent=local?'Local deterministic artwork. No image model or reference processing.':'Dojo is unavailable. Manual templates do not follow references.';
    $('#aidDlg .aid-foot .hint').textContent=brand?'Choose a style, preview, then use the selected artwork.':'Choose a style or manual template, preview, then apply. Reference images are not used by local templates.';
    $('#aidWho').textContent = local ? 'Dojo unavailable · Local static designer' : src ? src.label : 'Dojo unavailable';
    let hint=$('#aidLocalCoverHint');
    if(local){if(!hint){hint=document.createElement('p');hint.id='aidLocalCoverHint';hint.className='hint';$('#aidGo').before(hint);}hint.hidden=false;hint.textContent=brand?(ready?'Creates an original '+t+' using the selected style and colour. '+(t==='overlay'?'The centre stays transparent for the camera. ':'')+'Prompt and references are not used; apply explicitly.':'Choose a static '+t+' style and valid colour.'):coverReady(context)?'Creates an original static background using the selected style and '+(context.brand?'your brand colour.':'a neutral blue palette.')+' Your editable headline/photo stay in the wizard. Prompt and references are not used.':'Enter a show title or headline in the wizard and choose a style. No image model is connected.';}
    else if(hint)hint.hidden=true;
    $('#aidWho').classList.toggle('warn', !src);
    $('#aidGo').disabled = AID.busy || (!src && (!local || !ready));
    $('#aidGo').querySelector('span').textContent = local ? (AID.busy ? 'Working…' : brand?'Create static '+t:'Create static cover background') : AID.busy ? 'Designing…' : pick ? `Generate another ${AID_TARGETS[t].label.toLowerCase()}` : `Generate ${AID_TARGETS[t].label.toLowerCase()}`;
    $('#aidTemplate').hidden = !!src || brand; $('#aidTemplate').textContent='Use a quick manual template';
    $('#aidUse').disabled = !pick || AID.busy || (brand&&(!brandReceipts.has(pick)||!sameBrand(brandReceipts.get(pick))));
    $('#aidUse').textContent = `Use this ${AID_TARGETS[t].label.toLowerCase()}`;
  }
  function openDesigner({ target, targets, onUse, title, kind, keys, staticWizardCover=false } = {}) {
    coverEpoch++; wizardCover=staticWizardCover===true;
    for(const k of ['logo','overlay']){AID.pick[k]=null;AID.results[k]=[];}brandReceipts.clear();
    AID.targets = targets || AID.targets; AID.target = target && AID.targets.includes(target) ? target : AID.targets[0];
    AID.onUse = onUse || null; AID.title = title || (() => S.state.title || ''); AID.kind = kind || (() => ({ live: 'live talk show', shopping: 'live shopping show', gamer: 'gaming stream' }[S.state.streamType] || 'live show'));
    aidKeys(!!keys || false);
    aidRender();
    if (!$('#aidDlg').open) $('#aidDlg').showModal();
    setTimeout(() => (localBrand(AID.target)?$('#aidGo'):$('#aidPrompt')).focus(), 60);
  }
  function aidKeys() {
    $('#aidKeyBar').hidden = true;
    $('#aidKeyBtn').hidden = true;
    $('#aidKeyBtn').setAttribute('aria-expanded', 'false');
    $('#aidKey').value = '';
  }
  async function aidAddFiles(files) {
    for (const f of [...files].filter((x) => x.type.startsWith('image/')).slice(0, 3 - AID.refs.length)) {
      const url = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => res(''); r.readAsDataURL(f); });
      const small = url ? await imgToDataUrl(url) : '';
      if (small) AID.refs.push(small);
    }
    aidRender();
  }
  $('#aidFile').addEventListener('change', (e) => { aidAddFiles(e.target.files); e.target.value = ''; });
  $('#aidRefs').addEventListener('dragover', (e) => { e.preventDefault(); $('#aidRefs').classList.add('over'); });
  $('#aidRefs').addEventListener('dragleave', () => $('#aidRefs').classList.remove('over'));
  $('#aidRefs').addEventListener('drop', (e) => { e.preventDefault(); $('#aidRefs').classList.remove('over'); aidAddFiles(e.dataTransfer.files); });
  $('#aidDlg').addEventListener('paste', (e) => { const fs = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/')); if (fs.length) { e.preventDefault(); if(localBrand(AID.target))return toast('Static logo and overlay do not use reference images.',{err:true}); aidAddFiles(fs); toast('Reference image added.'); } });
  $('#aidUseLogo').addEventListener('click', async () => { const d = savedBrandImgs().logo || wiz.logoData; if (d && AID.refs.length < 3) { AID.refs.push(await imgToDataUrl(d)); aidRender(); } });
  $('#aidDlg').addEventListener('close',()=>{coverEpoch++;});
  $('#aidBrand').addEventListener('change',()=>{if(localCover(AID.target)||localBrand(AID.target))aidRender();});
  $('#aidPrompt').addEventListener('input', () => { AID.prompt[AID.target] = $('#aidPrompt').value; });
  $('#aidPrompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $('#aidGo').click(); } });
  $('#aidKeyBtn').addEventListener('click', () => aidKeys($('#aidKeyBar').hidden));
  $('#aidGo').addEventListener('click', async () => {
    const t = AID.target;
    if(localBrand(t)){
      if(AID.busy)return; const c=brandContext(t);if(!brandReady(c))return;
      AID.busy=true;aidRender();
      try {
        const svg=staticBrandSvg(c), data=await rasterizeSvg(svg,t==='logo'?512:1280,t==='logo'?512:720);
        if(!data.startsWith('data:image/png;base64,')||data.length>=850000)throw Error('Static brand image exceeds the asset budget.');
        checkBrand(c);brandReceipts.set(data,c);AID.results[t]=[data,...AID.results[t]].slice(0,6);AID.pick[t]=data;
        for(const key of brandReceipts.keys())if(!AID.results.logo.includes(key)&&!AID.results.overlay.includes(key))brandReceipts.delete(key);
      }catch(e){toast(e.message||'Static brand preview could not be created.',{err:true});}finally{AID.busy=false;aidRender();}
      return;
    }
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
    }
    const prompt = [$('#aidPrompt').value.trim() || aidPromptFor(t), AID.style[t] ? `Style: ${AID.style[t]}` : '', $('#aidBrand').checked && S.state.brand.color ? `Accent colour ${S.state.brand.color}` : ''].filter(Boolean).join('. ');
    AID.busy = true; aidRender();
    try {
      const data = await designImage(t, prompt, AID.refs);
      AID.results[t] = [data, ...AID.results[t]].slice(0, 6); AID.pick[t] = data;
    } catch (err) { if (err.needKey) aidKeys(true); toast(err.message, { err: true }); }
    finally { AID.busy = false; aidRender(); }
  });
  $('#aidTemplate').addEventListener('click', async () => {
    const t = AID.target; if(localBrand(t))return $('#aidGo').click(); const data = await templateImage(t);
    AID.results[t] = [data, ...AID.results[t]].slice(0, 6); AID.pick[t] = data; aidRender();
  });
  $('#aidUse').addEventListener('click', async () => {
    const t = AID.target, d = AID.pick[t]; if (!d || !AID.onUse || AID.busy) return;
    AID.busy=true;busy($('#aidUse'));aidRender();
    try {
      const c=t==='cover'?coverReceipts.get(d):null; const b=localBrand(t)?brandReceipts.get(d):null;
      if(localBrand(t)&&!b)throw Error('Create a new static preview before applying.');
      if(c)checkCover(c);if(b)checkBrand(b);
      await AID.onUse(t, d, b?()=>checkBrand(b):c?()=>checkCover(c):undefined);
      $('#aidDlg').close(); toast(`${AID_TARGETS[t].label} applied.`);
    }
    catch (err) { toast(err.message, { err: true }); }
    finally { AID.busy=false;busy($('#aidUse'), false);aidRender(); }
  });

  // The broadcast dialog's targets and how it uses a result.
  async function wizApply(t, data, verify) {
    if (t === 'cover') { const image=await loadImg(data); verify?.(); wiz.upload = null; wiz.aiBg = image; drawThumb(); thumbState(); return; }
    await loadImg(data);verify?.();
    const imgs = {...savedBrandImgs()};
    imgs[t]=data; rawSet('brandImgs', imgs);
    if(savedBrandImgs()[t]!==data)throw Error('The draft image could not be saved. Your previous selection was kept.');
    wiz[t+'Data']=data;
    renderKitVisualPreviews();
  }
  const wizDesigner = (target, extra = {}) => openDesigner({
    target, targets: ['cover', 'logo', 'overlay'], onUse: wizApply, staticWizardCover:true,
    title: () => $('#wTitle')?.value.trim() || (S.name ? `${S.name}’s show` : ''), kind: () => ({ live: 'live talk show', shopping: 'live shopping show', gamer: 'gaming stream' }[wiz.streamType] || 'live show'), ...extra,
  });
  const coverOpenButton=$('#wThumbAiBtn');
  if(coverOpenButton?.lastChild?.nodeType===Node.TEXT_NODE)coverOpenButton.lastChild.textContent='Design cover';
  coverOpenButton?.addEventListener('click', () => wizDesigner('cover'));
  $('#wLogoAiBtn')?.setAttribute('aria-label','Design a static logo');
  $('#wOverlayAiBtn')?.setAttribute('aria-label','Design a static overlay');
  for(const id of ['#logoAiBtnLook','#overlayAiBtnLook']){const el=$(id);if(el?.lastChild?.nodeType===Node.TEXT_NODE)el.lastChild.textContent='Design locally';}
  $('#wLogoAiBtn')?.addEventListener('click', () => wizDesigner('logo'));
  $('#wOverlayAiBtn')?.addEventListener('click', () => wizDesigner('overlay'));

  // Optional review of the current draft: do not ask the user to enter the same metadata twice.
  // The formatter consumes literal fields only; it is not model inference or visual generation.
  function reviewWizKit() {
    const anchor = $('#wAiKitBtn')?.closest('.wiz-kit-review');
    if (!anchor) return;
    $('#dojo-local-show-interview')?.remove();
    const read = () => {
      const topic = $('#wTitle').value.trim(), facts = $('#wDesc').value.trim().split(/\r?\n/).filter(v => v.trim());
      const tags = $('#wTags').value.trim().split(/[,;\s]+/).filter(Boolean);
      const headline = $('#wHeadline').value.trim();
      return { format: wiz.streamType, titleMode:'literal', topic,
        descriptionMode:facts.length?'facts':'empty', facts,
        tagMode:tags.length?'literal':'none', tags,
        headlineMode:headline?'literal':'title', ...(headline?{headline}:{}) };
    };
    const before = JSON.stringify(read());
    let result = formatShowMetadata(read(), true);
    // A review must match the same six-tag normalization that actual launch uses.
    if (result.status==='metadata-preview' && JSON.stringify(result.preview.hashtags)!==JSON.stringify(parseHashtags($('#wTags').value))) result={status:'needs-input',message:'Use at most six unique tags with letters A–Z, numbers or underscores.'};
    const panel = document.createElement('section');
    panel.id = 'dojo-local-show-interview'; panel.className = 'wiz-block'; panel.setAttribute('aria-label','Review current show kit'); panel.tabIndex=-1;
    const el = (tag, value, cls) => { const x=document.createElement(tag);x.textContent=value;if(cls)x.className=cls;return x; };
    panel.append(el('h3','Review current kit'),el('p','Uses your existing fields and cover preview. No AI-generated text or image.','hint'));
    const status = el('p', result.status==='metadata-preview'?'Review the literal metadata below.':'Edit the existing fields to review: '+(result.message||'Invalid draft.'),'hint');
    status.setAttribute('role','status'); panel.append(status);
    if (result.status==='metadata-preview') panel.append(el('pre',`Title: ${result.preview.title}\nDescription: ${result.preview.description||'None'}\nTags: ${result.preview.hashtags.join(', ')||'None'}\nCover headline: ${result.preview.headline}`));
    const acts = el('div','','row');const use = el('button','Use reviewed details','btn sm'),close=el('button','Close','btn sm ghost');
    use.type=close.type='button'; use.disabled=result.status!=='metadata-preview'; acts.append(use,close);panel.append(acts);
    function finish(){panel.remove();$('#wAiKitBtn')?.focus();}
    close.addEventListener('click',finish);
    use.addEventListener('click',()=>{
      if (!panel.isConnected || !$('#wizDlg').open || JSON.stringify(read())!==before) {status.textContent='Draft changed. Close and review the latest fields.';use.disabled=true;return;}
      if (result.status!=='metadata-preview')return;
      const p=result.preview;
      $('#wTitle').value=p.title;$('#wDesc').value=p.description;$('#wTags').value=p.hashtags.join(', ');
      $('#wHeadline').value=p.headline;$('#wHeadline').dataset.touched='1';
      drawThumb();thumbState();syncWizAiBar();finish();toast('Reviewed local details applied.');
    });
    anchor.after(panel);panel.focus();panel.scrollIntoView({block:'nearest'});
  }
  $('#wAiKitBtn')?.addEventListener('click',reviewWizKit);
  $('#wizDlg')?.addEventListener('close', () => $('#dojo-local-show-interview')?.remove());
  $('#wLogoPick')?.addEventListener('click', () => $('#wLogoFile').click());
  $('#wLogoFile')?.addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    wiz.logoData = await compressImage(f); const imgs = savedBrandImgs(); imgs.logo = wiz.logoData; try { rawSet('brandImgs', imgs); } catch {}
    renderKitVisualPreviews(); toast('Brand logo uploaded.');
  });
  $('#wLogoClear')?.addEventListener('click', () => {
    wiz.logoData = ''; const imgs = savedBrandImgs(); delete imgs.logo; rawSet('brandImgs', imgs);
    renderKitVisualPreviews();
  });
  $('#wOverlayPick')?.addEventListener('click', () => $('#wOverlayFile').click());
  $('#wOverlayFile')?.addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    wiz.overlayData = await compressImage(f); const imgs = savedBrandImgs(); imgs.overlay = wiz.overlayData; try { rawSet('brandImgs', imgs); } catch {}
    renderKitVisualPreviews(); toast('Stage overlay uploaded.');
  });
  $('#wOverlayClear')?.addEventListener('click', () => {
    wiz.overlayData = ''; const imgs = savedBrandImgs(); delete imgs.overlay; rawSet('brandImgs', imgs);
    renderKitVisualPreviews();
  });

  $$('#wStyle button').forEach((b) => b.addEventListener('click', () => { wiz.style = b.dataset.ws; renderWizard(); drawThumb(); }));
  $('#wHeadline').oninput = drawThumb;
  $('#wTitle').addEventListener('input', () => { if (!$('#wHeadline').dataset.touched) $('#wHeadline').value = $('#wTitle').value; drawThumb(); renderKitVisualPreviews(); });
  $('#wHeadline').addEventListener('input', () => { $('#wHeadline').dataset.touched = '1'; });
  const loadImg = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  if ($('#wSnap') && !/^\/[sc]\//.test(location.pathname)) $('#wSnap').hidden = true;
  $('#wSnap').onclick = async () => {
    if (!/^\/[sc]\//.test(location.pathname) && !S.studio) return toast('Upload a photo here, or take a camera snapshot once inside the studio.');
    const v = $(`#card-${cssId(myId())} video`) || $('#previewVideo');
    if (!v?.videoWidth) return toast('Turn your camera on in the studio first, or upload a photo.', { err: true });
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0); wiz.photo = await loadImg(c.toDataURL('image/jpeg', .9)); wiz.upload = null; drawThumb(); thumbState();
  };
  $('#wPhotoPick').onclick = () => $('#wPhotoFile').click();
  $('#wPhotoFile').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) { wiz.photo = await loadImg(await compressImage(f)); wiz.upload = null; drawThumb(); thumbState(); } };
  $('#wUploadPick').onclick = () => $('#wUploadFile').click();
  $('#wUploadFile').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) { wiz.upload = await loadImg(await compressImage(f)); drawThumb(); thumbState(); } };
  $('#wUploadClear').onclick = () => { wiz.upload = null; drawThumb(); thumbState(); };
  /** The thumbnail card shows whether it's your own upload (used exactly as is) or one made here. */
  function thumbState() {
    const up = !!wiz.upload;
    $('#wThumbBadge').hidden = !up; $('#wUploadClear').hidden = !up;
    $('#wThumbMake').classList.toggle('dim', up);
  }
  const thumbBlob = () => new Promise((res) => tc.toBlob((b) => res(b), 'image/jpeg', 0.9));
  $('#wThumbDl').onclick = async () => {
    const b = await thumbBlob(); const a = document.createElement('a'); a.href = URL.createObjectURL(b);
    a.download = (($('#wTitle')?.value || 'thumbnail').trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'thumbnail') + '.jpg'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Thumbnail saved. Upload it on Twitch, Kick or anywhere else.');
  };
  $('#wThumbYt').onclick = async () => {
    if (!googleConfigured()) return toast('YouTube isn’t set up on this site yet. Download the thumbnail and add it in YouTube Studio.', { err: true });
    const btn = $('#wThumbYt'); busy(btn);
    try { const t = await setYouTubeThumbnail(await thumbBlob()); toast(`Thumbnail set on YouTube for “${t}”.`); }
    catch (e) { toast(e.message || 'YouTube didn’t take the thumbnail.', { err: true, ms: 7000 }); }
    finally { busy(btn, false); }
  };
  function cover(gx, img, x, y, w, h) {
    const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    if (!iw || !ih) return;
    const k = Math.max(w / iw, h / ih), dw = iw * k, dh = ih * k;
    gx.save(); gx.beginPath(); gx.rect(x, y, w, h); gx.clip(); gx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh); gx.restore();
  }
  function drawThumb() {
    const Wt = 1280, Ht = 720, accent = S.state.brand.color || '#3b82f6', F = stageFont();
    tg.clearRect(0, 0, Wt, Ht);
    if (wiz.upload) { cover(tg, wiz.upload, 0, 0, Wt, Ht); return; }
    if (wiz.aiBg) cover(tg, wiz.aiBg, 0, 0, Wt, Ht);
    else { const gr = tg.createLinearGradient(0, 0, Wt, Ht); gr.addColorStop(0, '#090c14'); gr.addColorStop(.55, hexA(accent, .28)); gr.addColorStop(1, hexA(accent, .62)); tg.fillStyle = gr; tg.fillRect(0, 0, Wt, Ht); }
    const head = ($('#wHeadline').value || $('#wTitle').value || 'Your stream title').trim();
    const st = wiz.style;
    if (wiz.photo) {
      if (st === 'split') cover(tg, wiz.photo, Wt * .5, 0, Wt * .5, Ht);
      else if (st === 'center') { tg.save(); tg.globalAlpha = .35; cover(tg, wiz.photo, 0, 0, Wt, Ht); tg.restore(); }
      else { cover(tg, wiz.photo, Wt * .48, 0, Wt * .52, Ht); const fade = tg.createLinearGradient(Wt * .48, 0, Wt * .62, 0); fade.addColorStop(0, 'rgba(8,12,24,1)'); fade.addColorStop(1, 'rgba(8,12,24,0)'); tg.fillStyle = fade; tg.fillRect(Wt * .48, 0, Wt * .14, Ht); }
    }
    if (st !== 'center') { const sh = tg.createLinearGradient(0, 0, Wt * .62, 0); sh.addColorStop(0, 'rgba(7,12,26,.82)'); sh.addColorStop(1, 'rgba(7,12,26,0)'); tg.fillStyle = sh; tg.fillRect(0, 0, Wt * .62, Ht); }
    // Measure actual canvas glyphs. Keep headline and accent out of the right-hand photo
    // zone; an opaque backing guarantees contrast even with arbitrary user photographs.
    const center = st === 'center', left = center ? 100 : 64, right = center ? Wt - 100 : 582;
    const maxW = right - left - 40, maxH = 456;
    const title = head.toUpperCase() || 'YOUR STREAM TITLE';
    const glyphs = text => typeof Intl.Segmenter === 'function'
      ? Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text), x => x.segment)
      : Array.from(text);
    const wrap = (text,splitLong=false) => {
      const lines=[]; let cur='';
      for(const word of text.split(/\s+/)) {
        const next=cur?cur+' '+word:word;
        if(tg.measureText(next).width<=maxW){cur=next;continue;}
        if(cur){lines.push(cur);cur='';}
        if(!splitLong){cur=word;continue;}
        for(const g of glyphs(word)){
          if(cur&&tg.measureText(cur+g).width>maxW){lines.push(cur);cur=g;}
          else cur+=g;
        }
      }
      if(cur)lines.push(cur);
      return lines;
    };
    let size= center?92:84, lines=[], measures=[], lineHeight=0, block=0;
    // Fit height AND individual glyph bounds, not merely a fixed number of lines.
    let fitted=false;
    for(const splitLong of [false,true]){
      for(size=center?92:84;size>=(splitLong?12:36);size-=2){
        tg.font=`900 ${size}px ${F}`;
        lines=wrap(title,splitLong);measures=lines.map(l=>tg.measureText(l));lineHeight=size*1.13;
        block=lines.length*lineHeight;
        if(block<=maxH && measures.every(m=>m.width<=maxW && m.actualBoundingBoxLeft+m.actualBoundingBoxRight<=maxW+8)){fitted=true;break;}
      }
      if(fitted)break;
    }
    // Ordinary wizard metadata is limited to 100 characters. Defensive maxWidth also
    // protects the canvas if browser font fallback changes after measuring.
    const x0=center?Wt/2:left+20, top=Math.max(120,(Ht-block)/2-8), y0=top+size*.9;
    const topPlate=top-18, bottomPlate=Math.min(Ht-45,top+block+48);
    tg.save();tg.fillStyle='#0b1020';tg.beginPath();tg.roundRect(left,topPlate,right-left,bottomPlate-topPlate,18);tg.fill();
    tg.fillStyle=accent;tg.fillRect(left+20,topPlate+8,72,6);
    tg.textAlign=center?'center':'left';tg.textBaseline='alphabetic';tg.font=`900 ${size}px ${F}`;
    tg.fillStyle='#ffffff';
    lines.forEach((l,i)=>tg.fillText(l,x0,y0+i*lineHeight,maxW));
    tg.fillStyle=accent;tg.fillRect(center?x0-48:x0,bottomPlate-20,96,6);
    // Stream-type badge: white text on a dark backing, with the chosen accent as
    // punctuation. The source type label semantics are unchanged.
    const typeLbl={live:'LIVE SHOW',shopping:'LIVE SHOPPING',gamer:'GAMER STREAM'}[wiz.streamType]||'LIVE SHOW';
    tg.font='800 20px Inter, sans-serif';tg.textAlign='left';
    const pw=tg.measureText(typeLbl).width+44,px=center?(Wt-pw)/2:left;
    tg.fillStyle='#0b1020';tg.beginPath();tg.roundRect(px,54,pw,38,8);tg.fill();
    tg.fillStyle=accent;tg.fillRect(px+10,64,6,18);
    tg.fillStyle='#ffffff';tg.fillText(typeLbl,px+26,80);
    tg.restore();
  }

  function saveWizDefaults(quiet = false) {
    if ($('#wOptPrivacy')?.value !== 'public') { wErr('Choose public link access. Private and unlisted access are not available yet.'); return false; }
    const title = $('#wTitle').value.trim();
    const hashtags = parseHashtags($('#wTags')?.value || '');
    const notifyPrefs = {
      email: $('#wNotifyEmail')?.checked !== false,
      r24h: $('#wNotify24h')?.checked !== false,
      r15m: $('#wNotify15m')?.checked !== false,
    };
    const sp = store.get('streamPrefs', {});
    const qual = $('#wOptQuality')?.value || S.prefs.quality || '720';
    S.prefs.quality = qual;
    if ($('#qualitySelect')) $('#qualitySelect').value = qual;
    store.set('quality', qual);
    store.set('streamPrefs', {
      ...sp,
      autoRec: !!$('#wOptAutoRec')?.checked,
      countdown: !!$('#wOptCountdown')?.checked,
      privacy: $('#wOptPrivacy')?.value || 'public',
    });
    store.set('streamType', wiz.streamType);
    store.set('hashtags', hashtags);
    if (title) store.set('title', title);
    store.set('notifyPrefs', notifyPrefs);
    store.set('onboardingDone', true);
    store.set('destTemplates', app.liveDests().map((d) => ({ kind: d.kind, url: d.url, watch: d.watch, on: d.on })));
    if (acct.user) pushSettings();
    if (!quiet) toast(acct.user ? 'Stream defaults saved to your account.' : 'Stream defaults saved locally.');
    return true;
  }
  $('#wSaveDefaults')?.addEventListener('click', () => saveWizDefaults(false));

  let launchInProgress=false, pendingWizSignIn=null;
  function clearWizSignIn() {
    if (pendingWizSignIn && S.afterSignIn===pendingWizSignIn) S.afterSignIn=null;
    pendingWizSignIn=null;
  }
  $('#acctDlg')?.addEventListener('close',()=>{if(!$('#acctDlg').open)clearWizSignIn();});
  $('#wizDlg')?.addEventListener('close',clearWizSignIn);
  async function proceedWizLaunch() {
    if (launchInProgress || !$('#wizDlg').open) return;
    launchInProgress=true; wErr('');
    try { await S.configP; } catch {}
    if (!$('#wizDlg').open) {launchInProgress=false;return;}
    if (!acct.user && (S.requireAccount || wiz.mode==='later')) {
      // Keep the same draft visible behind account sign-in. Never save, mutate the stage
      // or replay the submitted body after authentication.
      const resume=()=>{if(pendingWizSignIn!==resume||!$('#wizDlg').open||!acct.user)return;clearWizSignIn();renderWizard();wErr('');$('#wGo').focus({preventScroll:true});};
      clearWizSignIn();pendingWizSignIn=resume;
      try { await needAccountThen(resume,{forceAccount:wiz.mode==='later'}); } catch(err){clearWizSignIn();wErr(err.message);}
      finally {launchInProgress=false;}
      return;
    }
    if ($('#wOptPrivacy')?.value !== 'public') {
      if ($('#wProductionFold')) $('#wProductionFold').open=true;
      $('#wOptPrivacy')?.focus();wErr('Choose public link access. Private and unlisted access are not available yet.');launchInProgress=false;return;
    }
    busy($('#wGo'));
    try {
    const title = $('#wTitle').value.trim() || autoTitle();
    const hashtags = parseHashtags($('#wTags')?.value || '');
    const notifyPrefs = {
      email: $('#wNotifyEmail')?.checked !== false,
      r24h: $('#wNotify24h')?.checked !== false,
      r15m: $('#wNotify15m')?.checked !== false,
    };
    const destinations = [...new Set(app.liveDests().filter((d) => d.on).map((d) => d.kind))];
    const thumb = tc.toDataURL('image/jpeg', .86);
    const body = {
      title, description: $('#wDesc').value.trim(), invites: $('#wInvites').value,
      destinations, streamType: wiz.streamType, hashtags, notifyPrefs,
      thumb, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, duration: Number($('#wDur').value || 60),
      privacy: $('#wOptPrivacy')?.value,
    };
    if (wiz.mode === 'later') {
      const when = wWhen();
      if (!when || when < Date.now() + 60e3) {wErr('Pick a start time in the future.');return;}
      if (when > Date.now() + 29 * 864e5) {wErr('You can schedule up to 29 days ahead.');return;}
    }
      if (!saveWizDefaults(true)) return;
      const imgs = savedBrandImgs();
      const logoAsset = imgs.logo ? 'local-brand-logo' : '';
      const overlayAsset = imgs.overlay ? 'local-brand-overlay' : '';
      if (imgs.logo) setAssetData('local-brand-logo', imgs.logo);
      if (imgs.overlay) setAssetData('local-brand-overlay', imgs.overlay);
      const countdownPatch = $('#wOptCountdown')?.checked && wiz.mode === 'now'
        ? { countdown: { on: true, target: Date.now() + 3 * 60e3, autoLive: true, label: 'Starting soon' } }
        : {};
      setStage({ title, streamType: wiz.streamType, hashtags, ...countdownPatch, ...(logoAsset || overlayAsset ? { brand: { ...(logoAsset ? { logo: logoAsset } : {}), ...(overlayAsset ? { overlay: overlayAsset } : {}) } } : {}) });
      if (wiz.mode === 'later') {
        const r = await acctApi('streamCreate', { ...body, when: wWhen(), notify: notifyPrefs.email });
        S.streams.push(r.stream); renderUpcoming();
        $('#wSteps').hidden = true; $('#wDone').hidden = false;
        $('#wDoneWhen').textContent = fmtLocal(r.stream.when);
        $('#wDoneMail').textContent = r.stream.mail?.skipped || (r.stream.mail ? `${r.stream.mail.sent} invites sent, ${r.stream.mail.scheduled} reminders scheduled${r.stream.mail.failed ? `, ${r.stream.mail.failed} failed: ${r.stream.mail.error}` : ''}.` : 'Scheduled without guest emails.');
        wiz.done = r.stream;
      } else {
        const startNow = async () => {
          let code = newCode(), id = null;
          if (acct.user) {
            const r = await acctApi('streamCreate', body); code = r.stream.studio; id = r.stream.id;
          }
          S.pendingStream = { code, id, title };
          $('#wizDlg').close();
          openEnter('create');
        };
        await startNow();
      }
    } catch (err) { wErr(err.message); }
    finally { busy($('#wGo'), false); launchInProgress=false; }
  }
  $('#wGo').onclick = proceedWizLaunch;
  $('#wDoneCopy').onclick = () => wiz.done && copy(`${location.origin}/s/${wiz.done.studio}`, 'Invite link copied.');
  $('#wDoneCal').onclick = () => wiz.done && downloadIcs(wiz.done);
  $('#wDoneClose').onclick = () => $('#wizDlg').close();

  return { aiImageSource, openDesigner, aidAddFiles, loadImg, cover, drawThumb };
}
