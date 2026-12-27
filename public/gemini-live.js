// Legacy module name retained solely for its existing caller. No microphone or network operations.
export function createGeminiLiveClient({ onStatus } = {}) {
  let currentMode = 'cohost';
  return {
    async start({ mode = 'cohost' } = {}) {
      currentMode = mode;
      onStatus?.('idle', mode);
      throw new Error('Dojo live voice is not connected yet. Manual broadcasting remains available.');
    },
    stop() { onStatus?.('idle', currentMode); },
    sendText() { return false; },
    get running() { return false; },
    get mode() { return currentMode; },
  };
}
