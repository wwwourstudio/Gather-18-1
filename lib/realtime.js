// Real-time studio sync hub: WebSockets (/ws/room) + SSE (/api/events) with monotonic sequencing,
// scoped HMAC tokens, audience isolation, bounded replay ring buffers, and clean shutdown draining.
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');

const TOKEN_SECRET = (() => {
  const envSecret = String(process.env.SESSION_SECRET || process.env.RELAY_SECRET || '').trim();
  return envSecret.length >= 16 ? envSecret : crypto.randomBytes(32).toString('base64url');
})();

const MAX_BUFFER = 80;
const rooms = new Map(); // studioCode -> { seq: number, buffer: Array<{seq, audience, targetIds, event}>, wsClients: Set<{ws, role, sub}>, sseClients: Set<{res, role, sub}> }

const cleanStudio = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);

function ensureRoom(studio) {
  const code = cleanStudio(studio);
  if (!code) return null;
  let room = rooms.get(code);
  if (!room) {
    room = { seq: 0, buffer: [], wsClients: new Set(), sseClients: new Set() };
    rooms.set(code, room);
  }
  return room;
}

function signRealtimeToken({ studio, sub, role = 'viewer', ttlMs = 12 * 3600 * 1000 }) {
  const code = cleanStudio(studio);
  if (!code || !sub) return '';
  const payload = {
    s: code,
    sub: String(sub).slice(0, 64),
    r: ['host', 'producer', 'guest', 'viewer'].includes(role) ? role : 'viewer',
    exp: Date.now() + Math.max(60_000, ttlMs),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyRealtimeToken(token, expectedStudio = '') {
  const raw = String(token || '').trim();
  const dot = raw.indexOf('.');
  if (dot <= 0) return null;
  const body = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!sig) return null;
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let parsed = null;
  try { parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  if (!parsed.exp || Date.now() > parsed.exp) return null;
  const studio = cleanStudio(parsed.s);
  if (!studio) return null;
  if (expectedStudio && cleanStudio(expectedStudio) !== studio) return null;
  return { studio, sub: String(parsed.sub || ''), role: String(parsed.r || 'viewer'), exp: parsed.exp };
}

function canReceive(client, entry) {
  if (entry.targetIds && entry.targetIds.length) {
    return entry.targetIds.includes(client.sub);
  }
  if (entry.audience === 'host') return client.role === 'host';
  if (entry.audience === 'studio') return ['host', 'producer', 'guest'].includes(client.role);
  return true;
}

/** Publish a studio event synchronously to WebSocket and SSE subscribers. */
function publish(studio, event, { audience = 'all', targetIds = null } = {}) {
  const room = ensureRoom(studio);
  if (!room || !event || typeof event !== 'object') return 0;
  // Never rebroadcast private WebRTC SDP/ICE signals on the broadcast stream.
  if (event.type === 'signal' || event.type === 'vsignal') return room.seq;
  const seq = ++room.seq;
  const entry = {
    seq,
    audience,
    targetIds: Array.isArray(targetIds) ? targetIds.map(String) : null,
    event: { ...event, seq, ts: event.ts || Date.now() },
  };
  room.buffer.push(entry);
  if (room.buffer.length > MAX_BUFFER) room.buffer.shift();

  const wire = JSON.stringify(entry.event);
  for (const c of room.wsClients) {
    if (c.ws.readyState === 1 && canReceive(c, entry)) {
      try { c.ws.send(wire); } catch {}
    }
  }
  for (const c of room.sseClients) {
    if (!c.res.writableEnded && canReceive(c, entry)) {
      try { c.res.write(`id: ${seq}\nevent: studio\ndata: ${wire}\n\n`); } catch {}
    }
  }
  return seq;
}

function getBufferedSince(studio, lastSeq, clientCtx) {
  const room = rooms.get(cleanStudio(studio));
  if (!room) return [];
  const since = Math.max(0, Number(lastSeq) || 0);
  return room.buffer.filter((e) => e.seq > since && canReceive(clientCtx, e)).map((e) => e.event);
}

function createRoomWebSocketBridge({ authenticate } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });

  wss.on('connection', async (ws, req) => {
    const u = new URL(req.url || '/', 'http://localhost');
    const studio = cleanStudio(u.searchParams.get('studio'));
    const token = u.searchParams.get('token') || u.searchParams.get('wsToken') || '';
    const lastSeq = Number(u.searchParams.get('lastSeq') || 0);

    let ctx = verifyRealtimeToken(token, studio);
    if (!ctx && typeof authenticate === 'function') {
      ctx = await authenticate({
        studio,
        id: u.searchParams.get('id'),
        tok: u.searchParams.get('tok'),
        vid: u.searchParams.get('vid'),
        vtok: u.searchParams.get('vtok'),
      }).catch(() => null);
    }
    if (!ctx || !ctx.studio) {
      try { ws.close(4401, 'Unauthorized'); } catch {}
      return;
    }

    const room = ensureRoom(ctx.studio);
    const client = { ws, role: ctx.role, sub: ctx.sub };
    room.wsClients.add(client);

    try {
      ws.send(JSON.stringify({ type: 'hello', studio: ctx.studio, role: ctx.role, seq: room.seq }));
      if (lastSeq > 0) {
        for (const ev of getBufferedSince(ctx.studio, lastSeq, client)) {
          ws.send(JSON.stringify(ev));
        }
      }
    } catch {}

    ws.on('message', (raw) => {
      let m = null;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m?.type === 'ping') {
        try { ws.send(JSON.stringify({ type: 'pong', ts: Date.now(), seq: room.seq })); } catch {}
      }
    });

    const cleanup = () => {
      room.wsClients.delete(client);
      if (!room.wsClients.size && !room.sseClients.size && room.buffer.length === 0) {
        rooms.delete(ctx.studio);
      }
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  return {
    handleUpgrade(req, socket, head) {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    },
    closeAll() {
      for (const room of rooms.values()) {
        for (const c of room.wsClients) {
          try { c.ws.close(1001, 'Server shutting down'); } catch {}
        }
        room.wsClients.clear();
      }
      try { wss.close(); } catch {}
    },
  };
}

function handleSse(req, res, ctx, lastSeq = 0) {
  const room = ensureRoom(ctx.studio);
  if (!room) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'Missing studio.' }));
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const client = { res, role: ctx.role, sub: ctx.sub };
  room.sseClients.add(client);
  res.write(`event: hello\ndata: ${JSON.stringify({ studio: ctx.studio, role: ctx.role, seq: room.seq })}\n\n`);
  if (lastSeq > 0) {
    for (const ev of getBufferedSince(ctx.studio, lastSeq, client)) {
      res.write(`id: ${ev.seq}\nevent: studio\ndata: ${JSON.stringify(ev)}\n\n`);
    }
  }
  const keepalive = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n');
  }, 20_000);
  keepalive.unref?.();

  const cleanup = () => {
    clearInterval(keepalive);
    room.sseClients.delete(client);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
}

function closeAllSse() {
  for (const room of rooms.values()) {
    for (const c of room.sseClients) {
      try { c.res.end(); } catch {}
    }
    room.sseClients.clear();
  }
}

module.exports = {
  signRealtimeToken,
  verifyRealtimeToken,
  publish,
  getBufferedSince,
  createRoomWebSocketBridge,
  handleSse,
  closeAllSse,
};
