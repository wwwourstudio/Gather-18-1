// Real-time WebSocket + SSE Push Client for Gather Studio & Watch Theater.
// Automatically maintains monotonic lastSeq across reconnects and falls back to /api/events SSE.
export function createRealtimeClient({ code, getCreds, onEvent, onStatus } = {}) {
  let closed = false;
  let lastSeq = 0;
  let ws = null;
  let es = null;
  let retryTimer = 0;
  let pingTimer = 0;
  let attempts = 0;
  let wsFailures = 0;

  function emitStatus(state) {
    try { onStatus?.(state); } catch {}
  }

  function handleMsg(raw) {
    let msg = raw;
    if (typeof raw === 'string') {
      try { msg = JSON.parse(raw); } catch { return; }
    }
    if (!msg || typeof msg !== 'object') return;
    if (typeof msg.seq === 'number' && msg.seq > lastSeq) {
      lastSeq = msg.seq;
    }
    if (msg.type === 'pong' || msg.type === 'hello') {
      emitStatus(ws ? 'ws' : es ? 'sse' : 'online');
      return;
    }
    try { onEvent?.(msg); } catch {}
  }

  function buildAuthQuery() {
    const creds = (typeof getCreds === 'function' ? getCreds() : {}) || {};
    const q = new URLSearchParams();
    q.set('studio', String(code || ''));
    if (lastSeq > 0) q.set('lastSeq', String(lastSeq));
    if (creds.wsToken) q.set('wsToken', String(creds.wsToken));
    if (creds.vid && creds.vtok) {
      q.set('vid', String(creds.vid));
      q.set('vtok', String(creds.vtok));
    }
    if (creds.id && creds.tok) {
      q.set('id', String(creds.id));
      q.set('tok', String(creds.tok));
    }
    return q.toString();
  }

  function stopConnections() {
    clearInterval(pingTimer);
    clearTimeout(retryTimer);
    if (ws) {
      try { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; ws.close(); } catch {}
      ws = null;
    }
    if (es) {
      try { es.onopen = es.onerror = null; es.close(); } catch {}
      es = null;
    }
  }

  function scheduleReconnect() {
    if (closed) return;
    clearTimeout(retryTimer);
    const delay = Math.min(12000, 900 * Math.pow(1.6, Math.min(attempts, 5)));
    attempts += 1;
    emitStatus('offline');
    retryTimer = setTimeout(connect, delay);
  }

  function connectSse() {
    if (closed || typeof EventSource === 'undefined') {
      scheduleReconnect();
      return;
    }
    stopConnections();
    emitStatus('connecting');
    const url = `/api/events?${buildAuthQuery()}`;
    const src = new EventSource(url);
    es = src;
    src.addEventListener('hello', (ev) => {
      attempts = 0;
      handleMsg(ev.data);
      emitStatus('sse');
    });
    src.addEventListener('studio', (ev) => handleMsg(ev.data));
    src.onerror = () => {
      if (es === src) {
        try { src.close(); } catch {}
        es = null;
        wsFailures = 0;
        scheduleReconnect();
      }
    };
  }

  function connectWs() {
    if (closed || typeof WebSocket === 'undefined') {
      return connectSse();
    }
    stopConnections();
    emitStatus('connecting');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/ws/room?${buildAuthQuery()}`;
    let opened = false;
    const sock = new WebSocket(url);
    ws = sock;

    sock.onopen = () => {
      opened = true;
      attempts = 0;
      wsFailures = 0;
      emitStatus('ws');
      clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        if (sock.readyState === WebSocket.OPEN) {
          try { sock.send(JSON.stringify({ type: 'ping' })); } catch {}
        }
      }, 20000);
    };

    sock.onmessage = (ev) => handleMsg(ev.data);

    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      clearInterval(pingTimer);
      if (closed) return;
      if (!opened) wsFailures += 1;
      if (wsFailures >= 2) connectSse();
      else scheduleReconnect();
    };

    sock.onerror = () => {
      if (!opened) wsFailures += 1;
    };
  }

  function connect() {
    if (closed || !code) return;
    const creds = (typeof getCreds === 'function' ? getCreds() : {}) || {};
    if (!creds.wsToken && !(creds.vid && creds.vtok) && !(creds.id && creds.tok)) {
      retryTimer = setTimeout(connect, 1000);
      return;
    }
    if (wsFailures >= 2) connectSse();
    else connectWs();
  }

  connect();

  return {
    reconnect() {
      wsFailures = 0;
      attempts = 0;
      connect();
    },
    isConnected() {
      return (ws && ws.readyState === WebSocket.OPEN) || (es && es.readyState === EventSource.OPEN);
    },
    close() {
      closed = true;
      stopConnections();
    },
  };
}
