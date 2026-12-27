'use strict';
// Purpose-limited DTO for stream-and-chat visitors. This module is pure;
// it does not authorize membership, fetch room state or serve a route.
// Its input must come from a trusted server-side PUBLIC live/chat read model.
const SCHEMA = 'gather.visitor-feed.v1';
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0,max) : '';
const id = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : '';
const time = v => Number.isSafeInteger(v) && v >= 0 ? v : 0;
function publishedLink(value) {
  // Only previously published, public, HTTPS playback references from the trusted
  // live read model. Do not use this validator to admit arbitrary destinations.
  if (!object(value) || !['youtube','twitch','kick','facebook','x','rumble','custom'].includes(value.kind)
      || typeof value.url !== 'string' || value.url.length > 300 || /[\s<>"']/u.test(value.url)) return null;
  try {
    const u = new URL(value.url);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash) return null;
    return {kind: value.kind, url: u.href};
  } catch { return null; }
}
function projectLive(v) {
  if (!object(v) || v.on !== true) return null;
  return {on:true, since:time(v.since), links:(Array.isArray(v.links) ? v.links.slice(0,7) : []).map(publishedLink).filter(Boolean)};
}
function projectChat(v) {
  if (!object(v) || v.src !== 'watch' || (v.scope != null && v.scope !== 'every')) return null;
  // Exclude commerce announcements, paid/reward/synthetic system and AI content;
  // only ordinary public text messages. Do not pass rich attachments or metadata.
  if (v.paid != null || v.amount != null || v.sc != null || v.status != null || v.bounty || v.reward || v.sys || v.ai || v.samQ || v.producer) return null;
  const itemId=id(v.id), name=text(v.name,40), body=text(v.text,300);
  if (!itemId || !name || !body) return null;
  return {id:itemId, name, text:body, ts:time(v.ts), host:v.host === true};
}
function projectVisitorFeed(v) {
  // Offline looks offline without leaking drafts, account, inventory or other data.
  if (!object(v) || v.found !== true) return {schema:SCHEMA, found:false, at:time(v?.at), title:'', live:null, chatEnabled:false, chat:[], gone:[]};
  const gone = [...new Set((Array.isArray(v.gone) ? v.gone.slice(-150) : []).map(id).filter(Boolean))];
  const removed = new Set(gone);
  const seen = new Set();
  const chat = (Array.isArray(v.chat) ? v.chat.slice(-80) : []).map(projectChat).filter(x => {
    if (!x || removed.has(x.id) || seen.has(x.id)) return false;
    seen.add(x.id); return true;
  });
  return {schema:SCHEMA, found:true, at:time(v.at), title:text(v.title,100), live:projectLive(v.live),
    chatEnabled:object(v.watch) && v.watch.chat === true, chat, gone};
}
function projectVisitorChatEvent(event) {
  // Only the explicit public feed event shape is accepted. A raw room-state,
  // privilege, commerce, moderation or signalling message is never forwarded.
  if (!object(event) || event.type !== 'feed' || !Array.isArray(event.items)) return null;
  const items=projectVisitorFeed({found:true,watch:{chat:true},chat:event.items}).chat;
  return items.length ? {type:'feed',items} : null;
}
module.exports = {projectVisitorFeed, projectVisitorChatEvent};
