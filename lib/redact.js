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
    return u.toString().replace(/\/$/, s.endsWith('/') ? '/' : '');
  } catch {
    return redactUrlsInText(s);
  }
}
// Redaksi semua pola scheme://userinfo@ di dalam teks bebas (pesan
// error fetch dsb yang mengutip URL utuh).
function redactUrlsInText(text) {
  return strOrEmpty(text).replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s'"]+@/gi, '$1***@');
}
module.exports = { redactUrl, redactUrlsInText };
