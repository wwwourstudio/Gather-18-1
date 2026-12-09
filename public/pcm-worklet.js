// AudioWorkletProcessor emitting 16kHz PCM frames for Gemini Live API microphone streaming.
class GatherPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(2048);
    this._pos = 0;
  }

  process(inputs) {
    const input = inputs?.[0]?.[0];
    if (!input || !input.length) return true;
    for (let i = 0; i < input.length; i++) {
      this._buf[this._pos++] = input[i];
      if (this._pos >= this._buf.length) {
        const chunk = new Float32Array(this._buf);
        this.port.postMessage(chunk, [chunk.buffer]);
        this._pos = 0;
      }
    }
    return true;
  }
}

registerProcessor('gather-pcm-capture', GatherPcmCaptureProcessor);
