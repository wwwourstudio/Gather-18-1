import { replaceKids } from './ui.js';
import { createDojoProducerPreview } from './dojo-producer-preview.js';

// The AI producer (default name Sam): you talk or type to it and it runs the show, plus the one speech
// recogniser shared by captions and the wake word.
// Created by app.js through createProducer(app): `app` carries the studio state and helpers this part uses.
export function createProducer(app) {
  const {
    $, $$, store, S, isHost, toast, audioCtx, syncMedia, mixInMedia, stopPresentation, presentScreen, creds,
    setStage, participants, g, mixHex, accentOf, hexA, uid, withDefaults, AI_NAME, plainMd, elementsCopy,
    upsertAI, actChip, renderAILog, renderAIPanel, setAiSetup, autoGrow, cap, sendCaption, showCaption,
    setTab, sceneList, activeSceneId, applyScene, renderOffBg, libLoad, presentLibrary
  } = app;
  // ---------------------------------------------------------------- AI producer: name it, talk to it, it runs the show
  S.aiName = store.get('aiName', 'Sam');
  S.aiWake = false;
  S.aiStatus = 'idle';
  const AI_STATE = { idle: 'Producer controls', listening: 'Listening…', thinking: 'Thinking…', speaking: 'Speaking' };
  function setAiStatus(st) {
    S.aiStatus = st;
    for (const id of ['#cmdBar', '#aiDock', '#aiHead']) $(id).dataset.status = st;
    $('#cmdState').textContent = AI_STATE[st];
    $('#aiMic').setAttribute('aria-pressed', st === 'listening'); $('#cmdMic').setAttribute('aria-pressed', st === 'listening');
    renderAIPanel();
  }
  function renderProducerUI() {
    const host = isHost();
    $('#cmdInput').placeholder = 'Status; open controller, layouts, chat; open polls (manual)';
    $('#aiInput').placeholder = 'Status; open controller, layouts, chat; open polls (manual)';
    $('#aiWakeHint').textContent = 'Dojo wake word unavailable.';
    for (const id of ['#cmdName', '#aiTitle', '#aiDockName']) $(id).textContent = 'Producer';
    $('#aiDock').hidden = !host || !S.studio;
    if (!host || !S.studio) setCmd(false);
    if (document.activeElement !== $('#aiName')) $('#aiName').value = S.aiName;
    $('#aiWake').checked = false;
    $('#aiWake').disabled = true;
    const v = voiceMode();
    $$('#aiVoiceSeg button').forEach((b) => b.classList.toggle('on', b.dataset.voice === v));
    $('#aiVoiceNameRow').hidden = !['gemini', 'gemini-podcast', 'openai'].includes(v);
    $('#aiVoiceTest').hidden = v === 'off';
    renderVoiceNames();
    $('#aiVoiceName').value = voiceName();
    $('#aiVoiceNote').textContent = 'Dojo voice unavailable. Manual broadcasting is unchanged.';
  }
  $('#aiName').addEventListener('input', (e) => {
    S.aiName = e.target.value.trim().slice(0, 20) || 'Sam';
    store.set('aiName', S.aiName);
    window.gatherCloud?.updateProfilePrefs?.({ aiName: S.aiName }).catch(() => {});
    renderProducerUI(); renderAILog();
  });
  $('#aiWake').onchange = (e) => { S.aiWake = false; e.target.checked = false; toast('Dojo wake word is not connected yet.', { err: true }); };
  $$('#aiVoiceSeg button').forEach((b) => b.addEventListener('click', () => {
    store.set('aiVoice', b.dataset.voice);
    window.gatherCloud?.updateProfilePrefs?.({ aiVoice: b.dataset.voice }).catch(() => {});
    renderProducerUI();
  }));
  $('#aiVoiceName').onchange = (e) => {
    const key = geminiVoiceMode() ? 'aiVoiceName:gemini' : elevenVoice() ? 'aiVoiceName:eleven' : 'aiVoiceName';
    store.set(key, e.target.value);
    window.gatherCloud?.updateProfilePrefs?.({ aiVoiceName: e.target.value }).catch(() => {});
  };
  // Gemini 3.8 TTS is the default stream voice when available; falls back to browser voice otherwise.
  function voiceMode() { return 'off'; }
  function geminiVoiceMode() {
    const m = voiceMode();
    return m === 'gemini' || m === 'gemini-podcast' || (m === 'openai' && !store.get('aiKey:openai', '') && S.houseVoice?.provider === 'gemini');
  }
  function elevenVoice() { return !geminiVoiceMode() && !store.get('aiKey:openai', '') && S.houseVoice?.provider === 'elevenlabs'; }
  function voiceName() {
    if (geminiVoiceMode()) return store.get('aiVoiceName:gemini', 'Zephyr');
    return elevenVoice() ? store.get('aiVoiceName:eleven', 'rachel') : store.get('aiVoiceName', 'coral');
  }
  function renderVoiceNames() {
    const list = geminiVoiceMode()
      ? [['Zephyr', 'Zephyr · warm co-host'], ['Kore', 'Kore · crisp studio'], ['Puck', 'Puck · upbeat lively'], ['Charon', 'Charon · calm steady'], ['Fenrir', 'Fenrir · deep broadcast']]
      : elevenVoice()
        ? [['rachel', 'Rachel · warm'], ['sarah', 'Sarah · bright'], ['elli', 'Elli · young'], ['adam', 'Adam · deep'], ['josh', 'Josh · friendly'], ['antoni', 'Antoni · smooth']]
        : [['coral', 'Coral · warm'], ['sage', 'Sage · calm'], ['ash', 'Ash · clear'], ['ballad', 'Ballad · soft'], ['verse', 'Verse · lively'], ['nova', 'Nova · bright'], ['alloy', 'Alloy · neutral'], ['echo', 'Echo · low'], ['fable', 'Fable · British'], ['onyx', 'Onyx · deep'], ['shimmer', 'Shimmer · light']];
    const sel = $('#aiVoiceName'), key = list.map((x) => x[0]).join();
    if (sel.dataset.list !== key) { sel.dataset.list = key; replaceKids(sel, ...list.map(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; return o; })); }
    sel.value = voiceName();
  }
  renderVoiceNames();
  $('#aiVoiceTest').onclick = () => speak(`Hi, I'm ${S.aiName}. Ready when you are.`);
  // The command bar floats over the stage only while you're using it: open it from the dock or with "/".
  function setCmd(open) {
    const bar = $('#cmdBar');
    if (bar.hidden === !open) return;
    bar.hidden = !open; $('#aiDock').setAttribute('aria-expanded', open);
    if (open) { $('#cmdInput').focus(); } else if (bar.contains(document.activeElement)) $('#aiDock').focus();
  }
  $('#aiDock').onclick = () => setCmd($('#cmdBar').hidden);
  $('#cmdClose').onclick = () => setCmd(false);
  $('#cmdBar').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); setCmd(false); } });
  $('#cmdForm').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#cmdInput').value; askProducer(v); });
  function pushToTalk() {
    toast('Dojo voice is not connected yet.', { err: true });
  }
  $('#cmdMic').onclick = () => pushToTalk('#cmdInput');
  $('#aiMic').onclick = () => pushToTalk('#aiInput');
  $('#cmdShow').onclick = () => {
    const p = S.pendingOpen;
    if (!p) return;
    if (p.step === 'open') {
      window.open(p.url, 'gather-share', 'popup,width=1280,height=760');
      p.step = 'share';
      $('#cmdShow').textContent = 'Now share that window';
    } else {
      S.pendingOpen = null; $('#cmdShow').hidden = true;
      presentScreen();
    }
  };
  function offerOpen(url, label) {
    S.pendingOpen = { url, label: label || url, step: 'open' };
    setCmd(true);
    $('#cmdShow').hidden = false;
    $('#cmdShow').textContent = `Open “${String(label || new URL(url).hostname).slice(0, 40)}”`;
    $('#cmdShow').dataset.tip = url;
  }
  function findScene(name) {
    const n = String(name || '').toLowerCase().trim();
    const list = sceneList();
    return list.find((s) => String(s?.name || '').toLowerCase() === n) || list.find((s) => String(s?.name || '').toLowerCase().includes(n) || n.includes(String(s?.name || '').toLowerCase()));
  }
  function findLib(name) {
    const n = String(name || '').toLowerCase().trim();
    return S.library.find((i) => String(i?.name || '').toLowerCase() === n) || S.library.find((i) => String(i?.name || '').toLowerCase().includes(n) || n.includes(String(i?.name || '').toLowerCase()));
  }
  function producerCtx() {
    const sc = sceneList().find((x) => x.id === activeSceneId());
    return {
      name: S.aiName,
      scenes: sceneList().map((s) => s.name),
      library: S.library.map((i) => ({ name: i.name, kind: i.kind })),
      now: `scene: ${sc?.name || 'custom'}; presenting: ${S.local.pres ? S.local.pres.kind + ' ' + S.local.pres.name : 'nothing'}; banner: ${S.state.banner?.text || 'none'}; people: ${participants().map((p) => p.name).join(', ')}`,
    };
  }
  async function runActions(actions) {
    for (const a of actions || []) {
      try {
        if (a.type === 'scene') { const sc = findScene(a.name); if (sc) applyScene(sc); else toast(`No scene called “${a.name}”.`); }
        else if (a.type === 'present') { const it = findLib(a.name); if (it) await presentLibrary(it); else toast(`“${a.name}” isn’t in your media library.`); }
        else if (a.type === 'stop') stopPresentation();
        else if (a.type === 'banner') setStage({ banner: { id: uid(), text: String(a.text || '').slice(0, 120), sub: String(a.sub || '').slice(0, 120) } });
        else if (a.type === 'hide_banner') setStage({ banner: null });
        else if (a.type === 'countdown') {
          const m = Math.max(1, Math.min(120, Number(a.minutes) || 5));
          const els = elementsCopy().filter((e) => !(e.type === 'timer' && e.mode === 'countdown'));
          els.push(withDefaults({ type: 'timer', mode: 'countdown', target: Date.now() + m * 60000 }));
          setStage({ elements: els });
        } else if (a.type === 'spotlight') {
          const aiSpotlight = {
            head: String(a.head || '').slice(0, 100),
            bullets: Array.isArray(a.bullets) ? a.bullets.map((x) => String(x || '').slice(0, 160)).filter(Boolean).slice(0, 6) : [],
            links: Array.isArray(a.links) ? a.links.filter((l) => l?.url).slice(0, 4) : [],
            updatedAt: Date.now(),
          };
          setStage({ aiSpotlight });
        } else if (a.type === 'open' && /^https?:\/\//i.test(String(a.url || ''))) offerOpen(String(a.url), a.label);
      } catch (e) { toast(e.message, { err: true }); }
    }
  }
  /** The first sentence or two: what gets read aloud from a longer on-screen answer. */
  function spokenPart(text) {
    const t = plainMd(text).replace(/\s+/g, ' ').trim();
    const m = t.match(/^(.{20,260}?[.!?])(\s|$)/);
    return m ? m[1] : t.slice(0, 260);
  }
  const typedProducer = createDojoProducerPreview({credentials:creds,
    confirmedHost:()=>S.phase==='online'&&!!S.studio&&!!S.id&&!!S.tok&&S.host===S.id,
    navigate:setTab,toast,confirmAction:message=>window.confirm(message)});
  async function askProducer(text) {
    if (!String(text || '').trim()) return;
    return typedProducer.ask(text);
  }
  async function askStageVision() {
    toast('Dojo stage vision is not connected yet.', { err: true });
    return false;
  }
  // Voice out: Gemini 3.8 TTS or OpenAI voice goes into the stream mix; browser voice is host-only.
  async function speak() { return false; }
  function bestDeviceVoice() {
    const all = speechSynthesis.getVoices().filter((x) => /^en(-|_|$)/i.test(x.lang));
    const score = (x) => (/natural|neural/i.test(x.name) ? 50 : 0) + (/premium|enhanced/i.test(x.name) ? 40 : 0) + (/^google/i.test(x.name) ? 30 : 0)
      + (/aria|jenny|guy|ava|andrew|emma|brian|samantha|serena|daniel|karen|moira/i.test(x.name) ? 15 : 0) + (/en-us/i.test(x.lang) ? 5 : 0) + (x.localService ? 0 : 3)
      - (/compact|espeak|zira|david|fred|albert|bad news|bells|boing|bubbles|cellos|jester|organ|trinoids|whisper|zarvox|wobble/i.test(x.name) ? 60 : 0);
    return all.sort((a, b) => score(b) - score(a))[0] || null;
  }
  async function deviceSpeak(text) {
    if (!speechSynthesis.getVoices().length) await new Promise((r) => { speechSynthesis.addEventListener('voiceschanged', r, { once: true }); setTimeout(r, 1200); });
    const voice = bestDeviceVoice();
    const parts = String(text).replace(/\$(\d+(?:\.\d\d)?)/g, '$1 dollars').match(/[^.!?]+[.!?]*\s*/g) || [text];
    speechSynthesis.cancel();
    for (const p of parts) {
      if (!p.trim()) continue;
      await new Promise((r) => {
        const u = new SpeechSynthesisUtterance(p.trim());
        if (voice) { u.voice = voice; u.lang = voice.lang; }
        u.rate = 1.04; u.pitch = 1;
        u.onend = r; u.onerror = r; speechSynthesis.speak(u);
        setTimeout(r, 15000);
      });
    }
  }
  function aiVoiceLevel() {
    const an = S.aiAnalyser;
    if (!an) return S.aiStatus === 'speaking' ? .4 + .3 * Math.abs(Math.sin(performance.now() / 160)) : 0;
    const b = new Float32Array(an.fftSize); an.getFloatTimeDomainData(b);
    let s = 0; for (const v of b) s += v * v; return Math.min(1, Math.sqrt(s / b.length) * 6);
  }
  function drawOrb(cx, cy, r, t) {
    const lv = aiVoiceLevel(), st = S.aiStatus;
    const pulse = st === 'thinking' ? .08 * Math.sin(t / 140) : st === 'listening' ? .06 * Math.sin(t / 260) : lv * .25;
    const rr2 = r * (1 + pulse);
    const glow = g.createRadialGradient(cx, cy, rr2 * .4, cx, cy, rr2 * 2.2);
    glow.addColorStop(0, hexA(S.state.brand.color, .45)); glow.addColorStop(1, hexA(S.state.brand.color, 0));
    g.fillStyle = glow; g.beginPath(); g.arc(cx, cy, rr2 * 2.2, 0, Math.PI * 2); g.fill();
    const a = t / 900;
    const og = g.createLinearGradient(cx + Math.cos(a) * rr2, cy + Math.sin(a) * rr2, cx - Math.cos(a) * rr2, cy - Math.sin(a) * rr2);
    og.addColorStop(0, mixHex(accentOf(), '#ffffff', 0.35)); og.addColorStop(.5, accentOf()); og.addColorStop(1, mixHex(accentOf(), '#000000', 0.35));
    g.fillStyle = og; g.beginPath(); g.arc(cx, cy, rr2, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1.5; g.beginPath(); g.arc(cx, cy, rr2, 0, Math.PI * 2); g.stroke();
  }

  // ---------------------------------------------------------------- one speech recogniser for captions and the AI
  const speechHub = { rec: null, lang: '', ptt: false, armed: 0, target: '#cmdInput', permDenied: false, permWarned: false, timer: 0, retries: 0 };
  function resetSpeechPermission() {
    speechHub.permDenied = false;
    speechHub.permWarned = false;
    speechHub.retries = 0;
  }
  function speechWanted() {
    if (speechHub.permDenied) return { caps: false, ai: false, any: false, lang: 'en-US' };
    const c = S.state.captions || {};
    const caps = false; // Browser recognition is not a qualified Dojo path.
    const ai = false; // never listen outside a studio
    return { caps, ai, any: caps || ai, lang: c.on ? (c.lang || 'en-US') : 'en-US' };
  }
  function syncCaptions() {
    // If the user just granted live mic audio, clear any earlier permission block so captions/wake can recover.
    if (speechHub.permDenied && S.local.audio && S.local.micOn) resetSpeechPermission();
    const w = speechWanted();
    cap.want = w.caps;
    if (!w.any) { stopSpeech(); return; }
    if (speechHub.rec && speechHub.lang === w.lang) return;
    stopSpeech(); startSpeech(w.lang);
  }
  function startSpeech(lang) {
    if (speechHub.permDenied) return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { if (!cap.warned && cap.want) { cap.warned = true; toast('Your browser can’t transcribe speech, so your captions won’t show. Chrome and Edge can.'); } return; }
    const r = new SR();
    r.continuous = true; r.interimResults = true; r.lang = lang; speechHub.lang = lang;
    r.onstart = () => { speechHub.retries = 0; };
    r.onresult = (e) => {
      speechHub.retries = 0;
      let interim = '', fin = '';
      for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript; if (e.results[i].isFinal) fin += t; else interim += t; }
      const text = (fin || interim).trim();
      if (!text) return;
      if (cap.want) { showCaption(S.id, S.name || 'You', text, !!fin); sendCaption(text, !!fin); }
      if (speechHub.ptt) {
        const box = $(speechHub.target || '#cmdInput');
        box.value = text;
        if (fin) { speechHub.ptt = false; box.value = ''; autoGrow(box); syncCaptions(); setAiStatus('idle'); askProducer(fin.trim()); }
        return;
      }
      if (S.aiWake && fin) {
        const name = S.aiName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const m = fin.trim().match(new RegExp(`^(?:hey|ok|okay|yo)?[\\s,]*${name}[\\s,.!?]*(.*)$`, 'i'));
        if (m) { if (m[1].trim()) askProducer(m[1].trim()); else { speechHub.armed = Date.now() + 7000; setAiStatus('listening'); } }
        else if (speechHub.armed > Date.now()) { speechHub.armed = 0; askProducer(fin.trim()); }
      }
    };
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        speechHub.permDenied = true;
        cap.want = false;
        speechHub.ptt = false;
        if (S.aiWake) {
          S.aiWake = false;
          const wk = $('#aiWake');
          if (wk) wk.checked = false;
        }
        stopSpeech();
        setAiStatus('idle');
        if (!speechHub.permWarned) {
          speechHub.permWarned = true;
          toast('Speech recognition needs microphone permission. Enable mic access, then turn Captions or Wake Word back on.', { err: true });
        }
      } else if (e.error === 'audio-capture' || e.error === 'network') {
        speechHub.retries++;
        if (speechHub.retries >= 4) stopSpeech();
      }
    };
    r.onend = () => {
      if (speechHub.permDenied || speechHub.rec !== r || !speechWanted().any) return;
      clearTimeout(speechHub.timer);
      const delay = Math.min(8000, 350 * Math.pow(2, Math.min(4, speechHub.retries)));
      speechHub.timer = setTimeout(() => {
        if (speechHub.permDenied || speechHub.rec !== r || !speechWanted().any) return;
        try { r.start(); } catch { speechHub.retries++; }
      }, delay);
    };
    speechHub.rec = r;
    try { r.start(); } catch { stopSpeech(); }
  }
  function stopSpeech() {
    clearTimeout(speechHub.timer);
    speechHub.timer = 0;
    const r = speechHub.rec;
    speechHub.rec = null;
    if (r) {
      r.onend = null;
      r.onerror = null;
      try { r.stop(); } catch {}
    }
  }

  libLoad();
  renderOffBg();

  return { renderProducerUI, renderVoiceNames, setCmd, offerOpen, askProducer, askStageVision, drawOrb, speechHub, syncCaptions };
}
