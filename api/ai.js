// Vercel serverless entry: POST /api/ai (assistant stream, AI thumbnails, stream voice).
const { handleAI, status } = require('../lib/ai');
const { enforceUsGeo } = require('../lib/geo');

module.exports = async (req, res) => {
  if (!enforceUsGeo(req, res, { api: true })) return;
  if (req.method === 'GET') {
    res.statusCode = 200; res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify(status()));
  }
  if (req.method !== 'POST') { res.statusCode = 405; return res.end('Use POST.'); }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body || '{}'); } catch { body = {}; } }
  await handleAI(req, res, body || {});
};

