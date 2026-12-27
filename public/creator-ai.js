// Creator AI Suite for Solo Hosts:
// 1. Proactive AI Scene Director (Suggest by default, optional Hands-Free Auto-Cut with Undo)
// 2. Natural-Language AI Scene Builder (text prompt -> saved custom stage layout)
// 3. Post-Show Magic Clips Drawer (Gemini moment ranking + 9:16 burned-in captions + Reel Sequencer export)
import { replaceKids } from './ui.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export function initCreatorAI(api) {
  const { store, toast } = api;
  const sessionStartMs = Date.now();

  // ================================================================ 1. AI SCENE DIRECTOR
  const dirModeSeg = $('#dirModeSeg');
  const dirModeBadge = $('#dirModeBadge');
  const dirAiCuesChk = $('#dirAiCues');
  const dirStatus = $('#dirStatus');
  const dirCheckBtn = $('#dirCheckBtn');
  const dirSuggestBar = $('#dirSuggestBar');
  const dirSuggestText = $('#dirSuggestText');
  const dirSuggestApply = $('#dirSuggestApply');
  const dirSuggestAuto = $('#dirSuggestAuto');
  const dirSuggestDismiss = $('#dirSuggestDismiss');

  let dirMode = ['suggest', 'auto', 'off'].includes(store.get('dirMode', 'suggest'))
    ? store.get('dirMode', 'suggest')
    : 'suggest';
  const dirAiCues = false; // unqualified Dojo; saved preference remains unchanged
  let lastSwitchAt = 0;
  let pendingSuggestion = null; // { scene, reason, key }
  const dismissedKeys = new Set();
  let lastDirectorUndo = null;

  function setDirStatus(msg, cls = '') {
    if (!dirStatus) return;
    dirStatus.textContent = msg;
    dirStatus.classList.remove('is-active', 'is-err');
    if (cls) dirStatus.classList.add(cls);
  }

  function syncDirUI() {
    if (dirModeBadge) {
      dirModeBadge.textContent = dirMode === 'auto' ? 'Local Auto-Cut' : dirMode === 'off' ? 'Off' : 'Local Suggest';
    }
    if (dirModeSeg) {
      $$('button[data-dirmode]', dirModeSeg).forEach((b) => {
        const on = b.dataset.dirmode === dirMode;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', String(on));
      });
    }
    if (dirAiCuesChk) { dirAiCuesChk.checked = false; dirAiCuesChk.disabled = true; dirAiCuesChk.title = 'Dojo cues unavailable; saved preference retained.'; }
    const cueHelp = dirAiCuesChk?.closest('label')?.querySelector('small'); if (cueHelp) cueHelp.textContent = 'Dojo transcript/chat analysis is unavailable. Local scene rules do not read those cues.';
    if (dirCheckBtn) dirCheckBtn.textContent = 'Check local cues';
    const heading = $('#aiDirectorSec > summary b'); if (heading) heading.textContent = 'Local Scene Director';
    if (dirMode === 'off') {
      hideDirSuggest();
      setDirStatus('Director off · Dojo cues unavailable');
    } else {
      setDirStatus(`${dirMode === 'auto' ? 'Local Auto-Cut' : 'Local Suggest'} · Dojo transcript/chat cues unavailable`);
    }
  }

  function hideDirSuggest() {
    if (dirSuggestBar) dirSuggestBar.hidden = true;
    pendingSuggestion = null;
  }

  function showDirSuggest(scene, reason, key) {
    if (!dirSuggestBar || !scene) return;
    if (dismissedKeys.has(key)) return;
    pendingSuggestion = { scene, reason, key };
    if (dirSuggestText) dirSuggestText.textContent = `${scene.name}: ${reason}`;
    dirSuggestBar.hidden = false;
    const legacy = $('#sceneSuggest');
    if (legacy) legacy.hidden = true;
  }

  function switchWithUndo(scene, reason) {
    if (!scene || !api.isHost?.()) return false;
    const prev = {
      layout: api.getState?.()?.layout || 'solo',
      scene: api.activeSceneId?.() || '',
      elements: api.elementsCopy?.() || [],
    };
    lastDirectorUndo = prev;
    lastSwitchAt = Date.now();
    hideDirSuggest();
    api.applyScene?.(scene, { byHost: false, source: 'ai-director' });
    toast?.(`Local director → ${scene.name} (${reason})`, {
      action: ['Undo', () => {
        if (!lastDirectorUndo) return;
        api.setStage?.(lastDirectorUndo);
        toast?.('Reverted local director scene switch.');
      }],
      ms: 7000,
    });
    setDirStatus(`Local rule switched → ${scene.name} · Dojo cues unavailable`, 'is-active');
    return true;
  }

  function setDirMode(mode) {
    if (!['suggest', 'auto', 'off'].includes(mode)) return;
    dirMode = mode;
    store.set('dirMode', mode);
    syncDirUI();
  }

  dirModeSeg?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-dirmode]');
    if (!b) return;
    setDirMode(b.dataset.dirmode);
  });
  // No transcript/chat model activation or saved preference overwrite.

  dirSuggestApply?.addEventListener('click', () => {
    if (!pendingSuggestion?.scene) return;
    const { scene, reason, key } = pendingSuggestion;
    dismissedKeys.add(key);
    switchWithUndo(scene, reason);
  });
  dirSuggestAuto?.addEventListener('click', () => {
    setDirMode('auto');
    if (pendingSuggestion?.scene) {
      const { scene, reason, key } = pendingSuggestion;
      dismissedKeys.add(key);
      switchWithUndo(scene, reason);
    } else {
      toast?.('Local Auto-Cut enabled for presentation/product/comment rules. Dojo cues remain unavailable.');
    }
  });
  dirSuggestDismiss?.addEventListener('click', () => {
    if (pendingSuggestion?.key) dismissedKeys.add(pendingSuggestion.key);
    hideDirSuggest();
  });

  function pickDeterministicCue() {
    if (!api.inStudio?.() || !api.isHost?.() || dirMode === 'off') return null;
    const st = api.getState?.() || {};
    const scenes = api.getSceneList?.() || [];
    const curId = api.activeSceneId?.() || '';
    const presenting = !!(api.isPresenting?.() || (st.elements || []).some((e) => e.type === 'media' && !e.hidden && api.isPresenting?.()));
    const pinned = st.shop?.pinned || '';
    const featured = st.featured || null;

    if (presenting && !['present-full', 'screen-ai', 'v-present', 'p-game'].includes(curId)) {
      const sc = scenes.find((s) => s.id === 'present-full' || s.id === 'v-present' || /present|slide/i.test(s.name));
      if (sc && sc.id !== curId) {
        return { scene: sc, reason: 'Presentation active', key: `pres:${curId}->${sc.id}` };
      }
    }
    if (!presenting && (curId === 'present-full' || curId === 'screen-ai')) {
      const sc = scenes.find((s) => s.id === 'b-solo' || s.id === 'v-solo');
      if (sc && sc.id !== curId) {
        return { scene: sc, reason: 'Presentation ended', key: `unpres:${curId}->${sc.id}` };
      }
    }
    if (pinned && (curId === 'b-solo' || curId === 'v-solo')) {
      const sc = scenes.find((s) => s.cat === 'shop' || /shop|product|pitch/i.test(s.name));
      if (sc && sc.id !== curId) {
        return { scene: sc, reason: 'Product pinned on stage', key: `shop:${pinned}:${sc.id}` };
      }
    }
    if (featured && (curId === 'b-solo' || curId === 'v-solo')) {
      const sc = scenes.find((s) => /chat|q&a|qa|spotlight/i.test(s.name) || s.id === 'v-chat');
      if (sc && sc.id !== curId) {
        return { scene: sc, reason: 'Viewer comment featured', key: `feat:${featured.id || '1'}:${sc.id}` };
      }
    }
    return null;
  }

  async function evaluateDirector({ manual = false } = {}) {
    if (!api.inStudio?.() || !api.isHost?.() || dirMode === 'off') return null;
    const det = pickDeterministicCue();
    if (det && !dismissedKeys.has(det.key)) {
      if (dirMode === 'auto' && Date.now() - lastSwitchAt > 6000) switchWithUndo(det.scene, det.reason);
      else if (dirMode === 'suggest') { showDirSuggest(det.scene, det.reason, det.key); setDirStatus('Local scene suggestion · Dojo cues unavailable'); }
      return det;
    }
    if (manual) setDirStatus('No local layout trigger · Dojo transcript/chat cues unavailable');
    return null;
  }

  dirCheckBtn?.addEventListener('click', () => evaluateDirector({ manual: true }));
  setInterval(() => {
    if (document.hidden || !api.inStudio?.() || !api.isHost?.() || dirMode === 'off') return;
    evaluateDirector({ manual: false });
  }, 5000);
  syncDirUI();

  // ================================================================ 2. AI SCENE BUILDER
  const sbPrompt = $('#sceneBuildPrompt');
  const sbBtn = $('#sceneBuildBtn');
  const sbStatus = $('#sceneBuildStatus');
  const sbPresets = $('#sceneBuildPresets');

  function setSbStatus(msg, cls = '') {
    if (!sbStatus) return;
    sbStatus.hidden = !msg;
    sbStatus.textContent = msg;
    sbStatus.classList.remove('is-active', 'is-err');
    if (cls) sbStatus.classList.add(cls);
  }

  sbPresets?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sb-preset]');
    if (!b || !sbPrompt) return;
    sbPrompt.value = b.dataset.sbPreset || '';
    sbPrompt.focus();
  });

  async function buildSceneFromPrompt(rawPrompt) {
    if (!api.isHost?.()) { toast?.('Only the host can build scenes.', { err: true }); return null; }
    const promptText = String(rawPrompt ?? sbPrompt?.value ?? '').trim();
    if (promptText.length < 3 || !/solo|speaker|interview|two|guest|co-?host|duo|podcast|product|shop|image|slide|deck|screen|demo|qr|scan|link|watch|chat|comment|audience|score|match|game|esport|round|timer|countdown|clock/i.test(promptText)) {
      setSbStatus('Dojo is unavailable. Choose a supported local layout or edit the stage manually.', 'is-err');
      return null;
    }
    if (typeof window.__gatherQuickScene !== 'function') { setSbStatus('Local layout tools are not available yet.', 'is-err'); return null; }
    try {
      window.__gatherQuickScene(promptText);
      setSbStatus('Deterministic local layout applied to your explicit request. Dojo inference unavailable; drag to edit.', 'is-active');
      return { fallback: true, method: 'local-keyword-layout' };
    } catch (e) { setSbStatus(e?.message || 'Local scene layout failed.', 'is-err'); return null; }
  }
  if (sbBtn) sbBtn.textContent = 'Apply local layout';
  const sbHeading = $('#aiSceneBuilderSec > summary b'); if (sbHeading) sbHeading.textContent = 'Local Scene Builder';
  setSbStatus('Dojo unavailable · supported local keyword layouts remain available.');

  sbBtn?.addEventListener('click', () => buildSceneFromPrompt());

  // ================================================================ 3. POST-SHOW MAGIC CLIPS
  const mcDlg = $('#magicClipsDlg');
  const mcSub = $('#mcSub');
  const mcAnalyzeBtn = $('#mcAnalyzeBtn');
  const mcSummary = $('#mcSummary');
  const mcList = $('#mcList');
  const mcEmpty = $('#mcEmpty');
  const mcBuildReelBtn = $('#mcBuildReelBtn');
  const openMagicClipsBtn = $('#openMagicClipsBtn');
  const recMagicClipsBtn = $('#recMagicClipsBtn');

  let rankedClips = []; // { id, momentId, title, hookScore, startSec, endSec, reason, captionLines, hashtags }
  let mcBusy = false;

  const fmtSec = (sec) => {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  };

  function gatherShowMaterials({ includeCaptions = false } = {}) {
    const rec = api.getLastRecording?.() || null;
    const moments = (window.__gatherClips?.moments || []).map((m) => ({
      id: m.id,
      label: m.label,
      kind: m.kind,
      tSec: Math.max(0, Math.round(((m.ts || sessionStartMs) - sessionStartMs) / 1000)),
      dur: m.dur || 30,
      state: m.state,
      hasBlobs: !!(m.blobs && m.blobs.length),
    }));
    const srt = includeCaptions ? (api.getSrtEvents?.() || { events: [], anchors: {} }) : { events: [], anchors: {} };
    const anchor = Number(srt.anchors?.recStartAt || srt.anchors?.sessionStartAt || sessionStartMs);
    const transcript = (srt.events || []).slice(-100).map((ev) => ({
      tSec: Math.max(0, Math.round(((Number(ev.startMs) || anchor) - anchor) / 1000)),
      speaker: ev.speaker || 'Host',
      text: ev.text || '',
    })).filter((x) => x.text);

    if (includeCaptions && !transcript.length) {
      for (const t of (api.getTranscript?.() || [])) {
        if (!t?.text) continue;
        transcript.push({
          tSec: Math.max(0, Math.round(((Number(t.ts) || sessionStartMs) - sessionStartMs) / 1000)),
          speaker: t.speaker || 'Host',
          text: t.text,
        });
      }
    }

    const maxT = Math.max(
      30,
      Math.round((Date.now() - sessionStartMs) / 1000),
      ...transcript.map((x) => x.tSec + 10),
      ...moments.map((m) => m.tSec + 5),
    );
    return { rec, moments, transcript, durationSec: maxT };
  }

  function captionLinesToText(lines) {
    return (Array.isArray(lines) ? lines : []).map((l) => l.text).filter(Boolean).join('\n');
  }

  function textToCaptionLines(raw, durSec = 30) {
    const lines = String(raw || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 12);
    if (!lines.length) return [];
    const span = Math.max(2, Math.min(5, (Number(durSec) || 30) / lines.length));
    return lines.map((text, idx) => ({
      text: text.slice(0, 56),
      offsetSec: Number((idx * span).toFixed(1)),
      durSec: Number(Math.max(1.5, span - 0.1).toFixed(1)),
    }));
  }

  function buildLocalFallbackClips({ rec, moments, transcript, durationSec }) {
    const readyMoments = moments.filter((m) => m.hasBlobs);
    if (readyMoments.length) {
      return readyMoments.slice(0, 6).map((m, i) => {
        const nearLines = transcript
          .filter((t) => t.tSec >= Math.max(0, m.tSec - 25) && t.tSec <= m.tSec + 8)
          .slice(0, 6)
          .map((t, idx) => ({
            text: t.text.slice(0, 52),
            offsetSec: idx * 3.5,
            durSec: 3.2,
          }));
        return {
          id: `local_${m.id}`,
          momentId: m.id,
          title: m.label || `Highlight #${i + 1}`,
          hookScore: null,
          startSec: Math.max(0, m.tSec - 25),
          endSec: m.tSec + 5,
          reason: m.kind.startsWith('auto') ? 'Triggered by live audience spike' : 'Marked during show',
          captionLines: nearLines.length ? nearLines : [{ text: m.label || 'Live highlight', offsetSec: 0.5, durSec: 4 }],
          hashtags: ['gather', 'livestream', 'clips'],
        };
      });
    }
    if (rec?.blob && transcript.length) {
      return transcript.slice(-4).reverse().map((t, i) => ({
        id: `tr_${i}`,
        momentId: '',
        title: t.text.slice(0, 44),
        hookScore: null,
        startSec: Math.max(0, t.tSec - 10),
        endSec: Math.min(durationSec, t.tSec + 20),
        reason: 'Captured spoken transcript cue',
        captionLines: [{ text: t.text.slice(0, 52), offsetSec: 1, durSec: 4 }],
        hashtags: ['gather', 'shorts'],
      }));
    }
    return [];
  }

  async function renderSingleMagicClip(clip, aspect, btn) {
    const clipsApi = window.__gatherClips;
    if (!clipsApi) return toast?.('Clip exporter is still initializing.', { err: true });
    const rec = api.getLastRecording?.() || null;
    const moment = clip.momentId ? clipsApi.moments.find((m) => m.id === clip.momentId) : null;
    const captionLines = Array.isArray(clip.captionLines) ? clip.captionLines : [];
    const prevLbl = btn?.textContent || aspect;
    if (btn) { btn.disabled = true; btn.textContent = 'Rendering…'; }
    try {
      let blob = null;
      if (moment?.blobs?.length) {
        blob = await clipsApi.exportClip(moment, aspect, { captionLines, label: clip.title });
      } else if (rec?.blob) {
        blob = await clipsApi.exportRecordingWindow(rec.blob, {
          startSec: clip.startSec,
          endSec: clip.endSec,
          aspect,
          label: clip.title,
          captionLines,
        });
      } else {
        throw new Error('No captured clip segments or full recording available for this window yet.');
      }
      const u = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = u;
      a.download = `gather-magic-${aspect === '9:16' ? '9x16' : '16x9'}-${clip.id.slice(0, 12)}.webm`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 10_000);
      toast?.(`Saved ${aspect} Magic Clip${captionLines.length ? ' with burned-in captions' : ''}.`);
      return blob;
    } catch (e) {
      toast?.(e?.message || 'Could not export Magic Clip.', { err: true });
      return null;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = prevLbl; }
    }
  }

  async function sendClipToReel(clip, openAfter = true) {
    const playlist = window.__gatherHighlightPlaylist;
    const clipsApi = window.__gatherClips;
    if (!playlist) return toast?.('Reel Sequencer is unavailable.', { err: true });
    const rec = api.getLastRecording?.() || null;
    const moment = clip.momentId ? clipsApi?.moments?.find((m) => m.id === clip.momentId) : null;
    const blob = moment?.blobs?.length
      ? new Blob(moment.blobs, { type: moment.blobs[0]?.type || 'video/webm' })
      : (rec?.blob || null);
    const added = playlist.addClipToBin({
      id: clip.id,
      title: clip.title,
      speaker: api.getMyName?.() || 'Host',
      snippet: clip.reason,
      source: 'Magic Clip',
      durationSec: Math.max(5, (clip.endSec || 30) - (clip.startSec || 0)),
      capturedAt: Date.now(),
      blob,
    });
    if (added) playlist.insertClipAt?.(added.id);
    if (openAfter) {
      mcDlg?.close();
      api.setTab?.('highlights');
      toast?.(`Added “${clip.title}” to Reel Sequencer.`);
    }
    return added;
  }

  function renderMagicClips() {
    if (!mcList) return;
    if (mcEmpty) mcEmpty.hidden = rankedClips.length > 0;
    if (mcBuildReelBtn) mcBuildReelBtn.disabled = !rankedClips.length;

    const cards = rankedClips.map((clip) => {
      const li = document.createElement('li');
      li.className = 'mc-card';
      const dur = Math.max(5, (clip.endSec || 30) - (clip.startSec || 0));
      const tags = (clip.hashtags || []).map((h) => `#${h}`).join(' ');
      li.innerHTML = `
        <div class="mc-card-top">
          <span class="mc-score num">Not ranked</span>
          <input class="input sm mc-title-in" maxlength="52" aria-label="Clip title">
          <span class="mc-time num">${fmtSec(clip.startSec)} – ${fmtSec(clip.endSec)} (${dur}s)</span>
        </div>
        <p class="mc-reason"></p>
        <label class="fld mc-cap-fld">
          <span>Burned-in 9:16 caption lines <em>one phrase per line</em></span>
          <textarea class="input sm mc-cap-in" rows="2" maxlength="360"></textarea>
        </label>
        <div class="mc-card-foot">
          <span class="mc-tags"></span>
          <div class="mc-card-acts">
            <button type="button" class="btn sm primary" data-mc-exp="9:16">9:16 Captioned</button>
            <button type="button" class="btn sm" data-mc-exp="16:9">16:9</button>
            <button type="button" class="btn sm ghost" data-mc-reel>Add to Reel</button>
          </div>
        </div>
      `;
      $('.mc-title-in', li).value = clip.title;
      $('.mc-title-in', li).addEventListener('input', (e) => { clip.title = e.target.value; });
      $('.mc-reason', li).textContent = clip.reason;
      const capTa = $('.mc-cap-in', li);
      capTa.value = captionLinesToText(clip.captionLines);
      capTa.addEventListener('input', (e) => { clip.captionLines = textToCaptionLines(e.target.value, dur); });
      $('.mc-tags', li).textContent = tags;

      $('[data-mc-exp="9:16"]', li).onclick = (e) => renderSingleMagicClip(clip, '9:16', e.currentTarget);
      $('[data-mc-exp="16:9"]', li).onclick = (e) => renderSingleMagicClip(clip, '16:9', e.currentTarget);
      $('[data-mc-reel]', li).onclick = () => sendClipToReel(clip, true);
      return li;
    });
    replaceKids(mcList, ...cards);
  }

  async function analyzeMagicClips() {
    if (mcBusy) return [];
    mcBusy = true;
    try {
      const materials = gatherShowMaterials({includeCaptions:true});
      rankedClips = buildLocalFallbackClips(materials);
      if (mcSummary) { mcSummary.hidden = false; mcSummary.textContent = 'Local clip review only · Dojo ranking unavailable. Captions remain editable.'; }
      renderMagicClips();
      return rankedClips;
    } finally { mcBusy = false; }
  }

  function openMagicClips(_opts = {}) {
    if (!mcDlg) return;
    const materials = gatherShowMaterials();
    if (mcSub) mcSub.textContent = `${materials.moments.length} buffered moments · local review only`;
    if (!rankedClips.length) rankedClips = buildLocalFallbackClips(materials);
    if (mcSummary) { mcSummary.hidden = false; mcSummary.textContent = 'Dojo ranking unavailable. Review captured clips locally; choose Review local clips & captions to load local caption lines.'; }
    renderMagicClips();
    if (!mcDlg.open) mcDlg.showModal();
  }
  if (mcAnalyzeBtn) mcAnalyzeBtn.textContent = 'Review local clips & captions';
  if (mcEmpty) mcEmpty.textContent = 'No captured local clips yet; Dojo ranking unavailable.';

  mcAnalyzeBtn?.addEventListener('click', () => analyzeMagicClips());
  openMagicClipsBtn?.addEventListener('click', () => openMagicClips({ autoAnalyze: true }));
  recMagicClipsBtn?.addEventListener('click', () => {
    $('#recDlg')?.close();
    openMagicClips({ autoAnalyze: true });
  });
  mcBuildReelBtn?.addEventListener('click', async () => {
    if (!rankedClips.length) return;
    mcBuildReelBtn.disabled = true;
    mcBuildReelBtn.textContent = 'Adding to Reel…';
    try {
      for (const clip of rankedClips.slice(0, 5)) {
        await sendClipToReel(clip, false);
      }
      mcDlg?.close();
      api.setTab?.('highlights');
      toast?.(`Added ${Math.min(5, rankedClips.length)} Magic Clips to Reel Sequencer.`);
    } finally {
      mcBuildReelBtn.disabled = false;
      mcBuildReelBtn.textContent = 'Build Highlight Reel';
    }
  });

  // Expose API for automation & tests
  window.__gatherCreatorAI = {
    getState: () => ({
      dirMode,
      dirAiCues,
      pendingSuggestion: pendingSuggestion ? { id: pendingSuggestion.scene?.id, name: pendingSuggestion.scene?.name, reason: pendingSuggestion.reason } : null,
      rankedClipsCount: rankedClips.length,
    }),
    setMode: setDirMode,
    checkNow: (opts) => evaluateDirector({ manual: true, ...(opts || {}) }),
    buildScene: (p) => buildSceneFromPrompt(p),
    openMagicClips: (opts) => openMagicClips(opts),
    analyzeMagicClips,
    getRankedClips: () => rankedClips.slice(),
  };

  return { evaluateDirector, buildSceneFromPrompt, openMagicClips, analyzeMagicClips };
}
