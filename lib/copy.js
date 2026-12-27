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
// - "alamat API" + "kunci API" di label manusiawi; baseURL/apiKey hanya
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
// durasi "1,9 dtk", ukuran "12,3 KB". Kode keluar disebut
// "kode keluar N", bukan "exit N".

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
// Durasi dari milidetik: <60 dtk satu desimal koma, di atasnya menit.
function fmtDurationMs(ms) {
  const v = Number(ms);
  if (!Number.isFinite(v) || v < 0) return '? dtk';
  if (v < 60000) return fmtDecimal(v / 1000, 1) + ' dtk';
  const totalSec = Math.round(v / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return s ? `${fmtInt(m)} mnt ${s} dtk` : `${fmtInt(m)} mnt`;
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

// --- Mode + trust (temuan 21, 48) ---
const MODE_GLOSS = {
  ask: 'tanya dulu sebelum aksi yang mengubah sesuatu',
  plan: 'project tidak diubah; web + baca file rahasia minta izin, todo ditolak',
  yolo: 'tanpa izin, shell penuh',
};
function modeLabel(mode) {
  const m = String(mode || '-');
  return MODE_GLOSS[m] ? `mode ${m} (${MODE_GLOSS[m]})` : 'mode ' + m;
}
function modeShort(mode) { return 'mode ' + String(mode || '-'); }
function trustStatusText(strict) {
  return strict
    ? 'Trust project (kepercayaan item project): mode ketat — semua item project wajib kamu izinkan per hash (sidik isi file; isi berubah = tanya lagi) sebelum aktif.'
    : 'Trust project (kepercayaan item project): mode bawaan — item prompt project langsung aktif; hook/MCP (eksekusi) tetap wajib izin per hash (sidik isi file; isi berubah = tanya lagi).';
}
const GLOSS = {
  trust: 'trust (kepercayaan ke item project)',
  checkpoint: 'checkpoint (snapshot file untuk /rollback)',
  worktree: 'worktree (folder kerja git terpisah)',
  hash: 'hash (sidik isi file; isi berubah = tanya lagi)',
  upstream: 'server provider',
  'exit code': 'kode keluar (0 = berhasil)',
};
function gloss(term) { return GLOSS[term] || term; }

// --- Izin + auto (temuan 2, 14) ---
const AUTO_CATEGORY_GLOSS = {
  tulis: 'menulis/mengedit file',
  // Bash = shell PENUH (v0.52.0 temuan 25): label lama "kategori
  // bash saja" menyesatkan — perintah shell bisa membaca file
  // rahasia, menulis hook/config, dan keluar project, menembus
  // kategori lain yang secara formal tetap ditanya.
  bash: 'shell penuh (tool bash, /bg, dan cek /goal) — bisa membaca file rahasia, menulis di luar project, dan mengubah hook/config',
  web: 'akses internet (web_search/web_fetch)',
  rahasia: 'membaca/menulis file rahasia',
  install: 'memasang skill',
  todo: 'menyimpan daftar todo persisten project ini',
  mcp: 'tool server MCP eksternal',
};
// Baris cakupan [a]: eksplisit kategori + durasi sesi + yang TIDAK ikut.
function autoScopeText(category) {
  const what = AUTO_CATEGORY_GLOSS[category] || category;
  if (category === 'bash') {
    return `— [a] auto sesi ini: kategori bash (${what}) tanpa tanya lagi sampai keya keluar; kategori lain tetap ditanya, tapi shell penuh bisa menembusnya`;
  }
  return `— [a] auto sesi ini: kategori ${category} saja (${what}) tanpa tanya lagi sampai keya keluar; kategori lain tetap ditanya`;
}
function onceOnlyText() {
  return '— izin sekali ini saja; tidak ada auto untuk konfirmasi ini';
}
function permissionPromptText(opts = {}) {
  const allowAuto = !!opts.allowAuto;
  if (opts.width != null && opts.width < 52) {
    return allowAuto ? 'Izinkan? [y]/[n]/[a] › ' : 'Izinkan? [y]/[n] › ';
  }
  return allowAuto
    ? 'Izinkan? [y] ya sekali ini · [n] tidak · [a] auto sesi ini › '
    : 'Izinkan? [y] ya sekali ini · [n] tidak › ';
}
function permissionResultText(ans, opts = {}) {
  if (ans === 'a') {
    const cat = opts.autoCategory;
    if (cat === 'bash') {
      return '✓ auto sesi ini aktif: kategori bash (shell penuh — bisa membaca file rahasia, menulis di luar project, dan mengubah hook/config); kategori lain tetap ditanya, tapi shell penuh bisa menembusnya';
    }
    return cat
      ? `✓ auto sesi ini aktif: kategori ${cat} saja; kategori lain tetap ditanya`
      : '✓ diizinkan sekali ini';
  }
  if (ans === 'y') return '✓ diizinkan sekali ini';
  return opts.aborted ? '✗ ditolak (Ctrl+C/Esc) — tidak dijalankan' : '✗ ditolak — tidak dijalankan';
}
function permissionRetryText(opts = {}) {
  const left = opts.attemptsLeft;
  const choices = opts.allowAuto ? 'y (ya), n (tidak), atau a (auto sesi ini)' : 'y (ya) atau n (tidak)';
  return `Jawaban tidak dikenal — ketik ${choices}, lalu Enter. Esc/Ctrl+C = tolak.${left != null ? ` Sisa percobaan: ${left}.` : ''}`;
}
const PERMISSION_MAX_ATTEMPTS = 3;
// Jawaban izin: y/ya/yes/ok/oke = ya; n/no/tidak/batal = tidak;
// a/auto hanya bila allowAuto. Selain itu (termasuk Enter kosong dan
// typo) = null, pemanggil WAJIB tanya ulang — tidak diam-diam ditolak.
function parsePermissionAnswer(raw, opts = {}) {
  const a = String(raw == null ? '' : raw).trim().toLowerCase();
  if (a === '\x1b' || a === 'esc') return 'n';
  if (['y', 'ya', 'yes', 'ok', 'oke'].includes(a)) return 'y';
  if (['n', 'no', 'tidak', 'batal', 'nggak', 'ngga'].includes(a)) return 'n';
  if ((a === 'a' || a === 'auto') && opts.allowAuto) return 'a';
  return null;
}

// --- Nama tool manusiawi (temuan 44) ---
const TOOL_HUMAN = {
  read_file: 'Baca file',
  write_file: 'Tulis file',
  edit_file: 'Edit file',
  list_dir: 'Daftar folder',
  grep_search: 'Cari teks',
  bash: 'Jalankan perintah',
  git_status: 'Status git',
  git_diff: 'Diff git',
  web_search: 'Cari di internet',
  web_fetch: 'Ambil halaman web',
  ask_user: 'Tanya kamu',
  spawn_agent: 'Delegasikan ke subagent',
  list_skills: 'Daftar skill',
  load_skill: 'Muat skill',
  install_skill: 'Pasang skill',
};
function toolHumanName(name) {
  const n = String(name || '');
  if (TOOL_HUMAN[n]) return TOOL_HUMAN[n];
  const m = n.match(/^mcp__(.+?)__(.+)$/);
  if (m) return `Tool MCP ${m[1]}/${m[2]}`;
  return n.replace(/_/g, ' ');
}

// --- Error provider (temuan 19, dirapihkan v0.42.0) ---
// Layar utama hanya sebab manusiawi + tindakan. JSON mentah,
// request_id, dan kode internal provider TIDAK ditampilkan; detail
// teknis mentah disimpan pemanggil di err.providerDetail untuk
// mode debug. Klasifikasi dari kode/pesan error provider:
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
  return ` Detail provider: ${d.slice(0, 120)}`;
}
function providerErrorText(status, detail, opts = {}) {
  const s = Number(status);
  const model = opts.model ? ` Model aktif: ${opts.model}.` : '';
  let head;
  if (s === 401) head = 'Provider menolak kunci API (HTTP 401) — kunci salah, kedaluwarsa, atau belum terisi. Periksa kunci API provider aktif lewat menu keya provider (Ganti kunci API), lalu coba lagi.';
  else if (s === 403) head = 'Provider melarang akses (HTTP 403) — kunci API tidak punya izin ke model/endpoint ini, atau akunmu dibatasi. Periksa izin kunci dan model yang dipilih, lalu coba lagi.';
  else if (s === 404) head = `Provider tidak menemukan alamat/model yang diminta (HTTP 404) — periksa alamat API (baseURL) dan nama model; ambil daftar model segar lewat /models.${model}`;
  else if (s === 408 || s === 425) head = `Provider kehabisan waktu menunggu (HTTP ${s}) — coba lagi sebentar lagi, atau ganti model/provider lewat /models.`;
  else if (s === 429 && providerErrorKind(detail) === 'kuota') head = 'Kuota/kredit provider habis (HTTP 429) — isi ulang atau tunggu reset kuota, atau ganti model/provider lewat /models.';
  else if (s === 429) head = 'Provider membatasi laju permintaan (HTTP 429) — batas per menit tercapai. Tunggu sebentar lalu coba lagi, atau ganti model/provider lewat /models.';
  else if (providerErrorKind(detail) === 'kuota') head = `Kuota/kredit provider habis (HTTP ${s}) — isi ulang atau tunggu reset kuota, atau ganti model/provider lewat /models.`;
  else if (providerErrorKind(detail) === 'konteks') head = `Konteks percakapan penuh untuk model ini (HTTP ${s}) — ringkas dengan /compact atau mulai sesi baru.`;
  else if (s >= 500) head = `Server provider bermasalah (HTTP ${s}) — ini gangguan di sisi provider, bukan config kamu. Coba lagi sebentar lagi, atau ganti model/provider lewat /models.`;
  else if (s >= 400) head = `Provider menolak permintaan (HTTP ${s}) — periksa nama model dan alamat API provider aktif.${model}`;
  else head = 'Provider membalas error yang tidak dikenal — periksa provider aktif lewat /doctor.';
  return head + providerDetail(detail);
}
function providerNetworkText(where, why) {
  const w = String(why || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  return `Tidak bisa menghubungi provider di ${where}${w ? ` (${w})` : ''} — periksa koneksi internet dan alamat API (baseURL) provider aktif. Alamat 127.0.0.1 berarti perangkat ini sendiri; dari HP pakai alamat publik provider, mis. https://api.example.com/v1. Langkah berikut: perbaiki alamat/kunci lewat keya provider, atau cek /doctor.`;
}

// --- Provider belum terkonfigurasi (temuan 3, 18) ---
const NO_PROVIDER_TEXT = 'Belum ada provider — tambahkan dulu: keya provider add (provider = layanan AI-nya, model = model di layanan itu).';
const PROVIDER_MODEL_GLOSS = 'Provider = layanan AI yang kamu sambungkan (alamat API + kunci API). Model = model yang dipakai di layanan itu.';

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
  return `Slash tidak dikenal: /${cmd}${saran ? ` — mungkin maksudmu /${saran}?` : ' — daftar perintah: /help'}`;
}

// Penanda aktif seragam di semua picker (temuan 45).
const ACTIVE_MARK = '• aktif';
const PICKER_HINT = '↑↓/j/k pilih · PgUp/PgDn halaman · Home/End awal/akhir · Enter pilih · Esc batal · Ctrl+C keluar';
const FILTER_PICKER_HINT = 'ketik filter · ↑↓ pilih · PgUp/PgDn halaman · Home/End awal/akhir · Ctrl+U hapus filter · Enter pilih · Esc batal · Ctrl+C keluar';

module.exports = {
  fmtInt, fmtDecimal, fmtDurationMs, fmtSeconds, fmtBytes, fmtTokens,
  MODE_GLOSS, modeLabel, modeShort, trustStatusText, GLOSS, gloss,
  AUTO_CATEGORY_GLOSS, autoScopeText, onceOnlyText,
  permissionPromptText, permissionResultText, permissionRetryText,
  PERMISSION_MAX_ATTEMPTS, parsePermissionAnswer,
  TOOL_HUMAN, toolHumanName,
  providerErrorText, providerNetworkText, providerErrorKind,
  NO_PROVIDER_TEXT, PROVIDER_MODEL_GLOSS,
  editDistance, suggestSlash, unknownSlashText,
  ACTIVE_MARK, PICKER_HINT, FILTER_PICKER_HINT,
};
