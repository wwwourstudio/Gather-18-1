// Durable Gather Studio domain repository backed by lib/store.js (`db:` prefixed durable keys).
// Stores shows, Stripe webhook idempotency records, AI research/docs dossiers,
// semantic search embeddings, calibrated triage decision logs, and verified compute receipts.
const crypto = require('node:crypto');
const { store } = require('./store');
const { sanitizeStr, sanitizeShow } = require('./db-schema');

const WEBHOOK_TTL_S = 7 * 86400; // 7 days idempotency window
const parse = (raw, fallback = null) => {
  if (raw == null) return fallback;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch { return fallback; }
};
const cleanStudio = (code) => String(code || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);

async function upsertShow(code, patch = {}) {
  const c = cleanStudio(code);
  if (!c) return null;
  const [prevRaw] = await store.pipe([['GET', `db:show:${c}`]]);
  const prev = parse(prevRaw, {});
  const next = sanitizeShow(c, { ...prev, ...patch });
  if (!next) return null;
  await store.pipe([
    ['SET', `db:show:${c}`, JSON.stringify(next)],
    ['RPUSH', 'db:shows:idx', c],
    ['LTRIM', 'db:shows:idx', -200, -1],
  ]);
  return next;
}

async function getShow(code) {
  const c = cleanStudio(code);
  if (!c) return null;
  const [raw] = await store.pipe([['GET', `db:show:${c}`]]);
  return parse(raw, null);
}

async function listShows(limit = 50) {
  const [ids] = await store.pipe([['LRANGE', 'db:shows:idx', -200, -1]]);
  const uniq = [...new Set((ids || []).map(cleanStudio).filter(Boolean))].slice(-Math.max(1, Math.min(100, limit)));
  if (!uniq.length) return [];
  const rows = await store.pipe(uniq.map((c) => ['GET', `db:show:${c}`]));
  return rows.map((r) => parse(r, null)).filter(Boolean).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

async function claimWebhookEvent(eventId, meta = {}) {
  const eid = sanitizeStr(eventId, 128).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!eid) return false;
  const rec = { eventId: eid, type: sanitizeStr(meta.type, 80), studio: cleanStudio(meta.studio), processedAt: Date.now() };
  const [ok] = await store.pipe([['SET', `db:stripe:evt:${eid}`, JSON.stringify(rec), 'NX', 'EX', WEBHOOK_TTL_S]]);
  return !!ok;
}

async function recordAnalyticsPoint({ studio, viewers = 0, salesCents = 0, chats = 0 }) {
  const c = cleanStudio(studio);
  if (!c) return null;
  const pt = {
    id: crypto.randomBytes(6).toString('hex'),
    studio: c,
    viewers: Math.max(0, Math.round(Number(viewers) || 0)),
    salesCents: Math.max(0, Math.round(Number(salesCents) || 0)),
    chats: Math.max(0, Math.round(Number(chats) || 0)),
    ts: Date.now(),
  };
  await store.pipe([
    ['RPUSH', `db:analytics:${c}`, JSON.stringify(pt)],
    ['LTRIM', `db:analytics:${c}`, -360, -1],
  ]);
  return pt;
}

async function getShowAnalytics(studio) {
  const c = cleanStudio(studio);
  if (!c) return [];
  const [rows] = await store.pipe([['LRANGE', `db:analytics:${c}`, -120, -1]]);
  return (rows || []).map((r) => parse(r, null)).filter(Boolean);
}

async function saveDoc({ studio, id, name, mime, size, summary, chapters, chunks, ownerId }) {
  const c = cleanStudio(studio);
  if (!c) return null;
  const docId = sanitizeStr(id, 48).replace(/[^a-zA-Z0-9_-]/g, '') || ('doc_' + crypto.randomBytes(5).toString('hex'));
  const doc = {
    id: docId,
    studio: c,
    ownerId: sanitizeStr(ownerId, 128),
    name: sanitizeStr(name || 'Document', 120),
    mime: sanitizeStr(mime || 'text/plain', 80),
    size: Math.max(0, Math.round(Number(size) || 0)),
    summary: sanitizeStr(summary, 2400),
    chapters: Array.isArray(chapters) ? chapters.slice(0, 20).map((x) => sanitizeStr(x, 180)) : [],
    chunks: Array.isArray(chunks) ? chunks.slice(0, 60).map((x) => sanitizeStr(x, 1000)) : [],
    createdAt: Date.now(),
  };
  await store.pipe([['HSET', `db:docs:${c}`, docId, JSON.stringify(doc)]]);
  return doc;
}

async function listDocs(studio) {
  const c = cleanStudio(studio);
  if (!c) return [];
  const [flat] = await store.pipe([['HGETALL', `db:docs:${c}`]]);
  const out = [];
  for (let i = 1; i < (flat || []).length; i += 2) {
    const d = parse(flat[i], null);
    if (d) out.push(d);
  }
  return out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

async function getDoc(studio, id) {
  const c = cleanStudio(studio);
  const docId = sanitizeStr(id, 48).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!c || !docId) return null;
  const [raw] = await store.pipe([['HGET', `db:docs:${c}`, docId]]);
  return parse(raw, null);
}

async function deleteDoc(studio, id) {
  const c = cleanStudio(studio);
  const docId = sanitizeStr(id, 48).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!c || !docId) return false;
  await store.pipe([['HDEL', `db:docs:${c}`, docId], ['HDEL', `db:vec:${c}`, docId]]);
  return true;
}

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]) || 0;
    const y = Number(b[i]) || 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

async function saveEmbeddingChunks(studio, docId, items, model = 'gemini-embedding-2') {
  const c = cleanStudio(studio);
  const did = sanitizeStr(docId, 48).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!c || !did || !Array.isArray(items)) return 0;
  const cleanItems = items.slice(0, 60).map((it, idx) => ({
    id: `${did}:${idx}`,
    docId: did,
    chunkIndex: idx,
    text: sanitizeStr(it.text, 1000),
    embedding: Array.isArray(it.embedding) ? it.embedding.slice(0, 1536).map((v) => Number(v) || 0) : [],
    model: sanitizeStr(model, 60),
    createdAt: Date.now(),
  })).filter((it) => it.text && it.embedding.length);
  await store.pipe([['HSET', `db:vec:${c}`, did, JSON.stringify(cleanItems)]]);
  return cleanItems.length;
}

async function searchEmbeddings(studio, queryVec, topK = 5) {
  const c = cleanStudio(studio);
  if (!c || !Array.isArray(queryVec) || !queryVec.length) return [];
  const [flat] = await store.pipe([['HGETALL', `db:vec:${c}`]]);
  const scored = [];
  for (let i = 1; i < (flat || []).length; i += 2) {
    const chunks = parse(flat[i], []);
    for (const ch of chunks) {
      const score = cosineSimilarity(queryVec, ch.embedding);
      if (score > 0.15) scored.push({ docId: ch.docId, chunkIndex: ch.chunkIndex, text: ch.text, score: Math.round(score * 1000) / 1000 });
    }
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, Math.max(1, Math.min(20, topK)));
}

async function recordDecision({ studio, kind, subject, score, outcome, rationale, model = 'gemini-decision-1' }) {
  const c = cleanStudio(studio);
  if (!c) return null;
  const rec = {
    id: 'dec_' + crypto.randomBytes(5).toString('hex'),
    studio: c,
    kind: sanitizeStr(kind || 'moderation', 32),
    subject: sanitizeStr(subject, 240),
    score: Number.isFinite(Number(score)) ? Number(score) : 0,
    outcome: sanitizeStr(outcome, 40),
    rationale: sanitizeStr(rationale, 240),
    model: sanitizeStr(model, 60),
    ts: Date.now(),
  };
  await store.pipe([
    ['RPUSH', `db:dec:${c}`, JSON.stringify(rec)],
    ['LTRIM', `db:dec:${c}`, -200, -1],
  ]);
  return rec;
}

async function listDecisions(studio, limit = 30) {
  const c = cleanStudio(studio);
  if (!c) return [];
  const [rows] = await store.pipe([['LRANGE', `db:dec:${c}`, -Math.max(1, Math.min(100, limit)), -1]]);
  return (rows || []).map((r) => parse(r, null)).filter(Boolean).reverse();
}

async function recordComputeReceipt(receipt) {
  const c = cleanStudio(receipt?.studio || 'global');
  const rec = {
    id: sanitizeStr(receipt?.id || ('comp_' + crypto.randomBytes(5).toString('hex')), 48),
    studio: c,
    kind: sanitizeStr(receipt?.kind || 'protocol1', 32),
    commitHash: sanitizeStr(receipt?.commitHash, 128),
    metrics: receipt?.metrics && typeof receipt.metrics === 'object' ? receipt.metrics : {},
    abcWitness: receipt?.abcWitness && typeof receipt.abcWitness === 'object' ? receipt.abcWitness : null,
    signature: sanitizeStr(receipt?.signature, 128),
    ts: Number(receipt?.ts) || Date.now(),
  };
  await store.pipe([
    ['RPUSH', `db:comp:${c}`, JSON.stringify(rec)],
    ['LTRIM', `db:comp:${c}`, -100, -1],
  ]);
  return rec;
}

async function listComputeReceipts(studio, limit = 25) {
  const c = cleanStudio(studio || 'global');
  const [rows] = await store.pipe([['LRANGE', `db:comp:${c}`, -Math.max(1, Math.min(100, limit)), -1]]);
  return (rows || []).map((r) => parse(r, null)).filter(Boolean).reverse();
}

module.exports = {
  upsertShow,
  getShow,
  listShows,
  claimWebhookEvent,
  recordAnalyticsPoint,
  getShowAnalytics,
  saveDoc,
  listDocs,
  getDoc,
  deleteDoc,
  saveEmbeddingChunks,
  searchEmbeddings,
  recordDecision,
  listDecisions,
  recordComputeReceipt,
  listComputeReceipts,
};
