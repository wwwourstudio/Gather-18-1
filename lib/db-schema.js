// Relational schema descriptor for Gather Studio durable domain records (lib/db.js).
// Mirrors the normalized PostgreSQL / Cloud SQL layout so shows, Stripe webhook events,
// AI dossiers, semantic vector chunks, calibrated moderation decisions, and Protocol 1 receipts
// have strict validation and clean migration portability.

const TABLES = {
  shows: {
    pk: 'code',
    columns: ['code', 'ownerId', 'handle', 'title', 'streamType', 'status', 'peakViewers', 'startedAt', 'endedAt', 'updatedAt'],
  },
  showAnalytics: {
    pk: 'id',
    columns: ['id', 'studio', 'viewers', 'salesCents', 'chats', 'ts'],
  },
  stripeEvents: {
    pk: 'eventId',
    columns: ['eventId', 'type', 'studio', 'processedAt'],
  },
  docs: {
    pk: 'id',
    columns: ['id', 'studio', 'ownerId', 'name', 'mime', 'size', 'summary', 'chapters', 'chunks', 'createdAt'],
  },
  vectors: {
    pk: 'id',
    columns: ['id', 'studio', 'docId', 'chunkIndex', 'text', 'embedding', 'model', 'createdAt'],
  },
  decisions: {
    pk: 'id',
    columns: ['id', 'studio', 'kind', 'subject', 'score', 'outcome', 'rationale', 'model', 'ts'],
  },
  computeReceipts: {
    pk: 'id',
    columns: ['id', 'studio', 'kind', 'commitHash', 'metrics', 'abcWitness', 'signature', 'ts'],
  },
};

function sanitizeStr(v, max = 240) {
  return String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);
}

function sanitizeShow(code, patch = {}) {
  const cleanCode = String(code || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);
  if (!cleanCode) return null;
  const now = Date.now();
  return {
    code: cleanCode,
    ownerId: sanitizeStr(patch.ownerId, 128),
    handle: sanitizeStr(patch.handle, 40),
    title: sanitizeStr(patch.title, 100),
    streamType: ['live', 'shopping', 'gamer'].includes(patch.streamType) ? patch.streamType : 'live',
    status: ['scheduled', 'open', 'live', 'ended'].includes(patch.status) ? patch.status : 'open',
    peakViewers: Number.isFinite(Number(patch.peakViewers)) ? Math.max(0, Math.round(Number(patch.peakViewers))) : 0,
    startedAt: Number.isFinite(Number(patch.startedAt)) ? Math.max(0, Math.round(Number(patch.startedAt))) : now,
    endedAt: Number.isFinite(Number(patch.endedAt)) ? Math.max(0, Math.round(Number(patch.endedAt))) : 0,
    updatedAt: now,
  };
}

module.exports = { TABLES, sanitizeStr, sanitizeShow };
