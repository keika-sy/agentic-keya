'use strict';
const { str: strOrEmpty } = require('./compat');
// Redaksi kredensial di URL (temuan 26): baseURL bisa memuat userinfo
// (https://user:pass@host/v1) — tidak boleh tampil di /doctor, pesan
// error provider, atau output lain. Host/path tetap tampil supaya
// diagnosis tetap berguna.
function redactUrl(raw) {
  const s = strOrEmpty(raw);
  try {
    const u = new URL(s);
    if (u.username || u.password) { u.username = '***'; u.password = ''; }
    // Query kredensial (temuan 44): ?api_key=...&token=... sama
    // rahasianya dengan userinfo — dulu lolos utuh ke /doctor/error.
    for (const k of [...u.searchParams.keys()]) {
      if (/^(api[_-]?key|apikey|access[_-]?token|auth[_-]?token|token|password|passwd|secret|key|authorization)$/i.test(k)) {
        u.searchParams.set(k, '***');
      }
    }
    return u.toString().replace(/\/$/, s.endsWith('/') ? '/' : '');
  } catch {
    return redactUrlsInText(s);
  }
}
// Redaksi semua pola scheme://userinfo@ di dalam teks bebas (pesan
// error fetch dsb yang mengutip URL utuh).
function redactUrlsInText(text) {
  return strOrEmpty(text)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s'"]+@/gi, '$1***@')
    // Query kredensial di URL dalam teks bebas (temuan 44).
    .replace(/([?&](?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|token|password|passwd|secret|key|authorization)=)[^&\s'"]+/gi, '$1***');
}
// Secret scrubber bersama (v0.39.0, adaptasi pola ECC/AgentShield,
// MIT): dipakai SEBELUM persist apa pun (session summary, instinct,
// log). Keyword assignment + bentuk nilai dikenal (PEM, Bearer/JWT,
// prefix token provider, AWS access key) diganti [REDACTED]; teks
// normal (path, hash commit pendek, versi) tidak disentuh.
const SCRUB_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED]'],
  [/\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{20,})\b/g, '[REDACTED]'],
  [/(["']?\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|password|passwd|secret|cookie|authorization|private[_-]?key)\b["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, '$1[REDACTED]'],
];
function scrubSecrets(text) {
  let s = redactUrlsInText(strOrEmpty(text));
  for (const [re, rep] of SCRUB_PATTERNS) s = s.replace(re, rep);
  return s;
}
module.exports = { redactUrl, redactUrlsInText, scrubSecrets };
