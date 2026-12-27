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
  const reservationKey=studio=>'g:visitor-v1:reservation:'+studio;
  const usedKey=studio=>'g:visitor-v1:reservation-used:'+studio;
  const parseLocal=v=>{try{return typeof v==='string'?JSON.parse(v):null}catch{return null}};
  const uuid=()=>require('node:crypto').randomUUID();
  const validLifetime=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
  // Trusted creation seam only. No client-supplied receipt or async gaps.
  function claimCreation({studio,ownerId,member,state}={},reserved=false){
    if(typeof studio!=='string'||!/^[a-z0-9-]{3,32}$/.test(studio)||
      typeof ownerId!=='string'||!/^[a-f0-9]{16}$/.test(ownerId)||
      member?.u!==ownerId||typeof member.id!=='string'||!/^[a-f0-9]{8}$/.test(member.id)||
      typeof member.tok!=='string'||!/^[a-f0-9]{24}$/.test(member.tok)||
      !Number.isSafeInteger(member.seen)||!Array.isArray(state?.stage)||state.stage.length!==1||state.stage[0]!==member.id||state.live?.on)return false;
    const k='g:'+studio+':', receipt='g:visitor-v1:creation-owner:'+studio+':'+member.id;
    const existingMembers=live(k+'m');
    // Any preexisting room ownership, state or member lineage is unverified;
    // do not retrofit a creator receipt onto waiting or legacy rooms.
    if(live(k+'owner')||live(k+'host')||live(k+'state')||live(receipt)||
      (existingMembers&&(!(existingMembers.v instanceof Map)||existingMembers.v.size!==0)))return false;
    const roomTtl=6*3600, ownerTtl=24*3600;
    let lifetime=uuid(), receiptTtl=ownerTtl, remaining=0, streamId=null;
    if(reserved){
      const entry=live(reservationKey(studio)), p=parseLocal(entry?.v), r=p&&parseLocal(ops.GET('str:'+p.streamId));
      if(!p||p.kind!=='visitor-creation-reservation.v1'||p.studio!==studio||p.creator!==ownerId||!validLifetime(p.creationId)||
        ops.GET(k+'reserved')!==ownerId||live(usedKey(studio))||
        !r||r.id!==p.streamId||r.studio!==studio||r.owner!==ownerId||!['ready','live'].includes(r.status))return false;
      remaining=Math.floor((entry.exp-Date.now())/1000);
      if(remaining<1)return false;
      lifetime=p.creationId;streamId=p.streamId;receiptTtl=Math.min(ownerTtl,remaining);
    }else if(live(k+'reserved')||live(reservationKey(studio)))return false;
    const owner=JSON.stringify({u:ownerId}), jsonMember=JSON.stringify(member), jsonState=JSON.stringify(state);
    const proof=JSON.stringify({kind:reserved?'visitor-creation-owner.reserved.v1':'visitor-creation-owner.v1',studio,creator:ownerId,host:member.id,creationId:lifetime,...(reserved?{streamId}:{})});
    ops.SET(k+'owner',owner,'EX',ownerTtl);
    ops.SET(k+'host',member.id,'EX',roomTtl);
    ops.SET(k+'state',jsonState,'EX',roomTtl);
    ops.HSET(k+'m',member.id,jsonMember);
    ops.EXPIRE(k+'m',roomTtl);
    // Preserve the old touch() behavior for prepared metadata, without
    // rewriting the fresh room after an asynchronous boundary.
    ops.EXPIRE(k+'chat',roomTtl);ops.EXPIRE(k+'brief',roomTtl);ops.EXPIRE(k+'shortInv',ownerTtl);
    ops.SET(receipt,proof,'EX',receiptTtl);
    if(reserved)ops.SET(usedKey(studio),lifetime,'EX',remaining);
    return true;
  }
  function reservationFor(record){
    if(!record||typeof record.studio!=='string')return null;
    const p=parseLocal(ops.GET(reservationKey(record.studio)));
    return p?.kind==='visitor-creation-reservation.v1'&&p.studio===record.studio&&p.streamId===record.id&&p.creator===record.owner&&validLifetime(p.creationId)?p:null;
  }
  function retireReservation(record){
    const p=reservationFor(record);
    if(!p)return false;
    const studio=record.studio,host=ops.GET('g:'+studio+':host'), key='g:visitor-v1:creation-owner:'+studio+':'+host;
    const proof=parseLocal(ops.GET(key));
    if(proof?.kind==='visitor-creation-owner.reserved.v1'&&proof.streamId===p.streamId&&proof.creationId===p.creationId&&proof.creator===p.creator)ops.DEL(key);
    ops.DEL(reservationKey(studio),usedKey(studio));
    return true;
  }
  return {
    kind: 'memory',
    // Legacy/anonymous start must not act on a stale reservation lookup
    // after a newer trusted stream reservation or owner claim.
    claimLegacyStudioOwner({studio,owner,expectedReserved}={}){
      if(typeof studio!=='string'||!/^[a-z0-9-]{1,32}$/.test(studio)||!owner||typeof owner!=='object')return 'scope_changed';
      const k='g:'+studio+':', reserved=ops.GET(k+'reserved');
      if((reserved||null)!==(expectedReserved||null))return 'scope_changed';
      const existing=ops.GET(k+'owner');
      if(existing)return reserved&&parseLocal(existing)?.u!==reserved?'scope_changed':'exists';
      if(reserved&&owner.u!==reserved)return 'scope_changed';
      ops.SET(k+'owner',JSON.stringify(owner),'EX',24*3600);
      return 'claimed';
    },
    claimVisitorCreation(input){return claimCreation(input,false);},
    claimReservedVisitorCreation(input){return claimCreation(input,true);},
    // Reserve a newly created, authenticated stream and its immutable
    // lifetime before any subsequent owner host open. Local memory only.
    claimVisitorReservation({record,thumb=null}={}){
      if(!record||typeof record.id!=='string'||!/^[a-f0-9]{16}$/.test(record.id)||
        typeof record.owner!=='string'||!/^[a-f0-9]{16}$/.test(record.owner)||
        typeof record.studio!=='string'||!/^gather-[a-f0-9]{12}$/.test(record.studio)||
        !['ready','scheduled'].includes(record.status)||!Number.isSafeInteger(record.createdAt)||
        (record.hasThumb&&(typeof thumb!=='string'||thumb.length>900_000||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(thumb))))return false;
      const k='g:'+record.studio+':', stream='str:'+record.id, list='str:list:'+record.owner, thumbKey='str:t:'+record.id;
      const listValue=live(list), existingMembers=live(k+'m');
      if(live(stream)||live(thumbKey)||live(k+'owner')||live(k+'host')||live(k+'state')||live(k+'reserved')||
        live(reservationKey(record.studio))||live(usedKey(record.studio))||
        (existingMembers&&(!(existingMembers.v instanceof Map)||existingMembers.v.size!==0))||
        (listValue&&!Array.isArray(listValue.v)))return false;
      const serialized=JSON.stringify(record), proof=JSON.stringify({kind:'visitor-creation-reservation.v1',studio:record.studio,
        creator:record.owner,streamId:record.id,creationId:uuid()});
      ops.SET(stream,serialized,'EX',90*86400);
      if(record.hasThumb)ops.SET(thumbKey,thumb,'EX',90*86400);
      ops.RPUSH(list,record.id);ops.LTRIM(list,-100,-1);
      ops.SET(k+'reserved',record.owner,'EX',31*86400);
      ops.SET(reservationKey(record.studio),proof,'EX',31*86400);
      return true;
    },
    // Optional local scheduled notifications must start only after reservation
    // succeeds, and may not resurrect an edited, cancelled or deleted stream.
    visitorReservationMailCurrent(record){
      const current=parseLocal(ops.GET('str:'+record.id));
      const account=parseLocal(ops.GET('acct:u:'+record.owner));
      if(record.localReservation&&!reservationFor(record))return false;
      return !!current&&account?.id===record.owner&&current.owner===record.owner&&current.studio===record.studio&&
        current.status===record.status&&current.status==='scheduled'&&current.notificationGeneration===record.notificationGeneration&&
        ['title','description','when','tz','duration','invites','notifyPrefs'].every(key=>JSON.stringify(current[key])===JSON.stringify(record[key]));
    },
    finalizeVisitorReservationMail(record){
      if(!this.visitorReservationMailCurrent(record))return false;
      const current=parseLocal(ops.GET('str:'+record.id));
      ops.SET('str:'+record.id,JSON.stringify({...current,mail:record.mail,mailIds:record.mailIds}),'EX',90*86400);
      return true;
    },
    // Read latest record, compare non-mail fields and update in one local
    // operation. Concurrent reminder finalization is merged, not overwritten.
    updateLocalStream({before,after,thumb,reschedule}={}){
      const current=parseLocal(ops.GET('str:'+before?.id));
      const comparable=r=>Object.fromEntries(Object.entries(r||{}).filter(([key])=>key!=='mail'&&key!=='mailIds'));
      if(!current||current.owner!==before.owner||['cancelled','ended'].includes(current.status)||
        JSON.stringify(comparable(current))!==JSON.stringify(comparable(before)))return null;
      const oldIds=current.mailIds||[];
      const next={...after,mail:reschedule?null:current.mail,mailIds:reschedule?[]:oldIds};
      if(reschedule)next.notificationGeneration=uuid();
      if(thumb!==undefined){
        if(thumb)ops.SET('str:t:'+next.id,thumb,'EX',90*86400);
        else ops.DEL('str:t:'+next.id);
      }
      ops.SET('str:'+next.id,JSON.stringify(next),'EX',90*86400);
      return {record:next,oldIds:reschedule?oldIds:[]};
    },
    cancelLocalStream(record){
      const current=parseLocal(ops.GET('str:'+record?.id));
      if(!current||current.owner!==record.owner)return null;
      const oldIds=current.mailIds||[], next={...current,mailIds:[],status:'cancelled'};
      ops.SET('str:'+current.id,JSON.stringify(next),'EX',90*86400);
      retireReservation(current);
      return {record:next,oldIds};
    },
    finishVisitorReservation(record){
      if(!['cancelled','ended'].includes(record?.status)||!reservationFor(record))return false;
      const serialized=JSON.stringify(record);
      ops.SET('str:'+record.id,serialized,'EX',90*86400);
      retireReservation(record);
      return true;
    },
    removeVisitorReservation(record){return retireReservation(record);},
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
