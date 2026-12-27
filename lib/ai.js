// Gather's only AI boundary is Dojo. No provider credentials, SDK or fallback dispatch are accepted.
// A site-scoped qualified runtime is not connected yet. Manual studio tools and existing documents stay available.
const { status, unavailable, respondUnavailable } = require('./dojo-ai');
const { redactSecrets } = require('./gemini');
const db = require('./db');
class AIError extends Error { constructor(status, message) { super(message); this.status = status; } }

const PROVIDERS = Object.freeze({ dojo: Object.freeze({ label: 'Dojo', model: null }) });
function houseInfo() { return null; }
function houseVoice() { return null; }
function houseImages() { return null; }
function handleAI(req, res, body) {
  const { MODE, handleProducerConnection } = require('./dojo-producer-connection');
  if (body?.mode === MODE) return handleProducerConnection(req, res, body);
  return respondUnavailable(res);
}
async function agentStream() { throw unavailable(); }
async function viewerAnswer() { throw unavailable(); }
function handleUploadDoc(_req, res, _body) { return respondUnavailable(res); }

async function requireStudioScope(body) {
  const { verifyStudioAuth } = require('./studio');
  const ctx = await verifyStudioAuth(body || {});
  const named = String(body?.studio || '').toLowerCase().trim();
  if (!ctx || ctx.role === 'account' || ctx.role === 'viewer' || !ctx.studio || ctx.studio === 'acct') {
    throw new AIError(401, 'Join this studio to use its documents and decisions.');
  }
  if (named && named !== ctx.studio) throw new AIError(403, 'Those credentials are for a different studio.');
  return ctx.studio;
}

function cleanAction(type, input) {
  const a = { type };
  const str = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  if (type === 'open') { const url = str(input?.url, 600); if (!url || !/^https:\/\//i.test(url)) return null; a.url = url; a.label = str(input?.label, 80) || ''; }
  else if (type === 'scene' || type === 'present') { a.name = str(input?.name, 80); if (!a.name) return null; }
  else if (type === 'banner') { a.text = str(input?.text, 120); if (!a.text) return null; a.sub = str(input?.sub, 120) || ''; }
  else if (type === 'countdown') { const m = Number(input?.minutes); if (!(m >= 1 && m <= 120)) return null; a.minutes = Math.round(m); }
  else if (type === 'spotlight') {
    a.headline = str(input?.headline, 100);
    if (!a.headline) return null;
    a.bullets = (Array.isArray(input?.bullets) ? input.bullets : []).map((x) => str(x, 140)).filter(Boolean).slice(0, 5);
    const u = str(input?.url, 300);
    if (u && /^https:\/\//i.test(u)) a.links = [{ label: str(input?.label, 40) || u.replace(/^https?:\/\/(www\.)?/, '').split('/')[0], url: u }];
  }
  else if (!['stop', 'hide_banner'].includes(type)) return null;
  return a;
}

function parseJsonReply(text) {
  const t = String(text || '').trim();
  const i = t.indexOf('{'), j = t.lastIndexOf('}');
  if (i >= 0 && j > i) {
    try {
      const o = JSON.parse(t.slice(i, j + 1));
      const reply = String(o.reply ?? [o.say, o.show].filter(Boolean).join('\n\n')).slice(0, 4000);
      const actions = (Array.isArray(o.actions) ? o.actions : []).slice(0, 6).map((a) => cleanAction(String(a?.type || ''), a)).filter(Boolean);
      return { reply, actions };
    } catch {}
  }
  return { reply: t.slice(0, 4000), actions: [] };
}

async function handleDocsRoute(req, res, u, body = {}) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  try {
    const studio = u.searchParams.get('studio') || body.studio;
    const studioCode = await requireStudioScope({
      studio,
      wsToken: u.searchParams.get('wsToken') || body.wsToken,
      id: u.searchParams.get('id') || body.id,
      tok: u.searchParams.get('tok') || body.tok,
    });
    if (req.method === 'DELETE') {
      const id = u.searchParams.get('docId') || body.docId || body.id;
      const deleted = await db.deleteDoc(studioCode, id);
      res.statusCode = 200;
      res.end(JSON.stringify({ deleted }));
      return;
    }
    const docs = await db.listDocs(studioCode);
    res.statusCode = 200;
    res.end(JSON.stringify({ docs: docs.map(({ chunks, ...rest }) => ({ ...rest, chunkCount: Array.isArray(chunks) ? chunks.length : 0 })) }));
  } catch (e) {
    res.statusCode = e.status || 500;
    res.end(JSON.stringify({ error: redactSecrets(e?.message || 'Could not load documents.') }));
  }
}

const isRecap = (q) => /\b(recap|catch (me )?up|what did i miss|what (have|did) i miss|what('?s| has) happened|sum(mary| it up| up)|summari[sz]e|tl;?dr)\b/i.test(String(q || ''));

module.exports = { handleAI, handleUploadDoc, handleDocsRoute, agentStream, parseJsonReply, cleanAction,
  houseInfo, houseVoice, houseImages, viewerAnswer, isRecap, PROVIDERS, status };
