'use strict';
// Original local policy. Not a learned model, moderation service, ban system,
// or cross-platform enforcement. Decisions affect one message only.
const { createHmac } = require('node:crypto');
const ACTIONS = new Set(['allow', 'review', 'block']);
const DEFAULT_TERMS = Object.freeze(['fuck','fucking','shit','bullshit','motherfucker','asshole','bitch','cunt']);
const DEFAULT = Object.freeze({ profanity:'block', uncertain:'review', spam:'review',
  terms:DEFAULT_TERMS, allowTerms:Object.freeze([]), rateLimit:5, duplicateLimit:3, windowMs:10000 });
const normalize = text => text.normalize('NFKC').replace(/\p{Cf}/gu,'').toLowerCase();
const tokens = text => normalize(text).match(/[\p{L}\p{M}\p{N}]+/gu) || [];
function checkedAction(v, d) {
  if (v === undefined) return d;
  if (!ACTIONS.has(v)) throw new TypeError('Invalid moderation action');
  return v;
}
function checkedInt(v, d, lo, hi) {
  if (v === undefined) return d;
  if (!Number.isInteger(v) || v < lo || v > hi) throw new TypeError('Invalid moderation limit');
  return v;
}
function checkedTerms(v, d) {
  if (v === undefined) v=d;
  if (!Array.isArray(v) || v.length>128) throw new TypeError('Invalid moderation terms');
  return Object.freeze([...new Set(v.map(t=>{
    if(typeof t!=='string'||t.length>48) throw new TypeError('Invalid moderation term');
    const n=normalize(t.trim());
    if(!/^[\p{L}\p{M}]{2,32}$/u.test(n)) throw new TypeError('Terms must be single words');
    return n;
  }))]);
}
function compilePolicy(p={}) {
  if(!p || typeof p!=='object'||Array.isArray(p)) throw new TypeError('Invalid moderation policy');
  const fields=new Set(Object.keys(DEFAULT));
  if(Object.keys(p).some(k=>!fields.has(k))) throw new TypeError('Unknown moderation policy field');
  return Object.freeze({
    profanity:checkedAction(p.profanity,DEFAULT.profanity),
    uncertain:checkedAction(p.uncertain,DEFAULT.uncertain),
    spam:checkedAction(p.spam,DEFAULT.spam),
    terms:checkedTerms(p.terms,DEFAULT.terms), allowTerms:checkedTerms(p.allowTerms,DEFAULT.allowTerms),
    rateLimit:checkedInt(p.rateLimit,DEFAULT.rateLimit,1,30),
    duplicateLimit:checkedInt(p.duplicateLimit,DEFAULT.duplicateLimit,2,10),
    windowMs:checkedInt(p.windowMs,DEFAULT.windowMs,1000,60000),
  });
}
const severity={allow:0, review:1, block:2};
const leetWord = w => w.replace(/[013457]/g,c=>({'0':'o','1':'i','3':'e','4':'a','5':'s','7':'t'})[c]);
function inspectText(text, p=DEFAULT) {
  if(typeof text!=='string'||!text.trim()||text.length>1000) throw new TypeError('Invalid message');
  const config=compilePolicy(p), n=normalize(text), ws=tokens(n), blocked=new Set(config.terms), allow=new Set(config.allowTerms);
  const exact=ws.some(w=>blocked.has(w)&&!allow.has(w));
  let uncertain=false;
  // Digits, compact punctuation-separated letters and a single masked letter are
  // ambiguous; they are review by default, never treated as exact profanity.
  for(const w of ws) {
    if(allow.has(w))continue;
    const decoded=leetWord(w);
    if(decoded!==w&&blocked.has(decoded)&&!allow.has(decoded))uncertain=true;
  }
  for(const m of n.matchAll(/(?<![\p{L}\p{N}])(?:[a-z][.\-_\s]){2,15}[a-z](?![\p{L}\p{N}])/gu)) {
    const word=m[0].replace(/[.\-_\s]/g,'');
    if(blocked.has(word)&&!allow.has(word))uncertain=true;
  }
  // Match exactly one masking marker inside one word, not substrings or arbitrary regex.
  for(const m of n.matchAll(/(?<![\p{L}\p{N}])[a-z]+[*#@][a-z]+(?![\p{L}\p{N}])/gu)){
    const parts=m[0].split(/[*#@]/);
    if(config.terms.some(t=>!allow.has(t)&&t.length===parts[0].length+parts[1].length+1&&t.startsWith(parts[0])&&t.endsWith(parts[1])))uncertain=true;
  }
  const reasons=[];
  if(exact)reasons.push('profanity-exact');
  if(uncertain)reasons.push('profanity-uncertain');
  const choices=[exact?config.profanity:'allow',uncertain?config.uncertain:'allow'];
  return {action:choices.reduce((a,b)=>severity[b]>severity[a]?b:a,'allow'),reasons};
}
// Isolated finite-memory reference tracker. Callers MUST authenticate scope and
// load seller policy themselves. Production needs a distributed atomic store.
function createModerationTracker({key,maxScopes=2048}={}) {
  if(!Buffer.isBuffer(key)||key.length<32)throw new TypeError('Private fingerprint key required');
  if(!Number.isInteger(maxScopes)||maxScopes<1||maxScopes>10000)throw new TypeError('Invalid capacity');
  const privateKey=Buffer.from(key);
  const fingerprint=x=>createHmac('sha256',privateKey).update(x).digest('hex');
  let lastTime=-1;
  const history=new Map();
  function evaluate({scope,text,policy={},now}) {
    if(!scope || !['seller','room','actor'].every(k=>typeof scope[k]==='string'&&scope[k].length>0&&scope[k].length<=128))throw new TypeError('Authenticated seller room actor required');
    if(!Number.isSafeInteger(now)||now<0)throw new TypeError('Server time required');
    if(now<lastTime)throw new RangeError('Nonmonotonic server time');
    const config=compilePolicy(policy), inspected=inspectText(text,config);
    lastTime=now;
    // Canonical tuple avoids delimiter collisions. No display names, tokens or raw text retained.
    const keyId=fingerprint(JSON.stringify(['scope',scope.seller,scope.room,scope.actor]));
    const messageId=fingerprint(JSON.stringify(['message',keyId,tokens(text).join(' ')||normalize(text).trim()]));
    for(const [id,row] of history)if(now-row.last>=60000)history.delete(id);
    let row=history.get(keyId);
    if(row&&now<row.last)throw new RangeError('Nonmonotonic server time');
    if(!row&&history.size>=maxScopes){
      return {action:inspected.action==='block'?'block':'review',reasons:[...inspected.reasons,'state-capacity']};
    }
    row=row||{last:now,events:[]};
    const recent=row.events.filter(e=>now-e.at<config.windowMs);
    const rate=recent.length+1, repeated=recent.reduce((n,e)=>n+(e.digest===messageId?1:0),1);
    const choices=[inspected.action], reasons=[...inspected.reasons];
    if(rate>config.rateLimit){choices.push(config.spam);reasons.push('rate-limit')}
    if(repeated>=config.duplicateLimit){choices.push(config.spam);reasons.push('duplicate-message')}
    // Keep at most 64 recent digests/times, regardless of message rate. Policy caps <=30/10.
    // Keeping the fixed 60s horizon also prevents a seller policy change erasing history.
    row.events=[...row.events.filter(e=>now-e.at<60000),{at:now,digest:messageId}].slice(-64);
    row.last=now;history.set(keyId,row);
    return {action:choices.reduce((a,b)=>severity[b]>severity[a]?b:a,'allow'),reasons};
  }
  return Object.freeze({evaluate,size:()=>history.size});
}
module.exports={DEFAULT,compilePolicy,inspectText,createModerationTracker};
