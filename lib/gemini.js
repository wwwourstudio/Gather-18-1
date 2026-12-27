// Kept as a compatibility import for error redaction only; all external AI transport removed.
function redactSecrets(input) {
  return String(input ?? '')
    .replace(/\bAIza[0-9A-Za-z_-]{15,}\b/g, '[REDACTED]')
    .replace(/\bsk-(?:ant-|proj-)?[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]')
    .replace(/\bya29\.[0-9A-Za-z._-]{16,}\b/g, '[REDACTED]')
    .replace(/\bghp_[0-9A-Za-z]{20,}\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s"'<>]+/gi, '$1[REDACTED]');
}

module.exports = { redactSecrets };
