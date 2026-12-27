// gather studio logic — stateless request handler over a Redis-like store.
// Runs identically in `node server.js` (in-memory store) and on Vercel (Upstash Redis).
//
// Each member polls their own inbox list. The inbox key embeds a secret token, so only that
// member can read it; every other action is authenticated against the stored token.
const crypto = require('crypto');
const { store, detected } = require('./store');
const { authUser, googleClientId } = require('./accounts');
const realtime = require('./realtime');
const db = require('./db');

const MAX = 6;
const STALE_MS = 20_000; // a member who hasn't heartbeated in this long is removed
const TTL = 6 * 3600; // idle studios disappear after 6 hours
const OWNER_TTL = 24 * 3600; // the creator keeps the studio's host seat for a day after it empties

const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
if (process.env.TURN_URL) ICE.push({ urls: process.env.TURN_URL.split(','), username: process.env.TURN_USER, credential: process.env.TURN_PASS });

// Built-in TURN through Cloudflare Realtime: guests on strict corporate and mobile networks can only connect
// through a relay. With CF_TURN_KEY_ID + CF_TURN_API_TOKEN set, every join gets short-lived TURN credentials
// (24 h), minted here so the API token never reaches a browser. Cached for an hour per server instance.
const CF_TURN = { id: process.env.CF_TURN_KEY_ID, token: process.env.CF_TURN_API_TOKEN, api: (process.env.CF_TURN_API || 'https://rtc.live.cloudflare.com/v1').replace(/\/$/, '') };
let turnCache = { at: 0, ice: null };
// The go-live relay (relay/ in this repo, deployed on Fly.io or any Docker host). gather signs a two-minute token
// for the studio's host; the relay checks it with the same RELAY_SECRET. The secret never reaches a browser.
const RELAY = { url: String(process.env.RELAY_URL || '').trim().replace(/\/+$/, ''), secret: process.env.RELAY_SECRET || '', builtIn: false };
// No RELAY_URL on a long-running server (server.js, e.g. Google AI Studio): server.js runs the relay itself on /relay
// and calls useBuiltInRelay() once FFmpeg is found. The secret is then made here and never leaves the process.
function useBuiltInRelay() { RELAY.builtIn = true; RELAY.url = ''; if (RELAY.secret.length < 24) RELAY.secret = crypto.randomBytes(32).toString('base64url'); return RELAY.secret; }
const requireAccount = () => !/^(1|true|yes)$/i.test(String(process.env.ALLOW_ANON_STUDIOS || ''));
const relayOn = () => !!((RELAY.url || RELAY.builtIn) && RELAY.secret.length >= 24);
function relayToken(studio, lane = 'h') {
  // n: a one-time nonce; the relay accepts each token once. l: the lane, 'h' (the program) or 'v' (the tall companion).
  const body = Buffer.from(JSON.stringify({ s: studio, l: lane === 'v' ? 'v' : 'h', e: Date.now() + 120_000, n: crypto.randomBytes(9).toString('base64url') })).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', RELAY.secret).update(body).digest('base64url');
}
async function iceServers() {
  if (!CF_TURN.id || !CF_TURN.token) return ICE;
  if (turnCache.ice && Date.now() - turnCache.at < 3600_000) return turnCache.ice;
  try {
    const res = await fetch(`${CF_TURN.api}/turn/keys/${encodeURIComponent(CF_TURN.id)}/credentials/generate-ice-servers`, {
      method: 'POST', headers: { Authorization: `Bearer ${CF_TURN.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: 86400 }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    const list = Array.isArray(j.iceServers) ? j.iceServers : j.iceServers ? [j.iceServers] : [];
    // Browsers can't use port 53 for TURN (it stalls ICE), so drop those URLs.
    const ice = list.map((x) => ({ ...x, urls: [].concat(x.urls || []).filter((u) => !/:53(\?|$)/.test(u)) })).filter((x) => x.urls.length);
    if (!ice.some((x) => x.username)) throw new Error('no TURN credentials in the response');
    turnCache = { at: Date.now(), ice: [...ICE, ...ice] };
    return turnCache.ice;
  } catch (e) {
    console.warn('[gather] Cloudflare TURN unavailable, using STUN only:', e.message);
    return ICE;
  }
}

const K = (code) => ({
  members: `g:${code}:m`, host: `g:${code}:host`, state: `g:${code}:state`, chat: `g:${code}:chat`,
  // Who opened an ad-hoc studio: {u: account id} or, for anonymous studios, {d: device id}. They keep the host seat.
  owner: `g:${code}:owner`,
  inbox: (id, tok) => `g:${code}:in:${id}:${tok}`,
});
const rid = (n) => crypto.randomBytes(n).toString('hex');
const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
const cleanCode = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);
const pub = (m) => ({ id: m.id, name: m.name, mic: m.mic, cam: m.cam, sharing: m.sharing, hand: !!m.hand, ready: !!m.ready, latencyMs: Number(m.latencyMs) || 0, avatar: m.avatar || '', offbg: m.offbg || '', joinedAt: m.joinedAt, ...(m.producer ? { producer: true } : {}), ...(m.raised ? { raised: m.raised } : {}) });
// A removed person stays out: their browser's device id (a random value it keeps, never shown to others) is
// barred from the studio for 12 hours, so the same link no longer lets them back in.
const cleanDev = (v) => String(v || '').toLowerCase().replace(/[^a-f0-9]/g, '').slice(0, 32);
async function barred(code, dev) { if (!dev) return false; const [b] = await store.pipe([['GET', `g:${code}:ban:${dev}`]]); return !!b; }
const parse = (s, d = null) => { if (s == null) return d; if (typeof s === 'object') return s; try { return JSON.parse(s); } catch { return d; } };

const NO_STORAGE = 'Studio storage is not connected. In Vercel, open your project → Storage → create or connect a Redis database (Upstash), then redeploy.';

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

function defaultState(hostId) {
  return { layout: 'solo', stage: [hostId], banner: null, ticker: '', streamType: 'live', gamerHud: null, hashtags: [], notices: [], whatNext: null, aiSpotlight: null, rundown: [], replay: null, replays: [], schedule: [], whisper: null, crewLog: [], chatOpts: { guestFiles: true, defaultScope: 'every' }, brand: { color: '#3b82f6', bg: 'dusk', logo: '', watermark: false, names: true, font: 'jakarta', tag: 'solid', bannerStyle: 'classic', anim: 'slide', animExit: 'match', animSpeed: 'normal', motion: 'cinematic', alertStyle: 'broadcast', pack: 'none', frame: 'none', bgImage: '', dim: 0.25, overlay: '', logoPos: 'tr', logoSize: 0.12, panel: 'glass', panelColor: '#0f172a' }, title: '', presenter: '', scene: '', aspect: '16:9', locked: false, ads: { on: false, items: [], every: 12, pos: 'br' }, captions: { on: false, style: 'bar', size: 26, lang: 'en-US' }, autoMute: { on: true, sec: 30, scope: 'guests' }, countdown: null, sponsors: { slots: [], activeId: '' }, roles: {}, elements: [], featured: null, feeds: { twitch: '' }, mod: { hidden: [], blocked: [], timeouts: [], moderators: [], pending: [], aiMod: { on: false, timeoutSec: 300, spamMax: 4, calmToxicity: true, blockLinks: false } } };
}

// ---- stage elements (custom layouts + overlays) -------------------------------------------
const ELEMENT_TYPES = new Set(['slot', 'chat', 'text', 'image', 'timer', 'media', 'ai', 'tip', 'callin', 'shape', 'banner', 'ticker', 'logo', 'ads', 'featured', 'captions', 'score', 'bounty']);
const TIP_PROVIDERS = new Set(['paypal', 'venmo', 'cashapp', 'stripe', 'kofi', 'patreon', 'bmc', 'link']);
const AI_PROVIDERS = new Set(['claude', 'openai', 'gemini', 'grok']);
const SOURCES = new Set(['studio', 'twitch', 'youtube', 'rumble', 'x', 'kick', 'watch']);
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const hex = (v, d) => (/^#[0-9a-f]{6}$/i.test(v) ? v : d);
function sanitizeElement(e) {
  if (!e || !ELEMENT_TYPES.has(e.type)) return null;
  const w = num(e.w, 0.02, 1, 0.3), h = num(e.h, 0.02, 1, 0.3);
  const out = { id: clean(e.id, 24) || rid(4), type: e.type, x: num(e.x, -0.5, 1, 0), y: num(e.y, -0.5, 1, 0), w, h };
  // layer controls: hidden, locked, deliberately stacked (may overlap), picture-in-picture, and the reset position
  for (const k of ['hidden', 'locked', 'stack', 'pip', 'shadow']) if (e[k]) out[k] = true;
  if (e.opacity != null) out.opacity = num(e.opacity, 0.05, 1, 1);
  if (e.radius != null) out.radius = num(e.radius, 0, 200, 0);
  if (e.borderW != null) out.borderW = num(e.borderW, 0, 16, 0);
  if (e.borderColor) out.borderColor = hex(e.borderColor, '#ffffff');
  if (Array.isArray(e.home) && e.home.length === 4) out.home = e.home.map((v, i) => num(v, i < 2 ? -0.5 : 0.02, 1, 0));
  switch (e.type) {
    case 'slot': out.index = Math.round(num(e.index, 0, 5, 0)); out.radius = num(e.radius, 0, 60, 10); out.fit = e.fit === 'contain' ? 'contain' : 'cover'; break;
    case 'chat': out.max = Math.round(num(e.max, 2, 15, 8)); out.size = num(e.size, 12, 40, 18); out.bg = e.bg !== false; out.fade = !!e.fade;
      if (e.bgColor) out.bgColor = hex(e.bgColor, '#0b1020');
      if (['glass', 'solid', 'minimal'].includes(e.cardStyle)) out.cardStyle = e.cardStyle;
      if (e.showBadges === false) out.showBadges = false;
      break;
    case 'text': out.text = clean(e.text, 200); out.size = num(e.size, 10, 200, 40); out.color = hex(e.color, '#ffffff'); out.bold = e.bold !== false;
      out.align = ['left', 'center', 'right'].includes(e.align) ? e.align : 'left'; out.bg = e.bg ? hex(e.bg, '') : '';
      if (['jakarta', 'inter', 'serif', 'mono', 'display'].includes(e.font)) out.font = e.font;
      if (['400', '600', '700', '800'].includes(String(e.weight || ''))) out.weight = String(e.weight);
      if (e.upper) out.upper = true;
      break;
    case 'image': out.asset = clean(e.asset, 40); out.fit = e.fit === 'cover' ? 'cover' : 'contain'; out.opacity = num(e.opacity, 0.05, 1, 1); out.radius = num(e.radius, 0, 200, 0); break;
    case 'media': out.radius = num(e.radius, 0, 60, 12); out.fit = e.fit === 'cover' ? 'cover' : 'contain'; break;
    case 'shape': out.color = hex(e.color, '#000000'); out.opacity = num(e.opacity, 0.05, 1, 1); out.radius = num(e.radius, 0, 200, 0); out.label = clean(e.label, 40);
      if (e.gradOn) { out.gradOn = true; out.color2 = hex(e.color2, '#1d4ed8'); out.gradDir = ['lr', 'tb', 'diag'].includes(e.gradDir) ? e.gradDir : 'lr'; }
      break;
    case 'ai': out.size = num(e.size, 12, 40, 22);
      if (e.bgColor) out.bgColor = hex(e.bgColor, '#0b1020');
      if (['glass', 'solid', 'minimal'].includes(e.cardStyle)) out.cardStyle = e.cardStyle;
      break;
    case 'tip': {
      out.provider = TIP_PROVIDERS.has(e.provider) ? e.provider : 'link';
      const url = String(e.url || '').slice(0, 300);
      out.url = /^(https:\/\/|http:\/\/localhost[:/])[^\s<>"']+$/.test(url) ? url : '';
      out.label = clean(e.label, 60) || 'Support the show';
      if (e.bgColor) out.bgColor = hex(e.bgColor, '#0b1020');
      break;
    }
    case 'callin': {
      const url = String(e.url || '').slice(0, 300);
      out.url = /^(https:\/\/|http:\/\/localhost[:/])[^\s<>"']+$/.test(url) ? url : '';
      out.label = clean(e.label, 60) || 'Call in live';
      out.phone = clean(e.phone, 40);
      if (e.bgColor) out.bgColor = hex(e.bgColor, '#0b1020');
      break;
    }
    case 'score': // the live match scoreboard: two sides, their scores, round and map
      out.a = clean(e.a, 20) || 'Home'; out.b = clean(e.b, 20) || 'Away';
      out.sa = Math.round(num(e.sa, -999, 9999, 0)); out.sb = Math.round(num(e.sb, -999, 9999, 0));
      out.round = clean(e.round, 24); out.map = clean(e.map, 32);
      out.ca = hex(e.ca, '#3b82f6'); out.cb = hex(e.cb, '#f43f5e');
      if (e.bgColor) out.bgColor = hex(e.bgColor, '#0b1020');
      if (['glass', 'solid', 'minimal'].includes(e.cardStyle)) out.cardStyle = e.cardStyle;
      break;
    case 'timer': out.mode = ['countdown', 'stopwatch', 'clock'].includes(e.mode) ? e.mode : 'clock'; out.target = Math.round(num(e.target, 0, 9e15, 0)); out.size = num(e.size, 10, 200, 44);
      out.color = hex(e.color, '#ffffff'); out.bg = e.bg ? hex(e.bg, '') : '';
      if (e.showSec === false) out.showSec = false;
      if (e.stopwatch) out.stopwatch = true;
      break;
  }
  return out;
}
// Only accept known fields from the host so one client can't corrupt the room.
function sanitizeState(prev, next, memberIds) {
  const s = { locked: false, ads: { on: false, items: [], every: 12, pos: 'br' }, elements: [], featured: null, feeds: { twitch: '' }, mod: { hidden: [], blocked: [], timeouts: [], moderators: [], pending: [], aiMod: { on: false, timeoutSec: 300, spamMax: 4, calmToxicity: true, blockLinks: false } }, chatOpts: { guestFiles: true, defaultScope: 'every' }, aspect: '16:9', captions: { on: false, style: 'bar', size: 26, lang: 'en-US' }, autoMute: { on: true, sec: 30, scope: 'guests' }, ...structuredClone(prev) };
  if (['solo', 'split', 'spotlight', 'custom'].includes(next.layout)) s.layout = next.layout;
  if ('presenter' in next) s.presenter = clean(next.presenter, 24);
  if ('aspect' in next && ['16:9', '9:16'].includes(next.aspect)) s.aspect = next.aspect;
  if ('locked' in next) s.locked = !!next.locked;
  if ('live' in next) { // the host is live on platforms; public watch links for the watch page (never stream keys)
    const l = next.live;
    s.live = l && typeof l === 'object' && l.on ? {
      on: true, since: num(l.since, 0, 9e15, Date.now()),
      links: (Array.isArray(l.links) ? l.links : []).slice(0, 7).map((x) => ({ kind: ['youtube', 'twitch', 'kick', 'facebook', 'x', 'rumble', 'custom'].includes(x?.kind) ? x.kind : 'custom', url: /^https:\/\/[^\s<>"]+$/i.test(String(x?.url || '')) ? String(x.url).slice(0, 300) : '' })).filter((x) => x.url),
    } : null;
  }
  if (next.watch && typeof next.watch === 'object') { // the public watch page: chat, super chats, direct viewing
    const w = next.watch, p = w.pay || {};
    s.watch = {
      chat: w.chat !== false, supers: !!w.supers, bounties: w.bounties !== false, join: !!w.join, direct: w.direct !== false, queue: !!w.queue, voice: w.voice !== false, badge: w.badge !== false, badgeLabel: clean(w.badgeLabel, 28),
      cap: Math.round(num(w.cap, 0, 30, 6)), slow: Math.round(num(w.slow, 0, 120, 0)), min: num(w.min, 1, 500, 2),
      about: String(w.about ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 600), // shown as text, never HTML
      pin: clean(w.pin, 160), // the host's pinned message at the top of the watch chat
      lobby: clean(w.lobby, 40), // gamer shows: the party / lobby code viewers copy to join
      rig: String(w.rig ?? '').replace(/[\u0000-\u0008\u000b-\u001f<>]/g, '').trim().slice(0, 400), // gamer shows: rig & settings, one per line
      goal: { label: clean(w.goal?.label, 40), target: Math.round(num(w.goal?.target, 0, 100000, 0)) }, // a community goal super chats fill
      goalEffects: (Array.isArray(w.goalEffects) ? w.goalEffects : []).slice(0, 6).map((g) => ({
        at: Math.round(num(g?.at, 1, 100000, 50)),
        effect: ['confetti', 'chatpick', 'overlay', 'banner'].includes(g?.effect) ? g.effect : 'confetti',
        label: clean(g?.label, 60),
      })),
      hotSeat: { on: !!w.hotSeat?.on, min: Math.round(num(w.hotSeat?.min, 5, 5000, 25)), sec: Math.round(num(w.hotSeat?.sec, 15, 300, 60)) },
      turnAvg: Math.round(num(w.turnAvg, 0, 90 * 60000, 0)), // gamer shows: how long a turn runs for this host
      reactsOnStream: w.reactsOnStream !== false, // viewers' reactions rise on the stream itself
      links: (Array.isArray(w.links) ? w.links : []).slice(0, 6).map((l) => ({ label: clean(l?.label, 40), url: /^https:\/\/[^\s<>"']{3,300}$/.test(String(l?.url || '')) ? String(l.url) : '' })).filter((l) => l.url),
      pay: (() => {
        const cleanHandle = (raw, stripRe, validRe) => {
          const s = String(raw || '').trim().replace(stripRe, '').replace(/\/+$/, '').trim();
          return s && !s.includes('..') && validRe.test(s) ? s : '';
        };
        const rawStripe = String(p.stripe || '').trim().replace(/^http:\/\//i, 'https://');
        const stripeUrl = /^(buy|donate)\.stripe\.com\//i.test(rawStripe) ? 'https://' + rawStripe : rawStripe;
        return {
          stripe: /^https:\/\/(buy|donate)\.stripe\.com\/[A-Za-z0-9_-]{4,120}$/.test(stripeUrl) ? stripeUrl : '',
          paypal: cleanHandle(p.paypal, /^(https?:\/\/)?(www\.)?paypal\.me\/|^@/i, /^[A-Za-z0-9._-]{1,40}$/),
          venmo: cleanHandle(p.venmo, /^(https?:\/\/)?(www\.|account\.)?venmo\.com\/(u\/)?|^@/i, /^[A-Za-z0-9_-]{2,30}$/),
          cashapp: cleanHandle(p.cashapp, /^(https?:\/\/)?(www\.)?cash\.app\/\$?|^\$/i, /^[A-Za-z][A-Za-z0-9_]{0,19}$/),
          kofi: cleanHandle(p.kofi, /^(https?:\/\/)?(www\.)?ko-fi\.com\/|^@/i, /^[A-Za-z0-9._-]{1,40}$/),
          patreon: cleanHandle(p.patreon, /^(https?:\/\/)?(www\.)?patreon\.com\/(c\/|cw\/)?|^@/i, /^[A-Za-z0-9._-]{1,40}$/),
          bmc: cleanHandle(p.bmc, /^(https?:\/\/)?(www\.)?buymeacoffee\.com\/|^@/i, /^[A-Za-z0-9._-]{1,40}$/),
        };
      })(),
      rewards: w.rewards !== false,
      ...(Array.isArray(w.xpRewards) ? {
        xpRewards: w.xpRewards.slice(0, 8).map((r) => ({
          id: String(r?.id || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24) || rid(3),
          label: clean(r?.label, 48),
          cost: Math.round(num(r?.cost, 5, 50000, 100)),
          icon: clean(r?.icon, 8) || '✨',
          hint: clean(r?.hint, 80),
          enabled: r?.enabled !== false,
        })).filter((r) => r.label),
      } : {}),
      payOn: (() => {
        const on = w.payOn && typeof w.payOn === 'object' ? w.payOn : {};
        const out = {};
        for (const k of ['stripe', 'paypal', 'venmo', 'cashapp', 'kofi', 'patreon', 'bmc']) {
          out[k] = k in on ? !!on[k] : !!p[k];
        }
        return out;
      })(),
    };
  }
  if (next.shop && typeof next.shop === 'object') { // products the host sells live; supports embedded checkout + live stock & drop timer
    const sh = next.shop, httpsUrl = (u) => (/^https:\/\/[^\s<>"']{3,400}$/.test(String(u || '')) ? String(u) : '');
    const items = (Array.isArray(sh.items) ? sh.items : []).slice(0, 24).map((x) => ({
      id: clean(x?.id, 24) || rid(4),
      title: clean(x?.title, 80),
      price: clean(x?.price, 16),
      img: httpsUrl(x?.img),
      url: httpsUrl(x?.url),
      src: ['shopify', 'etsy', 'link'].includes(x?.src) ? x.src : 'link',
      stock: x?.stock != null && x?.stock !== '' ? Math.round(num(x.stock, 0, 99999, 0)) : null,
      sold: Math.round(num(x?.sold, 0, 99999, 0)),
      ...(typeof x?.model3d === 'string' && ['auto', 'watch', 'headphones', 'speaker', 'merch', 'emblem', 'cube', 'bottle', 'sneaker', 'ring', 'camera', 'hoodie', 'console'].includes(x.model3d) ? { model3d: x.model3d } : {}),
      ...(x?.model3d && typeof x.model3d === 'object' ? {
        model3d: {
          preset: ['cube', 'bottle', 'sneaker', 'headphones', 'ring', 'camera', 'hoodie', 'console', 'watch', 'speaker', 'merch', 'emblem'].includes(x.model3d.preset) ? x.model3d.preset : 'cube',
          color: hex(x.model3d.color, '#3b82f6'),
          accent: hex(x.model3d.accent, '#f59e0b'),
          metalness: num(x.model3d.metalness, 0, 1, 0.35),
          roughness: num(x.model3d.roughness, 0.05, 1, 0.28),
          swatches: (Array.isArray(x.model3d.swatches) ? x.model3d.swatches : []).slice(0, 6).map((c) => hex(c, '')).filter(Boolean),
          finishLabel: clean(x.model3d.finishLabel, 32),
        },
      } : {}),
    })).filter((x) => x.title && (x.url || x.price));
    const ids = new Set(items.map((x) => x.id));
    const sale = sh.sale && typeof sh.sale === 'object' && ids.has(sh.sale.id) ? { id: sh.sale.id, code: clean(sh.sale.code, 24), pct: Math.round(num(sh.sale.pct, 0, 95, 0)), until: Math.round(num(sh.sale.until, 0, Date.now() + 6 * 3600e3, 0)) } : null;
    const dropUntil = sh.dropUntil ? Math.round(num(sh.dropUntil, 0, Date.now() + 24 * 3600e3, 0)) : 0;
    const coupons = (Array.isArray(sh.coupons) ? sh.coupons : []).slice(0, 6).map((c) => {
      const codeStr = String(c?.code || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20);
      if (!codeStr) return null;
      return {
        id: clean(c?.id, 24) || rid(3),
        code: codeStr,
        pct: Math.round(num(c?.pct, 1, 90, 10)),
        minItems: Math.round(num(c?.minItems, 1, 20, 1)),
        label: clean(c?.label, 48),
        until: Math.round(num(c?.until, 0, Date.now() + 30 * 86400e3, 0)),
        active: c?.active !== false,
      };
    }).filter((c) => c && (!c.until || c.until > Date.now()));
    const bundle = sh.bundle && typeof sh.bundle === 'object' ? {
      active: !!sh.bundle.active,
      label: clean(sh.bundle.label, 60) || 'Bundle & save',
      minQty: Math.round(num(sh.bundle.minQty, 2, 10, 2)),
      pct: Math.round(num(sh.bundle.pct, 5, 75, 15)),
    } : null;
    s.shop = { items, pinned: ids.has(sh.pinned) ? sh.pinned : '', sale: sale && sale.until > Date.now() ? sale : null, dropUntil: dropUntil > Date.now() ? dropUntil : 0, checkoutCard: sh.checkoutCard !== false, showcase3d: sh.showcase3d !== false, store: clean(sh.store, 80), coupons, bundle };
  }
  if ('showcase3d' in next) {
    const sc = next.showcase3d;
    const ALLOWED_3D = ['cube', 'bottle', 'sneaker', 'headphones', 'ring', 'camera', 'hoodie', 'console', 'watch', 'speaker', 'merch', 'emblem'];
    s.showcase3d = sc && typeof sc === 'object' && sc.active ? {
      active: true,
      itemId: clean(sc.itemId, 24),
      preset: ALLOWED_3D.includes(sc.preset) ? sc.preset : 'cube',
      finish: ['obsidian', 'cobalt', 'silver', 'ember', 'chrome', 'emerald'].includes(sc.finish) ? sc.finish : 'obsidian',
      camPreset: ['3/4', 'front', 'side'].includes(sc.camPreset) ? sc.camPreset : '3/4',
      rotY: num(sc.rotY, -6.3, 6.3, 0),
      zoom: num(sc.zoom, 0.5, 2.2, 1),
      swatchIdx: Math.round(num(sc.swatchIdx, 0, 5, 0)),
      exploded: !!sc.exploded,
      autoSpin: sc.autoSpin !== false,
      highlightPart: clean(sc.highlightPart, 32),
      updatedAt: Date.now(),
    } : null;
  }
  if ('poll' in next) { // a live poll, or a prediction the host settles afterwards
    const p = next.poll;
    s.poll = p && typeof p === 'object' && p.q ? { id: clean(p.id, 16) || rid(4), kind: p.kind === 'predict' ? 'predict' : 'poll', q: clean(p.q, 120), opts: (Array.isArray(p.opts) ? p.opts : []).slice(0, 4).map((o) => clean(o, 40)).filter(Boolean), until: Math.round(num(p.until, 0, Date.now() + 3600e3, 0)), answer: Number.isInteger(p.answer) ? p.answer : -1, hiddenOnStage: p.hiddenOnStage === true } : null;
    if (s.poll && s.poll.opts.length < 2) s.poll = null;
  }
  if (Array.isArray(next.emotes)) s.emotes = next.emotes.slice(0, 30).map((e) => ({ name: String(e?.name || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20), asset: String(e?.asset || '').replace(/[^a-z0-9]/g, '').slice(0, 40) })).filter((e) => e.name.length >= 2 && e.asset);
  if ('focus' in next) s.focus = num(next.focus, 0, 1, 0.5); // where the speaker is, for the watch page's vertical crop
  if ('rec' in next) s.rec = next.rec && typeof next.rec === 'object' && next.rec.on ? { on: true, since: num(next.rec.since, 0, 9e15, Date.now()) } : null;
  if (next.ads && typeof next.ads === 'object') {
    const a = next.ads;
    s.ads = { on: !!a.on, items: (Array.isArray(a.items) ? a.items : []).map((x) => String(x || '').replace(/[^a-z0-9-]/g, '').slice(0, 40)).filter(Boolean).slice(0, 8),
      every: num(a.every, 4, 120, 12), pos: ['br', 'bl', 'tr', 'bottom'].includes(a.pos) ? a.pos : 'br' };
  }
  if (next.captions && typeof next.captions === 'object') {
    const c = next.captions;
    s.captions = { on: !!c.on, style: ['bar', 'plain', 'box'].includes(c.style) ? c.style : 'bar', size: num(c.size, 16, 48, 26), lang: String(c.lang || 'en-US').replace(/[^A-Za-z-]/g, '').slice(0, 12) || 'en-US' };
  }
  if (next.autoMute && typeof next.autoMute === 'object') {
    const am = next.autoMute;
    s.autoMute = { on: am.on !== false, sec: Math.round(num(am.sec, 10, 300, 30)), scope: am.scope === 'all' ? 'all' : 'guests' };
  }
  if ('scene' in next) s.scene = clean(next.scene, 60);
  if (Array.isArray(next.elements)) s.elements = next.elements.slice(0, 40).map(sanitizeElement).filter(Boolean);
  if ('bounties' in next) s.bounties = (Array.isArray(next.bounties) ? next.bounties : []).slice(-12).map((b) => ({ // viewer-funded challenges
    id: clean(b?.id, 40), name: clean(b?.name, 40), text: clean(b?.text, 120), amount: clean(b?.amount, 16),
    // 'pending' is a paid challenge waiting for the host to take it on; it never reaches the watch page.
    status: ['active', 'done', 'failed', 'pending'].includes(b?.status) ? b.status : 'active',
    ts: Math.round(num(b?.ts, 0, 9e15, Date.now())), endedAt: Math.round(num(b?.endedAt, 0, 9e15, 0)),
    goal: Math.round(num(b?.goal, 0, 1e6, 0) * 100) / 100, // 0 = no funding target
    raised: Math.round(num(b?.raised, 0, 1e6, 0) * 100) / 100,
    by: b?.by === 'host' ? 'host' : 'viewer',
  })).filter((b) => b.id && b.text);
  // How the bounty board looks on stage and on the watch page.
  if (next.bountyCfg && typeof next.bountyCfg === 'object') {
    const c = next.bountyCfg;
    s.bountyCfg = {
      title: clean(c.title, 24) || 'BOUNTIES',
      max: Math.round(num(c.max, 1, 5, 3)),
      accent: hex(c.accent, '#fbbf24'),
      showProgress: c.showProgress !== false,
      showWho: c.showWho !== false,
    };
  }
  // The super chat alert that plays on the stream: amount, name and message, for a few seconds.
  if ('scAlert' in next) s.scAlert = next.scAlert && typeof next.scAlert === 'object' ? { id: clean(next.scAlert.id, 40), name: clean(next.scAlert.name, 40), amount: Math.round(num(next.scAlert.amount, 0, 10000, 0) * 100) / 100, text: clean(next.scAlert.text, 200), voice: !!next.scAlert.voice, bounty: !!next.scAlert.bounty, ts: Math.round(num(next.scAlert.ts, 0, 9e15, 0)) } : null;
  if ('featured' in next) s.featured = next.featured && next.featured.text ? { id: clean(next.featured.id, 40), src: SOURCES.has(next.featured.src) ? next.featured.src : 'studio', name: clean(next.featured.name, 40), text: clean(next.featured.text, 300), color: hex(next.featured.color, ''), paid: clean(next.featured.paid, 16) } : null;
  if (next.mod && typeof next.mod === 'object') {
    const who = (x) => ({ src: SOURCES.has(x?.src) ? x.src : 'studio', user: clean(x?.user, 40).toLowerCase() });
    const now = Date.now();
    const am = next.mod.aiMod && typeof next.mod.aiMod === 'object' ? next.mod.aiMod : (s.mod?.aiMod || {});
    const seenMods = new Set();
    const moderators = (Array.isArray(next.mod.moderators) ? next.mod.moderators : (s.mod?.moderators || []))
      .map((x) => ({ ...who(x), name: clean(x?.name || x?.user, 40), since: Math.round(num(x?.since, 0, 9e15, now)) }))
      .filter((x) => {
        if (!x.user) return false;
        const k = `${x.src}:${x.user}`;
        if (seenMods.has(k)) return false;
        seenMods.add(k);
        return true;
      }).slice(0, 60);
    const pending = (Array.isArray(next.mod.pending) ? next.mod.pending : (s.mod?.pending || []))
      .map((x) => ({
        id: clean(x?.id, 40) || rid(4),
        ...who(x),
        name: clean(x?.name || x?.user, 40),
        reason: clean(x?.reason, 80),
        text: clean(x?.text, 200),
        ts: Math.round(num(x?.ts, 0, 9e15, now)),
        until: Math.round(num(x?.until, 0, now + 7 * 864e5, now + 300e3)),
      }))
      .filter((x) => x.user && x.reason)
      .slice(-40);
    s.mod = {
      hidden: (Array.isArray(next.mod.hidden) ? next.mod.hidden : []).map((x) => clean(x, 64)).filter(Boolean).slice(-300),
      blocked: (Array.isArray(next.mod.blocked) ? next.mod.blocked : []).map(who).filter((x) => x.user).slice(-300),
      timeouts: (Array.isArray(next.mod.timeouts) ? next.mod.timeouts : []).map((x) => ({ ...who(x), until: Math.round(num(x?.until, 0, now + 7 * 864e5, 0)) })).filter((x) => x.user && x.until > now).slice(-300),
      moderators,
      pending,
      aiMod: {
        on: !!am.on,
        timeoutSec: Math.round(num(am.timeoutSec, 60, 86400, 300)),
        spamMax: Math.round(num(am.spamMax, 2, 10, 4)),
        calmToxicity: am.calmToxicity !== false,
        blockLinks: !!am.blockLinks,
      },
    };
  }
  if (next.feeds && typeof next.feeds === 'object') s.feeds = { twitch: String(next.feeds.twitch || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 25) };
  if (Array.isArray(next.stage)) s.stage = [...new Set(next.stage.filter((id) => memberIds.has(id)))].slice(0, MAX);
  if ('banner' in next) s.banner = next.banner && next.banner.text ? { id: clean(next.banner.id, 40), text: clean(next.banner.text, 120), sub: clean(next.banner.sub, 120) } : null;
  if ('ticker' in next) s.ticker = clean(next.ticker, 200);
  if ('title' in next) s.title = clean(next.title, 60);
  if ('streamType' in next && ['live', 'shopping', 'gamer'].includes(next.streamType)) s.streamType = next.streamType;
  // Gamer shows: the live game HUD the stage draws, so the watch page's game strip can show the same.
  if ('gamerHud' in next) {
    const h = next.gamerHud;
    s.gamerHud = h && typeof h === 'object' ? {
      on: !!h.on,
      game: clean(h.game, 36), mode: clean(h.mode, 24), playing: clean(h.playing, 32),
      wins: Math.round(num(h.wins, 0, 9999, 0)), losses: Math.round(num(h.losses, 0, 9999, 0)),
      kills: Math.round(num(h.kills, 0, 99999, 0)), deaths: Math.round(num(h.deaths, 0, 99999, 0)),
      running: !!h.running, elapsedMs: Math.round(num(h.elapsedMs, 0, 24 * 3600000, 0)),
      ...(Array.isArray(h.squad) ? {
        squad: h.squad.slice(0, 6).map((m) => ({
          name: clean(m?.name, 28),
          role: clean(m?.role, 20) || 'Squad',
          status: ['live', 'ready', 'offline'].includes(m?.status) ? m.status : 'live',
        })).filter((m) => m.name),
      } : {}),
    } : null;
  }
  if (Array.isArray(next.hashtags)) {
    s.hashtags = [...new Set(next.hashtags.map((t) => clean(String(t || '').replace(/^#+/, '').replace(/[^a-zA-Z0-9_]/g, ''), 30)).filter(Boolean))].slice(0, 8).map((t) => '#' + t);
  }
  if (Array.isArray(next.notices)) {
    const httpsOnly = (u) => (/^https:\/\/[^\s<>"']{3,400}$/.test(String(u || '')) ? String(u) : '');
    s.notices = next.notices.slice(0, 8).map((n) => ({
      id: clean(n?.id, 24) || rid(4),
      kind: ['notice', 'sponsor', 'headline'].includes(n?.kind) ? n.kind : 'notice',
      title: clean(n?.title, 90),
      body: clean(n?.body, 360),
      imgAsset: String(n?.imgAsset || '').replace(/[^a-z0-9-]/g, '').slice(0, 40),
      linkLabel: clean(n?.linkLabel, 40),
      linkUrl: httpsOnly(n?.linkUrl),
      ts: num(n?.ts, 0, 9e15, Date.now()),
    })).filter((n) => n.title || n.body || n.imgAsset);
  }
  if ('whatNext' in next) {
    const wn = next.whatNext;
    s.whatNext = wn && typeof wn === 'object' && (wn.title || wn.when || wn.note)
      ? { title: clean(wn.title, 90), when: clean(wn.when, 60), note: clean(wn.note, 200) } : null;
  }
  if ('aiSpotlight' in next) {
    const sp = next.aiSpotlight;
    const httpsOnly = (u) => (/^https:\/\/[^\s<>"']{3,400}$/.test(String(u || '')) ? String(u) : '');
    s.aiSpotlight = sp && typeof sp === 'object' && sp.headline ? {
      headline: clean(sp.headline, 100),
      bullets: (Array.isArray(sp.bullets) ? sp.bullets : []).slice(0, 5).map((x) => clean(x, 140)).filter(Boolean),
      links: (Array.isArray(sp.links) ? sp.links : []).slice(0, 4).map((l) => ({ label: clean(l?.label, 40), url: httpsOnly(l?.url) })).filter((l) => l.url),
      updatedAt: num(sp.updatedAt, 0, 9e15, Date.now()),
    } : null;
  }
  if (next.brand && typeof next.brand === 'object') {
    const b = next.brand;
    if (/^#[0-9a-f]{6}$/i.test(b.color)) s.brand.color = b.color;
    if (['dusk', 'ember', 'forest', 'graphite', 'paper'].includes(b.bg)) s.brand.bg = b.bg;
    if ('logo' in b) s.brand.logo = clean(b.logo, 24);
    if ('watermark' in b) s.brand.watermark = !!b.watermark;
    if ('names' in b) s.brand.names = !!b.names;
    const pick = (k, list) => { if (k in b && list.includes(b[k])) s.brand[k] = b[k]; };
    pick('font', ['jakarta', 'onest', 'playfair', 'bebas', 'mono', 'serif']);
    pick('tag', ['solid', 'glass', 'minimal', 'outline']);
    pick('bannerStyle', ['classic', 'glass', 'bold', 'minimal']);
    pick('anim', ['slide', 'rise', 'fade', 'pop', 'wipe', 'zoom', 'type']);
    pick('animExit', ['match', 'slide', 'rise', 'fade', 'pop', 'wipe', 'zoom', 'type']);
    pick('animSpeed', ['fast', 'normal', 'slow']);
    pick('motion', ['cinematic', 'playful', 'esports', 'luxury']);
    pick('alertStyle', ['broadcast', 'glass', 'neon', 'minimal']);
    pick('pack', ['none', 'talk', 'shopping', 'gaming', 'church', 'education', 'podcast']);
    pick('frame', ['none', 'corners', 'border', 'vignette']);
    pick('logoPos', ['tl', 'tr', 'bl', 'br']);
    pick('panel', ['glass', 'solid']);
    if ('panelColor' in b) s.brand.panelColor = hex(b.panelColor, '#0f172a');
    const asset = (k) => { if (k in b) s.brand[k] = String(b[k] || '').replace(/[^a-z0-9-]/g, '').slice(0, 40); };
    asset('bgImage'); asset('overlay'); asset('logo');
    if ('dim' in b) s.brand.dim = num(b.dim, 0, 0.85, 0.25);
    if ('logoSize' in b) s.brand.logoSize = num(b.logoSize, 0.04, 0.35, 0.12);
    if ('overlayHidden' in b) s.brand.overlayHidden = !!b.overlayHidden;
    if ('overlayOpacity' in b) s.brand.overlayOpacity = num(b.overlayOpacity, 0.05, 1, 1);
    pick('overlayTpl', ['', 'studio-clean', 'esports-hud', 'minimal-glass', 'cinema-scope', 'live-shop', 'neon-edge']);
    if ('panelOpacity' in b) s.brand.panelOpacity = num(b.panelOpacity, 0.35, 1, 0.86);
    if ('panelRadius' in b) s.brand.panelRadius = Math.round(num(b.panelRadius, 4, 24, 14));
  }
  // Shoutout: a card for another creator (stage + watch page). Raid: at `at`, the watch page sends its viewers to
  // another show. Targets are https links only; a gather watch page may be given as a bare /w/<name> path.
  const showUrl = (u) => { const x = String(u || '').trim(); return /^\/w\/[a-z0-9-]{2,40}$/i.test(x) || /^https:\/\/[^\s<>"']{3,300}$/.test(x) ? x : ''; };
  if ('shoutout' in next) {
    const o = next.shoutout;
    s.shoutout = o && typeof o === 'object' && clean(o.name, 40) ? { name: clean(o.name, 40), url: showUrl(o.url), note: clean(o.note, 120), game: clean(o.game, 40), ts: Math.round(num(o.ts, 0, 9e15, Date.now())) } : null;
  }
  if ('raid' in next) {
    const r = next.raid, url = showUrl(r?.url);
    s.raid = r && typeof r === 'object' && url && clean(r.name, 40) ? { name: clean(r.name, 40), url, at: Math.round(num(r.at, Date.now(), Date.now() + 120e3, Date.now() + 15e3)) } : null;
  }
  if ('countdown' in next) {
    const c = next.countdown;
    const aiBg = c?.aiBg && typeof c.aiBg === 'object' ? {
      style: ['aurora', 'neon-grid', 'starfield', 'liquid', 'bokeh', 'esports'].includes(c.aiBg.style) ? c.aiBg.style : 'aurora',
      color: hex(c.aiBg.color, '#3b82f6'),
      color2: hex(c.aiBg.color2, '#8b5cf6'),
      speed: num(c.aiBg.speed, 0.3, 2.5, 1),
    } : null;
    s.countdown = c && typeof c === 'object' && c.on ? {
      on: true,
      mode: ['starting', 'intermission', 'brb', 'ending'].includes(c.mode) ? c.mode : 'starting',
      layout: ['split', 'center', 'cinema', 'esports'].includes(c.layout) ? c.layout : 'split',
      title: clean(c.title, 80) || 'Starting soon',
      subtitle: clean(c.subtitle, 120),
      totalSec: Math.round(num(c.totalSec, 5, 7200, 300)),
      target: Math.round(num(c.target, 0, 9e15, 0)),
      autoLive: !!c.autoLive,
      showChat: c.showChat !== false,
      showProgress: c.showProgress !== false,
      chime: c.chime !== false,
      dim: num(c.dim, 0, 0.88, 0.42),
      bgType: ['', 'video', 'ai'].includes(c.bgType) ? c.bgType : '',
      accent: /^#[0-9a-f]{6}$/i.test(c.accent || '') ? c.accent : '',
      aiBg,
    } : null;
  }
  if ('sponsors' in next && next.sponsors && typeof next.sponsors === 'object') {
    const sp = next.sponsors, httpsUrl = (u) => (/^https:\/\/[^\s<>"']{3,360}$/.test(String(u || '')) ? String(u) : '');
    const slots = (Array.isArray(sp.slots) ? sp.slots : []).slice(0, 12).map((x) => ({
      id: clean(x?.id, 24) || rid(4),
      brand: clean(x?.brand, 48),
      headline: clean(x?.headline, 90),
      script: clean(x?.script, 320),
      url: httpsUrl(x?.url),
      code: clean(x?.code, 24),
      everyMin: Math.round(num(x?.everyMin, 0, 120, 0)),
      impressions: Math.round(num(x?.impressions, 0, 999999, 0)),
      clicks: Math.round(num(x?.clicks, 0, 999999, 0)),
    })).filter((x) => x.brand || x.headline);
    s.sponsors = { slots, activeId: clean(sp.activeId, 24) };
  }
  if ('roles' in next && next.roles && typeof next.roles === 'object') {
    const out = {};
    for (const [mid, role] of Object.entries(next.roles)) {
      if (['host', 'producer', 'moderator', 'guest'].includes(role)) out[clean(mid, 24)] = role;
    }
    s.roles = out;
  }
  if ('purchaseAlert' in next) {
    const pa = next.purchaseAlert;
    s.purchaseAlert = pa && typeof pa === 'object' && pa.title ? { id: clean(pa.id, 32), buyer: clean(pa.buyer, 40) || 'A viewer', title: clean(pa.title, 80), price: clean(pa.price, 20), ts: Math.round(num(pa.ts, 0, 9e15, Date.now())) } : null;
  }
  if ('voiceOnAir' in next) {
    const va = next.voiceOnAir;
    s.voiceOnAir = va && typeof va === 'object' && va.name ? { id: clean(va.id, 32), name: clean(va.name, 40), amount: Math.round(num(va.amount, 0, 10000, 0) * 100) / 100, dur: Math.round(num(va.dur, 1, 30, 8)), ts: Math.round(num(va.ts, 0, 9e15, Date.now())) } : null;
  }
  if (next.chatOpts && typeof next.chatOpts === 'object') {
    s.chatOpts = {
      guestFiles: next.chatOpts.guestFiles !== false,
      defaultScope: next.chatOpts.defaultScope === 'guests' ? 'guests' : 'every',
    };
  }
  if ('rundown' in next && Array.isArray(next.rundown)) {
    let activeSeen = false;
    s.rundown = next.rundown.slice(0, 40).map((seg) => {
      const title = clean(seg?.title, 80);
      if (!title) return null;
      const isActive = !!seg?.active && !activeSeen;
      if (isActive) activeSeen = true;
      return {
        id: clean(seg?.id, 24) || rid(3),
        title,
        mins: Math.round(num(seg?.mins, 1, 180, 5)),
        notes: clean(seg?.notes, 200),
        done: !!seg?.done,
        active: isActive,
        startedAt: isActive ? Math.round(num(seg?.startedAt, 0, 9e15, Date.now())) : 0,
        sceneId: clean(seg?.sceneId, 48),
      };
    }).filter(Boolean);
  }
  if ('replay' in next) {
    const rp = next.replay;
    const httpsOrEmpty = (u) => {
      const raw = String(u || '').trim();
      return /^https:\/\/[^\s<>"']{3,400}$/.test(raw) ? raw : '';
    };
    s.replay = rp && typeof rp === 'object' && rp.published ? {
      published: true,
      title: clean(rp.title, 100) || clean(s.title, 100) || 'Show replay',
      durSec: Math.round(num(rp.durSec, 0, 86400, 0)),
      videoUrl: httpsOrEmpty(rp.videoUrl),
      summary: clean(rp.summary, 400),
      publishedAt: Math.round(num(rp.publishedAt, 0, 9e15, Date.now())),
      chapters: (Array.isArray(rp.chapters) ? rp.chapters : []).slice(0, 80).map((ch) => ({
        id: clean(ch?.id, 24) || rid(3),
        tSec: Math.round(num(ch?.tSec, 0, 86400, 0)),
        kind: ch?.kind === 'product' ? 'product' : 'scene',
        icon: clean(ch?.icon, 8) || (ch?.kind === 'product' ? '🛍️' : '🎬'),
        label: clean(ch?.label, 64) || 'Chapter',
        itemId: clean(ch?.itemId, 24),
        price: clean(ch?.price, 20),
      })),
    } : null;
  }
  if ('whisper' in next) {
    const wh = next.whisper;
    s.whisper = wh && typeof wh === 'object' && clean(wh.text, 160) ? {
      id: clean(wh.id, 24) || rid(3),
      from: clean(wh.from, 40) || 'Producer',
      text: clean(wh.text, 160),
      tone: ['info', 'warn', 'go'].includes(wh.tone) ? wh.tone : 'info',
      ts: Math.round(num(wh.ts, 0, 9e15, Date.now())),
    } : null;
  }
  if ('crewLog' in next && Array.isArray(next.crewLog)) {
    s.crewLog = next.crewLog.slice(-30).map((ev) => {
      const text = clean(ev?.text, 180);
      if (!text) return null;
      return {
        id: clean(ev?.id, 24) || rid(3),
        from: clean(ev?.from, 40) || 'Crew',
        text,
        tone: ['info', 'warn', 'go'].includes(ev?.tone) ? ev.tone : 'info',
        ts: Math.round(num(ev?.ts, 0, 9e15, Date.now())),
      };
    }).filter(Boolean);
  }
  if ('schedule' in next && Array.isArray(next.schedule)) {
    s.schedule = next.schedule.slice(0, 12).map((sh) => {
      const title = clean(sh?.title, 80);
      const startsAt = Math.round(num(sh?.startsAt, 0, 9e15, 0));
      if (!title || !startsAt) return null;
      return {
        id: clean(sh?.id, 24) || rid(3),
        title,
        startsAt,
        mins: Math.round(num(sh?.mins, 5, 480, 60)),
        desc: clean(sh?.desc, 160),
      };
    }).filter(Boolean).sort((a, b) => a.startsAt - b.startsAt);
  }
  if ('replays' in next && Array.isArray(next.replays)) {
    const httpsOrEmpty = (u) => {
      const raw = String(u || '').trim();
      return /^https:\/\/[^\s<>"']{3,400}$/.test(raw) ? raw : '';
    };
    s.replays = next.replays.slice(0, 12).map((rp) => {
      if (!rp || typeof rp !== 'object') return null;
      return {
        id: clean(rp.id, 24) || rid(3),
        published: true,
        title: clean(rp.title, 100) || 'Show replay',
        durSec: Math.round(num(rp.durSec, 0, 86400, 0)),
        videoUrl: httpsOrEmpty(rp.videoUrl),
        summary: clean(rp.summary, 400),
        publishedAt: Math.round(num(rp.publishedAt, 0, 9e15, Date.now())),
        chapters: (Array.isArray(rp.chapters) ? rp.chapters : []).slice(0, 80).map((ch) => ({
          id: clean(ch?.id, 24) || rid(3),
          tSec: Math.round(num(ch?.tSec, 0, 86400, 0)),
          kind: ch?.kind === 'product' ? 'product' : 'scene',
          icon: clean(ch?.icon, 8) || (ch?.kind === 'product' ? '🛍️' : '🎬'),
          label: clean(ch?.label, 64) || 'Chapter',
          itemId: clean(ch?.itemId, 24),
          price: clean(ch?.price, 20),
        })),
      };
    }).filter(Boolean);
  }
  return s;
}

async function loadMembers(code) {
  const [flat] = await store.pipe([['HGETALL', K(code).members]]);
  const map = new Map();
  for (let i = 0; i < (flat || []).length; i += 2) { const m = parse(flat[i + 1]); if (m) map.set(flat[i], m); }
  return map;
}
/** Push one message to many members' inboxes in a single round trip and fan out on WS/SSE realtime hub. */
async function deliver(code, members, msg, exceptId) {
  const k = K(code), body = JSON.stringify(msg), cmds = [];
  for (const m of members.values()) {
    if (m.id === exceptId) continue;
    cmds.push(['RPUSH', k.inbox(m.id, m.tok), body], ['EXPIRE', k.inbox(m.id, m.tok), TTL]);
  }
  await store.pipe(cmds);
  const t = String(msg?.type || '');
  if (t && t !== 'signal' && t !== 'vsignal') {
    let audience = 'all';
    let targetIds = null;
    if (['voicemail', 'lobby', 'wqueue', 'hotseat-earned', 'wreport', 'mute', 'hand-raised'].includes(t)) {
      audience = 'host';
      targetIds = [...members.values()].filter((m) => m.id !== exceptId).map((m) => m.id);
    } else if (t === 'chat' && msg?.msg?.scope !== 'every') {
      audience = 'studio';
    } else if (['peer-joined', 'peer-left', 'peer-meta', 'host', 'guest-brief', 'ai', 'recording'].includes(t)) {
      audience = 'studio';
    }
    realtime.publish(code, msg, { audience, targetIds });
  }
}
function touch(code) {
  const k = K(code);
  return [['EXPIRE', k.members, TTL], ['EXPIRE', k.host, TTL], ['EXPIRE', k.state, TTL], ['EXPIRE', k.chat, TTL], ['EXPIRE', `g:${code}:brief`, TTL], ['EXPIRE', k.owner, OWNER_TTL], ['EXPIRE', `g:${code}:shortInv`, OWNER_TTL]];
}

async function lobbyOf(code) {
  const [flat] = await store.pipe([['HGETALL', `g:${code}:lobby`]]);
  const out = [], now = Date.now();
  for (let i = 0; i < (flat || []).length; i += 2) {
    const e = parse(flat[i + 1]);
    if (e && e.status === 'waiting' && now - e.seen < 30_000) out.push({ id: e.id, name: e.name, note: e.note, callin: e.callin, ts: e.ts });
  }
  return out.sort((a, b) => a.ts - b.ts);
}

/** Remove a member, hand off hosting if needed, and tell everyone. `why`: 'left' | 'dropped' | 'removed'. */
async function removeMember(code, id, members, why = 'left') {
  const k = K(code);
  const gone = members.get(id);
  const [deleted] = await store.pipe([['HDEL', k.members, id]]);
  if (!deleted) return; // someone else already removed them
  members.delete(id);
  if (gone) await store.pipe([['DEL', k.inbox(id, gone.tok)]]);
  if (!members.size) { await store.pipe([['DEL', k.members, k.host, k.state, k.chat]]); return; }
  let [host, state] = await store.pipe([['GET', k.host], ['GET', k.state]]);
  state = parse(state) || defaultState(host);
  const hostLeft = !members.has(host);
  if (hostLeft) {
    host = [...members.values()].sort((a, b) => a.joinedAt - b.joinedAt)[0].id;
    // A host who leaves on purpose hands the studio over for good; one whose connection dropped gets it back on return.
    if (why === 'left' && gone) {
      const n = members.get(host);
      await store.pipe([['SET', k.owner, JSON.stringify(n.u ? { u: n.u } : { d: n.dev }), 'EX', OWNER_TTL]]);
    }
    // Nobody is streaming once the host is gone, so the watch page must stop saying "Live".
    if (state.live) state.live = null;
    if (state.rec) state.rec = null; // the recording ran in the host's browser
  }
  state.stage = state.stage.filter((x) => members.has(x));
  if (!state.stage.length) state.stage = [host];
  await store.pipe([['SET', k.host, host, 'EX', TTL], ['SET', k.state, JSON.stringify(state), 'EX', TTL]]);
  await deliver(code, members, { type: 'peer-left', id, host, state, why, hostLeft });
}
async function sweep(code, members) {
  const now = Date.now();
  for (const m of [...members.values()]) if (now - m.seen > STALE_MS) await removeMember(code, m.id, members, 'dropped');
}
function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
async function auth(body) {
  const code = cleanCode(body.studio);
  if (!code || !body.id || !body.tok) throw new HttpError(400, 'Missing studio credentials.');
  const members = await loadMembers(code);
  const me = members.get(String(body.id));
  if (!me || !safeEq(me.tok, body.tok)) {
    const [kicked] = await store.pipe([['GET', `g:${code}:kick:${String(body.id).replace(/[^a-z0-9]/g, '')}`]]);
    if (kicked) throw new HttpError(403, 'The host removed you from this studio.');
    throw new HttpError(410, 'You are no longer in this studio.');
  }
  return { code, members, me };
}

function issueWsToken({ studio, sub, role = 'viewer' }) {
  return realtime.signRealtimeToken({ studio, sub, role });
}

async function verifyStudioAuth(params = {}) {
  const wsTok = String(params.wsToken || params.token || '').trim();
  if (wsTok) {
    const verified = realtime.verifyRealtimeToken(wsTok, params.studio || '');
    if (verified) return verified;
  }
  const code = cleanCode(params.studio);
  if (code && params.id && params.tok) {
    const members = await loadMembers(code);
    const me = members.get(String(params.id));
    if (me && safeEq(me.tok, params.tok)) {
      const [host, stRaw] = await store.pipe([['GET', K(code).host], ['GET', K(code).state]]);
      const st = parse(stRaw) || {};
      const role = host === me.id ? 'host' : (st?.roles?.[me.id] === 'producer' ? 'producer' : 'guest');
      return { studio: code, sub: me.id, role };
    }
  }
  if (code && params.vid && params.vtok) {
    const vid = String(params.vid).replace(/[^a-f0-9]/g, '').slice(0, 16);
    const [raw] = vid ? await store.pipe([['HGET', `g:${code}:viewers`, vid]]) : [null];
    const v = parse(raw);
    if (v && safeEq(v.tok, params.vtok)) return { studio: code, sub: vid, role: 'viewer' };
  }
  if (params.acct) {
    try {
      const user = await authUser(String(params.acct));
      if (user) {
        // A signed-in account is only the host of a studio it owns. Any other account is just "signed in": it is not
        // bound to the studio it named, so it can never read or drive someone else's studio.
        const owner = code ? await ownerAccount(code) : null;
        if (owner?.id && owner.id === user.id) return { studio: code, sub: user.id, role: 'host' };
        return { studio: 'acct', sub: user.id, role: 'account' };
      }
    } catch {}
  }
  return null;
}

async function isHostOrProducer(code, meId, cachedState = null) {
  const k = K(code);
  const [host, stRaw] = await store.pipe([['GET', k.host], ...(cachedState ? [] : [['GET', k.state]])]);
  const st = cachedState || parse(stRaw) || {};
  const isHost = host === meId;
  const isProducer = st?.roles?.[meId] === 'producer';
  return { isHost, isProducer, canProduce: isHost || isProducer, host, state: st };
}

// ------------------------------------------------------------------ actions
const actions = {
  /** Health check. Open /api/studio?action=config in a browser to see it. Never returns secret values. */
  async config() {
    const out = { ok: true, storage: store.kind, envDetected: detected, vercel: !!process.env.VERCEL, iceServers: ICE.length, turn: !!process.env.TURN_URL, builtInTurn: !!(CF_TURN.id && CF_TURN.token), relay: relayOn(), requireAccount: requireAccount() };
    // A Google OAuth client ID is public by design (it is sent to every browser that signs in); never a secret.
    out.googleClientId = googleClientId();
    out.houseAI = require('./ai').houseInfo(); // provider + daily allowance only, never the key
    out.houseVoice = require('./ai').houseVoice(); // the same: which voice service, never its key
    out.houseImages = require('./ai').houseImages(); // built-in Google images: provider + daily count, never the key
    if (process.env.VERCEL && store.kind === 'memory') {
      out.ok = false;
      out.problem = NO_STORAGE;
      return out;
    }
    try {
      const t0 = Date.now();
      const [pong] = await store.pipe([['SET', 'g:health', String(t0), 'EX', 60], ['GET', 'g:health']]).then((r) => [r[1]]);
      out.redisRoundTripMs = Date.now() - t0;
      if (pong !== String(t0)) throw new Error('read-back mismatch');
    } catch (e) {
      out.ok = false;
      out.problem = 'Redis is configured but not answering: ' + e.message;
    }
    return out;
  },

  async join(body) {
    if (process.env.VERCEL && store.kind === 'memory') {
      throw new HttpError(503, NO_STORAGE);
    }
    const code = await resolveInviteCode(body.studio);
    if (!code) throw new HttpError(400, 'Studio codes use letters, numbers and dashes.');
    const k = K(code);
    const members = await loadMembers(code);
    await sweep(code, members);
    if (members.size >= MAX) throw new HttpError(409, `This studio is full (${MAX} people).`);

    if (await barred(code, cleanDev(body.dev))) throw new HttpError(403, 'The host removed you from this studio.');
    const dev = cleanDev(body.dev);
    let uid = '', user = null, acctInvalid = false;
    if (body.acct) {
      try { user = await authUser(body.acct); uid = user.id; }
      catch { acctInvalid = true; }
    }
    // New members begin as guests. A host can grant a joined collaborator
    // production access through the existing authenticated crew controls.
    const me = { id: rid(4), tok: rid(12), dev, u: uid, name: clean(body.name, 24) || 'Guest', mic: body.mic !== false, cam: body.cam !== false, sharing: false, hand: false, ready: !!body.ready, latencyMs: Math.max(0, Math.min(9999, Number(body.latencyMs) || 0)), avatar: '', offbg: '', joinedAt: Date.now(), seen: Date.now() };
    const [reserved, ownerRaw] = await store.pipe([['GET', `g:${code}:reserved`], ['GET', k.owner]]);
    const owner = parse(ownerRaw);
    // The host seat belongs to whoever scheduled the show, or whoever opened this studio (their account, or for an
    // anonymous studio their device). A reload or a dropped connection gives it straight back to them.
    const isOwner = reserved ? !!uid && uid === reserved : !!owner && (owner.u ? uid === owner.u : !!dev && dev === owner.d);
    // A locked studio, or anyone calling in, waits in the lobby until the host admits them.
    if (body.callin && !members.size) throw new HttpError(404, 'This studio isn’t live right now. Try again when the show starts.');
    // Guests (invite links, the Join box) never open a studio: they wait for the host instead of becoming one.
    if (!members.size && !reserved && !isOwner && body.intent === 'join') {
      throw new HttpError(404, 'The host hasn’t opened this studio yet. We’ll bring you in as soon as they do.');
    }
    // Starting a new studio needs an account (set ALLOW_ANON_STUDIOS=1 to allow anyone). Guests never do.
    if (!members.size && !reserved && !isOwner && requireAccount() && !uid) {
      throw new HttpError(401, acctInvalid ? 'Your session ended. Please sign in again to start a studio.' : 'Sign in to start a studio. Guests joining one don’t need an account.');
    }
    // The person who opens a fresh studio owns it; a reserved one (a scheduled show, or a signed-in host's Go Live)
    // belongs to the account that reserved it. Named watch links, the host card and the host photo all read this.
    // A new signed-in creator gets an immutable local creation receipt only
    // from the atomic memory-store claim or matching fresh stream reservation.
    // No legacy, anonymous, waiting-room or reconnected room is backfilled.
    let creationClaimed = false;
    const localMemory = store.kind === 'memory';
    if (body.intent === 'create' && uid && code.length >= 3 && localMemory && typeof store.claimVisitorCreation === 'function') {
      if (!reserved) {
        if (owner && !isOwner) throw new HttpError(409, 'This studio already has an owner. Join it instead.');
        if (!members.size && !owner) {
          creationClaimed = store.claimVisitorCreation({studio:code,ownerId:uid,member:me,state:defaultState(me.id)});
          if (!creationClaimed) throw new HttpError(409, 'This studio is no longer fresh. Join it instead.');
        }
      } else if (isOwner && !members.size && !owner && typeof store.claimReservedVisitorCreation === 'function') {
        creationClaimed = store.claimReservedVisitorCreation({studio:code,ownerId:uid,member:me,state:defaultState(me.id)});
        if (!creationClaimed) {
          // Legacy/prepared waiting rooms keep their old join flow, but a
          // competing owner creation must not replace a newly claimed host.
          const [currentHost] = await store.pipe([['GET',k.host]]);
          if (currentHost) throw new HttpError(409, 'This studio is already opening. Join it instead.');
          const currentMembers = await loadMembers(code);
          for (const [id,m] of currentMembers) members.set(id,m);
        }
      }
    }
    if (!creationClaimed && !members.size && !owner) {
      const ownerValue=reserved ? {u:reserved} : uid ? {u:uid} : {d:dev};
      if (localMemory) {
        // Recheck reservation and owner in one synchronous local claim;
        // a stale anonymous/legacy lookup cannot seize a new reservation.
        const owned=store.claimLegacyStudioOwner({studio:code,owner:ownerValue,expectedReserved:reserved});
        if(owned==='scope_changed'||(owned!=='claimed'&&!reserved))throw new HttpError(409,'This studio is already opening. Join it instead.');
      } else await store.pipe([['SET',k.owner,JSON.stringify(ownerValue),'EX',OWNER_TTL]]);
    }
    if(localMemory&&!reserved&&!creationClaimed&&!members.size&&owner&&!isOwner)throw new HttpError(409,'This studio already has an owner. Join it instead.');
    if (members.size && !isOwner) {
      const [st] = await store.pipe([['GET', k.state]]);
      const locked = !!parse(st)?.locked;
      if (locked || body.callin) {
        const pass = String(body.pass || '');
        const [entry] = pass ? await store.pipe([['HGET', `g:${code}:lobby`, pass.split('.')[0]]]) : [null];
        const e = parse(entry);
        if (!e || !['admitted', 'joined'].includes(e.status) || e.pass !== pass) throw new HttpError(423, locked ? 'This studio is locked. Ask the host to let you in.' : 'Waiting for the host to let you in.');
        // Keep the admission for a while so a dropped connection can come back without knocking again.
        e.status = 'joined';
        if (/^Raised hand/.test(e.note || '')) me.raised = e.id; // the host brings exactly this person on stage
        await store.pipe([['HSET', `g:${code}:lobby`, e.id, JSON.stringify(e)]]);
      }
    }
    let claimed;
    if (creationClaimed) claimed = 'OK';
    else if (reserved && !isOwner) claimed = null; // a scheduled studio waits for its owner to take the host seat
    else if (isOwner) { await store.pipe([['SET', k.host, me.id, 'EX', TTL]]); claimed = 'OK'; }
    else [claimed] = await store.pipe([['SET', k.host, me.id, 'NX', 'EX', TTL]]);
    let host = me.id, state;
    if (reserved && !isOwner) {
      const [h, st] = await store.pipe([['GET', k.host], ['GET', k.state]]);
      host = members.has(h) ? h : '';
      state = parse(st) || defaultState(host);
    } else if (isOwner) {
      const [st] = await store.pipe([['GET', k.state]]);
      state = parse(st) || defaultState(me.id);
      state.stage = [me.id, ...state.stage.filter((x) => members.has(x) && x !== me.id)];
    } else if (claimed) {
      state = defaultState(me.id);
    } else {
      let [h, st] = await store.pipe([['GET', k.host], ['GET', k.state]]);
      host = members.has(h) ? h : me.id;
      state = parse(st) || defaultState(host);
    }
    if (isOwner && members.size) await deliver(code, members, { type: 'host', host: me.id });
    if (host === me.id) {
      me.producer = false;
      if (state.roles?.[me.id] === 'producer') delete state.roles[me.id];
      if (!state.stage.includes(me.id)) state.stage = [me.id, ...state.stage.filter((x) => members.has(x) && state.roles?.[x] !== 'producer')];
    } else {
      me.producer = false;
    }
    let history;
    if (creationClaimed) {
      // The local atomic claim already installed membership, host and state.
      // Do not overwrite that state again after an await: if it retired, fail.
      const [currentHost, currentMember, currentState, currentHistory] = await store.pipe([
        ['GET', k.host], ['HGET', k.members, me.id], ['GET', k.state], ['LRANGE', k.chat, 0, -1],
      ]);
      if (currentHost !== me.id || parse(currentMember)?.tok !== me.tok || !currentState) throw new HttpError(409, 'This studio creation was retired.');
      state = parse(currentState);
      history = currentHistory;
    } else if (localMemory && reserved && !isOwner) {
      // A reserved waiting guest can join/chat, but must not overwrite a host
      // or room state claimed by the owner concurrently. No visitor receipt.
      const [, , currentHistory] = await store.pipe([
        ['HSET',k.members,me.id,JSON.stringify(me)],
        ['SET',k.state,JSON.stringify(defaultState('')),'NX','EX',TTL],
        ['LRANGE',k.chat,0,-1], ...touch(code),
      ]);
      const [currentHost,currentState]=await store.pipe([['GET',k.host],['GET',k.state]]);
      host=currentHost||'';state=parse(currentState)||defaultState(host);history=currentHistory;
    } else {
      const [, , , currentHistory] = await store.pipe([
        ['HSET', k.members, me.id, JSON.stringify(me)],
        ['SET', k.host, host, 'EX', TTL],
        ['SET', k.state, JSON.stringify(state), 'EX', TTL],
        ['LRANGE', k.chat, 0, -1],
        ...touch(code),
      ]);
      history = currentHistory;
    }
    await deliver(code, members, { type: 'peer-joined', peer: pub(me) });
    // A host with a watch-page name: point gather…/w/<name> at this studio, so their permanent link shows it.
    if (host === me.id && user?.handle) await store.pipe([['SET', `wh:${user.handle}`, code, 'EX', OWNER_TTL]]);
    const short = await shortLink(code);
    const [inviteShort, briefRaw] = await store.pipe([['GET', `g:${code}:shortInv`], ['GET', `g:${code}:brief`]]);
    const myRole = host === me.id ? 'host' : (state?.roles?.[me.id] === 'producer' ? 'producer' : 'guest');
    if (host === me.id) {
      db.upsertShow(code, { ownerId: uid || me.id, handle: user?.handle || '', title: state.title || '', streamType: state.streamType || 'live', status: state.live?.on ? 'live' : 'open' }).catch(() => {});
    }
    return {
      type: 'joined', id: me.id, tok: me.tok, wsToken: issueWsToken({ studio: code, sub: me.id, role: myRole }), studio: code, host, ...(me.producer ? { producer: true } : {}), state, short, inviteShort: inviteShort || '',
      brief: parse(briefRaw) || null,
      peers: [...members.values()].map(pub),
      history: (history || []).map((h) => parse(h)).filter(Boolean),
      iceServers: await iceServers(),
    };
  },

  /** Read (and clear) my inbox. `beat` also refreshes presence and sweeps out stale members. */
  async poll(body) {
    const code = cleanCode(body.studio);
    if (!code || !body.id || !body.tok) throw new HttpError(400, 'Missing studio credentials.');
    if (body.beat) {
      const { members, me } = await auth(body);
      me.seen = Date.now();
      await store.pipe([['HSET', K(code).members, me.id, JSON.stringify(me)], ...touch(code)]);
      await sweep(code, members);
    }
    const [msgs] = await store.pipe([['LPOP', K(code).inbox(String(body.id), String(body.tok)), 200]]);
    return { msgs: (Array.isArray(msgs) ? msgs : msgs ? [msgs] : []).map((m) => parse(m)).filter(Boolean) };
  },

  /** Apply a batch of outgoing messages: signal / chat / meta / state / recording. */
  async send(body) {
    const { code, members, me } = await auth(body);
    const k = K(code);
    const results = [];
    for (const op of (Array.isArray(body.ops) ? body.ops : []).slice(0, 100)) {
      switch (op.type) {
        case 'signal': {
          const to = members.get(String(op.to));
          if (to) await store.pipe([['RPUSH', k.inbox(to.id, to.tok), JSON.stringify({ type: 'signal', from: me.id, data: op.data })], ['EXPIRE', k.inbox(to.id, to.tok), TTL]]);
          break;
        }
        case 'chat': {
          const text = clean(op.text, 1000);
          const [host, stateRaw] = await store.pipe([['GET', k.host], ['GET', k.state]]);
          const st = parse(stateRaw) || {};
          const isHost = host === me.id;
          const isProducer = !isHost && st?.roles?.[me.id] === 'producer';
          const canEvery = isHost || isProducer;
          if (!canEvery) {
            const mod = st.mod || {}, user = String(me.name || '').toLowerCase(), now = Date.now();
            if ((mod.blocked || []).some((b) => b.user === user && (b.src === 'studio' || b.src === 'watch'))) {
              results.push({ type: 'error', message: 'The host has blocked you from chatting.' });
              break;
            }
            const t = (mod.timeouts || []).find((x) => x.user === user && x.until > now);
            if (t) {
              results.push({ type: 'error', message: `You’re timed out for ${Math.ceil((t.until - now) / 60000)} more minute(s).` });
              break;
            }
          }
          let file = null;
          if (op.file && typeof op.file === 'object') {
            if (!canEvery && st.chatOpts?.guestFiles === false) {
              results.push({ type: 'error', message: 'Host disabled guest file uploads in chat options.' });
              break;
            }
            const fid = String(op.file.id || '').replace(/[^a-z0-9]/gi, '').slice(0, 24);
            if (fid) {
              const [storedRaw] = await store.pipe([['GET', `g:${code}:cfile:${fid}`]]);
              const stored = parse(storedRaw);
              if (stored && stored.data) {
                file = { id: fid, name: clean(stored.name || op.file.name, 80) || 'file', mime: clean(stored.mime, 80), size: num(stored.size, 0, 2_500_000, 0) };
              }
            }
          }
          if (!text && !file) break;
          const scope = canEvery && op.scope === 'every' ? 'every' : 'guests';
          const msg = { id: rid(4), from: me.id, name: me.name, host: isHost, ...(isProducer ? { producer: true } : {}), scope, text, ...(file ? { file } : {}), ts: Date.now() };
          await store.pipe([['RPUSH', k.chat, JSON.stringify(msg)], ['LTRIM', k.chat, -200, -1]]);
          await deliver(code, members, { type: 'chat', msg });
          if (scope === 'every' && text) {
            const witem = { id: 'h-' + rid(5), src: 'watch', host: isHost, ...(isProducer ? { producer: true } : {}), name: me.name, text, ts: Date.now() };
            await store.pipe([['RPUSH', `g:${code}:wchat`, JSON.stringify(witem)], ['LTRIM', `g:${code}:wchat`, -200, -1], ['EXPIRE', `g:${code}:wchat`, TTL]]);
            realtime.publish(code, { type: 'feed', items: [witem] }, { audience: 'all' });
          }
          break;
        }
        case 'chatDel': {
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) { results.push({ type: 'error', message: 'Only the host or producer can delete messages.' }); break; }
          const id = String(op.id || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 48);
          if (!id) break;
          const [hist] = await store.pipe([['LRANGE', k.chat, 0, -1]]);
          const kept = (hist || []).filter((raw) => { const m = parse(raw); return m && m.id !== id; });
          const cmds = [['DEL', k.chat]];
          for (const raw of kept) cmds.push(['RPUSH', k.chat, raw]);
          if (kept.length) cmds.push(['EXPIRE', k.chat, TTL]);
          cmds.push(['HSET', `g:${code}:wdel`, id, '1'], ['EXPIRE', `g:${code}:wdel`, TTL]);
          await store.pipe(cmds);
          await deliver(code, members, { type: 'chat-del', id });
          break;
        }
        case 'guestBrief': {
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) { results.push({ type: 'error', message: 'Only the host or producer can edit the guest brief.' }); break; }
          const b = op.brief;
          if (!b || typeof b !== 'object') {
            await store.pipe([['DEL', `g:${code}:brief`]]);
            await deliver(code, members, { type: 'guest-brief', brief: null });
            results.push({ type: 'guest-brief', brief: null });
            break;
          }
          const httpsUrl = (u) => (/^(https:\/\/|http:\/\/localhost[:/])[^\s<>"']{3,400}$/.test(String(u || '')) ? String(u) : '');
          const rawFiles = Array.isArray(b.files) ? b.files.slice(0, 6) : [];
          const files = [];
          for (const rf of rawFiles) {
            const fid = String(rf?.id || '').replace(/[^a-z0-9]/gi, '').slice(0, 24);
            if (!fid) continue;
            const [storedRaw] = await store.pipe([['GET', `g:${code}:cfile:${fid}`]]);
            const stored = parse(storedRaw);
            if (stored && stored.data) files.push({ id: fid, name: clean(stored.name || rf.name, 80) || 'file', mime: clean(stored.mime, 80), size: num(stored.size, 0, 2_500_000, 0) });
          }
          const briefObj = {
            note: String(b.note ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 1000),
            links: (Array.isArray(b.links) ? b.links : []).slice(0, 8).map((l) => ({ label: clean(l?.label, 50) || 'Open link', url: httpsUrl(l?.url) })).filter((l) => l.url),
            files,
            updatedAt: Date.now(),
          };
          const hasAny = !!(briefObj.note || briefObj.links.length || briefObj.files.length);
          const saved = hasAny ? briefObj : null;
          if (saved) await store.pipe([['SET', `g:${code}:brief`, JSON.stringify(saved), 'EX', TTL]]);
          else await store.pipe([['DEL', `g:${code}:brief`]]);
          await deliver(code, members, { type: 'guest-brief', brief: saved });
          results.push({ type: 'guest-brief', brief: saved });
          break;
        }
        case 'like': {
          // One like per person per message. Likes on watch-page messages count on the watch page too.
          const id = String(op.id || '').replace(/[^a-z0-9-]/gi, '').slice(0, 24);
          if (!id) break;
          const [fresh] = await store.pipe([['SET', `g:${code}:wl:${id}:m-${me.id}`, '1', 'NX', 'EX', TTL]]);
          if (!fresh) break;
          const [n] = await store.pipe([['HINCRBY', `g:${code}:wlikes`, id, 1], ['EXPIRE', `g:${code}:wlikes`, TTL]]);
          await deliver(code, members, { type: 'like', id, n: Number(n) || 1, from: me.id });
          break;
        }
        case 'react': {
          const emoji = String(op.emoji || '').trim().slice(0, 8);
          if (!emoji) break;
          await deliver(code, members, { type: 'react', emoji, from: me.id, name: me.name }, me.id);
          break;
        }
        case 'meta': {
          const wasHand = !!me.hand;
          if ('mic' in op) me.mic = !!op.mic;
          if ('cam' in op) me.cam = !!op.cam;
          if ('sharing' in op) me.sharing = !!op.sharing;
          if ('hand' in op) me.hand = !!op.hand;
          if ('ready' in op) me.ready = !!op.ready;
          if ('latencyMs' in op) me.latencyMs = Math.max(0, Math.min(9999, Number(op.latencyMs) || 0));
          if ('name' in op) me.name = clean(op.name, 24) || me.name;
          if ('avatar' in op) me.avatar = String(op.avatar || '').replace(/[^a-z0-9]/g, '').slice(0, 40);
          if ('offbg' in op) me.offbg = String(op.offbg || '').replace(/[^a-z0-9]/g, '').slice(0, 40);
          me.seen = Date.now();
          await store.pipe([['HSET', k.members, me.id, JSON.stringify(me)]]);
          await deliver(code, members, { type: 'peer-meta', peer: pub(me) }, me.id);
          if (me.hand && !wasHand) {
            const [host] = await store.pipe([['GET', k.host]]);
            const hm = host && host !== me.id ? members.get(host) : null;
            if (hm) await deliver(code, new Map([[hm.id, hm]]), { type: 'hand-raised', id: me.id, name: me.name });
          }
          break;
        }
        case 'state': {
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) { results.push({ type: 'error', message: 'Only the host or producer can change the stage.' }); break; }
          const prevState = perm.state;
          const patchState = op.state || {};
          const incoming = perm.isHost ? patchState : { ...patchState, locked: prevState?.locked, roles: prevState?.roles };
          const state = sanitizeState(prevState || defaultState(perm.host), incoming, new Set(members.keys()));
          const metaChanged = [];
          const memberCmds = [];
          for (const m of members.values()) {
            const nextProd = m.id !== perm.host && state.roles?.[m.id] === 'producer';
            if (nextProd) state.stage = (state.stage || []).filter((x) => x !== m.id);
            if (!!m.producer !== nextProd) {
              m.producer = nextProd;
              memberCmds.push(['HSET', k.members, m.id, JSON.stringify(m)]);
              metaChanged.push(pub(m));
            }
          }
          await store.pipe([['SET', k.state, JSON.stringify(state), 'EX', TTL], ...memberCmds]);
          for (const pm of metaChanged) await deliver(code, members, { type: 'peer-meta', peer: pm });
          if (state.live?.on && !prevState?.live?.on) {
            await liveAlerts(code, state).catch((e) => console.error('[gather] live alerts', e.message));
            db.upsertShow(code, { title: state.title, streamType: state.streamType, status: 'live' }).catch(() => {});
          } else if (prevState?.live?.on && !state.live?.on) {
            db.upsertShow(code, { status: 'ended', endedAt: Date.now() }).catch(() => {});
          }
          await deliver(code, members, { type: 'state', state }, me.id);
          results.push({ type: 'state', state });
          break;
        }
        case 'ctrl': {
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) break;
          const p = op.payload && typeof op.payload === 'object' ? op.payload : {};
          const payload = {
            type: p.type === '3d' ? '3d' : clean(p.type, 24) || '3d',
            open: p.open !== false,
            itemId: clean(p.itemId || p.pinned, 24),
            preset: clean(p.preset, 24),
            finish: clean(p.finish, 24),
            camPreset: clean(p.camPreset, 16),
            exploded: !!p.exploded,
            autoSpin: p.autoSpin !== false,
            highlightPart: clean(p.highlightPart, 32),
            rotY: p.rotY != null ? num(p.rotY, -6.3, 6.3, 0) : undefined,
            zoom: p.zoom != null ? num(p.zoom, 0.5, 2.2, 1) : undefined,
            ts: Date.now(),
          };
          realtime.publish(code, { type: 'ctrl', payload }, { audience: 'all' });
          break;
        }
        case 'recording': await deliver(code, members, { type: 'recording', on: !!op.on, by: me.name }, me.id); break;
        case 'ai': {
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) break;
          const it = op.item || {};
          const item = { id: clean(it.id, 24), role: ['user', 'assistant', 'system'].includes(it.role) ? it.role : 'assistant',
            text: String(it.text ?? '').replace(/\u0000/g, '').slice(0, 8000), provider: AI_PROVIDERS.has(it.provider) ? it.provider : 'claude', done: !!it.done, error: !!it.error };
          if (item.id) await deliver(code, members, { type: 'ai', item }, me.id);
          break;
        }
        case 'mute': case 'kick': case 'admit': {
          const perm = await isHostOrProducer(code, me.id);
          if (op.type === 'kick' && !perm.isHost) { results.push({ type: 'error', message: 'Only the host can remove members.' }); break; }
          if (!perm.canProduce) { results.push({ type: 'error', message: 'Only the host or producer can do that.' }); break; }
          if (op.type === 'mute') {
            const t = members.get(String(op.id));
            if (t) await deliver(code, new Map([[t.id, t]]), { type: 'mute', by: me.name, ...(op.reason ? { reason: clean(op.reason, 24) } : {}) });
          } else if (op.type === 'kick') {
            const id = String(op.id || '').replace(/[^a-z0-9]/g, '');
            if (members.has(id) && id !== me.id) {
              const dev = members.get(id).dev;
              await store.pipe([['SET', `g:${code}:kick:${id}`, '1', 'EX', 3600], ...(dev ? [['SET', `g:${code}:ban:${dev}`, '1', 'EX', 43200]] : [])]);
              await removeMember(code, id, members, 'removed');
            }
          } else {
            const key = `g:${code}:lobby`;
            const [raw] = await store.pipe([['HGET', key, String(op.id || '')]]);
            const e = parse(raw);
            if (e) {
              e.status = op.accept ? 'admitted' : 'declined';
              if (op.accept) e.pass = `${e.id}.${rid(8)}`;
              await store.pipe([['HSET', key, e.id, JSON.stringify(e)], ['EXPIRE', key, 1800]]);
              await deliver(code, new Map([[me.id, me]]), { type: 'lobby', lobby: await lobbyOf(code) });
            }
          }
          break;
        }
        case 'wcap': { // a finished caption line, for watch-page viewers who turn CC on + 10-min AI catch-up log
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) break;
          const lineObj = { name: clean(op.name, 24), text: clean(op.text, 300), ts: Date.now() };
          const line = JSON.stringify(lineObj);
          await store.pipe([['RPUSH', `g:${code}:wcap`, line], ['LTRIM', `g:${code}:wcap`, -4, -1], ['EXPIRE', `g:${code}:wcap`, 600], ['RPUSH', `g:${code}:wcaplog`, line], ['LTRIM', `g:${code}:wcaplog`, -50, -1], ['EXPIRE', `g:${code}:wcaplog`, TTL]]);
          realtime.publish(code, { type: 'wcap', caption: lineObj }, { audience: 'all' });
          break;
        }
        case 'vmDel': case 'vmMark': { // voice questions
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) break;
          const it = await watch.hostVoice(code, op);
          results.push({ type: 'voicemail-update', id: op.id, item: it });
          break;
        }
        case 'auction': case 'giveaway': { // live auctions and giveaways (lib/watch.js)
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) { results.push({ type: 'error', message: 'Only the host or producer can run auctions and giveaways.' }); break; }
          const fn = op.type === 'auction' ? watch.hostAuction : watch.hostGiveaway;
          try { results.push({ type: op.type, [op.type]: await fn(code, { ...op, act: String(op.act || 'get') }, members) }); }
          catch (e) { if (!e.status) throw e; results.push({ type: 'error', message: e.message }); }
          break;
        }
        case 'pricegame': { // Price Is Live (lib/watch.js hostPriceGame)
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) { results.push({ type: 'error', message: 'Only the host or producer can run the price game.' }); break; }
          try { results.push({ type: 'pricegame', pricegame: await watch.hostPriceGame(code, { ...op, act: String(op.act || 'get') }, members) }); }
          catch (e) { if (!e.status) throw e; results.push({ type: 'error', message: e.message }); }
          break;
        }
        case 'drop': { // scheduled drops with a waitlist (lib/watch.js hostDrop)
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) { results.push({ type: 'error', message: 'Only the host or producer can run a drop.' }); break; }
          try { results.push({ type: 'drop', drop: await watch.hostDrop(code, { ...op, act: String(op.act || 'get') }, members) }); }
          catch (e) { if (!e.status) throw e; results.push({ type: 'error', message: e.message }); }
          break;
        }
        case 'groupbuy': { // group buys (lib/watch.js hostGroupBuy)
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) { results.push({ type: 'error', message: 'Only the host or producer can run a group buy.' }); break; }
          try { results.push({ type: 'groupbuy', groupbuy: await watch.hostGroupBuy(code, { ...op, act: String(op.act || 'get') }, members) }); }
          catch (e) { if (!e.status) throw e; results.push({ type: 'error', message: e.message }); }
          break;
        }
        case 'orders': { // the seller's durable order ledger (lib/watch.js hostOrders)
          const [host] = await store.pipe([['GET', k.host]]);
          if (host !== me.id) { results.push({ type: 'error', message: 'Only the host can see orders.' }); break; }
          results.push({ type: 'orders', ...(await watch.hostOrders(code, op)) });
          break;
        }
        case 'sales': { // the host's sales report (lib/watch.js hostSales)
          const [host] = await store.pipe([['GET', k.host]]);
          if (host !== me.id) { results.push({ type: 'error', message: 'Only the host can see sales.' }); break; }
          results.push({ type: 'sales', report: await watch.hostSales(code) });
          break;
        }
        case 'qop': { // the challenge queue: call, accept, settle, drop or clear
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) break;
          const kinds = ['qpick', 'qclear', 'qaccept', 'qresult', 'qdrop'];
          const type = kinds.includes(op.kind) ? op.kind : 'qpick';
          results.push({ type: 'queue', items: await watch.hostQueue(code, { ...op, type }) });
          break;
        }
        case 'qpick': case 'qdrop': case 'qclear': { // the "Play with me" queue
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) break;
          results.push({ type: 'queue', items: await watch.hostQueue(code, op) });
          break;
        }
        case 'superchat': case 'vsignal': {
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) break;
          if (op.type === 'vsignal') { await watch.hostVsignal(code, op); break; }
          const sc = await watch.hostSuperchat(code, op, members);
          if (sc) results.push({ type: 'superchat', item: sc });
          break;
        }
        case 'caption': {
          const text = clean(op.text, 300);
          if (text) await deliver(code, members, { type: 'caption', from: me.id, name: me.name, text, final: !!op.final }, me.id);
          break;
        }
        case 'feed': {
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) break;
          const items = (Array.isArray(op.items) ? op.items : []).slice(0, 30).map((m) => ({
            id: clean(m.id, 64), src: SOURCES.has(m.src) ? m.src : 'rumble', name: clean(m.name, 40) || 'viewer', color: hex(m.color, ''),
            text: clean(m.text, 500), ts: Math.round(num(m.ts, 0, 9e15, Date.now())), paid: clean(m.paid, 16),
          })).filter((m) => m.id && m.text);
          if (items.length) await deliver(code, members, { type: 'feed', items }, me.id);
          break;
        }
        case 'ctrlSnap': {
          const perm = await isHostOrProducer(code, me.id);
          if (!perm.canProduce) break;
          const rawSnap = op.snapshot && typeof op.snapshot === 'object' ? op.snapshot : null;
          if (!rawSnap) break;
          const compact = { ...rawSnap, studio: code, ts: Date.now() };
          if (Array.isArray(compact.peers)) {
            compact.peers = compact.peers.slice(0, 16).map((p) => ({
              id: clean(p.id, 32), name: clean(p.name, 40), isHost: !!p.isHost, me: !!p.me,
              onStage: !!p.onStage, mic: !!p.mic, cam: !!p.cam, level: Math.round(num(p.level, 0, 100, 0)),
              thumb: '',
            }));
          }
          const serialized = JSON.stringify(compact);
          if (serialized.length <= 65536) {
            await store.pipe([['SET', `g:${code}:ctrlSnap`, serialized, 'EX', 180]]);
            realtime.publish(code, { type: 'ctrlSnap', snapshot: compact }, { audience: 'studio' });
          }
          break;
        }
      }
    }
    return { results };
  },

  /** Fetch the latest Stream Controller snapshot for an authenticated remote device. */
  async remoteSnap(body) {
    const ctx = await verifyStudioAuth(body || {});
    if (!ctx || !['host', 'producer'].includes(ctx.role)) throw new HttpError(401, 'Remote controller authorization required.');
    const [raw] = await store.pipe([['GET', `g:${ctx.studio}:ctrlSnap`]]);
    return { ok: true, snapshot: parse(raw) || null };
  },

  /** Relay an authenticated Stream Controller command from a phone/iPad remote to the host studio. */
  async remoteCmd(body) {
    const ctx = await verifyStudioAuth(body || {});
    if (!ctx || !['host', 'producer'].includes(ctx.role)) throw new HttpError(401, 'Remote controller authorization required.');
    const ALLOWED_CTRL = new Set([
      'mic', 'cam', 'rec', 'live', 'captions', 'clip', 'scene', 'stage', 'mute',
      'banner', 'confirmSuper', 'dismissSuper', 'featureComment', 'aiAction', 'hello', 'ping',
    ]);
    const action = clean(body?.action, 32);
    if (!ALLOWED_CTRL.has(action)) throw new HttpError(400, 'Unsupported remote controller command.');
    const payload = body?.payload && typeof body.payload === 'object' ? body.payload : {};
    const members = await loadMembers(ctx.studio);
    const [hostId] = await store.pipe([['GET', K(ctx.studio).host]]);
    const hostMember = hostId ? members.get(hostId) : null;
    const msg = { type: 'ctrlCmd', action, payload, ts: Date.now() };
    if (hostMember) {
      await deliver(ctx.studio, new Map([[hostMember.id, hostMember]]), msg);
    } else {
      realtime.publish(ctx.studio, msg, { audience: 'studio' });
    }
    return { ok: true };
  },

  /** Store an uploaded image (logo, overlay) for this studio. Returns an id that stage elements reference. */
  async assetPut(body) {
    const { code } = await auth(body);
    const data = String(body.data || '');
    if (!/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(data)) throw new HttpError(400, 'Images must be PNG, JPEG, WebP or GIF.');
    if (data.length > 900_000) throw new HttpError(413, 'That image is too large. Try one under about 600 KB.');
    const id = rid(6);
    await store.pipe([['SET', `g:${code}:asset:${id}`, data, 'EX', TTL]]);
    return { id };
  },
  async assetGet(body) {
    const { code } = await auth(body);
    const id = String(body.asset || '').replace(/[^a-z0-9]/g, '').slice(0, 40);
    const [data] = await store.pipe([['GET', `g:${code}:asset:${id}`]]);
    if (!data) throw new HttpError(404, 'Image not found.');
    return { data };
  },

  /** Studio-only file upload for host & invited studio guests (never exposed on Watch Party). */
  async chatFilePut(body) {
    const { code, me } = await auth(body);
    const [host, stRaw] = await store.pipe([['GET', K(code).host], ['GET', K(code).state]]);
    const st = parse(stRaw) || {};
    if (host !== me.id && st.chatOpts?.guestFiles === false) {
      throw new HttpError(403, 'Host disabled guest file uploads in chat options.');
    }
    const data = String(body.data || '');
    const m = /^data:(image\/(?:png|jpeg|webp|gif)|application\/(?:pdf|json|zip|x-zip-compressed|octet-stream)|text\/(?:plain|csv|markdown)|audio\/(?:mpeg|wav|ogg|webm|mp4));base64,([A-Za-z0-9+/=]+)$/i.exec(data);
    if (!m) throw new HttpError(400, 'Supported files: PNG, JPEG, WebP, GIF, PDF, TXT, CSV, JSON, ZIP, or audio.');
    if (data.length > 2_900_000) throw new HttpError(413, 'File is too large. Keep uploads under 2 MB.');
    const mime = m[1].toLowerCase();
    const size = Math.floor((m[2].length * 3) / 4);
    const name = clean(body.name, 80) || 'file';
    const id = rid(6);
    const rec = { id, name, mime, size, data, by: me.id, ts: Date.now() };
    await store.pipe([['SET', `g:${code}:cfile:${id}`, JSON.stringify(rec), 'EX', TTL]]);
    return { id, name, mime, size };
  },
  async chatFileGet(body) {
    const { code } = await auth(body);
    const id = String(body.file || '').replace(/[^a-z0-9]/gi, '').slice(0, 24);
    if (!id) throw new HttpError(400, 'Missing file id.');
    const [raw] = await store.pipe([['GET', `g:${code}:cfile:${id}`]]);
    const rec = parse(raw);
    if (!rec || !rec.data) throw new HttpError(404, 'File expired or not found.');
    return { id: rec.id, name: rec.name, mime: rec.mime, size: rec.size, data: rec.data };
  },

  /** Read recent chat from the host's Rumble Live Stream API URL. */
  async rumble(body) {
    await auth(body);
    let u;
    try { u = new URL(String(body.url || '')); } catch { throw new HttpError(400, 'Paste the full Live Stream API URL from your Rumble account settings.'); }
    if (u.protocol !== 'https:' || !['rumble.com', 'www.rumble.com'].includes(u.hostname) || !u.pathname.startsWith('/-livestream-api/')) {
      throw new HttpError(400, 'That is not a Rumble Live Stream API URL. Copy it from Rumble → Account → Live Stream API.');
    }
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
    let data;
    try {
      const r = await fetch(u, { signal: ctl.signal, headers: { Accept: 'application/json' } });
      if (!r.ok) throw new HttpError(502, `Rumble answered ${r.status}. Check that the API URL is still valid.`);
      data = await r.json();
    } catch (e) { if (e.status) throw e; throw new HttpError(502, 'Could not reach Rumble. Try again in a moment.'); }
    finally { clearTimeout(t); }
    const live = (Array.isArray(data?.livestreams) ? data.livestreams : []).find((l) => l?.is_live) || (data?.livestreams || [])[0];
    const chat = live?.chat || {};
    const norm = (m, paid) => ({
      id: 'r-' + crypto.createHash('sha1').update(`${m.username}|${m.created_on}|${m.text}`).digest('hex').slice(0, 16),
      src: 'rumble', name: clean(m.username, 40) || 'viewer', text: clean(m.text, 500), ts: Date.parse(m.created_on) || Date.now(),
      paid: paid && m.amount_dollars ? `$${Number(m.amount_dollars).toFixed(2)}` : '',
    });
    const msgs = [...(chat.recent_messages || []).map((m) => norm(m, false)), ...(chat.recent_rants || []).map((m) => norm(m, true))]
      .filter((m) => m.text).sort((a, b) => a.ts - b.ts);
    const watching = Number(live?.watching_now);
    return { live: !!live?.is_live, title: clean(live?.title, 120), msgs, viewers: Number.isFinite(watching) ? watching : null };
  },

  /** Someone asks to come in (call-in line, or a locked studio). */
  async knock(body) {
    const code = await resolveInviteCode(body.studio);
    if (!code) throw new HttpError(400, 'Missing studio code.');
    const members = await loadMembers(code);
    if (!members.size) throw new HttpError(404, 'This studio isn’t live right now. Try again when the show starts.');
    if (members.size >= MAX) throw new HttpError(409, `This studio is full (${MAX} people).`);
    if (await barred(code, cleanDev(body.dev))) throw new HttpError(403, 'The host removed you from this studio.');
    const key = `g:${code}:lobby`;
    // Knocking needs only the public code, so cap it: one knock per device every 10 s, and at most 20 waiting.
    const dev = cleanDev(body.dev);
    if (dev) { const [fresh] = await store.pipe([['SET', `g:${code}:knk:${dev}`, '1', 'NX', 'EX', 10]]); if (!fresh) throw new HttpError(429, 'You just knocked. Give the host a moment.'); }
    if ((await lobbyOf(code)).length >= 20) throw new HttpError(429, 'The waiting room is full. Try again in a few minutes.');
    const e = { id: rid(4), tok: rid(12), name: clean(body.name, 24) || 'Caller', note: clean(body.note, 80), ts: Date.now(), seen: Date.now(), status: 'waiting', callin: !!body.callin };
    await store.pipe([['HSET', key, e.id, JSON.stringify(e)], ['EXPIRE', key, 1800]]);
    const [host] = await store.pipe([['GET', K(code).host]]);
    const h = members.get(host);
    if (h) await deliver(code, new Map([[h.id, h]]), { type: 'knock', who: { id: e.id, name: e.name, note: e.note, callin: e.callin }, lobby: await lobbyOf(code) });
    return { id: e.id, tok: e.tok };
  },
  async knockPoll(body) {
    const code = await resolveInviteCode(body.studio), key = `g:${code}:lobby`;
    const [raw] = await store.pipe([['HGET', key, String(body.id || '')]]);
    const e = parse(raw);
    if (!e || !safeEq(e.tok, body.tok)) throw new HttpError(404, 'Your place in the waiting room expired. Knock again.');
    e.seen = Date.now();
    await store.pipe([['HSET', key, e.id, JSON.stringify(e)]]);
    return { status: e.status, pass: e.status === 'admitted' ? e.pass : undefined };
  },
  async knockCancel(body) {
    const code = await resolveInviteCode(body.studio), key = `g:${code}:lobby`;
    const [raw] = await store.pipe([['HGET', key, String(body.id || '')]]);
    const e = parse(raw);
    if (e && safeEq(e.tok, body.tok)) await store.pipe([['HDEL', key, e.id]]);
    return { ok: true };
  },
  /** Public: what the watch page needs while a studio exists (title, live state, watch links). No credentials. */
  async watch(body) {
    const code = await resolveInviteCode(body.studio);
    if (!code) throw new HttpError(400, 'That watch link is missing its studio code.');
    const [raw] = await store.pipe([['GET', K(code).state]]);
    if (!raw) return { found: false };
    let st = {}; try { st = JSON.parse(raw); } catch {}
    return { found: true, title: clean(st.title, 100), live: st.live || null, color: /^#[0-9a-f]{6}$/i.test(st.brand?.color || '') ? st.brand.color : null, streamType: st.streamType || 'live' };
  },

  /** A signed address for the go-live relay. Host only. */
  async relay(body) {
    const { code, me } = await auth(body);
    const [host] = await store.pipe([['GET', K(code).host]]);
    if (host !== me.id) throw new HttpError(403, 'Only the host can go live.');
    if (!relayOn()) throw new HttpError(501, 'Going live isn’t set up on this server yet (RELAY_URL and RELAY_SECRET).');
    // Built in: a same-site path; the browser turns it into wss://<this site>/relay/live.
    return { url: (RELAY.builtIn ? '/relay' : RELAY.url.replace(/^http/i, 'ws')) + '/live?t=' + relayToken(code, body.lane) };
  },
  /** Host only: nudge the relay awake when the Go live dialog opens (a free Render service sleeps after 15 min). */
  async relayWake(body) {
    const { code, me } = await auth(body);
    const [host] = await store.pipe([['GET', K(code).host]]);
    if (host !== me.id || !relayOn()) return { ok: false };
    if (RELAY.builtIn) return { ok: true, awake: true }; // it's this server: already awake
    try { const r = await fetch(RELAY.url + '/health', { signal: AbortSignal.timeout(8000) }); return { ok: r.ok, awake: r.ok }; }
    catch { return { ok: true, awake: false }; } // still waking: the request itself starts it
  },

  async lobbyList(body) {
    const { code, members, me } = await auth(body);
    const [host] = await store.pipe([['GET', K(code).host]]);
    if (host !== me.id) throw new HttpError(403, 'Only the host sees the waiting room.');
    void members;
    return { lobby: await lobbyOf(code) };
  },

  async leave(body) {
    const { code, members, me } = await auth(body);
    // Only the Leave button means "hand the studio over"; a closed or reloading tab (the pagehide beacon) keeps it.
    await removeMember(code, me.id, members, body.why === 'left' ? 'left' : 'dropped');
    return { ok: true };
  },
};

/** Entry point shared by server.js and api/studio.js. */
// The watch page's actions (lib/watch.js). wrtcJoin also hands out ICE servers so viewers behind NAT connect.
const watch = require('./watch')({ store, K, clean, parse, deliver, loadMembers, HttpError, cleanCode, rid, num, issueWsToken: (...a) => issueWsToken(...a), realtime, db });
// Every studio also gets a short watch link (/w/k7m2x) so the address is easy to read out and type. It shares the
// name space with watch-page names, so neither can take the other's.
const SHORT_ABC = 'abcdefghjkmnpqrstuvwxyz23456789';
async function shortLink(code) {
  const [have] = await store.pipe([['GET', `g:${code}:short`]]);
  if (have) { await store.pipe([['EXPIRE', `wh:${have}`, OWNER_TTL], ['EXPIRE', `g:${code}:short`, OWNER_TTL]]); return have; }
  for (let i = 0; i < 6; i++) {
    const s = Array.from(require('node:crypto').randomBytes(5), (b) => SHORT_ABC[b % SHORT_ABC.length]).join('');
    const [taken] = await store.pipe([['GET', `acct:h:${s}`]]);
    if (taken) continue;
    const [ok] = await store.pipe([['SET', `wh:${s}`, code, 'NX', 'EX', OWNER_TTL]]);
    if (ok) { await store.pipe([['SET', `g:${code}:short`, s, 'EX', OWNER_TTL]]); return s; }
  }
  return '';
}

async function resolveInviteCode(raw) {
  const code = cleanCode(raw);
  if (!code || code.startsWith('gather-')) return code;
  const [mapped] = await store.pipe([['GET', `si:${code}`]]);
  return mapped ? cleanCode(mapped) : code;
}

async function shortInviteLink(code, rotate = false) {
  const [have] = await store.pipe([['GET', `g:${code}:shortInv`]]);
  if (have && !rotate) {
    await store.pipe([['EXPIRE', `si:${have}`, OWNER_TTL], ['EXPIRE', `g:${code}:shortInv`, OWNER_TTL]]);
    return have;
  }
  for (let i = 0; i < 8; i++) {
    const s = Array.from(crypto.randomBytes(5), (b) => SHORT_ABC[b % SHORT_ABC.length]).join('');
    const [takenHandle, takenWatch] = await store.pipe([['GET', `acct:h:${s}`], ['GET', `wh:${s}`]]);
    if (takenHandle || takenWatch) continue;
    const [ok] = await store.pipe([['SET', `si:${s}`, code, 'NX', 'EX', OWNER_TTL]]);
    if (ok) {
      const cmds = [['SET', `g:${code}:shortInv`, s, 'EX', OWNER_TTL]];
      if (have && have !== s) cmds.push(['DEL', `si:${have}`]);
      await store.pipe(cmds);
      return s;
    }
  }
  return '';
}

// A watch link is either a studio code (gather-…) or a person's permanent watch-page name (/w/maya), which points
// at whatever studio they host right now (set when they open it; see join).
async function viaHandle(body) {
  const s = cleanCode(body.studio);
  if (!s || s.startsWith('gather-')) return { body, handle: '' };
  const [code] = await store.pipe([['GET', `wh:${s}`]]);
  return { body: { ...body, studio: code || '' }, handle: s };
}
/** The account that owns a studio (if it was started signed in). */
async function ownerAccount(code) {
  if (!code) return null;
  const [raw] = await store.pipe([['GET', `g:${code}:owner`]]);
  const owner = parse(raw);
  if (!owner?.u) return null;
  const [ua] = await store.pipe([['GET', `acct:u:${owner.u}`]]);
  return parse(ua);
}
// ---------------------------------------------------------------- live alerts by email
// Viewers subscribe on a streamer's watch page; one confirmation email proves the address is theirs; then each time
// the streamer goes live, every subscriber gets one email (at most one per half hour), with a one-click unsubscribe.
const { sendMail, sendBatch, mailReady, layout, esc: escMail } = require('./mail');
const EMAIL_RE = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[a-z]{2,24}$/i;
function siteOrigin(body) {
  const { mailOrigin } = require('./accounts');
  const o = mailOrigin();
  if (o) return o;
  // Local development only: the page tells us where it is.
  if (!process.env.VERCEL && /^http:\/\/(localhost|127\.0\.0\.1)(:\d{2,5})?$/.test(String(body.origin || ''))) return body.origin;
  return '';
}
async function streamerOf(b) {
  const { body, handle } = await viaHandle(b);
  let uid = '';
  if (handle) [uid] = await store.pipe([['GET', `acct:h:${handle}`]]);
  if (!uid && body.studio) uid = (await ownerAccount(body.studio))?.id || '';
  if (!uid) return null;
  const [raw] = await store.pipe([['GET', `acct:u:${uid}`]]);
  const a = parse(raw);
  return a ? { ...a, page: a.handle || handle || body.studio } : null;
}
async function liveAlerts(code, state) {
  const acct = await ownerAccount(code), origin = siteOrigin({});
  if (!acct || !mailReady || !origin) return;
  const [first] = await store.pipe([['SET', `subalert:${acct.id}`, '1', 'NX', 'EX', 1800]]);
  if (!first) return;
  const [flat] = await store.pipe([['HGETALL', `subs:u:${acct.id}`]]);
  const list = []; for (let i = 0; i + 1 < (flat || []).length; i += 2) list.push([flat[i], flat[i + 1]]);
  if (!list.length) return;
  const page = `${origin}/w/${acct.handle || code}`, title = state.title || `${acct.name}’s show`;
  await sendBatch(list.map(([to, t]) => {
    const off = `${page}?unsub=${t}`;
    return {
      to, subject: `🔴 ${acct.name} is live: ${title}`,
      html: layout({ heading: `${escMail(acct.name)} is live now`, lines: [`<b>${escMail(title)}</b>`, 'Come watch, chat and say hi while it’s on.'], button: { href: page, label: 'Watch live' }, foot: `You get this because you subscribed to ${escMail(acct.name)} on gather. <a href="${escMail(off)}" style="color:#7685a6">Unsubscribe</a>` }),
      text: `${acct.name} is live now: ${title}\nWatch: ${page}\n\nUnsubscribe: ${off}`,
      headers: { 'List-Unsubscribe': `<${off}>` },
    };
  }));
}

/** Name, handle and whether there's a photo: what the watch page shows under the video. */
async function hostCard(code) {
  const [hostId] = await store.pipe([['GET', K(code).host]]);
  const [mraw] = hostId ? await store.pipe([['HGET', K(code).members, hostId]]) : [null];
  const acct = await ownerAccount(code);
  const [subs] = acct ? await store.pipe([['HLEN', `subs:u:${acct.id}`]]) : [0];
  return { name: acct?.name || parse(mraw)?.name || '', handle: acct?.handle || '', photo: !!acct?.avatar, alerts: !!acct, subs: Number(subs) || 0 };
}
const viewerAct = (fn) => async (b) => { const { body } = await viaHandle(b); if (!body.studio) throw new HttpError(404, 'This show isn’t live right now.'); return fn(body); };
Object.assign(actions, {
  /** Subscribe to a streamer's live alerts: sends one confirmation email. */
  async wsub(b) {
    const email = String(b.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a real email address.');
    const acct = await streamerOf(b);
    if (!acct) throw new HttpError(404, 'This streamer can’t take subscribers yet.');
    const [have] = await store.pipe([['HGET', `subs:u:${acct.id}`, email]]);
    if (have) return { ok: true, already: true };
    const origin = siteOrigin(b);
    if (!mailReady || !origin) throw new HttpError(503, 'Email alerts aren’t switched on for this site yet.');
    const [fresh] = await store.pipe([['SET', `subask:${acct.id}:${email}`, '1', 'NX', 'EX', 600]]);
    if (!fresh) return { ok: true, sent: true }; // asked a moment ago: don't send another
    const hr = `subask:n:${acct.id}:${Math.floor(Date.now() / 3600000)}`;
    const [n] = await store.pipe([['INCR', hr], ['EXPIRE', hr, 3700]]);
    if (Number(n) > 300) throw new HttpError(429, 'Too many sign-ups this hour. Try again later.');
    const t = rid(16);
    await store.pipe([['SET', `subconf:${t}`, JSON.stringify({ u: acct.id, e: email }), 'EX', 7 * 86400]]);
    const link = `${origin}/w/${encodeURIComponent(acct.page)}?subok=${t}`;
    await sendMail({ to: email, subject: `Confirm: get an email when ${acct.name} goes live`,
      html: layout({ heading: `Get an email when ${escMail(acct.name)} goes live`, lines: ['Tap the button to confirm. If you didn’t ask for this, ignore this email and nothing happens.'], button: { href: link, label: 'Yes, alert me' } }),
      text: `Confirm live alerts for ${acct.name}: ${link}` });
    return { ok: true, sent: true };
  },
  /** The link in the confirmation email. */
  async wsubok(b) {
    const t = String(b.t || '').replace(/[^a-f0-9]/g, '').slice(0, 64);
    const [raw] = t ? await store.pipe([['GET', `subconf:${t}`]]) : [null];
    const c = parse(raw);
    if (!c) throw new HttpError(410, 'That confirmation link has expired. Subscribe again from the page.');
    const [ua] = await store.pipe([['GET', `acct:u:${c.u}`]]);
    const a = parse(ua);
    const [cur] = await store.pipe([['HGET', `subs:u:${c.u}`, c.e]]);
    const keep = cur || rid(16);
    await store.pipe([['HSET', `subs:u:${c.u}`, c.e, keep], ['SET', `subtok:${keep}`, JSON.stringify({ u: c.u, e: c.e })], ['DEL', `subconf:${t}`]]);
    return { ok: true, name: a?.name || '', handle: a?.handle || '', t: keep };
  },
  /** One-click unsubscribe (the link in every alert, and the button on the page). */
  async wunsub(b) {
    const t = String(b.t || '').replace(/[^a-f0-9]/g, '').slice(0, 64);
    const [raw] = t ? await store.pipe([['GET', `subtok:${t}`]]) : [null];
    const c = parse(raw);
    if (!c) return { ok: true, gone: true };
    const [ua] = await store.pipe([['GET', `acct:u:${c.u}`]]);
    await store.pipe([['HDEL', `subs:u:${c.u}`, c.e], ['DEL', `subtok:${t}`]]);
    return { ok: true, name: parse(ua)?.name || '' };
  },
  async wfeed(b) {
    const { body, handle } = await viaHandle(b);
    if (handle && !body.studio) {
      // A named page with nothing live: show who it belongs to, so the link still makes sense between shows.
      const [uid] = await store.pipe([['GET', `acct:h:${handle}`]]);
      if (!uid) return { found: false, handle, unclaimed: true, at: Date.now() };
      const [raw, subs] = await store.pipe([['GET', `acct:u:${uid}`], ['HLEN', `subs:u:${uid}`]]);
      const a = parse(raw);
      // Their next scheduled show, for the countdown between shows.
      const [ids] = await store.pipe([['LRANGE', `str:list:${uid}`, -20, -1]]);
      const rows = ids?.length ? await store.pipe(ids.map((id) => ['GET', `str:${id}`])) : [];
      const soon = rows.map((r) => parse(r)).filter((x) => x && x.status !== 'cancelled' && x.when > Date.now() - 30 * 60e3).sort((x, y) => x.when - y.when)[0];
      return { found: false, handle, offline: true, ...(soon ? { next: { title: clean(soon.title, 100), when: soon.when } } : {}), name: a?.name || handle, host: { name: a?.name || handle, handle, photo: !!a?.avatar, alerts: !!a, subs: Number(subs) || 0 }, at: Date.now() };
    }
    const r = await watch.wfeed(body);
    const [short] = r.found ? await store.pipe([['GET', `g:${body.studio}:short`]]) : [null];
    if (r.found) r.host = await hostCard(body.studio);
    return { ...r, ...(short ? { short } : {}), ...(handle ? { handle, code: body.studio } : {}) };
  },
  /** The host's photo, fetched once by the watch page (kept out of the polled feed). */
  async havatar(b) {
    const { body } = await viaHandle(b);
    const acct = await ownerAccount(body.studio);
    return { avatar: acct?.avatar || '' };
  },
  /** Public: brand logo, overlay, or notice image published on the watch page. */
  async wasset(b) {
    const { body } = await viaHandle(b);
    if (!body.studio) throw new HttpError(404, 'Not found.');
    const id = String(b.asset || '').replace(/[^a-z0-9-]/g, '').slice(0, 40);
    if (!id) throw new HttpError(404, 'Missing asset id.');
    const [raw] = await store.pipe([['GET', K(body.studio).state]]);
    const st = parse(raw);
    if (!st) throw new HttpError(404, 'Show not found.');
    const allowed = new Set([st.brand?.logo, st.brand?.overlay, ...(st.ads?.items || []), ...((st.notices || []).map((n) => n.imgAsset))].filter(Boolean));
    if (!allowed.has(id)) throw new HttpError(404, 'No such asset.');
    const [data] = await store.pipe([['GET', `g:${body.studio}:asset:${id}`]]);
    if (!data) throw new HttpError(404, 'Asset missing.');
    return { data };
  },
  whello: viewerAct(watch.whello), wping: viewerAct(watch.wping), wsend: viewerAct(watch.wsend), wemote: viewerAct(watch.wemote),
  wcheckout: viewerAct(watch.wcheckout), wcheckdone: viewerAct(watch.wcheckdone), wscvoice: viewerAct(watch.wscvoice),
  wsam: viewerAct(watch.wsam), wshopbuy: viewerAct(watch.wshopbuy), wcartbuy: viewerAct(watch.wcartbuy), wrsvp: viewerAct(watch.wrsvp), wxp: viewerAct(watch.wxp), wspend: viewerAct(watch.wspend), wshopdone: viewerAct(watch.wshopdone), wbid: viewerAct(watch.wbid), wbuynow: viewerAct(watch.wbuynow), wgroupjoin: viewerAct(watch.wgroupjoin), wgroupdone: viewerAct(watch.wgroupdone), wdropbuy: viewerAct(watch.wdropbuy), wdropwait: viewerAct(watch.wdropwait), wguess: viewerAct(watch.wguess), wprize: viewerAct(watch.wprize), wenter: viewerAct(watch.wenter), wauctionpay: viewerAct(watch.wauctionpay),
  wpredict: viewerAct(watch.wpredict), wcatchup: viewerAct(watch.wcatchup),
  wroomCreate: viewerAct(watch.wroomCreate), wroomJoin: viewerAct(watch.wroomJoin), wroomSend: viewerAct(watch.wroomSend), wroomPoll: viewerAct(watch.wroomPoll),
  wsponsorClick: viewerAct(watch.wsponsorClick), whotseat: viewerAct(watch.whotseat),
  /** Host: a pending super chat's voice message. */
  async scVoice(body) {
    const { code, me } = await auth(body);
    const [host] = await store.pipe([['GET', K(code).host]]);
    if (host !== me.id) throw new HttpError(403, 'Only the host hears super chat voice messages.');
    const data = await watch.hostScVoice(code, body.sc);
    if (!data) throw new HttpError(404, 'That voice message expired.');
    return { data };
  },
  /** Host: on-site card payments (Stripe Connect). op: status | connect | disconnect. */
  async payCard(body) {
    const { code, me } = await auth(body);
    const [host] = await store.pipe([['GET', K(code).host]]);
    if (host !== me.id) throw new HttpError(403, 'Only the host sets up payments.');
    if (body.op === 'disconnect') return watch.hostPayDisconnect(code);
    if (body.op === 'connect') {
      let origin = '';
      try {
        const u = new URL(String(body.origin || process.env.APP_URL || '').trim());
        if (u.protocol === 'https:' || u.protocol === 'http:') origin = u.origin;
      } catch {}
      if (!origin) throw new HttpError(400, 'Missing page address.');
      const q = `studio=${encodeURIComponent(code)}`;
      return watch.hostPayConnect(code, {
        returnUrl: `${origin}/stripe-done.html?${q}`,
        refreshUrl: `${origin}/stripe-done.html?${q}&retry=1`,
      });
    }
    return watch.hostPayStatus(code);
  },
  wrtcJoin: viewerAct((b) => watch.wrtcJoin(b, iceServers)), wrtcSignal: viewerAct(watch.wrtcSignal), wrtcPoll: viewerAct(watch.wrtcPoll), wrtcLeave: viewerAct(watch.wrtcLeave),
  async vmList(body) {
    const { code, me } = await auth(body);
    const [host] = await store.pipe([['GET', K(code).host]]);
    if (host !== me.id) throw new HttpError(403, 'Only the host hears voice questions.');
    return { items: await watch.hostVoiceList(code) };
  },
  async vmGet(body) {
    const { code, me } = await auth(body);
    const [host] = await store.pipe([['GET', K(code).host]]);
    if (host !== me.id) throw new HttpError(403, 'Only the host hears voice questions.');
    const data = await watch.hostVoiceAudio(code, body.vm);
    if (!data) throw new HttpError(404, 'That voice question was deleted or expired.');
    return { data };
  },
  async inviteShort(body) {
    const { code } = await auth(body);
    const short = await shortInviteLink(code, !!body.rotate);
    if (!short) throw new HttpError(503, 'Could not allocate a short link. Try again.');
    await store.pipe(touch(code));
    return { short };
  },
  async scList(body) {
    const { code, me } = await auth(body);
    const [host] = await store.pipe([['GET', K(code).host]]);
    if (host !== me.id) throw new HttpError(403, 'Only the host sees super chats.');
    return { items: await watch.hostSuperchats(code) };
  },
  async shopSales(body) {
    const { code, me } = await auth(body);
    const perm = await isHostOrProducer(code, me.id);
    if (!perm.canProduce) throw new HttpError(403, 'Only the host or producer sees sales insights.');
    return watch.hostSales(code);
  },
  async showAnalytics(body) {
    const { code, me } = await auth(body);
    const perm = await isHostOrProducer(code, me.id);
    if (!perm.canProduce) throw new HttpError(403, 'Only the host or producer sees show analytics.');
    return watch.hostAnalytics(code);
  },
});

async function handle(action, body) {
  const fn = actions[action];
  if (!fn) throw new HttpError(404, 'Unknown action.');
  return fn(body || {});
}
module.exports = {
  handle,
  HttpError,
  _liveAlerts: (...a) => liveAlerts(...a),
  useBuiltInRelay,
  verifyStudioAuth,
  issueWsToken,
  handleStripeWebhook: (ev) => watch.handleStripeWebhook(ev),
};
