'use strict';
// Microcopy terpusat (v0.31.1): satu konsep satu nama, satu kebijakan
// kapitalisasi/tanda baca, angka format Indonesia.
//
// Istilah yang diputuskan (temuan 41):
// - "bawaan" untuk nilai/perilaku awal (bukan "default", kecuali nama
//   tema/nilai config yang memang bernama default).
// - "segarkan" untuk mengambil daftar terbaru (bukan "refresh").
// - "tokens" untuk satuan token di semua teks pengguna.
// - "kamu" untuk menyapa pengguna (bukan "Anda").
// - "API URL" + "API key" di label manusiawi; baseURL/apiKey hanya
//   disebut sebagai nama field config/flag bila memang itu yang dimaksud.
//
// Kapitalisasi/tanda baca (temuan 42):
// - Judul/label/petunjuk tombol: sentence case, tanpa titik akhir.
// - Kalimat lengkap (error, konfirmasi, hasil): huruf kapital di awal
//   sesudah penanda ✗/⚠/✓ bila ada, diakhiri titik.
// - Baris status berpenanda [tag]: isi huruf kecil, tanpa titik akhir
//   kecuali ada kalimat kedua yang perlu dipisah.
// - Hint picker: huruf kecil, dipisah " · ", tanpa titik akhir.
//
// Angka (temuan 46): ribuan dipisah titik, desimal dipisah koma,
// durasi "1,9s", ukuran "12,3 KB". Kode quit disebut
// "kode quit N", bukan "exit N".
// v0.53.0 temuan 32: kebijakan ini berlaku di SEMUA permukaan —
// satuan tokens (bukan token untuk jumlah), ukuran selalu
// "256,0 KB"/"5,0 MB" (spasi + desimal koma), durasi terukur/
// status ringkas "65,0s"/"1m 5s" (bukan 1m05s; batas
// dalam kalimat penuh boleh "60 menit"/"45 detik"), confidence "0,3".
// Format lewat helper di bawah, jangan toFixed/template sendiri.

function fmtInt(n) {
  if (n == null || !Number.isFinite(Number(n))) return '?';
  const v = Math.round(Number(n));
  const sign = v < 0 ? '-' : '';
  return sign + String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}
function fmtDecimal(n, digits = 1) {
  if (n == null || !Number.isFinite(Number(n))) return '?';
  const fixed = Number(n).toFixed(digits);
  const neg = fixed.startsWith('-');
  const body = neg ? fixed.slice(1) : fixed;
  const parts = body.split('.');
  const whole = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (neg ? '-' : '') + whole + (parts[1] ? ',' + parts[1] : '');
}
// Durasi dari milidetik: <60s satu desimal koma, di atasnya menit.
function fmtDurationMs(ms) {
  const v = Number(ms);
  if (!Number.isFinite(v) || v < 0) return '?s';
  if (v < 60000) return fmtDecimal(v / 1000, 1) + 's';
  const totalSec = Math.round(v / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return s ? `${fmtInt(m)}m ${s}s` : `${fmtInt(m)}m`;
}
function fmtSeconds(sec) { return fmtDurationMs(Number(sec) * 1000); }
function fmtBytes(bytes) {
  const v = Number(bytes);
  if (!Number.isFinite(v) || v < 0) return '? byte';
  if (v < 1024) return fmtInt(v) + ' byte';
  if (v < 1024 * 1024) return fmtDecimal(v / 1024, 1) + ' KB';
  return fmtDecimal(v / 1024 / 1024, 1) + ' MB';
}
function fmtTokens(n) { return fmtInt(n) + ' tokens'; }
// Confidence 0..1: desimal koma, nol ekor dibuang (0,3 / 0,85 / 1).
function fmtConfidence(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '?';
  return fmtDecimal(v, 2).replace(/,?0+$/, '');
}
// Ukuran dari KB/MB yang sudah diketahui satuannya (batas config):
// tetap lewat fmtBytes supaya spasi/desimalnya satu kebijakan.
function fmtKB(kb) { return fmtBytes(Number(kb) * 1024); }
function fmtMB(mb) { return fmtBytes(Number(mb) * 1024 * 1024); }

// --- Error mentah -> manusiawi (v0.53.0 temuan 31) ---
// Pesan Node/fetch mentah Inggris (JSON.parse, ECONNREFUSED,
// "bad port", ENOENT, ...) tidak tampil apa adanya di tengah
// kalimat Indonesia. Kode teknis boleh ikut sebagai keterangan
// ringkas dalam kurung. Pesan yang sudah Indonesia / tidak
// dikenal dikembalikan apa adanya (detail provider dsb).
const ERROR_CODE_TEXT = {
  ECONNREFUSED: 'connection refused by server',
  ENOTFOUND: 'host not found (DNS failed)',
  EAI_AGAIN: 'temporary DNS failure',
  ETIMEDOUT: 'connection timed out',
  ECONNRESET: 'connection dropped mid-way',
  ECONNABORTED: 'connection aborted',
  EPIPE: 'connection closed',
  ENETUNREACH: 'network unreachable',
  EHOSTUNREACH: 'host unreachable',
  ENETDOWN: 'network down',
  EADDRINUSE: 'port already in use',
  EADDRNOTAVAIL: 'address/port unavailable',
  EACCES: 'permission denied by system',
  EPERM: 'operation not permitted by system',
  ENOENT: 'file/folder/command not found',
  ENOTDIR: 'path is not a folder',
  EISDIR: 'path is a folder, not a file',
  EEXIST: 'file/folder already exists',
  ENOSPC: 'disk full',
  EROFS: 'read-only file system',
  EMFILE: 'too many open files',
  ENFILE: 'too many open files',
  ENAMETOOLONG: 'file/path name too long',
  ELOOP: 'symlink loop',
  ERR_INVALID_URL: 'invalid URL',
  ERR_INVALID_PROTOCOL: 'unsupported URL protocol',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'untrusted server certificate (self-signed)',
  SELF_SIGNED_CERT_IN_CHAIN: 'untrusted server certificate (self-signed)',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'server certificate cannot be verified',
  CERT_HAS_EXPIRED: 'server certificate expired',
};
function humanError(err) {
  if (err == null) return 'unknown error';
  const code = (err && typeof err === 'object' && (err.code || (err.cause && err.cause.code))) || null;
  let msg = String((err && err.message) || err).replace(/\s+/g, ' ').trim();
  // fetch undici: msgs generik, sebab asli di cause.
  if (/^fetch failed$/i.test(msg) && err && err.cause) return humanError(err.cause);
  // JSON.parse (SyntaxError): sebut rusaknya + posisi bila ada,
  // bukan kalimat Inggris parser-nya.
  if (/is not valid JSON|Unexpected (token|end of JSON)|JSON\.parse|Unexpected non-whitespace/i.test(msg)
    || (err && err.name === 'SyntaxError' && /JSON/i.test(msg))) {
    const pos = msg.match(/position (\d+)/i);
    return 'invalid/broken JSON' + (pos ? ` (near position ${fmtInt(Number(pos[1]))})` : '');
  }
  if (/^bad port$/i.test(msg) || /invalid port/i.test(msg)) {
    return 'invalid port in address (check port number in API URL)';
  }
  if (/^invalid URL$/i.test(msg) || code === 'ERR_INVALID_URL') {
    return ERROR_CODE_TEXT.ERR_INVALID_URL + ' (check the address)';
  }
  if (/socket hang up/i.test(msg)) return 'connection dropped by server mid-way (socket hang up)';
  if (/^fetch failed$/i.test(msg)) return 'failed contacting server (network)';
  if (/certificate|self[- ]signed/i.test(msg) && !code) {
    return 'untrusted/invalid server certificate';
  }
  if (code && ERROR_CODE_TEXT[code]) {
    // Pesan yang sudah manusiawi (bukan mentah Node) dipertahankan
    // apa adanya + kode sebagai keterangan — detail tidak hilang.
    const rawNode = msg.startsWith(code) || /permission denied|no such file|connection refused|getaddrinfo|connect \S|operation not permitted|resource temporarily|file already exists|is a directory|not a directory|no space left|broken pipe|connection reset|timed out|name or service|temporary failure/i.test(msg);
    if (!rawNode && msg && !msg.includes(code)) return `${msg} (code ${code})`;
    // Path/perintah dari msgs Node dipertahankan: "ENOENT: no such
    // file or directory, open '/x'" -> keterangan + path-nya.
    const tail = msg.match(/,\s*(?:open|stat|scandir|spawn|exec|connect|read|write|unlink|mkdir|rename|access|opendir)\s+('[^']+'|\S+)/i);
    const spawn = msg.match(/^spawn\s+(\S+)\s+/i);
    const detail = spawn ? spawn[1] : (tail ? tail[1] : '');
    return ERROR_CODE_TEXT[code] + (detail ? ` ${detail}` : '') + ` (code ${code})`;
  }
  // Kode mentah telanjang sebagai msgs (why = e.cause.code).
  if (ERROR_CODE_TEXT[msg]) return `${ERROR_CODE_TEXT[msg]} (code ${msg})`;
  // "ECONNREFUSED 127.0.0.1:9" dsb: kode di kepala kalimat.
  const head = msg.match(/^([A-Z][A-Z0-9_]{3,})\b\s*(.*)$/);
  if (head && ERROR_CODE_TEXT[head[1]]) {
    return ERROR_CODE_TEXT[head[1]] + (head[2] ? ` ${head[2]}` : '') + ` (code ${head[1]})`;
  }
  if (/invalid regular expression/i.test(msg)) {
    return 'invalid regex pattern' + (msg.includes(':') ? ` (${msg.slice(msg.indexOf(':') + 1).trim().slice(0, 120)})` : '');
  }
  return msg || 'unknown error';
}

// --- Mode + trust (temuan 21, 48) ---
const MODE_GLOSS = {
  ask: 'ask before anything changes',
  plan: 'no project changes; web + secret-file reads ask first, todo denied',
  yolo: 'no permission prompts, full shell',
};
function modeLabel(mode) {
  const m = String(mode || '-');
  return MODE_GLOSS[m] ? `mode ${m} (${MODE_GLOSS[m]})` : 'mode ' + m;
}
function modeShort(mode) { return 'mode ' + String(mode || '-'); }
function trustStatusText(strict) {
  return strict
    ? 'Trust project: strict — every project item needs your per-hash approval (hash = file fingerprint; changed content = ask again) before it turns on.'
    : 'Trust project: default — project prompt items turn on right away; hook/MCP (execution) still need per-hash approval (hash = file fingerprint; changed content = ask again).';
}
const GLOSS = {
  trust: 'trust (trust in project items)',
  checkpoint: 'checkpoint (file snapshot for /rollback)',
  worktree: 'worktree (separate git work folder)',
  hash: 'hash (file fingerprint; changed = ask again)',
  upstream: 'provider server',
  'exit code': 'exit code (0 = ok)',
};
function gloss(term) { return GLOSS[term] || term; }

// --- Izin + auto (temuan 2, 14) ---
const AUTO_CATEGORY_GLOSS = {
  tulis: 'writing/editing file',
  // Bash = shell PENUH (v0.52.0 temuan 25): label lama "kategori
  // bash saja" menyesatkan — perintah shell bisa reading file
  // rahasia, writing hook/config, dan quit project, menembus
  // kategori lain yang secara formal tetap ditanya.
  bash: 'full shell (bash, /bg, /goal check) — can read secret files, write outside project, edit hook/config',
  web: 'internet (web_search/web_fetch)',
  rahasia: 'reading/writing secret files',
  install: 'installing skill',
  todo: 'saving project todo list',
  mcp: 'external MCP tools',
};
// Baris cakupan [a]: eksplisit kategori + durasi session + yang TIDAK ikut.
function autoScopeText(category) {
  const what = AUTO_CATEGORY_GLOSS[category] || category;
  if (category === 'bash') {
    return `— [a] auto this session: bash (${what}); others still asked, shell can bypass`;
  }
  return `— [a] auto this session: ${category} only (${what}); others still asked`;
}
function onceOnlyText() {
  return '— once only; no auto for this prompt';
}
function permissionPromptText(opts = {}) {
  const allowAuto = !!opts.allowAuto;
  if (opts.width != null && opts.width < 52) {
    return allowAuto ? 'Allow? [y]/[n]/[a] › ' : 'Allow? [y]/[n] › ';
  }
  return allowAuto
    ? 'Allow? [y] once · [n] no · [a] auto this session › '
    : 'Allow? [y] once · [n] no › ';
}
function permissionResultText(ans, opts = {}) {
  if (ans === 'a') {
    const cat = opts.autoCategory;
    if (cat === 'bash') {
      return '✓ auto bash (full shell) this session; others still asked, shell can bypass';
    }
    return cat
      ? `✓ auto ${cat} this session; others still asked`
      : '✓ allowed once';
  }
  if (ans === 'y') return '✓ allowed once';
  return opts.aborted ? '✗ denied (Ctrl+C/Esc) — not run' : '✗ denied — not run';
}
function permissionRetryText(opts = {}) {
  const left = opts.attemptsLeft;
  const choices = opts.allowAuto ? 'y (yes), n (no), or a (auto this session)' : 'y (yes) or n (no)';
  return `Unknown answer — type ${choices}, then Enter. Esc/Ctrl+C = deny.${left != null ? ` Tries left: ${left}.` : ''}`;
}
const PERMISSION_MAX_ATTEMPTS = 3;
// Jawaban izin: y/ya/yes/ok/oke = ya; n/no/tidak/cancel = tidak;
// a/auto hanya bila allowAuto. Selain itu (termasuk Enter kosong dan
// typo) = null, pemanggil WAJIB tanya ulang — tidak diam-diam denied.
function parsePermissionAnswer(raw, opts = {}) {
  const a = String(raw == null ? '' : raw).trim().toLowerCase();
  if (a === '\x1b' || a === 'esc') return 'n';
  if (['y', 'ya', 'yes', 'ok', 'oke'].includes(a)) return 'y';
  if (['n', 'no', 'tidak', 'batal', 'cancel', 'nggak', 'ngga'].includes(a)) return 'n';
  if ((a === 'a' || a === 'auto') && opts.allowAuto) return 'a';
  return null;
}

// --- Nama tool manusiawi (temuan 44) ---
const TOOL_HUMAN = {
  read_file: 'Read file',
  write_file: 'Write file',
  edit_file: 'Edit file',
  multi_edit: 'Edit files',
  todo: 'Todo',
  glob: 'Glob',
  list_dir: 'List dir',
  grep_search: 'Search',
  bash: 'Run command',
  git_status: 'Git status',
  git_diff: 'Git diff',
  web_search: 'Web search',
  web_fetch: 'Fetch web page',
  ask_user: 'Ask user',
  spawn_agent: 'Delegate',
  list_skills: 'Skills',
  load_skill: 'Load skill',
  install_skill: 'Install skill',
};
function toolHumanName(name) {
  const n = String(name || '');
  if (TOOL_HUMAN[n]) return TOOL_HUMAN[n];
  const m = n.match(/^mcp__(.+?)__(.+)$/);
  if (m) return `Tool MCP ${m[1]}/${m[2]}`;
  return n.replace(/_/g, ' ');
}

// Hasil tool failed? (temuan 46) Satu definisi untuk tree live +
// replay /resume: dulu replay hanya kenal ✗/Error/Denied di awal,
// jadi bash [exit] 1, tool dibatalkan, dan status tak diketahui
// tampil cabang hijau ✓ padahal failed. Output sukses yang sekadar
// menyebut kata 'failed' di tengah TIDAK dihitung failed.
function toolResultIsError(result) {
  const t = String(result == null ? '' : result);
  if (/^(✗|Error\b|Denied\b|Dibatalkan\b|Cancelled\b|Canceled\b)/.test(t)) return true;
  if (/^Status tool .* (tidak diketahui|unknown)/.test(t)) return true;
  const exit = t.match(/\[exit\]\s*(\S+)\s*$/);
  if (exit && exit[1] !== '0') return true;
  return false;
}

// --- Error provider (temuan 19, dirapihkan v0.42.0) ---
// Layar utama hanya sebab manusiawi + tindakan. JSON mentah,
// request_id, dan kode internal provider TIDAK ditampilkan; detail
// teknis mentah disimpan pemanggil di err.providerDetail untuk
// mode debug. Klasifikasi dari kode/msgs error provider:
function providerErrorKind(detail) {
  const d = String(detail || '').toLowerCase();
  if (/insufficient[_ ]?(credits?|quota|balance|funds)|quota[_ ]?(exceeded|exhausted)|billing|credit balance|out of credits|kuota.*habis|saldo/.test(d)) return 'kuota';
  if (/rate[_ ]?limit|too many requests|requests per (minute|second)/.test(d)) return 'rate';
  if (/context[_ ]?(length|window)|maximum context|too many tokens|prompt is too long/.test(d)) return 'konteks';
  if (/model[_ ]?(not[_ ]?found|does not exist)|unknown model|invalid model/.test(d)) return 'model';
  if (/invalid[_ ]?api[_ ]?key|incorrect api key|unauthorized|authentication/.test(d)) return 'kunci';
  return null;
}
// Pesan manusiawi dari detail provider bila benar-benar kalimat
// polos pendek; JSON/kode/id apa pun dibuang.
function providerDetail(detail) {
  let d = String(detail || '').replace(/\s+/g, ' ').trim();
  if (!d || providerErrorKind(d)) return '';
  if (d.startsWith('{') || d.startsWith('[')) {
    try {
      const j = JSON.parse(d);
      const e = (j && (j.error || j)) || {};
      d = String(e.message || e.detail || '').replace(/\s+/g, ' ').trim();
    } catch { return ''; }
  }
  if (!d || /[{}<>]|request[_-]?id|trace[_-]?id|\b[0-9a-f]{16,}\b/i.test(d)) return '';
  if (providerErrorKind(d)) return ''; // sudah diterjemahkan di kepala
  return ` Provider detail: ${d.slice(0, 120)}`;
}
function providerErrorText(status, detail, opts = {}) {
  const s = Number(status);
  const model = opts.model ? ` Active model: ${opts.model}.` : '';
  let head;
  if (s === 401) head = 'Provider rejected API key (HTTP 401) — wrong, expired, or empty key. Check key via keya provider (Switch API key), then retry.';
  else if (s === 403) head = 'Provider denied access (HTTP 403) — key has no access to this model/endpoint, or account limited. Check key + selected model, then retry.';
  else if (s === 404) head = `Provider returned not found (HTTP 404) — check API URL (baseURL) and model name; fetch a fresh model list via /models.${model}`;
  else if (s === 408 || s === 425) head = `Provider timed out waiting (HTTP ${s}) — retry shortly, or switch model/provider via /models.`;
  else if (s === 429 && providerErrorKind(detail) === 'kuota') head = 'Provider quota/credit exhausted (HTTP 429) — top up or wait for reset, or switch model/provider via /models.';
  else if (s === 429) head = 'Provider rate limit hit (HTTP 429) — per-minute limit reached. Wait a bit and retry, or switch model/provider via /models.';
  else if (providerErrorKind(detail) === 'kuota') head = `Provider quota/credit exhausted (HTTP ${s}) — top up or wait for reset, or switch model/provider via /models.`;
  else if (providerErrorKind(detail) === 'konteks') head = `Context full for this model (HTTP ${s}) — compact with /compact or start a new session.`;
  else if (s >= 500) head = `Provider server error (HTTP ${s}) — provider-side issue, not your config. Retry shortly, or switch model/provider via /models.`;
  else if (s >= 400) head = `Provider rejected request (HTTP ${s}) — check model name and active provider API URL.${model}`;
  else head = 'Provider returned an unknown error — check active provider via /doctor.';
  return head + providerDetail(detail);
}
function providerNetworkText(where, why) {
  const w = why ? humanError(why).slice(0, 160) : ''; // kode jaringan diterjemahkan (temuan 31)
  return `Cannot contact provider at ${where}${w ? ` (${w})` : ''} — check internet + active provider API URL (baseURL). 127.0.0.1 means this device itself; from phone use a public provider address, e.g. https://api.example.com/v1. Next: fix address/key via keya provider, or check /doctor.`;
}

// --- Provider belum terkonfigurasi (temuan 3, 18) ---
const NO_PROVIDER_TEXT = 'No provider yet — add one first: keya provider add (provider = AI service, model = model on that service).';
const PROVIDER_MODEL_GLOSS = 'Provider = AI service you connect (API URL + API key). Model = model used on that service.';

// --- Saran slash (temuan 47) ---
function editDistance(a, b) {
  const m = a.length, n = b.length;
  const dp = [];
  for (let i = 0; i <= m; i++) dp.push([i]);
  for (let j = 1; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[m][n];
}
function suggestSlash(cmd, names) {
  const c = String(cmd || '').toLowerCase();
  if (!c) return null;
  let best = null, bestScore = Infinity;
  for (const name of names || []) {
    const n = String(name).toLowerCase();
    let score = editDistance(c, n);
    if (n.startsWith(c) || c.startsWith(n)) score = Math.min(score, Math.abs(n.length - c.length));
    if (score < bestScore) { bestScore = score; best = name; }
  }
  const limit = c.length <= 3 ? 1 : 2;
  return bestScore <= limit ? best : null;
}
function unknownSlashText(cmd, names) {
  const saran = suggestSlash(cmd, names);
  return `Unknown slash: /${cmd}${saran ? ` — did you mean /${saran}?` : ' — commands: /help'}`;
}

// Penanda on seragam di semua picker (temuan 45).
const ACTIVE_MARK = '• on';
// Kolom penanda on tetap (temuan 36): yang tidak active dapat
// spasi selebar penanda, jadi nama sesudahnya sejajar di semua
// daftar (picker panah, daftar bernomor pipa, daftar provider).
function activeMarkColumn(active) {
  return active ? ACTIVE_MARK + ' ' : ' '.repeat(ACTIVE_MARK.length + 1);
}
const PICKER_HINT = '↑↓/j/k select · PgUp/PgDn page · Home/End top/end · Enter select · Esc cancel · Ctrl+C quit';
const FILTER_PICKER_HINT = 'type to filter · ↑↓/j/k select · PgUp/PgDn page · Home/End top/end · Ctrl+U clear filter · Enter select · Esc cancel · Ctrl+C quit';

module.exports = {
  fmtInt, fmtDecimal, fmtDurationMs, fmtSeconds, fmtBytes, fmtTokens,
  fmtConfidence, fmtKB, fmtMB, humanError,
  MODE_GLOSS, modeLabel, modeShort, trustStatusText, GLOSS, gloss,
  AUTO_CATEGORY_GLOSS, autoScopeText, onceOnlyText,
  permissionPromptText, permissionResultText, permissionRetryText,
  PERMISSION_MAX_ATTEMPTS, parsePermissionAnswer,
  TOOL_HUMAN, toolHumanName, toolResultIsError,
  providerErrorText, providerNetworkText, providerErrorKind,
  NO_PROVIDER_TEXT, PROVIDER_MODEL_GLOSS,
  editDistance, suggestSlash, unknownSlashText,
  ACTIVE_MARK, activeMarkColumn, PICKER_HINT, FILTER_PICKER_HINT,
};
