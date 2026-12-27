// The public watch page (/w/<studio>): viewers watch, chat, react, ask Sam, send super chats, and raise a hand to
// join the show. Super chats are paid by card on the page (Stripe's embedded checkout, on the host's own account).
//
// Cost model: the feed every viewer reads (`wfeed`) is identical for everyone and served as a GET with a 2-second
// CDN cache, so a thousand viewers cost about one function call every 2 seconds. Only writes (chat, reactions,
// super chats) and a 30-second presence ping are per viewer.
//
// Payments never touch gather: a card super chat goes to the host's Stripe account and shows as paid once Stripe
// confirms it. There is no "I paid in another app" super chat.
module.exports = function makeWatch({ store, K, clean, parse, deliver, loadMembers, HttpError, cleanCode, rid, num, issueWsToken, realtime, db }) {
  const pay = require('./pay')(HttpError);
  // The durable order ledger (lib/ledger.js) lives BESIDE the per-studio g:<code>:orders hash, which stays as it is:
  // the hash is what this show reads, the ledger is the seller's permanent record, keyed by seller and never expiring.
  // A ledger write must never fail a sale, so every call through toLedger() is best effort.
  const orderLedger = require('./ledger')(store, { HttpError });
  /** Who the money belongs to: the connected Stripe account, else the gather account that opened the studio. */
  async function sellerFor(code) {
    const [acctRaw, ownRaw] = await store.pipe([['GET', `g:${code}:stripe`], ['GET', `g:${code}:owner`]]);
    const acct = parse(acctRaw);
    if (acct?.acct) return acct.acct;
    const own = parse(ownRaw);
    if (own?.u) return `u:${own.u}`;
    // An anonymous studio has no seller account, so its orders cannot be attributed durably. Phase 4's eligibility
    // gate requires a connected account before physical items can be sold at all; see audit/shop-2/REPORT.md.
    return `s:${code}`;
  }
  // A ledger write costs several store round trips. settleAuction() runs with g:<code>:shoplock HELD (from wbid,
  // hostAuction and the feed's lazy settle), and that lock gives up after ~2s with a 503 -- so writing the ledger
  // inline there would lengthen the critical section on the hottest path there is, a live auction taking bids.
  // Writes raised while a lock is held are queued and flushed by withLock() once it has released.
  let deferredLedger = null;
  async function writeLedger(code, order) {
    try { await orderLedger.migrate(await sellerFor(code), code, order); }
    catch (e) { console.warn('[ledger] order not recorded:', e?.message || e); }
  }
  async function toLedger(code, order) {
    if (deferredLedger) deferredLedger.push([code, order]); // inside a lock: write it once the lock is gone
    else await writeLedger(code, order);
    return order;
  }
  async function flushLedger(queue) {
    for (const [code, order] of queue) await writeLedger(code, order);
  }
  const VOICE_RE = /^data:audio\/(webm|ogg|mp4|mpeg|wav)[^;,]*(;[a-z0-9=.-]+)*;base64,[A-Za-z0-9+/=]+$/i;
  const TTL = 6 * 3600;
  const LEDGER_TTL = 30 * 86400; // orders and auction wins: kept a month for the host's sales report
  const REACTS = ['❤️', '🔥', '😂', '👏', '🎉', '😮'];
  const WK = (code) => ({ chat: `g:${code}:wchat`, viewers: `g:${code}:viewers`, sc: `g:${code}:sc`, rl: (v) => `g:${code}:wrl:${v}`, react: (b, i) => `g:${code}:wr:${b}:${i}` });
  const bucket = (t = Date.now()) => Math.floor(t / 10_000);
  // ---------------------------------------------------------------- challenges: play the streamer, and keep score
  const PLATFORMS = ['pc', 'playstation', 'xbox', 'switch', 'mobile', 'other'];
  const FORMATS = ['ft1', 'ft3', 'bo3', 'bo5', 'timed'];
  const gameSlug = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32);
  // Records outlive the show, so they hang off the host's ACCOUNT and the game, never the studio code.
  const recKey = (ownerId, game) => `rec:${ownerId}:${game}`;
  const START_ELO = 1200;
  /** Standard Elo. K is 32 until someone has 10 games on the board, then 16. */
  const nextElo = (mine, theirs, score, played) => {
    const k = played < 10 ? 32 : 16;
    const expected = 1 / (1 + 10 ** ((theirs - mine) / 400));
    return Math.round(mine + k * (score - expected));
  };
  const blankRec = (name) => ({ name: clean(name, 24), w: 0, l: 0, d: 0, elo: START_ELO, played: 0, ts: 0 });
  /** The studio's owner account id, or '' for an anonymous studio (whose results are exhibition only). */
  async function ownerAccount(code) {
    const [raw] = await store.pipe([['GET', K(code).owner]]);
    const o = parse(raw);
    return o && typeof o.u === 'string' ? o.u : '';
  }
  async function readRecord(ownerId, game, uid) {
    if (!ownerId || !game || !uid) return null;
    const [raw] = await store.pipe([['HGET', recKey(ownerId, game), uid]]);
    return parse(raw);
  }
  /** Attach each queued player's head-to-head record, so the host sees who they are taking on. */
  async function withRecords(code, list) {
    const owner = await ownerAccount(code);
    const out = [];
    for (const e of list) {
      const rec = owner && e.game && e.uid ? await readRecord(owner, e.game, e.uid) : null;
      out.push({ ...e, rec: rec || null });
    }
    return out;
  }
  /**
   * Write a settled challenge onto both sides' records for that game, and move both Elos.
   * Needs a signed-in challenger and a studio with an account behind it; anything else is exhibition only.
   */
  async function recordResult(code, entry, outcome) {
    const owner = await ownerAccount(code);
    const game = gameSlug(entry.game);
    const uid = entry.uid;
    if (!owner || !game || !uid || owner === uid) return null;
    const key = recKey(owner, game);
    const [theirRaw, hostRaw] = await store.pipe([['HGET', key, uid], ['HGET', key, 'host']]);
    const them = parse(theirRaw) || blankRec(entry.name);
    const host = parse(hostRaw) || blankRec('Host');
    // score from the challenger's side
    const theirScore = outcome === 'challenger' ? 1 : outcome === 'draw' ? 0.5 : 0;
    const theirElo = nextElo(them.elo ?? START_ELO, host.elo ?? START_ELO, theirScore, them.played || 0);
    const hostElo = nextElo(host.elo ?? START_ELO, them.elo ?? START_ELO, 1 - theirScore, host.played || 0);
    them.name = clean(entry.name, 24) || them.name;
    if (outcome === 'challenger') them.w++; else if (outcome === 'draw') them.d++; else them.l++;
    if (outcome === 'host') host.w++; else if (outcome === 'draw') host.d++; else host.l++;
    them.played = (them.played || 0) + 1;
    host.played = (host.played || 0) + 1;
    them.elo = theirElo;
    host.elo = hostElo;
    them.ts = Date.now();
    host.ts = Date.now();
    await store.pipe([['HSET', key, uid, JSON.stringify(them)], ['HSET', key, 'host', JSON.stringify(host)]]);
    return them;
  }
  /** One writer at a time for a studio's stock and auction (a short Redis lock), so a last-item drop can't sell twice
      and two bids can't both win. Waits up to ~2 s, then asks the viewer to try again. */
  async function publishFeed(code, members, msg) {
    if (members?.size) await deliver(code, members, msg);
    else realtime?.publish?.(code, msg, { audience: 'all' });
  }
  const DEFAULT_REWARDS = [
    { id: 'highlight', label: 'A highlighted message', cost: 100, icon: '✨', hint: 'Your message, highlighted for everyone', enabled: true },
    { id: 'song', label: 'A song request', cost: 250, icon: '🎵', hint: 'Artist and song', enabled: true },
  ];
  function xpRewardsFor(st) {
    const custom = Array.isArray(st?.watch?.xpRewards) ? st.watch.xpRewards : null;
    if (!custom || !custom.length) return DEFAULT_REWARDS.map((r) => ({ ...r }));
    return custom.slice(0, 8).map((r) => ({
      id: String(r?.id || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24) || rid(3),
      label: clean(r?.label, 48) || 'Custom reward',
      cost: Math.max(5, Math.min(50000, Math.round(Number(r?.cost) || 100))),
      icon: clean(r?.icon, 8) || '✨',
      hint: clean(r?.hint, 80) || 'Write your message…',
      enabled: r?.enabled !== false,
    }));
  }
  function xpRewardsMap(st) {
    return Object.fromEntries(xpRewardsFor(st).filter((r) => r.enabled !== false).map((r) => [r.id, r]));
  }
  const REWARDS = xpRewardsMap(null);
  async function withLock(key, fn) {
    for (let i = 0; i < 40; i++) {
      const [ok] = await store.pipe([['SET', key, '1', 'NX', 'EX', 5]]);
      if (ok) {
        // Only the outermost lock owns the queue, so nested locks do not flush early.
        const outer = deferredLedger;
        if (!outer) deferredLedger = [];
        const mine = outer ? null : deferredLedger;
        try { return await fn(); }
        finally {
          await store.pipe([['DEL', key]]);
          if (mine) { deferredLedger = null; await flushLedger(mine); }
        }
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new HttpError(503, 'Lots of people are buying right now. Try again in a second.');
  }

  async function stateOf(code) { const [st] = await store.pipe([['GET', K(code).state]]); return parse(st); }
  /**
   * What a viewer may see of the host's watch settings.
   *
   * Payments are card-only, on the page, so a viewer is never sent the host's payment handles. This used to
   * publish every approved handle (venmo, cashapp, paypal, …) and to switch super chats on when any of them was
   * set -- which both leaked them to anyone who could fetch the feed and let a viewer put a "paid in another app"
   * message on screen that nobody had taken money for. Super chats are now live only when the host's Stripe
   * account is connected and ready; the handles still drive on-stage tip cards and QR codes, which is what they
   * are for.
   */
  function publicWatch(st, card = false) {
    const w = st?.watch || {};
    return {
      card: !!(w.supers && card),
      pk: (w.supers || st?.shop?.checkoutCard) && card ? pay.pk() : '',
      shopCard: !!(st?.shop?.checkoutCard !== false && card),
      chat: w.chat !== false,
      supers: !!(w.supers && card),
      bounties: w.bounties !== false,
      join: !!w.join,
      voice: w.voice !== false,
      min: w.min || 2,
      slow: w.slow || 0,
      about: w.about || '',
      links: w.links || [],
      pin: w.pin || '',
      lobby: w.lobby || '',
      rig: w.rig || '',
      goal: w.goal?.target > 0 ? { label: w.goal.label || '', target: w.goal.target } : null,
      goalEffects: Array.isArray(w.goalEffects) ? w.goalEffects : [],
      hotSeat: w.hotSeat?.on ? { on: true, min: w.hotSeat.min || 25, sec: w.hotSeat.sec || 60 } : { on: false, min: 25, sec: 60 },
      // How long a turn runs for this host, so someone in the line is told the wait, not just a number.
      turnAvg: Number(w.turnAvg) > 0 ? Math.min(90 * 60000, Math.round(w.turnAvg)) : 0,
      rewards: w.rewards !== false,
      xpRewards: xpRewardsFor(st),
    };
  }
  async function viewer(code, body) {
    const vid = String(body.vid || '').replace(/[^a-f0-9]/g, '').slice(0, 16);
    const [raw] = vid ? await store.pipe([['HGET', WK(code).viewers, vid]]) : [null];
    const v = parse(raw);
    const tokA = typeof v?.tok === 'string' ? Buffer.from(v.tok) : null;
    const tokB = typeof body?.vtok === 'string' ? Buffer.from(body.vtok) : null;
    if (!v || !tokA || !tokB || !tokA.length || tokA.length !== tokB.length || !require('crypto').timingSafeEqual(tokA, tokB)) {
      throw new HttpError(401, 'Your chat session ended. Reload the page to rejoin the chat.');
    }
    v.seen = Date.now();
    await store.pipe([['HSET', WK(code).viewers, vid, JSON.stringify(v)], ['EXPIRE', WK(code).viewers, TTL]]);
    return { vid, ...v };
  }
  function muted(st, name) {
    const mod = st?.mod || {}, user = String(name).toLowerCase(), now = Date.now();
    if ((mod.blocked || []).some((b) => b.user === user && (b.src === 'watch' || b.src === 'studio'))) return 'The host has blocked you from chatting.';
    const t = (mod.timeouts || []).find((x) => x.user === user && x.until > now);
    return t ? `You’re timed out for ${Math.ceil((t.until - now) / 60000)} more minute(s).` : '';
  }

  const api = {
    /** Internal trusted read adapter for the dedicated visitor lifecycle. Not
     * a route and not authorization; the caller must validate visitor scope.
     * Uses existing public chat moderation but never invokes the broad Watch
     * feed, its commerce operations, or viewer presence mutations. */
    async readVisitorPublishedLiveChat(scope) {
      const code = cleanCode(scope?.studio);
      if (!code || code !== scope?.studio || typeof scope?.subject !== 'string' || !scope.subject) throw new HttpError(400, 'Visitor scope required.');
      const k = WK(code);
      const [raw, chat, reports, deleted] = await store.pipe([
        ['GET', K(code).state], ['LRANGE', k.chat, -80, -1],
        ['HGETALL', `g:${code}:wrep`], ['HGETALL', `g:${code}:wdel`],
      ]);
      const st = parse(raw);
      const at = Date.now();
      if (!st) return { found:false, at };
      const hidden = new Set(Array.isArray(st.mod?.hidden) ? st.mod.hidden : []);
      for (let i=0;i<(deleted || []).length;i+=2) hidden.add(deleted[i]);
      for (let i=0;i<(reports || []).length;i+=2) {
        if (Number(reports[i+1] || 0) >= 3) hidden.add(reports[i]);
      }
      const ordinary = (chat || []).map(parse).filter(x => x && x.src === 'watch' &&
        (x.scope == null || x.scope === 'every') && !hidden.has(x.id) && !muted(st, x.name) &&
        x.paid == null && x.amount == null && x.sc == null && x.status == null &&
        !x.bounty && !x.reward && !x.sys && !x.ai && !x.samQ && !x.producer);
      const live = st.live?.on === true ? {
        on:true, since:st.live.since,
        links:(Array.isArray(st.live.links) ? st.live.links.slice(0,7) : []).map(l=>({kind:l?.kind,url:l?.url})),
      } : null;
      return {
        found:true, at, title:typeof st.title === 'string' ? st.title : '',
        live, watch:{chat:st.watch?.chat !== false},
        // Explicit field copy: no raw store record, attachment or admin object.
        chat:ordinary.map(x=>({id:x.id,src:'watch',name:x.name,text:x.text,ts:x.ts,host:x.host === true})),
        gone:[...hidden].slice(-150),
      };
    },
    /** Public and cacheable: everything a viewer's page needs, identical for every viewer. */
    async wfeed(body) {
      const code = cleanCode(body.studio);
      if (!code) throw new HttpError(400, 'That watch link is missing its studio code.');
      const k = WK(code), b = bucket();
      const [st0] = await store.pipe([['GET', K(code).state]]);
      const pollId = parse(st0)?.poll?.id || 'none';
      const [st, chat, viewers, scs, caps, likes, reps, votes, queue, dels, stripeRaw, xpRaw, membersRaw, ...rc] = await store.pipe([
        ['GET', K(code).state], ['LRANGE', k.chat, -80, -1], ['HGETALL', k.viewers], ['HGETALL', k.sc], ['LRANGE', `g:${code}:wcap`, -3, -1],
        ['HGETALL', `g:${code}:wlikes`], ['HGETALL', `g:${code}:wrep`], ['HGETALL', `g:${code}:wpoll:${pollId}`], ['HGETALL', `g:${code}:wq`], ['HGETALL', `g:${code}:wdel`], ['GET', `g:${code}:stripe`], ['HGETALL', `g:${code}:wxp`], ['HGETALL', K(code).members],
        ...REACTS.flatMap((_, i) => [['GET', k.react(b, i)], ['GET', k.react(b - 1, i)]]),
      ]);
      const s = parse(st);
      if (!s) return { found: false, at: Date.now() };
      const now = Date.now();
      let count = 0; const here = [];
      for (let i = 1; i < (viewers || []).length; i += 2) { const v = parse(viewers[i]); if (v && now - v.seen < 45_000) { count++; if (v.named && here.length < 12) here.push(v.name); } }
      const status = {}; let raised = 0;
      for (let i = 0; i < (scs || []).length; i += 2) { const x = parse(scs[i + 1]); if (x) { status[scs[i]] = x.status; if (x.status === 'confirmed' || x.status === 'answered') raised += Number(x.amount) || 0; } }
      const hidden = new Set(s.mod?.hidden || []);
      const pairs = (flat) => { const o = {}; for (let i = 0; i < (flat || []).length; i += 2) o[flat[i]] = flat[i + 1]; return o; };
      const likeN = pairs(likes), repN = pairs(reps), delN = pairs(dels);
      for (const id of Object.keys(delN)) hidden.add(id); // deleted by the viewer who wrote it
      // Three spam reports hide a message for everyone until the host restores it.
      const items = (chat || []).map((x) => parse(x)).filter((x) => x && !hidden.has(x.id) && !muted(s, x.name) && !(Number(repN[x.id] || 0) >= 3 && !x.paid))
        .map((x) => ({ ...(x.sc ? { ...x, status: status[x.sc] || x.status } : x), likes: Number(likeN[x.id] || 0) }));
      // Messages viewers already have on screen that should go: deleted, hidden by the host, or reported away.
      const gone = [...hidden, ...Object.keys(repN).filter((id) => Number(repN[id]) >= 3)].slice(-150);
      const pv = pairs(votes), poll = s.poll ? { ...s.poll, counts: s.poll.opts.map((_, i) => Number(pv[i] || 0)) } : null;
      // Auto-settle prediction XP payouts once the host (or scoreboard) sets poll.answer >= 0
      if (poll && poll.kind === 'predict' && poll.answer >= 0) {
        const [settled] = await store.pipe([['SET', `g:${code}:wpreddone:${poll.id}`, '1', 'NX', 'EX', TTL]]);
        if (settled) {
          const [wagersRaw] = await store.pipe([['HGETALL', `g:${code}:wpred:${poll.id}`]]);
          const cmds = [];
          for (let i = 0; i < (wagersRaw || []).length; i += 2) {
            const wg = parse(wagersRaw[i + 1]);
            if (wg && wg.opt === poll.answer && wg.stake > 0) {
              cmds.push(['HINCRBY', `g:${code}:wxp`, wg.name, wg.stake * 2]);
            }
          }
          if (cmds.length) await store.pipe([...cmds, ['EXPIRE', `g:${code}:wxp`, TTL]]);
        }
      }
      const xpPairs = pairs(xpRaw);
      const topFans = Object.entries(xpPairs).map(([name, xp]) => ({ name, xp: Number(xp) || 0 })).filter((x) => x.xp > 0).sort((a, b) => b.xp - a.xp).slice(0, 8);
      const q = Object.values(pairs(queue)).map((x) => parse(x)).filter(Boolean).sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.ts - b.ts);
      const reacts = Object.fromEntries(REACTS.map((e, i) => [e, Number(rc[i * 2] || 0) + Number(rc[i * 2 + 1] || 0)]));
      const f = s.featured;
      return {
        found: true, at: now, gone, title: clean(s.title, 100), color: /^#[0-9a-f]{6}$/i.test(s.brand?.color || '') ? s.brand.color : null,
        streamType: ['live', 'shopping', 'gamer'].includes(s.streamType) ? s.streamType : 'live',
        hashtags: Array.isArray(s.hashtags) ? s.hashtags : [],
        brandLogo: s.brand?.logo || '',
        notices: Array.isArray(s.notices) ? s.notices : [],
        whatNext: s.whatNext || null,
        aiSpotlight: s.aiSpotlight || null,
        live: s.live || null, rec: !!s.rec?.on, watch: publicWatch(s, pay.enabled() && !!parse(stripeRaw)?.ready), chat: items, viewers: count, here, reacts, raised: Math.round(raised * 100) / 100,
        caps: (caps || []).map((x) => parse(x)).filter((x) => x && now - x.ts < 15_000), capsOnStage: !!s.captions?.on, aspect: s.aspect || '16:9',
        shop: s.shop || null, showcase3d: s.showcase3d || null,
        replay: s.replay?.published ? s.replay : null,
        replays: Array.isArray(s.replays) ? s.replays.filter((x) => x?.published) : [],
        schedule: await (async () => {
          const list = Array.isArray(s.schedule) ? s.schedule : [];
          if (!list.length) return [];
          const counts = await store.pipe(list.map((sh) => ['HLEN', `g:${code}:rsvp:${sh.id}`]));
          return list.map((sh, i) => ({ ...sh, rsvpCount: Number(counts[i]) || 0 }));
        })(),
        poll, emotes: s.emotes || [], focus: s.focus ?? 0.5,
        score: (() => { const e = (s.elements || []).find((x) => x?.type === 'score' && !x.hidden); return e ? { a: e.a, b: e.b, sa: e.sa, sb: e.sb, round: e.round || '', map: e.map || '', ca: e.ca, cb: e.cb } : null; })(),
        // The host's live game HUD, for the watch page's game strip. `at` above is the clock a viewer
        // counts the running timer from.
        gamerHud: s.gamerHud && s.streamType === 'gamer' ? s.gamerHud : null,
        squad: (() => {
          if (s.streamType !== 'gamer') return [];
          const custom = Array.isArray(s.gamerHud?.squad) ? s.gamerHud.squad : [];
          if (custom.length) return custom.slice(0, 6);
          const mList = Object.values(pairs(membersRaw)).map((x) => parse(x)).filter(Boolean);
          const stageSet = new Set(Array.isArray(s.stage) ? s.stage : []);
          const hostName = clean(s.hostName, 32) || 'Host';
          const out = [{ name: hostName, role: 'IGL / Host', status: s.live?.on ? 'live' : 'ready' }];
          for (const m of mList) {
            if (!m?.name || m.name === hostName) continue;
            if (!stageSet.size || stageSet.has(m.id)) {
              out.push({ name: clean(m.name, 28), role: (s.roles && s.roles[m.id]) ? clean(s.roles[m.id], 20) : 'Squad', status: 'live' });
            }
          }
          if (s.gamerHud?.playing && !out.some((x) => x.name === s.gamerHud.playing)) {
            out.push({ name: clean(s.gamerHud.playing, 28), role: 'Challenger', status: 'live' });
          }
          return out.slice(0, 6);
        })(),
        queue: { open: !!s.watch?.queue, size: q.filter((x) => x.status !== 'called').length, up: q.filter((x) => x.status !== 'called').slice(0, 5).map((x) => x.name) },
        featured: f ? { id: f.id, name: f.name, text: f.text, src: f.src, paid: f.paid || '' } : null,
        bounties: (s.bounties || []).filter((b) => b.status === 'active' || (b.status !== 'pending' && Date.now() - (b.endedAt || 0) < 10 * 60e3)).slice(-6),
        bountyCfg: s.bountyCfg || null,
        topFans,
        team: { mods: (s.mod?.moderators || []).map((m) => String(m?.name || '').slice(0, 40)).filter(Boolean).slice(0, 12) },
        purchaseAlert: s.purchaseAlert && now - (s.purchaseAlert.ts || 0) < 15_000 ? s.purchaseAlert : null,
        voiceOnAir: s.voiceOnAir && now - (s.voiceOnAir.ts || 0) < ((s.voiceOnAir.dur || 10) + 4) * 1000 ? s.voiceOnAir : null,
        sponsors: s.sponsors?.activeId ? (s.sponsors.slots || []).find((x) => x.id === s.sponsors.activeId) || null : null,
        countdown: s.countdown?.on ? s.countdown : null,
        shoutout: s.shoutout && now - (s.shoutout.ts || 0) < 120_000 ? s.shoutout : null,
        raid: s.raid && s.raid.at > now - 60_000 ? s.raid : null,
        ...(await liveEventsOf(code).catch(() => ({ auction: null, giveaway: null }))),
        groupbuy: await groupBuyFeed(code).catch(() => null),
        drop: await dropFeed(code).catch(() => null),
        pricegame: await gameFeed(code).catch(() => null),
      };
    },

    /** A viewer picks a name for the chat. Returns a private token for their later messages. */
    async whello(body) {
      const code = cleanCode(body.studio);
      // A signed-in viewer chats under their account name, with a small avatar the page made from their photo.
      let acct = null;
      if (body.acct) { try { acct = await require('./accounts').authUser(String(body.acct)); } catch { throw new HttpError(401, 'Your sign-in ended. Sign in again to chat.'); } }
      const name = acct ? clean(acct.name, 24) : clean(body.name, 24);
      const av = typeof body.av === 'string' && body.av.length <= 9000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(body.av) ? body.av : '';
      const extra = acct ? { uid: acct.id, ...(av ? { av } : {}) } : {};
      if (!code) throw new HttpError(400, 'Missing studio code.');
      if (!name) throw new HttpError(400, 'Pick a name for the chat.');
      if (/^(host|admin|mod|moderator|gather)$/i.test(name)) throw new HttpError(400, 'Pick another name: that one is reserved.');
      const st = await stateOf(code);
      if (!st) throw new HttpError(404, 'This show isn’t on right now.');
      const why = muted(st, name);
      if (why) throw new HttpError(403, why);
      // Renaming an existing session keeps its id, so the viewer's video connection survives choosing a chat name.
      if (body.vid && body.vtok) {
        const v = await viewer(code, body).catch(() => null);
        if (v) {
          await store.pipe([['HSET', WK(code).viewers, v.vid, JSON.stringify({ name, tok: v.tok, seen: Date.now(), named: true, ...extra })]]);
          const wsToken = issueWsToken ? issueWsToken({ studio: code, sub: v.vid, role: 'viewer' }) : '';
          return { vid: v.vid, vtok: v.tok, wsToken, name, signed: !!acct };
        }
      }
      const vid = rid(8), tok = rid(12);
      await store.pipe([['HSET', WK(code).viewers, vid, JSON.stringify({ name, tok, seen: Date.now(), ...(acct ? { named: true } : {}), ...extra })], ['EXPIRE', WK(code).viewers, TTL]]);
      const wsToken = issueWsToken ? issueWsToken({ studio: code, sub: vid, role: 'viewer' }) : '';
      return { vid, vtok: tok, wsToken, name, signed: !!acct };
    },

    /** Presence: keeps the viewer counted. Also tells a queued player when the host calls them. */
    async wping(body) {
      const code = cleanCode(body.studio); const v = await viewer(code, body);
      const [raw, hsRaw] = await store.pipe([['HGET', `g:${code}:wq`, v.vid], ['HGET', `g:${code}:hotseat`, v.vid]]);
      const qe = parse(raw), hs = parse(hsRaw);
      const hotSeat = hs && Date.now() < (hs.expires || 0) ? hs : null;
      // An accepted challenger gets the lobby code here and nowhere else: it never goes in the public feed.
      const queue = qe ? { status: qe.status || 'waiting', ...(qe.status === 'accepted' && qe.lobby ? { lobby: qe.lobby } : {}), ...(qe.game ? { game: qe.game } : {}) } : null;
      return { ok: true, queue, hotSeat };
    },
    /** Public: a custom emote's image, only for emotes the host has published. */
    async wemote(body) {
      const code = cleanCode(body.studio), id = String(body.asset || '').replace(/[^a-z0-9]/g, '').slice(0, 40);
      const st = await stateOf(code);
      if (!st || !(st.emotes || []).some((e) => e.asset === id)) throw new HttpError(404, 'No such emote.');
      const [data] = await store.pipe([['GET', `g:${code}:asset:${id}`]]);
      if (!data) throw new HttpError(404, 'No such emote.');
      return { data };
    },

    /** A viewer's chat message, reaction or super chat claim. */
    async wsend(body) {
      const code = cleanCode(body.studio), k = WK(code);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      if (!st) throw new HttpError(404, 'This show isn’t on right now.');
      const w = publicWatch(st);
      const members = await loadMembers(code);
      // One-tap actions that never use the slow-mode slot.
      if (['like', 'report', 'delete', 'vote', 'queue', 'unqueue'].includes(body.type)) return tapAction(code, st, v, body, members);
      if (body.type === 'voice') return voiceQuestion(code, st, v, body, members);
      if (body.type === 'react') {
        const i = REACTS.indexOf(body.emoji);
        if (i < 0) throw new HttpError(400, 'Unknown reaction.');
        const key = k.react(bucket(), i);
        await store.pipe([['INCR', key], ['EXPIRE', key, 40]]);
        await publishFeed(code, members, { type: 'react', emoji: body.emoji });
        return { ok: true };
      }
      const why = muted(st, v.name);
      if (why) throw new HttpError(403, why);
      // Check the request first, so a refused one (wrong amount, chat off) doesn't use up the viewer's slow-mode slot.
      // Super chats are paid by card, here on the page, through `wcheckout`. This used to accept a claim that the
      // viewer had paid in some other app, save it as `pending`, and ask the host to check their Venmo and confirm
      // it by hand -- so an unpaid claim reached the host's screen and the host carried the risk of believing it.
      // There is no way back in: the claim is refused outright rather than saved unconfirmed.
      if (body.type === 'super') throw new HttpError(400, 'Super chats are paid by card, right here on the page.');
      if (!w.chat) throw new HttpError(400, 'Chat is off for this show.');
      const text = clean(body.text, 300);
      if (!text) throw new HttpError(400, 'Type a message first.');
      const [fresh] = await store.pipe([['SET', k.rl(v.vid), '1', 'NX', 'EX', Math.max(1, w.slow)]]);
      if (!fresh) throw new HttpError(429, w.slow ? `Slow mode: one message every ${w.slow} s.` : 'Slow down a little.');
      const qItemId = body.type === 'question' ? clean(body.itemId, 24) : '';
      const qItemTitle = body.type === 'question' ? clean(body.itemTitle, 80) : '';
      const item = { id: 'w-' + rid(5), src: 'watch', name: v.name, text, ts: Date.now(), ...(v.av ? { av: v.av } : {}), ...(v.uid ? { signed: true } : {}), ...(body.type === 'question' ? { q: true, ...(qItemId ? { itemId: qItemId } : {}), ...(qItemTitle ? { itemTitle: qItemTitle } : {}) } : {}), ...(body.re && typeof body.re === 'object' && clean(body.re.n, 24) ? { re: { n: clean(body.re.n, 24), t: clean(body.re.t, 80) } } : {}) };
      await store.pipe([['RPUSH', k.chat, JSON.stringify(item)], ['LTRIM', k.chat, -200, -1], ['EXPIRE', k.chat, TTL], ['HSET', `g:${code}:wown`, item.id, v.vid], ['EXPIRE', `g:${code}:wown`, TTL]]);
      let xp;
      if (v.named) {
        const [newXp] = await store.pipe([['HINCRBY', `g:${code}:wxp`, v.name, 2], ['EXPIRE', `g:${code}:wxp`, TTL]]);
        xp = Number(newXp);
      }
      await publishFeed(code, members, { type: 'feed', items: [item] });
      return { id: item.id, ...(xp != null ? { xp } : {}) };
    },

    /**
     * Host only (called from studio.send): dismiss a super chat or mark it answered.
     *
     * There is no `confirm` any more. It existed for the claim-you-paid-elsewhere flow, where the host checked
     * their own Venmo and confirmed receipt by hand; a card super chat publishes itself when Stripe says it is
     * paid (`wcheckdone`), so nothing is left for a host to vouch for.
     */
    async hostSuperchat(code, op, members) {
      const k = WK(code);
      const [raw] = await store.pipe([['HGET', k.sc, String(op.id || '')]]);
      const sc = parse(raw);
      if (!sc) return null;
      const next = { dismiss: 'dismissed', answered: 'answered' }[op.do];
      if (!next) return null;
      if (sc.status === 'paying') return null; // a card checkout still in progress confirms itself via Stripe
      sc.status = next;
      await store.pipe([['HSET', k.sc, sc.id, JSON.stringify(sc)]]);
      return sc;
    },

    /** Viewer: start an on-site card payment for a super chat (Stripe embedded checkout on the streamer's account). */
    async wcheckout(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      if (!st) throw new HttpError(404, 'This show isn’t on right now.');
      const [raw] = await store.pipe([['GET', `g:${code}:stripe`]]);
      const acct = parse(raw);
      const w = publicWatch(st, pay.enabled() && !!acct?.ready);
      if (!w.card) throw new HttpError(400, 'This streamer doesn’t take cards here yet.');
      const why = muted(st, v.name); if (why) throw new HttpError(403, why);
      const amount = superCheck(w, body);
      const [fresh] = await store.pipe([['SET', `g:${code}:wco:${v.vid}`, '1', 'NX', 'EX', 5]]);
      if (!fresh) throw new HttpError(429, 'One moment…');
      const sc = await superSave(code, v, body, 'card', 'paying');
      const hostName = clean(st.title, 60) || 'the stream';
      const co = await pay.checkout(acct.acct, { cents: Math.round(amount * 100), title: `$${amount} super chat · ${hostName}`, scId: sc.id, studio: code });
      sc.cs = co.session;
      await store.pipe([['HSET', WK(code).sc, sc.id, JSON.stringify(sc)]]);
      return { id: sc.id, clientSecret: co.clientSecret, account: acct.acct, pk: pay.pk() };
    },
    /** Viewer: after paying. Asks Stripe, and if it's paid the super chat goes on screen right away. */
    async wcheckdone(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const id = String(body.sc || '').replace(/[^a-z0-9-]/gi, '').slice(0, 24);
      const [raw, acctRaw] = await store.pipe([['HGET', WK(code).sc, id], ['GET', `g:${code}:stripe`]]);
      const sc = parse(raw), acct = parse(acctRaw);
      if (!sc || sc.vid !== v.vid) throw new HttpError(404, 'We couldn’t find that super chat.');
      const summary = { id: sc.id, amount: sc.amount, name: sc.name, text: sc.text || '', bounty: !!sc.bounty, voice: sc.voice || 0 };
      if (sc.status !== 'paying') return { status: sc.status, item: summary };
      if (!acct?.acct || !sc.cs) return { status: 'paying' };
      const stCheck = await pay.checkoutSessionStatus(acct.acct, sc.cs);
      if (stCheck.expired) {
        sc.status = 'expired';
        await store.pipe([['HSET', WK(code).sc, sc.id, JSON.stringify(sc)]]);
        return { status: 'expired' };
      }
      if (!stCheck.paid) return { status: 'paying' };
      // one confirmation even if the page asks twice at once
      const [first] = await store.pipe([['SET', `g:${code}:scok:${sc.id}`, '1', 'NX', 'EX', TTL]]);
      if (!first) return { status: 'confirmed', item: summary };
      sc.status = 'confirmed'; sc.auto = true;
      await store.pipe([['HSET', WK(code).sc, sc.id, JSON.stringify(sc)]]);
      const members = await loadMembers(code);
      await superPublish(code, sc, members);
      await toHost(code, members, { type: 'superchat', item: sc });
      return { status: 'confirmed', item: summary };
    },
    /** Public: a super chat's voice clip, once it's on screen. */
    async wscvoice(body) {
      const code = cleanCode(body.studio), id = String(body.sc || '').replace(/[^a-z0-9-]/gi, '').slice(0, 24);
      const [raw, data] = await store.pipe([['HGET', WK(code).sc, id], ['GET', `g:${code}:scv:${id}`]]);
      const sc = parse(raw);
      if (!sc || !data || (sc.status !== 'confirmed' && sc.status !== 'answered')) throw new HttpError(404, 'That voice message isn’t available.');
      return { data };
    },
    /** Host: a pending super chat's voice clip, to check before confirming. */
    async hostScVoice(code, id) { const [d] = await store.pipe([['GET', `g:${code}:scv:${String(id || '').replace(/[^a-z0-9-]/gi, '')}`]]); return d; },
    /** Host: connect Stripe for on-site card payments. */
    async hostPayConnect(code, urls) {
      const [raw] = await store.pipe([['GET', `g:${code}:stripe`]]);
      const cur = parse(raw);
      const { acct, url } = await pay.connect(cur?.acct, urls);
      await store.pipe([['SET', `g:${code}:stripe`, JSON.stringify({ acct, ready: !!cur?.ready && cur.acct === acct })]]);
      return { url };
    },
    async hostPayStatus(code) {
      const diag = pay.diagnostics();
      if (!diag.available) return { ...diag, connected: false, ready: false };
      const [raw] = await store.pipe([['GET', `g:${code}:stripe`]]);
      const cur = parse(raw);
      if (!cur?.acct) return { ...diag, connected: false, ready: false };
      const acctSt = await pay.accountStatus(cur.acct).catch(() => ({ ready: !!cur.ready, detailsSubmitted: false, payoutsEnabled: false }));
      const ready = !!acctSt.ready;
      if (ready !== cur.ready) await store.pipe([['SET', `g:${code}:stripe`, JSON.stringify({ ...cur, ready })]]);
      return { ...diag, connected: true, ready, detailsSubmitted: !!acctSt.detailsSubmitted, payoutsEnabled: !!acctSt.payoutsEnabled };
    },
    async hostPayDisconnect(code) { await store.pipe([['DEL', `g:${code}:stripe`]]); return { ok: true }; },
    async hostSuperchats(code) {
      const [flat] = await store.pipe([['HGETALL', WK(code).sc]]);
      const out = [];
      for (let i = 1; i < (flat || []).length; i += 2) { const x = parse(flat[i]); if (x && x.status !== 'paying') out.push(x); }
      return out.sort((a, b) => a.ts - b.ts);
    },
    // ---- direct WebRTC viewing: the host's browser sends the program to each viewer, no platform in between ----
    // Signalling only goes through gather (offers, answers, ICE); the video flows browser to browser (or via TURN).
    // A laptop can encode and upload the program for a handful of viewers, so the host sets a cap (default 6).

    /** A viewer asks for the live picture. */
    async wrtcJoin(body, iceServers) {
      const code = cleanCode(body.studio), k = WK(code);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      const members = await loadMembers(code);
      const [host] = await store.pipe([['GET', K(code).host]]);
      const h = members.get(host);
      if (!st || !h) throw new HttpError(404, 'The host isn’t in the studio right now.');
      const cap = st.watch?.direct === false ? 0 : num(st.watch?.cap, 0, 30, 6);
      if (!cap) return { full: true, reason: 'off' };
      const [flat] = await store.pipe([['HGETALL', `g:${code}:wv`]]);
      const now = Date.now(); let active = 0;
      for (let i = 0; i < (flat || []).length; i += 2) if (flat[i] !== v.vid && now - Number(flat[i + 1]) < 30_000) active++;
      if (active >= cap) return { full: true, reason: 'cap', cap };
      await store.pipe([['HSET', `g:${code}:wv`, v.vid, String(now)], ['EXPIRE', `g:${code}:wv`, TTL], ['DEL', `g:${code}:vin:${v.vid}:${v.tok}`]]);
      await deliver(code, new Map([[h.id, h]]), { type: 'viewer-want', vid: v.vid });
      return { ok: true, iceServers: await iceServers() };
    },
    /** Viewer → host: an answer or ICE candidate. */
    async wrtcSignal(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const members = await loadMembers(code);
      const [host] = await store.pipe([['GET', K(code).host]]);
      const h = members.get(host);
      if (h) await deliver(code, new Map([[h.id, h]]), { type: 'vsignal', from: v.vid, data: body.data });
      await store.pipe([['HSET', `g:${code}:wv`, v.vid, String(Date.now())]]);
      return { ok: true };
    },
    /** The viewer's private inbox of host signals. Also keeps their viewing slot. */
    async wrtcPoll(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const key = `g:${code}:vin:${v.vid}:${v.tok}`;
      const [msgs] = await store.pipe([['LPOP', key, 100], ['HSET', `g:${code}:wv`, v.vid, String(Date.now())]]);
      return { msgs: (Array.isArray(msgs) ? msgs : msgs ? [msgs] : []).map((m) => parse(m)).filter(Boolean) };
    },
    async wrtcLeave(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body).catch(() => null);
      if (!v) return { ok: true };
      await store.pipe([['HDEL', `g:${code}:wv`, v.vid]]);
      const members = await loadMembers(code);
      const [host] = await store.pipe([['GET', K(code).host]]);
      const h = members.get(host);
      if (h) await deliver(code, new Map([[h.id, h]]), { type: 'viewer-left', vid: v.vid });
      return { ok: true };
    },
    /** Host → viewer signal (called from studio.send). */
    async hostVsignal(code, op) {
      const vid = String(op.to || '').replace(/[^a-f0-9]/g, '').slice(0, 16);
      const [raw] = await store.pipe([['HGET', WK(code).viewers, vid]]);
      const v = parse(raw);
      if (!v) return;
      const key = `g:${code}:vin:${vid}:${v.tok}`;
      await store.pipe([['RPUSH', key, JSON.stringify({ type: 'signal', data: op.data })], ['EXPIRE', key, 600]]);
    },
    /** Host: call, accept, settle, pass on or clear players in the queue. */
    async hostQueue(code, op) {
      const key = `g:${code}:wq`;
      if (op.type === 'qclear') { await store.pipe([['DEL', key]]); return []; }
      const [flat] = await store.pipe([['HGETALL', key]]);
      const list = []; for (let i = 0; i < (flat || []).length; i += 2) { const x = parse(flat[i + 1]); if (x) list.push({ vid: flat[i], ...x }); }
      list.sort((a, b) => a.ts - b.ts);
      const save = async (e) => {
        const { vid, rec, ...rest } = e;
        await store.pipe([['HSET', key, vid, JSON.stringify(rest)], ['EXPIRE', key, TTL]]);
      };
      // Pass or remove: drop the chosen player, or the head player if no vid was named.
      if (op.type === 'qdrop') {
        const gone = op.vid ? list.find((x) => x.vid === op.vid) : list.find((x) => x.status !== 'called');
        if (gone) await store.pipe([['HDEL', key, gone.vid]]);
        return withRecords(code, list.filter((x) => x !== gone));
      }
      // Accept a challenge: the lobby code is written onto that one entry, and only that viewer's presence
      // ping ever reads it back.
      if (op.type === 'qaccept') {
        const pick = list.find((x) => x.vid === op.vid);
        if (pick) {
          pick.status = 'accepted';
          pick.lobby = clean(op.lobby, 48);
          pick.startedAt = Date.now();
          await save(pick);
        }
        return withRecords(code, list);
      }
      // Settle a challenge: the result goes onto both players' records for that game.
      if (op.type === 'qresult') {
        const pick = list.find((x) => x.vid === op.vid);
        if (pick) {
          const outcome = ['host', 'challenger', 'draw'].includes(op.outcome) ? op.outcome : 'host';
          pick.status = 'done';
          pick.outcome = outcome;
          pick.endedAt = Date.now();
          await save(pick);
          await recordResult(code, pick, outcome);
        }
        return withRecords(code, list);
      }
      const pick = op.vid ? list.find((x) => x.vid === op.vid) : list.find((x) => x.status !== 'called');
      if (pick) { pick.status = 'called'; await save(pick); }
      return withRecords(code, list);
    },
    /** Host: voice questions (list, fetch audio, set status, delete). */
    async hostVoice(code, op) {
      const id = String(op.id || '').replace(/[^a-z0-9-]/gi, '').slice(0, 24);
      if (op.type === 'vmDel') { await store.pipe([['DEL', `g:${code}:vm:${id}`], ['HDEL', `g:${code}:vms`, id]]); return null; }
      const [raw] = await store.pipe([['HGET', `g:${code}:vms`, id]]); const it = parse(raw); if (!it) return null;
      it.status = op.status === 'aired' ? 'aired' : 'heard';
      await store.pipe([['HSET', `g:${code}:vms`, id, JSON.stringify(it)]]);
      return it;
    },
    async hostVoiceList(code) {
      const [flat] = await store.pipe([['HGETALL', `g:${code}:vms`]]); const out = [];
      for (let i = 1; i < (flat || []).length; i += 2) { const x = parse(flat[i]); if (x) out.push(x); }
      return out.sort((a, b) => b.ts - a.ts);
    },
    async hostVoiceAudio(code, id) { const [d] = await store.pipe([['GET', `g:${code}:vm:${String(id || '').replace(/[^a-z0-9-]/gi, '')}`]]); return d; },

    /** Buy without leaving: start embedded checkout (or direct instant claim when Stripe isn't connected) for a shop product. */
    async wshopbuy(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      if (!st || !st.shop) throw new HttpError(404, 'The shop isn’t open right now.');
      const itemId = clean(body.itemId, 24);
      const item = (st.shop.items || []).find((x) => x.id === itemId);
      if (!item) throw new HttpError(404, 'That product is no longer available.');
      if (item.stock != null && item.stock <= 0) throw new HttpError(409, 'Sorry — that drop just sold out!');
      const numPrice = Number(String(item.price || '').replace(/[^0-9.]/g, ''));
      const [acctRaw] = await store.pipe([['GET', `g:${code}:stripe`]]);
      const acct = parse(acctRaw);
      const orderId = 'ord-' + rid(5);
      if (pay.enabled() && acct?.ready && numPrice >= 0.5) {
        const { cents, prize } = await quote(code, st, v, { itemId: item.id, cents: Math.round(numPrice * 100) });
        let co;
        try {
          co = await pay.checkout(acct.acct, { cents, title: `${item.title} · ${clean(st.title, 40) || 'Live Shop'}`, scId: orderId, studio: code });
        } catch (e) {
          // The claim must not outlive a checkout that never opened, or the winner loses their prize to an error.
          if (prize) await unclaimPrize(code, v.vid);
          throw e;
        }
        const usedPrize = !!prize;
        const ord0 = { id: orderId, vid: v.vid, name: v.name, itemId: item.id, title: item.title, price: item.price, cs: co.session, status: 'paying', ts: Date.now(), cents, ...(usedPrize ? { prize: prize.code, prizePct: prize.pct } : {}) };
        await store.pipe([['HSET', `g:${code}:orders`, orderId, JSON.stringify(ord0)], ['EXPIRE', `g:${code}:orders`, LEDGER_TTL]]);
        await toLedger(code, ord0);
        return { mode: 'stripe', orderId, clientSecret: co.clientSecret, account: acct.acct, pk: pay.pk(), ...(usedPrize ? { prize: { code: prize.code, pct: prize.pct } } : {}) };
      }
      // Fallback when Stripe isn't connected yet: reserve order immediately and return store link if any.
      const fin = await finalizeOrder(code, st, v, item, orderId, { strict: true });
      return { mode: 'direct', orderId, url: item.url || '', remaining: fin?.item.stock ?? item.stock };
    },
    /** The bag: several items, one card payment. Prices, sale and stock are checked here, never trusted from the page. */
    async wcartbuy(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      if (!st?.shop) throw new HttpError(404, 'The shop isn’t open right now.');
      const seen = new Set();
      const lines = (Array.isArray(body.lines) ? body.lines : []).slice(0, 10)
        .map((l) => ({ id: clean(l?.id, 24), qty: Math.max(1, Math.min(9, Math.floor(Number(l?.qty) || 1))) }))
        .filter((l) => l.id && !seen.has(l.id) && seen.add(l.id));
      if (!lines.length) throw new HttpError(400, 'Your bag is empty.');
      const [acctRaw] = await store.pipe([['GET', `g:${code}:stripe`]]);
      const acct = parse(acctRaw);
      if (!pay.enabled() || !acct?.ready || st.shop.checkoutCard === false) throw new HttpError(400, 'Card checkout isn’t on for this shop yet.');
      const sale = st.shop.sale && st.shop.sale.until > Date.now() ? st.shop.sale : null;
      const rawCode = String(body.coupon || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20);
      const totalQty = lines.reduce((sum, l) => sum + l.qty, 0);
      const activeCoupon = rawCode ? (st.shop.coupons || []).find((c) => c.active !== false && c.code === rawCode && (!c.until || c.until > Date.now()) && totalQty >= (c.minItems || 1)) : null;
      const bundle = st.shop.bundle?.active && totalQty >= (st.shop.bundle.minQty || 2) ? st.shop.bundle : null;
      const orderPct = Math.max(activeCoupon ? Number(activeCoupon.pct) || 0 : 0, bundle ? Number(bundle.pct) || 0 : 0);
      const appliedPromo = activeCoupon && (activeCoupon.pct || 0) >= (bundle?.pct || 0)
        ? { kind: 'coupon', code: activeCoupon.code, pct: activeCoupon.pct }
        : (bundle ? { kind: 'bundle', label: bundle.label, pct: bundle.pct } : null);
      let cents = 0; const out = [];
      for (const l of lines) {
        const item = (st.shop.items || []).find((x) => x.id === l.id);
        if (!item) throw new HttpError(404, 'Something in your bag is no longer available.');
        if (item.stock != null && item.stock < l.qty) throw new HttpError(409, item.stock > 0 ? `Only ${item.stock} ${item.title} left.` : `${item.title} just sold out.`);
        const price = Number(String(item.price || '').replace(/[^0-9.]/g, ''));
        if (!(price > 0)) throw new HttpError(400, `${item.title} has no price, so it can’t be paid by card.`);
        const itemPct = sale && sale.id === item.id ? sale.pct || 0 : 0;
        const pct = Math.max(itemPct, orderPct);
        cents += Math.max(50, Math.round(price * (1 - pct / 100) * 100)) * l.qty;
        out.push({ itemId: item.id, title: item.title, price: item.price, qty: l.qty });
      }
      if (cents < 50) throw new HttpError(400, 'The bag needs to come to at least $0.50.');
      const orderId = 'ord-' + rid(5);
      const title = out.map((l) => `${l.qty > 1 ? l.qty + '× ' : ''}${l.title}`).join(', ').slice(0, 120);
      const co = await pay.checkout(acct.acct, { cents, title: `${title} · ${clean(st.title, 40) || 'Live Shop'}`.slice(0, 200), scId: orderId, studio: code });
      const ordBag = { id: orderId, vid: v.vid, name: v.name, lines: out, title, price: '$' + (cents / 100).toFixed(2), cs: co.session, status: 'paying', ts: Date.now(), ...(appliedPromo ? { promo: appliedPromo } : {}) };
      await store.pipe([['HSET', `g:${code}:orders`, orderId, JSON.stringify(ordBag)], ['EXPIRE', `g:${code}:orders`, LEDGER_TTL]]);
      await toLedger(code, ordBag);
      return { mode: 'stripe', orderId, clientSecret: co.clientSecret, account: acct.acct, pk: pay.pk(), cents, ...(appliedPromo ? { promo: appliedPromo } : {}) };
    },
    /** Toggle RSVP for an upcoming scheduled show. Deduplicated per viewer ID. */
    async wrsvp(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      if (!st) throw new HttpError(404, 'This show isn’t live right now.');
      const showId = String(body.showId || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 24);
      const target = (Array.isArray(st.schedule) ? st.schedule : []).find((x) => x.id === showId);
      if (!target) throw new HttpError(404, 'Scheduled show not found.');
      const rsvpKey = `g:${code}:rsvp:${showId}`;
      const going = body.going !== false;
      const [, count] = await store.pipe([
        going ? ['HSET', rsvpKey, v.vid, '1'] : ['HDEL', rsvpKey, v.vid],
        ['HLEN', rsvpKey],
        ['EXPIRE', rsvpKey, TTL],
      ]);
      return { showId, going, rsvpCount: Number(count) || 0 };
    },
    /** This viewer's XP on the server (what rewards spend). */
    async wxp(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      const [have] = await store.pipe([['HGET', `g:${code}:wxp`, v.name]]);
      return { xp: Number(have) || 0, rewards: st ? xpRewardsMap(st) : REWARDS, list: xpRewardsFor(st) };
    },
    /** Spend XP: a highlighted message, song request, or host-configured reward. Checked and taken here, atomically. */
    async wspend(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      if (!st) throw new HttpError(404, 'This show isn’t live right now.');
      if (st.watch?.chat === false) throw new HttpError(400, 'Chat is off for this show.');
      if (st.watch?.rewards === false) throw new HttpError(400, 'Rewards are off for this show.');
      const why = muted(st, v.name); if (why) throw new HttpError(403, why);
      const map = xpRewardsMap(st);
      const r = map[body.reward]; if (!r) throw new HttpError(400, 'Pick a reward.');
      const text = clean(body.text, 200); if (!text) throw new HttpError(400, r.id === 'song' ? 'Which song?' : 'Write your message first.');
      const [fresh] = await store.pipe([['SET', `g:${code}:spendrl:${v.vid}`, '1', 'NX', 'EX', 5]]);
      if (!fresh) throw new HttpError(429, 'One reward every few seconds.');
      const k = `g:${code}:wxp`;
      const xp = await withLock(`g:${code}:xplock`, async () => {
        const [have] = await store.pipe([['HGET', k, v.name]]);
        const n = Number(have) || 0;
        if (n < r.cost) throw new HttpError(402, `${r.label} costs ${r.cost} XP. You have ${n}: chat, vote and predict to earn more.`);
        const [left] = await store.pipe([['HINCRBY', k, v.name, -r.cost], ['EXPIRE', k, TTL]]);
        return Number(left);
      });
      const outText = r.id === 'song' ? `🎵 Song request: ${text}` : (r.id !== 'highlight' ? `${r.icon || '✨'} ${r.label}: ${text}` : text);
      const msg = { id: 'w-' + rid(5), src: 'watch', name: v.name, text: outText, ts: Date.now(), hl: true, reward: r.id, ...(v.av ? { av: v.av } : {}) };
      const wk = WK(code);
      await store.pipe([['RPUSH', wk.chat, JSON.stringify(msg)], ['LTRIM', wk.chat, -200, -1], ['EXPIRE', wk.chat, TTL], ['HSET', `g:${code}:wown`, msg.id, v.vid], ['EXPIRE', `g:${code}:wown`, TTL]]);
      const members = await loadMembers(code);
      await publishFeed(code, members, { type: 'feed', items: [msg] });
      return { msg, xp };
    },
    async wshopdone(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const orderId = String(body.orderId || '').replace(/[^a-z0-9-]/gi, '').slice(0, 24);
      const [raw, acctRaw] = await store.pipe([['HGET', `g:${code}:orders`, orderId], ['GET', `g:${code}:stripe`]]);
      const ord = parse(raw), acct = parse(acctRaw);
      if (!ord || ord.vid !== v.vid) throw new HttpError(404, 'Order not found.');
      if (ord.status === 'paid') return { status: 'paid' };
      if (!acct?.acct || !ord.cs) return { status: 'paying' };
      const stCheck = await pay.checkoutSessionStatus(acct.acct, ord.cs);
      if (stCheck.expired) {
        ord.status = 'expired';
        await store.pipe([['HSET', `g:${code}:orders`, orderId, JSON.stringify(ord)]]);
        await toLedger(code, ord); // -> cancelled in the ledger
        // A drop reserved its stock when the checkout opened. An abandoned checkout has to release it, and the
        // waitlist is exactly who it goes to -- that is what "released stock" in the waitlist means.
        if (ord.drop) await releaseDropHold(code, ord, v.vid);
        return { status: 'expired' };
      }
      if (!stCheck.paid) return { status: 'paying' };
      // A prize is only spent once the money has actually arrived. Up to here it was merely CLAIMED, and a claim
      // that is never confirmed lapses -- a winner who closed the tab still has their discount.
      if (ord.prize) await spendPrize(code, v.vid, orderId).catch(() => undefined);
      const st = await stateOf(code);
      const item = st?.shop?.items?.find((x) => x.id === ord.itemId);
      ord.status = 'paid';
      await store.pipe([['HSET', `g:${code}:orders`, orderId, JSON.stringify(ord)]]);
      await toLedger(code, ord);
      if (ord.auction) { await store.pipe([['SET', `g:${code}:aupaid:${ord.auction}`, '1', 'EX', TTL]]); await markAuctionPaid(code, ord.auction); return { status: 'paid' }; }
      // A drop took its stock at reservation time. Paying must not take it a second time.
      if (ord.drop) return { status: 'paid' };
      if (Array.isArray(ord.lines)) { // a cart: one payment, every line out of stock, one ledger line (the order itself)
        for (const [i, l] of ord.lines.entries()) { try { await finalizeOrder(code, st, v, { id: l.itemId }, `${orderId}-${i}`, { qty: l.qty, ledger: false }); } catch {} }
        return { status: 'paid' };
      }
      const fin = st && item ? await finalizeOrder(code, st, v, item, orderId) : null;
      return { status: 'paid', remaining: fin?.item.stock ?? item?.stock ?? null };
    },

    /** Predictions: viewers stake XP on round outcomes; scoreboard settles automatically and updates Top Fans. */
    async wpredict(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      const p = st?.poll;
      const opt = Number(body.opt);
      const stake = Math.round(num(body.stake, 10, 1000, 50));
      if (!p || p.kind !== 'predict' || p.id !== body.poll || Date.now() > p.until || p.answer >= 0 || !Number.isInteger(opt) || opt < 0 || opt >= p.opts.length) {
        throw new HttpError(400, 'Predictions are closed for this round.');
      }
      const key = `g:${code}:wpred:${p.id}`;
      const [existing] = await store.pipe([['HGET', key, v.vid]]);
      if (existing) throw new HttpError(409, 'You already locked in your prediction.');
      await store.pipe([
        ['HSET', key, v.vid, JSON.stringify({ vid: v.vid, name: v.name, opt, stake, ts: Date.now() })],
        ['EXPIRE', key, TTL],
        ['HINCRBY', `g:${code}:wpoll:${p.id}`, String(opt), 1],
        ['EXPIRE', `g:${code}:wpoll:${p.id}`, TTL],
        ['HINCRBY', `g:${code}:wxp`, v.name, 10], // participation XP
        ['EXPIRE', `g:${code}:wxp`, TTL],
      ]);
      return { ok: true, opt, stake };
    },

    /** AI catch-up: "Missed 10 minutes?" digest from captions, chat spikes, super chats & bounties with jump links. */
    async wcatchup(body) {
      const code = cleanCode(body.studio);
      if (!code) throw new HttpError(400, 'Missing studio code.');
      const k = WK(code);
      const [stRaw, capLog, chatRaw] = await store.pipe([['GET', K(code).state], ['LRANGE', `g:${code}:wcaplog`, -40, -1], ['LRANGE', k.chat, -80, -1]]);
      const s = parse(stRaw);
      if (!s) throw new HttpError(404, 'Show not found.');
      const now = Date.now(), cutoff = now - 10 * 60e3;
      const caps = (capLog || []).map((x) => parse(x)).filter((x) => x && x.ts >= cutoff);
      const msgs = (chatRaw || []).map((x) => parse(x)).filter((x) => x && x.ts >= cutoff);
      const moments = [];
      // 1. Confirmed super chats
      for (const m of msgs.filter((x) => x.paid && x.status === 'confirmed').slice(-3)) {
        moments.push({ ts: m.ts, kind: 'super', msgId: m.id, title: `${m.name} dropped ${m.paid}`, detail: m.text || 'Super chat shout-out' });
      }
      // 2. Active/completed bounties
      for (const b of (s.bounties || []).filter((x) => x.ts >= cutoff).slice(-2)) {
        moments.push({ ts: b.ts, kind: 'bounty', msgId: '', title: `Challenge ${b.status === 'done' ? 'completed' : 'live'} (${b.amount || 'Bounty'})`, detail: b.text });
      }
      // 3. Caption topic snapshots
      if (caps.length) {
        const step = Math.max(1, Math.floor(caps.length / 3));
        for (let i = 0; i < caps.length && moments.length < 6; i += step) {
          const c = caps[i];
          moments.push({ ts: c.ts, kind: 'caption', msgId: '', title: `${c.name || 'Host'} on mic`, detail: c.text });
        }
      }
      // 4. Most-liked chat highlight
      const topChat = msgs.filter((x) => !x.paid && (x.text || '').length > 14).slice(-12);
      if (topChat.length && moments.length < 5) {
        const pick = topChat[Math.floor(topChat.length / 2)];
        moments.push({ ts: pick.ts, kind: 'chat', msgId: pick.id, title: `Chat highlight · ${pick.name}`, detail: pick.text });
      }
      moments.sort((a, b) => a.ts - b.ts);
      const summary = s.aiSpotlight?.headline
        || (caps.length ? `Talking through: “${caps[caps.length - 1].text.slice(0, 110)}”` : s.title ? `Live now: ${s.title}` : 'Catch up on what just happened.');
      return { ok: true, summary, count: msgs.length, capsCount: caps.length, moments: moments.slice(-5) };
    },

    /** Watch-party private rooms: friends open a private side room synced to the stream. */
    async wroomCreate(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const room = rid(3).toUpperCase();
      const name = clean(body.roomName, 36) || `${v.name}’s room`;
      const meta = { room, name, host: v.name, ts: Date.now() };
      await store.pipe([
        ['SET', `g:${code}:rm:${room}:meta`, JSON.stringify(meta), 'EX', TTL],
        ['HSET', `g:${code}:rm:${room}:m`, v.vid, JSON.stringify({ name: v.name, seen: Date.now() })],
        ['EXPIRE', `g:${code}:rm:${room}:m`, TTL],
      ]);
      return { ok: true, ...meta };
    },
    async wroomJoin(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const room = String(body.room || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      if (!room) throw new HttpError(400, 'Enter a room code.');
      const [raw] = await store.pipe([['GET', `g:${code}:rm:${room}:meta`]]);
      const meta = parse(raw);
      if (!meta) throw new HttpError(404, 'That watch-party room was not found.');
      await store.pipe([['HSET', `g:${code}:rm:${room}:m`, v.vid, JSON.stringify({ name: v.name, seen: Date.now() })], ['EXPIRE', `g:${code}:rm:${room}:m`, TTL]]);
      return { ok: true, ...meta };
    },
    async wroomSend(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const room = String(body.room || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      const text = clean(body.text, 240);
      if (!room || !text) throw new HttpError(400, 'Type a message first.');
      const msg = { id: 'rm-' + rid(4), name: v.name, text, ts: Date.now() };
      await store.pipe([
        ['RPUSH', `g:${code}:rm:${room}:chat`, JSON.stringify(msg)],
        ['LTRIM', `g:${code}:rm:${room}:chat`, -80, -1],
        ['EXPIRE', `g:${code}:rm:${room}:chat`, TTL],
        ['HSET', `g:${code}:rm:${room}:m`, v.vid, JSON.stringify({ name: v.name, seen: Date.now() })],
      ]);
      return { ok: true, msg };
    },
    async wroomPoll(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const room = String(body.room || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      if (!room) return { found: false };
      const [metaRaw, msgsRaw, memRaw] = await store.pipe([
        ['GET', `g:${code}:rm:${room}:meta`],
        ['LRANGE', `g:${code}:rm:${room}:chat`, -60, -1],
        ['HGETALL', `g:${code}:rm:${room}:m`],
      ]);
      const meta = parse(metaRaw);
      if (!meta) return { found: false };
      const now = Date.now(), members = [];
      for (let i = 1; i < (memRaw || []).length; i += 2) { const m = parse(memRaw[i]); if (m && now - m.seen < 60_000) members.push(m.name); }
      await store.pipe([['HSET', `g:${code}:rm:${room}:m`, v.vid, JSON.stringify({ name: v.name, seen: now })]]);
      return { found: true, ...meta, members, chat: (msgsRaw || []).map((x) => parse(x)).filter(Boolean) };
    },

    /** Hot seat: claim camera slot when viewer earned a Hot Seat super chat pass. */
    async whotseat(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const [raw] = await store.pipe([['HGET', `g:${code}:hotseat`, v.vid]]);
      const hs = parse(raw);
      if (!hs || Date.now() > hs.expires) throw new HttpError(403, 'Send a Hot Seat super chat to unlock the 60-second camera slot.');
      const members = await loadMembers(code);
      await toHost(code, members, { type: 'hotseat-claim', vid: v.vid, name: v.name, amount: hs.amount, sec: hs.sec || 60 });
      return { ok: true, sec: hs.sec || 60 };
    },

    /** Track sponsor card clicks for host report. */
    async wsponsorClick(body) {
      const code = cleanCode(body.studio);
      const id = clean(body.sponsorId, 24);
      const st = await stateOf(code);
      if (!st?.sponsors?.slots || !id) return { ok: false };
      const slot = st.sponsors.slots.find((x) => x.id === id);
      if (!slot) return { ok: false };
      slot.clicks = (Number(slot.clicks) || 0) + 1;
      await store.pipe([['SET', K(code).state, JSON.stringify(st), 'EX', TTL]]);
      const members = await loadMembers(code);
      await toHost(code, members, { type: 'sponsor-click', id, clicks: slot.clicks });
      return { ok: true, clicks: slot.clicks };
    },

    // ------------------------------------------------------------ live auctions (Whatnot-style) and giveaways
    // Both live in their own keys, never in the host-written stage state, so a host's stale copy of the stage can't
    // undo a bid. Every change runs under the studio's lock; ending is lazy (the next feed, bid or host action after
    // the clock runs out settles it, exactly once).

    /**
     * Viewer: bid on the live auction. `amt` is the viewer's MAXIMUM in whole cents -- the most they are willing to
     * pay -- and the server bids the least needed on their behalf (resolveProxy). A one-tap "Bid $X" button is just
     * a maximum of exactly $X, so the simple case behaves as it always did.
     *
     * Every amount is decided here. The client sends a number and nothing else; it does not say who is winning.
     */
    async wbid(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      const why = muted(st, v.name); if (why) throw new HttpError(403, why);
      const amt = Math.round(num(body.amt, 0, 10_000_000, 0));
      const members = await loadMembers(code);
      const out = await withLock(`g:${code}:shoplock`, async () => {
        const a = await auctionOf(code);
        if (!a || a.id !== String(body.auction || '')) throw new HttpError(409, 'That auction has ended.');
        const now = Date.now();
        openIfDue(a, now); // a pre-bid placed the instant it opens should be treated as a live bid
        if (a.status !== 'live' && a.status !== 'scheduled') throw new HttpError(409, 'That auction has ended.');
        const live = a.status === 'live';
        if (live && now >= a.endsAt) { await settleAuction(code, a, members, true); throw new HttpError(409, 'Too late — the auction just closed.'); }
        a.maxes = a.maxes || {};
        const mine = a.maxes[v.vid];
        const cur = resolveProxy(a);
        // What this viewer must commit to lead: one increment over the current price, or the opening bid.
        const min = cur ? (cur.vid === v.vid ? cur.amt : cur.amt + a.inc) : a.start;
        if (amt < min) throw new HttpError(409, `The next bid is at least ${money(min)}.`);
        if (mine && amt <= mine.amt) throw new HttpError(409, 'Your maximum is already that high.');
        a.maxes[v.vid] = { amt, at: now, name: v.name };
        a.top = resolveProxy(a);
        a.bids = [...(a.bids || []), { name: a.top.name, amt: a.top.amt, ts: now }].slice(-8);
        a.count = (a.count || 0) + 1;
        // A pre-bid cannot extend a clock that has not started.
        if (live) { const sc = softClose(a, now); a.endsAt = sc.endsAt; a.extended = sc.extended; a.lastAdd = sc.added; }
        await saveAuction(code, a);
        return a;
      });
      await store.pipe([['HINCRBY', `g:${code}:wxp`, v.name, 5], ['EXPIRE', `g:${code}:wxp`, TTL]]);
      if (members.size) await deliver(code, members, { type: 'auction', auction: publicAuction(out) });
      // yourMax goes only to the viewer who set it: publicAuction strips every maximum from the broadcast.
      return { ok: true, auction: publicAuction(out), yourMax: amt, winning: out.top?.vid === v.vid };
    },

    /**
     * Viewer: take the buy-it-now price and end the auction at once.
     *
     * Whatnot's rule, and the reason for the threshold: buy-it-now is withdrawn once bidding has got close to it,
     * or it would cap a run that was about to beat it. The cut-off is a percentage of the price (50 by default) and
     * is decided here -- the client never sends it.
     */
    async wbuynow(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      const why = muted(st, v.name); if (why) throw new HttpError(403, why);
      const members = await loadMembers(code);
      const out = await withLock(`g:${code}:shoplock`, async () => {
        const a = await auctionOf(code);
        if (!a || a.id !== String(body.auction || '')) throw new HttpError(409, 'That auction has ended.');
        const now = Date.now();
        openIfDue(a, now);
        if (a.status !== 'live') throw new HttpError(409, 'That auction isn’t running.');
        if (!a.buyNow) throw new HttpError(409, 'This one has no buy-it-now price.');
        if (now >= a.endsAt) { await settleAuction(code, a, members, true); throw new HttpError(409, 'Too late — the auction just closed.'); }
        const cut = Math.round(a.buyNow * a.buyNowPct / 100);
        if (a.top && a.top.amt >= cut) throw new HttpError(409, `Bidding has passed ${money(cut)}, so buy it now has closed on this one.`);
        a.maxes = a.maxes || {};
        a.maxes[v.vid] = { amt: a.buyNow, at: now, name: v.name };
        a.top = { vid: v.vid, name: v.name, amt: a.buyNow };
        a.bids = [...(a.bids || []), { name: v.name, amt: a.buyNow, ts: now }].slice(-8);
        a.count = (a.count || 0) + 1;
        a.boughtNow = true;
        a.endsAt = now;
        await settleAuction(code, a, members, false);
        return a;
      });
      if (members.size) await deliver(code, members, { type: 'auction', auction: publicAuction(out) });
      return { ok: true, auction: publicAuction(out) };
    },

    /** The auction winner pays: card checkout when the host has Stripe connected, else the host's own pay links. */
    async wauctionpay(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const a = await auctionOf(code);
      if (!a || a.id !== String(body.auction || '') || a.status !== 'sold') throw new HttpError(404, 'That auction isn’t waiting for payment.');
      const [winVid, acctRaw, paidRaw] = await store.pipe([['GET', `g:${code}:auwin:${a.id}`], ['GET', `g:${code}:stripe`], ['GET', `g:${code}:aupaid:${a.id}`]]);
      if (winVid !== v.vid) throw new HttpError(403, 'Only the winner can pay for this one.');
      if (paidRaw) return { mode: 'paid' };
      const st = await stateOf(code);
      const acct = parse(acctRaw), orderId = 'ord-' + rid(5);
      if (pay.enabled() && acct?.ready && a.top.amt >= 50) {
        const co = await pay.checkout(acct.acct, { cents: a.top.amt, title: `${a.title} · auction win`, scId: orderId, studio: code });
        const ordAu = { id: orderId, vid: v.vid, name: v.name, itemId: a.itemId || '', auction: a.id, title: a.title, price: money(a.top.amt), cs: co.session, status: 'paying', ts: Date.now() };
        await store.pipe([['HSET', `g:${code}:orders`, orderId, JSON.stringify(ordAu)], ['EXPIRE', `g:${code}:orders`, LEDGER_TTL]]);
        await toLedger(code, ordAu);
        return { mode: 'stripe', orderId, clientSecret: co.clientSecret, account: acct.acct, pk: pay.pk() };
      }
      // No card payments on this show: the winner and the host settle it themselves; no outside pay links.
      return { mode: 'host', amount: money(a.top.amt) };
    },

    /** Viewer: ask Sam (the show's AI) in the public chat. The question and Sam's answer both go into the chat for
        everyone. Uses the site's house AI key, so it's rate limited: one question per viewer every 8 s, 15 a day per
        viewer, 300 a day per show. */
    async wsam(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      if (!st) throw new HttpError(404, 'This show isn’t live right now.');
      if (st.watch?.sam === false) throw new HttpError(400, 'Sam is off for this show.');
      if (st.watch?.chat === false) throw new HttpError(400, 'Chat is off for this show.');
      const why = muted(st, v.name); if (why) throw new HttpError(403, why);
      const q = clean(String(body.text || '').replace(/^@sam\b[,:]?\s*/i, ''), 300);
      if (!q) throw new HttpError(400, 'Ask Sam something after @Sam.');
      if (!require('./ai').status().available) throw new HttpError(503, 'Dojo is not connected for Gather yet. Ask the host in regular chat.');
      const day = new Date().toISOString().slice(0, 10);
      const [fresh, nv, ns] = await store.pipe([
        ['SET', `g:${code}:samrl:${v.vid}`, '1', 'NX', 'EX', 8],
        ['INCR', `g:${code}:samv:${v.vid}:${day}`], ['INCR', `g:${code}:sam:${day}`],
      ]);
      await store.pipe([['EXPIRE', `g:${code}:samv:${v.vid}:${day}`, 90000], ['EXPIRE', `g:${code}:sam:${day}`, 90000]]);
      if (!fresh) throw new HttpError(429, 'Give Sam a few seconds between questions.');
      if (Number(nv) > 15) throw new HttpError(429, 'That’s your 15 questions to Sam for today.');
      if (Number(ns) > 300) throw new HttpError(429, 'Sam has answered all it can for this show today.');
      const members = await loadMembers(code);
      const recap = require('./ai').isRecap(q);
      const [hostId, capRaw, chatRaw] = await store.pipe([['GET', K(code).host], ['LRANGE', `g:${code}:wcaplog`, recap ? -50 : -20, -1], ['LRANGE', WK(code).chat, recap ? -80 : -15, -1]]);
      const since = recap ? Date.now() - 10 * 60e3 : 0; // a recap covers the last 10 minutes
      const w = st.watch || {};
      const ctx = {
        name: st.aiName || 'Sam', title: st.title, host: members.get(hostId)?.name, about: w.about,
        next: st.whatNext ? [st.whatNext.title, st.whatNext.when].filter(Boolean).join(' · ') : '',
        links: (w.links || []).map((l) => `${l.label}: ${l.url}`), notices: (st.notices || []).map((n) => [n.title, n.text].filter(Boolean).join(': ')),
        shop: (st.shop?.items || []).map((x) => `${x.title}${x.price ? ' ' + x.price : ''}`), poll: st.poll?.q,
        captions: (capRaw || []).map((x) => parse(x)).filter((c) => c?.text && (!since || !c.ts || c.ts >= since)).map((c) => c.text),
        chat: (chatRaw || []).map((x) => parse(x)).filter((m) => m && !m.sys && (!since || m.ts >= since)).map((m) => `${m.name}${m.paid ? ` (super chat ${m.paid})` : ''}: ${m.text}`).slice(recap ? -40 : -15),
        recap,
      };
      let answer;
      try { answer = await require('./ai').viewerAnswer({ question: q, ctx }); }
      catch (e) { throw new HttpError(e.status && e.status < 600 ? e.status : 502, e.message || 'Sam couldn’t answer right now.'); }
      const now = Date.now();
      const ask = { id: 'w-' + rid(5), src: 'watch', name: v.name, text: '@Sam ' + q, ts: now, samQ: true, ...(v.av ? { av: v.av } : {}) };
      const reply = { id: 'w-' + rid(5), src: 'watch', name: st.aiName || 'Sam', ai: true, text: answer, ts: now + 1, re: { n: v.name, t: q.slice(0, 80) } };
      const k = WK(code);
      await store.pipe([['RPUSH', k.chat, JSON.stringify(ask), JSON.stringify(reply)], ['LTRIM', k.chat, -200, -1], ['EXPIRE', k.chat, TTL], ['HSET', `g:${code}:wown`, ask.id, v.vid], ['EXPIRE', `g:${code}:wown`, TTL]]);
      await publishFeed(code, members, { type: 'feed', items: [ask, reply] });
      return { ask, reply };
    },

    /** Viewer: enter the running giveaway (once per viewer). */
    async wenter(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      const why = muted(st, v.name); if (why) throw new HttpError(403, why);
      const gv = await giveawayOf(code);
      if (!gv || gv.id !== String(body.giveaway || '') || gv.status !== 'open' || Date.now() >= gv.endsAt) throw new HttpError(409, 'That giveaway is closed.');
      const [added] = await store.pipe([['HSET', `g:${code}:give:${gv.id}`, v.vid, v.name], ['EXPIRE', `g:${code}:give:${gv.id}`, TTL]]);
      if (!Number(added)) return { ok: true, already: true };
      await store.pipe([['HINCRBY', `g:${code}:wxp`, v.name, 2], ['EXPIRE', `g:${code}:wxp`, TTL]]);
      return { ok: true };
    },

    /**
     * Viewer: commit to a group buy. The card is AUTHORISED at the top tier and captured at the final price when
     * the group closes -- Stripe captures for less than an authorisation, never more, so the top tier is the only
     * safe amount to hold. Joining twice is not two commitments.
     */
    async wgroupjoin(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      const why = muted(st, v.name); if (why) throw new HttpError(403, why);
      const [gbRaw, acctRaw] = await store.pipe([['GET', `g:${code}:gb`], ['GET', `g:${code}:stripe`]]);
      const gb = parse(gbRaw), acct = parse(acctRaw);
      if (!gb || gb.status !== 'open' || gb.id !== String(body.group || '') || Date.now() >= gb.endsAt) throw new HttpError(409, 'That group buy has closed.');
      if (!pay.enabled() || !acct?.ready) throw new HttpError(409, 'Card payments aren\u2019t set up on this show.');
      const [already] = await store.pipe([['HGET', `g:${code}:gb:${gb.id}`, v.vid]]);
      if (already) return { already: true, commit: publicCommit(parse(already)) };
      const hold = groupBuy.topPrice(gb.tiers);
      if (hold < 50) throw new HttpError(409, 'That group buy isn\u2019t set up correctly.');
      const orderId = 'ord-' + rid(5);
      const co = await pay.checkout(acct.acct, { cents: hold, title: `${gb.title} \u00b7 group buy`, scId: orderId, studio: code, hold: true });
      const commit = { vid: v.vid, name: v.name, orderId, cs: co.session, intent: '', at: Date.now(), state: 'authorizing' };
      await store.pipe([['HSET', `g:${code}:gb:${gb.id}`, v.vid, JSON.stringify(commit)]]);
      const ord = { id: orderId, vid: v.vid, name: v.name, itemId: gb.itemId, title: gb.title, price: '$' + (hold / 100).toFixed(2), cs: co.session, status: 'paying', ts: Date.now() };
      await store.pipe([['HSET', `g:${code}:orders`, orderId, JSON.stringify(ord)], ['EXPIRE', `g:${code}:orders`, LEDGER_TTL]]);
      await toLedger(code, ord);
      return { mode: 'stripe', orderId, clientSecret: co.clientSecret, account: acct.acct, pk: pay.pk(), hold };
    },

    /** Viewer: the authorisation went through. Records the payment intent, which is what gets captured or released. */
    async wgroupdone(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const [gbRaw, acctRaw] = await store.pipe([['GET', `g:${code}:gb`], ['GET', `g:${code}:stripe`]]);
      const gb = parse(gbRaw), acct = parse(acctRaw);
      if (!gb) throw new HttpError(404, 'That group buy is gone.');
      const [raw] = await store.pipe([['HGET', `g:${code}:gb:${gb.id}`, v.vid]]);
      const commit = parse(raw);
      if (!commit) throw new HttpError(404, 'You haven\u2019t joined this one.');
      if (commit.state === 'in') return { state: 'in', commit: publicCommit(commit) };
      const got = await pay.sessionIntent(acct.acct, commit.cs);
      if (!got.intent) return { state: 'authorizing' };
      commit.intent = got.intent; commit.state = 'in';
      await store.pipe([['HSET', `g:${code}:gb:${gb.id}`, v.vid, JSON.stringify(commit)]]);
      const members = await loadMembers(code);
      if (members.size) await deliver(code, members, { type: 'groupbuy', groupbuy: await publicGroup(code, gb) });
      return { state: 'in', commit: publicCommit(commit) };
    },

    /**
     * Viewer: buy from a scheduled drop.
     *
     * Every change to stock happens inside the studio's lock, and stock is only ever moved -- never recomputed from
     * a count -- so a hundred people tapping at once cannot oversell. A unit offered to someone on the waitlist is
     * taken OUT of stock while the offer stands, so it cannot be sold from under them.
     */
    async wdropbuy(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      const why = muted(st, v.name); if (why) throw new HttpError(403, why);
      const want = Math.max(1, Math.min(99, Math.round(num(body.qty, 1, 99, 1))));
      const out = await withLock(`g:${code}:droplock`, async () => {
        const d = await dropOf(code);
        if (!d) throw new HttpError(404, 'There is no drop right now.');
        openDropIfDue(d);
        await expireOffer(code, d);
        if (d.status !== 'open') throw new HttpError(409, d.status === 'scheduled' ? 'That drop hasn\u2019t started yet.' : 'That drop has finished.');
        const [boughtRaw] = await store.pipe([['HGET', `g:${code}:drop:${d.id}:b`, v.vid]]);
        const mine = Math.max(0, Number(boughtRaw) || 0);
        if (d.perBuyer && mine + want > d.perBuyer) throw new HttpError(409, `This drop is limited to ${d.perBuyer} per person.`);
        const offered = d.offer && d.offer.vid === v.vid ? d.offer.qty : 0;
        if (want > d.stock + offered) throw new HttpError(409, offered ? 'That is more than you were offered.' : 'Sorry \u2014 that just sold out!');
        // Take the offered unit first: it is already out of stock and reserved for this viewer.
        const fromOffer = Math.min(want, offered);
        if (fromOffer) { d.offer.qty -= fromOffer; if (d.offer.qty <= 0) d.offer = null; }
        d.stock -= want - fromOffer;
        d.sold = (d.sold || 0) + want;
        await store.pipe([['HSET', `g:${code}:drop:${d.id}:b`, v.vid, String(mine + want)], ['EXPIRE', `g:${code}:drop:${d.id}:b`, TTL]]);
        if (d.stock <= 0 && !d.offer) d.status = 'done'; // sold out, but not ended: the waitlist stays open
        await offerNext(code, d);
        await saveDrop(code, d);
        return d;
      });
      const members = await loadMembers(code);
      if (members.size) await deliver(code, members, { type: 'drop', drop: publicDrop(out) });

      // THE DROP NOW TAKES MONEY. Until this existed, tapping "Buy" moved stock and said "Yours!" -- no checkout,
      // no order, no ledger line. The stock above is a RESERVATION held while the buyer pays; releaseDropHold returns it
      // (and offers it to the waitlist, which is exactly what the waitlist is for) if the checkout never opens.
      const [acctRaw] = await store.pipe([['GET', `g:${code}:stripe`]]);
      const acct = parse(acctRaw);
      const unit = Math.max(0, Math.round(out.priceCents || 0));
      const orderId = 'ord-' + rid(5);
      if (pay.enabled() && acct?.ready && unit >= 50) {
        const { cents, prize } = await quote(code, st, v, { itemId: out.itemId, cents: unit * want });
        let co;
        try {
          co = await pay.checkout(acct.acct, { cents, title: `${out.title} · drop`, scId: orderId, studio: code });
        } catch (e) {
          if (prize) await unclaimPrize(code, v.vid);
          await releaseDropHold(code, { drop: out.id, qty: want }, v.vid);
          throw e;
        }
        const ordDr = { id: orderId, vid: v.vid, name: v.name, itemId: out.itemId || '', drop: out.id, qty: want, title: out.title, price: money(unit), cents, cs: co.session, status: 'paying', ts: Date.now(), ...(prize ? { prize: prize.code, prizePct: prize.pct } : {}) };
        await store.pipe([['HSET', `g:${code}:orders`, orderId, JSON.stringify(ordDr)], ['EXPIRE', `g:${code}:orders`, LEDGER_TTL]]);
        await toLedger(code, ordDr);
        return { mode: 'stripe', orderId, clientSecret: co.clientSecret, account: acct.acct, pk: pay.pk(), qty: want, drop: publicDrop(out), ...(prize ? { prize: { code: prize.code, pct: prize.pct } } : {}) };
      }
      // No card payments on this show, or a drop with no price set: the stock is held and the host settles it. The
      // order is still recorded, so "who claimed one" is never only in the host's memory.
      const ordFree = { id: orderId, vid: v.vid, name: v.name, itemId: out.itemId || '', drop: out.id, qty: want, title: out.title, price: unit ? money(unit) : '', cents: unit * want, status: unit ? 'pending' : 'claimed', ts: Date.now() };
      await store.pipe([['HSET', `g:${code}:orders`, orderId, JSON.stringify(ordFree)], ['EXPIRE', `g:${code}:orders`, LEDGER_TTL]]);
      await toLedger(code, ordFree);
      return { mode: unit ? 'host' : 'claimed', orderId, qty: want, amount: unit ? money(unit * want) : '', drop: publicDrop(out) };
    },

    /** Viewer: join the waitlist, so released stock is offered to them in turn. */
    async wdropwait(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      return withLock(`g:${code}:droplock`, async () => {
        const d = await dropOf(code);
        // Selling out is exactly when a waitlist is wanted, so only a host closing the drop ends it.
        if (!d || d.ended) throw new HttpError(409, 'That drop has finished.');
        const line = await waitList(code, d.id);
        if (line.some((x) => x.vid === v.vid)) return { ok: true, place: line.findIndex((x) => x.vid === v.vid) + 1, drop: publicDrop(d) };
        await store.pipe([['RPUSH', `g:${code}:drop:${d.id}:w`, JSON.stringify({ vid: v.vid, name: v.name, at: Date.now() })], ['EXPIRE', `g:${code}:drop:${d.id}:w`, TTL]]);
        await expireOffer(code, d);
        await offerNext(code, d);
        await saveDrop(code, d);
        return { ok: true, place: line.length + 1, drop: publicDrop(d) };
      });
    },

    /** Host: run the drop (start / release stock back / close / read). */
    async hostDrop(code, op, members) {
      return withLock(`g:${code}:droplock`, async () => {
        let d = await dropOf(code);
        if (op.act === 'start') {
          if (d && d.status !== 'done') throw new HttpError(409, 'A drop is already set up. Close it first.');
          const startsAt = Math.round(num(op.startsAt, 0, Date.now() + 29 * 86400000, 0));
          d = {
            id: 'dr-' + rid(4), itemId: clean(op.itemId, 24), title: clean(op.title, 80) || 'The drop',
            // SNAPSHOT, not a lookup. A drop is announced at a price; the host editing the shop item afterwards must
            // not silently change what the people watching were offered.
            priceCents: Math.max(0, Math.round(num(op.priceCents, 0, 10_000_000, 0))),
            stock: Math.max(0, Math.round(num(op.stock, 0, 100000, 10))), // 0 is legitimate: a waitlist-only drop
            perBuyer: Math.max(0, Math.round(num(op.perBuyer, 0, 999, 1))),
            reserveCents: Math.max(0, Math.round(num(op.reserveCents, 0, 10000, 0))),
            startsAt: startsAt > Date.now() ? startsAt : 0,
            status: startsAt > Date.now() ? 'scheduled' : 'open',
            sold: 0, offer: null, startedAt: Date.now(),
          };
          await store.pipe([['DEL', `g:${code}:drop:${d.id}:b`], ['DEL', `g:${code}:drop:${d.id}:w`]]);
          await saveDrop(code, d);
        } else if (d && op.act === 'release') {
          // Stock coming back from an expired cart or a refund goes to the waitlist, not back on general sale.
          const n = Math.max(1, Math.round(num(op.qty, 1, 1000, 1)));
          d.stock += n;
          if (d.status === 'done' && !d.ended) d.status = 'open';
          await expireOffer(code, d);
          await offerNext(code, d);
          await saveDrop(code, d);
        } else if (d && op.act === 'close') {
          d.status = 'done'; d.ended = true; d.offer = null;
          await saveDrop(code, d);
        } else if (d && op.act === 'clear' && d.status === 'done') {
          await store.pipe([['DEL', `g:${code}:drop`], ['DEL', `g:${code}:drop:${d.id}:b`], ['DEL', `g:${code}:drop:${d.id}:w`]]);
          d = null;
        } else if (d) {
          openDropIfDue(d);
          if (await expireOffer(code, d)) { await offerNext(code, d); }
          await saveDrop(code, d);
        }
        const pub = d ? publicDrop(d) : null;
        if (members?.size && op.act !== 'get') await deliver(code, members, { type: 'drop', drop: pub });
        return pub;
      });
    },

    /**
     * Viewer: guess the price. One guess each, no purchase of any kind required, and nothing here looks at whether
     * the player has ever bought anything -- that is the no-purchase-necessary rule, enforced rather than promised.
     */
    async wguess(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const st = await stateOf(code);
      const why = muted(st, v.name); if (why) throw new HttpError(403, why);
      const game = await gameOf(code);
      if (!game || game.status !== 'open') throw new HttpError(409, 'No round is running.');
      if (game.id !== String(body.game || '')) throw new HttpError(409, 'That round has finished.');
      if (Date.now() >= game.endsAt) throw new HttpError(409, 'Time\u2019s up on that one.');
      const cents = Math.round(num(body.cents, 0, 10_000_000, -1));
      if (!(cents >= 0)) throw new HttpError(400, 'That isn\u2019t a price.');
      const [had] = await store.pipe([['HGET', `g:${code}:pil:${game.id}`, v.vid]]);
      if (had) throw new HttpError(409, 'You\u2019ve already guessed \u2014 one each.');
      await store.pipe([
        ['HSET', `g:${code}:pil:${game.id}`, v.vid, JSON.stringify({ vid: v.vid, name: v.name, cents, at: Date.now() })],
        ['EXPIRE', `g:${code}:pil:${game.id}`, TTL],
        ['HINCRBY', `g:${code}:wxp`, v.name, 5], ['EXPIRE', `g:${code}:wxp`, TTL],
      ]);
      const members = await loadMembers(code);
      if (members.size) await deliver(code, members, { type: 'pricegame', pricegame: await publicGame(code, game) });
      return { ok: true, cents, pricegame: await publicGame(code, game) };
    },

    /**
     * The prize this viewer holds, if any. Returned only to the viewer it belongs to -- `viewer()` proves who is
     * asking, and the prize is stored against that same viewer id, so no one can fetch someone else's.
     *
     * The code is shown so the host can read it out and the winner can quote it, but it is not what makes the
     * discount work: redemption is bound to the viewer id above. Overhearing a code on a live stream wins nothing.
     */
    async wprize(body) {
      const code = cleanCode(body.studio);
      const v = await viewer(code, body);
      const p = await prizeOf(code, v.vid);
      if (!p) return { prize: null };
      // A prize claimed by a checkout that is still open is reported as HELD, not hidden. The winner should go on
      // seeing their code while they pay with it; what matters is that it cannot be claimed a second time, and the
      // claim in `claimPrize` is what enforces that.
      const [held] = await store.pipe([['GET', `g:${code}:pilhold:${v.vid}`]]);
      return { prize: { code: p.code, pct: p.pct, game: p.game, at: p.at, held: !!held } };
    },

    /** Host: run a Price Is Live round (start / close / clear / read). */
    async hostPriceGame(code, op, members) {
      return withLock(`g:${code}:pillock`, async () => {
        let game = await gameOf(code);
        if (op.act === 'start') {
          if (game?.status === 'open' && Date.now() < game.endsAt) throw new HttpError(409, 'A round is already running.');
          const actual = Math.round(num(op.actualCents, 1, 10_000_000, 0));
          if (!actual) throw new HttpError(400, 'Set the real price first.');
          const secs = Math.round(num(op.secs, 5, 120, 20));
          game = {
            id: 'pil-' + rid(4), itemId: clean(op.itemId, 24), title: clean(op.title, 80) || 'this one',
            actualCents: actual, prizePct: Math.round(num(op.prizePct, 1, 100, 10)),
            startedAt: Date.now(), endsAt: Date.now() + secs * 1000, status: 'open', winner: null, prize: null,
          };
          await store.pipe([['DEL', `g:${code}:pil:${game.id}`]]);
          await saveGame(code, game);
        } else if (game && op.act === 'close' && game.status === 'open') {
          game = await closeGame(code, game, members);
        } else if (game && op.act === 'clear' && game.status !== 'open') {
          await store.pipe([['DEL', `g:${code}:pil`], ['DEL', `g:${code}:pil:${game.id}`]]); game = null;
        } else if (game?.status === 'open' && Date.now() >= game.endsAt) {
          game = await closeGame(code, game, members);
        }
        const pub = game ? await publicGame(code, game) : null;
        if (members?.size && op.act !== 'get') await deliver(code, members, { type: 'pricegame', pricegame: pub });
        return pub;
      });
    },

    /** Host: run the group buy (start / close / cancel / read). */
    async hostGroupBuy(code, op, members) {
      return withLock(`g:${code}:gblock`, async () => {
        const [raw] = await store.pipe([['GET', `g:${code}:gb`]]);
        let gb = parse(raw);
        if (op.act === 'start') {
          if (gb?.status === 'open' && Date.now() < gb.endsAt) throw new HttpError(409, 'A group buy is already running. Close it first.');
          const tiers = groupBuy.normalizeTiers(op.tiers);
          if (tiers.length < 2) throw new HttpError(400, 'A group buy needs a full price and at least one cheaper tier.');
          const mins = Math.round(num(op.mins, 1, 1440, 10));
          gb = {
            id: 'gb-' + rid(4), itemId: clean(op.itemId, 24), title: clean(op.title, 80) || 'Group buy',
            tiers, minQty: Math.max(1, Math.round(num(op.minQty, 1, 100000, tiers[0].qty))),
            startedAt: Date.now(), endsAt: Date.now() + mins * 60000, status: 'open', settled: null,
          };
          await store.pipe([['SET', `g:${code}:gb`, JSON.stringify(gb), 'EX', TTL], ['DEL', `g:${code}:gb:${gb.id}`]]);
        } else if (gb && (op.act === 'close' || op.act === 'cancel') && gb.status === 'open') {
          gb = await closeGroupBuy(code, gb, members, op.act === 'cancel');
        } else if (gb && op.act === 'clear' && gb.status !== 'open') {
          await store.pipe([['DEL', `g:${code}:gb`], ['DEL', `g:${code}:gb:${gb.id}`]]); gb = null;
        } else if (gb?.status === 'open' && Date.now() >= gb.endsAt) {
          gb = await closeGroupBuy(code, gb, members, false);
        }
        const pub = gb ? await publicGroup(code, gb) : null;
        if (members?.size && op.act !== 'get') await deliver(code, members, { type: 'groupbuy', groupbuy: pub });
        return pub;
      });
    },

    /**
     * Host: the seller's durable order ledger -- list and filter, mark shipped with a tracking number, move an
     * order on, read its event log, or export the lot as CSV. Every amount and every state move is decided here,
     * never by the panel: an illegal move comes back as an error the panel shows, not as a 500.
     */
    async hostOrders(code, op = {}) {
      const seller = await sellerFor(code);
      const act = String(op.act || 'list');
      const filter = String(op.status || '');
      try {
        if (act === 'csv') return { act, csv: orderLedger.toCsv(await orderLedger.list(seller)) };
        if (act === 'events') return { act, orderId: String(op.orderId || ''), events: await orderLedger.events(seller, op.orderId) };
        if (act === 'ship') {
          const order = await orderLedger.transition(seller, op.orderId, 'shipped', {
            by: 'seller',
            note: clean(op.note, 200),
            tracking: { carrier: op.carrier, number: op.number, url: op.url },
          });
          return { act, order, orders: await orderLedger.list(seller, { status: filter }) };
        }
        if (act === 'mark') {
          const order = await orderLedger.transition(seller, op.orderId, String(op.to || ''), { by: 'seller', note: clean(op.note, 200) });
          return { act, order, orders: await orderLedger.list(seller, { status: filter }) };
        }
        return { act: 'list', status: filter, orders: await orderLedger.list(seller, { status: filter }) };
      } catch (e) {
        // A refused move is an answer, not a crash: the panel shows the reason beside the order.
        return { act, error: e?.message || 'That change was refused.', orders: await orderLedger.list(seller, { status: filter }) };
      }
    },

    /** Host: start / end / cancel an auction, or just read it ("get"). */
    async hostAuction(code, op, members) {
      return withLock(`g:${code}:shoplock`, async () => {
        let a = await auctionOf(code);
        if (a && openIfDue(a)) await saveAuction(code, a);
        if (op.act === 'start') {
          if (a?.status === 'live' && Date.now() < a.endsAt) throw new HttpError(409, 'An auction is already running. End it first.');
          const sec = Math.round(num(op.sec, 10, 900, 60));
          a = {
            id: 'au-' + rid(4), title: clean(op.title, 80) || 'Mystery item', img: /^https:\/\/[^\s<>"']{3,400}$/.test(String(op.img || '')) ? String(op.img) : '',
            itemId: clean(op.itemId, 24), start: Math.round(num(op.start, 0, 10_000_000, 100)), inc: Math.round(num(op.inc, 1, 1_000_000, 100)),
            sudden: !!op.sudden, sec, startedAt: Date.now(), endsAt: Date.now() + sec * 1000, status: 'live', top: null, bids: [], count: 0,
            // Formats. Every one of these is validated here and nowhere else: the panel cannot widen a bound.
            format: ['standard', 'sudden', 'buynow', 'flash'].includes(String(op.format)) ? String(op.format) : (op.sudden ? 'sudden' : 'standard'),
            softSec: Math.round(num(op.softSec, 0, 120, 10)),      // anti-snipe window and extension
            extendCap: Math.round(num(op.extendCap, 0, 600, 60)),  // total time that may ever be added
            extended: 0,
            buyNow: Math.round(num(op.buyNow, 0, 10_000_000, 0)),  // 0 = no buy-it-now
            buyNowPct: Math.round(num(op.buyNowPct, 1, 100, 50)),  // withdrawn once bidding reaches this % of it
            reserve: Math.round(num(op.reserve, 0, 10_000_000, 0)),// hidden floor; 0 = none
            maxes: {},
          };
          // A scheduled auction takes maximums before it opens ("pre-bids") and resolves them the moment it starts.
          const startsAt = Math.round(num(op.startsAt, 0, Date.now() + 29 * 86400_000, 0));
          if (startsAt > Date.now()) { a.startsAt = startsAt; a.status = 'scheduled'; a.endsAt = startsAt + sec * 1000; }
          await saveAuction(code, a);
        } else if (a && (op.act === 'end' || op.act === 'cancel') && a.status === 'live') {
          if (op.act === 'cancel') { a.status = 'cancelled'; a.endedAt = Date.now(); await saveAuction(code, a); }
          else { a.endsAt = Date.now(); await settleAuction(code, a, members, false); }
        } else if (a && op.act === 'clear' && a.status !== 'live') { await store.pipe([['DEL', `g:${code}:auction`]]); a = null; }
        else if (a?.status === 'live' && Date.now() >= a.endsAt) await settleAuction(code, a, members, false);
        if (members?.size && op.act !== 'get') await deliver(code, members, { type: 'auction', auction: publicAuction(a) });
        return publicAuction(a);
      });
    },

    /** Host: open / draw / cancel a giveaway, or read it ("get"). */
    async hostGiveaway(code, op, members) {
      return withLock(`g:${code}:givelock`, async () => {
        let gv = await giveawayOf(code);
        if (op.act === 'start') {
          if (gv?.status === 'open') throw new HttpError(409, 'A giveaway is already open. Draw or cancel it first.');
          const sec = Math.round(num(op.sec, 15, 3600, 120));
          gv = { id: 'gw-' + rid(4), prize: clean(op.prize, 80) || 'A prize', sec, endsAt: Date.now() + sec * 1000, status: 'open', winner: null, entries: 0 };
        } else if (gv && op.act === 'draw' && gv.status === 'open') {
          const [flat] = await store.pipe([['HGETALL', `g:${code}:give:${gv.id}`]]);
          const names = []; for (let i = 0; i < (flat || []).length; i += 2) names.push(flat[i + 1]);
          gv.entries = names.length;
          gv.winner = names.length ? names[require('crypto').randomInt(names.length)] : null; // fair: crypto RNG, server side
          gv.status = 'drawn'; gv.endedAt = Date.now();
          if (gv.winner) await chatPost(code, members, { text: `🎁 ${gv.winner} won the giveaway: ${gv.prize}!` });
        } else if (gv && op.act === 'cancel') { gv.status = 'cancelled'; gv.endedAt = Date.now(); }
        else if (gv && op.act === 'clear' && gv.status !== 'open') { await store.pipe([['DEL', `g:${code}:giveaway`]]); gv = null; }
        if (gv) {
          if (gv.status === 'open') { const [n] = await store.pipe([['HLEN', `g:${code}:give:${gv.id}`]]); gv.entries = Number(n) || 0; }
          await store.pipe([['SET', `g:${code}:giveaway`, JSON.stringify(gv), 'EX', TTL]]);
        }
        if (members?.size && op.act !== 'get') await deliver(code, members, { type: 'giveaway', giveaway: gv });
        return gv;
      });
    },

    liveEvents: (code) => liveEventsOf(code),
  };
  /** For the feed: the price round, closing it first if the clock has run out. */
  async function gameFeed(code) {
    let g = await gameOf(code);
    if (!g) return null;
    if (g.status === 'open' && Date.now() >= g.endsAt) {
      const members = await loadMembers(code);
      g = await withLock(`g:${code}:pillock`, async () => {
        const cur = await gameOf(code);
        if (cur?.status === 'open' && Date.now() >= cur.endsAt) return closeGame(code, cur, members);
        return cur;
      }).catch(() => g);
    }
    return publicGame(code, g);
  }

  /** For the feed: the drop, opening it and expiring a stale offer first. */
  /** Put a drop reservation back and offer it on. Used when a checkout never opens, and when one expires unpaid. */
  async function releaseDropHold(code, ord, vid) {
    const qty = Math.max(1, Math.round(Number(ord.qty) || 1));
    await withLock(`g:${code}:droplock`, async () => {
      const cur = await dropOf(code);
      if (!cur || cur.id !== ord.drop) return; // a different drop by now: the stock is not this one's to give back
      cur.stock += qty; cur.sold = Math.max(0, (cur.sold || 0) - qty);
      if (cur.status === 'done' && !cur.ended) cur.status = 'open';
      const [had] = await store.pipe([['HGET', `g:${code}:drop:${cur.id}:b`, vid]]);
      await store.pipe([['HSET', `g:${code}:drop:${cur.id}:b`, vid, String(Math.max(0, (Number(had) || 0) - qty))]]);
      await offerNext(code, cur);
      await saveDrop(code, cur);
    }).catch(() => undefined);
    const m = await loadMembers(code);
    if (m.size) await deliver(code, m, { type: 'drop', drop: publicDrop(await dropOf(code)) });
  }

  async function dropFeed(code) {
    const d = await dropOf(code);
    if (!d) return null;
    const stale = (d.status === 'scheduled' && d.startsAt && Date.now() >= d.startsAt) || (d.offer && Date.now() >= d.offer.until);
    if (!stale) return publicDrop(d);
    const fresh = await withLock(`g:${code}:droplock`, async () => {
      const cur = await dropOf(code);
      if (!cur) return null;
      openDropIfDue(cur);
      if (await expireOffer(code, cur)) await offerNext(code, cur);
      await saveDrop(code, cur);
      return cur;
    }).catch(() => d);
    return publicDrop(fresh);
  }

  /** For the feed: the group buy as viewers see it, closing it first if its time has run out. */
  async function groupBuyFeed(code) {
    const [raw] = await store.pipe([['GET', `g:${code}:gb`]]);
    let gb = parse(raw);
    if (!gb) return null;
    if (gb.status === 'open' && Date.now() >= gb.endsAt) {
      const members = await loadMembers(code);
      gb = await withLock(`g:${code}:gblock`, async () => {
        const [fresh] = await store.pipe([['GET', `g:${code}:gb`]]);
        const cur = parse(fresh);
        if (cur?.status === 'open' && Date.now() >= cur.endsAt) return closeGroupBuy(code, cur, members, false);
        return cur;
      }).catch(() => gb);
    }
    return publicGroup(code, gb);
  }

  /** For the feed: the auction and giveaway as viewers see them (settles an expired auction first). */
  async function liveEventsOf(code) {
      let a = await auctionOf(code);
      if (a?.status === 'scheduled' && openIfDue(a)) await saveAuction(code, a);
      if (a?.status === 'live' && Date.now() >= a.endsAt) {
        const members = await loadMembers(code);
        a = await withLock(`g:${code}:shoplock`, async () => { const cur = await auctionOf(code); if (cur?.status === 'live' && Date.now() >= cur.endsAt) await settleAuction(code, cur, members, true); return cur; }).catch(() => a);
      }
      let gv = await giveawayOf(code);
      if (gv?.status === 'open') { const [n] = await store.pipe([['HLEN', `g:${code}:give:${gv.id}`]]); gv = { ...gv, entries: Number(n) || 0 }; }
      const recent = (x) => x && (x.status === 'live' || x.status === 'open' || Date.now() - (x.endedAt || 0) < 90_000);
      return { auction: recent(a) ? publicAuction(a) : null, giveaway: recent(gv) ? gv : null };
  }



  const money = (c) => '$' + (c / 100).toFixed(c % 100 ? 2 : 0);
  const groupBuy = require('./group-buy');
  // A waitlist offer stands for five minutes. Overridable so the expiry can actually be tested rather than waited out.
  const priceGame = require('./price-game');
  const gameOf = async (code) => { const [raw] = await store.pipe([['GET', `g:${code}:pil`]]); return parse(raw); };
  const saveGame = (code, g) => store.pipe([['SET', `g:${code}:pil`, JSON.stringify(g), 'EX', TTL]]);
  async function gameGuesses(code, id) {
    const [flat] = await store.pipe([['HGETALL', `g:${code}:pil:${id}`]]);
    const out = [];
    for (let i = 1; i < (flat || []).length; i += 2) { const x = parse(flat[i]); if (x) out.push(x); }
    return out;
  }
  /**
   * The round as viewers see it. While it is OPEN the real price is withheld and so is every guess: showing either
   * would turn the game into a copying exercise. Both are revealed when it closes.
   */
  async function publicGame(code, g) {
    if (!g) return null;
    const open = g.status === 'open';
    const guesses = await gameGuesses(code, g.id);
    return {
      id: g.id, itemId: g.itemId, title: g.title, status: g.status, endsAt: g.endsAt, prizePct: g.prizePct,
      players: guesses.length,
      actualCents: open ? null : g.actualCents,
      board: priceGame.board(g.actualCents, guesses, { reveal: !open }),
      winner: g.winner ? { name: g.winner.name, cents: g.winner.cents } : null,
    };
  }
  /**
   * What this viewer pays, and what paid for it. Shared by the shop and by drops so the two cannot drift: a drop
   * that honoured a sale but not a prize, or rounded differently, would be a bug nobody would notice for months.
   *
   * Returns the claim as well, because the caller has to hand it back if the checkout never opens.
   */
  async function quote(code, st, v, { itemId, cents }) {
    const sale = st?.shop?.sale;
    const salePct = sale && sale.id === itemId && sale.until > Date.now() ? sale.pct || 0 : 0;
    // The two discounts do not STACK: the better of the two wins. Stacking a 25% prize onto a 50% flash sale could
    // put an item under cost, and the host set a sale and set a prize, not their product's floor.
    const prize = await claimPrize(code, v.vid).catch(() => null);
    const usedPrize = !!prize && prize.pct > salePct;
    if (prize && !usedPrize) await unclaimPrize(code, v.vid); // the sale was better; the prize is untouched
    const pct = Math.max(salePct, usedPrize ? prize.pct : 0);
    return { cents: Math.max(50, Math.round(cents * (1 - pct / 100))), prize: usedPrize ? prize : null, salePct };
  }

  /** The prize this viewer holds in this studio, if any. Unspent prizes only: a spent one is history, not a discount. */
  async function prizeOf(code, vid) {
    if (!vid) return null;
    const [raw] = await store.pipe([['HGET', `g:${code}:pilwin`, vid]]);
    const p = parse(raw);
    return p && !p.usedAt ? p : null;
  }
  /**
   * Take the prize out of circulation for this checkout. `wshopbuy` holds no lock, so this is an atomic claim --
   * `SET NX`, the same primitive `withLock` is built on -- and not a read-then-write, which two simultaneous
   * checkouts would both win.
   *
   * The claim EXPIRES rather than burning the prize outright, because a buyer who closes the tab has not spent
   * anything. It is only marked used once the order is actually paid, in `wshopdone`.
   */
  const PRIZE_HOLD_S = 900;
  async function claimPrize(code, vid) {
    const p = await prizeOf(code, vid);
    if (!p) return null;
    const [got] = await store.pipe([['SET', `g:${code}:pilhold:${vid}`, '1', 'NX', 'EX', PRIZE_HOLD_S]]);
    return got ? p : null;
  }
  /** Give it back: the checkout that claimed it never happened. */
  const unclaimPrize = (code, vid) => store.pipe([['DEL', `g:${code}:pilhold:${vid}`]]).catch(() => undefined);
  /** Mark it spent for good, against the order that used it. Called when the money actually arrives. */
  async function spendPrize(code, vid, orderId) {
    const [raw] = await store.pipe([['HGET', `g:${code}:pilwin`, vid]]);
    const p = parse(raw);
    if (!p || p.usedAt) return false;
    // The hold goes with it. `usedAt` is the permanent gate from here on, and a hold left behind would outlive this
    // prize by up to PRIZE_HOLD_S -- long enough for the NEXT round's prize, stored under the same viewer id, to
    // read as already claimed and never reach a checkout.
    await store.pipe([
      ['HSET', `g:${code}:pilwin`, vid, JSON.stringify({ ...p, usedAt: Date.now(), orderId })],
      ['EXPIRE', `g:${code}:pilwin`, LEDGER_TTL],
      ['DEL', `g:${code}:pilhold:${vid}`],
    ]);
    return true;
  }

  /** Close a round: pick the winner, mint their code, and say so in the chat. */
  async function closeGame(code, g, members) {
    const guesses = await gameGuesses(code, g.id);
    const win = priceGame.pickWinner(g.actualCents, guesses);
    g.status = 'done'; g.endedAt = Date.now();
    g.winner = win ? { vid: win.vid, name: win.name, cents: win.cents } : null;
    if (win) {
      // Keyed by the WINNER'S viewer id, not by the code. The code is a receipt the host can read out on air and the
      // winner can quote to support; it is NOT a bearer token, so overhearing it on a live stream wins nobody a
      // discount. Redemption is matched against this vid in `wshopbuy`.
      g.prize = { code: priceGame.prizeCode(), pct: g.prizePct, vid: win.vid };
      await store.pipe([
        ['HSET', `g:${code}:pilwin`, win.vid, JSON.stringify({ code: g.prize.code, name: win.name, pct: g.prizePct, game: g.id, at: Date.now(), usedAt: 0, orderId: '' })],
        ['EXPIRE', `g:${code}:pilwin`, LEDGER_TTL],
        ['HINCRBY', `g:${code}:wxp`, win.name, 25], ['EXPIRE', `g:${code}:wxp`, TTL],
      ]);
    }
    await saveGame(code, g);
    await chatPost(code, members, {
      text: win
        ? `\ud83c\udfaf ${win.name} guessed ${money(win.cents)} \u2014 it was ${money(g.actualCents)}. ${g.prizePct}% off for them!`
        : `Everyone went over! It was ${money(g.actualCents)}. No winner this time.`,
    });
    return g;
  }

  const OFFER_MS = Math.max(500, Math.round(Number(process.env.GATHER_OFFER_MS) || 5 * 60000));
  const dropOf = async (code) => { const [raw] = await store.pipe([['GET', `g:${code}:drop`]]); return parse(raw); };
  const saveDrop = (code, d) => store.pipe([['SET', `g:${code}:drop`, JSON.stringify(d), 'EX', TTL]]);
  async function waitList(code, id) {
    const [rows] = await store.pipe([['LRANGE', `g:${code}:drop:${id}:w`, 0, -1]]);
    return (rows || []).map(parse).filter(Boolean);
  }
  /** A scheduled drop opens itself the first time anyone looks after its start time. */
  function openDropIfDue(d) {
    if (d && d.status === 'scheduled' && d.startsAt && Date.now() >= d.startsAt) { d.status = 'open'; d.startsAt = 0; return true; }
    return false;
  }
  /** An offer nobody took goes back into stock. The unit was held out of stock while the offer stood. */
  async function expireOffer(code, d) {
    if (!d?.offer || Date.now() < d.offer.until) return false;
    d.stock += d.offer.qty;
    d.offer = null;
    return true;
  }
  /**
   * Hand the next person in line a unit, held out of stock for five minutes so it cannot be sold from under them.
   * Anyone already served is skipped; the queue is consumed from the front.
   */
  async function offerNext(code, d) {
    if (!d || d.offer || d.stock <= 0 || d.ended) return;
    for (;;) {
      const [rowRaw] = await store.pipe([['LPOP', `g:${code}:drop:${d.id}:w`]]);
      const row = parse(Array.isArray(rowRaw) ? rowRaw[0] : rowRaw);
      if (!row) return;
      const [boughtRaw] = await store.pipe([['HGET', `g:${code}:drop:${d.id}:b`, row.vid]]);
      const mine = Math.max(0, Number(boughtRaw) || 0);
      if (d.perBuyer && mine >= d.perBuyer) continue; // already had their limit
      d.stock -= 1;
      d.offer = { vid: row.vid, name: row.name, qty: 1, until: Date.now() + OFFER_MS };
      return;
    }
  }
  /** The drop as viewers see it: never a viewer id, only whose turn it is by name. */
  const publicDrop = (d) => (d ? {
    id: d.id, itemId: d.itemId, title: d.title, status: d.status, ended: !!d.ended, startsAt: d.startsAt,
    priceCents: d.priceCents || 0,
    stock: Math.max(0, d.stock), sold: d.sold || 0, perBuyer: d.perBuyer, reserveCents: d.reserveCents,
    offer: d.offer ? { name: d.offer.name, until: d.offer.until, qty: d.offer.qty } : null,
  } : null);
  /** A commit as its own buyer sees it: never anyone else's payment intent. */
  const publicCommit = (c) => (c ? { name: c.name, at: c.at, state: c.state, orderId: c.orderId } : null);
  async function groupCommits(code, id) {
    const [flat] = await store.pipe([['HGETALL', `g:${code}:gb:${id}`]]);
    const out = [];
    for (let i = 1; i < (flat || []).length; i += 2) { const c = parse(flat[i]); if (c) out.push(c); }
    return out.sort((a, b) => a.at - b.at);
  }
  /** The group buy as viewers see it: counts and prices, never a payment intent or a viewer id. */
  async function publicGroup(code, gb) {
    if (!gb) return null;
    const list = await groupCommits(code, gb.id);
    const inCount = list.filter((c) => c.state === 'in').length;
    return {
      id: gb.id, itemId: gb.itemId, title: gb.title, tiers: gb.tiers, minQty: gb.minQty,
      endsAt: gb.endsAt, status: gb.status, settled: gb.settled,
      count: inCount, price: groupBuy.priceFor(inCount, gb.tiers), top: groupBuy.topPrice(gb.tiers),
      next: groupBuy.nextTier(inCount, gb.tiers), progress: groupBuy.progress(inCount, gb.tiers),
      names: list.filter((c) => c.state === 'in').slice(-8).map((c) => c.name),
    };
  }
  /**
   * Close a group buy: either everyone is captured at the price the group reached, or every authorisation is
   * released. A buyer who never finished authorising is not in the group -- nothing to capture, nothing to release.
   * One failed capture must not abandon the rest, so each is tried and the failures are counted.
   */
  async function closeGroupBuy(code, gb, members, cancelled) {
    const [acctRaw] = await store.pipe([['GET', `g:${code}:stripe`]]);
    const acct = parse(acctRaw);
    const list = (await groupCommits(code, gb.id)).filter((c) => c.state === 'in' && c.intent);
    const out = cancelled
      ? { go: false, cents: 0, reason: 'the host cancelled it' }
      : groupBuy.settle(list.length, gb.tiers, gb.minQty);
    let done = 0, failed = 0;
    for (const c of list) {
      try {
        if (out.go) await pay.capture(acct?.acct, c.intent, out.cents);
        else await pay.release(acct?.acct, c.intent);
        done++;
      } catch (e) { failed++; console.warn('[groupbuy]', out.go ? 'capture' : 'release', 'failed:', e?.message || e); }
      const [oRaw] = await store.pipe([['HGET', `g:${code}:orders`, c.orderId]]);
      const ord = parse(oRaw);
      if (ord) {
        ord.status = out.go ? 'paid' : 'expired';
        if (out.go) ord.price = money(out.cents);
        await store.pipe([['HSET', `g:${code}:orders`, c.orderId, JSON.stringify(ord)]]);
        await toLedger(code, ord);
      }
    }
    gb.status = 'done';
    gb.settled = { go: out.go, cents: out.cents, count: list.length, reason: out.reason, done, failed, at: Date.now() };
    await store.pipe([['SET', `g:${code}:gb`, JSON.stringify(gb), 'EX', TTL]]);
    await chatPost(code, members, {
      text: out.go
        ? `\ud83c\udf89 The group buy unlocked ${money(out.cents)} \u2014 ${list.length} ${list.length === 1 ? 'buyer' : 'buyers'} pay that price.`
        : `The group buy didn\u2019t go ahead (${out.reason}). Nobody was charged.`,
    });
    return gb;
  }
  async function auctionOf(code) { const [raw] = await store.pipe([['GET', `g:${code}:auction`]]); return parse(raw); }
  async function giveawayOf(code) { const [raw] = await store.pipe([['GET', `g:${code}:giveaway`]]); return parse(raw); }
  async function saveAuction(code, a) { await store.pipe([['SET', `g:${code}:auction`, JSON.stringify(a), 'EX', TTL]]); }
  /**
   * Proxy (max) bidding, resolved from the stored maxima. eBay's rule: the highest max wins, and pays only one
   * increment over the SECOND highest -- never their own max unless the two collide. A tie goes to whoever set
   * their max first, which is why every max carries the time it was set.
   *
   * Pure, so the money arithmetic is tested without a store.
   * @param {{start:number, inc:number, maxes?:Object}} a
   * @returns {{vid:string,name:string,amt:number}|null} the leader and the price they are currently paying
   */
  function resolveProxy(a) {
    const bidders = Object.entries(a.maxes || {})
      .map(([vid, m]) => ({ vid, name: m.name, max: Math.round(m.amt), at: m.at || 0 }))
      .filter((b) => b.max >= a.start)
      .sort((x, y) => y.max - x.max || x.at - y.at); // highest max, then earliest
    if (!bidders.length) return null;
    const [first, second] = bidders;
    if (!second) return { vid: first.vid, name: first.name, amt: a.start };
    // Equal maxima: the earlier bidder holds it AT that amount -- the later one cannot outbid by being later.
    const price = second.max >= first.max ? first.max : Math.min(first.max, second.max + a.inc);
    return { vid: first.vid, name: first.name, amt: price };
  }

  /**
   * A scheduled auction opens by itself the first time anyone looks after its start time, and the maximums taken
   * before then ("pre-bids") resolve at that moment -- so a viewer who set one does not have to be watching.
   * @returns {boolean} true if this call opened it
   */
  function openIfDue(a, now = Date.now()) {
    if (!a || a.status !== 'scheduled' || !a.startsAt || now < a.startsAt) return false;
    a.status = 'live';
    a.startedAt = now;
    a.endsAt = now + (a.sec || 60) * 1000;
    a.top = resolveProxy(a);
    return true;
  }

  /**
   * Anti-snipe. A bid inside the last `softSec` pushes the end out by `softSec`, so the item goes to the highest
   * bidder and not the fastest connection -- but only up to `extendCap` of total added time, or a determined
   * pair of bidders could keep an auction open forever. Sudden death opts out entirely.
   * @returns {{endsAt:number, extended:number, added:number}}
   */
  function softClose(a, now) {
    const softSec = Math.max(0, Math.round(a.softSec ?? 10));
    const cap = Math.max(0, Math.round(a.extendCap ?? 60));
    const used = Math.max(0, Math.round(a.extended || 0));
    if (a.sudden || !softSec || a.endsAt - now >= softSec * 1000) return { endsAt: a.endsAt, extended: used, added: 0 };
    const room = Math.max(0, cap - used);
    if (!room) return { endsAt: a.endsAt, extended: used, added: 0 };
    const add = Math.min(softSec, room);
    return { endsAt: now + add * 1000, extended: used + add, added: add };
  }

  /** Viewers never see who's who beyond names: drop the leader's viewer id. */
  function publicAuction(a) {
    if (!a) return null;
    // `maxes` is every bidder's ceiling and `reserve` is the seller's secret floor: either one leaking would let a
    // viewer bid exactly enough to win. Strip both, and the leader's viewer id, before this ever leaves the server.
    const { top, maxes, reserve, ...rest } = a;
    return { ...rest, top: top ? { name: top.name, amt: top.amt } : null, hasReserve: !!reserve, reserveMet: !reserve || !!(top && top.amt >= reserve) };
  }
  /** A system line in the watch chat and the studio chat (winners, results). */
  async function chatPost(code, members, { text }) {
    const msg = { id: 'w-sys-' + rid(4), src: 'watch', name: 'gather', sys: true, text, ts: Date.now() };
    await store.pipe([['RPUSH', WK(code).chat, JSON.stringify(msg)], ['LTRIM', WK(code).chat, -200, -1], ['EXPIRE', WK(code).chat, TTL]]);
    if (members?.size) await deliver(code, members, { type: 'feed', items: [msg] });
  }
  /** Close an auction (caller holds the lock). The winner gets XP and a chat line; the host's studio is told. */
  async function settleAuction(code, a, members, announce) {
    // A reserve is the seller's secret floor. Bids below it are real bids -- the auction runs on -- but at the end
    // there is no sale, and viewers are told plainly rather than being left to wonder why nobody won.
    const reserveMet = !a.reserve || !!a.boughtNow || !!(a.top && a.top.amt >= a.reserve);
    a.status = a.top ? (reserveMet ? 'sold' : 'reserve-not-met') : 'nobid';
    a.endedAt = Date.now();
    await saveAuction(code, a);
    if (a.top && !reserveMet) {
      await chatPost(code, members, { text: `${a.title}: the reserve wasn’t met, so there’s no sale this time.` });
    }
    if (a.top && reserveMet) {
      const auWin = { id: `au-${a.id}`, kind: 'auction', vid: a.top.vid, name: a.top.name, itemId: a.itemId || '', title: a.title, price: money(a.top.amt), status: 'won', ts: Date.now() };
      await store.pipe([['HINCRBY', `g:${code}:wxp`, a.top.name, 50], ['EXPIRE', `g:${code}:wxp`, TTL], ['SET', `g:${code}:auwin:${a.id}`, a.top.vid, 'EX', TTL],
        ['HSET', `g:${code}:orders`, `au-${a.id}`, JSON.stringify(auWin)],
        ['EXPIRE', `g:${code}:orders`, LEDGER_TTL]]);
      await toLedger(code, auWin);
      await chatPost(code, members, { text: `🏆 SOLD! ${a.top.name} won ${a.title} for ${money(a.top.amt)}` });
    }
    if (announce && members?.size) await deliver(code, members, { type: 'auction', auction: publicAuction(a) });
  }
  /** Records a sale. With `strict`, a sold-out item is refused (pay-later orders); a paid card order always counts. */
  async function finalizeOrder(code, _st, v, _item, orderId, { strict = false, qty = 1, ledger = true } = {}) {
    const done = await withLock(`g:${code}:shoplock`, async () => {
      const st = await stateOf(code);
      const item = st?.shop?.items?.find((x) => x.id === _item.id);
      if (!st || !item) return null;
      if (item.stock != null && item.stock <= 0 && strict) throw new HttpError(409, 'Sorry — that drop just sold out!');
      if (item.stock != null && item.stock > 0) item.stock = Math.max(0, item.stock - qty);
      item.sold = (Number(item.sold) || 0) + qty;
      st.purchaseAlert = { id: orderId, buyer: v.name, title: item.title, price: item.price || '', ts: Date.now() };
      await store.pipe([['SET', K(code).state, JSON.stringify(st), 'EX', TTL]]);
      return { st, item, alert: st.purchaseAlert };
    });
    if (!done) return null;
    const { st, item, alert } = done;
    const [prevRaw] = await store.pipe([['HGET', `g:${code}:orders`, orderId]]);
    const ordRes = { id: orderId, vid: v.vid, name: v.name, itemId: item.id, title: item.title, price: item.price || '', status: 'reserved', ts: Date.now() };
    if (!prevRaw && ledger) await store.pipe([['HSET', `g:${code}:orders`, orderId, JSON.stringify(ordRes)], ['EXPIRE', `g:${code}:orders`, LEDGER_TTL]]);
    if (!prevRaw && ledger) await toLedger(code, ordRes);
    const members = await loadMembers(code);
    const msg = { id: 'w-' + orderId, src: 'watch', name: v.name, text: `🛍️ Just bought ${qty > 1 ? qty + '× ' : ''}${item.title}${item.stock != null ? ` (${item.stock} left!)` : ''}`, paid: item.price || 'Bought', ts: Date.now(), status: 'confirmed' };
    await store.pipe([['RPUSH', WK(code).chat, JSON.stringify(msg)], ['LTRIM', WK(code).chat, -200, -1], ['EXPIRE', WK(code).chat, TTL]]);
    if (members.size) {
      await deliver(code, members, { type: 'state', state: st });
      await deliver(code, members, { type: 'shop-sale', alert, item });
      await deliver(code, members, { type: 'feed', items: [msg] });
    }
    return done;
  }

  /** A recorded voice question ("raise your hand"): stored for the host with the viewer's own speech-to-text. Only the
      host can fetch the audio; it's played on air only if they choose to, and deleted when they say so (or after 6 h). */
  async function voiceQuestion(code, st, v, body, members) {
    if (st.watch?.voice === false) throw new HttpError(400, 'Voice questions are off for this show.');
    const why = muted(st, v.name); if (why) throw new HttpError(403, why);
    const data = String(body.data || '');
    if (!VOICE_RE.test(data)) throw new HttpError(400, 'That recording didn’t come through. Try again.');
    if (data.length > 450_000) throw new HttpError(413, 'Keep it under 45 seconds.');
    const [fresh] = await store.pipe([['SET', `g:${code}:vmrl:${v.vid}`, '1', 'NX', 'EX', 60]]);
    if (!fresh) throw new HttpError(429, 'One voice question a minute, please.');
    const item = { id: 'vm-' + rid(5), name: v.name, transcript: clean(body.transcript, 600), dur: Math.round(num(body.dur, 0, 60, 0)), ts: Date.now(), status: 'new' };
    await store.pipe([['SET', `g:${code}:vm:${item.id}`, data, 'EX', TTL], ['HSET', `g:${code}:vms`, item.id, JSON.stringify(item)], ['EXPIRE', `g:${code}:vms`, TTL]]);
    const [host] = await store.pipe([['GET', K(code).host]]); const h = members.get(host);
    if (h) await deliver(code, new Map([[h.id, h]]), { type: 'voicemail', item });
    return { id: item.id };
  }

  /** The amount a super chat asks for, checked against the streamer's minimum. */
  function superCheck(w, body) {
    const amount = Math.round(num(body.amount, 0, 10000, 0) * 100) / 100;
    if (amount < w.min) throw new HttpError(400, `Super chats start at $${w.min}.`);
    if (body.bounty && w.bounties === false) throw new HttpError(400, 'Bounties are turned off for this show.');
    if (body.voice && (typeof body.voice !== 'string' || !VOICE_RE.test(body.voice))) throw new HttpError(400, 'That voice message didn’t come through. Record it again.');
    if (body.voice && body.voice.length > 240_000) throw new HttpError(413, 'Keep the voice message under 20 seconds.');
    return amount;
  }
  /** Store a super chat (and its voice clip, if any). */
  async function superSave(code, v, body, method, status) {
    const bounty = !!body.bounty && !!clean(body.text, 120); // a challenge the streamer accepts with the payment
    const amount = Math.round(num(body.amount, 0, 10000, 0) * 100) / 100;
    const voice = typeof body.voice === 'string' && body.voice ? Math.max(1, Math.round(num(body.dur, 1, 20, 1))) : 0;
    const sc = { id: 'sc-' + rid(5), vid: v.vid, name: v.name, text: clean(body.text, bounty ? 120 : 200), amount, method, ts: Date.now(), status, ...(v.av ? { av: v.av } : {}), ...(bounty ? { bounty: true } : {}), ...(voice ? { voice } : {}) };
    await store.pipe([['HSET', WK(code).sc, sc.id, JSON.stringify(sc)], ['EXPIRE', WK(code).sc, TTL], ...(voice ? [['SET', `g:${code}:scv:${sc.id}`, body.voice, 'EX', TTL]] : [])]);
    return sc;
  }
  /** A confirmed super chat goes into the public chat (every viewer's page pops it up with its sound). */
  async function superPublish(code, sc, members) {
    const k = WK(code);
    const paid = '$' + (Number.isInteger(sc.amount) ? sc.amount : sc.amount.toFixed(2));
    const st = await stateOf(code);
    const hsCfg = st?.watch?.hotSeat;
    const hotSeatEarned = !!(hsCfg?.on && sc.amount >= (hsCfg.min || 25));
    if (hotSeatEarned && sc.vid) {
      const hs = { id: sc.id, name: sc.name, amount: sc.amount, sec: hsCfg.sec || 60, expires: Date.now() + 10 * 60e3 };
      await store.pipe([['HSET', `g:${code}:hotseat`, sc.vid, JSON.stringify(hs)], ['EXPIRE', `g:${code}:hotseat`, TTL]]);
      await toHost(code, members, { type: 'hotseat-earned', item: hs });
    }
    // Award XP to Top Fans leaderboard for super chat support
    await store.pipe([['HINCRBY', `g:${code}:wxp`, sc.name, Math.max(25, Math.round(sc.amount * 15))], ['EXPIRE', `g:${code}:wxp`, TTL]]);
    const item = { id: 'w-' + sc.id, sc: sc.id, src: 'watch', name: sc.name, text: sc.text || (sc.voice ? 'Sent a voice super chat' : 'Sent a super chat'), paid, amount: sc.amount, ts: Date.now(), status: 'confirmed', ...(hotSeatEarned ? { hotSeat: true } : {}), ...(sc.av ? { av: sc.av } : {}), ...(sc.voice ? { voice: sc.voice } : {}), ...(sc.bounty ? { bounty: true } : {}) };
    await store.pipe([['RPUSH', k.chat, JSON.stringify(item)], ['LTRIM', k.chat, -200, -1], ['EXPIRE', k.chat, TTL]]);
    await publishFeed(code, members, { type: 'feed', items: [item] });
  }
  async function toHost(code, members, msg) {
    const [host] = await store.pipe([['GET', K(code).host]]);
    const h = members.get(host);
    if (h) await deliver(code, new Map([[h.id, h]]), msg);
  }

  /** Likes, spam reports, poll votes and the play-with-me queue: one per viewer, no rate limit. */
  async function tapAction(code, st, v, body, members) {
    const once = async (key) => (await store.pipe([['SET', key, '1', 'NX', 'EX', TTL]]))[0];
    const msg = String(body.msg || '').replace(/[^a-z0-9-]/gi, '').slice(0, 24);
    if (body.type === 'like') {
      if (!msg) throw new HttpError(400, 'Which message?');
      if (await once(`g:${code}:wl:${msg}:${v.vid}`)) await store.pipe([['HINCRBY', `g:${code}:wlikes`, msg, 1], ['EXPIRE', `g:${code}:wlikes`, TTL]]);
      return { ok: true };
    }
    if (body.type === 'report') {
      if (!msg) throw new HttpError(400, 'Which message?');
      if (await once(`g:${code}:wr:${msg}:${v.vid}`)) {
        const [n] = await store.pipe([['HINCRBY', `g:${code}:wrep`, msg, 1], ['EXPIRE', `g:${code}:wrep`, TTL]]);
        const [host] = await store.pipe([['GET', K(code).host]]); const h = members.get(host);
        if (h) await deliver(code, new Map([[h.id, h]]), { type: 'wreport', msg, count: n, by: v.name });
      }
      return { ok: true };
    }
    if (body.type === 'delete') { // a viewer takes back their own message, for everyone
      if (!msg) throw new HttpError(400, 'Which message?');
      const [owner] = await store.pipe([['HGET', `g:${code}:wown`, msg]]);
      if (owner !== v.vid) throw new HttpError(403, 'You can only delete your own messages.');
      await store.pipe([['HSET', `g:${code}:wdel`, msg, '1'], ['EXPIRE', `g:${code}:wdel`, TTL]]);
      await publishFeed(code, members, { type: 'unfeed', ids: [msg] });
      return { ok: true };
    }
    if (body.type === 'vote') {
      const p = st.poll, opt = Number(body.opt);
      if (!p || p.id !== body.poll || Date.now() > p.until || !Number.isInteger(opt) || opt < 0 || opt >= p.opts.length) throw new HttpError(400, 'That poll has closed.');
      if (!(await once(`g:${code}:wv:${p.id}:${v.vid}`))) throw new HttpError(409, 'You already voted.');
      await store.pipe([['HINCRBY', `g:${code}:wpoll:${p.id}`, String(opt), 1], ['EXPIRE', `g:${code}:wpoll:${p.id}`, TTL]]);
      let xp;
      if (v.named) {
        const [nxp] = await store.pipe([['HINCRBY', `g:${code}:wxp`, v.name, 5], ['EXPIRE', `g:${code}:wxp`, TTL]]);
        xp = Number(nxp);
      }
      return { ok: true, ...(xp != null ? { xp } : {}) };
    }
    const key = `g:${code}:wq`;
    if (body.type === 'unqueue') { await store.pipe([['HDEL', key, v.vid]]); return { ok: true }; }
    if (!st.watch?.queue) throw new HttpError(400, 'The host isn’t taking players right now.');
    const [n, xpRaw] = await store.pipe([['HGETALL', key], ['HGET', `g:${code}:wxp`, v.name]]);
    if ((n || []).length / 2 >= 100) throw new HttpError(429, 'The queue is full.');
    const tag = clean(body.tag, 32);
    const priority = Number(xpRaw || 0) >= 150 ? 1 : 0; // XP earns priority in the play-with-me queue
    // A challenge names the game it is for; without one this stays an ordinary play-with-me request.
    const game = gameSlug(body.game);
    const platform = PLATFORMS.includes(body.platform) ? body.platform : '';
    const format = FORMATS.includes(body.format) ? body.format : '';
    const entry = { name: v.name, tag, ts: Date.now(), status: 'waiting', priority, game, platform, format, ...(v.uid ? { uid: v.uid } : {}) };
    await store.pipe([['HSET', key, v.vid, JSON.stringify(entry)], ['EXPIRE', key, TTL]]);
    // Their record against this streamer at this game, so the host sees who they are taking on.
    const owner = game ? await ownerAccount(code) : '';
    const rec = await readRecord(owner, game, v.uid);
    const [host] = await store.pipe([['GET', K(code).host]]); const h = members.get(host);
    if (h) await deliver(code, new Map([[h.id, h]]), { type: 'wqueue', vid: v.vid, name: v.name, tag, priority, game, platform, format, rec: rec || null });
    return { ok: true, priority, rec: rec || null };
  }

  async function markAuctionPaid(code, auctionId) {
    const key = `au-${auctionId}`;
    const [raw] = await store.pipe([['HGET', `g:${code}:orders`, key]]);
    const o = parse(raw); if (!o) return;
    o.status = 'paid';
    await store.pipe([['HSET', `g:${code}:orders`, key, JSON.stringify(o)]]);
    await toLedger(code, o);
  }

  /** The host's sales report: every sale, auction win and super chat this show, totals, top buyers and best sellers.
      Abandoned card checkouts ('paying') aren't sales; an auction's card order is folded into its win. */
  async function hostSales(code) {
    const [ordFlat, scFlat, wvFlat] = await store.pipe([['HGETALL', `g:${code}:orders`], ['HGETALL', WK(code).sc], ['HGETALL', `g:${code}:wv`]]);
    const pairs = (flat) => { const out = []; for (let i = 1; i < (flat || []).length; i += 2) { const x = parse(flat[i]); if (x) out.push(x); } return out; };
    const cents = (p) => { const n = Number(String(p ?? '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
    const rows = [];
    for (const o of pairs(ordFlat)) {
      if (o.auction || o.status === 'paying') continue;
      rows.push({ kind: o.kind === 'auction' ? 'auction' : 'sale', ts: o.ts || 0, name: o.name || '', title: o.title || '', cents: cents(o.price), status: o.status || 'paid' });
    }
    for (const x of pairs(scFlat)) {
      if (!['confirmed', 'answered'].includes(x.status)) continue;
      rows.push({ kind: 'superchat', ts: x.ts || 0, name: x.name || '', title: String(x.text || '').slice(0, 80), cents: cents(x.amount), status: x.method || 'confirmed' });
    }
    rows.sort((a, b) => a.ts - b.ts);
    const buyers = new Map(), items = new Map();
    let gross = 0;
    for (const r of rows) {
      gross += r.cents;
      const b = buyers.get(r.name) || { name: r.name, cents: 0, count: 0 }; b.cents += r.cents; b.count++; buyers.set(r.name, b);
      if (r.kind !== 'superchat') { const it = items.get(r.title) || { title: r.title, cents: 0, count: 0 }; it.cents += r.cents; it.count++; items.set(r.title, it); }
    }
    const by = (m) => [...m.values()].sort((a, b) => b.cents - a.cents || b.count - a.count).slice(0, 5);
    const count = (k) => rows.filter((r) => r.kind === k).length;
    const sum = (k) => rows.filter((r) => r.kind === k).reduce((t, r) => t + r.cents, 0);
    return {
      gross, buyers: buyers.size, viewers: Math.floor((wvFlat || []).length / 2),
      sales: { count: count('sale'), cents: sum('sale') }, auctions: { count: count('auction'), cents: sum('auction') }, supers: { count: count('superchat'), cents: sum('superchat') },
      topBuyers: by(buyers), topItems: by(items), rows: rows.slice(-500),
    };
  }

  async function handleStripeWebhook(event) {
    const evtId = String(event?.id || '').trim();
    const type = String(event?.type || '').trim();
    const obj = event?.data?.object || {};
    const meta = obj.metadata || {};
    const code = cleanCode(meta.studio);
    const refId = String(meta.sc || '').replace(/[^a-z0-9-]/gi, '').slice(0, 32);
    if (!evtId || !type) return { ok: false, reason: 'invalid-event' };
    if (db) {
      const fresh = await db.claimWebhookEvent(evtId, { type, studio: code });
      if (!fresh) return { ok: true, duplicate: true };
    }
    if (!code || !refId) return { ok: true, ignored: true };

    if (type === 'checkout.session.completed' && refId.startsWith('sc-')) {
      const [raw] = await store.pipe([['HGET', WK(code).sc, refId]]);
      const sc = parse(raw);
      if (sc && sc.status === 'paying') {
        const [first] = await store.pipe([['SET', `g:${code}:scok:${sc.id}`, '1', 'NX', 'EX', TTL]]);
        if (first) {
          sc.status = 'confirmed';
          sc.auto = true;
          await store.pipe([['HSET', WK(code).sc, sc.id, JSON.stringify(sc)]]);
          const members = await loadMembers(code);
          await superPublish(code, sc, members);
          await toHost(code, members, { type: 'superchat', item: sc });
        }
      }
      return { ok: true, handled: type };
    }

    if (type === 'checkout.session.completed' && refId.startsWith('ord-')) {
      const [raw] = await store.pipe([['HGET', `g:${code}:orders`, refId]]);
      const ord = parse(raw);
      if (ord && ord.status === 'paying') {
        if (ord.prize) await spendPrize(code, ord.vid, refId).catch(() => undefined);
        ord.status = 'paid';
        await store.pipe([['HSET', `g:${code}:orders`, refId, JSON.stringify(ord)]]);
        await toLedger(code, ord);
        const st = await stateOf(code);
        if (ord.auction) {
          await store.pipe([['SET', `g:${code}:aupaid:${ord.auction}`, '1', 'EX', TTL]]);
          await markAuctionPaid(code, ord.auction);
        } else if (!ord.drop && Array.isArray(ord.lines)) {
          for (const [i, l] of ord.lines.entries()) {
            try { await finalizeOrder(code, st, { vid: ord.vid, name: ord.name }, { id: l.itemId }, `${refId}-${i}`, { qty: l.qty, ledger: false }); } catch {}
          }
        } else if (!ord.drop && ord.itemId) {
          const item = st?.shop?.items?.find((x) => x.id === ord.itemId);
          if (st && item) await finalizeOrder(code, st, { vid: ord.vid, name: ord.name }, item, refId);
        }
      }
      return { ok: true, handled: type };
    }

    if (type === 'checkout.session.expired') {
      if (refId.startsWith('sc-')) {
        const [raw] = await store.pipe([['HGET', WK(code).sc, refId]]);
        const sc = parse(raw);
        if (sc && sc.status === 'paying') {
          sc.status = 'expired';
          await store.pipe([['HSET', WK(code).sc, refId, JSON.stringify(sc)]]);
        }
      } else if (refId.startsWith('ord-')) {
        const [raw] = await store.pipe([['HGET', `g:${code}:orders`, refId]]);
        const ord = parse(raw);
        if (ord && ord.status === 'paying') {
          ord.status = 'expired';
          await store.pipe([['HSET', `g:${code}:orders`, refId, JSON.stringify(ord)]]);
          await toLedger(code, ord);
          if (ord.drop) await releaseDropHold(code, ord, ord.vid);
        }
      }
      return { ok: true, handled: type };
    }

    if (type === 'charge.refunded' && refId.startsWith('ord-')) {
      const [raw] = await store.pipe([['HGET', `g:${code}:orders`, refId]]);
      const ord = parse(raw);
      if (ord) {
        ord.status = 'refunded';
        await store.pipe([['HSET', `g:${code}:orders`, refId, JSON.stringify(ord)]]);
        await toLedger(code, ord);
        if (realtime) realtime.publish(code, { type: 'order-refunded', orderId: refId }, { audience: 'host' });
      }
      return { ok: true, handled: type };
    }
    return { ok: true, ignored: type };
  }

  async function hostAnalytics(code) {
    const base = await hostSales(code);
    const [chatList, pollRaw] = await store.pipe([
      ['LRANGE', WK(code).chat, 0, -1],
      ['GET', WK(code).poll],
    ]);
    const msgs = (chatList || []).map((x) => parse(x)).filter(Boolean);
    const poll = parse(pollRaw);
    const pollVotes = Array.isArray(poll?.counts) ? poll.counts.reduce((a, b) => a + (Number(b) || 0), 0) : 0;
    const ordersCount = (base.sales?.count || 0) + (base.auctions?.count || 0);
    const avgOrderCents = ordersCount > 0 ? Math.round(((base.sales?.cents || 0) + (base.auctions?.cents || 0)) / ordersCount) : 0;
    const conversionPct = base.viewers > 0 ? Math.min(100, Math.round((base.buyers / base.viewers) * 1000) / 10) : 0;

    // 6-bucket timeline spanning observed chat & sales timestamps
    const allTs = [
      ...msgs.map((m) => Number(m.ts) || 0),
      ...(base.rows || []).map((r) => Number(r.ts) || 0),
    ].filter((t) => t > 0);
    const now = Date.now();
    const minT = allTs.length ? Math.min(...allTs) : now - 6 * 60e3;
    const maxT = allTs.length ? Math.max(...allTs, minT + 60e3) : now;
    const span = Math.max(60e3, maxT - minT);
    const buckets = Array.from({ length: 6 }, (_, i) => ({
      idx: i,
      label: `B${i + 1}`,
      chat: 0,
      cents: 0,
      orders: 0,
    }));
    const bucketOf = (t) => Math.max(0, Math.min(5, Math.floor(((t - minT) / span) * 6)));
    for (const m of msgs) {
      if (m.ts) buckets[bucketOf(m.ts)].chat++;
    }
    for (const r of (base.rows || [])) {
      if (r.ts) {
        const b = buckets[bucketOf(r.ts)];
        b.cents += Number(r.cents) || 0;
        b.orders++;
      }
    }

    // Promo redemptions from orders hash
    const [ordFlat] = await store.pipe([['HGETALL', `g:${code}:orders`]]);
    const promoMap = new Map();
    for (let i = 1; i < (ordFlat || []).length; i += 2) {
      const o = parse(ordFlat[i]);
      if (!o || o.status === 'paying' || !o.promo) continue;
      const k = o.promo.kind === 'coupon' ? `Coupon ${o.promo.code}` : (o.promo.label || 'Bundle deal');
      promoMap.set(k, (promoMap.get(k) || 0) + 1);
    }
    const promoStats = [...promoMap.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);

    return {
      ...base,
      orders: ordersCount,
      avgOrderCents,
      conversionPct,
      chatCount: msgs.length,
      pollVotes,
      promoStats,
      timeline: buckets,
      generatedAt: now,
    };
  }

  Object.assign(api, { REACTS, hostSales, hostAnalytics, handleStripeWebhook });
  return api;
};
