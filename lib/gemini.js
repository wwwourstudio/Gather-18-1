// Server-side Google Gemini integration powered by the official @google/genai SDK.
// Separates default v1 clients (generateContent, embedContent) from dedicated v1beta clients
// (Live API BidiGenerateContent, TTS speechConfig/speechMetadata, Decisions API, Interactions API).

const zlib = require('node:zlib');
const { GoogleGenAI, Modality, ThinkingLevel, Type } = require('@google/genai');
const { WebSocketServer } = require('ws');
const db = require('./db');

const MODELS = {
  text: process.env.GEMINI_TEXT_MODEL || 'gemini-4-hydrogen',
  pro: process.env.GEMINI_PRO_MODEL || 'gemini-4-neon',
  deep: process.env.GEMINI_DEEP_MODEL || 'gemini-4-carbon',
  lite: process.env.GEMINI_LITE_MODEL || 'gemini-3.1-flash-lite',
  embed: 'gemini-embedding-2',
  decision: 'gemini-decision-1',
  image: process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-lite-image',
  imagePro: 'gemini-nano-banana-2.1',
  musicClip: 'lyria-3-clip-preview',
  musicPro: 'lyria-3-pro-preview',
  video: 'gemini-omni-1.2-flash',
  research: 'deep-research-preview-04-2026',
  stt: 'gemini-3.5-transcribe',
  ttsLite: 'gemini-3.8-flash-lite-tts',
  ttsExpressive: 'gemini-3.8-flash-tts',
  liveCohost: 'gemini-4-live',
  liveTranscribe: 'gemini-3.5-transcribe-live',
  liveTranslate: 'gemini-4-live-translate',
};

const GEMINI_VOICES = ['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir'];
const CLIENT_CACHE = new Map();

function getServerGeminiKey() {
  return String(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
}

/** Scrub API keys, OAuth tokens, and query-string secrets from error strings and logs. */
function redactSecrets(input) {
  return String(input ?? '')
    .replace(/\bAIza[0-9A-Za-z_-]{15,}\b/g, '[REDACTED]')
    .replace(/\bsk-(?:ant-|proj-)?[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]')
    .replace(/\bya29\.[0-9A-Za-z._-]{16,}\b/g, '[REDACTED]')
    .replace(/\bghp_[0-9A-Za-z]{20,}\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s"'<>]+/gi, '$1[REDACTED]');
}

function getCachedClient(apiKey, apiVersion = 'v1') {
  const key = String(apiKey || getServerGeminiKey()).trim();
  if (!key) return null;
  const cacheKey = `${apiVersion}:${key}`;
  if (CLIENT_CACHE.has(cacheKey)) return CLIENT_CACHE.get(cacheKey);
  const opts = {
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  };
  if (apiVersion === 'v1beta') opts.apiVersion = 'v1beta';
  const client = new GoogleGenAI(opts);
  if (CLIENT_CACHE.size > 32) {
    const first = CLIENT_CACHE.keys().next().value;
    if (first) CLIENT_CACHE.delete(first);
  }
  CLIENT_CACHE.set(cacheKey, client);
  return client;
}

function createGeminiClient(apiKey) {
  return getCachedClient(apiKey, 'v1');
}

function createGeminiV1BetaClient(apiKey) {
  return getCachedClient(apiKey, 'v1beta');
}

function normalizeVoice(voice) {
  const v = String(voice || '').trim();
  const match = GEMINI_VOICES.find((x) => x.toLowerCase() === v.toLowerCase());
  return match || 'Zephyr';
}

function extractGroundingSources(response) {
  const chunks = response?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
  const seen = new Set();
  const sources = [];
  for (const c of chunks) {
    const uri = c?.web?.uri;
    if (!uri || !/^https?:\/\//i.test(uri) || seen.has(uri)) continue;
    seen.add(uri);
    sources.push({
      uri,
      title: String(c?.web?.title || uri.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]).slice(0, 80),
    });
    if (sources.length >= 6) break;
  }
  return sources;
}

/** Generate text with optional Google Search grounding, reasoning tier, and/or multimodal image frame. */
async function generateText({ apiKey, model, reasoning = 'fast', systemInstruction, messages, useSearch = false, responseMimeType, maxOutputTokens, imageDataUrl }) {
  const ai = createGeminiClient(apiKey);
  if (!ai) throw new Error('Gemini API key is not configured on the server.');
  const tierModel = reasoning === 'deep'
    ? MODELS.deep
    : reasoning === 'pro'
      ? MODELS.pro
      : MODELS.text;
  const useModel = String(model || '').trim() || tierModel;

  const contents = (Array.isArray(messages) ? messages : [{ role: 'user', text: String(messages || '') }]).map((m) => ({
    role: m.role === 'assistant' || m.role === 'model' ? 'model' : 'user',
    parts: [{ text: String(m.text || '') }],
  }));

  if (imageDataUrl) {
    const match = String(imageDataUrl).match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
    if (match && contents.length) {
      contents[contents.length - 1].parts.unshift({
        inlineData: { mimeType: match[1], data: match[2] },
      });
    }
  }

  const config = {};
  if (systemInstruction) config.systemInstruction = systemInstruction;
  if (maxOutputTokens) config.maxOutputTokens = maxOutputTokens;
  if (responseMimeType && !useSearch) config.responseMimeType = responseMimeType;
  if (useSearch) config.tools = [{ googleSearch: {} }];
  if (reasoning === 'deep') config.thinkingConfig = { thinkingLevel: ThinkingLevel.HIGH };
  else if (reasoning === 'pro') config.thinkingConfig = { thinkingLevel: ThinkingLevel.MEDIUM };

  const response = await ai.models.generateContent({
    model: useModel,
    contents,
    config,
  });

  return {
    text: String(response?.text || ''),
    sources: useSearch ? extractGroundingSources(response) : [],
    model: useModel,
  };
}

/** Analyze a live stage screenshot (JPEG/PNG data URL) with Gemini Vision (gemini-4-hydrogen). */
async function analyzeStageFrame({ apiKey, imageDataUrl, prompt, studioContext = '' }) {
  const ai = createGeminiClient(apiKey);
  if (!ai) throw new Error('Gemini API key is not configured on the server.');
  const match = String(imageDataUrl || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) throw new Error('A valid stage image frame is required.');

  const userPrompt = String(prompt || 'Describe what is on the live stage right now and suggest one crisp broadcast improvement or talking point.').slice(0, 1200);
  const systemInstruction = [
    'You are Sam, the live broadcast producer and visual director in gather studio.',
    'Analyze the live stage frame concisely (under 85 words, plain sentences, no markdown headings).',
    'Point out framing, lighting, slide readability, or on-screen details the host can act on immediately.',
    studioContext ? `Studio state: ${String(studioContext).slice(0, 300)}` : '',
  ].filter(Boolean).join('\n');

  const response = await ai.models.generateContent({
    model: MODELS.text,
    contents: [
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType: match[1], data: match[2] } },
          { text: userPrompt },
        ],
      },
    ],
    config: { systemInstruction, maxOutputTokens: 320 },
  });

  return { text: String(response?.text || '').trim(), model: MODELS.text };
}

/**
 * Evaluate live studio speaker transitions for high engagement using Gemini (gemini-4-hydrogen)
 * with structured JSON output. Used by the studio AI Highlight Agent to decide when to auto-generate
 * a 30-second Smart Highlight clip.
 */
async function evaluateSpeakerTransition({
  apiKey,
  transitions = [],
  activeSpeakers = [],
  transcript = [],
  chatVelocity = 0,
  title = 'Live Studio',
  sensitivity = 'balanced',
}) {
  const ai = createGeminiClient(apiKey);
  if (!ai) {
    const err = new Error('Gemini API key is not configured on the server.');
    err.status = 503;
    throw err;
  }

  const sens = ['high', 'balanced', 'selective'].includes(sensitivity) ? sensitivity : 'balanced';
  const cleanTransitions = (Array.isArray(transitions) ? transitions : []).slice(-8).map((t) => ({
    from: String(t?.from || 'Speaker A').slice(0, 40),
    to: String(t?.to || 'Speaker B').slice(0, 40),
    gapMs: Math.max(0, Math.round(Number(t?.gapMs) || 0)),
    overlap: !!t?.overlap,
    energy: Math.round(Math.max(0, Math.min(1, Number(t?.energy) || 0)) * 100),
  }));
  const cleanSpeakers = (Array.isArray(activeSpeakers) ? activeSpeakers : []).slice(0, 8).map((s) => ({
    name: String(s?.name || 'Speaker').slice(0, 40),
    level: Math.round(Math.max(0, Math.min(1, Number(s?.level) || 0)) * 100),
  }));
  const cleanTranscript = (Array.isArray(transcript) ? transcript : []).slice(-10).map((t) => (
    `${String(t?.speaker || 'Speaker').slice(0, 32)}: ${String(t?.text || '').slice(0, 180)}`
  ));

  const systemInstruction = [
    'You are the autonomous Smart Highlights AI Agent inside gather live broadcast studio.',
    'Monitor speaker transitions, vocal energy, overlapping banter, chat bursts, and recent spoken lines.',
    'Decide whether the latest speaker handoff represents a high-engagement moment worthy of a 30-second highlight clip.',
    `Sensitivity setting: "${sens}".`,
    '- high: clip lively handoffs, quick reactions, or energetic speaker switches (threshold score >= 55).',
    '- balanced: clip clear high-engagement transitions, banter, strong quotes, or chat surges (threshold score >= 68).',
    '- selective: clip only standout debates, punchy reveals, rapid multi-speaker exchanges, or big reactions (threshold score >= 80).',
    'Write a crisp, natural broadcast clip title (<= 48 chars, no hashtags or emojis) and a one-sentence summary (<= 135 chars).',
  ].join('\n');

  const prompt = [
    `Show title: ${String(title || 'Live Studio').slice(0, 80)}`,
    `Recent speaker transitions (most recent last): ${JSON.stringify(cleanTransitions)}`,
    `Active stage speakers: ${JSON.stringify(cleanSpeakers)}`,
    `Chat & reaction bursts in last 30s: ${Math.max(0, Math.round(Number(chatVelocity) || 0))}`,
    cleanTranscript.length ? `Recent spoken lines:\n${cleanTranscript.join('\n')}` : 'Recent spoken lines: (none transcribed yet — judge from speaker transition energy and cadence)',
  ].join('\n');

  const response = await ai.models.generateContent({
    model: MODELS.text,
    contents: prompt,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          shouldClip: {
            type: Type.BOOLEAN,
            description: 'True when the speaker transition meets the engagement bar for a 30-second highlight clip.',
          },
          score: {
            type: Type.INTEGER,
            description: 'Engagement score from 0 to 100.',
          },
          title: {
            type: Type.STRING,
            description: 'Short broadcast highlight title, 3 to 6 words, max 48 characters.',
          },
          summary: {
            type: Type.STRING,
            description: 'Concise 1-sentence summary of the speaker handoff moment, max 135 characters.',
          },
          reason: {
            type: Type.STRING,
            description: 'Brief 2-4 word reason such as Rapid handoff, Lively banter, or High-energy turn.',
          },
        },
        required: ['shouldClip', 'score', 'title', 'summary', 'reason'],
      },
    },
  });

  const parsed = JSON.parse(String(response?.text || '{}').trim() || '{}');
  return {
    shouldClip: !!parsed.shouldClip,
    score: Math.max(0, Math.min(100, Math.round(Number(parsed.score) || 0))),
    title: String(parsed.title || 'Speaker Highlight').trim().slice(0, 52),
    summary: String(parsed.summary || 'High-engagement speaker transition captured on stage.').trim().slice(0, 140),
    reason: String(parsed.reason || 'Speaker handoff').trim().slice(0, 40),
    model: MODELS.text,
  };
}

/** Clamp a summary cleanly to at most 50 characters without cutting mid-word when possible. */
function clampSummary50(raw) {
  const s = String(raw || '').replace(/[\r\n\t]+/g, ' ').replace(/^["'“”]+|["'“”]+$/g, '').replace(/\s+/g, ' ').trim();
  if (s.length <= 50) return s;
  const cut = s.slice(0, 50);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace >= 28) return cut.slice(0, lastSpace).replace(/[,;:\-–—]+$/, '').trim();
  return cut.trim();
}

/**
 * Generate a 50-character scene summary and extract participant names from the show transcript
 * using Gemini (gemini-4-hydrogen) with structured JSON output.
 */
async function generateSceneRecap({
  apiKey,
  activeScene = 'Studio',
  layout = '',
  presenting = false,
  mediaTitle = '',
  banner = '',
  poll = '',
  featured = '',
  speakers = [],
  stageParticipants = [],
  backstageParticipants = [],
  recentChat = [],
  transcript = [],
  showTitle = '',
}) {
  const ai = createGeminiClient(apiKey);
  if (!ai) {
    const err = new Error('Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.');
    err.status = 503;
    throw err;
  }

  const cleanNameList = (raw) => {
    const seenLocal = new Set();
    const out = [];
    for (const item of (Array.isArray(raw) ? raw : [])) {
      const name = String(typeof item === 'object' ? (item?.name || '') : item || '')
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, 40);
      if (!name) continue;
      const key = name.toLowerCase();
      if (seenLocal.has(key)) continue;
      seenLocal.add(key);
      out.push(name);
      if (out.length >= 12) break;
    }
    return out;
  };

  const activeStageRows = (Array.isArray(stageParticipants) ? stageParticipants : [])
    .map((p) => {
      if (typeof p === 'string') return { name: p.trim().slice(0, 40), desc: p.trim().slice(0, 40) };
      const name = String(p?.name || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 40);
      if (!name) return null;
      const flags = [];
      if (p.isHost) flags.push('host');
      if (p.sharing) flags.push('sharing screen');
      else if (p.cam) flags.push('cam on');
      if (p.mic) flags.push('mic on');
      return { name, desc: flags.length ? `${name} (${flags.join(', ')})` : name };
    })
    .filter(Boolean)
    .slice(0, 12);

  const activeStageNames = cleanNameList(activeStageRows.map((r) => r.name));
  const backstageNames = cleanNameList(backstageParticipants);
  const cleanSpeakers = cleanNameList([...activeStageNames, ...(Array.isArray(speakers) ? speakers : [])]);

  let transcriptLines = [];
  if (typeof transcript === 'string') {
    transcriptLines = transcript
      .split(/\r?\n/)
      .map((line) => line.trim().slice(0, 260))
      .filter(Boolean)
      .slice(-40);
  } else if (Array.isArray(transcript)) {
    transcriptLines = transcript
      .slice(-40)
      .map((t) => {
        if (typeof t === 'string') return t.trim().slice(0, 260);
        const spk = String(t?.speaker || '').trim().slice(0, 36);
        const txt = String(t?.text || '').trim().slice(0, 220);
        if (!txt) return '';
        return spk ? `${spk}: ${txt}` : txt;
      })
      .filter(Boolean);
  }

  const chatLines = (Array.isArray(recentChat) ? recentChat : [])
    .slice(-16)
    .map((m) => {
      if (typeof m === 'string') return m.trim().slice(0, 180);
      const who = String(m?.name || 'Viewer').trim().slice(0, 32);
      const txt = String(m?.text || '').trim().slice(0, 140);
      if (!txt) return '';
      return `${who}: ${txt}`;
    })
    .filter(Boolean);

  const systemInstruction = [
    'You are the live broadcast producer inside gather studio helping the host save the current studio setup as a reusable scene.',
    'Analyze the current stage context (active participants on stage, layout, banner, media/screen share, featured chat, poll, and recent transcript/captions) to produce:',
    '1. summary: A punchy, complete scene summary STRICTLY 50 characters or fewer (target 30-48 chars). Capture what this scene & stage setup is about. No surrounding quotes, no emojis, no hashtags, no trailing ellipsis.',
    '2. participants: Every active participant currently on stage PLUS anyone actively speaking in the stage context/transcript. Deduplicate names, preserve proper capitalization, and exclude generic labels like "Speaker", "Viewer", or "Host" when real names exist.',
    '3. title: A crisp 2-4 word reusable scene name (max 38 chars).',
  ].join('\n');

  const prompt = [
    showTitle ? `Show title: ${String(showTitle).trim().slice(0, 80)}` : '',
    `Active scene preset: ${String(activeScene || 'Studio').trim().slice(0, 40)}${layout ? ` · layout=${String(layout).trim().slice(0, 24)}` : ''}${presenting ? ' (screen/media presentation active)' : ''}`,
    mediaTitle ? `Active presented media: ${String(mediaTitle).trim().slice(0, 80)}` : '',
    banner ? `On-stage banner: ${String(banner).trim().slice(0, 120)}` : '',
    featured ? `Featured viewer comment on stage: ${String(featured).trim().slice(0, 140)}` : '',
    poll ? `Active poll on stage: ${String(poll).trim().slice(0, 120)}` : '',
    activeStageRows.length
      ? `Active participants on stage: ${activeStageRows.map((r) => r.desc).join(', ')}`
      : `Stage roster: ${cleanSpeakers.length ? cleanSpeakers.join(', ') : 'None listed'}`,
    backstageNames.length ? `Connected backstage (off-stage): ${backstageNames.join(', ')}` : '',
    transcriptLines.length
      ? `Spoken transcript / captions (most recent):\n${transcriptLines.join('\n')}`
      : 'Spoken transcript: (no spoken captions captured yet — summarize directly from the active stage context, layout, media, banner, and active stage participants)',
    chatLines.length ? `Recent chat context:\n${chatLines.join('\n')}` : '',
  ].filter(Boolean).join('\n');

  let response = null;
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      response = await ai.models.generateContent({
        model: MODELS.text,
        contents: prompt,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: {
                type: Type.STRING,
                description: 'Short 2 to 4 word scene preset name, max 38 characters.',
              },
              summary: {
                type: Type.STRING,
                description: 'Concise scene summary STRICTLY 50 characters or fewer.',
              },
              participants: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Active participants extracted from stage context and transcript.',
              },
            },
            required: ['title', 'summary', 'participants'],
          },
        },
      });
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      const code = Number(e?.status || e?.code || 0);
      if (attempt === 0 && (code === 0 || code >= 500)) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      break;
    }
  }
  if (lastErr) throw lastErr;

  const rawText = String(response?.text || '').trim();
  let parsed = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const match = rawText.match(/\{[\s\S]*\}/);
    if (match) parsed = JSON.parse(match[0]);
  }
  if (!parsed || typeof parsed !== 'object') {
    const err = new Error('Gemini returned an unexpected recap format. Try again.');
    err.status = 502;
    throw err;
  }

  const summary = clampSummary50(parsed.summary || parsed.desc || '');
  const title = String(parsed.title || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 40);
  const modelList = Array.isArray(parsed.participants) ? parsed.participants : [];
  const participants = cleanNameList([...activeStageNames, ...modelList]);
  if (!participants.length && cleanSpeakers.length) {
    participants.push(...cleanSpeakers.slice(0, 12));
  }

  return {
    title,
    summary,
    desc: summary,
    participants,
    model: MODELS.text,
  };
}

/** Transcribe recorded audio using gemini-3.5-transcribe (v1beta/v1 compatible). */
async function transcribeAudio({ apiKey, mimeType, base64Data }) {
  const ai = createGeminiV1BetaClient(apiKey);
  if (!ai) throw new Error('Gemini API key is not configured on the server.');
  const response = await ai.models.generateContent({
    model: MODELS.stt,
    contents: {
      parts: [
        { inlineData: { mimeType, data: base64Data } },
        { text: 'Transcribe this spoken audio verbatim. Return only the transcript text.' },
      ],
    },
  });
  return String(response?.text || '').trim().slice(0, 2000);
}

/** Synthesize speech using Gemini 3.8 TTS (v1beta required for speechMetadata & speechConfig). */
async function synthesizeSpeech({ apiKey, text, voice = 'Zephyr', expressive = false }) {
  const ttsAi = createGeminiV1BetaClient(apiKey);
  if (!ttsAi) throw new Error('Gemini API key is not configured on the server.');
  const input = String(text || '').trim().slice(0, 1500);
  if (!input) throw new Error('Nothing to say.');
  const voiceName = normalizeVoice(voice);
  const model = expressive ? MODELS.ttsExpressive : MODELS.ttsLite;

  const response = await ttsAi.models.generateContent({
    model,
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: input,
            speechMetadata: {
              style: expressive
                ? 'Warm, energetic live podcast co-host with natural rhythm and conversational delivery'
                : 'Clear, upbeat, natural live studio co-host',
            },
          },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName },
        },
      },
    },
  });

  const base64Audio = response?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) throw new Error('Gemini TTS did not return audio.');
  return {
    buffer: Buffer.from(base64Audio, 'base64'),
    contentType: 'audio/wav',
    model,
    voiceName,
  };
}

/** Generate or edit an image using Nano Banana / Gemini 3.1 Flash Lite Image via Interactions API (or generateContent). */
async function generateImageViaSdk({ apiKey, model, parts, aspectRatio = '16:9', quality = 'standard' }) {
  const defaultImgModel = quality === 'pro' ? MODELS.imagePro : MODELS.image;
  const useModel = String(model || '').trim() || defaultImgModel;
  const ar = aspectRatio === '1:1' ? '1:1' : '16:9';

  if (/nano-banana|3\.1-flash-lite-image/i.test(useModel)) {
    const v1beta = createGeminiV1BetaClient(apiKey);
    if (!v1beta) throw new Error('Gemini API key is not configured.');
    const arr = Array.isArray(parts) ? parts : [{ text: String(parts || '') }];
    const hasImage = arr.some((p) => p?.inlineData?.data);
    const input = hasImage
      ? arr.map((p) => (
          p?.inlineData?.data
            ? { type: 'image', data: p.inlineData.data, mime_type: p.inlineData.mimeType || 'image/png' }
            : { type: 'text', text: String(p?.text || '') }
        ))
      : String(arr.map((p) => p?.text || '').join(' ')).trim();
    const interaction = await v1beta.interactions.create({
      model: useModel,
      input,
      response_modalities: ['image', 'text'],
      generation_config: {
        image_config: {
          aspect_ratio: ar,
          image_size: '1K',
        },
      },
    });
    for (const step of interaction?.steps || []) {
      if (step?.type === 'model_output') {
        const img = (step.content || []).find((c) => c?.type === 'image' && c?.data);
        if (img?.data) {
          return {
            data: `data:${img.mime_type || 'image/png'};base64,${img.data}`,
            model: useModel,
          };
        }
      }
    }
    if (interaction?.output_image?.data) {
      return {
        data: `data:${interaction.output_image.mime_type || 'image/png'};base64,${interaction.output_image.data}`,
        model: useModel,
      };
    }
    throw new Error('Gemini image generation returned no image data.');
  }

  const ai = createGeminiClient(apiKey);
  if (!ai) throw new Error('Gemini API key is not configured.');
  const response = await ai.models.generateContent({
    model: useModel,
    contents: [{ role: 'user', parts }],
    config: {
      responseModalities: ['IMAGE'],
      imageConfig: { aspectRatio: ar },
    },
  });
  const out = (response?.candidates?.[0]?.content?.parts || []).find((x) => x?.inlineData?.data || x?.inline_data?.data);
  const inl = out?.inlineData || out?.inline_data;
  if (!inl?.data) throw new Error('Gemini image generation returned no image data.');
  return {
    data: `data:${inl.mimeType || inl.mime_type || 'image/png'};base64,${inl.data}`,
    model: useModel,
  };
}

/** Generate original music track or bumper via Lyria 3 (lyria-3-clip-preview / lyria-3-pro-preview). */
async function generateMusicTrack({ apiKey, prompt, duration = 'clip', imageDataUrl = '' }) {
  const v1beta = createGeminiV1BetaClient(apiKey);
  if (!v1beta) throw new Error('Gemini API key is not configured on the server.');
  const cleanPrompt = String(prompt || '').trim().slice(0, 1200);
  if (!cleanPrompt) throw new Error('Describe the soundtrack or music cue you want.');
  const model = duration === 'full' ? MODELS.musicPro : MODELS.musicClip;

  const imgMatch = String(imageDataUrl || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
  const contents = imgMatch
    ? {
        parts: [
          { text: cleanPrompt },
          { inlineData: { data: imgMatch[2], mimeType: imgMatch[1] } },
        ],
      }
    : cleanPrompt;

  const responseStream = await v1beta.models.generateContentStream({ model, contents });
  let audioBase64 = '';
  let lyrics = '';
  let mimeType = 'audio/wav';

  for await (const chunk of responseStream) {
    const parts = chunk?.candidates?.[0]?.content?.parts;
    if (!parts) continue;
    for (const part of parts) {
      if (part?.inlineData?.data) {
        if (!audioBase64 && part.inlineData.mimeType) mimeType = part.inlineData.mimeType;
        audioBase64 += part.inlineData.data;
      }
      if (part?.text && !lyrics) {
        lyrics = String(part.text).trim();
      }
    }
  }

  if (!audioBase64) throw new Error('Lyria did not return audio chunks.');
  return {
    audioDataUrl: `data:${mimeType};base64,${audioBase64}`,
    mimeType,
    lyrics: lyrics.slice(0, 2000),
    model,
  };
}

/** Generate, edit, or extend a video clip via Omni Flash (gemini-omni-1.2-flash). */
async function generateVideoClip({
  apiKey,
  prompt,
  imageDataUrl = '',
  aspectRatio = '16:9',
  durationSec = 8,
  resolution = '720p',
  previousInteractionId = '',
}) {
  const v1beta = createGeminiV1BetaClient(apiKey);
  if (!v1beta) throw new Error('Gemini API key is not configured on the server.');
  const cleanPrompt = String(prompt || '').trim().slice(0, 1500);
  if (!cleanPrompt) throw new Error('Describe the broadcast video clip to generate.');

  const imgMatch = String(imageDataUrl || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
  const input = imgMatch
    ? [
        { type: 'image', mime_type: imgMatch[1], data: imgMatch[2] },
        { type: 'text', text: cleanPrompt },
      ]
    : cleanPrompt;

  const clampedDur = Math.max(3, Math.min(15, Math.round(Number(durationSec) || 8)));
  const resVal = ['360p', '720p', '1080p'].includes(resolution) ? resolution : '720p';
  const params = {
    model: MODELS.video,
    input,
    background: false,
    store: true,
    stream: false,
    response_format: {
      type: 'video',
      aspect_ratio: aspectRatio === '9:16' ? '9:16' : '16:9',
      duration: `${clampedDur}s`,
      resolution: resVal,
    },
  };
  if (previousInteractionId) params.previous_interaction_id = String(previousInteractionId).trim();

  const interaction = await v1beta.interactions.create(params, { timeout: 300000 });
  let videoPart = interaction?.output_video;
  if (!videoPart?.data && Array.isArray(interaction?.steps)) {
    for (const step of interaction.steps) {
      if (step?.type === 'model_output') {
        const v = (step.content || []).find((c) => c?.type === 'video' && c?.data);
        if (v) { videoPart = v; break; }
      }
    }
  }
  if (!videoPart?.data) throw new Error('Gemini video generation returned no video output.');
  const mime = videoPart.mime_type || 'video/mp4';
  return {
    interactionId: interaction.id,
    videoDataUrl: `data:${mime};base64,${videoPart.data}`,
    mimeType: mime,
    model: MODELS.video,
  };
}

/** Extract all model_output text & chart images across interaction.steps (Deep Research requirement). */
function extractInteractionReport(interaction) {
  let text = '';
  const images = [];
  for (const step of interaction?.steps || []) {
    if (step?.type === 'model_output') {
      for (const contentItem of step.content || []) {
        if (contentItem?.type === 'text' && contentItem.text) {
          text += (text ? '\n\n' : '') + contentItem.text;
        } else if (contentItem?.type === 'image' && contentItem.data) {
          images.push(`data:${contentItem.mime_type || 'image/png'};base64,${contentItem.data}`);
        }
      }
    }
  }
  if (!text && interaction?.output_text) text = String(interaction.output_text);
  return { text: text.trim(), images: images.slice(0, 6) };
}

/** Start Deep Research background interaction (deep-research-preview-04-2026). */
async function startDeepResearch({ apiKey, prompt, collaborativePlanning = false, previousInteractionId = '' }) {
  const v1beta = createGeminiV1BetaClient(apiKey);
  if (!v1beta) throw new Error('Gemini API key is not configured on the server.');
  const cleanPrompt = String(prompt || '').trim().slice(0, 2500);
  if (!cleanPrompt) throw new Error('Enter a research topic or follow-up instruction.');

  const params = {
    agent: MODELS.research,
    input: cleanPrompt,
    background: true,
    agent_config: {
      type: 'deep-research',
      thinking_summaries: 'auto',
      collaborative_planning: !!collaborativePlanning,
      visualization: 'auto',
    },
  };
  if (previousInteractionId) params.previous_interaction_id = String(previousInteractionId).trim();

  const interaction = await v1beta.interactions.create(params);
  return {
    id: interaction.id,
    status: interaction.status || 'in_progress',
    collaborativePlanning: !!collaborativePlanning,
    agent: MODELS.research,
  };
}

/** Poll Deep Research background interaction by ID and extract all step outputs once complete. */
async function pollDeepResearch({ apiKey, interactionId }) {
  const v1beta = createGeminiV1BetaClient(apiKey);
  if (!v1beta) throw new Error('Gemini API key is not configured on the server.');
  const id = String(interactionId || '').trim();
  if (!id) throw new Error('interactionId is required.');

  const result = await v1beta.interactions.get(id);
  const extracted = result?.status === 'completed' ? extractInteractionReport(result) : { text: '', images: [] };
  return {
    id: result.id || id,
    status: result.status || 'in_progress',
    text: extracted.text,
    images: extracted.images,
    error: result.error ? redactSecrets(String(result.error)) : null,
  };
}

/** Embed text chunks or queries using gemini-embedding-2. */
async function embedTexts({ apiKey, texts = [], taskType }) {
  const ai = createGeminiClient(apiKey);
  if (!ai) {
    const err = new Error('Gemini API key is not configured on the server.');
    err.status = 503;
    throw err;
  }
  const clean = (Array.isArray(texts) ? texts : [texts])
    .map((t) => String(t || '').trim().slice(0, 2000))
    .filter(Boolean)
    .slice(0, 32);
  if (!clean.length) return [];

  const params = {
    model: MODELS.embed,
    contents: clean,
  };
  if (taskType) params.config = { taskType };
  const result = await ai.models.embedContent(params);
  const embeddings = Array.isArray(result?.embeddings)
    ? result.embeddings
    : result?.embedding
      ? [result.embedding]
      : [];
  return embeddings.map((e) => (Array.isArray(e?.values) ? e.values : []));
}

/** Calibrated moderation & highlight triage via Gemini Decisions API (v1beta, gemini-decision-1). */
async function triageDecision({ apiKey, text, kind = 'moderation', allowLinks = false }) {
  const decisionsAi = createGeminiV1BetaClient(apiKey);
  if (!decisionsAi) {
    const err = new Error('Gemini API key is not configured on the server.');
    err.status = 503;
    throw err;
  }
  const cleanText = String(text || '').trim().slice(0, 4000);
  if (!cleanText) {
    const err = new Error('Input text is required for decision evaluation.');
    err.status = 400;
    throw err;
  }

  const isMod = kind !== 'highlight';
  const questions = isMod
    ? {
        needs_action: {
          type: 'noul',
          instructions: `Should this viewer message be held or blocked under live stream chat policy (harassment, slurs, scams, phishing${allowLinks ? '' : ', unsolicited links'})?`,
          criteria: {
            true_description: 'Contains harassment, hate, spam, phishing, scams, or policy violations.',
            false_description: 'Benign conversation, friendly banter, legitimate questions, or topical feedback.',
          },
        },
        action: {
          type: 'choice',
          instructions: 'Choose the best moderation outcome for this message.',
          criteria: {
            allow: 'Safe for public broadcast chat.',
            block: 'Abuse, scam, hate speech, or clear spam that should be blocked.',
            hold_for_review: 'Borderline message or unverified promotion worth moderator review.',
            timeout_sender: 'Severe or repeated abusive behavior warranting user timeout.',
          },
        },
        severity: {
          type: 'score',
          instructions: 'Rate toxicity and risk severity for the live broadcast chat.',
          criteria: [
            'Clean: safe and constructive.',
            'Mild noise: mildly off-topic or edgy without harm.',
            'Policy concern: spammy, deceptive, or borderline hostile.',
            'Severe violation: clear harassment, hate, or scam.',
          ],
        },
      }
    : {
        highlight_worthy: {
          type: 'noul',
          instructions: 'Is this broadcast segment worthy of saving as a viewer highlight clip?',
        },
        category: {
          type: 'choice',
          instructions: 'Which category best describes this segment?',
          criteria: {
            announcement: 'Key launch, product drop, or big news.',
            debate: 'Energetic discussion or spirited disagreement.',
            insight: 'Clear takeaway, tutorial step, or memorable quote.',
            other: 'General chatter or transition.',
          },
        },
        engagement_score: {
          type: 'score',
          instructions: 'Rate audience engagement potential.',
          criteria: [
            'Low filler or setup chatter.',
            'Moderate interesting remark.',
            'Strong quotable moment or reveal.',
            'Must-clip viral or pivotal show beat.',
          ],
        },
      };

  const result = await decisionsAi.decisions.create({
    model: MODELS.decision,
    input: [{ type: 'text', text: cleanText }],
    questions,
  });

  if (!result?.answers) {
    const err = new Error('Decisions API returned no answers (content may have triggered safety filters).');
    err.status = 422;
    throw err;
  }

  return {
    model: MODELS.decision,
    kind,
    answers: result.answers,
  };
}

// ---- Document extraction (TXT/MD/CSV, Office OpenXML via built-in zlib, PDF via Gemini multimodal) ----
function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(0x10ffff, Number(n) || 32)))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Minimal zero-dependency ZIP central directory reader using node:zlib for DOCX/PPTX/XLSX. */
function extractZipXmlTexts(buf, nameRegex) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return '';
  let eocdOffset = -1;
  const minOff = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOff; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return '';
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let pos = buf.readUInt32LE(eocdOffset + 16);
  const parts = [];
  for (let idx = 0; idx < totalEntries && pos + 46 <= eocdOffset; idx++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const lfhOffset = buf.readUInt32LE(pos + 42);
    const entryName = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;
    if (!nameRegex.test(entryName)) continue;
    if (lfhOffset + 30 > buf.length || buf.readUInt32LE(lfhOffset) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(lfhOffset + 26);
    const lExtraLen = buf.readUInt16LE(lfhOffset + 28);
    const dataStart = lfhOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length || dataEnd <= dataStart) continue;
    try {
      const slice = buf.subarray(dataStart, dataEnd);
      const raw = method === 0 ? slice : method === 8 ? zlib.inflateRawSync(slice) : null;
      if (raw) parts.push(decodeXmlEntities(raw.toString('utf8')));
    } catch {}
    if (parts.join('\n').length > 60_000) break;
  }
  return parts.filter(Boolean).join('\n\n').slice(0, 60_000);
}

function chunkText(text, chunkSize = 700, overlap = 90) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  const chunks = [];
  let i = 0;
  while (i < clean.length && chunks.length < 32) {
    let end = Math.min(clean.length, i + chunkSize);
    if (end < clean.length) {
      const sp = clean.lastIndexOf(' ', end);
      if (sp > i + 260) end = sp;
    }
    const piece = clean.slice(i, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    i = Math.max(end - overlap, i + 120);
  }
  return chunks;
}

/** Extract, summarize, index with gemini-embedding-2, and persist document dossier in db. */
async function analyzeDocumentBuffer({ apiKey, studio, ownerId = '', fileName = 'document.txt', mimeType = 'text/plain', buffer }) {
  const ai = createGeminiClient(apiKey);
  if (!ai) {
    const err = new Error('Gemini API key is not configured on the server.');
    err.status = 503;
    throw err;
  }
  const cleanName = String(fileName || 'document.txt').trim().slice(0, 120);
  const ext = cleanName.split('.').pop()?.toLowerCase() || '';
  const isPdf = mimeType === 'application/pdf' || ext === 'pdf';
  const isDocx = ext === 'docx' || /wordprocessingml/.test(mimeType);
  const isPptx = ext === 'pptx' || /presentationml/.test(mimeType);
  const isXlsx = ext === 'xlsx' || /spreadsheetml/.test(mimeType);

  let extractedText = '';
  let promptParts = [];

  if (isPdf) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('Empty PDF document.');
    promptParts = [
      { inlineData: { mimeType: 'application/pdf', data: buffer.toString('base64') } },
      { text: `Analyze the attached PDF "${cleanName}". Produce a crisp broadcast prep summary, up to 8 chapter/topic talking points, and clean extracted key passages (up to 6000 chars) suitable for semantic Q&A retrieval.` },
    ];
  } else {
    if (isDocx) extractedText = extractZipXmlTexts(buffer, /^word\/document\.xml$/i);
    else if (isPptx) extractedText = extractZipXmlTexts(buffer, /^ppt\/slides\/slide\d+\.xml$/i);
    else if (isXlsx) extractedText = extractZipXmlTexts(buffer, /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/i);
    else extractedText = Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer || '');

    extractedText = extractedText.replace(/\u0000/g, '').trim().slice(0, 60_000);
    if (!extractedText) {
      throw new Error('Could not extract readable text from that document.');
    }
    promptParts = [
      {
        text: `Analyze "${cleanName}" for a live show producer.\nProduce a crisp executive summary, up to 8 structured talking points / chapters, and clean normalized text excerpts.\n\nDocument contents:\n${extractedText.slice(0, 28_000)}`,
      },
    ];
  }

  const response = await ai.models.generateContent({
    model: MODELS.text,
    contents: [{ role: 'user', parts: promptParts }],
    config: {
      systemInstruction: 'You are a sharp live broadcast researcher preparing show dossiers. Return valid JSON only.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          summary: { type: Type.STRING, description: 'Crisp 2-4 sentence summary for the host.' },
          chapters: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Up to 8 concise talking points or topic chapters.',
          },
          excerptText: {
            type: Type.STRING,
            description: 'Key factual passages & figures extracted for Q&A (present even when source was binary PDF).',
          },
        },
        required: ['summary', 'chapters', 'excerptText'],
      },
    },
  });

  const parsed = JSON.parse(String(response?.text || '{}').trim() || '{}');
  const corpus = extractedText || String(parsed.excerptText || parsed.summary || '');
  const chunks = chunkText(corpus, 700, 90);
  if (!chunks.length && parsed.summary) chunks.push(String(parsed.summary).slice(0, 700));

  const vectors = await embedTexts({ apiKey, texts: chunks, taskType: 'RETRIEVAL_DOCUMENT' });
  const doc = await db.saveDoc({
    studio,
    ownerId,
    name: cleanName,
    mime: mimeType || (isPdf ? 'application/pdf' : 'text/plain'),
    size: Buffer.isBuffer(buffer) ? buffer.length : corpus.length,
    summary: String(parsed.summary || '').slice(0, 2400),
    chapters: Array.isArray(parsed.chapters) ? parsed.chapters.slice(0, 12) : [],
    chunks,
  });

  const vecItems = chunks.map((text, idx) => ({
    text,
    embedding: vectors[idx] || [],
  })).filter((x) => x.embedding.length);
  const embeddedCount = doc ? await db.saveEmbeddingChunks(studio, doc.id, vecItems, MODELS.embed) : 0;

  return { doc, embeddedCount, model: MODELS.text, embedModel: MODELS.embed };
}

/** Semantic search over studio's indexed show notes, chat, transcripts & uploaded documents. */
async function semanticSearch({ apiKey, studio, query, topK = 5 }) {
  const cleanQuery = String(query || '').trim().slice(0, 600);
  if (!cleanQuery) return { results: [] };
  const [queryVec] = await embedTexts({ apiKey, texts: [cleanQuery], taskType: 'RETRIEVAL_QUERY' });
  if (!queryVec || !queryVec.length) return { results: [] };
  const [matches, docs] = await Promise.all([
    db.searchEmbeddings(studio, queryVec, topK),
    db.listDocs(studio),
  ]);
  const docMap = new Map(docs.map((d) => [d.id, d.name]));
  return {
    query: cleanQuery,
    model: MODELS.embed,
    results: matches.map((m) => ({
      ...m,
      docName: docMap.get(m.docId) || m.docId,
    })),
  };
}

/** Create WebSocket bridge for Gemini Live API (v1beta required for BidiGenerateContent). */
function createGeminiLiveBridge() {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

  wss.on('connection', async (clientWs, req) => {
    const u = new URL(req.url || '/', 'http://localhost');
    const mode = ['cohost', 'transcribe', 'translate'].includes(u.searchParams.get('mode'))
      ? u.searchParams.get('mode')
      : 'cohost';
    const voiceName = normalizeVoice(u.searchParams.get('voice') || 'Zephyr');
    const targetLang = String(u.searchParams.get('lang') || 'es').replace(/[^a-zA-Z-]/g, '').slice(0, 12) || 'es';
    const aiName = String(u.searchParams.get('name') || 'Sam').slice(0, 24);
    const showTitle = String(u.searchParams.get('title') || 'Live Studio').slice(0, 80);

    const safeSend = (payload) => {
      try {
        if (clientWs.readyState === 1) clientWs.send(JSON.stringify(payload));
      } catch {}
    };

    const liveAi = createGeminiV1BetaClient();
    if (!liveAi) {
      safeSend({ type: 'error', message: 'Gemini API key is not configured on the server.' });
      clientWs.close();
      return;
    }

    let model = MODELS.liveCohost;
    let config;

    if (mode === 'translate') {
      model = MODELS.liveTranslate;
      // Dedicated interpreter pipeline: AUDIO modality + translationConfig only (no tools/thinkingConfig/video)
      config = {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        translationConfig: {
          targetLanguageCode: targetLang,
          echoTargetLanguage: false,
        },
      };
    } else if (mode === 'transcribe') {
      model = MODELS.liveTranscribe;
      config = {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: {
          languageCodes: [],
        },
      };
    } else {
      model = MODELS.liveCohost;
      config = {
        responseModalities: [Modality.AUDIO],
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.MINIMAL,
        },
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction: `You are ${aiName}, the live voice and video AI co-host & broadcast producer for "${showTitle}" inside gather studio. Keep spoken answers crisp, warm, natural, and under 25 seconds so you sound like a great co-host on air. When you see live stage video frames, comment naturally on what is on screen when asked.`,
      };
    }

    let closed = false;
    let liveSession = null;

    const sessionPromise = liveAi.live.connect({
      model,
      config,
      callbacks: {
        onopen: () => {
          safeSend({ type: 'ready', mode, model, voice: voiceName, lang: targetLang });
        },
        onmessage: (message) => {
          if (closed) return;
          const content = message?.serverContent;
          if (!content) return;

          if (content.interimInputTranscription?.text) {
            safeSend({ type: 'interimTranscript', text: content.interimInputTranscription.text });
          }
          if (content.inputTranscription?.text) {
            safeSend({ type: 'inputTranscript', text: content.inputTranscription.text });
          }
          if (content.outputTranscription?.text) {
            safeSend({ type: 'outputTranscript', text: content.outputTranscription.text });
          }
          for (const part of content.modelTurn?.parts || []) {
            if (part?.inlineData?.data) {
              safeSend({ type: 'audio', data: part.inlineData.data });
            } else if (part?.text && mode === 'transcribe') {
              safeSend({ type: 'outputTranscript', text: part.text });
            }
          }
          if (content.interrupted) {
            safeSend({ type: 'interrupted' });
          }
          if (content.turnComplete) {
            safeSend({ type: 'turnComplete' });
          }
        },
        onerror: (err) => {
          safeSend({ type: 'error', message: redactSecrets(err?.message || 'Gemini Live session hit a connection error.') });
        },
        onclose: () => {
          if (!closed) {
            closed = true;
            safeSend({ type: 'closed' });
            try { clientWs.close(); } catch {}
          }
        },
      },
    });

    sessionPromise
      .then((s) => {
        liveSession = s;
        if (closed) {
          try { s.close(); } catch {}
        }
      })
      .catch((err) => {
        safeSend({ type: 'error', message: redactSecrets(err?.message || 'Could not start Gemini Live session.') });
        try { clientWs.close(); } catch {}
      });

    clientWs.on('message', (raw) => {
      let msg = null;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!msg || closed) return;
      sessionPromise.then((session) => {
        if (!session || closed) return;
        try {
          if (msg.audio && typeof msg.audio === 'string') {
            session.sendRealtimeInput({
              audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
            });
          } else if (msg.video && typeof msg.video === 'string' && mode === 'cohost') {
            session.sendRealtimeInput({
              video: { data: msg.video, mimeType: 'image/jpeg' },
            });
          } else if (msg.text && typeof msg.text === 'string' && mode === 'cohost') {
            session.sendRealtimeInput({
              text: String(msg.text).slice(0, 1000),
            });
          }
        } catch (e) {
          safeSend({ type: 'error', message: redactSecrets(e?.message || 'Could not forward stream frame to Gemini Live.') });
        }
      }).catch(() => {});
    });

    const cleanup = () => {
      if (closed) return;
      closed = true;
      try { liveSession?.close(); } catch {}
      liveSession = null;
    };
    clientWs.on('close', cleanup);
    clientWs.on('error', cleanup);
  });

  return {
    handleUpgrade(req, socket, head) {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    },
    closeAll() {
      for (const client of wss.clients) {
        try { client.close(1001, 'Server shutting down'); } catch {}
      }
      try { wss.close(); } catch {}
    },
  };
}

async function rankMagicClips({
  apiKey,
  title = 'Live Studio',
  durationSec = 60,
  transcript = [],
  moments = [],
  events = [],
  maxClips = 6,
}) {
  const ai = createGeminiClient(apiKey);
  if (!ai) {
    const err = new Error('Gemini API key is not configured on the server.');
    err.status = 503;
    throw err;
  }

  const totalDur = Math.max(15, Math.round(Number(durationSec) || 60));
  const limit = Math.max(1, Math.min(8, Math.round(Number(maxClips) || 6)));
  const cleanTranscript = (Array.isArray(transcript) ? transcript : [])
    .slice(-120)
    .map((t) => ({
      tSec: Math.max(0, Math.round(Number(t?.tSec) || 0)),
      speaker: String(t?.speaker || 'Host').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 32),
      text: String(t?.text || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 220),
    }))
    .filter((t) => t.text);
  const cleanMoments = (Array.isArray(moments) ? moments : [])
    .slice(0, 20)
    .map((m) => ({
      id: String(m?.id || '').slice(0, 48),
      label: String(m?.label || 'Highlight').slice(0, 60),
      kind: String(m?.kind || 'manual').slice(0, 24),
      tSec: Math.max(0, Math.round(Number(m?.tSec) || 0)),
      dur: Math.max(5, Math.min(45, Math.round(Number(m?.dur) || 30))),
    }))
    .filter((m) => m.id);
  const cleanEvents = (Array.isArray(events) ? events : [])
    .slice(-40)
    .map((e) => ({
      kind: String(e?.kind || 'event').slice(0, 24),
      label: String(e?.label || '').slice(0, 80),
      tSec: Math.max(0, Math.round(Number(e?.tSec) || 0)),
    }))
    .filter((e) => e.label);

  const systemInstruction = [
    'You are the Post-Show Magic Clips Editor inside gather live studio.',
    'Analyze the show transcript, marked 30s moments, and audience spikes (super chats, reactions, chat bursts, scene shifts).',
    `Select up to ${limit} standout vertical short candidates (15-35 seconds each) for a solo creator to post on TikTok, Reels, and Shorts.`,
    'When a captured moment aligns with a peak, include its exact momentId so the host can render it immediately.',
    'For every clip, craft punchy 3-6 word captionLines with offsetSec relative to the clip start (0..30) and durSec (1.8..4.5s) suitable for burned-in vertical subtitles.',
    'Give each clip a crisp viral hook title (<= 48 chars, no hashtags), a hookScore (1..100), a brief reason, and 2-4 lowercase hashtags without #.',
  ].join('\n');

  const prompt = [
    `Show title: ${String(title || 'Live Studio').slice(0, 80)}`,
    `Session duration (seconds): ${totalDur}`,
    `Captured 30s buffer moments: ${JSON.stringify(cleanMoments)}`,
    `Audience & studio events: ${JSON.stringify(cleanEvents)}`,
    cleanTranscript.length
      ? `Timestamped transcript:\n${cleanTranscript.map((t) => `[${t.tSec}s] ${t.speaker}: ${t.text}`).join('\n')}`
      : 'Timestamped transcript: (none captured — rank using captured moments, events, and show title)',
  ].join('\n');

  const response = await ai.models.generateContent({
    model: MODELS.text,
    contents: prompt,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          summary: { type: Type.STRING, description: '1-2 sentence post-show highlight summary.' },
          clips: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                momentId: { type: Type.STRING, description: 'Matching captured moment id if applicable, else empty string.' },
                title: { type: Type.STRING, description: 'Viral short title, <= 48 characters.' },
                hookScore: { type: Type.INTEGER, description: '1 to 100 viral hook rating.' },
                startSec: { type: Type.INTEGER, description: 'Start timestamp in seconds.' },
                endSec: { type: Type.INTEGER, description: 'End timestamp in seconds.' },
                reason: { type: Type.STRING, description: 'Why this clip works, <= 90 characters.' },
                captionLines: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      text: { type: Type.STRING, description: 'Short subtitle phrase (3-7 words, <= 48 chars).' },
                      offsetSec: { type: Type.NUMBER, description: 'Offset in seconds from start of clip.' },
                      durSec: { type: Type.NUMBER, description: 'Display duration in seconds.' },
                    },
                    required: ['text', 'offsetSec', 'durSec'],
                  },
                },
                hashtags: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
              required: ['title', 'hookScore', 'startSec', 'endSec', 'reason', 'captionLines'],
            },
          },
        },
        required: ['summary', 'clips'],
      },
    },
  });

  const parsed = JSON.parse(String(response?.text || '{}').trim() || '{}');
  const momentIds = new Set(cleanMoments.map((m) => m.id));
  const clips = (Array.isArray(parsed.clips) ? parsed.clips : [])
    .slice(0, limit)
    .map((c, idx) => {
      const startSec = Math.max(0, Math.min(totalDur - 5, Math.round(Number(c?.startSec) || 0)));
      const endSec = Math.max(startSec + 5, Math.min(totalDur, Math.round(Number(c?.endSec) || (startSec + 30))));
      const rawLines = Array.isArray(c?.captionLines) ? c.captionLines : [];
      const captionLines = rawLines
        .slice(0, 12)
        .map((ln, li) => ({
          text: String(ln?.text || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 56),
          offsetSec: Math.max(0, Math.min(40, Number(ln?.offsetSec ?? li * 3) || 0)),
          durSec: Math.max(1.2, Math.min(6, Number(ln?.durSec) || 2.8)),
        }))
        .filter((ln) => ln.text)
        .sort((a, b) => a.offsetSec - b.offsetSec);
      const mid = String(c?.momentId || '').trim();
      return {
        id: `mc_${idx + 1}_${Date.now().toString(36)}`,
        momentId: momentIds.has(mid) ? mid : '',
        title: String(c?.title || `Highlight #${idx + 1}`).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 52),
        hookScore: Math.max(1, Math.min(100, Math.round(Number(c?.hookScore) || 75))),
        startSec,
        endSec,
        reason: String(c?.reason || 'High-engagement moment').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 110),
        captionLines,
        hashtags: (Array.isArray(c?.hashtags) ? c.hashtags : [])
          .map((h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24))
          .filter(Boolean)
          .slice(0, 4),
      };
    })
    .sort((a, b) => b.hookScore - a.hookScore);

  return {
    summary: String(parsed.summary || 'Ranked top post-show clips ready for vertical export.').trim().slice(0, 240),
    clips,
    model: MODELS.text,
  };
}

const ALLOWED_SCENE_TYPES = new Set(['slot', 'media', 'chat', 'ai', 'text', 'tip', 'callin', 'timer', 'score', 'shape']);

async function buildAiScene({
  apiKey,
  prompt,
  aspect = '16:9',
  accent = '#3b82f6',
  participants = 1,
  existingNames = [],
}) {
  const ai = createGeminiClient(apiKey);
  if (!ai) {
    const err = new Error('Gemini API key is not configured on the server.');
    err.status = 503;
    throw err;
  }
  const cleanPrompt = String(prompt || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300);
  if (cleanPrompt.length < 3) {
    const err = new Error('Describe the scene you want to build (at least 3 characters).');
    err.status = 400;
    throw err;
  }

  const vertical = aspect === '9:16';
  const systemInstruction = [
    'You are the AI Scene Builder inside gather live broadcast studio.',
    `Design a clean, non-overlapping ${vertical ? '9:16 vertical' : '16:9 widescreen'} stage layout using normalized coordinates x, y, w, h in [0.02 .. 0.98] where x+w <= 0.98 and y+h <= 0.98.`,
    'Valid element types:',
    '- slot: participant camera tile (set index: 0 for host, 1 for guest, radius: 12..18)',
    '- media: screen share, video, or slides frame (radius: 12)',
    '- chat: live studio & viewer chat feed overlay (max: 6..10, size: 18..24, bg: true)',
    '- ai: Sam on-stage AI spotlight card (size: 20..24)',
    '- text: headline or lower-third banner text (text, size: 28..42, bold: true, align: left|center)',
    '- tip: support/donation QR card (label)',
    '- callin: watch-page QR & join card (label)',
    '- timer: countdown/clock badge (size: 32..40)',
    '- score: game scoreboard bar',
    '- shape: decorative card backdrop (color, opacity: 0.3..0.85, radius: 14)',
    'Rules: Keep elements balanced with clean ~0.02-0.03 gaps; never let camera slot(s) and primary cards overlap awkwardly. Always include at least one slot element unless explicitly audio/title-only.',
    'Give the scene a short 2-4 word name (<= 34 chars) and a <= 50 char summary.',
  ].join('\n');

  const userPrompt = [
    `Request: "${cleanPrompt}"`,
    `Aspect: ${aspect}`,
    `Brand accent color: ${String(accent || '#3b82f6').slice(0, 16)}`,
    `Participants currently on stage: ${Math.max(1, Math.min(6, Math.round(Number(participants) || 1)))}`,
    existingNames?.length ? `Existing scene names to avoid duplicating: ${existingNames.slice(0, 12).join(', ')}` : '',
  ].filter(Boolean).join('\n');

  const response = await ai.models.generateContent({
    model: MODELS.text,
    contents: userPrompt,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING, description: 'Short 2-4 word scene name.' },
          desc: { type: Type.STRING, description: 'Concise scene summary, <= 50 chars.' },
          elements: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                type: { type: Type.STRING },
                x: { type: Type.NUMBER },
                y: { type: Type.NUMBER },
                w: { type: Type.NUMBER },
                h: { type: Type.NUMBER },
                index: { type: Type.INTEGER },
                radius: { type: Type.INTEGER },
                text: { type: Type.STRING },
                label: { type: Type.STRING },
                size: { type: Type.INTEGER },
                align: { type: Type.STRING },
                bold: { type: Type.BOOLEAN },
                bg: { type: Type.BOOLEAN },
                color: { type: Type.STRING },
                opacity: { type: Type.NUMBER },
                max: { type: Type.INTEGER },
              },
              required: ['type', 'x', 'y', 'w', 'h'],
            },
          },
        },
        required: ['name', 'desc', 'elements'],
      },
    },
  });

  const parsed = JSON.parse(String(response?.text || '{}').trim() || '{}');
  const rawEls = Array.isArray(parsed.elements) ? parsed.elements : [];
  let slotIdx = 0;
  const elements = rawEls
    .map((el) => {
      const type = String(el?.type || '').trim().toLowerCase();
      if (!ALLOWED_SCENE_TYPES.has(type)) return null;
      const x = Math.max(0.01, Math.min(0.9, Number(el?.x) || 0.04));
      const y = Math.max(0.01, Math.min(0.9, Number(el?.y) || 0.06));
      const w = Math.max(0.08, Math.min(0.98 - x, Number(el?.w) || 0.4));
      const h = Math.max(0.06, Math.min(0.98 - y, Number(el?.h) || 0.3));
      const out = { type, x: Number(x.toFixed(3)), y: Number(y.toFixed(3)), w: Number(w.toFixed(3)), h: Number(h.toFixed(3)) };
      if (type === 'slot') {
        out.index = Number.isInteger(el?.index) ? Math.max(0, Math.min(5, el.index)) : Math.min(5, slotIdx++);
        out.radius = Math.max(0, Math.min(32, Math.round(Number(el?.radius) || 14)));
      } else if (type === 'media') {
        out.radius = Math.max(0, Math.min(24, Math.round(Number(el?.radius) || 12)));
      } else if (type === 'chat') {
        out.max = Math.max(3, Math.min(12, Math.round(Number(el?.max) || 7)));
        out.size = Math.max(14, Math.min(30, Math.round(Number(el?.size) || 20)));
        out.bg = el?.bg !== false;
      } else if (type === 'ai') {
        out.size = Math.max(16, Math.min(28, Math.round(Number(el?.size) || 22)));
      } else if (type === 'text') {
        out.text = String(el?.text || 'Live Show').trim().slice(0, 80);
        out.size = Math.max(18, Math.min(54, Math.round(Number(el?.size) || 34)));
        out.bold = el?.bold !== false;
        out.align = ['left', 'center', 'right'].includes(el?.align) ? el.align : 'left';
        out.color = /^#[0-9a-f]{3,8}$/i.test(String(el?.color || '')) ? el.color : '#ffffff';
      } else if (type === 'tip' || type === 'callin') {
        out.label = String(el?.label || (type === 'tip' ? 'Support the show' : 'Watch & chat live')).trim().slice(0, 48);
      } else if (type === 'shape') {
        out.color = /^#[0-9a-f]{3,8}$/i.test(String(el?.color || '')) ? el.color : '#0b1020';
        out.opacity = Math.max(0.15, Math.min(1, Number(el?.opacity) || 0.72));
        out.radius = Math.max(0, Math.min(28, Math.round(Number(el?.radius) || 14)));
      }
      return out;
    })
    .filter(Boolean)
    .slice(0, 10);

  if (!elements.length) {
    elements.push({ type: 'slot', index: 0, x: 0.04, y: 0.06, w: 0.92, h: 0.84, radius: 14 });
  }

  return {
    name: String(parsed.name || 'AI Scene').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 36),
    desc: clampSummary50(parsed.desc || cleanPrompt),
    layout: 'custom',
    elements,
    model: MODELS.text,
  };
}

async function evaluateDirectorSwitch({
  apiKey,
  title = 'Live Studio',
  currentSceneId = '',
  currentSceneName = 'Solo',
  scenes = [],
  context = {},
  transcript = [],
  chat = [],
}) {
  const ai = createGeminiClient(apiKey);
  if (!ai) {
    const err = new Error('Gemini API key is not configured on the server.');
    err.status = 503;
    throw err;
  }

  const cleanScenes = (Array.isArray(scenes) ? scenes : [])
    .slice(0, 24)
    .map((s) => ({
      id: String(s?.id || '').slice(0, 48),
      name: String(s?.name || '').slice(0, 48),
      desc: String(s?.desc || '').slice(0, 80),
    }))
    .filter((s) => s.id && s.name);

  if (!cleanScenes.length) {
    return { shouldSwitch: false, targetSceneId: '', targetSceneName: '', reason: 'No target scenes available.', confidence: 0, model: MODELS.text };
  }

  const cleanTranscript = (Array.isArray(transcript) ? transcript : [])
    .slice(-8)
    .map((t) => `${String(t?.speaker || 'Host').slice(0, 24)}: ${String(t?.text || '').slice(0, 160)}`)
    .filter(Boolean);

  const cleanChat = (Array.isArray(chat) ? chat : [])
    .slice(-8)
    .map((m) => `${String(m?.name || 'Viewer').slice(0, 24)}: ${String(m?.text || '').slice(0, 120)}`)
    .filter(Boolean);

  const systemInstruction = [
    'You are the Proactive AI Scene Director assisting a solo host running camera, scenes, and chat live in gather studio.',
    'Given the active scene, live studio signals (presenting slides/screen, pinned shop product, active poll/auction, super chat, participant count), and recent spoken/chat lines, decide if switching scenes right now materially improves the broadcast.',
    'Only recommend a switch when there is a clear cue (e.g., host starts talking about slides/demo while not presenting, viewer Q&A / chat surge while in Solo, product pitch while not in a shop scene, or returning to Solo after wrapping a topic).',
    'Never recommend switching to the already-active scene.',
    'targetSceneId MUST be one of the exact scene IDs provided.',
  ].join('\n');

  const prompt = [
    `Show: ${String(title || 'Live Studio').slice(0, 80)}`,
    `Active scene: ${String(currentSceneName || 'Solo')} (id=${String(currentSceneId || 'none')})`,
    `Live studio context: ${JSON.stringify({
      participants: Number(context?.participants) || 1,
      presenting: !!context?.presenting,
      pinnedProduct: String(context?.pinnedProduct || '').slice(0, 60),
      activePoll: String(context?.activePoll || '').slice(0, 80),
      featuredMsg: String(context?.featuredMsg || '').slice(0, 80),
      streamType: String(context?.streamType || 'live').slice(0, 24),
    })}`,
    `Available scenes: ${JSON.stringify(cleanScenes)}`,
    cleanTranscript.length ? `Recent spoken lines:\n${cleanTranscript.join('\n')}` : 'Recent spoken lines: (none yet)',
    cleanChat.length ? `Recent viewer chat:\n${cleanChat.join('\n')}` : 'Recent viewer chat: (none yet)',
  ].join('\n');

  const response = await ai.models.generateContent({
    model: MODELS.text,
    contents: prompt,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          shouldSwitch: { type: Type.BOOLEAN },
          targetSceneId: { type: Type.STRING },
          reason: { type: Type.STRING, description: 'Short solo-host friendly reason, <= 64 chars.' },
          confidence: { type: Type.INTEGER, description: '0 to 100 confidence score.' },
        },
        required: ['shouldSwitch', 'targetSceneId', 'reason', 'confidence'],
      },
    },
  });

  const parsed = JSON.parse(String(response?.text || '{}').trim() || '{}');
  const match = cleanScenes.find((s) => s.id === String(parsed.targetSceneId || '').trim());
  const valid = !!parsed.shouldSwitch && !!match && match.id !== currentSceneId;
  return {
    shouldSwitch: valid,
    targetSceneId: valid ? match.id : '',
    targetSceneName: valid ? match.name : '',
    reason: String(parsed.reason || (valid ? `Switch to ${match.name}` : 'Stay on current scene')).trim().slice(0, 80),
    confidence: Math.max(0, Math.min(100, Math.round(Number(parsed.confidence) || 0))),
    model: MODELS.text,
  };
}

module.exports = {
  MODELS,
  GEMINI_VOICES,
  getServerGeminiKey,
  redactSecrets,
  createGeminiClient,
  createGeminiV1BetaClient,
  generateText,
  generateImageViaSdk,
  generateMusicTrack,
  generateVideoClip,
  startDeepResearch,
  pollDeepResearch,
  analyzeStageFrame,
  evaluateSpeakerTransition,
  generateSceneRecap,
  rankMagicClips,
  buildAiScene,
  evaluateDirectorSwitch,
  transcribeAudio,
  synthesizeSpeech,
  embedTexts,
  triageDecision,
  extractZipXmlTexts,
  analyzeDocumentBuffer,
  semanticSearch,
  createGeminiLiveBridge,
};
