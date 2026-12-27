// Tiny Redis client covering every way Vercel can hand you a Redis database:
//   - Upstash REST:  KV_REST_API_URL + KV_REST_API_TOKEN  (or UPSTASH_REDIS_REST_URL/TOKEN)
//   - Redis URL:     REDIS_URL or KV_URL  (redis:// or rediss://, e.g. "Redis" from the Vercel Marketplace)
//   - In-memory:     nothing set (local dev / a single long-lived Node process)
// Every call is a pipeline: pipe([[cmd, ...args], ...]) -> results in order.

const REST_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REST_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const TCP_URL = process.env.REDIS_URL || process.env.KV_URL;

// HGETALL comes back as a flat [k, v, ...] array from REST but as an object from ioredis.
const flatHash = (v) => (v && !Array.isArray(v) && typeof v === 'object' ? Object.entries(v).flat() : v);

function upstashRest() {
  return {
    kind: 'redis-rest',
    async pipe(cmds) {
      if (!cmds.length) return [];
      const res = await fetch(REST_URL.replace(/\/$/, '') + '/pipeline', {
        method: 'POST',
        headers: { Authorization: `Bearer ${REST_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(cmds.map((c) => c.map(String))),
      });
      if (!res.ok) throw new Error(`Redis REST request failed (HTTP ${res.status}). Check KV_REST_API_URL and KV_REST_API_TOKEN.`);
      const out = await res.json();
      return out.map((r) => { if (r.error) throw new Error('Redis: ' + r.error); return r.result; });
    },
  };
}

function redisTcp() {
  let client;
  const get = () => {
    if (!client) {
      const Redis = require('ioredis');
      // Reused across invocations on a warm serverless instance.
      client = new Redis(TCP_URL, { maxRetriesPerRequest: 2, connectTimeout: 5000, enableReadyCheck: false, lazyConnect: false });
      client.on('error', (e) => console.error('redis', e.message));
    }
    return client;
  };
  return {
    kind: 'redis-url',
    async pipe(cmds) {
      if (!cmds.length) return [];
      const p = get().pipeline();
      for (const [c, ...a] of cmds) p[c.toLowerCase()](...a.map(String));
      const out = await p.exec();
      return out.map(([err, res], i) => { if (err) throw new Error('Redis: ' + err.message); return cmds[i][0].toUpperCase() === 'HGETALL' ? flatHash(res) : res; });
    },
  };
}

const fs = require('fs');
const os = require('os');
const path = require('path');

// In-memory Redis subset. Fine for local dev or any single long-lived Node process.
function memory() {
  const data = new Map(); // key -> { v, exp }
  const LATENCY = Number(process.env.STORE_LATENCY_MS) || 0;
  const persist = !process.env.VERCEL && !/^(1|true|yes)$/i.test(String(process.env.ALLOW_ANON_STUDIOS || '')) && !/^(1|true|yes)$/i.test(String(process.env.NO_STORE_PERSIST || ''));
  const dumpFile = persist ? path.join(os.tmpdir(), `gather-dev-store-${process.env.PORT || 3000}.json`) : '';
  // `ord:` is the durable order ledger (lib/ledger.js). Orders are an obligation between a buyer and a seller,
  // so they outlive the studio they were sold in and must survive a dev restart like accounts do.
  const shouldSave = (k) => /^(acct:|str:|subs:|subconf:|subtok:|wh:|ord:|db:)/.test(String(k || ''));
  const serializeValue = (v) => (v instanceof Map ? { __map: [...v.entries()] } : v);
  const deserializeValue = (v) => (v && typeof v === 'object' && Array.isArray(v.__map) ? new Map(v.__map) : v);

  if (dumpFile) {
    try {
      if (fs.existsSync(dumpFile)) {
        const saved = JSON.parse(fs.readFileSync(dumpFile, 'utf8'));
        const now = Date.now();
        for (const [k, entry] of Object.entries(saved || {})) {
          if (!entry || (entry.exp && entry.exp < now)) continue;
          data.set(k, { v: deserializeValue(entry.v), exp: entry.exp || 0 });
        }
      }
    } catch {}
  }

  const flushNow = () => {
    if (!dumpFile) return;
    try {
      const out = {};
      const now = Date.now();
      for (const [k, entry] of data.entries()) {
        if (!shouldSave(k)) continue;
        if (entry.exp && entry.exp < now) continue;
        out[k] = { v: serializeValue(entry.v), exp: entry.exp || 0 };
      }
      fs.writeFileSync(dumpFile, JSON.stringify(out));
    } catch {}
  };
  const scheduleFlush = (touchedKeys) => {
    if (!dumpFile || !touchedKeys.some(shouldSave)) return;
    flushNow();
  };

  const live = (k) => { const e = data.get(k); if (e && e.exp && e.exp < Date.now()) { data.delete(k); return undefined; } return e; };
  const ops = {
    GET: (k) => live(k)?.v ?? null,
    SET: (k, v, ...opt) => {
      const o = opt.map((x) => String(x).toUpperCase());
      if (o.includes('NX') && live(k)) return null;
      const ex = o.indexOf('EX');
      data.set(k, { v, exp: ex >= 0 ? Date.now() + Number(opt[ex + 1]) * 1000 : 0 });
      scheduleFlush([k]);
      return 'OK';
    },
    INCR: (k) => ops.INCRBY(k, 1),
    INCRBY: (k, n) => { const e = live(k) || { v: '0', exp: 0 }; data.set(k, e); e.v = String(Number(e.v) + Number(n)); return Number(e.v); },
    DECRBY: (k, n) => ops.INCRBY(k, -Number(n)),
    DEL: (...ks) => { const n = ks.reduce((cnt, k) => cnt + (data.delete(k) ? 1 : 0), 0); if (n) scheduleFlush(ks); return n; },
    EXPIRE: (k, s) => { const e = live(k); if (!e) return 0; e.exp = Date.now() + Number(s) * 1000; scheduleFlush([k]); return 1; },
    HSET: (k, ...fv) => { const e = live(k) || { v: new Map(), exp: 0 }; data.set(k, e); let n = 0; for (let i = 0; i < fv.length; i += 2) { if (!e.v.has(fv[i])) n++; e.v.set(fv[i], fv[i + 1]); } scheduleFlush([k]); return n; },
    HGET: (k, f) => live(k)?.v.get(f) ?? null,
    HINCRBY: (k, f, n) => { const e = live(k) || { v: new Map(), exp: 0 }; data.set(k, e); const x = Number(e.v.get(f) || 0) + Number(n); e.v.set(f, String(x)); return x; },
    HDEL: (k, ...fs) => { const e = live(k); if (!e) return 0; const n = fs.reduce((cnt, f) => cnt + (e.v.delete(f) ? 1 : 0), 0); if (n) scheduleFlush([k]); return n; },
    HGETALL: (k) => { const e = live(k); return e ? [...e.v].flat() : []; },
    HLEN: (k) => live(k)?.v.size ?? 0,
    RPUSH: (k, ...vs) => { const e = live(k) || { v: [], exp: 0 }; data.set(k, e); e.v.push(...vs); scheduleFlush([k]); return e.v.length; },
    LPOP: (k, n = 1) => { const e = live(k); if (!e || !e.v.length) return null; const out = e.v.splice(0, Number(n)); if (!e.v.length) data.delete(k); scheduleFlush([k]); return out; },
    LRANGE: (k, a, b) => { const l = live(k)?.v || []; const s = Number(a) < 0 ? l.length + Number(a) : Number(a); const t = Number(b) < 0 ? l.length + Number(b) : Number(b); return l.slice(Math.max(0, s), t + 1); },
    LTRIM: (k, a, b) => { const e = live(k); if (!e) return 'OK'; e.v = ops.LRANGE(k, a, b); scheduleFlush([k]); return 'OK'; },
  };
  return {
    kind: 'memory',
    // Trusted local creation seam only. All checks and writes run synchronously
    // in this single process, without an await or a client-supplied receipt.
    // Redis REST/TCP deliberately have no implementation of this capability.
    claimVisitorCreation({studio,ownerId,member,state} = {}) {
      if(typeof studio!=='string'||!/^[a-z0-9-]{3,32}$/.test(studio)||
        typeof ownerId!=='string'||!/^[a-f0-9]{16}$/.test(ownerId)||
        member?.u!==ownerId||typeof member.id!=='string'||!/^[a-f0-9]{8}$/.test(member.id)||
        typeof member.tok!=='string'||!/^[a-f0-9]{24}$/.test(member.tok)||
        !Number.isSafeInteger(member.seen)||!Array.isArray(state?.stage)||state.stage.length!==1||state.stage[0]!==member.id||state.live?.on)return false;
      const k='g:'+studio+':', receipt='g:visitor-v1:creation-owner:'+studio+':'+member.id;
      const existingMembers=live(k+'m');
      if(live(k+'owner')||live(k+'host')||live(k+'state')||live(k+'reserved')||live(receipt)||
        (existingMembers&&(!(existingMembers.v instanceof Map)||existingMembers.v.size!==0)))return false;
      // Serialize before writes; no partial state on an invalid internal object.
      const owner=JSON.stringify({u:ownerId}), jsonMember=JSON.stringify(member), jsonState=JSON.stringify(state);
      const proof=JSON.stringify({kind:'visitor-creation-owner.v1',studio,creator:ownerId,host:member.id,creationId:require('node:crypto').randomUUID()});
      const roomTtl=6*3600, ownerTtl=24*3600;
      ops.SET(k+'owner',owner,'EX',ownerTtl);
      ops.SET(k+'host',member.id,'EX',roomTtl);
      ops.SET(k+'state',jsonState,'EX',roomTtl);
      ops.HSET(k+'m',member.id,jsonMember);
      ops.EXPIRE(k+'m',roomTtl);
      ops.SET(receipt,proof,'EX',ownerTtl);
      return true;
    },
    async pipe(cmds) {
      // STORE_LATENCY_MS (tests only) adds a random network-like delay, so races that a real Redis would show also
      // show up against the in-memory store.
      if (LATENCY) await new Promise((r) => setTimeout(r, Math.random() * LATENCY));
      return cmds.map(([c, ...a]) => ops[c.toUpperCase()](...a.map(String)));
    },
  };
}

const store = REST_URL && REST_TOKEN ? upstashRest() : TCP_URL ? redisTcp() : memory();
// Names only (never values) for the health check.
const detected = ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'REDIS_URL', 'KV_URL'].filter((k) => process.env[k]);
module.exports = { store, detected };
