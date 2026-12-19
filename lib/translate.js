// Live translation for captions and watch chat powered by @google/genai (gemini-3.1-flash-lite).
// Uses the server/house Gemini key when configured; without one or on transient failure, returns
// the original texts so callers degrade gracefully.
const gemini = require('./gemini');

const CACHE = new Map();
const CACHE_MAX = 600;

const PER_MINUTE = Number(process.env.TRANSLATE_PER_MINUTE) || 30;
const hits = new Map();
function allow(ip) {
  const now = Date.now();
  const key = String(ip || 'anon');
  const h = hits.get(key);
  if (!h || now - h.t > 60_000) {
    if (hits.size > 5000) hits.clear();
    hits.set(key, { t: now, n: 1 });
    return true;
  }
  h.n += 1;
  return h.n <= PER_MINUTE;
}

function houseKey() {
  return String(
    gemini.getServerGeminiKey() ||
    (process.env.HOUSE_AI_PROVIDER === 'gemini' ? process.env.HOUSE_AI_KEY || '' : ''),
  ).trim();
}

async function translate(body, { ip } = {}) {
  const texts = (Array.isArray(body?.texts) ? body.texts : [body?.text])
    .map((t) => String(t || '').trim().slice(0, 320))
    .filter(Boolean)
    .slice(0, 12);
  const lang = String(body?.lang || body?.targetLang || '').replace(/[^a-zA-Z-]/g, '').slice(0, 16);
  if (!texts.length || !lang || lang === 'orig') return { translations: texts, text: texts[0] || '' };

  const out = new Array(texts.length);
  const todo = [];
  texts.forEach((t, i) => {
    const ck = `${lang}:${t}`;
    if (CACHE.has(ck)) out[i] = CACHE.get(ck);
    else todo.push({ i, t, ck });
  });
  if (!todo.length) return { translations: out, text: out[0] || '' };

  const key = houseKey();
  const fallback = (extra) => {
    todo.forEach(({ i, t }) => { out[i] = t; });
    return { translations: out, text: out[0] || '', ...extra };
  };
  if (!key) return fallback({ offline: true });
  if (!allow(ip)) return fallback({ limited: true });

  try {
    const model = String(process.env.GEMINI_LITE_MODEL || gemini.MODELS.lite || 'gemini-3.1-flash-lite').trim();
    const prompt = `Translate each JSON string in the array into language "${lang}". Preserve names, emojis, and tone. Return ONLY a JSON array of strings of the exact same length.\n${JSON.stringify(todo.map((x) => x.t))}`;
    const res = await gemini.generateText({
      apiKey: key,
      model,
      messages: [{ role: 'user', text: prompt }],
      responseMimeType: 'application/json',
      maxOutputTokens: 1024,
    });
    const raw = String(res?.text || '').trim();
    const arr = JSON.parse(raw);
    if (Array.isArray(arr) && arr.length === todo.length) {
      todo.forEach(({ i, t, ck }, idx) => {
        const tr = String(arr[idx] || t).slice(0, 400);
        out[i] = tr;
        if (CACHE.size > CACHE_MAX) CACHE.clear();
        CACHE.set(ck, tr);
      });
      return { translations: out, text: out[0] || '' };
    }
  } catch {}
  return fallback();
}

module.exports = { translate };
