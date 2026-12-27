// Explicit fail-closed boundary until the authenticated, qualified site runtime is available.
const MESSAGE = 'Dojo is not connected for Gather yet. Use the manual studio controls.';
function status() {
  return { schema: 'gather.dojo.v1', provider: 'dojo', available: false, reason: 'runtime_unqualified',
    manualControls: { chat: 'Chat', producer: 'Controller and Look', artwork: 'Look and manual designer templates', documents: 'Existing document list and removal' },
    capabilities: { assistant: false, vision: false, generation: false, voice: false, translation: false, research: false, documents: false, director: false } };
}
function unavailable() { return Object.assign(new Error(MESSAGE), { status: 503, code: 'dojo_unavailable' }); }
function respondUnavailable(res) {
  res.statusCode = 503;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.end(JSON.stringify({ error: MESSAGE, code: 'dojo_unavailable', provider: 'dojo' }));
}
module.exports = { status, unavailable, respondUnavailable };
