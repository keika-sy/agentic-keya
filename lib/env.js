'use strict';
// Env proses anak (temuan 29, v0.31.0): perintah yang dijalankan atas
// nama model/user (bash, job background, goal check, hook, git clone
// skill) TIDAK mewarisi seluruh environment proses keya — variabel
// berpola rahasia disaring supaya apiKey/token/password yang kebetulan
// ada di env tidak bocor ke perintah (dan dari sana ke output model).
// Yang diteruskan: semua variabel non-rahasia (PATH/HOME/USER/LANG/
// TERM/TMPDIR dan kawan-kawannya ikut apa adanya), kecuali pola di
// bawah. Pengecualian eksplisit user: KEYA_ENV_ALLOW="NAMA1,NAMA2"
// meneruskan nama itu walau berpola rahasia (mis. token yang memang
// dibutuhkan perintahnya). Server MCP sudah allowlist ketat sendiri
// (lib/mcp.js) + env eksplisit config-nya, tidak lewat sini.

const SECRET_SEGMENTS = new Set([
  'key', 'secret', 'secrets', 'token', 'password', 'passwd',
  'credential', 'credentials', 'auth', 'session', 'cookie', 'bearer',
  'dsn',
]);
const SECRET_JOINED = /(apikey|accesskey|privatekey|clientsecret|authtoken|accesstoken|refreshtoken|sessionid|connectionstring)/i;
// URL database membawa password di dalamnya walau namanya tidak
// berpola rahasia.
const SECRET_URL_NAME = /^(database|db|redis|mongodb|mongo|amqp|mysql|postgres|postgresql|mariadb)_(url|uri)$/i;
// Nama yang mengandung segmen rahasia tapi bukan rahasia itu sendiri:
// socket agent SSH dibutuhkan git/ssh di bash, bukan kredensial.
const ALWAYS_ALLOW = new Set(['SSH_AUTH_SOCK', 'KEYA_ENV_ALLOW']);

function isSecretEnvName(name) {
  const n = String(name || '');
  if (!n || ALWAYS_ALLOW.has(n)) return false;
  if (SECRET_URL_NAME.test(n)) return true;
  if (SECRET_JOINED.test(n.replace(/[^A-Za-z0-9]/g, ''))) return true;
  const segments = n.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  return segments.some(s => SECRET_SEGMENTS.has(s.toLowerCase()));
}

function envAllowlist(source) {
  const raw = source && source.KEYA_ENV_ALLOW !== undefined
    ? source.KEYA_ENV_ALLOW : process.env.KEYA_ENV_ALLOW;
  if (!raw) return new Set();
  return new Set(String(raw).split(',').map(s => s.trim()).filter(Boolean));
}

// Salinan env tersaring + extra eksplisit pemanggil (extra menang dan
// tidak disaring: itu nilai yang sengaja dipasang kode, mis.
// GIT_TERMINAL_PROMPT=0).
function childEnv(source = process.env, extra = null) {
  const allow = envAllowlist(source);
  const out = {};
  for (const k of Object.keys(source || {})) {
    if (source[k] === undefined) continue;
    if (isSecretEnvName(k) && !allow.has(k)) continue;
    out[k] = source[k];
  }
  if (extra) for (const k of Object.keys(extra)) out[k] = extra[k];
  return out;
}

module.exports = { childEnv, isSecretEnvName };
