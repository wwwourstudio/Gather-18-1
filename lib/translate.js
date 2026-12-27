// Original captions/chat remain usable; do not claim translated results or fall back to a provider.
async function translate(body) {
  const texts = (Array.isArray(body?.texts) ? body.texts : [body?.text])
    .map(t => String(t || '').trim().slice(0, 320)).filter(Boolean).slice(0, 12);
  return { translations: texts, text: texts[0] || '', offline: true, provider: 'dojo', available: false, code: 'dojo_unavailable' };
}
module.exports = { translate };
