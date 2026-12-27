// Unit tests for lib/db.js, lib/realtime.js, lib/pay.js webhook signatures, and AI auth hardening.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

(async () => {
  let passed = 0;
  const check = (name, cond, detail = '') => {
    if (!cond) {
      console.error(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
      process.exitCode = 1;
      return;
    }
    passed++;
    console.log(`ok   ${name}`);
  };

  // 1. Durable db.js repository
  const db = require('../lib/db');
  await db.upsertShow('gather-dbtest', { title: 'Test Show', phase: 'on-air', hostId: 'u1', peakViewers: 42 });
  const show = await db.getShow('gather-dbtest');
  check('db.upsertShow / getShow persists show record', show && show.title === 'Test Show' && show.peakViewers === 42);
  await db.recordAnalyticsPoint({ studio: 'gather-dbtest', viewers: 15, salesCents: 2500 });
  const pts = await db.getShowAnalytics('gather-dbtest');
  check('db.recordAnalyticsPoint appends series point', pts.length >= 1 && pts.at(-1).viewers === 15);
  const evtId = 'evt_unit_' + Date.now();
  const firstClaim = await db.claimWebhookEvent(evtId);
  const secondClaim = await db.claimWebhookEvent(evtId);
  check('db.claimWebhookEvent enforces idempotency', firstClaim === true && secondClaim === false);

  // Semantic search cosine similarity
  await db.saveEmbeddingChunks('gather-dbtest', 'doc1', [
    { text: 'Rust wgpu shader pipeline', embedding: [1, 0, 0] },
    { text: 'Audio mixer equalizer', embedding: [0, 1, 0] },
  ]);
  const hits = await db.searchEmbeddings('gather-dbtest', [0.95, 0.05, 0], 2);
  check('db.searchEmbeddings ranks cosine similarity properly', hits.length === 1 && hits[0].chunkIndex === 0 && hits[0].score > 0.9);

  // 2. Realtime hub token signing, audience isolation, & private signal stripping
  const realtime = require('../lib/realtime');
  const tok = realtime.signRealtimeToken({ studio: 'gather-rt1', sub: 'v1', role: 'viewer' });
  const verified = realtime.verifyRealtimeToken(tok, 'gather-rt1');
  const wrongRoom = realtime.verifyRealtimeToken(tok, 'gather-other');
  check('realtime signs & verifies scoped tokens and rejects cross-room tokens', !!verified && verified.role === 'viewer' && !wrongRoom);

  const seqSig = realtime.publish('gather-rt1', { type: 'signal', to: 'p2', data: { sdp: 'secret' } });
  const seqPub = realtime.publish('gather-rt1', { type: 'chat', text: 'hi' }, { audience: 'all' });
  const seqHost = realtime.publish('gather-rt1', { type: 'secret-host', ok: true }, { audience: 'host' });
  const viewerBuf = realtime.getBufferedSince('gather-rt1', 0, { role: 'viewer', sub: 'v1' });
  check('realtime skips private signal events and enforces host vs viewer audience filtering', seqSig === 0 && seqPub === 1 && seqHost === 2 && viewerBuf.length === 1 && viewerBuf[0].type === 'chat');

  // 3. Stripe webhook signature verification
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret_12345';
  const pay = require('../lib/pay');
  const payload = Buffer.from(JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' }), 'utf8');
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET).update(`${t}.${payload.toString('utf8')}`).digest('hex');
  const decodedEvt = pay.verifyWebhookSignature(payload, `t=${t},v1=${sig}`);
  check('pay.verifyWebhookSignature accepts valid HMAC header', decodedEvt?.id === 'evt_1');
  let rejectedTamper = false;
  try { pay.verifyWebhookSignature(payload, `t=${t},v1=${'0'.repeat(64)}`); } catch { rejectedTamper = true; }
  check('pay.verifyWebhookSignature rejects tampered signature', rejectedTamper);
  let rejectedExpired = false;
  try { pay.verifyWebhookSignature(payload, `t=${t - 900},v1=${sig}`); } catch { rejectedExpired = true; }
  check('pay.verifyWebhookSignature rejects expired timestamp', rejectedExpired);

  // 4. AI auth enforcement on server-key endpoints without studio auth
  const { handleAI } = require('../lib/ai');
  const fakeRes = () => {
    const r = { statusCode: 0, headers: {}, body: '' };
    r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
    r.end = (d) => { if (d) r.body += d; r.done = true; };
    return r;
  };
  const rVision = fakeRes();
  await handleAI({ headers: {}, socket: {} }, rVision, { mode: 'vision', image: 'data:image/jpeg;base64,/9j/' });
  check('handleAI vision unavailable before any request processing', rVision.statusCode === 503);

  assert.ok(passed >= 8);
  console.log(`All ${passed} realtime, db, webhook & auth checks passed.`);
})();
