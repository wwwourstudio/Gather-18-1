// The public watch page (/w/<studio>): Obsidian Broadcast Theater over WebRTC,
// with platform embed fallback, Stream Stats HUD, Host Drawer, One-Tap Reaction Dock,
// Live Chat Mood Meter synced with reactions, Consolidated Stage Tab, and 30s Clip Studio.
import { configureGoogle, googleConfigured, googleSignInToken } from './google.js';
import { cssEsc, replaceKids } from './ui.js';
import { hypeReading } from './hype.js';
import { createWatchHub } from './watch-hub.js';
import { createClipStudio } from './watch-clip.js';
import { createWatchParty } from './watch-party.js';
import { createStreamDeck } from './watch-deck.js';
import { createSuperChat } from './watch-superchat.js';
import { createStatsHud } from './watch-stats.js';
import { createRealtimeClient } from './realtime-client.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return ''; } };
const code = safeDecode(location.pathname.split('/')[2] || '').toLowerCase().replace(/[^a-z0-9-]/g, '');

const NAMES = { youtube: 'YouTube', twitch: 'Twitch', kick: 'Kick', facebook: 'Facebook', x: 'X', rumble: 'Rumble', custom: 'Watch' };
const HOSTS = { 'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'twitch.tv': 'Twitch', 'kick.com': 'Kick', 'facebook.com': 'Facebook', 'x.com': 'X', 'twitter.com': 'X', 'rumble.com': 'Rumble' };
const REACTS = ['❤️', '🔥', '😂', '👏', '🎉', '😮'];

function nameOf(l) {
  try {
    const h = new URL(l.url).hostname.replace(/^www\.|^m\./, '');
    return HOSTS[h] || NAMES[l.kind] || h;
  } catch {
    return NAMES[l.kind] || 'Watch';
  }
}

/** An embeddable player address for a public watch link, or '' when the platform has no embed we can build. */
export function embedFor(kind, raw, host = location.hostname) {
  let u; try { u = new URL(raw); } catch { return ''; }
  const h = u.hostname.replace(/^www\.|^m\./, '');
  if (h === 'twitch.tv') { const ch = u.pathname.split('/')[1]; return /^[a-z0-9_]{2,25}$/i.test(ch || '') ? `https://player.twitch.tv/?channel=${ch}&parent=${host}&muted=true` : ''; }
  if (h === 'kick.com') { const ch = u.pathname.split('/')[1]; return /^[a-z0-9_-]{2,30}$/i.test(ch || '') ? `https://player.kick.com/${ch}?muted=true` : ''; }
  if (h === 'youtu.be') { const id = u.pathname.slice(1); return /^[\w-]{11}$/.test(id) ? `https://www.youtube.com/embed/${id}?autoplay=1&mute=1` : ''; }
  if (h === 'youtube.com') {
    const v = u.searchParams.get('v') || (u.pathname.match(/^\/(?:live|embed|shorts)\/([\w-]{11})/) || [])[1];
    if (v && /^[\w-]{11}$/.test(v)) return `https://www.youtube.com/embed/${v}?autoplay=1&mute=1`;
    const ch = (u.pathname.match(/^\/channel\/(UC[\w-]{22})/) || [])[1];
    if (ch) return `https://www.youtube.com/embed/live_stream?channel=${ch}&autoplay=1&mute=1`;
  }
  return '';
}

// Chat only (?chat=1): the live chat filling the window, for a second screen, a phone or an OBS browser source.
// No video is pulled, so it doesn't use a viewer seat or bandwidth.
const _wParams = new URLSearchParams(location.search);
const CHAT_ONLY = _wParams.get('chat') === '1';
const STUDIO_CHAT = CHAT_ONLY && (_wParams.get('studio') === '1' || (() => { try { return !!JSON.parse(localStorage.getItem('gather:acctToken') || 'null'); } catch { return false; } })());
if (CHAT_ONLY) document.documentElement.classList.add('chat-only');
if (STUDIO_CHAT) document.documentElement.classList.add('studio-chat');

// ---------------------------------------------------------------- state
const ACCT = { user: null, av: '', then: null, up: false };
let watchDraftRevision = 0;
let statsHud = null, superChat = null, deck = null, party = null, hub = null;
const W = {
  info: null,
  myGroups: {}, // group buys this viewer has joined, so the card can say so after a reload
  myGuess: {},  // price-game guesses, likewise
  myMax: {},    // proxy maximums, so "you're winning" can say what the ceiling was
  lastTop: {},  // the price last drawn, so a change can be marked rather than silently swapped
  prize: null,  // a Price Is Live win: the code, and what it takes off
  prizeAsked: {},
  shown: new Set(),
  source: 'direct',
  iframe: '',
  direct: { state: 'idle', pc: null, gen: 0, connectedAt: 0 },
  lastReacts: null,
  reactPulse: 0,
  reactMomentum: 0,
  tab: 'chat',
  scTab: 'notices',
  assetCache: new Map(),
  hostAvatar: '',
  dismissedAlertKey: '',
  statsPrev: null,
  recentChat: [],
};

// ---------------------------------------------------------------- adaptive brand-synced accent
function normalizeHex(hex) {
  const raw = String(hex || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(raw)) return '#' + raw.split('').map((c) => c + c).join('');
  if (/^[0-9a-f]{6}$/i.test(raw)) return '#' + raw;
  return '';
}
function hexRgb(hex) {
  const h = normalizeHex(hex);
  if (!h) return [59, 130, 246];
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}
function hexLuminance(hex) {
  const [r, gr, b] = hexRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * gr + 0.0722 * b;
}
function applyWatchAccent(hex) {
  const norm = normalizeHex(hex);
  const bad = new Set(['#5b7cff', '#4464e8', '#f3efe6', '#ffffff', '#7c6cf2']);
  const chosen = (!norm || bad.has(norm.toLowerCase())) ? '#3b82f6' : norm;
  const [r, gr, b] = hexRgb(chosen);
  const lum = hexLuminance(chosen);
  const ink = lum > 0.42 ? '#070c1a' : '#ffffff';
  const root = document.documentElement.style;
  root.setProperty('--accent', chosen);
  root.setProperty('--accent-ink', ink);
  root.setProperty('--accent-hover', lum > 0.55 ? `rgb(${Math.max(0, r - 18)}, ${Math.max(0, gr - 18)}, ${Math.max(0, b - 18)})` : `rgb(${Math.min(255, r + 24)}, ${Math.min(255, gr + 24)}, ${Math.min(255, b + 24)})`);
  root.setProperty('--accent-soft', `rgba(${r}, ${gr}, ${b}, 0.16)`);
  root.setProperty('--accent-line', `rgba(${r}, ${gr}, ${b}, 0.42)`);
  const textColor = lum < 0.22 ? `rgb(${Math.round(r + (255 - r) * 0.48)}, ${Math.round(gr + (255 - gr) * 0.48)}, ${Math.round(b + (255 - b) * 0.48)})` : chosen;
  root.setProperty('--accent-text', textColor);
}
applyWatchAccent('');

const store = {
  get(k, d) { try { const v = localStorage.getItem('gather:w:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('gather:w:' + k, JSON.stringify(v)); } catch {} },
};
let sess = store.get('sess:' + code, null);

async function api(action, body) {
  const r = await fetch(`/api/studio?action=${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ studio: code, ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Something went wrong. Try again.'); e.status = r.status; throw e; }
  return j;
}
const creds = () => ({ vid: sess?.vid, vtok: sess?.vtok });
function toast(msg, err) {
  const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg; t.setAttribute('role', err ? 'alert' : 'status');
  $('#toasts').append(t); setTimeout(() => t.remove(), 3500);
}
function wConfirm(message, { title = 'Confirm action', okText = 'Confirm', cancelText = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    let dlg = $('#wConfirmDlg');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.className = 'modal wv-confirm-dlg';
      dlg.id = 'wConfirmDlg';
      dlg.setAttribute('aria-labelledby', 'wConfirmH');
      dlg.innerHTML = `<div class="modal-card wv-confirm-card"><h2 id="wConfirmH"></h2><p class="sub" id="wConfirmP"></p><div class="wv-confirm-acts"><button type="button" class="btn sm ghost" id="wConfirmNo"></button><button type="button" class="btn sm" id="wConfirmYes"></button></div></div>`;
      document.body.append(dlg);
    }
    $('#wConfirmH', dlg).textContent = title;
    $('#wConfirmP', dlg).textContent = message;
    const no = $('#wConfirmNo', dlg), yes = $('#wConfirmYes', dlg);
    no.textContent = cancelText;
    yes.textContent = okText;
    yes.className = `btn sm ${danger ? 'danger' : 'primary'}`;
    let done = false;
    const finish = (val) => {
      if (done) return; done = true;
      dlg.close();
      no.onclick = null; yes.onclick = null; dlg.oncancel = null; dlg.onclick = null;
      resolve(val);
    };
    no.onclick = () => finish(false);
    yes.onclick = () => finish(true);
    dlg.oncancel = (e) => { e.preventDefault(); finish(false); };
    dlg.onclick = (e) => { if (e.target === dlg) finish(false); };
    dlg.showModal();
    yes.focus();
  });
}
const skey = () => 'sess:' + (W.code || code);
async function ensureSession() {
  if (sess) return sess;
  const r = await api('whello', { name: 'Viewer ' + Math.floor(1000 + Math.random() * 9000) });
  sess = { ...r, named: false }; store.set(skey(), sess);
  return sess;
}
async function renew() { sess = null; store.set(skey(), null); return ensureSession(); }

function clockText(since) {
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':').replace(/^0:/, '');
}

// ---------------------------------------------------------------- Live Chat Mood Meter synced with viewer reactions
// The reading itself lives in ./hype.js, so the studio's Gaming view shows the same number.
// One word for one number: the meter, its percentage and the button next to it all say "Hype".
// The richer reading (Upbeat, Tense, …) stays in the subtitle, where it has room to mean something.
function syncMoodUI(state, label, pct, metaText) {
  const rm = $('#wRoomMeter');
  if (rm) rm.dataset.mood = state;
  if ($('#wRoomLvl')) $('#wRoomLvl').textContent = 'Hype';
  if ($('#wRoomPct')) $('#wRoomPct').textContent = `${pct}%`;
  if ($('#wRoomBar')) $('#wRoomBar').style.width = `${pct}%`;
  if ($('#wRoomTrack')) $('#wRoomTrack').setAttribute('aria-valuenow', String(pct));
  const meta = $('#wRoomMeta');
  if (meta && metaText) { meta.textContent = metaText.text; meta.title = metaText.detail || ''; meta.hidden = false; }
}
/**
 * The subtitle carries the reading the big number no longer does, and names the top of the scale, so
 * "Hype 50%" is half of something the viewer can see. What fed it (messages, reactions) is the tooltip.
 */
const moodMeta = (label, pct, parts) => ({
  text: `${label} · ${pct >= 100 ? 'as loud as this room reads' : '100% is the loudest this room reads'}`,
  detail: parts || 'Live energy from chat velocity & reactions',
});

function renderMoodMeter(info) {
  const chat = (info?.chat || W.recentChat || []).filter((m) => m && !W.muted.has(String(m.name).toLowerCase()));
  const r = hypeReading({ chat, reacts: info?.reacts || {}, momentum: W.reactMomentum });
  W.hype = r.pct; // the game strip and the moments timeline read the same number
  if (!$('#wRoomMeter')) return;
  syncMoodUI(r.idle ? 'idle' : r.state, r.label, r.pct, moodMeta(r.label, r.pct, r.parts));
}

// ---------------------------------------------------------------- feed (WebSocket/SSE push + adaptive safety-net polling)
let lastActivityAt = Date.now();
let pollTimer = 0;
let pollInFlight = false;
let realtimeState = 'connecting';
let realtimeClient = null;
for (const ev of ['pointerdown', 'keydown', 'scroll']) addEventListener(ev, () => { lastActivityAt = Date.now(); }, { passive: true });

function syncConnBanner() {
  const b = $('#wConnBanner');
  if (!b) return;
  b.hidden = !(W.booted && realtimeState === 'offline' && navigator.onLine === false);
}
addEventListener('offline', syncConnBanner);
addEventListener('online', () => { syncConnBanner(); realtimeClient?.reconnect?.(); pollSoon(60); });

function scheduleNextPoll() {
  clearTimeout(pollTimer);
  const active = !document.hidden && (Date.now() - lastActivityAt < 45000);
  const gap = realtimeClient?.isConnected?.() ? (document.hidden ? 15000 : 8000) : (document.hidden ? 8000 : active ? 750 : 2000);
  pollTimer = setTimeout(poll, gap);
}
function pollSoon(ms = 80) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, ms);
}

let realtimeStarted = false;
function ensureRealtimeForFound(info) {
  if (realtimeStarted || !info?.found || !code) return;
  realtimeStarted = true;
  const room = W.code || code;
  const start = () => { if ((W.code || code) === room) startRealtime(); };
  ensureSession().then(start).catch(start);
}

async function poll() {
  if (pollInFlight) { scheduleNextPoll(); return; }
  pollInFlight = true;
  try {
    const r = await fetch(`/api/studio?action=wfeed&studio=${encodeURIComponent(code)}`);
    const info = r.ok ? await r.json() : { found: false };
    render(info);
    ensureRealtimeForFound(info);
  } catch {
    $('#wv').classList.remove('sk-wait');
    window.gatherBoot?.done();
    $('#wEmptyH').textContent = 'Can’t reach gather right now. Retrying…';
  } finally {
    pollInFlight = false;
    scheduleNextPoll();
  }
}

function startRealtime() {
  if (realtimeClient || !code) return;
  // A short/permanent Watch URL is an alias. The feed resolves the actual room,
  // and whello's token is bound to that canonical room, not to the alias.
  const room = W.code || code;
  realtimeClient = createRealtimeClient({
    code: room,
    getCreds: () => ({ wsToken: sess?.wsToken, vid: sess?.vid, vtok: sess?.vtok }),
    onStatus(st) {
      if ((W.code || code) !== room) return;
      realtimeState = st;
      syncConnBanner();
      if (st === 'ws' || st === 'sse') scheduleNextPoll();
    },
    onEvent(ev) {
      if ((W.code || code) !== room || !ev || !ev.type) return;
      // Viewer no longer renders a 3D product stage.
      if ((ev.type === 'feed' || ev.type === 'wchat') && (Array.isArray(ev.items) || ev.item)) {
        const incoming = Array.isArray(ev.items) ? ev.items : [ev.item];
        const unseen = incoming.filter((m) => m && m.id && !W.shown.has(m.id + ':' + (m.status || '')));
        if (unseen.length) {
          if ($('#wv')?.classList.contains('sk-wait')) {
            $('#wv').classList.remove('sk-wait');
            $$('#wMsgs .sk-row').forEach((r) => r.remove());
            window.gatherBoot?.done();
          }
          W.recentChat = [...(W.recentChat || []), ...unseen].slice(-80);
          renderChat(unseen, []);
          $('#wChat')?.classList.toggle('quiet', !$('#wMsgs li.row, #wMsgs li.paid'));
          renderMoodMeter(W.info || { chat: W.recentChat });
        }
      } else if (ev.type === 'unfeed' && Array.isArray(ev.ids) && ev.ids.length) {
        renderChat([], ev.ids);
        W.recentChat = (W.recentChat || []).filter((m) => !ev.ids.includes(m.id));
        $('#wChat')?.classList.toggle('quiet', !$('#wMsgs li.row, #wMsgs li.paid'));
      } else if (ev.type === 'react' && ev.emoji) {
        if (!(Date.now() - (W.lastMyReactAt?.[ev.emoji] || 0) < 900)) floatOne(ev.emoji);
      }
      if (['wchat', 'state', 'auction', 'shop', 'poll', 'queue', 'super', 'caps', 'clip'].includes(ev.type)) {
        pollSoon(70);
      }
    },
  });
}

/**
 * Tell a viewer the two things about an auction they cannot see for themselves.
 *
 * LOSING THE LEAD. Under proxy bidding nobody is outbid until their maximum is actually passed -- the server has
 * been quietly holding their place until then. So this fires when they really are behind, which is the moment it
 * is worth interrupting them, and it names the number that beat them.
 *
 * AN EXTENSION. A soft close moves the end time while the viewer is looking at a countdown, which otherwise just
 * appears to stall. Saying "+10s" is the difference between a fair close and a page that looks broken.
 *
 * Both compare the PREVIOUS feed with the new one, so they fire once on the change rather than on every poll.
 */
function noticeAuctionChange(prev, next) {
  if (!prev || !next || prev.id !== next.id || next.status !== 'live') return;
  const me = sess?.name;
  if (me && prev.top?.name === me && next.top?.name && next.top.name !== me) {
    const max = W.myMax?.[next.id];
    toast(max ? `Outbid at ${usd(next.top.amt)} \u2014 your max was ${usd(max)}.` : `Outbid \u2014 it is at ${usd(next.top.amt)} now.`, true);
  }
  const added = (next.endsAt || 0) - (prev.endsAt || 0);
  // Only a real extension, not clock drift between two polls.
  if (added >= 1000) toast(`+${Math.round(added / 1000)}s \u2014 a late bid extended it.`);
}

// ---------------------------------------------------------------- the show's moments so far
// Markers for the things worth going back to: a clip someone took, the room spiking, a prediction
// landing. They come off the feed this page already polls and the Catch-up recap it already fetches;
// nothing new is stored on the server. Tapping one seeks when the player has a replay to seek in,
// and otherwise opens Catch-up at that moment, which is where the detail lives.
W.moments = [];
const MOMENT_KINDS = { clip: '✂️ Clip', hype: '🔥 Room spiked', predict: '🔮 Prediction settled', super: '💵 Super chat', bounty: '🎯 Challenge', caption: '🎙 On mic', chat: '💬 Chat' };
function addMoment(kind, title, ts = Date.now(), extra = {}) {
  if (W.moments.some((m) => m.kind === kind && Math.abs(m.ts - ts) < 2000 && m.title === title)) return null;
  const m = { kind, title, ts, ...extra };
  W.moments.push(m);
  W.moments.sort((a, b) => a.ts - b.ts);
  if (W.moments.length > 40) W.moments.splice(0, W.moments.length - 40);
  renderTimeline();
  return m;
}
window.__gatherAddMoment = addMoment;
/** What this poll of the feed added to the timeline. Pure enough to drive from a synthetic feed in tests. */
function recordMoments(info) {
  const hype = W.hype || 0;
  // A spike is the room crossing into "hyped" after having been below it, not every poll while loud.
  if (hype >= 76 && !W.hypeHigh) { W.hypeHigh = true; addMoment('hype', `Room hit ${hype}% hype`); }
  if (hype < 68) W.hypeHigh = false;
  const p = info?.poll;
  if (p && p.kind === 'predict' && p.answer >= 0 && W.lastSettled !== p.id) {
    W.lastSettled = p.id;
    addMoment('predict', `${p.q} → ${p.opts?.[p.answer] || 'settled'}`);
  }
  for (const m of W.catchup || []) {
    if (!m?.ts || W.moments.some((x) => x.ts === m.ts && x.kind === m.kind)) continue;
    addMoment(m.kind, m.title || MOMENT_KINDS[m.kind] || 'Moment', m.ts, { detail: m.detail || '' });
  }
}
window.__gatherRecordMoments = recordMoments;
window.__gatherWatch = W; // the tests drive the same state the page renders from
/** A replay or DVR source to seek in, if this player has one. */
const seekable = () => {
  const v = W.direct.video;
  try { return v && v.seekable && v.seekable.length && v.seekable.end(0) - v.seekable.start(0) > 5 ? v : null; } catch { return null; }
};
function renderTimeline() {
  const box = $('#wTimeline'), bar = $('#wTimelineBar');
  if (!box || !bar) return;
  const list = W.moments;
  box.hidden = W.modeType !== 'gamer' || !list.length;
  if (box.hidden) return;
  const first = list[0].ts, last = Math.max(Date.now(), list[list.length - 1].ts);
  const span = Math.max(60000, last - first);
  const key = list.map((m) => `${m.kind}:${m.ts}`).join('|');
  if (bar.dataset.k === key) return;
  bar.dataset.k = key;
  replaceKids(bar, ...list.map((m) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'wv-tl-m';
    b.dataset.kind = m.kind;
    b.style.left = Math.max(0, Math.min(100, ((m.ts - first) / span) * 100)) + '%';
    const when = new Date(m.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    b.title = `${MOMENT_KINDS[m.kind] || 'Moment'} · ${when}\n${m.title}`;
    b.setAttribute('aria-label', `${MOMENT_KINDS[m.kind] || 'Moment'} at ${when}: ${m.title}`);
    b.onclick = () => openMoment(m);
    return b;
  }));
  const note = $('#wTimelineNote');
  if (note) note.textContent = seekable() ? 'Tap a marker to jump back' : 'Tap a marker to catch up on it';
}
function openMoment(m) {
  const v = seekable();
  if (v) {
    const back = (Date.now() - m.ts) / 1000;
    try { v.currentTime = Math.max(v.seekable.start(0), v.currentTime - back); return; } catch {}
  }
  $('[data-sc-tab="catchup"]')?.click(); // the dock's own Catch-up tab, where the detail already lives
  $('#wShowcaseCard')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
  toast(`${MOMENT_KINDS[m.kind] || 'Moment'}: ${m.title}`);
}

function render(info) {
  if (info.found) {
    W.feedAt = Date.now();
    if (W.ended) setTimeout(startDirect, 0);
    W.last = { title: info.title, host: info.host, watch: info.watch, links: info.live?.links?.length ? info.live.links : W.last?.links || [] };
    W.ended = false;
  } else if (W.last && !info.unclaimed && !info.offline) {
    if (!W.ended) { W.ended = true; stopDirect(); W.direct.state = 'idle'; }
    info = { ...info, ended: true, title: W.last.title, host: W.last.host };
  }
  noticeAuctionChange(W.info?.auction, info.auction);
  W.info = info;
  $('#wv').classList.toggle('ended', !!info.ended);
  $('#wv').classList.toggle('nofeed', !info.found && !info.ended);
  if ($('#wv').classList.contains('sk-wait')) {
    $('#wv').classList.remove('sk-wait');
    $$('#wMsgs .sk-row').forEach((r) => r.remove());
    window.gatherBoot?.done();
  }
  if (info.code && info.code !== W.code) {
    const previousRoom = W.code || code;
    W.code = info.code;
    sess = store.get(skey(), null);
    if (previousRoom !== W.code) {
      watchDraftRevision++;
      realtimeClient?.close();
      realtimeClient = null;
      realtimeStarted = false;
    }
  }

  const title = info.found ? info.title || 'Live show' : info.ended ? `${info.title || 'The show'} · ended` : info.offline ? `${info.name} · offline` : info.unclaimed ? 'Nobody here yet' : 'Show not found';
  $('#wTitle').textContent = title;
  document.title = `${title} · Watch live`;
  applyWatchAccent(info.color || '');

  const live = !!(info.found && info.live?.on);
  const onAir = live || W.direct.state === 'live';
  $('#wLive').hidden = !onAir;
  $('#wv').classList.toggle('on-air', onAir);
  if (info.short && /^\/w\/gather-/.test(location.pathname)) history.replaceState(null, '', '/w/' + info.short + location.search);

  renderStreamType(info);
  renderHost(info);
  renderCreatorCard(info);
  renderShowcase(info);
  $('#wLiveText').textContent = live ? 'Live · ' + clockText(info.live.since) : 'On air';
  $('#wViewers').hidden = !info.found;
  $('#wViewers').textContent = info.viewers ? `${info.viewers} watching` : '';
  if ($('#wViewerCountMini')) $('#wViewerCountMini').textContent = info.viewers ? String(info.viewers) : '';

  const w = info.watch || {};
  // The green $ in the chat box is the one way to tip. It shows whenever chat is on, greyed out when tips aren't
  // available (super chats off, or no card payments set up), and says why when tapped.
  const tip = $('#wTipBtn');
  tip.hidden = w.chat === false;
  tip.classList.toggle('off', !w.supers);
  tip.setAttribute('aria-disabled', String(!w.supers));
  tip.dataset.tip = w.supers ? 'Super chat' : 'Tips aren’t on for this show';
  if (!w.supers && !$('#wTipDock').hidden) closeTipDock();
  else if (w.supers && !$('#wTipDock').hidden) superChat?.syncLive?.();
  // Voice questions ride on the chat: the mic shows whenever the chat does, and the host reviews every clip before
  // anything reaches the stage.
  $('#wMic').hidden = !info.found || w.chat === false;
  $('#wChatState').textContent = !info.found ? '' : w.chat === false ? 'Chat off' : w.slow ? `Slow · ${w.slow}s` : '';
  $('#wCompose').hidden = !info.found || w.chat === false;

  W.recentChat = info.chat || [];
  renderChat(W.recentChat, info.gone || []);
  renderScTick(W.recentChat);
  renderRoom(info);
  renderGoal(info);
  $('#wChat').classList.toggle('quiet', !$('#wMsgs li.row, #wMsgs li.paid'));
  renderTops(W.recentChat);
  renderPeople(info);
  renderAbout(info);
  renderShopUI(info);
  renderDealsBar(info);
  renderReplayPanel(info);
  renderScheduleAndReplays(info);
  renderRewards(info);
  renderLiveActs(info);
  renderWatchSponsor(info);
  renderMode(info);
  renderInteractive(info);
  renderParty(info);
  updateStageStatus(info);
  renderHype(info);
  renderMoodMeter(info);
  recordMoments(info);
  renderVertical(info);
  renderCaps(info);
  renderSources(info);
  floatReacts(info.reacts);
  syncHotSeatBtn(info);
  syncHudShell();
}

function renderChat(items, gone = []) {
  const log = $('#wMsgs'), atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  const hydrating = !W.booted;
  if (hydrating) log.classList.add('is-hydrating');
  for (const id of gone) log.querySelector(`[data-id="${cssEsc(id)}"]`)?.remove(); // deleted, hidden or reported away
  for (const m of items) {
    if (W.muted.has(String(m.name).toLowerCase())) continue;
    const old = log.querySelector(`[data-id="${cssEsc(m.id)}"] .wv-like span`);
    if (old) old.textContent = m.likes ? String(m.likes) : '';
    const key = m.id + ':' + (m.status || '');
    if (W.shown.has(key)) continue;
    if (W.booted && sess?.named && m.name !== sess.name && new RegExp('@' + sess.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(m.text)) toast(`${m.name} mentioned you.`);
    W.shown.add(key);
    if (m.paid && m.sc && m.status === 'confirmed' && W.booted && Date.now() - (m.ts || 0) < 120_000) scCelebrate(m);
    else if (m.paid && m.sc) SCPOP.seen.add(m.sc); // already on screen before this page opened: no replay
    if (W.booted && $('#wv').classList.contains('no-chat')) {
      const u = $('#wUnread'); u.textContent = Math.min(99, (+u.textContent || 0) + 1); u.hidden = false;
    }
    log.querySelector(`[data-id="${cssEsc(m.id)}"]`)?.remove();
    log.querySelector(`[data-sc="${cssEsc(m.sc || '')}"]`)?.remove();
    log.append(msgEl(m));
  }
  while (log.children.length > 200) log.firstChild.remove();
  if (hydrating) requestAnimationFrame(() => log.classList.remove('is-hydrating'));
  // The first load opens at the newest messages; after that, only follow along if the viewer is already at the bottom.
  if (atBottom || !W.booted) { log.scrollTop = log.scrollHeight; $('#wNewer').hidden = true; } else if (items.length) $('#wNewer').hidden = false;
  W.booted = true;
}
// Open at the newest messages once the chat has settled (the welcome cards and the first messages arrive in more than
// one pass), unless the viewer has already scrolled it themselves.
for (const ev of ['wheel', 'touchstart', 'keydown']) $('#wMsgs').addEventListener(ev, () => { W.chatTouched = true; }, { passive: true });
for (const ms of [600, 1500, 3000]) setTimeout(() => { if (W.chatTouched) return; const l = $('#wMsgs'); l.scrollTop = l.scrollHeight; $('#wNewer').hidden = true; }, ms);
$('#wMsgs').addEventListener('scroll', () => { const l = $('#wMsgs'); if (l.scrollHeight - l.scrollTop - l.clientHeight < 40) $('#wNewer').hidden = true; });
$('#wNewer').onclick = () => { const l = $('#wMsgs'); l.scrollTop = l.scrollHeight; $('#wNewer').hidden = true; };

const NAME_COLORS = ['#7fa8ff', '#38bdf8', '#fbbf24', '#34d399', '#60a5fa', '#22d3ee', '#fb923c', '#f87171'];
const nameColor = (n) => NAME_COLORS[[...String(n)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % NAME_COLORS.length];

function msgEl(m) {
  const li = document.createElement('li');
  li.dataset.id = m.id; li.dataset.name = m.name; if (m.sc) li.dataset.sc = m.sc;
  if (m.sys) { li.className = 'sys'; li.textContent = m.text; return li; } // auction results, giveaway winners
  if (m.paid) li.className = 'paid' + (m.status === 'answered' ? ' answered' : '') + (m.status === 'pending' ? ' pending' : '');
  else li.className = 'row' + (m.q ? ' q' : '') + (m.ai ? ' sam' : '') + (m.samQ ? ' samq' : '') + (m.host ? ' host' : '') + (m.hl ? ' hl' : '') + (m.reward === 'song' ? ' song' : '');
  const mine = sess?.named && m.name === sess.name;
  if (mine) li.classList.add('me');
  if (!mine && sess?.named && new RegExp('@' + sess.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(m.text)) li.classList.add('mention');
  if (m.paid) return paidEl(li, m);

  const av = document.createElement('span'); av.className = 'wv-av'; av.style.background = nameColor(m.name);
  if (m.av && /^data:image\/(jpeg|png|webp);base64,/.test(m.av)) {
    av.style.background = 'none';
    queueMicrotask(() => { const im = document.createElement('img'); im.src = m.av; im.alt = ''; replaceKids(av, im); });
  }
  av.textContent = (m.name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  av.setAttribute('aria-hidden', 'true');
  if (m.ai) { av.textContent = '✦'; av.style.background = ''; av.classList.add('sam'); }

  const body = document.createElement('div');
  const head = document.createElement('div'); head.className = 'wv-mh';
  const b = document.createElement('b'); b.textContent = m.name; if (!mine) b.style.color = nameColor(m.name);
  const t = document.createElement('time'); const d = new Date(m.ts || Date.now()); t.dateTime = d.toISOString(); t.textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  head.append(b);
  if (m.host) { const hp = document.createElement('span'); hp.className = 'wv-host-pill'; hp.textContent = 'Host'; head.append(hp); }
  if (m.ai) { const hp = document.createElement('span'); hp.className = 'wv-host-pill ai'; hp.textContent = 'AI'; head.append(hp); b.style.color = ''; }
  head.append(t);
  if (m.q) { const q = document.createElement('span'); q.className = 'wv-qb'; q.innerHTML = '<svg class="i" aria-hidden="true"><use href="/icons.svg#i-hand"/></svg>Question'; head.append(q); }
  if (m.q && m.itemTitle) { const sk = document.createElement('span'); sk.className = 'wv-qa-sku'; sk.textContent = m.itemTitle; head.append(sk); }

  const lk = document.createElement('button'); lk.type = 'button'; lk.className = 'wv-like'; lk.dataset.likeFor = m.id;
  lk.setAttribute('aria-label', 'Like'); lk.setAttribute('aria-pressed', String(W.liked?.has(m.id) || false));
  lk.innerHTML = '<svg class="i" aria-hidden="true"><use href="/icons.svg#i-heart"/></svg><span></span>'; lk.querySelector('span').textContent = m.likes ? String(m.likes) : '';
  if (m?.id != null && String(m.id).startsWith('mine-')) lk.disabled = true; else lk.onclick = () => likeMsg(m?.id, lk);

  const gap = document.createElement('span'); gap.className = 'wv-sp';
  const acts = document.createElement('span'); acts.className = 'wv-acts';
  const mk = (icon, label, fn) => { const k = document.createElement('button'); k.type = 'button'; k.innerHTML = `<svg class="i" aria-hidden="true"><use href="/icons.svg#i-${icon}"/></svg>`; k.setAttribute('aria-label', label); k.title = label; k.onclick = fn; return k; };
  if (m?.id != null && !String(m.id).startsWith('mine-') && !String(m.id).startsWith('pin-') && !m.ai) {
    acts.append(mk('reply', 'Reply', () => setReply(m)));
    if (mine) acts.append(mk('trash-2', 'Delete my message', () => deleteMsg(m.id, li)));
    else acts.append(mk('flag', 'Report', () => reportMsg(m.id, li)), mk('volume-x', `Mute ${m.name} for me`, () => muteName(m.name)));
  }
  head.append(gap, acts);
  if (!String(m.id || '').startsWith('pin-')) head.append(lk); // pinned welcome messages can't be liked
  const txtNode = richText(m.text);
  if (W.lang && m.text) applyLiveTranslation(txtNode, m.text);
  if (m.re?.n) { const q = document.createElement('span'); q.className = 'wv-re'; q.textContent = `${m.re.n}: ${m.re.t || ''}`; body.append(head, q, txtNode); }
  else body.append(head, txtNode);
  li.append(av, body);
  return li;
}

/** A super chat in the chat list: coloured by amount, with the viewer's voice message if they recorded one. */
function paidEl(li, m) {
  const amt = Number(m.amount) || Number(String(m.paid).replace(/[^0-9.]/g, '')) || 0;
  li.dataset.tier = tierOf(amt);
  const head = document.createElement('div'); head.className = 'wv-pd-h';
  const av = document.createElement('span'); av.className = 'wv-av'; av.style.background = nameColor(m.name); av.setAttribute('aria-hidden', 'true');
  if (m.av && /^data:image\/(jpeg|png|webp);base64,/.test(m.av)) { const im = document.createElement('img'); im.src = m.av; im.alt = ''; av.style.background = 'none'; av.append(im); }
  else av.textContent = (m.name || '?').trim().slice(0, 1).toUpperCase();
  const b = document.createElement('b'); b.textContent = m.name;
  const a = document.createElement('span'); a.className = 'amt'; a.textContent = m.paid;
  head.append(av, b);
  if (m.bounty) { const k = document.createElement('span'); k.className = 'wv-pd-bounty'; k.textContent = '🎯 Bounty'; head.append(k); }
  if (m.status === 'pending') { const k = document.createElement('span'); k.className = 'wv-pd-wait'; k.textContent = 'waiting for the streamer'; head.append(k); }
  head.append(a);
  li.append(head);
  const txt = richText(m.text); txt.classList.add('wv-pd-t'); li.append(txt);
  if (m.voice && m.sc && !String(m.id).startsWith('mine-')) {
    const v = document.createElement('button'); v.type = 'button'; v.className = 'wv-pd-voice';
    v.innerHTML = '<svg class="i" aria-hidden="true"><use href="/icons.svg#i-play"/></svg><span></span>';
    v.querySelector('span').textContent = `Voice message · 0:${String(m.voice).padStart(2, '0')}`;
    v.onclick = () => playScVoice(m.sc, v);
    li.append(v);
  }
  if (m.status !== 'pending' && m.status !== 'dismissed') {
    const shareBtn = document.createElement('button');
    shareBtn.type = 'button';
    shareBtn.className = 'wv-moment-btn';
    shareBtn.textContent = '✨ Share moment';
    shareBtn.onclick = () => openMomentCard(m);
    li.append(shareBtn);
  }
  return li;
}
let scAudio = null;
async function playScVoice(id, btn) {
  if (scAudio?.id === id) { scAudio.a.pause(); scAudio = null; btn.classList.remove('on'); return; }
  scAudio?.a.pause(); $$('.wv-pd-voice.on').forEach((x) => x.classList.remove('on'));
  try {
    const { data } = await api('wscvoice', { studio: code, sc: id });
    const a = new Audio(data); scAudio = { a, id }; btn.classList.add('on');
    a.onended = () => { btn.classList.remove('on'); if (scAudio?.a === a) scAudio = null; };
    await a.play();
  } catch (e) { btn.classList.remove('on'); toast(e.message || 'Couldn’t play that voice message.', true); }
}

// ---- super chat pop-up: amount, name and message burst over the video with a cash-register sound
const SCPOP = { queue: [], busy: false, seen: new Set(store.get('scSeen:' + code, [])) };
function scCelebrate(m) {
  if (SCPOP.seen.has(m.sc)) return;
  SCPOP.seen.add(m.sc); store.set('scSeen:' + code, [...SCPOP.seen].slice(-100));
  SCPOP.queue.push(m); if (!SCPOP.busy) scNext();
}
function scNext() {
  const m = SCPOP.queue.shift(); const box = $('#wScPop');
  if (!m) { SCPOP.busy = false; box.hidden = true; return; }
  SCPOP.busy = true;
  const amt = Number(m.amount) || Number(String(m.paid).replace(/[^0-9.]/g, '')) || 0, tier = tierOf(amt);
  box.dataset.tier = tier; replaceKids(box);
  const card = document.createElement('div'); card.className = 'wv-scpop-card';
  const amtEl = document.createElement('div'); amtEl.className = 'wv-scpop-amt num'; amtEl.textContent = m.paid;
  const who = document.createElement('div'); who.className = 'wv-scpop-who'; who.textContent = `${m.name} ${m.bounty ? 'set a bounty' : m.voice ? 'sent a voice super chat' : 'sent a super chat'}`;
  const txt = document.createElement('div'); txt.className = 'wv-scpop-txt'; txt.textContent = m.text || '';
  card.append(amtEl, who); if (m.text) card.append(txt);
  const burst = document.createElement('div'); burst.className = 'wv-scpop-burst'; burst.setAttribute('aria-hidden', 'true');
  const glyphs = amt >= 50 ? ['💎', '💸', '✨', '🔥'] : amt >= 20 ? ['💸', '✨', '🎉'] : ['✨', '💵', '🎉'];
  for (let i = 0; i < Math.min(28, 10 + amt / 3); i++) {
    const p = document.createElement('i'); p.textContent = glyphs[i % glyphs.length];
    p.style.setProperty('--dx', (Math.random() * 2 - 1) * 46 + 'vmin'); p.style.setProperty('--dy', -(12 + Math.random() * 34) + 'vmin');
    p.style.setProperty('--r', (Math.random() * 540 - 270) + 'deg'); p.style.animationDelay = Math.random() * 0.25 + 's';
    burst.append(p);
  }
  box.append(burst, card); box.hidden = false;
  box.classList.remove('go'); void box.offsetWidth; box.classList.add('go');
  cashSound(amt);
  setTimeout(scNext, Math.min(9000, 4600 + (m.text || '').length * 30));
}
let scCtx = null;
/** A short synthesized "ka-ching" chime; bigger super chats get a longer, brighter run. Respects the player's mute. */
function cashSound(amt) {
  // Watching gather's own stream? The stream already carries the studio's sound. Otherwise (YouTube/Twitch embed) play it here.
  const v = W.direct?.video; if (store.get('scSound', true) === false || (v && !v.paused && v.srcObject)) return;
  try {
    scCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    const ctx = scCtx, t0 = ctx.currentTime, notes = amt >= 50 ? [784, 988, 1175, 1568, 1976] : amt >= 20 ? [784, 988, 1319, 1568] : [880, 1319, 1760];
    notes.forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain(), t = t0 + i * 0.075;
      o.type = i % 2 ? 'triangle' : 'sine'; o.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.09, t + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.55);
    });
  } catch {}
}
/** The strip of recent super chats along the top of the chat; tap one to jump to it. */
function renderScTick(items) {
  const paid = items.filter((m) => m.paid && m.status !== 'pending' && m.status !== 'dismissed').slice(-8).reverse();
  const box = $('#wScTick'); box.hidden = !paid.length;
  replaceKids(box, ...paid.map((m) => {
    const amt = Number(m.amount) || Number(String(m.paid).replace(/[^0-9.]/g, '')) || 0;
    const b = document.createElement('button'); b.type = 'button'; b.className = 'wv-sctick-chip'; b.dataset.tier = tierOf(amt);
    const a = document.createElement('b'); a.className = 'num'; a.textContent = m.paid;
    const n = document.createElement('span'); n.textContent = m.name;
    b.append(a, n); if (m.voice) { const ic = document.createElement('span'); ic.textContent = '🎙'; b.append(ic); }
    b.title = m.text || '';
    b.onclick = () => { const li = $(`#wMsgs [data-id="${cssEsc(m.id)}"]`); li?.scrollIntoView({ block: 'center', behavior: 'smooth' }); li?.classList.add('flash'); setTimeout(() => li?.classList.remove('flash'), 1600); };
    return b;
  }));
}

function richText(text) {
  const span = document.createElement('span'); span.className = 'wv-mt';
  const emotes = new Map((W.info?.emotes || []).map((e) => [e.name, e.asset]));
  for (const part of String(text).split(/(:[a-z0-9_]{2,20}:|@[^\s@]{1,24})/i)) {
    if (!part) continue;
    const em = part.match(/^:([a-z0-9_]{2,20}):$/i);
    if (em && emotes.has(em[1].toLowerCase())) { const im = document.createElement('img'); im.className = 'emote'; im.alt = part; im.title = part; im.src = emoteSrc(emotes.get(em[1].toLowerCase())); span.append(im); continue; }
    if (/^@/.test(part)) { const a = document.createElement('span'); a.className = 'at'; a.textContent = part; span.append(a); continue; }
    span.append(document.createTextNode(part));
  }
  return span;
}

/** People tab: the top fans by XP and who runs the room (the host and moderators). */
function renderPeople(info) {
  const fans = (info.topFans || []).filter((f) => f?.name && f.xp > 0).slice(0, 5);
  const me = sess?.named ? sess.name : '';
  const fk = JSON.stringify(fans);
  if ($('#wFans').dataset.k !== fk) {
    $('#wFans').dataset.k = fk;
    replaceKids($('#wFans'), ...fans.map((f, i) => {
      const li = document.createElement('li'); if (f.name === me) li.className = 'me';
      const rank = document.createElement('span'); rank.className = 'wv-fan-rank num'; rank.textContent = ['🥇', '🥈', '🥉'][i] || `#${i + 1}`;
      const nm = document.createElement('b'); nm.textContent = f.name; nm.style.color = nameColor(f.name);
      const xp = document.createElement('em'); xp.className = 'num'; xp.textContent = `${Number(f.xp).toLocaleString()} XP`;
      li.append(rank, nm, xp); return li;
    }));
  }
  $('#wFansWrap').hidden = !fans.length;
  const team = [...(info.host?.name ? [[info.host.name, 'Host']] : []), ...(info.team?.mods || []).map((n) => [n, 'Mod'])];
  const tk = JSON.stringify(team);
  if ($('#wTeam').dataset.k !== tk) {
    $('#wTeam').dataset.k = tk;
    replaceKids($('#wTeam'), ...team.map(([n, role]) => {
      const li = document.createElement('li');
      const av = document.createElement('span'); av.className = 'wv-team-av'; av.textContent = initialsOf(n); av.style.background = nameColor(n);
      const nm = document.createElement('b'); nm.textContent = n;
      const tag = document.createElement('small'); tag.className = 'wv-team-tag ' + role.toLowerCase(); tag.textContent = role;
      li.append(av, nm, tag); return li;
    }));
  }
  $('#wTeamWrap').hidden = !team.length;
  applyPeopleFilter();
}

function applyPeopleFilter() {
  const q = ($('#wPeopleSearch')?.value || '').trim().toLowerCase();
  let matched = false;
  for (const sel of ['#wFans li', '#wTeam li']) {
    for (const li of $$(sel)) {
      li.hidden = !!q && !li.textContent.toLowerCase().includes(q);
      if (!li.hidden) matched = true;
    }
  }
  const none = $('#wPeopleNoMatch');
  if (none) none.hidden = !q || matched;
}

function renderTops(items) {
  const by = new Map();
  for (const m of items) if (m.paid && m.status !== 'pending') by.set(m.name, (by.get(m.name) || 0) + Number(String(m.paid).replace(/[^0-9.]/g, '')));
  const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, 5);
  $('#wTops').hidden = !top.length;
  if ($('#wTopsWrap')) $('#wTopsWrap').hidden = !top.length;
  replaceKids($('#wTops'), ...top.map(([n, a], i) => { const s = document.createElement('span'); const amt = document.createElement('i'); amt.textContent = '$' + (Number.isInteger(a) ? a : a.toFixed(2)); s.append(amt, (i === 0 ? '👑 ' : '') + n); return s; }));
}

// ---------------------------------------------------------------- sources & direct WebRTC viewing
function renderSources(info) {
  const links = info.found && info.live?.on ? info.live.links || [] : [];
  const embeds = links.map((l) => ({ ...l, embed: embedFor(l.kind, l.url) })).filter((l) => l.embed);
  const tabs = [];
  if (W.direct.state !== 'off') tabs.push({ id: 'direct', label: 'Direct' });
  for (const l of embeds) tabs.push({ id: l.embed, label: nameOf(l) });
  if (W.source === 'direct' && W.direct.state === 'off' && embeds.length) W.source = embeds[0].embed;
  if (W.source !== 'direct' && !embeds.some((l) => l.embed === W.source)) W.source = 'direct';
  $('#wTabs').hidden = tabs.length < 2;
  const tkey = JSON.stringify(tabs);
  if (W.tabsKey !== tkey) {
    W.tabsKey = tkey;
    replaceKids($('#wTabs'), ...tabs.map((t) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn sm'; b.setAttribute('role', 'tab'); b.dataset.src = t.id;
      b.textContent = t.label; b.onclick = () => { W.source = t.id; renderSources(W.info); };
      return b;
    }));
  }
  for (const b of $('#wTabs').children) { const on = b.dataset.src === W.source; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
  const lkey = JSON.stringify(links);
  if (W.linksKey !== lkey) {
    W.linksKey = lkey;
    replaceKids($('#wLinks'), ...links.map((l) => { const a = document.createElement('a'); a.className = 'btn sm ghost'; a.href = l.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = `Open on ${nameOf(l)}`; return a; }));
  }
  showPlayer(info);
}

function showPlayer(info) {
  const box = $('#wPlayer');
  queueMicrotask(() => renderStreamType(info));
  if (W.source === 'direct') {
    const v = W.direct.video;
    const playing = W.direct.state === 'live' && v;
    if (playing && v.parentElement !== box) replaceKids(box, v);
    box.hidden = !playing; W.iframe = '';
    $('#wCtrls').hidden = !playing; $('#wUnmute').hidden = !playing || !v.muted;
    $('#wEmpty').hidden = !!playing;
    $('#wEmptyActs').hidden = !!info.found;
    renderEmptyExtras(info);
    $('#wEmptyH').textContent = info.ended ? 'That’s a wrap.' : info.offline && info.next ? info.next.title : info.offline ? `${info.name} isn’t live right now.` : info.unclaimed ? `${location.host}/w/${info.handle} isn’t anyone’s page yet.` : !info.found ? 'This show isn’t on right now.' : W.direct.state === 'connecting' ? 'Connecting to the studio…' : W.direct.state === 'full' ? 'The direct stream is full right now.' : 'Waiting for the show to start.';
    $('#wEmptyP').textContent = info.offline && info.next ? countdownText(info.next.when) : info.ended ? `${info.host?.name || 'The host'} ended the show. Keep this page open: it starts playing by itself the next time they go live.` : info.offline ? 'Keep this page open — it starts playing by itself the moment they go on.' : info.unclaimed ? 'Claim it for free in the gather studio: Show → Your watch page.' : !info.found ? 'Check the link with the host.' : W.direct.state === 'full' ? 'Watch on one of the platforms below, or try again in a minute.' : 'This page starts playing by itself.';
  } else if (W.iframe !== W.source) {
    W.iframe = W.source;
    const f = document.createElement('iframe');
    f.src = W.source; f.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media'; f.allowFullscreen = true; f.title = 'Live player';
    replaceKids(box, f); box.hidden = false; $('#wEmpty').hidden = true; $('#wUnmute').hidden = true; $('#wCtrls').hidden = true;
  }
}

async function startDirect() {
  if (CHAT_ONLY) return;
  const D = W.direct, gen = ++D.gen;
  if (!W.info?.found) return setTimeout(startDirect, 4000);
  D.state = 'connecting'; render(W.info);
  let r;
  try { await ensureSession(); r = await api('wrtcJoin', creds()); }
  catch (e) {
    if (e.status === 401) { await renew().catch(() => {}); }
    D.state = 'idle'; render(W.info); return setTimeout(() => gen === D.gen && startDirect(), e.status === 404 ? 8000 : 4000);
  }
  if (r.full) { D.state = r.reason === 'off' ? 'off' : 'full'; render(W.info); return setTimeout(() => gen === D.gen && startDirect(), 30000); }
  const pc = new RTCPeerConnection({ iceServers: r.iceServers || [] });
  D.pc = pc;
  pc.ondatachannel = (ev) => {
    const ch = ev.channel;
    if (!ch || ch.label !== 'ctrl') return;
    ch.onmessage = (m) => {
      let d = null;
      try { d = JSON.parse(m.data); } catch { return; }
      if (!d || typeof d !== 'object') return;
      // Ignore legacy product 3D sync in the watch viewer.
      if (d.type === 'react' && d.emoji) floatOne(d.emoji);
      else if (d.type === 'scene' || d.type === 'banner' || d.type === 'poll') pollSoon(50);
    };
  };
  const video = document.createElement('video'); video.autoplay = true; video.playsInline = true; video.muted = true; video.id = 'wDirect';
  const stream = new MediaStream(); video.srcObject = stream;
  pc.ontrack = (e) => { stream.addTrack(e.track); video.play().catch(() => {}); };
  video.addEventListener('loadeddata', () => {
    if (gen !== D.gen) return;
    D.state = 'live'; D.video = video; D.connectedAt = Date.now(); W.statsPrev = null;
    setAmbient(stream); render(W.info); setMuted(video.muted); if (W.q !== 'auto') setQuality(W.q);
  }, { once: true });
  pc.onicecandidate = (e) => { if (e.candidate) api('wrtcSignal', { ...creds(), data: { candidate: e.candidate } }).catch(() => {}); };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected' && D.state !== 'live') D.state = 'connecting';
    if (['failed', 'closed'].includes(pc.connectionState) && gen === D.gen) { stopDirect(); setTimeout(startDirect, 3000); }
  };
  for (;;) {
    if (gen !== D.gen) return;
    let msgs = [];
    try { ({ msgs } = await api('wrtcPoll', creds())); } catch (e) { if (e.status === 401) { stopDirect(); await renew().catch(() => {}); return setTimeout(startDirect, 2000); } }
    for (const m of Array.isArray(msgs) ? msgs : []) {
      const d = m.data || {};
      try {
        if (d.sdp) {
          await pc.setRemoteDescription(d.sdp);
          if (d.sdp.type === 'offer') { await pc.setLocalDescription(); await api('wrtcSignal', { ...creds(), data: { sdp: pc.localDescription } }); }
        } else if (d.candidate) await pc.addIceCandidate(d.candidate).catch(() => {});
        else if (d.bye) { stopDirect(); D.state = 'idle'; render(W.info); return setTimeout(startDirect, 5000); }
      } catch (err) { console.warn('direct signal', err); }
    }
    await new Promise((res) => setTimeout(res, D.state === 'live' ? 5000 : 400));
  }
}

function stopDirect() {
  const D = W.direct; D.gen++;
  try { D.pc?.close(); } catch {}
  D.pc = null; D.video = null; D.connectedAt = 0; W.statsPrev = null;
  if (D.state !== 'off' && D.state !== 'full') D.state = 'idle';
}

function setMuted(m) {
  const v = W.direct.video; if (!v) return;
  v.muted = m; if (!m) v.play().catch(() => {});
  $('#wUnmute').hidden = !m || W.source !== 'direct';
  $('#wMute use').setAttribute('href', '/icons.svg#i-volume-' + (m ? 'x' : '2'));
  $('#wMute').setAttribute('aria-label', m ? 'Unmute (M)' : 'Mute (M)');
}
$('#wUnmute').onclick = () => setMuted(false);
$('#wMute').onclick = () => setMuted(!W.direct.video?.muted);
$('#wVol').oninput = (e) => { const v = W.direct.video; if (!v) return; v.volume = Number(e.target.value); setMuted(v.volume === 0); };
$('#wPip').hidden = !document.pictureInPictureEnabled;
$('#wPip').onclick = async () => { try { if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await W.direct.video?.requestPictureInPicture(); } catch {} };

function setTheater(on, remember = false) {
  const next = typeof on === 'boolean' ? on : !$('#wv').classList.contains('theater');
  $('#wv').classList.toggle('theater', next);
  $('#wTheaterBtn')?.setAttribute('aria-pressed', String(next));
  $('#wExitTheater').hidden = !next;
  if (remember) store.set('wTheater', next);
}
if ($('#wTheaterBtn')) $('#wTheaterBtn').onclick = () => setTheater(null, true);
/**
 * Theater mode is strictly opt-in: never hide the top bar (Sign in, Theme, Share, Title, Host Details)
 * on first load of a gamer stream. Respect the viewer's saved preference if they chose theater explicitly.
 */
function applyModeTheater(type) {
  if (type !== 'gamer' || W.theaterApplied) return;
  W.theaterApplied = true;
  if (store.get('wTheater', null) === true) setTheater(true);
}

let beforeExpanded = null;
function restoreExpanded() {
  const previous = beforeExpanded; beforeExpanded = null;
  setTheater(previous?.theater || false);
  if (previous) setFill(previous.fill);
  if (!previous?.theater) $('#wTheaterBtn')?.focus();
}
async function exitExpanded() {
  if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch {} }
  if (!document.fullscreenElement) {
    if (beforeExpanded) restoreExpanded();
    else { setTheater(false, true); $('#wTheaterBtn')?.focus(); }
  }
}
$('#wExitTheater').onclick = exitExpanded;
$('#wFull').onclick = async () => {
  if (document.fullscreenElement) return exitExpanded();
  beforeExpanded = { theater: $('#wv').classList.contains('theater'), fill: $('#wPlayerWrap').classList.contains('fill') };
  setTheater(true);
  if (!$('#wv').requestFullscreen) { beforeExpanded = null; return; }
  try { await $('#wv').requestFullscreen(); } catch { beforeExpanded = null; }
};
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement) setTheater(true);
  else if (beforeExpanded) restoreExpanded();
});
function toggleKeysPop() {} // removed redundant keyboard-help popover; shortcuts remain.
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!$('#wStatsPop').hidden) toggleStatsPop(false);
    if (!$('#wDrawerWrap').hidden) openHostDrawer(false);
    if ($('#wv').classList.contains('theater') && !document.fullscreenElement) setTheater(false, true);
  }
});

const wNarrow = matchMedia('(max-width: 900px)');
function setAmbient(stream) {
  const a = $('#wAmbientVid'); if (!a) return;
  if (wNarrow.matches || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    a.srcObject = null; $('#wv').classList.remove('glow'); return;
  }
  a.srcObject = stream || null; $('#wv').classList.toggle('glow', !!stream);
  if (stream) a.play().catch(() => {});
}

function toggleChat() {
  const focusWasInChat = $('#wChat')?.contains(document.activeElement);
  const off = $('#wv').classList.toggle('no-chat');
  $('#wChatToggle').setAttribute('aria-pressed', String(off));
  $('#wChatToggle').setAttribute('aria-label', off ? 'Show chat (C)' : 'Hide chat (C)');
  store.set('noChat', off);
  // If an explicit collapse hid the focused chat control, keep keyboard users on its visible reopen button.
  const reopen = $('#wChatReopen');
  if (off && focusWasInChat && reopen?.getClientRects().length) reopen.focus({ preventScroll: true });
}
$('#wChatToggle').onclick = toggleChat;
$('#wChatCollapse').onclick = toggleChat;
$('#wChatReopen').onclick = () => { toggleChat(); $('#wUnread').hidden = true; $('#wUnread').textContent = ''; $('#wText')?.focus(); };
if (store.get('noChat', false) && innerWidth > 900) toggleChat();

$('#wPlayerWrap').addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'mouse') {
    $('#wPlayerWrap').classList.add('show-ctrls');
    clearTimeout(W.ctrlT);
    W.ctrlT = setTimeout(() => $('#wPlayerWrap').classList.remove('show-ctrls'), 3500);
  }
});
addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || document.querySelector('dialog[open]')) return;
  const k = (e.key || '').toLowerCase();
  if (k === 'f') { e.preventDefault(); $('#wFull').click(); }
  else if (k === 'm') { e.preventDefault(); setMuted(!W.direct.video?.muted); }
  else if (k === 'c') { e.preventDefault(); toggleChat(); }
  else if (k === 'i') { e.preventDefault(); openHostDrawer($('#wDrawerWrap').hidden); }
  else if (k === 't') { e.preventDefault(); setTheater(); }
  else if (k === 'h') { e.preventDefault(); sendReact('❤️'); }
});

// ---------------------------------------------------------------- Stream Stats HUD (Bitrate, Resolution/FPS, Latency, Loss, Uptime) → ./watch-stats.js
statsHud = createStatsHud({
  $, code, W, get sess() { return sess; }, creds, clockText, toggleKeysPop
});
function toggleStatsPop(...args) { return statsHud?.toggleStatsPop?.(...args); }
function updateHudUptime(...args) { return statsHud?.updateHudUptime?.(...args); }
function syncHudShell(...args) { return statsHud?.syncHudShell?.(...args); }

// ---------------------------------------------------------------- reactions (the heart on the player) & live hype pulse

function floatOne(e) {
  const s = document.createElement('span');
  s.textContent = e;
  s.style.right = 14 + Math.random() * 52 + 'px';
  $('#wFloats').append(s);
  setTimeout(() => s.remove(), 2600);
}

function floatReacts(r) {
  if (!r) return;
  const prev = W.lastReacts; W.lastReacts = r;
  if (!prev) return;
  for (const e of REACTS) {
    const n = Math.min(4, Math.max(0, (r[e] || 0) - (prev[e] || 0) - (W.mine[e] || 0)));
    for (let i = 0; i < n; i++) setTimeout(() => floatOne(e), i * 220);
  }
  W.mine = {};
}
W.mine = {};

function sendReact(e) {
  floatOne(e);
  (W.lastMyReactAt ||= {})[e] = Date.now();
  W.mine[e] = (W.mine[e] || 0) + 1;
  W.reactMomentum = Math.min(35, W.reactMomentum + 2);
  renderHype(W.info || {});
  renderMoodMeter(W.info || {});

  W.combo = W.comboE === e && Date.now() - W.comboT < 1200 ? W.combo + 1 : 1;
  W.comboE = e; W.comboT = Date.now();
  const c = $('#wCombo');
  if (W.combo > 1) {
    c.hidden = false; c.textContent = `${e} ×${W.combo}`;
    c.style.animation = 'none'; void c.offsetWidth; c.style.animation = '';
  }
  clearTimeout(W.comboHide); W.comboHide = setTimeout(() => { c.hidden = true; }, 1300);

  // Preserve each tapped emoji while keeping the existing five-per-window cap.
  W.pendingReacts ||= [];
  if (W.pendingReacts.length < 5) W.pendingReacts.push(e);
  if (W.reactT) return;
  W.reactT = setTimeout(async () => {
    W.reactT = null;
    const pending = W.pendingReacts;
    W.pendingReacts = [];
    try { await ensureSession(); for (const emoji of pending) await api('wsend', { ...creds(), type: 'react', emoji }); awardXp(1); } catch {}
  }, 600);
}

/* React momentum decay runs in the unified 1s Watch heartbeat below. */

$('#wHeart').onclick = () => sendReact('❤️');
$('#wHeart').oncontextmenu = (ev) => { ev.preventDefault(); $('#wReactPick').hidden = !$('#wReactPick').hidden; };
{
  let hold = 0;
  $('#wHeart').addEventListener('pointerdown', () => { hold = setTimeout(() => { $('#wReactPick').hidden = false; }, 450); });
  for (const ev of ['pointerup', 'pointerleave']) $('#wHeart').addEventListener(ev, () => clearTimeout(hold));
}
replaceKids($('#wReactPick'), ...REACTS.map((e) => {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = e; b.setAttribute('aria-label', 'React ' + e);
  b.onclick = () => { sendReact(e); $('#wReactPick').hidden = true; };
  return b;
}));

function renderHype(info) {
  // Merged into the single Room meter via renderMoodMeter; keep hype boost responsive.
  if (W.reactMomentum > 0) renderMoodMeter(info);
}

// ---------------------------------------------------------------- chat
function showErr(sel, msg) { const e = $(sel); e.textContent = msg || ''; e.hidden = !msg; }
function renderMe() {
  const me = $('#wMe');
  if (me) {
    if (STUDIO_CHAT) {
      me.hidden = true;
    } else {
      me.hidden = false;
      const nm = ACCT?.user?.name || (sess?.named ? sess.name : '');
      me.textContent = nm || 'Sign in';
      me.classList.toggle('signed', !!(ACCT?.user || sess?.named));
    }
  }
  const canChat = !!(ACCT?.user || sess?.named || STUDIO_CHAT);
  $('.wv-composer').hidden = false;
  $('.wv-composer').classList.toggle('needs-sign-in', !canChat);
  $('#wSamBtn').hidden = true;
  $('#wText').readOnly = !canChat;
  if (!canChat) $('#wText').placeholder = 'Sign in to chat';
  else if ($('#wText').placeholder === 'Sign in to chat') $('#wText').placeholder = 'Say something…';
  $('#wSend').disabled = false;
  renderWatchAccount();
}
function renderWatchAccount() {
  const btn = $('#wAcctBtn');
  if (!btn) return;
  const u = ACCT?.user;
  const av = $('#wAcctAv'), lbl = $('#wAcctLabel'), popAv = $('#wAcctPopAv');
  btn.classList.toggle('signed', !!u);
  btn.setAttribute('aria-label', u ? `Account: ${u.name || 'Signed in'}` : 'Sign in');
  btn.setAttribute('aria-haspopup', u ? 'menu' : 'dialog');
  if (lbl) lbl.textContent = u ? (u.name || 'Account') : 'Sign in';
  const applyAv = (el) => {
    if (!el) return;
    if (u?.avatar) {
      el.textContent = '';
      el.style.backgroundImage = `url("${u.avatar}")`;
      el.style.backgroundColor = 'transparent';
    } else {
      el.style.backgroundImage = '';
      el.textContent = u ? initialsOf(u.name || u.email || 'A') : '';
      el.style.backgroundColor = u ? nameColor(u.name || u.email || 'A') : '';
    }
  };
  applyAv(av);
  applyAv(popAv);
  if ($('#wAcctPopName')) $('#wAcctPopName').textContent = u?.name || 'Account';
  if ($('#wAcctPopEmail')) $('#wAcctPopEmail').textContent = u?.email || '';
  if (!u && $('#wAcctPop')) { $('#wAcctPop').hidden = true; btn.setAttribute('aria-expanded', 'false'); }
}

let naming = null;
async function setName(name) {
  naming = (async () => {
    await ensureSession();
    sess = { ...(await api('whello', { ...creds(), name, ...acctBody() })), named: true };
    store.set('sess:' + code, sess); store.set('name', name); renderMe();
  })();
  try { await naming; } finally { naming = null; }
}
async function submitGuestBar() {
  const name = $('#wName').value.trim();
  if (!name) return showErr('#wNameErr', 'Enter a name.');
  showErr('#wNameErr', '');
  $('#wGuestBar').hidden = true;
  $('#wMe').textContent = name;
  $('#wText').focus();
  try { await setName(name); const next = W.guestThen; W.guestThen = null; next?.(); }
  catch (err) { renderMe(); showErr('#wNameErr', err.message); $('#wGuestBar').hidden = false; $('#wName').focus(); }
}
$('#wGuestSave')?.addEventListener('click', submitGuestBar);
$('#wGuestCancel')?.addEventListener('click', () => { $('#wGuestBar').hidden = true; showErr('#wNameErr', ''); W.guestThen = null; $('#wText').focus(); });
$('#wName')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); submitGuestBar(); }
  else if (e.key === 'Escape') { e.preventDefault(); $('#wGuestCancel')?.click(); }
});
$('#wText').addEventListener('pointerdown', e => { if ($('#wText').readOnly) { e.preventDefault(); $('#wAcctBtn').click(); } });
$('#wText').addEventListener('keydown', e => { if ($('#wText').readOnly && (e.key.length === 1 || e.key === 'Enter')) { e.preventDefault(); $('#wAcctBtn').click(); } });
// The feed can deliver the server's message before the POST response. Merge by
// the real message ID instead of appending the same successful send twice.
function appendOwnWatchMessage(item) {
  const log = $('#wMsgs');
  if (!W.recentChat.some(m => m.id === item.id)) W.recentChat = [...W.recentChat, item].slice(-80);
  if (!log.querySelector(`[data-id="${cssEsc(item.id)}"]`)) log.append(msgEl(item));
  log.scrollTop = log.scrollHeight;
}
$('#wCompose').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('#wText').readOnly) { $('#wAcctBtn').click(); return; }
  const draft = $('#wText').value, revision = watchDraftRevision;
  const text = draft.trim();
  if (!text) return;
  showErr('#wErr', '');
  if (!ACCT.user && !sess?.named) {
    if (STUDIO_CHAT) {
      await acctBootP.catch(() => {});
      if (ACCT.user) await joinSigned();
      else {
        const fallbackName = String(store.get('name', '') || W.info?.host?.name || 'Host').trim() || 'Host';
        await setName(fallbackName);
      }
    } else {
      ACCT.then = () => $('#wCompose').requestSubmit();
      return openSignIn();
    }
  }
  try {
    if (ACCT.user && !sess?.signed) await joinSigned();
    if (naming) await naming.catch(() => {});
    await ensureSession(); renderMe();
    if (/^@sam\b/i.test(text)) return showErr('#wErr', 'Dojo is not connected. Ask the host in regular chat.');
    if (W.reward) return spendReward(text);
    const asking = $('#wAsk').getAttribute('aria-pressed') === 'true';
    const re = W.reply ? { n: W.reply.name, t: String(W.reply.text || '').slice(0, 80) } : undefined;
    const qaItem = asking && W.modeType === 'shopping' ? W.activeItem : null;
    const r = await api('wsend', {
      ...creds(),
      type: asking ? 'question' : 'chat',
      text,
      re,
      ...(qaItem ? { itemId: qaItem.id || '', itemTitle: qaItem.title || '' } : {}),
    });
    setReply(null);
    if (asking) { setAsk(false); toast('Question sent. The host sees it highlighted.'); }
    // An acknowledged send must not erase a newer draft, including a retyped identical message.
    if (watchDraftRevision === revision && $('#wText').value === draft) $('#wText').value = '';
    W.shown.add(r.id + ':');
    const item = {
      id: r.id, name: sess.name, text, ts: Date.now(), q: asking, av: ACCT.av, re,
      ...(qaItem ? { itemId: qaItem.id || '', itemTitle: qaItem.title || '' } : {}),
    };
    appendOwnWatchMessage(item);
    if (typeof r.xp === 'number') syncUnifiedXp(r.xp, { server: true, bump: true });
    else awardXp(2);
    renderMoodMeter(W.info);
    if (W.modeType === 'shopping') renderShopQa(W.info);
  } catch (err) {
    if (err.status === 401) { await renew().catch(() => {}); return showErr('#wErr', 'Your chat session ended. Send again.'); }
    showErr('#wErr', err.message);
  }
});

async function submitQuestion(text, product) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return false;
  if (!ACCT.user && !sess?.named) {
    ACCT.then = () => submitQuestion(cleanText, product);
    openSignIn();
    return false;
  }
  try {
    if (ACCT.user && !sess?.signed) await joinSigned();
    await ensureSession(); renderMe();
    const r = await api('wsend', {
      ...creds(),
      type: 'question',
      text: cleanText,
      ...(product ? { itemId: product.id || '', itemTitle: product.title || '' } : {}),
    });
    W.shown.add(r.id + ':');
    const item = {
      id: r.id, name: sess.name, text: cleanText, ts: Date.now(), q: true, av: ACCT.av,
      ...(product ? { itemId: product.id || '', itemTitle: product.title || '' } : {}),
    };
    appendOwnWatchMessage(item);
    if (typeof r.xp === 'number') syncUnifiedXp(r.xp, { server: true, bump: true });
    else awardXp(2);
    renderMoodMeter(W.info);
    renderShopQa(W.info, true);
    toast('Question sent to the host.');
    return true;
  } catch (err) {
    if (err.status === 401) { await renew().catch(() => {}); toast('Chat session refreshed — tap Ask host again.', true); }
    else toast(err.message || 'Could not send question.', true);
    return false;
  }
}

// ---------------------------------------------------------------- Spend XP: highlighted message, song request, or custom host rewards
const DEFAULT_REWARDS = [
  { id: 'highlight', label: 'Highlight message', cost: 100, icon: '✨', hint: 'Your message, highlighted for everyone', enabled: true },
  { id: 'song', label: 'Request a song', cost: 250, icon: '🎵', hint: 'Artist and song', enabled: true },
];
function activeRewards(info = W.info) {
  if (info?.watch?.rewards === false) return [];
  const raw = Array.isArray(info?.watch?.xpRewards) && info.watch.xpRewards.length ? info.watch.xpRewards : DEFAULT_REWARDS;
  return raw.filter((r) => r && r.enabled !== false);
}
function rewardMap(info = W.info) {
  return Object.fromEntries(activeRewards(info).map((r) => [r.id, r]));
}
function syncUnifiedXp(val, { server = true, bump = false } = {}) {
  const n = Math.max(0, Math.round(Number(val) || 0));
  W.xp = n;
  if (server) W.serverXp = n;
  store.set('xp:' + code, n);
  const label = `${n.toLocaleString()} XP`;
  const badge = $('#wXpBadge');
  if (badge) {
    badge.textContent = label;
    if (bump) { badge.classList.remove('bump'); void badge.offsetWidth; badge.classList.add('bump'); }
  }
  const srv = $('#wXpServer');
  if (srv) srv.textContent = sess?.named ? label : 'Sign in to keep your XP';
  renderPartyMe();
  const px = $('#wPtXp');
  if (px && bump) { px.classList.remove('bump'); void px.offsetWidth; px.classList.add('bump'); }
}
function renderRewards(info) {
  const box = $('#wRewards');
  if (!box) return;
  const list = activeRewards(info);
  box.hidden = !info?.found || !list.length;
  if (box.hidden) {
    if (W.reward) setReward(null);
    return;
  }
  const wrap = box.querySelector('.wv-rewards-list');
  if (!wrap) return;
  const key = JSON.stringify(list.map((r) => [r.id, r.icon, r.label, r.cost]));
  if (wrap.dataset.k !== key) {
    wrap.dataset.k = key;
    replaceKids(wrap, ...list.map((r) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'wv-reward' + (W.reward === r.id ? ' on' : '');
      b.dataset.reward = r.id;
      const ic = document.createElement('span'); ic.setAttribute('aria-hidden', 'true'); ic.textContent = r.icon || '✨';
      const nm = document.createElement('b'); nm.textContent = r.label || 'Reward';
      const cost = document.createElement('em'); cost.className = 'num'; cost.textContent = `${Number(r.cost) || 0} XP`;
      b.append(ic, nm, cost);
      return b;
    }));
  }
  if (W.reward && !list.some((r) => r.id === W.reward)) setReward(null);
}
function setReward(r) {
  const rw = r ? rewardMap()[r] : null;
  W.reward = rw ? rw.id : null;
  $('#wRewardChip').hidden = !rw;
  if (rw) {
    $('#wRewardChipText').textContent = `${rw.icon || '✨'} ${rw.label} · ${rw.cost} XP`;
    $('#wText').placeholder = rw.hint || 'Write your message…';
    $('#wText').focus();
  } else {
    $('#wText').placeholder = 'Say something…';
  }
  $$('#wRewards .wv-reward').forEach((b) => b.classList.toggle('on', b.dataset.reward === W.reward));
}
async function refreshXp() {
  if (!sess?.named) { $('#wXpServer').textContent = 'Sign in to keep your XP'; renderPartyMe(); return; }
  try {
    const r = await api('wxp', creds());
    syncUnifiedXp(Number(r.xp) || 0, { server: true });
    if ($('#wPtXp')) $('#wPtXp').title = 'Your banked show XP';
  } catch {}
}
async function spendReward(text) {
  const used = W.reward;
  try {
    const r = await api('wspend', { ...creds(), reward: used, text });
    $('#wText').value = '';
    W.shown.add(r.msg.id + ':');
    W.recentChat = [...W.recentChat, r.msg].slice(-80);
    $('#wMsgs').append(msgEl(r.msg)); $('#wMsgs').scrollTop = $('#wMsgs').scrollHeight;
    toast(used === 'song' ? 'Song request sent to the host.' : used === 'highlight' ? 'Your message is highlighted.' : 'Reward redeemed.');
    setReward(null);
    syncUnifiedXp(Number(r.xp) || 0, { server: true, bump: true });
  } catch (err) { showErr('#wErr', err.message); }
}
$('#wRewards')?.addEventListener('click', async (ev) => {
  const b = ev.target.closest('.wv-reward');
  if (!b) return;
  const id = b.dataset.reward;
  if (W.reward === id) return setReward(null);
  await ensureSession().catch(() => {});
  if (!sess?.named) {
    if (STUDIO_CHAT) {
      await acctBootP.catch(() => {});
      if (ACCT.user) await joinSigned().catch(() => {});
      else await setName(String(store.get('name', '') || W.info?.host?.name || 'Host').trim() || 'Host').catch(() => {});
    } else {
      ACCT.then = () => $(`#wRewards .wv-reward[data-reward="${cssEsc(id)}"]`)?.click();
      return openSignIn();
    }
  }
  setReward(id); setTab('chat'); refreshXp();
});
$('#wRewardChipX').onclick = () => setReward(null);
setInterval(() => { if (!document.hidden && sess?.named) refreshXp(); }, 30000);
setTimeout(refreshXp, 2500);

// ---------------------------------------------------------------- Sam in the chat
// Anyone can @Sam in chat (or tap Ask Sam): the question and Sam's answer show for everyone. Sam answers from what
// the show has told it (about, links, what's next, captions, recent chat) and explains how the page works.
async function askSam(text) {
  const thinking = document.createElement('li'); thinking.className = 'row sam thinking'; thinking.dataset.id = 'sam-thinking';
  thinking.innerHTML = '<span class="wv-av sam" aria-hidden="true">✦</span><div><div class="wv-mh"><b>Sam</b><span class="wv-host-pill ai">AI</span></div><span class="wv-typing" aria-label="Sam is thinking"><i></i><i></i><i></i></span></div>';
  $('#wMsgs').append(thinking); $('#wMsgs').scrollTop = $('#wMsgs').scrollHeight;
  $('#wText').value = '';
  try {
    const r = await api('wsam', { ...creds(), text });
    thinking.remove();
    for (const m of [r.ask, r.reply]) { if (!m) continue; W.shown.add(m.id + ':'); W.recentChat = [...W.recentChat, m].slice(-80); $('#wMsgs').append(msgEl(m)); }
    $('#wMsgs').scrollTop = $('#wMsgs').scrollHeight;
    awardXp(2);
  } catch (err) {
    thinking.remove();
    $('#wText').value = text;
    if (err.status === 401) { await renew().catch(() => {}); return showErr('#wErr', 'Your chat session ended. Send again.'); }
    showErr('#wErr', err.message);
  }
}

$('#wSamBtn').onclick = () => { const t = $('#wText'); if (!/^@sam\b/i.test(t.value)) t.value = '@Sam ' + t.value.replace(/^\s+/, ''); t.focus(); t.setSelectionRange(t.value.length, t.value.length); };

// ---------------------------------------------------------------- the chat never starts empty
// The first message is always the streamer's welcome (pinned at the top), then Sam says hi, with one-tap starters.
function renderWelcome(info) {
  const box = $('#wMsgs'); if (!box) return;
  const on = !!info?.found;
  let wrap = box.querySelector('li[data-id="pin-welcome"]');
  if (!on) { wrap?.remove(); box.querySelector('li[data-id="pin-sam"]')?.remove(); box.querySelector('li.starters')?.remove(); return; }
  const host = info.host?.name || 'The host';
  const text = (info.watch?.about || '').trim();
  const key = host + '|' + text;
  if (wrap?.dataset.k === key) return;
  wrap?.remove(); box.querySelector('li[data-id="pin-sam"]')?.remove(); box.querySelector('li.starters')?.remove();
  wrap = text ? msgEl({ id: 'pin-welcome', name: host, text, ts: Date.now(), host: true, av: info.host?.av || '' }) : null;
  if (wrap) { wrap.classList.add('welcome'); wrap.dataset.k = key; }
  if (wrap) box.prepend(wrap);
}

// ---------------------------------------------------------------- super chats (single unified inline tray) → ./watch-superchat.js
superChat = createSuperChat({
  $, $$, ACCT, W, get sess() { return sess; }, api, creds, toast, ensureSession, poll, showErr, awardXp, joinSigned, openSignIn
});
const { tierOf } = superChat;
// The "Your watch page" QR card on stage links here with ?tip=1: open the tip tray as soon as tips are on.
if (new URLSearchParams(location.search).get('tip') === '1') {
  const t0 = Date.now(), tick = setInterval(() => {
    if (W.info?.watch?.supers) { clearInterval(tick); superChat?.openTipDock?.(); }
    else if (Date.now() - t0 > 20000) clearInterval(tick);
  }, 400);
}
function openTipDock(...args) { return superChat?.openTipDock?.(...args); }
function closeTipDock(...args) { return superChat?.closeTipDock?.(...args); }
function loadStripe(...args) { return superChat?.loadStripe?.(...args); }

// Start: the room, the direct video, real-time push, and the live clock.
renderMe();
if (code) {
  poll();
  startDirect();
  const readPing = (r) => {
    const q = r?.queue || null;
    const was = [W.called, W.accepted, W.lobby].join('|');
    W.called = q?.status === 'called';
    W.accepted = q?.status === 'accepted';
    W.lobby = q?.lobby || '';
    W.qgame = q?.game || '';
    if (q && q.status !== 'waiting') W.queued = true;
    if ([W.called, W.accepted, W.lobby].join('|') !== was) renderInteractive(W.info);
  };
  // Presence doubles as the queue channel, so it runs faster while someone is waiting their turn: being told
  // "you're up" half a minute late is no use to a player. Only queued viewers pay for it.
  const pingGap = () => (W.queued && !W.accepted ? 5000 : 30000);
  let pingTimer = 0;
  const ping = () => {
    if (sess) api('wping', creds()).then(readPing).catch(() => {});
    if ($('#wLive').hidden === false && W.info?.live?.since) $('#wLiveText').textContent = 'Live · ' + clockText(W.info.live.since);
    clearTimeout(pingTimer);
    pingTimer = setTimeout(ping, pingGap());
  };
  ping();
} else queueMicrotask(() => render({ found: false }));
// ---------------------------------------------------------------- Host Drawer & Tabs (Chat | Stage | Shop)
function openHostDrawer(on) {
  const wrap = $('#wDrawerWrap');
  if (!wrap) return;
  const wasOpen = !wrap.hidden;
  wrap.hidden = !on;
  $('#wInfoBtn')?.setAttribute('aria-expanded', String(!!on));
  if (on) $('#wDrawerClose')?.focus();
  else if (wasOpen) $('#wInfoBtn')?.focus();
}
$('#wInfoBtn').onclick = () => openHostDrawer($('#wDrawerWrap').hidden);
$('#wDrawerClose').onclick = () => openHostDrawer(false);
$('#wDrawerBack').onclick = () => openHostDrawer(false);
$('#wHostDrawer').addEventListener('keydown', e => {
  if (e.key !== 'Tab') return;
  const focusable = [...$('#wHostDrawer').querySelectorAll('button:not([disabled]),a[href],input,select,[tabindex="0"]')].filter(el => el.offsetWidth && el.offsetHeight);
  if (!focusable.length) return;
  const first = focusable[0], last = focusable[focusable.length-1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});


function syncRailStrip() {
  const info = W.info || {};
  const on = !!info.found;
  const pin = on ? (info.watch?.pin || '') : '';
  const alertOpen = !$('#wStageAlert').hidden;
  const pinBtn = $('#wPinMiniBtn'), hereBtn = $('#wHereMiniBtn');
  if (pinBtn) {
    pinBtn.hidden = alertOpen || !pin;
    if (pin && $('#wPinMiniTxt')) $('#wPinMiniTxt').textContent = pin;
  }
  const n = on ? info.viewers || 0 : 0;
  if (hereBtn) {
    hereBtn.hidden = alertOpen || !!pin || n < 1;
    if (n >= 1 && $('#wHereMiniN')) $('#wHereMiniN').textContent = `${n.toLocaleString()} watching`;
  }
}

// Touch screens have no hover: tap a message to show its reply / report / mute buttons; tap again to close.
$('#wMsgs')?.addEventListener('click', (e) => {
  if (!matchMedia('(hover: none)').matches || e.target.closest('button, a, input, audio, video')) return;
  const li = e.target.closest('li.row'); if (!li) return;
  const was = li.classList.contains('acts-open');
  document.querySelectorAll('#wMsgs li.acts-open').forEach((x) => x.classList.remove('acts-open'));
  li.classList.toggle('acts-open', !was);
});

function setTab(tab) {
  tab = tab === true ? 'about' : tab === false ? 'chat' : tab;
  W.tab = tab;
  $('#wChat').classList.toggle('about', tab === 'about');
  $('#wChat').classList.toggle('shop', tab === 'shop');
  $('#wChat').classList.toggle('stage', tab === 'stage');
  $('#wChat').classList.toggle('pulse', tab === 'pulse');
  $('#wAbout').hidden = tab !== 'about';
  $('#wShop').hidden = tab !== 'shop';
  $('#wStagePanel').hidden = tab !== 'stage';
  if ($('#wPulsePanel')) $('#wPulsePanel').hidden = tab !== 'pulse';
  for (const [id, t] of [['#wTabChat', 'chat'], ['#wTabStage', 'stage'], ['#wTabPulse', 'pulse'], ['#wTabShop', 'shop'], ['#wTabAbout', 'about']]) {
    const btn = $(id); if (btn) { if (btn.getAttribute('role') === 'tab') { btn.setAttribute('aria-selected', String(tab === t)); btn.tabIndex = tab === t || (t === 'chat' && !['chat','shop'].includes(tab)) ? 0 : -1; } else btn.setAttribute('aria-pressed', String(tab === t)); }
  }
  if (tab === 'stage') $('#wStageAlert').hidden = true;
  syncRailStrip();
}
// Existing show data and actions remain accessible via the secondary Show tools panel.
const moreShow = $('#wMoreShowContent');
for (const id of ['wGameStrip','wGamerBar','wTimeline','wGamerDeck','wBelowHub','wDealsBar','wReplayPanel','wSchedulePanel','wActs','wSponsorSlot']) {
  const el = $('#'+id); if (el) moreShow.append(el);
}
$('#wTabChat').onclick = () => setTab('chat');
$('#wTabStage').onclick = () => setTab('stage');
if ($('#wTabPulse')) $('#wTabPulse').onclick = () => setTab('pulse');
$('#wTabShop').onclick = () => setTab('shop');
$('.wv-tabs')?.addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  const tabs = [...document.querySelectorAll('.wv-tabs [role="tab"]')].filter(b => !b.hidden && b.offsetWidth);
  const i = tabs.indexOf(document.activeElement); if (i < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs[tabs.length - 1] : tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
  next.focus(); next.click();
});
$('#wTabAbout').onclick = () => setTab('about');
$('#wAboutShare').onclick = () => $('#wShare').click();
$('#wStageAlertGo').onclick = () => setTab('stage');
$('#wStageAlertX').onclick = () => { W.dismissedAlertKey = $('#wStageAlert').dataset.key || ''; $('#wStageAlert').hidden = true; syncRailStrip(); };
if ($('#wPinMiniBtn')) $('#wPinMiniBtn').onclick = () => setTab('pulse');
if ($('#wHereMiniBtn')) $('#wHereMiniBtn').onclick = () => setTab('pulse');

function updateStageStatus(info) {
  const cards = $('#wCards').children.length;
  const badge = $('#wStageBadge');
  badge.hidden = cards === 0;
  badge.textContent = String(cards);
  const sale = info?.shop?.sale && info.shop.sale.until > Date.now() ? info.shop.sale : null;
  badge.hidden = cards === 0 && !sale && !W.called;
  badge.textContent = cards ? String(cards) : (sale || W.called ? '!' : '');
  badge.classList.toggle('hot', !!(sale || W.called));

  // Surface a slim one-line banner in Chat when something active is happening on Stage
  let msg = '', alertKey = '';
  if (W.called) { msg = '🎮 You’re up next! Open Stage to join.'; alertKey = 'called'; }
  else if (sale) { msg = `⚡ Flash sale active${sale.pct ? ` (${sale.pct}% off)` : ''}`; alertKey = 'sale:' + sale.id + ':' + sale.until; }
  else if (info?.poll && info.poll.until > Date.now()) { msg = `📊 ${info.poll.q}`; alertKey = 'poll:' + info.poll.id; }
  else if (info?.queue?.open) { msg = `🎮 Play-with-me queue is open (${info.queue.size})`; alertKey = 'queue:open'; }

  if (W.modeType === 'gamer' && alertKey !== 'called') msg = ''; // the play-along panel already shows it
  const alert = $('#wStageAlert');
  if (msg && W.tab === 'chat' && W.dismissedAlertKey !== alertKey) {
    alert.dataset.key = alertKey;
    $('#wStageAlertTxt').textContent = msg;
    alert.hidden = false;
  } else {
    alert.hidden = true;
  }
  syncRailStrip();
}

function renderAbout(info) {
  const w = info.watch || {};
  $('#wAboutTitle').textContent = info.title || 'Live show';
  const bits = [info.live?.on ? `Live for ${clockText(info.live.since)}` : W.direct.state === 'live' ? 'On air now' : 'Not on air', info.viewers ? `${info.viewers} watching` : ''].filter(Boolean);
  $('#wAboutMeta').textContent = bits.join(' · ');
  $('#wAboutText').textContent = w.about || 'The host hasn’t written a description yet.';
  const links = [...(w.links || []), ...((info.live?.on && info.live.links) || []).map((l) => ({ label: 'Also live on ' + nameOf(l), url: l.url }))];
  const key = JSON.stringify(links);
  if (W.aboutKey === key) return;
  W.aboutKey = key;
  replaceKids($('#wAboutLinks'), ...links.map((l) => {
    const li = document.createElement('li'), a = document.createElement('a');
    a.href = l.url; a.target = '_blank'; a.rel = 'noopener nofollow'; a.textContent = l.label;
    const host = document.createElement('span'); try { host.textContent = new URL(l.url).hostname.replace(/^www\./, ''); } catch {}
    a.append(host); li.append(a); return li;
  }));
}

// ---------------------------------------------------------------- Captions, Quality, Fill
W.cc = store.get('cc', false);
function renderCaps(info) {
  const onStage = !!info.capsOnStage, b = $('#wCC');
  b.disabled = onStage; b.setAttribute('aria-pressed', String(W.cc && !onStage));
  b.dataset.tip = onStage ? 'Captions are already on screen' : 'Captions';
  const line = (info.caps || []).slice(-1)[0];
  const show = W.cc && !onStage && line && Date.now() - line.ts < 9000;
  $('#wCaps').hidden = !show;
  if (show) {
    const span = document.createElement('span');
    span.textContent = line.text;
    replaceKids($('#wCaps'), Object.assign(document.createElement('b'), { textContent: line.name }), span);
    if (W.lang) applyLiveTranslation(span, line.text);
  }
}
$('#wCC').onclick = () => { W.cc = !W.cc; store.set('cc', W.cc); if (W.info) renderCaps(W.info); if (W.cc && !(W.info?.caps || []).length) toast('Captions show here when the host turns on live captions.'); };

const QUALS = ['auto', '720', '480', '360'];
W.q = store.get('quality', 'auto');
function setQuality(q) {
  W.q = q; store.set('quality', q);
  const label = q === 'auto' ? 'Quality · Auto' : `Quality · ${q}p`;
  $('#wQual').textContent = label;
  $('#wQual').setAttribute('aria-label', `${label} — switch video quality`);
  if (sess && W.direct.state === 'live') api('wrtcSignal', { ...creds(), data: { quality: q } }).catch(() => {});
}
$('#wQual').onclick = () => setQuality(QUALS[(QUALS.indexOf(W.q) + 1) % QUALS.length]);
setQuality(W.q);

function setFill(on) { $('#wPlayerWrap').classList.toggle('fill', on); $('#wFill').setAttribute('aria-pressed', String(on)); }
$('#wFill').onclick = () => {
  W.vertical = !$('#wv').classList.contains('vertical');
  if (innerHeight > innerWidth && innerWidth <= 900) renderVertical(W.info || {});
  else setFill(!$('#wPlayerWrap').classList.contains('fill'));
};

// ---------------------------------------------------------------- chat tools: likes, report, mute, emoji, @mentions
W.liked = new Set(store.get('liked:' + code, []));
W.muted = new Set(store.get('muted', []));
async function likeMsg(id, btn) {
  if (W.liked.has(id)) return;
  W.liked.add(id); store.set('liked:' + code, [...W.liked].slice(-300)); btn?.setAttribute('aria-pressed', 'true');
  const lk = $(`[data-id="${cssEsc(id)}"] .wv-like span`); if (lk) lk.textContent = String((Number(lk.textContent) || 0) + 1);
  try { await ensureSession(); await api('wsend', { ...creds(), type: 'like', msg: id }); } catch {}
}
async function deleteMsg(id, li) {
  if (!(await wConfirm('This removes the message for everyone in the chat.', { title: 'Delete message?', okText: 'Delete', danger: true }))) return;
  try { await ensureSession(); await api('wsend', { ...creds(), type: 'delete', msg: id }); li.remove(); W.recentChat = W.recentChat.filter((x) => x.id !== id); toast('Message deleted.'); }
  catch (e) { toast(e.message || 'Couldn’t delete that message.'); }
}
async function reportMsg(id, li) {
  if (!(await wConfirm('It will be hidden for you right away; several reports hide it for everyone.', { title: 'Report message?', okText: 'Report', danger: true }))) return;
  li.remove(); toast('Reported. Thanks for keeping the chat friendly.');
  try { await ensureSession(); await api('wsend', { ...creds(), type: 'report', msg: id }); } catch {}
}
function muteName(name) {
  W.muted.add(String(name).toLowerCase()); store.set('muted', [...W.muted]);
  for (const li of $$('#wMsgs li')) if (String(li.dataset.name).toLowerCase() === String(name).toLowerCase()) li.remove();
  toast(`You won’t see ${name}’s messages any more. Only you.`);
}
function setAsk(on) { $('#wAsk').setAttribute('aria-pressed', String(on)); $('#wText').placeholder = on ? 'Ask the host a question…' : 'Say something…'; }

// ---------------------------------------------------------------- raise your hand: join on camera or by voice
// The hand opens a small menu: join the show on camera, join by voice (a caller), leave a voice message, or ask in
// chat. Joining knocks on the studio's waiting room (the host hears a chime and sees "Raised hand"); once the host
// lets you in you get a Join now button that opens the studio with your pass, straight in, no second wait.
const HAND = { id: '', tok: '', mode: '', timer: 0, pass: '' };
function handDev() {
  let d = store.get('dev', '');
  if (!/^[a-f0-9]{24}$/.test(d)) { d = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join(''); store.set('dev', d); }
  return d;
}
function handMenu(open) {
  let m = $('#wHandMenu');
  if (!m) {
    m = document.createElement('div'); m.id = 'wHandMenu'; m.className = 'wv-handmenu'; m.setAttribute('role', 'menu'); m.hidden = true;
    const item = (icon, title, sub, fn) => {
      const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.className = 'wv-handitem';
      b.innerHTML = `<svg class="i sm" aria-hidden="true"><use href="/icons.svg#i-${icon}"/></svg><span><b></b><small></small></span>`;
      b.querySelector('b').textContent = title; b.querySelector('small').textContent = sub;
      b.onclick = () => { handMenu(false); fn(); };
      return b;
    };
    m.append(
      item('video', 'Join on camera', 'Ask to come on the show with video', () => raiseHand('camera')),
      item('phone', 'Join by voice', 'Call in with your mic, no camera', () => raiseHand('voice')),
      item('mic', 'Leave a voice message', 'Record up to 45 s for the host', () => voiceOpen()),
      item('message-square', 'Ask in chat', 'Your next message is a question', () => { setAsk(true); $('#wText').focus(); }),
    );
    $('#wAsk').closest('.wv-tools')?.append(m);
    addEventListener('pointerdown', (e) => { if (!m.hidden && !m.contains(e.target) && e.target !== $('#wAsk') && !$('#wAsk').contains(e.target)) handMenu(false); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && !m.hidden) handMenu(false); });
  }
  m.hidden = !open;
  $('#wAsk').setAttribute('aria-expanded', String(!!open));
  if (open) m.querySelector('button')?.focus();
}
$('#wAsk').setAttribute('aria-haspopup', 'menu');
$('#wAsk').setAttribute('aria-label', 'Raise your hand');
$('#wAsk').dataset.tip = 'Raise your hand';
$('#wAsk').onclick = () => {
  if (HAND.id) return handStatus(); // already waiting: show where things stand
  if ($('#wAsk').getAttribute('aria-pressed') === 'true') { setAsk(false); return; }
  handMenu($('#wHandMenu')?.hidden !== false);
};
function handBar(html, acts = []) {
  let bar = $('#wHandBar');
  if (!bar) { bar = document.createElement('div'); bar.id = 'wHandBar'; bar.className = 'wv-handbar'; bar.setAttribute('role', 'status'); $('#wMsgs').before(bar); }
  bar.hidden = !html;
  if (!html) return;
  bar.innerHTML = '<span class="wv-handbar-txt"></span><span class="wv-handbar-acts"></span>';
  bar.querySelector('.wv-handbar-txt').textContent = html;
  bar.querySelector('.wv-handbar-acts').append(...acts);
}
function handBtn(label, cls, fn) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn sm ' + cls; b.textContent = label; b.onclick = fn; return b; }
async function raiseHand(mode) {
  try {
    await ensureSession();
    if (!sess?.named) {
      if (STUDIO_CHAT) {
        await acctBootP.catch(() => {});
        if (ACCT.user) await joinSigned();
        else await setName(String(store.get('name', '') || W.info?.host?.name || 'Host').trim() || 'Host');
      } else if (ACCT.user) await joinSigned();
      else { ACCT.then = () => raiseHand(mode); return openSignIn(); }
    }
    const r = await api('knock', { studio: code, dev: handDev(), name: sess.name, callin: mode === 'voice', note: mode === 'voice' ? 'Raised hand · voice' : 'Raised hand · camera' });
    Object.assign(HAND, { id: r.id, tok: r.tok, mode, pass: '' });
    $('#wAsk').classList.add('raised');
    handStatus();
    clearInterval(HAND.timer); HAND.timer = setInterval(handPoll, 2500);
    toast(`Hand raised. ${W.info?.host?.name || 'The host'} sees it now.`);
  } catch (e) { toast(e.message, true); }
}
function handStatus() {
  if (HAND.pass) return handBar('You’re in! The host is bringing you on.', [handBtn('Join now', 'primary', handJoin), handBtn('Not now', 'ghost', handLower)]);
  if (HAND.id) return handBar(`✋ Hand raised to join ${HAND.mode === 'voice' ? 'by voice' : 'on camera'}. Waiting for the host…`, [handBtn('Lower hand', 'ghost', handLower)]);
  handBar('');
}
async function handPoll() {
  if (!HAND.id) return clearInterval(HAND.timer);
  try {
    const st = await api('knockPoll', { studio: code, id: HAND.id, tok: HAND.tok });
    if (st.status === 'admitted' && st.pass && !HAND.pass) {
      HAND.pass = st.pass; clearInterval(HAND.timer); handStatus();
      try { new Audio('data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=').play().catch(() => {}); } catch {}
      toast('You’re in! Tap Join now.');
    } else if (st.status === 'declined') {
      handReset(); toast('The host couldn’t take you right now. Try again later.');
    }
  } catch { handReset(); }
}
function handJoin() {
  const as = HAND.mode === 'voice' ? 'voice' : 'camera';
  window.open(`/c/${encodeURIComponent(code)}?pass=${encodeURIComponent(HAND.pass)}&as=${as}`, '_blank', 'noopener');
  handReset();
}
async function handLower() {
  if (HAND.id && !HAND.pass) api('knockCancel', { studio: code, id: HAND.id, tok: HAND.tok }).catch(() => {});
  handReset();
}
function handReset() { clearInterval(HAND.timer); Object.assign(HAND, { id: '', tok: '', mode: '', pass: '' }); $('#wAsk').classList.remove('raised'); handStatus(); }

const emoteSrc = (asset) => `/api/studio?action=wemote&studio=${encodeURIComponent(code)}&asset=${encodeURIComponent(asset)}`;
const emoteData = new Map();
new MutationObserver(() => {
  for (const im of $$('img.emote:not([data-ok]), .wv-picker img:not([data-ok])')) {
    im.dataset.ok = '1';
    const u = im.getAttribute('src'); if (typeof u !== 'string' || !u || u.startsWith('data:')) continue;
    if (!emoteData.has(u)) emoteData.set(u, fetch(u).then((r) => r.json()).then((j) => j.data).catch(() => ''));
    emoteData.get(u).then((d) => { if (d) im.src = d; });
  }
}).observe(document.body, { childList: true, subtree: true });

const EMOJI = ['😂', '🤣', '😍', '😮', '😢', '😡', '👍', '👎', '🙏', '👏', '🔥', '💯', '🎉', '❤️', '💀', '😎', '🤯', '🥶', '😱', '🤔', '👀', '✅', '❌', '⚡', '🏆', '🎮', '🕹️', '🎯', '💎', '🚀', '🍿', 'GG', 'W', 'L', 'POG', '🤝'];
function openPicker() {
  const box = $('#wPicker'), emotes = W.info?.emotes || [];
  const btn = (label, insert, img) => {
    const b = document.createElement('button'); b.type = 'button';
    if (img) { const i = document.createElement('img'); i.src = img; i.alt = label; b.append(i); } else b.textContent = label;
    b.title = label; b.onclick = () => insertText(insert);
    return b;
  };
  const parts = [];
  if (emotes.length) { const h = document.createElement('h3'); h.textContent = 'This show'; parts.push(h, ...emotes.map((e) => btn(`:${e.name}:`, `:${e.name}: `, emoteSrc(e.asset)))); const h2 = document.createElement('h3'); h2.textContent = 'Emoji'; parts.push(h2); }
  parts.push(...EMOJI.map((e) => btn(e, e.length > 2 ? e + ' ' : e)));
  replaceKids(box, ...parts); box.hidden = false; $('#wEmoji').setAttribute('aria-expanded', 'true');
}
function closePicker() { $('#wPicker').hidden = true; $('#wEmoji').setAttribute('aria-expanded', 'false'); }
function insertText(t) { const x = $('#wText'), at = x.selectionStart ?? x.value.length; x.value = x.value.slice(0, at) + t + x.value.slice(x.selectionEnd ?? at); x.focus(); x.selectionStart = x.selectionEnd = at + t.length; }
$('#wEmoji').onclick = (e) => { e.stopPropagation(); if ($('#wPicker').hidden) openPicker(); else closePicker(); };
function pickerEscape(e) {
  if (e.key !== 'Escape' || e.isComposing || $('#wPicker').hidden) return;
  const inPicker = $('#wPicker').contains(document.activeElement);
  e.preventDefault();
  e.stopPropagation();
  closePicker();
  if (inPicker && $('#wEmoji').getClientRects().length) $('#wEmoji').focus();
}
for (const el of [$('#wPicker'), $('#wEmoji'), $('#wText')]) el.addEventListener('keydown', pickerEscape);
document.addEventListener('click', (e) => { if (!e.target.closest('#wPicker, #wEmoji')) closePicker(); if (!e.target.closest('#wMentions, #wText')) $('#wMentions').hidden = true; });

$('#wText').addEventListener('input', () => {
  watchDraftRevision++;
  const x = $('#wText'), m = x.value.slice(0, x.selectionStart).match(/@([^\s@]{0,24})$/);
  const box = $('#wMentions');
  if (!m) { box.hidden = true; return; }
  const names = [...new Set([...$$('#wMsgs li[data-name]')].map((li) => li.dataset.name).reverse())].filter((n) => typeof n === 'string' && n !== sess?.name && n.toLowerCase().startsWith(m[1].toLowerCase())).slice(0, 6);
  if (!names.length) { box.hidden = true; return; }
  replaceKids(box, ...names.map((n) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = '@' + n;
    b.onclick = () => { const at = x.selectionStart; x.value = x.value.slice(0, at - m[0].length) + '@' + n + ' ' + x.value.slice(at); box.hidden = true; x.focus(); };
    return b;
  }));
  box.hidden = false;
});

// ---------------------------------------------------------------- Stage cards: Shop drop, Polls, Queue
function money(p) { return p || ''; }
function renderShopUI(info) {
  const sh = info.shop || {}, items = sh.items || [];
  const show = info.streamType === 'shopping' || items.length > 0 || !$('#wShopCheckout').hidden;
  $('#wTabShop').textContent = (!items.length && info.streamType !== 'shopping' && !$('#wShopCheckout').hidden) ? 'Checkout' : 'Products';
  $('#wTabShop').hidden = !show;
  if (!show && W.tab === 'shop') setTab('chat');
  $('#wShopNote').textContent = items.length ? items.length + ' products · ' + (sh.store || 'Seller catalogue') : 'Products appear here as the host adds them.';
  renderShopDrop(info);
  renderCatalogue(info);
  renderShopQa(info);
  deck?.refreshOpenBag?.(info);
}

function renderDealsBar(info) {
  const bar = $('#wDealsBar');
  if (!bar) return;
  const sh = info?.shop || {};
  const now = Date.now();
  const bundle = sh.bundle?.active ? sh.bundle : null;
  const coupons = (Array.isArray(sh.coupons) ? sh.coupons : []).filter((c) => c.active !== false && (!c.until || c.until > now));
  const key = JSON.stringify([bundle, coupons.map((c) => [c.code, c.pct, c.minItems, c.until])]);
  if (W.dealsKey === key) return;
  W.dealsKey = key;
  if (!bundle && !coupons.length) { bar.hidden = true; replaceKids(bar); return; }
  bar.hidden = false;
  const chips = [];
  if (bundle) {
    const chip = document.createElement('span');
    chip.className = 'wv-deal-chip bundle';
    chip.textContent = `🎁 ${bundle.label || 'Bundle & save'}: Buy ${bundle.minQty || 2}+, save ${bundle.pct}%`;
    chips.push(chip);
  }
  for (const c of coupons) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wv-deal-chip coupon';
    btn.dataset.coupon = c.code;
    btn.setAttribute('aria-label', `Copy coupon ${c.code} for ${c.pct}% off`);
    const codeTag = document.createElement('code'); codeTag.textContent = c.code;
    btn.append(`🏷 ${c.pct}% off${c.minItems > 1 ? ` (${c.minItems}+)` : ''} · `, codeTag);
    if (c.until > now) {
      const tm = document.createElement('small'); tm.className = 'num'; tm.dataset.until = String(c.until);
      btn.append(' · ', tm);
    }
    btn.onclick = () => {
      W.bagCoupon = c.code;
      store.set('bagCoupon', c.code);
      deck?.renderBagDrawer?.();
      navigator.clipboard?.writeText(c.code).then(() => toast(`Code ${c.code} copied & applied to your bag.`)).catch(() => toast(`Code ${c.code} applied to your bag.`));
    };
    chips.push(btn);
  }
  replaceKids(bar, ...chips);
}

function fmtReplayTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}
function renderReplayPanel(info) {
  const panel = $('#wReplayPanel');
  if (!panel) return;
  const rp = W.selectedReplay || info?.replay;
  const hasChapters = rp?.published && Array.isArray(rp.chapters) && rp.chapters.length > 0;
  if (!hasChapters) { panel.hidden = true; W.replayKey = ''; return; }
  const key = JSON.stringify([rp.publishedAt, rp.videoUrl, rp.title, rp.chapters.length, rp.chapters[0]?.id]);
  if (W.replayKey === key) return;
  W.replayKey = key;
  panel.hidden = false;
  if ($('#wReplayTitle')) $('#wReplayTitle').textContent = rp.title || 'Show replay';
  if ($('#wReplayMeta')) $('#wReplayMeta').textContent = [rp.chapters.length + ' chapters', rp.durSec ? fmtReplayTime(rp.durSec) : ''].filter(Boolean).join(' · ');
  const vid = $('#wReplayVideo');
  if (vid) {
    if (rp.videoUrl && /^https:\/\//.test(rp.videoUrl)) {
      if (vid.getAttribute('src') !== rp.videoUrl) vid.src = rp.videoUrl;
      vid.hidden = false;
    } else {
      vid.hidden = true;
    }
  }
  const list = $('#wReplayChapters');
  const feat = $('#wReplayFeatured');
  const showChapter = (ch, btn) => {
    if (list) list.querySelectorAll('.wv-rp-ch').forEach((b) => b.classList.toggle('active', b === btn));
    if (vid && !vid.hidden && typeof ch.tSec === 'number') {
      try { vid.currentTime = ch.tSec; vid.play().catch(() => {}); } catch {}
    }
    if (!feat) return;
    if (ch.kind === 'product') {
      const item = (info.shop?.items || []).find((x) => x.id === ch.itemId) || (info.shop?.items || []).find((x) => x.title === ch.label);
      feat.hidden = false;
      const im = document.createElement(item?.img ? 'img' : 'div');
      if (item?.img) { im.src = item.img; im.alt = ''; } else { im.className = 'ph'; im.textContent = '🛍️'; }
      const txt = document.createElement('div'); txt.className = 'grow';
      const b = document.createElement('b'); b.textContent = item?.title || ch.label;
      const sm = document.createElement('small'); sm.textContent = item?.price || ch.price || 'Featured during show';
      txt.append(b, sm);
      const buy = document.createElement(item?.url ? 'a' : 'button');
      buy.className = 'btn sm primary wv-buy';
      buy.textContent = item?.url ? 'Buy now' : 'Pinned';
      if (item?.url) { buy.href = item.url; buy.target = '_blank'; buy.rel = 'noopener noreferrer'; }
      else { buy.type = 'button'; buy.disabled = true; }
      replaceKids(feat, im, txt, buy);
    } else {
      feat.hidden = true;
      replaceKids(feat);
    }
  };
  if (list) {
    replaceKids(list, ...rp.chapters.map((ch) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wv-rp-ch';
      btn.dataset.kind = ch.kind || 'scene';
      btn.dataset.tsec = String(ch.tSec || 0);
      const tm = document.createElement('span'); tm.className = 'num wv-rp-ts'; tm.textContent = fmtReplayTime(ch.tSec);
      const lbl = document.createElement('span'); lbl.textContent = `${ch.icon || (ch.kind === 'product' ? '🛍️' : '🎬')} ${ch.label}`;
      btn.append(tm, lbl);
      btn.onclick = () => showChapter(ch, btn);
      return btn;
    }));
  }
  if (feat) { feat.hidden = true; replaceKids(feat); }
}

function downloadShowIcs(sh, hostName) {
  const fmt = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const start = Number(sh.startsAt) || Date.now() + 3600_000;
  const end = start + Math.max(5, Number(sh.mins) || 60) * 60_000;
  const esc = (s) => String(s || '').replace(/[\r\n]+/g, ' ').replace(/([,;\\])/g, '\\$1');
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Gather//Live Schedule//EN',
    'BEGIN:VEVENT',
    `UID:${sh.id}@gather`,
    `DTSTAMP:${fmt(Date.now())}`,
    `DTSTART:${fmt(start)}`,
    `DTEND:${fmt(end)}`,
    `SUMMARY:${esc(sh.title || 'Live Show')}`,
    `DESCRIPTION:${esc(`Hosted by ${hostName || 'Creator'} on Gather. ${location.href}`)}`,
    `URL:${location.href}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  const u = URL.createObjectURL(blob);
  a.href = u;
  a.download = `${String(sh.title || 'gather-show').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'show'}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
}

function renderScheduleAndReplays(info) {
  const panel = $('#wSchedulePanel');
  if (!panel) return;
  const sched = Array.isArray(info?.schedule) ? info.schedule : [];
  const replays = Array.isArray(info?.replays) ? info.replays : [];
  panel.hidden = !(sched.length || replays.length);
  if (panel.hidden) return;
  const schedBlock = $('#wSchedBlock');
  const schedList = $('#wSchedList');
  if (schedBlock) schedBlock.hidden = !sched.length;
  if (schedList && sched.length) {
    const rsvpMap = store.get('rsvp:' + code, {}) || {};
    const key = JSON.stringify([sched.map((s) => [s.id, s.title, s.startsAt, s.mins, s.rsvpCount]), rsvpMap]);
    if (W.schedKey !== key) {
      W.schedKey = key;
      replaceKids(schedList, ...sched.map((sh) => {
        const li = document.createElement('li');
        li.className = 'wv-sched-item';
        const meta = document.createElement('div');
        meta.className = 'grow';
        const title = document.createElement('b');
        title.textContent = sh.title || 'Upcoming show';
        const sub = document.createElement('small');
        const dt = sh.startsAt ? new Date(sh.startsAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'TBD';
        const rc = Number(sh.rsvpCount) || 0;
        sub.textContent = `${dt} · ${sh.mins || 60} min${rc ? ` · ${rc} going` : ''}`;
        meta.append(title, sub);
        const acts = document.createElement('div');
        acts.className = 'wv-sched-acts';
        const going = !!rsvpMap[sh.id];
        const rsvpBtn = document.createElement('button');
        rsvpBtn.type = 'button';
        rsvpBtn.className = 'btn sm ' + (going ? 'is-going' : 'primary');
        rsvpBtn.dataset.rsvpId = sh.id;
        rsvpBtn.textContent = going ? 'Going ✓' : 'RSVP';
        rsvpBtn.onclick = async () => {
          rsvpBtn.disabled = true;
          try {
            await ensureSession();
            const nextGoing = !((store.get('rsvp:' + code, {}) || {})[sh.id]);
            const res = await api('wrsvp', { ...creds(), showId: sh.id, going: nextGoing });
            const curMap = store.get('rsvp:' + code, {}) || {};
            if (res.going) curMap[sh.id] = 1; else delete curMap[sh.id];
            store.set('rsvp:' + code, curMap);
            sh.rsvpCount = res.rsvpCount;
            W.schedKey = '';
            renderScheduleAndReplays(W.info || info);
            toast(res.going ? 'RSVP saved! See you live.' : 'RSVP removed.');
          } catch (e) {
            toast(e.message || 'Could not update RSVP.', true);
          } finally {
            rsvpBtn.disabled = false;
          }
        };
        const icsBtn = document.createElement('button');
        icsBtn.type = 'button';
        icsBtn.className = 'btn sm ghost';
        icsBtn.textContent = 'Save .ics';
        icsBtn.onclick = () => downloadShowIcs(sh, info?.host || info?.title);
        acts.append(rsvpBtn, icsBtn);
        li.append(meta, acts);
        return li;
      }));
    }
  }
  const repBlock = $('#wReplayLibBlock');
  const repGrid = $('#wReplayLib');
  if (repBlock) repBlock.hidden = !replays.length;
  if (repGrid && replays.length) {
    const activeAt = (W.selectedReplay || info?.replay)?.publishedAt || '';
    const rKey = JSON.stringify([replays.map((r) => [r.publishedAt, r.title, r.chapters?.length || 0]), activeAt]);
    if (W.rlibKey !== rKey) {
      W.rlibKey = rKey;
      replaceKids(repGrid, ...replays.map((rp) => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'wv-rlib-card' + (activeAt && activeAt === rp.publishedAt ? ' is-on' : '');
        card.setAttribute('role', 'listitem');
        const t = document.createElement('b');
        t.textContent = rp.title || 'Show replay';
        const m = document.createElement('small');
        const ch = Array.isArray(rp.chapters) ? rp.chapters.length : 0;
        const when = rp.publishedAt ? new Date(rp.publishedAt).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '';
        m.textContent = [ch ? `${ch} ch.` : '', rp.durSec ? fmtReplayTime(rp.durSec) : '', when].filter(Boolean).join(' · ') || 'Replay';
        card.append(t, m);
        card.onclick = () => {
          W.selectedReplay = rp;
          W.replayKey = '';
          W.rlibKey = '';
          renderReplayPanel(W.info || info);
          renderScheduleAndReplays(W.info || info);
          $('#wReplayPanel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        };
        return card;
      }));
    }
  }
}

/* Poll/prediction countdowns run in the unified 1s Watch heartbeat below. */

W.votes = store.get('votes:' + code, {});
function renderPollCard(info, box = $('#wCards')) {
  const p = info.poll; let card = box.querySelector('[data-card="poll"]');
  if (!p) { card?.remove(); return; }
  const open = p.until > Date.now(), mine = W.votes[p.id], total = p.counts.reduce((a, b) => a + b, 0), show = !open || mine != null;
  const key = JSON.stringify([p.id, p.counts, open, mine, p.answer]);
  if (card?.dataset.key === key) return;
  const fresh = document.createElement('div'); fresh.className = 'wv-card'; fresh.dataset.card = 'poll'; fresh.dataset.key = key;
  const k = document.createElement('div'); k.className = 'k'; const l = document.createElement('span'); l.textContent = p.kind === 'predict' ? '🔮 Prediction' : '📊 Poll'; const r = document.createElement('span'); if (open) r.dataset.until = p.until; else r.textContent = `${total} votes`; k.append(l, r);
  const q = document.createElement('b'); q.textContent = p.q;
  const list = document.createElement('div'); list.className = 'wv-vote';
  p.opts.forEach((o, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.disabled = !open || mine != null;
    if (mine === i) b.classList.add('mine'); if (p.answer === i) b.classList.add('right');
    const pct = total ? Math.round(p.counts[i] / total * 100) : 0;
    const bar = document.createElement('i'); bar.style.width = show ? pct + '%' : '0';
    const a = document.createElement('span'); a.textContent = (p.answer === i ? '✓ ' : mine === i ? '• ' : '') + o;
    if (p.kind === 'predict') {
      const oddsNum = total > 0 ? (p.counts[i] > 0 ? Math.min(9.9, Math.max(1.1, total / p.counts[i])).toFixed(1) : '5.0') : '2.0';
      const odds = document.createElement('em'); odds.className = 'wv-pred-odds'; odds.textContent = `${oddsNum}x`;
      const c = document.createElement('b'); c.textContent = show ? pct + '%' : '';
      b.append(bar, a, odds, c);
    } else {
      const c = document.createElement('b'); c.textContent = show ? pct + '%' : '';
      b.append(bar, a, c);
    }
    b.onclick = async () => {
      try {
        await ensureSession();
        const stake = p.kind === 'predict' ? Math.min(Number(W.wagerStake) || 0, Number(W.xp) || 0) : 0;
        const vr = p.kind === 'predict' && stake >= 10
          ? await api('wpredict', { ...creds(), poll: p.id, opt: i, stake })
          : await api('wsend', { ...creds(), type: 'vote', poll: p.id, opt: i });
        W.votes[p.id] = i;
        placeWager(p, i);
        if (typeof vr?.xp === 'number') {
          if (p.kind !== 'predict' || !(W.wagers?.[p.id]?.stake > 0)) syncUnifiedXp(vr.xp, { server: true, bump: true });
          else { W.serverXp = vr.xp; const lbl = `${vr.xp.toLocaleString()} XP`; if ($('#wXpServer')) $('#wXpServer').textContent = lbl; renderPartyMe(); }
        }
        store.set('votes:' + code, W.votes);
        renderInteractive(W.info);
      } catch (e) { toast(e.message, true); }
    };
    list.append(b);
  });
  fresh.append(k, q, list);
  if (box.id === 'wModePoll' && p.kind === 'predict') {
    // A gaming show's prediction is a moment, not a form: big outcomes, a ring counting down to the
    // lock, what you have riding on it, and what it paid once it settles. XP only — nothing here
    // touches money, and the wager row only ever offers XP the viewer already has.
    fresh.classList.add('wv-pred');
    const ring = document.createElement('span');
    ring.className = 'wv-pred-ring';
    ring.dataset.ring = p.until;
    ring.dataset.ringFrom = p.ringFrom || (open ? Date.now() : p.until);
    ring.innerHTML = '<svg viewBox="0 0 36 36" aria-hidden="true"><circle class="wv-ring-bg" cx="18" cy="18" r="16"/><circle class="wv-ring-go" cx="18" cy="18" r="16"/></svg><b class="num"></b>';
    ring.hidden = !open;
    k.append(ring);
    fresh.append(wagerRow(p, open && mine == null));
    const w = W.wagers[p.id];
    if (w && p.answer < 0) {
      const stake = document.createElement('small');
      stake.className = 'wv-pred-stake';
      stake.textContent = w.stake ? `${w.stake} XP on “${p.opts[w.opt]}”` : `Called “${p.opts[w.opt]}” · no XP staked`;
      fresh.append(stake);
    }
    if (p.answer >= 0 && mine != null) {
      const won = mine === p.answer, paid = won ? (w?.stake || 0) * 2 + 25 : -(w?.stake || 0);
      const res = document.createElement('div');
      res.className = 'wv-pred-paid' + (won ? ' win' : '');
      res.append(
        Object.assign(document.createElement('b'), { className: 'num', textContent: `${paid > 0 ? '+' : ''}${paid} XP` }),
        Object.assign(document.createElement('span'), { textContent: won ? 'You called it' : `“${p.opts[p.answer]}” took it` }),
      );
      fresh.append(res);
    }
  } else if (p.kind === 'predict' && p.answer >= 0 && mine != null) {
    const res = document.createElement('small'); res.textContent = mine === p.answer ? '🎉 You called it!' : 'Not this time.'; fresh.append(res);
  }
  if (card) card.replaceWith(fresh); else box.append(fresh);
}

W.queued = store.get('queued:' + code, false);
/** "about 6 min", from however long this host's turns actually run. Empty until there's an average. */
function waitText(place, turnAvg) {
  if (!turnAvg || place < 1) return '';
  const mins = Math.round((place * turnAvg) / 60000);
  if (mins < 1) return 'any minute now';
  return `about ${mins} min`;
}
window.__gatherWaitText = waitText; // the tests read the same wording a viewer sees
function renderQueueCard(info, box = $('#wCards')) {
  const qi = info.queue, card = box.querySelector('[data-card="queue"]');
  if (!qi?.open && !W.called && !W.accepted) { card?.remove(); if (!qi?.open) W.queued = false; return; }
  const up = qi.up || [];
  const myIdx = W.queued && sess ? up.indexOf(sess.name) : -1;
  const place = myIdx >= 0 ? myIdx + 1 : 0; // 1 is next to be called
  const ahead = Math.max(0, place - 1);
  // One ping when the line gets short, not one on every poll.
  if (place === 2 && W.lastPlace !== 2) toast('🎮 You’re up next — one more turn to go.');
  if (place > 0) W.lastPlace = place; else W.lastPlace = 0;
  const key = JSON.stringify([qi.size, W.queued, W.called, W.accepted, W.lobby, place, info.watch?.turnAvg || 0]);
  if (card?.dataset.key === key) return;
  const c = document.createElement('div'); c.className = 'wv-card' + (W.called ? ' up' : place === 1 ? ' turn' : ''); c.dataset.card = 'queue'; c.dataset.key = key;
  const k = document.createElement('div'); k.className = 'k'; k.append(Object.assign(document.createElement('span'), { textContent: '🎮 Play with the streamer' }), Object.assign(document.createElement('span'), { textContent: `${qi.size} in line` }));
  c.append(k);
  if (W.accepted) {
    const b = document.createElement('b'); b.textContent = 'Challenge accepted — you’re on.';
    c.append(b);
    if (W.lobby) {
      const row = document.createElement('div'); row.className = 'wv-q-lobby';
      row.append(Object.assign(document.createElement('span'), { textContent: 'Lobby code' }));
      const codeEl = document.createElement('b'); codeEl.className = 'num'; codeEl.textContent = W.lobby;
      const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'btn sm'; copy.textContent = 'Copy';
      copy.onclick = () => { navigator.clipboard?.writeText(W.lobby).then(() => toast('Lobby code copied.')).catch(() => {}); };
      row.append(codeEl, copy);
      c.append(row);
    } else {
      c.append(Object.assign(document.createElement('span'), { textContent: 'Watch the stream — the streamer will share the lobby.' }));
    }
  } else if (W.called) {
    const b = document.createElement('b'); b.textContent = 'You’re up! The streamer called you.';
    const go = document.createElement('a'); go.className = 'btn wv-buy'; go.href = '/c/' + code; go.target = '_blank'; go.rel = 'noopener'; go.textContent = 'Join the stage';
    c.append(b, go);
  } else if (W.queued) {
    const wait = waitText(ahead, info.watch?.turnAvg);
    if (place === 1) {
      c.append(Object.assign(document.createElement('b'), { className: 'wv-q-turn', textContent: 'Your turn — you’re first in line' }),
        Object.assign(document.createElement('span'), { textContent: 'Stay on this page: the streamer calls you next and a Join the stage button appears here.' }));
    } else {
      const line = document.createElement('div'); line.className = 'wv-q-place';
      line.append(Object.assign(document.createElement('b'), { className: 'num', textContent: place ? `#${place}` : '—' }),
        Object.assign(document.createElement('span'), { textContent: place ? `in the line${ahead ? ` · ${ahead} ahead of you` : ''}` : 'You’re in line. We’ll ping you when you’re up.' }));
      if (wait) line.append(Object.assign(document.createElement('em'), { textContent: wait }));
      c.append(line);
    }
    const leave = document.createElement('button'); leave.type = 'button'; leave.className = 'btn sm ghost'; leave.textContent = 'Leave the line';
    leave.onclick = async () => { W.queued = false; store.set('queued:' + code, false); W.lastPlace = 0; try { await api('wsend', { ...creds(), type: 'unqueue' }); } catch {} renderInteractive(W.info); };
    c.append(leave);
  } else {
    const f = document.createElement('div'); f.className = 'wv-q';
    const inp = document.createElement('input'); inp.className = 'input'; inp.placeholder = 'Your gamertag'; inp.maxLength = 20; inp.value = store.get('gamertag', '');
    const mkSel = (opts, key, label) => { const s = document.createElement('select'); s.className = 'input wv-q-sel'; s.setAttribute('aria-label', label); s.append(...opts.map((o) => Object.assign(document.createElement('option'), { value: o, textContent: o }))); s.value = store.get(key, opts[0]); s.onchange = () => store.set(key, s.value); return s; };
    // Platform and format go to the server as their own fields; the gamertag stays the free-text handle.
    const PLATS = [['pc', 'PC'], ['playstation', 'PlayStation'], ['xbox', 'Xbox'], ['switch', 'Switch'], ['mobile', 'Mobile']];
    const FORMATS = [['ft1', 'First to 1'], ['ft3', 'First to 3'], ['bo3', 'Best of 3'], ['bo5', 'Best of 5'], ['timed', 'Timed']];
    const mkPairSel = (pairs, key, label) => {
      const sel = document.createElement('select'); sel.className = 'input wv-q-sel'; sel.setAttribute('aria-label', label);
      sel.append(...pairs.map(([v, t]) => Object.assign(document.createElement('option'), { value: v, textContent: t })));
      sel.value = store.get(key, pairs[0][0]); sel.onchange = () => store.set(key, sel.value); return sel;
    };
    const plat = mkPairSel(PLATS, 'gplat2', 'Platform');
    const fmt = mkPairSel(FORMATS, 'gfmt', 'Format');
    const game = document.createElement('input'); game.className = 'input'; game.placeholder = 'Game (e.g. FIFA)'; game.maxLength = 32; game.value = store.get('gchalgame', info.queue?.game || '');
    const go = document.createElement('button'); go.type = 'button'; go.className = 'btn primary'; go.textContent = 'Challenge the streamer';
    go.onclick = async () => {
      try {
        await ensureSession();
        store.set('gamertag', inp.value.trim());
        store.set('gchalgame', game.value.trim());
        const r = await api('wsend', { ...creds(), type: 'queue', tag: inp.value.trim().slice(0, 32), platform: plat.value, game: game.value.trim(), format: fmt.value });
        awardXp(5); W.queued = true; store.set('queued:' + code, true);
        if (r?.rec) toast(`You're ${r.rec.w}–${r.rec.l} against this streamer at ${game.value.trim()}.`);
        renderInteractive(W.info);
      } catch (e) { toast(e.message, true); }
    };
    const sels = document.createElement('div'); sels.className = 'wv-q-sels'; sels.append(plat, fmt);
    c.append(sels);
    f.append(inp, game, go); c.append(f);
  }
  if (card) card.replaceWith(c); else box.append(c);
}

function openBountyDock() {
  setTab('chat');
  if ($('#wTipBtn')?.hidden || $('#wTipBtn')?.classList.contains('off')) {
    toast('Bounties unlock when the host enables Super Chats.');
    return;
  }
  openTipDock(true);
  const cb = $('#wBounty');
  if (cb) { cb.checked = true; cb.dispatchEvent(new Event('change')); }
  setTimeout(() => $('#wTipMsg')?.focus(), 120);
}

// ---------------------------------------------------------------- Stream-type deck: the show's own tools under the video → ./watch-deck.js
deck = createStreamDeck({
  $, $$, code, W, store, toast, likeMsg, setAsk, money, renderPollCard, renderQueueCard, renderPartyMe,
  renderPlayExtras, renderHotspot, buyProductInline, checkoutBag, openBountyDock, submitQuestion
});
const { MODE_CFG, buyWithCode } = deck;
function renderInteractive(...args) { return deck?.renderInteractive?.(...args); }
function scrollToMode(...args) { return deck?.scrollToMode?.(...args); }
function skuThumb(...args) { return deck?.skuThumb?.(...args); }
function salePriceOf(...args) { return deck?.salePriceOf?.(...args); }
function renderShopDrop(...args) { return deck?.renderShopDrop?.(...args); }
function renderCatalogue(...args) { return deck?.renderCatalogue?.(...args); }
function renderShopQa(...args) { return deck?.renderShopQa?.(...args); }
function renderGamerDeck(...args) { return deck?.renderGamerDeck?.(...args); }
function awardXp(...args) { return deck?.awardXp?.(...args); }
function placeWager(...args) { return deck?.placeWager?.(...args); }
function wagerRow(...args) { return deck?.wagerRow?.(...args); }
function settleWagers(...args) { return deck?.settleWagers?.(...args); }
function renderArena(...args) { return deck?.renderArena?.(...args); }
// ---------------------------------------------------------------- the watch party: top fans, your XP, watch-time badges → ./watch-party.js
party = createWatchParty({
  $, $$, code, ACCT, W, store, get sess() { return sess; }, api, creds, toast, updateStageStatus, money,
  MODE_CFG, renderInteractive, scrollToMode, buyWithCode, skuThumb, salePriceOf, renderShopDrop,
  renderCatalogue, renderShopQa, renderGamerDeck, awardXp,
  settleWagers, renderArena, sendReact, handleSubClick, applyModeTheater
});
function renderPartyMe(...args) { return party?.renderPartyMe?.(...args); }
function renderParty(...args) { return party?.renderParty?.(...args); }
function renderPlayExtras(...args) { return party?.renderPlayExtras?.(...args); }
function renderMode(...args) { return party?.renderMode?.(...args); }
function renderHotspot(...args) { return party?.renderHotspot?.(...args); }

// ---------------------------------------------------------------- vertical handling
function renderVertical(info) {
  const native = info.aspect === '9:16', upright = innerHeight > innerWidth && innerWidth <= 900;
  $('#wv').classList.toggle('native916', native);
  $('#wv').classList.toggle('vertical', !native && upright && W.vertical === true);
  const v = $('#wDirect'); if (v) v.style.objectPosition = `${Math.round((info.focus ?? 0.5) * 100)}% 50%`;
  $('#wFill').setAttribute('aria-pressed', String($('#wv').classList.contains('vertical')));
}
addEventListener('resize', () => { if (W.info) renderVertical(W.info); });

// ---------------------------------------------------------------- Instant 30s Clip Studio with Trim Preview → ./watch-clip.js
createClipStudio({
  $, $$, W, toast
});

// ---------------------------------------------------------------- voice questions
const VQ = { rec: null, chunks: [], stream: null, t0: 0, timer: null, sr: null, text: '', blob: null, meter: null };
const MAX_S = 45;
// Recording helpers. The watch page records with the browser's own MediaRecorder: there is no studio session here,
// so nothing but the viewer's own microphone is involved.
const AUDIO_MIME = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
function recOpts() { const m = AUDIO_MIME.find((t) => window.MediaRecorder?.isTypeSupported?.(t)); return m ? { mimeType: m } : {}; }
function meterOn(stream, sel) {
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const an = ac.createAnalyser(); an.fftSize = 512;
    ac.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.frequencyBinCount);
    const id = setInterval(() => {
      an.getByteFrequencyData(buf);
      let sum = 0; for (const b of buf) sum += b;
      $(sel).style.width = Math.min(100, Math.round((sum / buf.length) * 1.6)) + '%';
    }, 100);
    return { id, ac };
  } catch { return null; }
}
// No external browser recognition. Manual voice messages still use their existing recording path.
function transcribeOn() { return null; }
function voiceOpen() {
  voiceReset(); showErr('#wVoiceErr', '');
  if (sess?.name && !$('#wVoiceName').value) $('#wVoiceName').value = sess.name;
  $('#wVoiceDlg').showModal();
}
function voiceReset() {
  VQ.blob = null; VQ.text = ''; $('#wRecPlay').hidden = true; $('#wRecPlay').removeAttribute('src');
  $('#wRecText').hidden = true; $('#wRecSend').disabled = true; $('#wRecAgain').hidden = true;
  $('#wRecTime').textContent = `0:00 / 0:${MAX_S}`; $('#wRecHint').textContent = 'Tap the red button and speak.'; $('#wRecBtn').classList.remove('on');
}
async function voiceStart() {
  showErr('#wVoiceErr', '');
  if (!navigator.mediaDevices?.getUserMedia) return showErr('#wVoiceErr', 'This browser cannot record audio.');
  try {
    VQ.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    return showErr('#wVoiceErr', 'Microphone blocked. Allow it in your browser, then tap record again.');
  }
  // The stream playing on this page would come back in through the microphone, so it is muted while recording and
  // put back to whatever the viewer had it at (see voiceStopped).
  const v = W.direct?.video; VQ.wasMuted = v ? v.muted : null; if (v) v.muted = true;
  VQ.chunks = []; VQ.text = ''; VQ.t0 = Date.now();
  VQ.rec = new MediaRecorder(VQ.stream, recOpts());
  VQ.rec.ondataavailable = (e) => { if (e.data?.size) VQ.chunks.push(e.data); };
  VQ.rec.onstop = voiceStopped;
  VQ.rec.start(250);
  $('#wRecBtn').classList.add('on'); $('#wRecBtn').setAttribute('aria-label', 'Stop recording');
  $('#wRecHint').textContent = 'Recording — tap the button again to stop.';
  $('#wRecSend').disabled = true; $('#wRecAgain').hidden = true;
  $('#wRecPlay').hidden = true; $('#wRecPlay').removeAttribute('src');
  VQ.timer = setInterval(() => {
    const s = Math.round((Date.now() - VQ.t0) / 1000);
    $('#wRecTime').textContent = `0:${String(Math.min(s, MAX_S)).padStart(2, '0')} / 0:${MAX_S}`;
    if (s >= MAX_S) voiceStop();
  }, 200);
  VQ.meter = meterOn(VQ.stream, '#wRecLevel');
  VQ.sr = transcribeOn((t) => { VQ.text = t; const el = $('#wRecText'); el.textContent = t; el.hidden = !t; });
}
function voiceStop() { if (VQ.rec?.state === 'recording') VQ.rec.stop(); }
function voiceStopped() {
  clearInterval(VQ.timer); try { VQ.sr?.stop(); } catch {} VQ.sr = null;
  if (VQ.meter) { clearInterval(VQ.meter.id); VQ.meter.ac.close().catch(() => {}); VQ.meter = null; } $('#wRecLevel').style.width = '0';
  VQ.stream?.getTracks().forEach((t) => t.stop()); VQ.stream = null;
  const v = W.direct.video; if (v && VQ.wasMuted === false) v.muted = false;
  VQ.dur = Math.round((Date.now() - VQ.t0) / 1000);
  VQ.blob = new Blob(VQ.chunks, { type: (VQ.rec.mimeType || 'audio/webm').split(';')[0] });
  $('#wRecBtn').classList.remove('on'); $('#wRecBtn').setAttribute('aria-label', 'Start recording');
  if (VQ.dur < 2) { showErr('#wVoiceErr', 'That was very short. Try again and say your question.'); return voiceReset(); }
  $('#wRecPlay').src = URL.createObjectURL(VQ.blob); $('#wRecPlay').hidden = false;
  $('#wRecHint').textContent = 'Listen back, then send it.'; $('#wRecSend').disabled = false; $('#wRecAgain').hidden = false;
}
$('#wRecBtn').onclick = () => (VQ.rec?.state === 'recording' ? voiceStop() : voiceStart());
$('#wRecAgain').onclick = () => voiceReset();
$('#wRecSend').onclick = async () => {
  showErr('#wVoiceErr', '');
  const name = $('#wVoiceName').value.trim();
  if (!name) { $('#wVoiceName').focus(); return showErr('#wVoiceErr', 'Add your name so the host can greet you.'); }
  $('#wRecSend').disabled = true;
  try {
    await ensureSession(); if (name !== sess.name) await setName(name);
    const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(VQ.blob); });
    await api('wsend', { ...creds(), type: 'voice', data, transcript: VQ.text, dur: VQ.dur });
    $('#wVoiceDlg').close();
    $('#wMsgs').append(Object.assign(document.createElement('li'), { className: 'hello', textContent: '✋ Your voice question went to the host. They’ll play it if they pick it.' }));
    $('#wMsgs').scrollTop = $('#wMsgs').scrollHeight;
  } catch (e) { showErr('#wVoiceErr', e.message); $('#wRecSend').disabled = false; }
};
$('#wVoiceDlg').addEventListener('close', () => { if (VQ.rec?.state === 'recording') voiceStop(); });
$('#wMic').onclick = voiceOpen;

// ---------------------------------------------------------------- signing in to chat
const acctToken = () => { try { return JSON.parse(localStorage.getItem('gather:acctToken') || 'null') || ''; } catch { return ''; } };
const acctBody = () => (ACCT.user && acctToken() ? { acct: acctToken(), ...(ACCT.av ? { av: ACCT.av } : {}) } : {});
async function acctApi(action, body = {}) {
  const t = acctToken();
  const r = await fetch(`/api/account?action=${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'Something went wrong. Try again.'); e.status = r.status; throw e; }
  return j;
}
async function smallAvatar(src) {
  if (!src) return '';
  try {
    const img = new Image(); img.src = src; await img.decode();
    const c = document.createElement('canvas'); c.width = c.height = 48; const x = c.getContext('2d');
    const s = Math.min(img.naturalWidth, img.naturalHeight);
    x.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, 48, 48);
    const out = c.toDataURL('image/jpeg', 0.8); return out.length <= 9000 ? out : '';
  } catch { return ''; }
}
async function setAccount(user, token) {
  if (token) localStorage.setItem('gather:acctToken', JSON.stringify(token));
  watchDraftRevision++;
  ACCT.user = user; ACCT.av = await smallAvatar(user?.avatar);
  renderMe();
}
async function joinSigned() {
  await ensureSession();
  sess = { ...(await api('whello', { ...creds(), name: ACCT.user.name, ...acctBody() })), named: true };
  store.set('sess:' + code, sess); renderMe();
}
function renderSignMode() {
  const up = ACCT.up;
  $('#wSignH').textContent = up ? 'Create your account' : 'Sign in to chat';
  $('#wSignNameRow').hidden = $('#wSignAgreeRow').hidden = !up;
  $('#wSignGo').textContent = up ? 'Create account and chat' : 'Sign in';
  $('#wSignQ').textContent = up ? 'Have an account?' : 'New here?';
  $('#wSignMode').textContent = up ? 'Sign in' : 'Create an account';
  $('#wSignPass').autocomplete = up ? 'new-password' : 'current-password';
  showErr('#wSignErr', '');
}
let googleReady = api('config', {}).then((c) => {
  configureGoogle(c.googleClientId);
  $('#wGoogle').hidden = $('#wOr').hidden = $('#wSignLegal').hidden = !googleConfigured();
}).catch(() => {});
function openSignIn() {
  renderSignMode();
  googleReady ||= api('config', {}).then((c) => { configureGoogle(c.googleClientId); }).catch(() => {});
  googleReady.then(() => { $('#wGoogle').hidden = $('#wOr').hidden = $('#wSignLegal').hidden = !googleConfigured(); });
  $('#wSignDlg').showModal();
}
async function signedIn(r) {
  await setAccount(r.user, r.token);
  $('#wSignDlg').close();
  await joinSigned().catch((err) => showErr('#wErr', err.message));
  toast(`Signed in as ${r.user.name}.`);
  const next = ACCT.then; ACCT.then = null; if (next) next();
}
$('#wSignMode').onclick = () => { ACCT.up = !ACCT.up; renderSignMode(); };
$('#wGoogle').onclick = async () => {
  showErr('#wSignErr', ''); $('#wGoogle').setAttribute('aria-busy', 'true');
  try { const accessToken = await googleSignInToken(); await signedIn(await acctApi('google', { accessToken, agree: true })); }
  catch (err) { showErr('#wSignErr', err.message); }
  finally { $('#wGoogle').removeAttribute('aria-busy'); }
};
$('#wSignForm').addEventListener('submit', async (e) => {
  e.preventDefault(); showErr('#wSignErr', '');
  const email = $('#wSignEmail').value.trim(), password = $('#wSignPass').value;
  if (!email || !password) return showErr('#wSignErr', 'Type your email and password.');
  if (ACCT.up && !$('#wSignAgree').checked) return showErr('#wSignErr', 'Tick the box to agree to the Terms and Privacy policy first.');
  $('#wSignGo').setAttribute('aria-busy', 'true');
  try { await signedIn(await acctApi(ACCT.up ? 'signup' : 'login', ACCT.up ? { email, password, name: $('#wSignName').value.trim(), agree: true } : { email, password })); }
  catch (err) { showErr('#wSignErr', err.message); }
  finally { $('#wSignGo').removeAttribute('aria-busy'); }
});
$('#wSignDlg').addEventListener('close', () => { if (!ACCT.user) ACCT.then = null; });
const acctBootP = acctToken()
  ? acctApi('me').then(async (r) => {
      await setAccount(r.user);
      if (STUDIO_CHAT && !sess?.signed) await joinSigned().catch(() => {});
    }).catch(() => {})
  : Promise.resolve();
function setAcctMenu(open) {
  const pop = $('#wAcctPop'), btn = $('#wAcctBtn');
  if (!pop || !btn) return;
  pop.hidden = !open;
  btn.setAttribute('aria-expanded', String(!!open));
}
function signOutWatchAccount() {
  setAcctMenu(false);
  localStorage.removeItem('gather:acctToken');
  watchDraftRevision++;
  ACCT.user = null;
  ACCT.av = '';
  renew().then(renderMe).catch(() => renderMe());
  toast('Signed out.');
}
$('#wAcctBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!ACCT.user) return openSignIn();
  setAcctMenu($('#wAcctPop').hidden);
});
$('#wAcctSignOut')?.addEventListener('click', signOutWatchAccount);
document.addEventListener('click', (e) => {
  if ($('#wAcctPop') && !$('#wAcctPop').hidden && !e.target.closest('#wAcctWrap')) setAcctMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#wAcctPop') && !$('#wAcctPop').hidden) setAcctMenu(false);
});
$('#wMe').onclick = async () => {
  if (STUDIO_CHAT) return;
  if (!ACCT.user) return openSignIn();
  if (await wConfirm(`You’re signed in as ${ACCT.user.name}.`, { title: 'Sign out?', okText: 'Sign out', danger: true })) signOutWatchAccount();
};
renderWatchAccount();

// ---------------------------------------------------------------- Host details inside Show & Host Drawer
function initialsOf(n) { return String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || '?'; }
function renderHost(info) {
  const card = $('#wHost'), infoBtn = $('#wInfoBtn');
  if (!info.found && !info.ended && !(info.offline && info.host)) {
    card.hidden = true; if (infoBtn) infoBtn.hidden = true;
    if ($('#wEmptyHost')) $('#wEmptyHost').textContent = 'Broadcast Feed';
    if ($('#wEmptyAv')) $('#wEmptyAv').textContent = '';
    return;
  }
  card.hidden = false; if (infoBtn) infoBtn.hidden = false;
  const h = info.host || {}, w = info.watch || {};
  $('#wHostTitle').textContent = info.offline ? `${h.name || 'This streamer'} isn’t live right now` : info.title || 'Live show';
  $('#wHostName').textContent = h.name || 'The host';
  if (infoBtn) infoBtn.setAttribute('data-tip', `${h.name || 'Show'} · details (I)`);
  if ($('#wEmptyHost')) $('#wEmptyHost').textContent = (h.name || 'Broadcast Host') + (h.handle ? ` · @${h.handle}` : '');
  $('#wHostHandle').textContent = h.handle ? '@' + h.handle : '';
  const live = info.live?.on || W.direct.state === 'live';
  $('#wHostLive').hidden = !live || !!info.ended || !!info.offline;
  renderSub(h);
  $('#wHostMeta').textContent = info.offline ? 'Subscribe to get an email when they go live.' : info.ended ? 'Show ended' : [live ? (info.live?.on ? `Live for ${clockText(info.live.since)}` : 'On air now') : 'Not on air', info.viewers ? `${info.viewers} watching` : ''].filter(Boolean).join(' · ');

  const av = $('#wHostAv'), slateAv = $('#wEmptyAv');
  if (!av.dataset.done) {
    const ini = initialsOf(h.name), col = nameColor(h.name || '?');
    av.textContent = ini; av.style.background = col;
    if (slateAv) { slateAv.textContent = ini; slateAv.style.background = col; }
    if (h.photo) {
      av.dataset.done = '1';
      api('havatar', {}).then((r) => {
        if (r.avatar) {
          W.hostAvatar = r.avatar;
          const im1 = document.createElement('img'); im1.src = r.avatar; im1.alt = ''; replaceKids(av, im1); av.style.background = 'none';
          if (slateAv) { const im3 = document.createElement('img'); im3.src = r.avatar; im3.alt = ''; replaceKids(slateAv, im3); slateAv.style.background = 'none'; }
          if (W.info) renderCreatorCard(W.info);
        }
      }).catch(() => {});
    }
  }
  $('#wHostAbout').textContent = w.about || '';
  $('#wHostAbout').hidden = !w.about;
  const links = [...(w.links || []), ...((info.live?.on && info.live.links) || []).map((l) => ({ label: 'Also live on ' + nameOf(l), url: l.url }))];
  const key = JSON.stringify(links);
  if (W.hostLinks !== key) {
    W.hostLinks = key;
    replaceKids($('#wHostLinks'), ...links.map((l) => { const li = document.createElement('li'), a = document.createElement('a'); a.href = l.url; a.target = '_blank'; a.rel = 'noopener nofollow'; a.textContent = l.label; li.append(a); return li; }));
  }
  $('#wHostLinks').hidden = !links.length;
}


// ---------------------------------------------------------------- live actions under the video
// Auction (bid), giveaway (enter), shoutout (go follow) and raid (countdown, then off to the next show). The cards
// themselves are drawn into the video by the studio; this bar holds what a viewer can do about them.
W.myBids = store.get('bids:' + code, {});
// What this viewer told the server they would go up to, so the card can say so. The server is the authority.
W.myMax = store.get('max:' + code, {});
W.myGroups = store.get('groups:' + code, {});
W.myGuess = store.get('guess:' + code, {});
// A prize survives a reload: it is the one thing in here the viewer would be upset to lose. The server is still
// the authority -- this is only so the card can name the code again without another round trip.
W.prize = store.get('prize:' + code, null);
W.entered = store.get('entered:' + code, {});
W.raidStay = '';
const usd = (c) => '$' + ((c || 0) / 100).toFixed((c || 0) % 100 ? 2 : 0);
const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function actRow(kind, html) { const d = document.createElement('div'); d.className = 'wv-act'; d.dataset.kind = kind; d.innerHTML = html; return d; }
function needName() { if (!sess?.named) { openSignIn(); return true; } return false; }

/**
 * Join a group buy. The amount held is the TOP tier -- the most this can ever cost -- and the server captures the
 * tier the group actually reached when it closes. Saying so plainly matters: the buyer's bank will show the larger
 * figure as pending until then.
 */
async function joinGroup(gb, btn) {
  try {
    await ensureSession(); if (needName()) return;
    btn.disabled = true;
    const r = await api('wgroupjoin', { ...creds(), group: gb.id });
    if (r.already) { toast('You\u2019re already in this one.'); return; }
    if (!(r.mode === 'stripe' && r.clientSecret && r.pk)) { toast('Card payments aren\u2019t set up on this show.', true); return; }
    // Say what is actually happening to their card. The bank will show this larger figure as pending until the
    // group closes, and a buyer who was told "$30" and sees "$40" held will reasonably think they were overcharged.
    await openCheckout({
      ...r, label: `${gb.title} · hold ${usd(r.hold)}, pay the price the group unlocks`,
      onPaid: async () => {
        const done = await api('wgroupdone', { ...creds() }).catch(() => ({}));
        if (done.state === 'in') { W.myGroups[gb.id] = true; store.set('groups:' + code, W.myGroups); }
        toast(done.state === 'in' ? 'You’re in — you pay whatever price the group unlocks.' : 'Holding your place…');
      },
    });
  } catch (e) { toast(e.message, true); poll(); }
  finally { btn.disabled = false; }
}

/**
 * Share a group buy. The whole format depends on people dragging friends in, so the text has to carry the ask by
 * itself -- a bare link tells the recipient nothing about why they should care or what their joining achieves.
 */
async function shareGroup(gb) {
  const goal = gb.next ? `unlock ${usd(gb.next.cents)}` : `grab ${usd(gb.price)}`;
  const need = gb.next ? ` — ${gb.next.need} more ${gb.next.need === 1 ? 'person' : 'people'} needed` : '';
  const text = `Help ${goal} on ${gb.title}${need}`;
  const url = location.href;
  try {
    if (navigator.share) { await navigator.share({ title: gb.title, text, url }); return; }
  } catch { return; } // the viewer dismissed the sheet; that is not an error worth a toast
  try { await navigator.clipboard.writeText(`${text}\n${url}`); toast('Link copied — go twist an arm.'); }
  catch { toast(text); }
}

/** Buy from a drop, or take the unit the waitlist offered you. */
async function buyDrop(d, btn) {
  try {
    await ensureSession(); if (needName()) return;
    btn.disabled = true;
    const r = await api('wdropbuy', { ...creds(), qty: 1 });
    // The unit is HELD from the moment this returns, so the checkout has to open now. If the buyer walks away it
    // goes back to the waitlist when the session expires -- said plainly on the bar, because a held unit a buyer
    // thinks is theirs forever is how a drop turns into a complaint.
    if (r.mode === 'stripe') {
      await openCheckout({
        ...r, label: `${d.title} · ${usd(r.drop?.priceCents || d.priceCents || 0)} · held while you pay`,
        onPaid: async () => {
          const done = await confirmShopOrder(r.orderId);
          if (done.expired) toast('Checkout expired — your unit went back to the waitlist.', true);
          else toast(done.ok ? `Yours! ${d.title} is on its way.` : 'Payment received — your order is finalizing.');
        },
      });
      return;
    }
    toast(r.mode === 'host' ? `Held for you — the host will settle your ${r.amount}.` : 'Yours!');
    poll();
  } catch (e) { toast(e.message, true); poll(); }
  finally { btn.disabled = false; }
}

/** Guess the price. One each, no purchase needed, and the prize is a discount -- never money. */
async function sendGuess(game, input, btn) {
  try {
    await ensureSession(); if (needName()) return;
    const cents = Math.round((Number(String(input.value).replace(/[^0-9.]/g, '')) || 0) * 100);
    if (!(cents > 0)) { toast('Put a price in first.', true); return; }
    btn.disabled = true;
    const r = await api('wguess', { ...creds(), game: game.id, cents });
    W.myGuess[game.id] = r.cents; store.set('guess:' + code, W.myGuess);
    toast(`Locked in at ${usd(r.cents)}.`);
    poll();
  } catch (e) { toast(e.message, true); poll(); }
  finally { btn.disabled = false; }
}

/**
 * Collect the prize. Only the winner's own request returns anything -- the server matches it against the viewer id
 * it was stored under -- so this is asked for exactly once, when a round closes with this viewer's name on it.
 */
async function fetchPrize(game) {
  if (W.prizeAsked?.[game.id]) return;
  (W.prizeAsked ||= {})[game.id] = true;
  try {
    const r = await api('wprize', creds());
    if (r.prize) { W.prize = r.prize; store.set('prize:' + code, r.prize); poll(); }
  } catch { /* no prize, or no session: the card just says they won, which is still true */ }
}

/** Queue for stock that comes back from an expired cart or a refund. */
async function joinWaitlist(d, btn) {
  try {
    await ensureSession(); if (needName()) return;
    btn.disabled = true;
    const r = await api('wdropwait', { ...creds() });
    toast(r.place === 1 ? 'You\u2019re first in line.' : `You\u2019re number ${r.place} in line.`);
    poll();
  } catch (e) { toast(e.message, true); poll(); }
  finally { btn.disabled = false; }
}

/**
 * Bid. `amt` is the MOST this viewer will pay; the server bids the minimum increment on their behalf up to it.
 *
 * One tap sends exactly the next increment, so it is an ordinary bid and pays what it says. A max set through
 * "Set max" is the same call with a bigger number -- the difference is that the viewer chose it deliberately.
 *
 * The toast reports what the SERVER says the price is, never `amt`. Under proxy bidding those differ whenever a
 * max beats the under-bidder by less than the whole max, and "You lead at $50" when the price is $22 is a lie the
 * viewer can check against the card right next to it.
 */
async function placeBid(a, amt, btn, isMax = false) {
  try {
    await ensureSession(); if (needName()) return;
    btn.disabled = true;
    const r = await api('wbid', { ...creds(), auction: a.id, amt });
    W.myBids[a.id] = r.auction?.top?.amt ?? amt; store.set('bids:' + code, W.myBids);
    if (isMax) { W.myMax[a.id] = amt; store.set('max:' + code, W.myMax); }
    const at = r.auction?.top?.amt;
    const leading = r.auction?.top?.name === sess?.name;
    toast(leading
      ? `You lead at ${usd(at ?? amt)}${isMax && at != null && at < amt ? ` · max ${usd(amt)}` : ''}`
      : `Outbid — it is at ${usd(at ?? amt)} already.`, !leading);
    if (W.info) { W.info.auction = r.auction; renderLiveActs(W.info); }
  } catch (e) { toast(e.message, true); poll(); }
  finally { btn.disabled = false; }
}
/** Buy-it-now on a live auction: ends the lot immediately at the fixed price while bidding is under the server cutoff. */
async function buyNowAuction(a, btn) {
  try {
    await ensureSession(); if (needName()) return;
    btn.disabled = true;
    const r = await api('wbuynow', { ...creds(), auction: a.id });
    const paid = r.auction?.top?.amt ?? a.buyNow;
    W.myBids[a.id] = paid; store.set('bids:' + code, W.myBids);
    toast(`Bought it now for ${usd(paid)}!`);
    if (W.info) { W.info.auction = r.auction; renderLiveActs(W.info); }
  } catch (e) { toast(e.message, true); poll(); }
  finally { btn.disabled = false; }
}
/**
 * "Set max": the ceiling this viewer will go to, entered in place on the row.
 *
 * In place rather than in a dialog because an auction is ticking -- a modal that steals focus during a soft close
 * is how someone loses a lot they meant to win. Reuses `.input.sm` and the existing action buttons, so it adds no
 * component styles.
 */
function openMaxBid(a, next, btn) {
  const row = btn.closest('.wv-act'); if (!row) return;
  const open = row.querySelector('input.input');
  if (open) { open.focus(); return; }
  const input = Object.assign(document.createElement('input'), {
    className: 'input sm', inputMode: 'decimal', maxLength: 12,
    placeholder: `${usd(next)} or more`, value: String((next / 100).toFixed(next % 100 ? 2 : 0)),
  });
  const send = (b) => {
    const amt = Math.round((Number(String(input.value).replace(/[^0-9.]/g, '')) || 0) * 100);
    // Checked here so the viewer is told before a round trip; the server validates it again, which is the one
    // that counts -- nothing from this page is trusted with an amount.
    if (amt < next) { toast(`A max has to be at least ${usd(next)}.`, true); input.focus(); return; }
    placeBid(a, amt, b, true);
  };
  const go = actButton('Confirm max', true, send);
  input.onkeydown = (e) => { if (e.key === 'Enter') go.click(); };
  // Appended straight onto the row, exactly as the price-game card does with its guess field, so the existing
  // .wv-act flex layout and .input.sm styling carry it and nothing new is added to watch.css.
  btn.replaceWith(input, go);
  input.focus(); input.select();
}

async function confirmShopOrder(orderId) {
  for (let i = 0; i < 8; i++) {
    try {
      const res = await api('wshopdone', { ...creds(), orderId });
      if (res.status === 'paid') return { ok: true, res };
      if (res.status === 'expired') return { ok: false, expired: true };
    } catch {}
    await new Promise((r) => setTimeout(r, i < 3 ? 900 : 1400));
  }
  return { ok: false, pending: true };
}
async function payAuction(a, btn) {
  try {
    btn.disabled = true;
    const r = await api('wauctionpay', { ...creds(), auction: a.id });
    if (r.mode === 'paid') return toast('Already paid. Thank you!');
    if (r.mode === 'stripe') {
      await openCheckout({
        ...r, label: `${a.title} · ${usd(a.top.amt)}`,
        onPaid: async () => {
          const done = await confirmShopOrder(r.orderId);
          if (done.expired) toast('Checkout expired before payment completed.', true);
          else toast(done.ok ? `Paid! ${a.title} is yours.` : 'Payment received — confirming your auction order shortly.');
        },
      });
      return;
    }
    toast(`You won! The host will be in touch to settle your ${r.amount}.`);
  } catch (e) { toast(e.message, true); }
  finally { btn.disabled = false; }
}
async function enterGiveaway(gv, btn) {
  try {
    await ensureSession(); if (needName()) return;
    btn.disabled = true;
    await api('wenter', { ...creds(), giveaway: gv.id });
    W.entered[gv.id] = true; store.set('entered:' + code, W.entered);
    toast('You’re in! Good luck.');
    renderLiveActs(W.info);
  } catch (e) { toast(e.message, true); btn.disabled = false; }
}
function actButton(label, primary, onClick) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'btn sm' + (primary ? ' primary' : ''); b.textContent = label; b.onclick = () => onClick(b); return b;
}

/** The Live tab mirrors a running auction or giveaway as a card whose button jumps to its controls. */
function syncActCard(act) {
  const cards = $('#wCards'); if (!cards) return;
  let card = cards.querySelector('[data-card="act"]');
  if (!act) { card?.remove(); return; }
  if (!card) {
    card = document.createElement('div'); card.className = 'wv-card wv-act-card'; card.dataset.card = 'act';
    card.innerHTML = '<div class="k"><span></span><span class="wv-act-live">Live</span></div><b class="wv-act-t"></b><small class="wv-act-s"></small><button type="button" class="wv-act-go"></button>';
    card.querySelector('.wv-act-go').onclick = () => { setTab('stage'); $('#wMoreShow').open = true; $('#wActs')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    cards.prepend(card);
  }
  card.querySelector('.k span').textContent = act.kind === 'auction' ? '🔨 Auction' : '🎁 Giveaway';
  card.querySelector('.wv-act-t').textContent = act.title || '';
  card.querySelector('.wv-act-s').textContent = act.sub || '';
  card.querySelector('.wv-act-go').textContent = act.kind === 'auction' ? 'Bid now' : 'Enter now';
}
/**
 * The Price Is Live board, in the Live tab. Reuses `.wv-fans-list` -- the same rank / name / value rows as Top Fans,
 * with the same `.me` highlight -- so this adds no component styles.
 *
 * While the round is OPEN the server sends names only, with no guesses, so that is all this can show. After it
 * closes every guess is there, ordered closest-first with the ones that went over at the end.
 */
function syncPriceBoard(pg) {
  const cards = $('#wCards'); if (!cards) return;
  let card = cards.querySelector('[data-card="pil"]');
  const show = pg && (pg.status === 'open' || Date.now() - (pg.endsAt || 0) < 120_000) && (pg.board || []).length;
  if (!show) { card?.remove(); return; }
  if (!card) {
    card = document.createElement('div'); card.className = 'wv-card'; card.dataset.card = 'pil';
    card.innerHTML = '<div class="k"><span>🎯 Price is live</span></div><b class="wv-act-t"></b><ol class="wv-fans-list"></ol>';
    cards.prepend(card);
  }
  const open = pg.status === 'open' && pg.endsAt > Date.now();
  card.querySelector('.wv-act-t').textContent = open
    ? `${pg.players} guessing \u00b7 ${pg.prizePct}% off for the closest under`
    : pg.winner ? `It was ${usd(pg.actualCents)}` : `It was ${usd(pg.actualCents)} \u2014 everyone went over`;
  const k = JSON.stringify([pg.id, pg.status, pg.board, sess?.name]);
  if (card.dataset.k === k) return;
  card.dataset.k = k;
  replaceKids(card.querySelector('.wv-fans-list'), ...(pg.board || []).slice(0, 8).map((b, i) => {
    const li = document.createElement('li'); if (b.name === sess?.name) li.className = 'me';
    const rank = document.createElement('span'); rank.className = 'wv-fan-rank num';
    rank.textContent = open ? '\u00b7' : b.over ? '\u2014' : ['\ud83e\udd47', '\ud83e\udd48', '\ud83e\udd49'][i] || `#${i + 1}`;
    const nm = document.createElement('b'); nm.textContent = b.name; nm.style.color = nameColor(b.name);
    const val = document.createElement('em'); val.className = 'num';
    val.textContent = open ? 'in' : `${usd(b.cents)}${b.over ? ' over' : ''}`;
    li.append(rank, nm, val); return li;
  }));
}

function renderLiveActs(info) {
  const box = $('#wActs'); if (!box || !info) return;
  const now = Date.now(), a = info.auction, gv = info.giveaway, so = info.shoutout, raid = info.raid;
  syncActCard(a && a.status === 'live' && a.endsAt > now ? { kind: 'auction', title: a.title, sub: a.top ? `${a.top.name} leads · ${usd(a.top.amt)}` : `Starts at ${usd(a.start)}` } : gv && gv.status === 'open' ? { kind: 'giveaway', title: gv.prize, sub: 'Open now' } : null);
  const rows = [];
  if (raid && W.raidStay !== raid.at + raid.url && raid.at > now - 4000) {
    const r = actRow('raid', `<span class="wv-act-tag">Raid</span><span class="wv-act-main"><b class="wv-act-t"></b><small class="wv-act-s">The host is sending everyone to their next show</small></span><span class="wv-act-clock num" data-raid="${raid.at}"></span>`);
    r.querySelector('.wv-act-t').textContent = `Heading to ${raid.name}`;
    r.append(actButton('Go now', true, () => goRaid(raid)), actButton('Stay here', false, () => { W.raidStay = raid.at + raid.url; renderLiveActs(W.info); }));
    rows.push(r);
  }
  if (a && (a.status === 'live' || now - (a.endedAt || 0) < 60_000) && a.status !== 'cancelled') {
    const live = a.status === 'live' && a.endsAt > now;
    const mine = !!(a.top && a.top.name === sess?.name && (W.myBids[a.id] != null || W.myMax?.[a.id] != null));
    const next = a.top ? a.top.amt + a.inc : a.start;
    const r = actRow('auction', `<span class="wv-act-tag">${live ? 'Auction' : a.status === 'sold' ? 'Sold' : 'Ended'}</span><span class="wv-act-main"><b class="wv-act-t"></b><small class="wv-act-s"></small></span><span class="wv-act-clock num" ${live ? `data-ends="${a.endsAt}"` : ''}></span>`);
    r.querySelector('.wv-act-t').textContent = `${a.title} · ${usd(a.top ? a.top.amt : a.start)}`;
    const myMax = W.myMax?.[a.id];
    const winning = myMax && myMax > (a.top?.amt || 0) ? `You’re winning · max ${usd(myMax)}` : 'You’re winning';
    r.querySelector('.wv-act-s').textContent = a.top
      ? (live ? (mine ? winning : `${a.top.name} leads`) : a.boughtNow ? (mine ? 'Bought it now — pay to complete' : `Bought now by ${a.top.name}`) : mine ? 'You won!' : `Won by ${a.top.name}`)
      : live ? `No bids yet · raises of ${usd(a.inc)}` : 'No bids';
    r.classList.toggle('mine', mine);
    // The price moved: say so visually. The row is rebuilt silently on every change, so without this the number
    // simply differs from the one that was there a moment ago and nothing marks the moment it went up.
    const at = a.top ? a.top.amt : a.start;
    if (live && (W.lastTop ||= {})[a.id] !== undefined && W.lastTop[a.id] !== at) r.querySelector('.wv-act-t').classList.add('bump');
    (W.lastTop ||= {})[a.id] = at;
    if (live && !mine) {
      // One tap is the next increment and nothing more. A maximum is a different decision -- it is an instruction
      // to keep bidding without being asked again -- so it is behind its own control rather than a second button
      // that looks like the first but quietly means something else.
      r.append(actButton(`Bid ${usd(next)}`, true, (b) => placeBid(a, next, b)));
      r.append(actButton('Set max…', false, (b) => openMaxBid(a, next, b)));
      const bnCut = a.buyNow > 0 ? Math.round(a.buyNow * (a.buyNowPct || 50) / 100) : 0;
      if (a.buyNow > 0 && (!a.top || a.top.amt < bnCut)) {
        r.append(actButton(`Buy now ${usd(a.buyNow)}`, false, (b) => buyNowAuction(a, b)));
      }
    }
    if (!live && mine && a.status === 'sold') r.append(actButton(`Pay ${usd(a.top.amt)}`, true, (b) => payAuction(a, b)));
    rows.push(r);
  }
  const pg = info.pricegame;
  syncPriceBoard(pg);
  if (pg && (pg.status === 'open' || Date.now() - (pg.endsAt || 0) < 60_000)) {
    const open = pg.status === 'open' && pg.endsAt > Date.now();
    const mine = W.myGuess?.[pg.id];
    const r = actRow('pricegame', `<span class="wv-act-tag">Price is live</span><span class="wv-act-main"><b class="wv-act-t"></b><small class="wv-act-s"></small></span><span class="wv-act-clock num" ${open ? `data-ends="${pg.endsAt}"` : ''}></span>`);
    r.querySelector('.wv-act-t').textContent = open ? `What does ${pg.title} cost?` : `${pg.title} · ${usd(pg.actualCents)}`;
    r.querySelector('.wv-act-s').textContent = open
      ? (mine != null ? `You said ${usd(mine)} · free to play · ${pg.players} playing` : `Free to play · closest under wins ${pg.prizePct}% off · ${pg.players} playing`)
      : pg.winner ? `${pg.winner.name} guessed ${usd(pg.winner.cents)} — ${pg.prizePct}% off` : 'Everyone went over — no winner';
    const iWon = !!(pg.winner && sess?.name && pg.winner.name === sess.name);
    r.classList.toggle('mine', iWon);
    // The code is collected once the round names this viewer. It is a receipt, not a key: the discount is applied
    // automatically at checkout because the server stored it against this viewer, so there is nothing to type in.
    if (iWon) {
      void fetchPrize(pg);
      if (W.prize?.game === pg.id) r.querySelector('.wv-act-s').textContent = `${W.prize.code} \u00b7 ${W.prize.pct}% off, applied at checkout`;
    }
    if (open && mine == null) {
      // Free to enter: no purchase, no stake, nothing taken. Reuses the existing .input styling.
      const box = Object.assign(document.createElement('input'), { className: 'input sm', inputMode: 'decimal', placeholder: '$0.00', maxLength: 12 });
      const go = actButton('Guess', true, (b) => sendGuess(pg, box, b));
      box.onkeydown = (e) => { if (e.key === 'Enter') go.click(); };
      r.append(box, go);
    }
    rows.push(r);
  }

  const gb = info.groupbuy;
  if (gb && gb.status === 'open') {
    const r = actRow('groupbuy', `<span class="wv-act-tag">Group buy</span><span class="wv-act-main"><b class="wv-act-t"></b><small class="wv-act-s"></small></span><span class="wv-act-clock num" data-ends="${gb.endsAt}"></span>`);
    r.querySelector('.wv-act-t').textContent = `${gb.title} · ${usd(gb.price)}`;
    // What unlocks next, in the words a viewer can act on: how many more people, and what it drops to.
    r.querySelector('.wv-act-s').textContent = gb.next
      ? `${gb.count} in · ${gb.next.need} more for ${usd(gb.next.cents)}`
      : `${gb.count} in · lowest price unlocked`;
    const mine = W.myGroups?.[gb.id];
    r.classList.toggle('mine', !!mine);
    if (mine) r.querySelector('.wv-act-s').textContent += ' · you’re in';
    else r.append(actButton(`Join · hold ${usd(gb.top)}`, true, (b) => joinGroup(gb, b)));
    // Sharing is the mechanic, not a nicety: the price only falls if more people arrive. Offered to everyone,
    // including those already in, who have the strongest reason of all to go and recruit.
    if (gb.next) r.append(actButton(`Help unlock ${usd(gb.next.cents)}`, false, () => shareGroup(gb)));
    rows.push(r);
  }

  const dr = info.drop;
  if (dr && !dr.ended && dr.status !== 'done') {
    const mineTurn = dr.offer && sess?.name && dr.offer.name === sess.name;
    const r = actRow('drop', `<span class="wv-act-tag">Drop</span><span class="wv-act-main"><b class="wv-act-t"></b><small class="wv-act-s"></small></span><span class="wv-act-clock num" ${dr.offer ? `data-ends="${dr.offer.until}"` : dr.startsAt ? `data-ends="${dr.startsAt}"` : ''}></span>`);
    r.querySelector('.wv-act-t').textContent = dr.priceCents ? `${dr.title} · ${usd(dr.priceCents)}` : dr.title;
    r.querySelector('.wv-act-s').textContent = dr.status === 'scheduled' ? 'Starts soon'
      : mineTurn ? 'Your turn — it’s held for you'
        : dr.offer ? `Offered to ${dr.offer.name}`
          : dr.stock > 0 ? `${dr.stock} left` : 'Sold out';
    r.classList.toggle('mine', !!mineTurn);
    if (dr.status === 'open' && (dr.stock > 0 || mineTurn)) {
      const label = mineTurn ? (dr.priceCents ? `Claim · ${usd(dr.priceCents)}` : 'Claim yours') : dr.priceCents ? `Buy · ${usd(dr.priceCents)}` : 'Buy';
      r.append(actButton(label, true, (b) => buyDrop(dr, b)));
    }
    rows.push(r);
  } else if (dr && !dr.ended) {
    // Sold out is exactly when the waitlist matters, so the card stays and offers a place in the queue.
    const r = actRow('drop', `<span class="wv-act-tag">Drop</span><span class="wv-act-main"><b class="wv-act-t"></b><small class="wv-act-s"></small></span>`);
    r.querySelector('.wv-act-t').textContent = dr.priceCents ? `${dr.title} · ${usd(dr.priceCents)}` : dr.title;
    r.querySelector('.wv-act-s').textContent = 'Sold out — join the list for returns';
    r.append(actButton('Join the list', false, (b) => joinWaitlist(dr, b)));
    rows.push(r);
  }

  if (gv && gv.status !== 'cancelled' && (gv.status === 'open' || now - (gv.endedAt || 0) < 60_000)) {
    const open = gv.status === 'open' && gv.endsAt > now, inIt = !!W.entered[gv.id];
    const won = !!(gv.status === 'drawn' && gv.winner && gv.winner === sess?.name && inIt);
    const r = actRow('giveaway', `<span class="wv-act-tag">Giveaway</span><span class="wv-act-main"><b class="wv-act-t"></b><small class="wv-act-s"></small></span><span class="wv-act-clock num" ${open ? `data-ends="${gv.endsAt}"` : ''}></span>`);
    r.querySelector('.wv-act-t').textContent = gv.prize;
    r.querySelector('.wv-act-s').textContent = gv.status === 'drawn' ? (won ? 'You won! The host will be in touch.' : gv.winner ? `Winner: ${gv.winner}` : 'Nobody entered') : `${gv.entries || 0} entered${inIt ? ' · you’re in' : ''}`;
    r.classList.toggle('mine', won);
    if (open && !inIt) r.append(actButton('Enter', true, (b) => enterGiveaway(gv, b)));
    rows.push(r);
  }
  if (so && !raid) {
    const r = actRow('shoutout', `<span class="wv-act-tag">Shoutout</span><span class="wv-act-main"><b class="wv-act-t"></b><small class="wv-act-s"></small></span>`);
    r.querySelector('.wv-act-t').textContent = so.name; r.querySelector('.wv-act-s').textContent = so.game || 'Go say hi';
    if (so.url) { const l = document.createElement('a'); l.className = 'btn sm'; l.textContent = 'Go follow'; l.href = so.url; l.target = '_blank'; l.rel = 'noopener'; r.append(l); }
    rows.push(r);
  }
  // Rebuild only when something a viewer can see changed (keeps focus and avoids flicker on every poll).
  // Every piece of state a row reads has to be in this key, or the row is built and then thrown away until
  // something else happens to change. The group buy, drop and price game were missing: their cards only appeared
  // when an unrelated change (a viewer signing in) moved the key by coincidence.
  const key = JSON.stringify([
    raid, W.raidStay,
    a && [a.id, a.status, a.top, a.endsAt],
    gv && [gv.id, gv.status, gv.entries, gv.winner, W.entered[gv.id]],
    gb && [gb.id, gb.status, gb.count, gb.price, gb.next?.need, W.myGroups?.[gb.id]],
    dr && [dr.id, dr.status, dr.ended, dr.stock, dr.priceCents, dr.offer?.name, dr.offer?.until],
    pg && [pg.id, pg.status, pg.players, pg.actualCents, pg.winner?.name, W.myGuess?.[pg.id], W.prize?.code],
    so, sess?.name,
  ]);
  if (box.dataset.k !== key) {
    const had = new Set([...box.children].map((x) => x.dataset.kind));
    for (const r of rows) if (!had.has(r.dataset.kind)) r.classList.add('fresh'); // only new rows slide in
    box.dataset.k = key; replaceKids(box, ...rows); tickActs();
  }
  box.hidden = !rows.length;
}
function goRaid(raid) {
  const url = /^\/w\//.test(raid.url) || /^https:\/\//.test(raid.url) ? raid.url : '';
  if (!url) return;
  W.raidStay = raid.at + raid.url; // go once
  location.href = url.startsWith('/w/') ? `${url}${url.includes('?') ? '&' : '?'}raid=${encodeURIComponent(W.info?.title || '')}` : url;
}
function tickActs() {
  const now = Date.now();
  for (const el of $$('#wActs [data-ends]')) el.textContent = mmss(Number(el.dataset.ends) - now);
  for (const el of $$('#wActs [data-raid]')) {
    const left = Number(el.dataset.raid) - now;
    el.textContent = left > 0 ? `in ${Math.ceil(left / 1000)} s` : 'now';
    const raid = W.info?.raid;
    if (left <= 0 && raid && W.raidStay !== raid.at + raid.url) goRaid(raid);
  }
}
// Unified visibility-aware 1s heartbeat (clocks, polls, prediction rings, auctions/raids, momentum decay)
let _hbTick = 0;
function watchHeartbeat() {
  if (document.hidden) return;
  _hbTick++;
  const now = Date.now();
  if (W.info?.live?.on) {
    const lt = $('#wLiveText');
    if (lt) lt.textContent = 'Live · ' + clockText(W.info.live.since);
  }
  updateHudUptime();
  if (W.reactMomentum > 0) {
    W.reactMomentum = Math.max(0, W.reactMomentum - 1.0);
    renderHype(W.info || {});
    renderMoodMeter(W.info || {});
  }
  for (const el of $$('[data-until]')) {
    const ms = Number(el.dataset.until) - now;
    el.textContent = ms > 0 ? `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')} left` : 'ended';
  }
  for (const el of $$('[data-ring]')) {
    const until = Number(el.dataset.ring), from = Number(el.dataset.ringFrom) || until;
    const span = Math.max(1, until - from), left = Math.max(0, until - now);
    const frac = Math.max(0, Math.min(1, left / span));
    const go = el.querySelector('.wv-ring-go');
    if (go) go.style.strokeDashoffset = String((1 - frac) * 100.5);
    el.classList.toggle('soon', left > 0 && left < 10000);
    const n = el.querySelector('b');
    if (n) n.textContent = left <= 0 ? '0' : left >= 60000 ? `${Math.ceil(left / 60000)}m` : String(Math.ceil(left / 1000));
  }
  tickActs();
}
setInterval(watchHeartbeat, 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) watchHeartbeat(); });
// Ambient surround behind the player: a 64×36 copy of the direct video, blurred by CSS, ~8 times a second.
{
  const amb = $('#wAmbient'), ag = amb?.getContext('2d');
  if (ag) setInterval(() => {
    if (wNarrow.matches || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (amb.classList.contains('on')) amb.classList.remove('on');
      return;
    }
    const v = W.direct?.video;
    const on = !document.hidden && W.source === 'direct' && W.direct?.state === 'live' && v && v.readyState >= 2;
    amb.classList.toggle('on', !!on);
    if (on) { try { ag.drawImage(v, 0, 0, amb.width, amb.height); } catch {} }
  }, 125);
}
// Arriving from a raid: say hello.
{ const from = new URLSearchParams(location.search).get('raid'); if (from) setTimeout(() => toast(`👋 You arrived with the raid from ${from.slice(0, 60)}`), 1200); }

function safeSponsorUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '';
  } catch {
    return '';
  }
}

function renderWatchSponsor(info) {
  const slot = $('#wSponsorSlot');
  if (!slot) return;
  const sp = info?.found ? info.sponsors : null;
  if (!sp || !sp.id || (!sp.brand && !sp.headline)) {
    slot.hidden = true;
    slot.dataset.key = '';
    slot.textContent = '';
    return;
  }
  const href = safeSponsorUrl(sp.url);
  const key = JSON.stringify([sp.id, sp.brand || '', sp.headline || '', sp.code || '', href]);
  if (slot.dataset.key === key) { slot.hidden = false; return; }
  slot.dataset.key = key;
  const card = document.createElement('div');
  card.className = 'wv-sponsor-card';
  const copy = document.createElement('div');
  copy.className = 'wv-sponsor-copy';
  const eyebrow = document.createElement('span');
  eyebrow.className = 'wv-sponsor-k';
  eyebrow.textContent = 'Sponsored';
  const title = document.createElement('b');
  title.className = 'wv-sponsor-brand';
  title.textContent = sp.brand || 'Partner';
  const sub = document.createElement('span');
  sub.className = 'wv-sponsor-hl';
  sub.textContent = sp.headline || '';
  copy.append(eyebrow, title);
  if (sp.headline) copy.append(sub);
  const acts = document.createElement('div');
  acts.className = 'wv-sponsor-acts';
  const trackClick = () => {
    api('wsponsorClick', { ...creds(), sponsorId: sp.id }).catch(() => {});
  };
  if (sp.code) {
    const codeBtn = document.createElement('button');
    codeBtn.type = 'button';
    codeBtn.className = 'btn sm ghost wv-sponsor-code';
    codeBtn.textContent = `Code: ${sp.code}`;
    codeBtn.onclick = () => {
      trackClick();
      navigator.clipboard?.writeText(sp.code).then(
        () => toast(`Copied code ${sp.code}`),
        () => toast(`Use code ${sp.code}`),
      );
    };
    acts.append(codeBtn);
  }
  if (href) {
    const a = document.createElement('a');
    a.className = 'btn sm primary wv-sponsor-cta';
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = 'Visit partner';
    a.addEventListener('click', trackClick);
    acts.append(a);
  }
  card.append(copy, acts);
  replaceKids(slot, card);
  slot.hidden = false;
}

// ---------------------------------------------------------------- Watch Party Bento Hub (Creator Profile + Showcase) → ./watch-hub.js
hub = createWatchHub({
  $, $$, W, api, nameColor, openTipDock, openHostDrawer, setTab, MODE_CFG, scrollToMode, voiceOpen,
  initialsOf, handleSubClick, countdownText
});
function renderStreamType(...args) { return hub?.renderStreamType?.(...args); }
function renderCreatorCard(...args) { return hub?.renderCreatorCard?.(...args); }
function renderShowcase(...args) { return hub?.renderShowcase?.(...args); }
if (W.info) {
  hub.renderStreamType(W.info);
  hub.renderCreatorCard(W.info);
  hub.renderShowcase(W.info);
}

// ---------------------------------------------------------------- subscribe
const SUBS = {
  get: () => { try { return JSON.parse(localStorage.getItem('gather:subs') || '{}'); } catch { return {}; } },
  set: (o) => { try { localStorage.setItem('gather:subs', JSON.stringify(o)); } catch {} },
};
const subKey = (h) => (h?.handle || h?.name || '').toLowerCase();
function renderSub(h) {
  const on = !!SUBS.get()[subKey(h)];
  W.subHost = h;
  for (const [btnSel, txtSel] of [['#wSub', '#wSubText'], ['#wSubCard', '#wSubCardText']]) {
    const btn = $(btnSel); if (!btn) continue;
    btn.hidden = !h?.alerts;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
    $(txtSel).textContent = on ? 'Subscribed' : 'Subscribe';
    btn.querySelector('use')?.setAttribute('href', '/icons.svg#i-' + (on ? 'bell-ring' : 'bell'));
  }
  const n = h?.subs || 0;
  const subTxt = h?.alerts ? `${n.toLocaleString()} subscriber${n === 1 ? '' : 's'}` : '';
  $('#wHostSubs').textContent = subTxt;
  if ($('#wCreatorSubs')) $('#wCreatorSubs').textContent = subTxt;
}
async function handleSubClick() {
  const h = W.subHost || {}, all = SUBS.get(), t = all[subKey(h)];
  if (t) {
    if (!(await wConfirm(`You won’t get email alerts when ${h.name || 'they'} go live.`, { title: 'Unsubscribe?', okText: 'Unsubscribe', danger: true }))) return;
    try { await api('wunsub', { t: t === true ? '' : t }); } catch {}
    delete all[subKey(h)]; SUBS.set(all); renderSub(h); toast('Unsubscribed. You won’t get live alerts.');
    return;
  }
  $('#wSubWho').textContent = h.name ? `${h.name} live` : 'a show';
  $('#wSubAsk').hidden = false; $('#wSubDone').hidden = true; $('#wSubErr').hidden = true;
  if (!$('#wSubEmail').value && ACCT?.user?.email) $('#wSubEmail').value = ACCT.user.email;
  $('#wSubDlg').showModal(); $('#wSubEmail').focus();
}
if ($('#wSub')) $('#wSub').onclick = handleSubClick;
if ($('#wSubCard')) $('#wSubCard').onclick = handleSubClick;

$('#wSubForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const go = $('#wSubGo'); go.disabled = true; $('#wSubErr').hidden = true;
  try {
    const r = await api('wsub', { studio: W.info?.handle || W.code || code, email: $('#wSubEmail').value.trim(), origin: location.origin });
    if (r.already) { const all = SUBS.get(); all[subKey(W.subHost)] = all[subKey(W.subHost)] || true; SUBS.set(all); renderSub(W.subHost); $('#wSubDlg').close(); toast('You’re already subscribed.'); return; }
    $('#wSubDoneP').textContent = `We sent a link to ${$('#wSubEmail').value.trim()}. Tap it and you’re in.`;
    $('#wSubAsk').hidden = true; $('#wSubDone').hidden = false;
  } catch (err) { $('#wSubErr').textContent = err.message; $('#wSubErr').hidden = false; }
  finally { go.disabled = false; }
});

(async () => {
  const q = new URLSearchParams(location.search), ok = q.get('subok'), off = q.get('unsub');
  if (!ok && !off) return;
  q.delete('subok'); q.delete('unsub');
  history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : ''));
  try {
    if (ok) {
      const r = await api('wsubok', { t: ok });
      const all = SUBS.get(); const k = String(r?.handle || r?.name || '').toLowerCase(); if (k) all[k] = r.t; SUBS.set(all);
      if (W.subHost) renderSub(W.subHost);
      toast(`You’re subscribed. We’ll email you when ${r.name || 'they'} go live.`);
    } else {
      const r = await api('wunsub', { t: off });
      const all = SUBS.get(); for (const k of Object.keys(all)) if (all[k] === off) delete all[k]; SUBS.set(all);
      if (W.subHost) renderSub(W.subHost);
      toast(r.name ? `Unsubscribed from ${r.name}. No more live alerts.` : 'Unsubscribed.');
    }
  } catch (err) { toast(err.message, true); }
})();

$('#wHostMore').onclick = () => { const on = $('#wHostDesc').classList.toggle('open'); $('#wHostMore').textContent = on ? 'Show less' : 'Show more'; };
let hostAboutRoRaf = 0;
new ResizeObserver(() => {
  if (hostAboutRoRaf) return;
  hostAboutRoRaf = requestAnimationFrame(() => {
    hostAboutRoRaf = 0;
    const p = $('#wHostAbout');
    if (p) $('#wHostMore').hidden = !$('#wHostDesc').classList.contains('open') && p.scrollHeight <= p.clientHeight + 2;
  });
}).observe($('#wHostAbout'));

// ---------------------------------------------------------------- room: who's here, pin, goal, reply, countdown
function renderRoom(info) {
  const on = !!info.found;
  const names = on ? (info.here || []) : [], n = on ? info.viewers || 0 : 0;
  $('#wHere').hidden = !on || names.length < 1;
  const key = names.join('|');
  if ($('#wHereAvs').dataset.k !== key) {
    $('#wHereAvs').dataset.k = key;
    replaceKids($('#wHereAvs'), ...names.slice(0, 7).map((nm) => { const a = document.createElement('i'); a.textContent = initialsOf(nm); a.title = nm; a.style.background = nameColor(nm); return a; }));
  }
  const others = Math.max(0, n - Math.min(7, names.length));
  $('#wHereN').textContent = names.length ? (others ? `+${others.toLocaleString()} watching` : 'watching now') : `${n.toLocaleString()} watching now`;
  const pin = on ? (info.watch?.pin || '') : '';
  $('#wPin').hidden = !pin;
  $('#wPinText').textContent = pin;
  $('#wPinBy').textContent = `Pinned by ${info.host?.name || 'the host'}`;

  // Sync People hero presence stack & Live show snapshot card
  const peopleTotal = $('#wPeopleTotal');
  const displayN = Math.max(n, names.length, on ? 1 : 0);
  if (peopleTotal) peopleTotal.textContent = `${displayN.toLocaleString()} watching now`;
  const stack = $('#wPeopleAvStack');
  if (stack) {
    const stackNames = names.length ? names.slice(0, 5) : [info.host?.name || 'Host'];
    const sk = stackNames.join('|') + ':' + displayN;
    if (stack.dataset.k !== sk) {
      stack.dataset.k = sk;
      const dots = stackNames.map((nm) => {
        const s = document.createElement('span');
        s.className = 'wv-pav';
        s.textContent = initialsOf(nm);
        s.title = nm;
        s.style.background = nameColor(nm);
        return s;
      });
      const overflow = Math.max(0, displayN - stackNames.length);
      if (overflow > 0) {
        const m = document.createElement('span');
        m.className = 'wv-pav more num';
        m.textContent = `+${overflow > 99 ? '99' : overflow}`;
        dots.push(m);
      }
      replaceKids(stack, ...dots);
    }
  }
  if ($('#wPulseEmpty')) {
    const hasDetails = !$('#wPin').hidden || !$('#wHere').hidden || !$('#wFansWrap').hidden || !$('#wTeamWrap').hidden || !$('#wTopsWrap').hidden;
    $('#wPulseEmpty').hidden = hasDetails;
  }
  const liveStatus = $('#wLiveShowStatus');
  const liveNote = $('#wLiveShowNote');
  if (liveStatus) {
    liveStatus.textContent = info.live?.on
      ? `On air · ${displayN.toLocaleString()} watching`
      : W.direct?.state === 'live'
        ? `Live direct · ${displayN.toLocaleString()} watching`
        : `${info.title || 'Live show'} · Ready`;
  }
  if (liveNote) {
    liveNote.textContent = pin || info.watch?.about || 'Earn +1 XP every minute you watch and unlock priority queue & chat highlights.';
  }
  $('#wMsgs').dataset.welcome = '';
  renderWelcome(info);
  syncRailStrip();
}

// Wire enhanced Live & People sidebar hub actions
$$('#wLiveHub .wv-lr-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    sendReact(btn.dataset.lreact || '🔥');
    btn.classList.remove('pop'); void btn.offsetWidth; btn.classList.add('pop');
  });
});
$('#wLiveActTip')?.addEventListener('click', () => {
  setTab('chat');
  if (!$('#wTipBtn')?.hidden) openTipDock(true);
  else toast('Super Chat opens when the host enables tips for this show.');
});
$('#wLiveActAsk')?.addEventListener('click', () => {
  setTab('chat');
  const ask = $('#wAsk');
  if (ask && ask.getAttribute('aria-pressed') !== 'true') ask.click();
  $('#wText')?.focus();
});
$('#wLiveActClip')?.addEventListener('click', () => {
  const clip = $('#wClip');
  if (clip && !clip.hidden) clip.click();
  else toast('30s clips unlock once the live stream video is running.');
});
$('#wLiveActRoom')?.addEventListener('click', () => {
  setTab('stage'); $('#wMoreShow').open = true;
  $('[data-sc-tab="room"]')?.click();
  $('#wPaneRoom')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});
$('#wLiveShareBtn')?.addEventListener('click', () => {
  if ($('#wShareTop')) $('#wShareTop').click();
  else navigator.clipboard?.writeText(location.href).then(() => toast('Show link copied!'));
});
$('#wPeopleInviteBtn')?.addEventListener('click', () => {
  navigator.clipboard?.writeText(location.href)
    .then(() => toast('Watch party link copied — share it with friends!'))
    .catch(() => { if ($('#wShareTop')) $('#wShareTop').click(); });
});
$('#wPeopleRoomBtn')?.addEventListener('click', () => {
  setTab('stage'); $('#wMoreShow').open = true;
  $('[data-sc-tab="room"]')?.click();
  $('#wPaneRoom')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});
$('#wPeopleSearch')?.addEventListener('input', applyPeopleFilter);

$('#wGuest').onclick = () => {
  W.guestThen = ACCT.then; ACCT.then = null;
  $('#wSignDlg').close();
  $('#wName').value = store.get('name', '') || '';
  showErr('#wNameErr', '');
  $('#wGuestBar').hidden = false;
  $('#wName').focus();
};

$('#wMsgs').addEventListener('click', (e) => {
  if (matchMedia('(hover: hover)').matches || e.target.closest('button, a')) return;
  const li = e.target.closest('li.row'); if (!li) return;
  const on = !li.classList.contains('tapped');
  for (const x of $$('#wMsgs li.tapped')) x.classList.toggle('tapped', false);
  li.classList.toggle('tapped', on);
});

function renderGoal(info) {
  const goal = info.found ? info.watch?.goal : null;
  $('#wGoal').hidden = !goal;
  if (!goal) return;
  const raised = info.raised || 0, p = Math.min(100, Math.round(raised / goal.target * 100));
  $('#wGoalLabel').textContent = '🎯 ' + (goal.label || 'Community goal');
  $('#wGoalBar').style.width = p + '%';
  $('#wGoalN').textContent = `$${Math.round(raised).toLocaleString()} / $${goal.target.toLocaleString()}`;
  $('#wGoal').classList.toggle('done', p >= 100);
}

function setReply(m) {
  W.reply = m ? { name: m.name, text: m.text } : null;
  $('#wReplyTo').hidden = !m;
  if (m) { $('#wReplyName').textContent = m.name; $('#wText').focus(); }
}
$('#wReplyX').onclick = () => {
  const focused = document.activeElement === $('#wReplyX');
  setReply(null);
  if (focused && $('#wText').getClientRects().length) $('#wText').focus();
};

function countdownText(when) {
  const ms = when - Date.now();
  if (ms <= 0) return 'Starting any minute. This page plays by itself.';
  const d = Math.floor(ms / 864e5), h = Math.floor(ms / 36e5) % 24, m = Math.floor(ms / 6e4) % 60, s = Math.floor(ms / 1e3) % 60;
  const at = new Date(when).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return `Starts in ${d ? d + 'd ' : ''}${d || h ? h + 'h ' : ''}${m}m ${d ? '' : s + 's'} · ${at}`.replace(/\s+·/, ' ·');
}
setInterval(() => {
  const i = W.info;
  if (i?.offline && i.next && !$('#wEmpty').hidden) $('#wEmptyP').textContent = countdownText(i.next.when);
  for (const el of $$('[data-next-cd]')) {
    const w = Number(el.dataset.nextCd);
    if (w) el.textContent = countdownText(w);
  }
}, 1000);
function renderEmptyExtras(info) {
  const acts = $('#wEmptyActs');
  const key = `${!!(info.offline && info.host?.alerts)}|${info.ended ? (W.last?.links || [])[0]?.url || '' : ''}`;
  if (acts.dataset.k === key) return; acts.dataset.k = key;
  for (const x of acts.querySelectorAll('.extra')) x.remove();
  const add = (el) => { el.classList.add('extra'); acts.prepend(el); };
  if (info.offline && info.host?.alerts) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn sm primary'; b.innerHTML = '<svg class="i" aria-hidden="true"><use href="/icons.svg#i-bell"/></svg>Remind me'; b.onclick = () => $('#wSub').click(); add(b); }
  const replay = info.ended && (W.last?.links || [])[0];
  if (replay) { const a = document.createElement('a'); a.className = 'btn sm primary'; a.href = replay.url; a.target = '_blank'; a.rel = 'noopener'; a.innerHTML = '<svg class="i" aria-hidden="true"><use href="/icons.svg#i-play"/></svg>Watch the replay'; add(a); }
}

// ============================================================================
// V7 INTERACTIVE WATCH FEATURES:
// 1. Buy Without Leaving (embedded checkout + live stock + purchase alert)
// 2. AI Catch-up ("Missed 10 minutes?" with jump-to-moment links)
// 3. Private Watch-Party Rooms (synced side room with friend code)
// 4. Live Translation (captions + chat)
// 5. Super Chat "Moments" (shareable shout-out replay card)
// 6. Hot Seat (60-second camera slot unlocked by Hot Seat super chat)
// ============================================================================

let shopCheckoutMount = null;
let shopCheckoutEpoch = 0;

/**
 * Open Stripe's embedded checkout in the page.
 *
 * Five call sites used to carry their own copy of this: build the bar, wire Cancel, destroy any previous mount,
 * init, mount, and tear down again in onComplete. Five copies of a teardown is five chances to leak an iframe,
 * and they had already drifted -- some scrolled into view, some did not; some reported an expired checkout, some
 * swallowed it.
 *
 * `label` is what the buyer reads while they pay, so it names the thing and the amount. `onPaid` runs after Stripe
 * reports completion, with the bar showing that we are confirming -- the money is not ours to confirm, so the
 * server is asked.
 */
async function openCheckout({ clientSecret, pk, account, label, onPaid }) {
  const host = $('#wShopCheckout');
  if (!host || !clientSecret || !pk) return false;
  const epoch = ++shopCheckoutEpoch;
  try { shopCheckoutMount?.destroy(); } catch {} shopCheckoutMount = null;
  const current = () => epoch === shopCheckoutEpoch && !host.hidden;
  const close = () => {
    if (epoch !== shopCheckoutEpoch) return;
    shopCheckoutEpoch++;
    try { shopCheckoutMount?.destroy(); } catch {} shopCheckoutMount = null;
    host.hidden = true; replaceKids(host);
  };
  host.hidden = false;
  host.innerHTML = '<div class="wv-co-bar"><b>Opening secure checkout…</b><button type="button" class="btn sm ghost" id="wCoCancel">Cancel</button></div><div id="wCoMount"></div>';
  $('#wCoCancel').onclick = close;
  $('#wTabShop').hidden = false;
  if (!(W.info?.shop?.items || []).length && W.info?.streamType !== 'shopping') $('#wTabShop').textContent = 'Checkout';
  setTab('shop');
  let pending;
  try {
    const stripe = (await loadStripe())(pk, account ? { stripeAccount: account } : undefined);
    if (!current()) return false;
    pending = await stripe.initEmbeddedCheckout({
    fetchClientSecret: async () => clientSecret,
    onComplete: async () => {
      const bar = current() ? host.querySelector('.wv-co-bar b') : null;
      if (bar) bar.textContent = 'Confirming payment with Stripe…';
      try { await onPaid?.(); } finally { close(); poll(); }
    },
    });
  } catch (error) { if (!current()) return false; throw error; }
  if (!current()) { try { pending?.destroy(); } catch {} return false; }
  shopCheckoutMount = pending;
  const mount = $('#wCoMount'); if (mount) pending.mount(mount);
  const bar = host.querySelector('.wv-co-bar b'); if (bar && label) bar.textContent = label;
  host.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return true;
}
async function buyProductInline(drop, sale) {
  const host = $('#wShopCheckout');
  if (!drop || !host) return;
  try {
    await ensureSession();
    if (!sess?.named) { openSignIn(); return; }
    const r = await api('wshopbuy', { ...creds(), itemId: drop.id });
    if (r.mode === 'stripe' && r.clientSecret && r.pk) {
      await openCheckout({
        ...r, label: `${drop.title} · ${salePriceOf(drop, sale) || money(drop.price)}`,
        onPaid: async () => {
          const done = await confirmShopOrder(r.orderId);
          if (done.expired) toast('Checkout expired before payment completed.', true);
          else toast(done.ok ? `Order confirmed! Thanks for grabbing ${drop.title}.` : 'Payment received — your order is finalizing.');
        },
      });
    } else {
      host.hidden = true; replaceKids(host);
      toast(`Reserved ${drop.title}!${r.remaining != null ? ` (${r.remaining} left)` : ''}`);
      if (r.url && /^https?:\/\//i.test(r.url)) {
        const a = document.createElement('a'); a.href = r.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.click();
      }
      poll();
    }
  } catch (e) {
    host.hidden = true; replaceKids(host);
    toast(e.message || 'Couldn’t start checkout right now.');
  }
}

/** The bag: one card payment for everything in it, in the page (never the store's own site). */
async function checkoutBag(lines, total, onPaid, coupon = '') {
  const host = $('#wShopCheckout');
  if (!host || !lines?.length) return;
  try {
    await ensureSession();
    if (!sess?.named) { openSignIn(); return; }
    const cleanCoupon = String(coupon || W.bagCoupon || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 20);
    const r = await api('wcartbuy', { ...creds(), lines: lines.map((l) => ({ id: l.id, qty: l.qty })), ...(cleanCoupon ? { coupon: cleanCoupon } : {}) });
    const promoTag = r.promo ? ` (${r.promo.kind === 'coupon' ? r.promo.code : r.promo.label} · ${r.promo.pct}% off)` : '';
    await openCheckout({
      ...r, label: `Your bag · ${'$' + (r.cents / 100).toFixed(2)}${promoTag}`,
      onPaid: async () => {
        const done = await confirmShopOrder(r.orderId);
        if (done.expired) { toast('Checkout expired before payment completed.', true); return; }
        const n = lines.reduce((acc, l) => acc + l.qty, 0);
        toast(done.ok ? `Order confirmed! Thanks for grabbing ${n} item${n === 1 ? '' : 's'}.` : 'Payment received — your order is finalizing.');
        onPaid?.();
      },
    });
  } catch (e) {
    host.hidden = true; replaceKids(host);
    toast(e.message || 'Couldn’t start checkout right now.', true);
  }
}

// ---- AI Catch-up ("Live recap" + "Key moments") ----
async function loadCatchup() {
  const body = $('#wCatchupBody');
  if (!body) return;
  const btn = $('#wCatchupBtn');
  const btnLbl = btn?.querySelector('span');
  const sumEl = $('#wCatchupSummary');
  const updEl = $('#wCatchupUpdated');
  const cntEl = $('#wCatchupCount');
  if (btn) {
    btn.disabled = true;
    btn.classList.add('loading');
    if (btnLbl) btnLbl.textContent = 'Updating…';
    else btn.textContent = 'Updating…';
  }
  try {
    const r = await api('wcatchup', { studio: code });
    const summaryText = (r.summary || '').trim() || 'Here is what just happened on stream.';
    if (sumEl) sumEl.textContent = summaryText;
    if (updEl) {
      const now = new Date();
      updEl.textContent = `Updated ${now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    }
    const moments = Array.isArray(r.moments) ? r.moments : [];
    W.catchup = moments; // the timeline under the player reads the same recap, not a second store
    recordMoments(W.info);
    if (cntEl) cntEl.textContent = `${moments.length} ${moments.length === 1 ? 'moment' : 'moments'}`;

    const wrap = document.createElement('div');
    wrap.className = 'wv-cu-list';
    if (!moments.length) {
      const em = document.createElement('div');
      em.className = 'wv-cu-empty-state';
      em.innerHTML = '<svg class="i sm" aria-hidden="true"><use href="/icons.svg#i-clock"/></svg>';
      const txt = document.createElement('span');
      txt.textContent = 'Quiet last 10 minutes — highlights appear here as captions, super chats & challenges happen.';
      em.append(txt);
      wrap.append(em);
    } else {
      const ul = document.createElement('ul');
      ul.className = 'wv-cu-ul';
      for (const m of moments) {
        const li = document.createElement('li');
        const agoMin = Math.max(0, Math.round((Date.now() - (m.ts || Date.now())) / 60000));
        const t = document.createElement('span');
        t.className = 'wv-cu-time num';
        t.textContent = agoMin ? `${agoMin}m ago` : 'Just now';

        const info = document.createElement('div');
        info.className = 'wv-cu-txt';
        const titleEl = document.createElement('b');
        titleEl.textContent = m.title || 'Stream moment';
        info.append(titleEl);
        if (m.detail) {
          const detEl = document.createElement('span');
          detEl.textContent = m.detail;
          info.append(detEl);
        }
        li.append(t, info);

        if (m.msgId) {
          const jump = document.createElement('button');
          jump.type = 'button';
          jump.className = 'wv-cu-jump';
          jump.innerHTML = '<span>Jump</span><svg class="i sm" aria-hidden="true"><use href="/icons.svg#i-arrow-up-right"/></svg>';
          jump.onclick = () => {
            setTab('chat');
            const target = $(`#wMsgs [data-id="${cssEsc(m.msgId)}"]`);
            if (target) {
              target.scrollIntoView({ block: 'center', behavior: 'smooth' });
              target.classList.add('flash');
              setTimeout(() => target.classList.remove('flash'), 1600);
            } else {
              toast('That chat moment scrolled past the live window.');
            }
          };
          li.append(jump);
        }
        ul.append(li);
      }
      wrap.append(ul);
    }
    replaceKids(body, wrap);
  } catch (e) {
    if (updEl) updEl.textContent = 'Offline';
    const err = document.createElement('div');
    err.className = 'wv-cu-empty-state';
    err.textContent = e.message || 'Could not load recap right now.';
    replaceKids(body, err);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('loading');
      if (btnLbl) btnLbl.textContent = 'Refresh recap';
      else btn.textContent = 'Refresh recap';
    }
  }
}
$('#wCatchupBtn')?.addEventListener('click', loadCatchup);
$$('.wv-sc-tab[data-sc-tab="catchup"]').forEach((t) => t.addEventListener('click', () => {
  if (!$('#wCatchupBody')?.querySelector('.wv-cu-list')) loadCatchup();
}));

// ---- Private Watch-Party Rooms ----
const WROOM = { code: store.get('wroom:' + code, ''), timer: null };
function renderWatchRoomState(data) {
  const active = !!(WROOM.code && data?.found !== false);
  if ($('#wRoomSetup')) $('#wRoomSetup').hidden = active;
  if ($('#wRoomLive')) $('#wRoomLive').hidden = !active;
  if ($('#wCntRoom')) {
    const n = data?.members?.length || 0;
    $('#wCntRoom').hidden = !active || !n;
    $('#wCntRoom').textContent = String(n);
  }
  if (!active) return;
  if ($('#wRoomCodeTxt')) $('#wRoomCodeTxt').textContent = WROOM.code;
  if ($('#wRoomRoster') && data?.members) $('#wRoomRoster').textContent = `${data.members.length} here: ${data.members.slice(0, 5).join(', ')}`;
  const ul = $('#wRoomMsgs');
  if (ul && Array.isArray(data?.chat)) {
    const atBottom = ul.scrollHeight - ul.scrollTop - ul.clientHeight < 40;
    replaceKids(ul, ...data.chat.map((m) => {
      const li = document.createElement('li');
      const d = new Date(m.ts || Date.now()).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      li.append(Object.assign(document.createElement('b'), { textContent: m.name }), Object.assign(document.createElement('span'), { textContent: m.text }), Object.assign(document.createElement('time'), { textContent: d }));
      return li;
    }));
    if (!data.chat.length) ul.append(Object.assign(document.createElement('li'), { className: 'empty', textContent: 'Share the room code with friends to chat privately while watching.' }));
    if (atBottom) ul.scrollTop = ul.scrollHeight;
  }
}
async function pollWatchRoom() {
  if (!WROOM.code || !sess?.vid) return;
  try {
    const r = await api('wroomPoll', { ...creds(), room: WROOM.code });
    if (!r.found) { leaveWatchRoom(true); return; }
    renderWatchRoomState(r);
  } catch {}
}
function startWatchRoomPoll() {
  clearInterval(WROOM.timer);
  if (!WROOM.code) return;
  pollWatchRoom();
  WROOM.timer = setInterval(pollWatchRoom, 2500);
}
function leaveWatchRoom(silent) {
  WROOM.code = '';
  store.set('wroom:' + code, '');
  clearInterval(WROOM.timer);
  renderWatchRoomState({ found: false });
  if (!silent) toast('Left the private watch room.');
}
$('#wRoomCreate')?.addEventListener('click', async () => {
  try {
    await ensureSession();
    if (!sess?.named) { openSignIn(); return; }
    const r = await api('wroomCreate', { ...creds() });
    WROOM.code = r.room; store.set('wroom:' + code, r.room);
    renderWatchRoomState({ found: true, members: [sess.name], chat: [] });
    startWatchRoomPoll();
    toast(`Private room ${r.room} created — share the code with friends!`);
  } catch (e) { toast(e.message || 'Could not create watch room.'); }
});
$('#wRoomJoinForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const rm = ($('#wRoomCodeIn')?.value || '').trim().toUpperCase();
  if (!rm) return;
  try {
    await ensureSession();
    if (!sess?.named) { openSignIn(); return; }
    const r = await api('wroomJoin', { ...creds(), room: rm });
    WROOM.code = r.room; store.set('wroom:' + code, r.room);
    if ($('#wRoomCodeIn')) $('#wRoomCodeIn').value = '';
    startWatchRoomPoll();
    toast(`Joined watch room ${r.room}!`);
  } catch (err) { toast(err.message || 'Watch room not found.'); }
});
$('#wRoomSendForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const inp = $('#wRoomMsgIn');
  const text = (inp?.value || '').trim();
  if (!text || !WROOM.code) return;
  inp.value = '';
  try {
    await ensureSession();
    await api('wroomSend', { ...creds(), room: WROOM.code, text });
    pollWatchRoom();
  } catch (err) { toast(err.message || 'Could not send message.'); }
});
$('#wRoomCopy')?.addEventListener('click', () => {
  if (!WROOM.code) return;
  const shareUrl = `${location.origin}${location.pathname}?room=${encodeURIComponent(WROOM.code)}`;
  navigator.clipboard?.writeText(shareUrl).then(() => toast(`Copied room invite (${WROOM.code})!`)).catch(() => toast(`Room code: ${WROOM.code}`));
});
$('#wRoomLeave')?.addEventListener('click', () => leaveWatchRoom(false));
(() => {
  const urlRoom = new URLSearchParams(location.search).get('room');
  if (urlRoom && /^[a-z0-9]{4,8}$/i.test(urlRoom)) {
    WROOM.code = urlRoom.toUpperCase();
    store.set('wroom:' + code, WROOM.code);
  }
  if (WROOM.code) setTimeout(() => { if (sess?.vid) startWatchRoomPoll(); }, 1500);
})();

// ---- Live Translation (captions + chat) ----
// Dojo translation is unqualified. Display the original, never silently label it as translated.
W.lang = '';
function applyLiveTranslation() {}
if ($('#wLangSel')) {
  $('#wLangSel').value = '';
  $('#wLangSel').disabled = true;
  $('#wLangSel').title = 'Dojo translation unavailable; showing originals';
}

// ---- Super Chat "Moments" (shareable shout-out replay card) ----
let activeMoment = null;
function openMomentCard(m) {
  const dlg = $('#wMomentDlg');
  const cv = $('#wMomentCanvas');
  if (!dlg || !cv || !m) return;
  activeMoment = m;
  const ctx = cv.getContext('2d');
  const Wc = cv.width, Hc = cv.height;
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#38bdf8';
  const hostName = W.info?.host?.name || W.info?.title || 'Live Show';
  const showTitle = W.info?.title || 'Live Broadcast';

  const g = ctx.createLinearGradient(0, 0, Wc, Hc);
  g.addColorStop(0, '#090d18'); g.addColorStop(0.6, '#10182b'); g.addColorStop(1, '#0b1020');
  ctx.fillStyle = g; ctx.fillRect(0, 0, Wc, Hc);
  const rad = ctx.createRadialGradient(Wc * 0.85, Hc * 0.18, 20, Wc * 0.85, Hc * 0.18, 420);
  rad.addColorStop(0, accent + '44'); rad.addColorStop(1, 'transparent');
  ctx.fillStyle = rad; ctx.fillRect(0, 0, Wc, Hc);

  ctx.fillStyle = accent;
  ctx.beginPath(); ctx.roundRect(48, 44, 232, 42, 21); ctx.fill();
  ctx.fillStyle = '#061018'; ctx.font = '700 18px system-ui, -apple-system, sans-serif';
  ctx.fillText('SUPER CHAT MOMENT', 66, 71);

  ctx.fillStyle = '#ffffff'; ctx.font = '800 56px system-ui, -apple-system, sans-serif';
  ctx.fillText(String(m.paid || '$5'), 48, 168);

  ctx.fillStyle = 'rgba(255,255,255,0.75)'; ctx.font = '600 24px system-ui, -apple-system, sans-serif';
  ctx.fillText(`${m.name || 'Viewer'} got a shout-out on ${hostName}’s stream`, 48, 216);

  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.roundRect(48, 250, Wc - 96, 174, 18); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#f8fafc'; ctx.font = '600 28px system-ui, -apple-system, sans-serif';
  const words = String(m.text || 'Thanks for the awesome stream!').split(/\s+/);
  let line = '', y = 306;
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > Wc - 156 && line) { ctx.fillText(line, 76, y); line = w; y += 38; if (y > 395) break; }
    else line = test;
  }
  if (line && y <= 405) ctx.fillText(line, 76, y);

  ctx.fillStyle = 'rgba(255,255,255,0.58)'; ctx.font = '500 18px system-ui, -apple-system, sans-serif';
  ctx.fillText(showTitle.slice(0, 62), 48, Hc - 42);
  ctx.textAlign = 'right';
  ctx.fillText(location.host, Wc - 48, Hc - 42);
  ctx.textAlign = 'left';

  dlg.showModal();
}
$('#wMomentCopy')?.addEventListener('click', () => {
  if (!activeMoment) return;
  const hostName = W.info?.host?.name || 'the host';
  const txt = `I got a ${activeMoment.paid || ''} shout-out on ${hostName}’s live stream! “${activeMoment.text || ''}” ${location.href}`;
  navigator.clipboard?.writeText(txt).then(() => toast('Copied shout-out text!')).catch(() => toast('Ready to share!'));
});
$('#wMomentDl')?.addEventListener('click', () => {
  const cv = $('#wMomentCanvas');
  if (!cv) return;
  const a = document.createElement('a');
  a.download = `super-chat-moment-${Date.now()}.png`;
  a.href = cv.toDataURL('image/png');
  a.click();
});

// ---- Hot Seat (60s camera slot unlocked by Hot Seat super chat) ----
function syncHotSeatBtn(info) {
  const btn = $('#wHotSeatBtn');
  if (!btn) return;
  const pass = info?.hotSeatPass;
  const active = !!(pass && pass.expires > Date.now());
  btn.hidden = !active;
  if (active) {
    btn.textContent = `🔥 Join Hot Seat (${pass.sec || 60}s)`;
  }
}
$('#wHotSeatBtn')?.addEventListener('click', async () => {
  try {
    await ensureSession();
    const r = await api('whotseat', { ...creds() });
    toast(`Hot Seat claimed! Get ready — you have ${r.sec || 60}s on camera when the host pulls you in.`);
  } catch (e) {
    toast(e.message || 'Send a Hot Seat super chat to unlock the 60-second camera slot.');
  }
});
