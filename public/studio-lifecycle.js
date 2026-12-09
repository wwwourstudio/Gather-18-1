// Coordinates Pre-Show / On-Air / Post-Show studio workflows:
// - Workflow rail phase filter (All / Pre-Show / On-Air / Post-Show)
// - Gemini 4 tier selector (Flash / Pro / Deep Think) & Strict Moderation (gemini-decision-1)
// - Knowledge Docs upload & list (/api/upload-doc, /api/docs)
// - Deep Research Agent (/api/research)
// - Lyria-3 AI Music Generator (/api/music)
// - Omni 1.2 Flash B-Roll Video Generator (/api/video)
// - Post-Show Semantic Search (/api/ai mode=semantic-search, gemini-embedding-2)
// - OPFS Crash-Safe Recovery + WebGPU WGSL Stage Grade toggles

export function initStudioLifecycle(ctx) {
  const { $, $$, store, S, toast, creds, isHost, setStage, gpuStage, gpuCanvas, opfsIso, playBgMusicFile } = ctx;

  // ------------------------------------------------------------------ 1. Rail phase filter
  let activePhase = 'all';
  const phaseBtns = $$('#railPhases [data-phase-filter]');
  const railBtns = $$('.rail-btn');

  function applyPhaseFilter(phase) {
    activePhase = phase || 'all';
    phaseBtns.forEach((b) => {
      const on = b.dataset.phaseFilter === activePhase;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    railBtns.forEach((b) => {
      if (activePhase === 'all') {
        b.removeAttribute('data-phase-hidden');
        return;
      }
      const phases = String(b.dataset.phases || 'air').split(/\s+/);
      const match = phases.includes(activePhase);
      if (match) b.removeAttribute('data-phase-hidden');
      else b.setAttribute('data-phase-hidden', '1');
    });
  }

  phaseBtns.forEach((b) =>
    b.addEventListener('click', () => {
      const next = b.dataset.phaseFilter;
      applyPhaseFilter(next);
      if (next !== 'all') {
        const firstVisible = railBtns.find((rb) => !rb.hasAttribute('data-phase-hidden') && !rb.hidden);
        if (firstVisible?.dataset.tab) ctx.setTab(firstVisible.dataset.tab);
      }
    }),
  );

  // ------------------------------------------------------------------ 2. Gemini 4 tier + moderation
  S.aiTier = store.get('aiTier', 'fast');
  S.aiStrictMod = !!store.get('aiStrictMod', false);

  function syncAiTierUi() {
    $$('#aiTierSeg [data-tier]').forEach((b) => {
      const on = b.dataset.tier === (S.aiTier || 'fast');
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
    });
    const modChk = $('#aiStrictMod');
    if (modChk) modChk.checked = !!S.aiStrictMod;
  }

  $$('#aiTierSeg [data-tier]').forEach((b) =>
    b.addEventListener('click', () => {
      S.aiTier = b.dataset.tier;
      store.set('aiTier', S.aiTier);
      syncAiTierUi();
    }),
  );

  $('#aiStrictMod')?.addEventListener('change', (e) => {
    S.aiStrictMod = !!e.target.checked;
    store.set('aiStrictMod', S.aiStrictMod);
    toast(S.aiStrictMod ? 'Strict Gemini 4 moderation enabled.' : 'Standard moderation active.');
  });
  syncAiTierUi();

  async function moderateMessage(text) {
    if (!S.aiStrictMod || !S.studio) return { allow: true };
    try {
      const r = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'decision',
          kind: 'moderation',
          text: String(text || '').slice(0, 600),
          ...(creds?.() || {}),
          wsToken: S.wsToken || '',
        }),
      });
      if (!r.ok) return { allow: true };
      const j = await r.json();
      const action = j?.answers?.action?.choice || 'allow';
      return { allow: action === 'allow', action, raw: j };
    } catch {
      return { allow: true };
    }
  }

  // ------------------------------------------------------------------ 3. Pre-Show Knowledge Base Docs
  function authPayload() {
    return {
      studio: S.studio || '',
      id: S.id || '',
      tok: S.tok || '',
      wsToken: S.wsToken || '',
    };
  }

  async function refreshDocs() {
    const list = $('#docList');
    const empty = $('#docEmpty');
    if (!list || !S.studio) return;
    try {
      const p = new URLSearchParams({
        studio: S.studio,
        id: S.id || '',
        tok: S.tok || '',
        wsToken: S.wsToken || '',
      });
      const r = await fetch('/api/docs?' + p.toString());
      if (!r.ok) return;
      const j = await r.json();
      const docs = Array.isArray(j.docs) ? j.docs : [];
      if ($('#docCount')) $('#docCount').textContent = `${docs.length} indexed`;
      if (empty) empty.hidden = docs.length > 0;
      list.replaceChildren(
        ...docs.map((d) => {
          const li = document.createElement('li');
          li.className = 'lc-doc-item';
          const copy = document.createElement('div');
          copy.className = 'lc-doc-copy';
          const b = document.createElement('b');
          b.textContent = d.title || d.fileName || 'Document';
          const sm = document.createElement('small');
          sm.textContent = d.summary || `${d.chunkCount || 0} indexed chunks`;
          copy.append(b, sm);
          const del = document.createElement('button');
          del.type = 'button';
          del.className = 'btn sm ghost';
          del.textContent = 'Remove';
          del.onclick = async () => {
            del.disabled = true;
            try {
              await fetch('/api/docs', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...authPayload(), docId: d.id }),
              });
              await refreshDocs();
            } catch {
              del.disabled = false;
            }
          };
          li.append(copy, del);
          return li;
        }),
      );
    } catch {}
  }

  $('#docUploadBtn')?.addEventListener('click', () => $('#docFileInput')?.click());
  $('#docRefreshBtn')?.addEventListener('click', refreshDocs);
  $('#docFileInput')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!S.studio) return toast('Enter a studio first to index Knowledge Base docs.', { err: true });
    if (file.size > 6_000_000) return toast('Document must be under 6 MB.', { err: true });
    const btn = $('#docUploadBtn');
    if (btn) btn.disabled = true;
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const rd = new FileReader();
        rd.onload = () => resolve(String(rd.result || ''));
        rd.onerror = () => reject(new Error('Could not read file'));
        rd.readAsDataURL(file);
      });
      const r = await fetch('/api/upload-doc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...authPayload(),
          fileName: file.name,
          mimeType: file.type || 'text/plain',
          dataBase64: dataUrl,
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Document analysis failed.');
      toast(`Indexed “${file.name}” for AI lookup.`);
      await refreshDocs();
    } catch (err) {
      toast(err.message || 'Document upload failed.', { err: true });
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // ------------------------------------------------------------------ 4. Pre-Show Deep Research Brief
  let researchTimer = 0;
  let lastResearch = null;

  $('#researchBtn')?.addEventListener('click', async () => {
    const prompt = String($('#researchPrompt')?.value || '').trim();
    if (!prompt) return toast('Enter a topic to research before the show.', { err: true });
    if (!S.studio) return toast('Enter a studio first to run Deep Research.', { err: true });
    const btn = $('#researchBtn');
    const out = $('#researchOut');
    const pinBtn = $('#researchPinBtn');
    btn.disabled = true;
    btn.textContent = 'Starting…';
    clearTimeout(researchTimer);
    if (out) {
      out.hidden = false;
      out.textContent = 'Starting Deep Research brief…';
    }
    if (pinBtn) pinBtn.hidden = true;
    try {
      const r = await fetch('/api/research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...authPayload(), prompt }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Research failed to start.');
      const interactionId = j.interactionId || j.id;
      if (!interactionId) {
        if (out && j.report) out.textContent = j.report;
        btn.disabled = false;
        btn.textContent = 'Run Deep Research';
        return;
      }
      const poll = async (attempt = 0) => {
        if (attempt > 45) {
          btn.disabled = false;
          btn.textContent = 'Run Deep Research';
          if (out) out.textContent = 'Research is still running in the background. Try again shortly.';
          return;
        }
        try {
          const qp = new URLSearchParams({
            interactionId,
            studio: S.studio,
            wsToken: S.wsToken || '',
            uid: S.id || '',
            tok: S.tok || '',
          });
          const pr = await fetch('/api/research?' + qp.toString());
          const pj = await pr.json().catch(() => ({}));
          if (!pr.ok) throw new Error(pj.error || 'Poll failed');
          if (pj.status === 'completed' || pj.report) {
            lastResearch = pj;
            if (out) out.textContent = pj.report || '(Completed with no text output)';
            if (pinBtn) pinBtn.hidden = !pj.report;
            btn.disabled = false;
            btn.textContent = 'Run Deep Research';
            toast('Deep Research brief ready.');
            return;
          }
          if (pj.status === 'failed') {
            throw new Error(pj.error || 'Deep Research failed.');
          }
          if (out) out.textContent = `Researching sources… (${attempt * 3}s)`;
          researchTimer = setTimeout(() => poll(attempt + 1), 3000);
        } catch (err) {
          btn.disabled = false;
          btn.textContent = 'Run Deep Research';
          if (out) out.textContent = err.message || 'Research error.';
        }
      };
      researchTimer = setTimeout(() => poll(1), 2500);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Run Deep Research';
      if (out) out.textContent = err.message || 'Could not start Deep Research.';
      toast(err.message || 'Could not start Deep Research.', { err: true });
    }
  });

  $('#researchPinBtn')?.addEventListener('click', () => {
    if (!lastResearch?.report || !isHost()) return;
    const lines = lastResearch.report
      .split(/\n+/)
      .map((s) => s.replace(/^[-*#\s]+/, '').trim())
      .filter((s) => s.length > 8);
    setStage({
      aiSpotlight: {
        head: String($('#researchPrompt')?.value || 'Show Brief').slice(0, 96),
        bullets: lines.slice(0, 4).map((x) => x.slice(0, 155)),
        links: [],
        updatedAt: Date.now(),
      },
    });
    toast('Research brief pinned to Watch Party AI Spotlight.');
  });

  // ------------------------------------------------------------------ 5. Lyria-3 AI Music Generator
  let generatedMusicBlob = null;
  let generatedMusicName = 'ai-soundtrack.wav';

  $('#aiMusicBtn')?.addEventListener('click', async () => {
    const prompt = String($('#aiMusicPrompt')?.value || '').trim();
    if (!prompt) return toast('Describe the soundtrack or music cue.', { err: true });
    if (!S.studio) return toast('Enter a studio first to generate music.', { err: true });
    const btn = $('#aiMusicBtn');
    const dur = $('#aiMusicDur')?.value === 'full' ? 'full' : 'clip';
    btn.disabled = true;
    btn.textContent = 'Composing…';
    try {
      const r = await fetch('/api/music', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...authPayload(), prompt, duration: dur }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Music generation failed.');
      const url = j.audioDataUrl;
      if (!url) throw new Error('No audio returned.');
      const resp = await fetch(url);
      generatedMusicBlob = await resp.blob();
      generatedMusicName = `lyria-${Date.now().toString(36)}.wav`;
      const aud = $('#aiMusicAudio');
      if (aud) {
        aud.src = url;
        aud.hidden = false;
      }
      if ($('#aiMusicUseBtn')) $('#aiMusicUseBtn').hidden = false;
      toast('Lyria-3 track ready. Click “Play on stage” to mix into the broadcast.');
    } catch (err) {
      toast(err.message || 'Music generation failed.', { err: true });
    } finally {
      btn.disabled = false;
      btn.textContent = 'Compose with Lyria 3';
    }
  });

  $('#aiMusicUseBtn')?.addEventListener('click', async () => {
    if (!generatedMusicBlob) return;
    const f = new File([generatedMusicBlob], generatedMusicName, { type: generatedMusicBlob.type || 'audio/wav' });
    await playBgMusicFile?.(f);
    toast('Playing AI soundtrack into stage mix.');
  });

  // ------------------------------------------------------------------ 6. Omni 1.2 Flash B-Roll Video Generator
  let generatedVideoDataUrl = '';

  $('#omniVidBtn')?.addEventListener('click', async () => {
    const prompt = String($('#omniVidPrompt')?.value || '').trim();
    if (!prompt) return toast('Describe the B-roll or backdrop video.', { err: true });
    if (!S.studio) return toast('Enter a studio first to generate stage video.', { err: true });
    const btn = $('#omniVidBtn');
    btn.disabled = true;
    btn.textContent = 'Rendering…';
    try {
      const r = await fetch('/api/video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...authPayload(),
          prompt,
          aspectRatio: S.state?.aspect === '9:16' ? '9:16' : '16:9',
          durationSec: 6,
          resolution: '720p',
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Video generation failed.');
      generatedVideoDataUrl = j.videoDataUrl || '';
      const vid = $('#omniVidPrev');
      if (vid && generatedVideoDataUrl) {
        vid.src = generatedVideoDataUrl;
        vid.hidden = false;
      }
      if ($('#omniVidUseBtn')) $('#omniVidUseBtn').hidden = !generatedVideoDataUrl;
      toast('Omni 1.2 Flash clip ready.');
    } catch (err) {
      toast(err.message || 'Video generation failed.', { err: true });
    } finally {
      btn.disabled = false;
      btn.textContent = 'Generate B-roll';
    }
  });

  $('#omniVidUseBtn')?.addEventListener('click', async () => {
    if (!generatedVideoDataUrl) return;
    try {
      const blob = await (await fetch(generatedVideoDataUrl)).blob();
      const file = new File([blob], `omni-clip-${Date.now().toString(36)}.mp4`, { type: blob.type || 'video/mp4' });
      ctx.presentFile?.(file);
    } catch (err) {
      toast(err.message || 'Could not load generated video.', { err: true });
    }
  });

  // ------------------------------------------------------------------ 7. Post-Show Semantic Search
  $('#semSearchBtn')?.addEventListener('click', async () => {
    const query = String($('#semSearchIn')?.value || '').trim();
    const out = $('#semSearchResults');
    if (!query) return toast('Enter a search query across transcripts and docs.', { err: true });
    if (!S.studio) return toast('Enter a studio first.', { err: true });
    const btn = $('#semSearchBtn');
    btn.disabled = true;
    try {
      const r = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...authPayload(), mode: 'semantic-search', query, topK: 5 }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Semantic search failed.');
      const matches = Array.isArray(j.matches) ? j.matches : [];
      if (!out) return;
      if (!matches.length) {
        out.innerHTML = '<li class="hint">No matching transcript or document passages found yet.</li>';
        return;
      }
      out.replaceChildren(
        ...matches.map((m) => {
          const li = document.createElement('li');
          li.className = 'lc-sem-item';
          const score = Math.round((Number(m.score) || 0) * 100);
          const meta = document.createElement('small');
          meta.textContent = `${m.docId || 'studio'} · ${score}% match`;
          const p = document.createElement('p');
          p.textContent = m.text || '';
          li.append(meta, p);
          return li;
        }),
      );
    } catch (err) {
      toast(err.message || 'Semantic search failed.', { err: true });
    } finally {
      btn.disabled = false;
    }
  });

  // ------------------------------------------------------------------ 8. WebGPU WGSL Stage Grade
  function syncWebGpuUi() {
    const o = gpuStage.getOptions();
    if ($('#wgpuEnable')) $('#wgpuEnable').checked = !!o.enabled;
    if ($('#wgpuTonemap')) $('#wgpuTonemap').checked = !!o.tonemap;
    if ($('#wgpuSharpen')) $('#wgpuSharpen').checked = !!o.sharpen;
    if ($('#wgpuLutSel')) $('#wgpuLutSel').value = o.lutPreset || 'studio';
    if (gpuCanvas) gpuCanvas.hidden = !(o.enabled && gpuStage.isReady());
    if ($('#wgpuStatus')) {
      const t = gpuStage.getTelemetry?.() || {};
      $('#wgpuStatus').textContent = !gpuStage.isSupported()
        ? 'WebGPU unavailable'
        : o.enabled
          ? gpuStage.isReady()
            ? `WGSL active · ${t.frameMs || '0.2'}ms · compute ${t.grid || '64×36'}`
            : 'Initializing…'
          : 'Standby';
    }
  }

  async function bootWebGpu() {
    if (!gpuStage.isSupported()) { syncWebGpuUi(); return; }
    const want = store.get('wgpuEnabledV2', false);
    if (!want) {
      gpuStage.setOptions({ enabled: false });
      syncWebGpuUi();
      return;
    }
    const ok = await gpuStage.init();
    gpuStage.setOptions({ enabled: !!ok });
    syncWebGpuUi();
  }

  $('#wgpuEnable')?.addEventListener('change', async (e) => {
    const on = !!e.target.checked;
    store.set('wgpuEnabledV2', on);
    if (on && !gpuStage.isReady()) {
      const ok = await gpuStage.init();
      if (!ok) {
        e.target.checked = false;
        store.set('wgpuEnabledV2', false);
        gpuStage.setOptions({ enabled: false });
        syncWebGpuUi();
        return toast('WebGPU adapter not available on this browser.', { err: true });
      }
    }
    gpuStage.setOptions({ enabled: on });
    syncWebGpuUi();
  });
  $('#wgpuTonemap')?.addEventListener('change', (e) => gpuStage.setOptions({ tonemap: !!e.target.checked }));
  $('#wgpuSharpen')?.addEventListener('change', (e) => gpuStage.setOptions({ sharpen: !!e.target.checked }));
  $('#wgpuLutSel')?.addEventListener('change', (e) => gpuStage.setOptions({ lutPreset: e.target.value, lut: e.target.value !== 'identity' }));
  bootWebGpu();
  setInterval(() => { if (gpuStage.isReady() && gpuStage.getOptions().enabled) syncWebGpuUi(); }, 1500);

  // ------------------------------------------------------------------ 9. OPFS Recovery Banner
  function refreshOpfsBanner() {
    const rec = opfsIso?.checkRecovery?.();
    const bar = $('#opfsRecoveryBar');
    if (!bar) return;
    if (!rec) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const mb = (Number(rec.bytes || 0) / 1048576).toFixed(1);
    if ($('#opfsRecoveryMsg')) {
      $('#opfsRecoveryMsg').textContent = `Unsaved ISO recording found (${mb} MB from ${new Date(rec.startedAt || Date.now()).toLocaleTimeString()})`;
    }
  }

  $('#opfsRecoverDl')?.addEventListener('click', async () => {
    const out = await opfsIso?.recoverBlob?.();
    if (!out?.blob) {
      await opfsIso?.clearRecovery?.();
      refreshOpfsBanner();
      return toast('Recovery file was empty.', { err: true });
    }
    const a = document.createElement('a');
    const url = URL.createObjectURL(out.blob);
    a.href = url;
    a.download = `gather-recovered-${Date.now()}.webm`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    await opfsIso.clearRecovery();
    refreshOpfsBanner();
    toast('Recovered ISO recording downloaded.');
  });

  $('#opfsRecoverDiscard')?.addEventListener('click', async () => {
    await opfsIso?.clearRecovery?.();
    refreshOpfsBanner();
  });
  refreshOpfsBanner();

  return {
    applyPhaseFilter,
    resetPhaseFilterIfHidden(tab) {
      if (activePhase === 'all') return;
      const btn = railBtns.find((b) => b.dataset.tab === tab);
      if (btn && btn.hasAttribute('data-phase-hidden')) applyPhaseFilter('all');
    },
    onJoined() {
      refreshDocs();
      refreshOpfsBanner();
    },
    moderateMessage,
  };
}
