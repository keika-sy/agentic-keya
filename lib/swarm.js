'use strict';
// Mode swarm otomatis (v0.36.0): saklar /swarm + config
// swarm:{enabled,maxAgents} + env KEYA_SWARM / KEYA_SWARM_MAX_AGENTS.
// Saat active, tugas yang dinilai besar/terbagi dikerjakan koordinator:
// lane spawn_agent paralel (kontrak tidak tumpang tindih), lalu
// sintesis + verifikasi sendiri. Tugas kecil tetap langsung — swarm
// untuk tugas kecil hanya membakar token.
const copy = require('./copy');
const DEFAULT_MAX_AGENTS = 5; // masuk akal di HP: paralel secukupnya
const MIN_MAX_AGENTS = 2;
const MAX_MAX_AGENTS = 10;

function clampMaxAgents(v) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return DEFAULT_MAX_AGENTS;
  return Math.max(MIN_MAX_AGENTS, Math.min(MAX_MAX_AGENTS, n));
}

// Bentuk config yang diterima: undefined (mati), boolean, atau
// { enabled, maxAgents }. Selalu return { enabled, maxAgents } utuh.
function normalizeSwarm(raw) {
  if (raw === true) return { enabled: true, maxAgents: DEFAULT_MAX_AGENTS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: false, maxAgents: DEFAULT_MAX_AGENTS };
  }
  return {
    enabled: raw.enabled === true,
    maxAgents: raw.maxAgents === undefined ? DEFAULT_MAX_AGENTS : clampMaxAgents(raw.maxAgents),
  };
}

// Argumen /swarm: kosong = tampil (null di sini, pemanggil yang
// menampilkan), on/off, atau angka = active dengan maks segitu.
// Return state baru, atau null bila argumen tidak dikenal.
function parseSwarmArg(arg, current) {
  const cur = normalizeSwarm(current);
  const a = String(arg == null ? '' : arg).trim().toLowerCase();
  if (a === 'on' || a === 'nyala' || a === 'active' || a === '1') {
    return { enabled: true, maxAgents: cur.maxAgents };
  }
  if (a === 'off' || a === 'mati' || a === '0') {
    return { enabled: false, maxAgents: cur.maxAgents };
  }
  if (/^\d+$/.test(a)) return { enabled: true, maxAgents: clampMaxAgents(a) };
  return null;
}

function formatSwarmStatus(swarm, { color = false } = {}) {
  const s = normalizeSwarm(swarm);
  const C = color ? require('./ui').C : null;
  const tag = C ? C.boldCyan('[swarm]') : '[swarm]';
  return s.enabled
    ? `${tag} ${C ? C.green('active') : 'active'} · maks ${s.maxAgents} lane paralel — tugas besar dibagi ke subagent, tugas kecil dikerjakan langsung. Ubah: /swarm <2-10> · matikan: /swarm off`
    : `${tag} ${C ? C.yellow('mati') : 'mati'} — tugas dikerjakan sendiri tanpa pembagian lane otomatis (spawn_agent manual tetap bisa). Nyalakan: /swarm on atau /swarm <2-10> (maks lane paralel)`;
}

// Segmen header/status: hanya tampil saat active, ringkas.
function swarmSegment(swarm) {
  const s = normalizeSwarm(swarm);
  return s.enabled ? `swarm ≤${s.maxAgents}` : null;
}

// Heuristik jujur tugas besar/terbagi: bukan ramalan, hanya sinyal
// permukaan teks prompt — daftar bernomor, banyak bidang disebut,
// kata kunci pekerjaan menyeluruh, atau prompt panjang multi-bagian.
// Tugas kecil (sapa, typo, satu file) tidak memicu swarm.
const BIG_KEYWORDS = [
  'audit', 'seluruh repo', 'semua file', 'menyeluruh', 'refactor besar',
  'migrasi', 'cek konsistensi', 'cek microcopy', 'analisis', 'review semua',
  'bangun fitur', 'implementasikan', 'kerjakan semua', 'perbaiki semua',
  'swarm', 'subagent', 'paralel', 'bagi tugas', 'lane',
];
function assessSwarmTask(text) {
  const t = String(text || '').trim();
  const lower = t.toLowerCase();
  const reasons = [];
  const numbered = (t.match(/^\s*\d+[.)]\s+/gm) || []).length;
  if (numbered >= 3) reasons.push(`${numbered} butir bernomor`);
  const bullets = (t.match(/^\s*[-*•]\s+/gm) || []).length;
  if (bullets >= 4) reasons.push(`${bullets} butir daftar`);
  const hits = BIG_KEYWORDS.filter(k => lower.includes(k));
  if (hits.length >= 2) reasons.push('bidang: ' + hits.slice(0, 4).join(', '));
  else if (hits.length === 1 && t.length >= 80) reasons.push('bidang: ' + hits[0]);
  const commas = (t.match(/,/g) || []).length;
  const danCount = (lower.match(/\bdan\b/g) || []).length;
  if (commas >= 3 && danCount >= 1 && t.length >= 60) reasons.push('banyak bagian disebut');
  if (t.length >= 600) reasons.push('prompt panjang');
  return { large: reasons.length > 0, reasons };
}

// Instruksi koordinator yang disuntikkan per giliran (tidak masuk
// riwayat session): model membagi lane, memanggil spawn_agent beberapa
// sekaligus DALAM SATU respons (itulah yang dieksekusi paralel),
// kontrak lane tidak tumpang tindih, lalu sintesis + verifikasi.
function coordinatorInstruction(swarm, assessment) {
  const s = normalizeSwarm(swarm);
  if (!s.enabled) return '';
  if (!assessment || !assessment.large) {
    return '[MODE SWARM active, tapi tugas ini dinilai kecil/tidak terbagi: kerjakan langsung sendiri tanpa spawn_agent supaya tidak boros tokens. Hanya delegasikan bila benar-benar ada bagian mandiri yang berdiri sendiri.]';
  }
  return [
    `[MODE SWARM — kamu KOORDINATOR untuk tugas besar ini (maks ${s.maxAgents} lane paralel).]`,
    'Bagi tugas jadi lane yang tidak tumpang tindih (bidang/file/tanggung jawab jelas per lane), lalu panggil spawn_agent untuk SEMUA lane SEKALIGUS dalam satu respons yang sama — panggilan dalam satu respons dieksekusi paralel, panggilan berurutan antar-respons tidak.',
    `Jumlah lane secukupnya (2-${s.maxAgents}); total lane per giliran dibatasi kode maks ${s.maxAgents} — kelebihan denied, jadi jangan memanggil spawn_agent lagi sesudah batas itu. Tiap panggilan isi "lane" (nama singkat lane) dan "task" yang lengkap mandiri: kontrak lane (apa yang dikerjakan, file/bidang yang boleh disentuh, yang BUKAN tugasnya), karena anak tidak melihat percakapan ini. Agent terdefinisi (.keya/agents) pakai bila cocok (argumen agent), selain itu lane generik tanpa agent.`,
    'Kontrak handoff lane (wajib kamu tulis di tiap task lane): laporan akhir lane WAJIB memuat lines "Verification: <live-verified|test-verified|typecheck-only|blocked|failed>" plus lines "Evidence: <perintah yang dijalankan -> output ringkas>" untuk live/test-verified; lane TIDAK BOLEH mengklaim phone-verified (itu hanya hak user di perangkatnya). Angka yang diklaim lane (tes lolos, jumlah file/lines) wajib disertai lines "Measure: <label> = <nilai> | cmd: <perintah ukur read-only>" supaya bisa diverifikasi ulang.',
    'Sesudah semua lane balik: sintesis hasilnya dengan menyebut kategori Verification efektif tiap lane apa adanya — laporan akhirmu tidak boleh mengklaim lebih tinggi dari kategori lane (lane typecheck-only/unverified jangan dilaporkan sebagai terverifikasi). Sebut lane yang failed apa adanya (jangan dikarang berhasil), verifikasi sendiri klaim penting lane (baca file/jalankan tes) sebelum laporan akhir. Bagian yang tidak bisa dibagi kerjakan sendiri sesudah lane done.',
  ].join('\n');
}

// Siapkan keadaan swarm satu giliran induk: nilai prompt user
// terakhir, susun instruksi koordinator, dan pembungkus
// requestMessages yang menyuntikkannya sesudah system prompt tanpa
// masuk riwayat session. note(text) dipanggil sekali dengan keputusan
// jujurnya (tugas besar dibagi / tugas kecil langsung).
// Cap laporan lane masuk riwayat induk (v0.49.0, audit tahap 2
// temuan 8): laporan raksasa diulang di tiap request induk sesudahnya.
const LANE_REPORT_MAX_CHARS = 12 * 1024;
function capLaneReport(text, maxChars = LANE_REPORT_MAX_CHARS) {
  const t = String(text == null ? '' : text);
  if (t.length <= maxChars) return t;
  const marker = `\n…[laporan lane dipotong di ${copy.fmtKB(maxChars / 1024)} dari ${copy.fmtKB(t.length / 1024)} — sisa laporan tidak masuk riwayat induk]`;
  return t.slice(0, Math.max(0, maxChars - marker.length)) + marker;
}

function prepareSwarmTurn(cfg, messages, depth, note) {
  const state = depth === 0 ? normalizeSwarm(cfg && cfg.swarm) : { enabled: false, maxAgents: DEFAULT_MAX_AGENTS };
  // Cap TOTAL lane per giliran = maxAgents (temuan 8): dulu yang
  // dibatasi hanya konkurensi, spawn berurutan antar-steps jalan
  // semua (model burn 5 lane ~3,48 juta token). lanesUsed dihitung
  // di batch paralel DAN spawn tunggal, sepanjang giliran induk.
  state.lanesUsed = 0;
  state.laneCap = state.maxAgents;
  let assessment = { large: false, reasons: [] };
  let instruction = '';
  if (state.enabled) {
    const lastUserMsg = [...messages].reverse().find(m => m.role === 'user');
    const promptText = !lastUserMsg ? ''
      : typeof lastUserMsg.content === 'string' ? lastUserMsg.content
      : Array.isArray(lastUserMsg.content)
        ? lastUserMsg.content.filter(p => p && p.type === 'text').map(p => p.text).join('\n') : '';
    assessment = assessSwarmTask(promptText);
    instruction = coordinatorInstruction(state, assessment);
    if (typeof note === 'function') {
      note(assessment.large
        ? `swarm active: tugas besar (${assessment.reasons.join('; ')}) — koordinator membagi lane paralel, maks ${state.maxAgents}`
        : 'swarm active: tugas kecil — dikerjakan langsung tanpa subagent supaya tidak boros token');
    }
  }
  const requestMessages = () => {
    if (!instruction) return messages;
    const idx = messages.findIndex(m => m.role !== 'system');
    const at = idx === -1 ? messages.length : idx;
    return [...messages.slice(0, at), { role: 'system', content: instruction }, ...messages.slice(at)];
  };
  return { state, assessment, instruction, requestMessages };
}

module.exports = {
  DEFAULT_MAX_AGENTS, MIN_MAX_AGENTS, MAX_MAX_AGENTS,
  clampMaxAgents, normalizeSwarm, parseSwarmArg,
  formatSwarmStatus, swarmSegment, assessSwarmTask, coordinatorInstruction,
  prepareSwarmTurn, capLaneReport, LANE_REPORT_MAX_CHARS,
};
