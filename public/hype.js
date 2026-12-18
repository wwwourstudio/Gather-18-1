// How loud the room is, from the chat the show already has and the reactions viewers already send.
// One reading, shared: the watch page draws it as the hype meter, and the studio shows the same number
// in the Gaming view of the Stream Controller, so a host and a viewer are never looking at two answers.
const MOOD_POS = new Set([
  'love', 'loved', 'loving', 'great', 'awesome', 'amazing', 'fire', 'nice', 'good', 'cool', 'best',
  'congrats', 'congratulations', 'happy', 'thanks', 'thank', 'helpful', 'brilliant', 'insane', 'w',
  'gg', 'pog', 'poggers', 'hype', 'hyped', 'lfg', 'letsgo', 'yes', 'yay', 'wow', 'beautiful',
  'clean', 'genius', 'super', 'excited', 'fun', 'enjoying', 'enjoyed', 'fav', 'favorite', 'respect',
  'clap', 'gem', 'goat', 'agreed', 'agree', 'true', 'facts', 'solid', 'epic', 'clutch', 'perfect',
  'incredible', 'unreal', 'sweet', 'dope', 'sick', 'lit', 'valid', 'smart', 'sharp', 'bright',
  'kind', 'welcome', 'cheers', 'bravo', 'win', 'winning', 'hilarious', 'funny', 'lmao', 'lol',
]);
const MOOD_NEG = new Set([
  'bad', 'hate', 'hated', 'worst', 'boring', 'awful', 'terrible', 'broken', 'lag', 'laggy', 'lagging',
  'muted', 'echo', 'glitch', 'glitching', 'bug', 'trash', 'cringe', 'sad', 'angry', 'mad', 'annoying',
  'dislike', 'confusing', 'confused', 'lost', 'ugly', 'slow', 'fail', 'failed', 'scam', 'fake', 'l',
  'stop', 'ugh', 'yikes', 'mid', 'awkward', 'unwatchable', 'toxic', 'spam', 'wrong', 'weak', 'sucks',
  'horrible', 'disappointed', 'rip', 'dead', 'freeze', 'frozen', 'stutter', 'noisy', 'loud',
]);
const MOOD_NEGATORS = new Set(['not', 'no', 'never', 'dont', "don't", 'cant', "can't", 'isnt', "isn't", 'wasnt', "wasn't", 'didnt', "didn't", 'hardly', 'barely']);
const MOOD_BOOST = new Set(['so', 'very', 'super', 'really', 'extremely', 'totally', 'mega', 'ultra', 'hella', 'incredibly', 'absolutely']);
const MOOD_EMOJI_POS = /[\u{2764}\u{1F9E1}\u{1F49B}\u{1F49A}\u{1F499}\u{1F49C}\u{1FA77}\u{1F90D}\u{1F525}\u{1F44F}\u{1F389}\u{1F64C}\u{1F973}\u{1F60D}\u{1F929}\u{1F604}\u{1F601}\u{1F60A}\u{1F602}\u{1F923}\u{1F4AF}\u{2728}\u{1F680}\u{1F44D}\u{1F64F}\u{1FAF6}\u{1F496}\u{1F3B6}\u{1F451}\u{1F3C6}]/gu;
const MOOD_EMOJI_NEG = /[\u{1F621}\u{1F92C}\u{1F44E}\u{1F494}\u{1F62D}\u{1F622}\u{1F61E}\u{1F614}\u{1F612}\u{1F644}\u{1F624}\u{1F922}\u{1F92E}\u{1F480}\u{1F629}\u{1F62B}\u{1F616}]/gu;

/** One chat message, from -1 (tense) to +1 (hyped). A paid message starts warm: someone meant it. */
export function scoreMessageSentiment(text, meta = {}) {
  const s = String(text || '');
  let raw = meta.paid ? 0.55 : 0;
  const posE = (s.match(MOOD_EMOJI_POS) || []).length;
  const negE = (s.match(MOOD_EMOJI_NEG) || []).length;
  raw += posE * 0.7 - negE * 0.8;
  const words = s.toLowerCase().replace(/[^a-z0-9'\s]/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    let hit = MOOD_POS.has(w) ? 1 : MOOD_NEG.has(w) ? -1 : 0;
    if (!hit) continue;
    const prev = i > 0 ? words[i - 1] : '';
    const prev2 = i > 1 ? words[i - 2] : '';
    if (MOOD_BOOST.has(prev)) hit *= 1.35;
    if (MOOD_NEGATORS.has(prev) || MOOD_NEGATORS.has(prev2)) hit *= -0.8;
    raw += hit;
  }
  const exclaims = Math.min(3, (s.match(/!/g) || []).length);
  if (raw > 0) raw += exclaims * 0.12;
  else if (raw < 0) raw -= exclaims * 0.1;
  return Math.tanh(raw * 0.65);
}

const STATE_LABEL = { hype: 'Hyped 🔥', warm: 'Upbeat', steady: 'Steady', mixed: 'Mixed', tense: 'Tense', idle: 'Calm' };

/**
 * The room's reading right now.
 * `chat` is the recent messages, `reacts` the feed's reaction counts, `momentum` the local burst of
 * reactions that haven't reached the feed yet. Returns { pct, state, label, parts, idle }.
 */
export function hypeReading({ chat = [], reacts = {}, momentum = 0 } = {}) {
  const items = chat.slice(-30);
  const reactTotal = Object.values(reacts || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  const hypeFactor = Math.min(1, (reactTotal + momentum) / 25);

  if (!items.length && reactTotal === 0 && momentum === 0) {
    return { pct: 50, state: 'idle', label: STATE_LABEL.idle, parts: '', idle: true };
  }

  let weighted = 0, wSum = 0, pos = 0;
  for (let i = 0; i < items.length; i++) {
    const sc = scoreMessageSentiment(items[i].text, items[i]);
    if (sc >= 0.2) pos++;
    const w = Math.pow(0.92, items.length - 1 - i);
    weighted += sc * w;
    wSum += w;
  }
  const chatAvg = wSum ? weighted / wSum : 0;
  const chatPct = Math.round(((chatAvg + 1) / 2) * 100);
  const reactWeight = items.length ? Math.min(0.45, 0.15 + hypeFactor * 0.3) : 1;
  const reactPct = Math.round(58 + hypeFactor * 40);
  const pct = Math.max(0, Math.min(100, Math.round(chatPct * (1 - reactWeight) + reactPct * reactWeight)));

  const state = pct >= 76 ? 'hype' : pct >= 60 ? 'warm' : pct >= 44 ? 'steady' : pct >= 28 ? 'mixed' : 'tense';
  const parts = [];
  if (items.length) parts.push(`${items.length} msg${items.length === 1 ? '' : 's'} (${pos} positive)`);
  if (reactTotal + momentum > 0) parts.push(`${reactTotal + Math.round(momentum)} reactions`);
  return { pct, state, label: STATE_LABEL[state], parts: parts.join(' · '), idle: false };
}
