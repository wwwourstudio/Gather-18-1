// sfu-client.js — WHIP/WHEP WebRTC client + unreliable 'ctrl' DataChannel bridge for gather-str0m-sfu
// token: the studio's realtime wsToken. The server proxies WHIP/WHEP only for studio members, so without it every
// publish/subscribe was refused (401) and the SFU path could never be used.
export function createSfuClient({ roomCode, baseUrl = '/api/sfu', token = '', onCtrlMessage = () => {}, onState = () => {} } = {}) {
  const authHeaders = () => ({ 'Content-Type': 'application/sdp', ...((typeof token === 'function' ? token() : token) ? { Authorization: 'Bearer ' + (typeof token === 'function' ? token() : token) } : {}) });
  let pc = null;
  let ctrlChannel = null;
  let mode = 'idle';
  let active = false;

  async function publishStream(stream, iceServers = []) {
    dispose();
    mode = 'whip';
    pc = new RTCPeerConnection({ iceServers });
    ctrlChannel = pc.createDataChannel('ctrl', { ordered: false, maxRetransmits: 0 });
    wireCtrl(ctrlChannel);
    for (const track of stream.getTracks()) {
      const transceiver = pc.addTransceiver(track, {
        direction: 'sendonly',
        streams: [stream],
        sendEncodings: track.kind === 'video'
          ? [
              { rid: 'l', scaleResolutionDownBy: 4, maxBitrate: 220_000 },
              { rid: 'm', scaleResolutionDownBy: 2, maxBitrate: 650_000 },
              { rid: 'h', scaleResolutionDownBy: 1, maxBitrate: 1_800_000 },
            ]
          : undefined,
      });
      void transceiver;
    }
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const res = await fetch(`${baseUrl}/whip/${encodeURIComponent(roomCode || 'studio')}`, {
      method: 'POST',
      headers: authHeaders(),
      body: offer.sdp,
    });
    if (!res.ok) throw new Error(`WHIP publish unavailable (${res.status})`);
    const answerSdp = await res.text();
    await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    active = true;
    onState({ active, mode, connectionState: pc.connectionState });
    return true;
  }

  async function subscribeRoom(onTrack, iceServers = []) {
    dispose();
    mode = 'whep';
    pc = new RTCPeerConnection({ iceServers });
    pc.ondatachannel = (ev) => {
      if (ev.channel?.label === 'ctrl') {
        ctrlChannel = ev.channel;
        wireCtrl(ctrlChannel);
      }
    };
    pc.ontrack = (ev) => onTrack?.(ev);
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.addTransceiver('audio', { direction: 'recvonly' });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const res = await fetch(`${baseUrl}/whep/${encodeURIComponent(roomCode || 'studio')}`, {
      method: 'POST',
      headers: authHeaders(),
      body: offer.sdp,
    });
    if (!res.ok) throw new Error(`WHEP subscribe unavailable (${res.status})`);
    const answerSdp = await res.text();
    await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    active = true;
    onState({ active, mode, connectionState: pc.connectionState });
    return true;
  }

  function wireCtrl(ch) {
    if (!ch) return;
    ch.onopen = () => onState({ active, mode, ctrlOpen: true });
    ch.onclose = () => onState({ active, mode, ctrlOpen: false });
    ch.onmessage = (ev) => {
      try { onCtrlMessage(JSON.parse(String(ev.data || '{}'))); }
      catch { onCtrlMessage(String(ev.data || '')); }
    };
  }

  function sendCtrl(payload) {
    if (!ctrlChannel || ctrlChannel.readyState !== 'open') return false;
    try {
      ctrlChannel.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function dispose() {
    active = false;
    mode = 'idle';
    try { ctrlChannel?.close(); } catch {}
    try { pc?.close(); } catch {}
    ctrlChannel = null;
    pc = null;
  }

  return {
    publishStream,
    subscribeRoom,
    sendCtrl,
    dispose,
    isActive: () => active,
    getMode: () => mode,
  };
}
