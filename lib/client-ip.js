// The visitor's IP address and country, read only from headers the hosting platform sets.
//
// Anything a browser can send (X-Real-IP, CF-IPCountry, a forged X-Forwarded-For entry) is ignored unless this
// deployment says a proxy in front of it sets that header. Otherwise every per-IP limit (signups, translation, the
// free AI allowance) could be skipped by sending a new header each time, and the country gate by sending "US".
//
//   Vercel                      x-vercel-forwarded-for / x-vercel-ip-country (set by Vercel, never by the client)
//   Cloud Run / Google frontend X-Forwarded-For: the last TRUSTED_PROXY_HOPS entries were appended by Google's
//                               frontends; the entry just before them is the client. Default 1 hop on Cloud Run.
//   Anything else               the socket address, unless TRUSTED_PROXY_HOPS says how many proxies to skip.
//
//   GEO_COUNTRY_HEADER          the one header that carries the country (for example x-appengine-country, or a
//                               load balancer custom header such as x-client-geo-country). Unset: the platform default.

function trustedHops() {
  const raw = process.env.TRUSTED_PROXY_HOPS;
  if (raw != null && raw !== '') return Math.max(0, Math.min(5, Number(raw) || 0));
  return process.env.K_SERVICE ? 1 : 0; // Cloud Run sets K_SERVICE
}

function clientIp(req) {
  const h = req?.headers || {};
  if (process.env.VERCEL) {
    const v = String(h['x-vercel-forwarded-for'] || h['x-forwarded-for'] || '').split(',')[0].trim();
    if (v) return v.slice(0, 64);
  }
  const hops = trustedHops();
  if (hops > 0) {
    const chain = String(h['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    // With N trusted proxies the client is the N-th entry from the end (each proxy appends who it heard from).
    const ip = chain.length >= hops ? chain[chain.length - hops] : '';
    if (ip) return ip.slice(0, 64);
  }
  if (process.env.TRUST_X_REAL_IP === '1' && h['x-real-ip']) return String(h['x-real-ip']).trim().slice(0, 64);
  return String(req?.socket?.remoteAddress || 'unknown').trim().slice(0, 64);
}

function countryHeader() {
  if (process.env.GEO_COUNTRY_HEADER) return String(process.env.GEO_COUNTRY_HEADER).toLowerCase().trim();
  if (process.env.VERCEL) return 'x-vercel-ip-country';
  if (process.env.GAE_SERVICE) return 'x-appengine-country';
  return '';
}

/** Two-letter country from the trusted header, or '' when this deployment has none. */
function clientCountry(req) {
  const name = countryHeader();
  if (!name) return '';
  return String(req?.headers?.[name] || '').trim().toUpperCase();
}

module.exports = { clientIp, clientCountry, countryHeader, trustedHops };
