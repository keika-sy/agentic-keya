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
    ? `${tag} ${C ? C.green('active') : 'active'} · max ${s.maxAgents} parallel lanes — large tasks split to subagents, small tasks done directly. Change: /swarm <2-10> · off: /swarm off`
    : `${tag} ${C ? C.yellow('off') : 'off'} — tasks done solo without automatic lane split (manual spawn_agent still works). Enable: /swarm on or /swarm <2-10> (max parallel lanes)`;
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
  'swarm', 'subagent', 'parallel', 'paralel', 'bagi task', 'lane',
];
function assessSwarmTask(text) {
  const t = String(text || '').trim();
  const lower = t.toLowerCase();
  const reasons = [];
  const numbered = (t.match(/^\s*\d+[.)]\s+/gm) || []).length;
  if (numbered >= 3) reasons.push(`${numbered} butir bernomor`);
  const bullets = (t.match(/^\s*[-*•]\s+/gm) || []).length;
  if (bullets >= 4) reasons.push(`${bullets} list items`);
  const hits = BIG_KEYWORDS.filter(k => lower.includes(k));
  if (hits.length >= 2) reasons.push('bidang: ' + hits.slice(0, 4).join(', '));
  else if (hits.length === 1 && t.length >= 80) reasons.push('bidang: ' + hits[0]);
  const commas = (t.match(/,/g) || []).length;
  const danCount = (lower.match(/\bdan\b/g) || []).length;
  if (commas >= 3 && danCount >= 1 && t.length >= 60) reasons.push('many bagian disebut');
  if (t.length >= 600) reasons.push('prompt long');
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
    return '[SWARM MODE on, but this task looks small/indivisible: do it directly without spawn_agent to save tokens. Delegate only if a truly standalone part exists.]';
  }
  return [
    `[SWARM MODE — you are COORDINATOR for this large task (max ${s.maxAgents} parallel lanes).]`,
    'Split the task into non-overlapping lanes (clear area/files/responsibility per lane), then call spawn_agent for ALL lanes AT ONCE in one response — calls in one response run in parallel, sequential calls across responses do not.',
    `Use enough lanes (2-${s.maxAgents}); total lanes per turn capped in code at ${s.maxAgents} — extras denied, so do not call spawn_agent again past that cap. Each call sets "lane" (short lane name) and a complete standalone "task": lane contract (what to do, files/areas allowed, what is NOT its job), since the child cannot see this conversation. Use a defined agent (.keya/agents) if one fits (agent argument), else a generic lane without agent.`,
    'Lane handoff contract (write it in every lane task): final lane report MUST include a "Verification: <live-verified|test-verified|typecheck-only|blocked|failed>" line plus an "Evidence: <command run -> short output>" line for live/test-verified; a lane must NOT claim phone-verified (only the user on their device can). Claimed numbers (tests passed, file/line counts) must include a "Measure: <label> = <value> | cmd: <read-only measure command>" line so they can be re-verified.',
    'After all lanes return: synthesize results naming each lane effective Verification category as-is — your final report must not claim higher than the lane category (typecheck-only/unverified lanes are not verified). Name failed lanes as failed (never invent success), verify key lane claims yourself (read files/run tests) before the final report. Do indivisible parts yourself after lanes are done.',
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
  const marker = `\n…[lane report cut at ${copy.fmtKB(maxChars / 1024)} from ${copy.fmtKB(t.length / 1024)} — rest of report not in parent history]`;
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
        ? `swarm active: task large (${assessment.reasons.join('; ')}) — koordinator membagi lane parallel, max ${state.maxAgents}`
        : 'swarm on: small task — done directly without subagents to save tokens');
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
