'use strict';
// Combo models (v0.62.0): daftar model bernama (boleh lintas
// provider) dengan strategi fallback / rotasi / vote, diselect lewat
// /combo atau /models dan tersimpan di config:
//   "combos": { "<nama>": { "strategy": "fallback",
//     "members": [{ "provider": "satu", "model": "model-a" }] } },
//   "activeCombo": "<nama>"
// Modul ini murni logika + persistensi combo; orkestrasi request
// (rantai kandidat, vote) di lib/agent-transport.js, giliran di
// lib/agent.js. Config lama tanpa combos/activeCombo = perilaku
// lama persis (failover fallbackProviders tetap berlaku).
const {
  loadStore, saveStore, isPlaceholderProvider, isReservedProviderName,
  normalizeProviderParams, resolveContextWindow,
} = require('./config');
const copy = require('./copy');
const { sanitizeTerminalText } = require('./frontmatter');

const hasOwn = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);
const one = (v) => sanitizeTerminalText(String(v == null ? '' : v)).replace(/\s+/g, ' ').trim();

const STRATEGIES = ['fallback', 'rotasi', 'vote'];
const STRATEGY_ALIASES = {
  fallback: 'fallback', cadangan: 'fallback',
  rotasi: 'rotasi', rotation: 'rotasi', gilir: 'rotasi', bergiliran: 'rotasi',
  vote: 'vote', suara: 'vote', voting: 'vote',
};
const STRATEGY_LABELS = {
  fallback: 'fallback (failed/slow → anggota berikut)',
  rotasi: 'rotasi (bergiliran tiap giliran)',
  vote: 'vote (suara mayoritas, biaya berlipat)',
};
function normalizeStrategy(v) {
  return STRATEGY_ALIASES[String(v || '').trim().toLowerCase()] || null;
}

const COMBO_MAX = 20;          // combo tersimpan maks
const COMBO_MAX_MEMBERS = 8;   // anggota per combo maks
const VOTE_MAX_MEMBERS = 5;    // vote menanyakan maks segini (biaya!)
const VOTE_MAX_CHARS = 4000;   // vote hanya jawaban teks singkat
const COMBO_NAME_MAX = 40;

function comboNameError(name) {
  const n = String(name || '').trim();
  if (!n) return 'nama combo kosong';
  if (n.length > COMBO_NAME_MAX) return `nama combo maks ${COMBO_NAME_MAX} karakter`;
  if (isReservedProviderName(n)) return `nama combo "${n}" terlarang (nama khusus objek JavaScript) — pakai nama lain`;
  if (/[\s/\\]/.test(n)) return 'nama combo tidak boleh berisi spasi atau garis miring — pakai tanda hubung, mis. hemat-cepat';
  if (['daftar', 'buat', 'delete', 'pakai', 'strategi', 'off', 'mati', 'list'].includes(n.toLowerCase())) {
    return `nama combo "${n}" bentrok dengan sub-perintah /combo — pakai nama lain`;
  }
  return null;
}

// Normalisasi combos dari config: bentuk rusak dibuang per item,
// bukan menolak seluruh config (pola fallbackProviders) — combo
// yang sah tetap jalan, yang rusak dilaporkan comboProblems lewat
// perbandingan mentah vs hasil bila pemanggil mau. Anggota duplikat
// (provider+model sama) dibuang, urutan dipertahankan.
function normalizeMembers(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  for (const m of list) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
    const provider = String(m.provider || '').trim();
    const model = String(m.model || '').trim();
    if (!provider || !model) continue;
    const key = provider + '\n' + model;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ provider, model });
    if (out.length >= COMBO_MAX_MEMBERS) break;
  }
  return out;
}
function normalizeCombos(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const name of Object.keys(raw)) {
    if (Object.keys(out).length >= COMBO_MAX) break;
    if (comboNameError(name)) continue;
    const c = raw[name];
    if (!c || typeof c !== 'object' || Array.isArray(c)) continue;
    const members = normalizeMembers(c.members);
    if (!members.length) continue;
    Object.defineProperty(out, name, {
      value: { strategy: normalizeStrategy(c.strategy) || 'fallback', members },
      enumerable: true, writable: true, configurable: true,
    });
  }
  return out;
}

// Status satu anggota terhadap providers config saat ini. Anggota
// provider terdelete / belum lengkap / model tidak ada di daftar
// tersimpan provider (cache models[] — model mungkin hilang atau
// daftarnya basi) ditandai jujur dan dilewati saat jalan; combo
// tidak pernah diam-diam mengirim ke alamat/model yang tidak ada.
function memberStatus(cfg, member) {
  const providers = (cfg && cfg.providers) || {};
  const p = hasOwn(providers, member.provider) ? providers[member.provider] : null;
  if (!p) return { ok: false, reason: `provider "${member.provider}" tidak ada di config (terdelete?)` };
  if (isPlaceholderProvider(member.provider, p)) {
    return { ok: false, reason: `provider "${member.provider}" masih provider contoh` };
  }
  if (!p.baseURL) return { ok: false, reason: `provider "${member.provider}" belum lengkap (baseURL kosong)` };
  const cached = Array.isArray(p.models) ? p.models.map(String) : null;
  if (cached && cached.length && !cached.includes(member.model) && p.model !== member.model) {
    return { ok: false, reason: `model "${member.model}" tidak ada di daftar tersimpan provider "${member.provider}" (mungkin hilang, atau daftarnya basi — segarkan lewat /models)` };
  }
  return { ok: true, reason: null };
}
function comboMembersWithStatus(cfg, combo) {
  return (combo ? combo.members : []).map((member, index) => ({
    ...member, index, ...memberStatus(cfg, member),
  }));
}
function usableMembers(cfg, combo) {
  return comboMembersWithStatus(cfg, combo).filter(m => m.ok);
}
function comboProblems(cfg, name) {
  const combos = normalizeCombos(cfg && cfg.combos);
  const names = name ? [name] : Object.keys(combos);
  const problems = [];
  for (const n of names) {
    const combo = combos[n];
    if (!combo) { problems.push(`combo "${n}" tidak ada`); continue; }
    for (const m of comboMembersWithStatus(cfg, combo)) {
      if (!m.ok) problems.push(`combo "${n}": anggota ${m.provider}/${m.model} dilewati — ${m.reason}`);
    }
    if (!usableMembers(cfg, combo).length) {
      problems.push(`combo "${n}" tidak punya anggota yang bisa dipakai — perbaiki lewat /combo`);
    }
  }
  return problems;
}

// Combo active cfg (sudah dinormalisasi saat load/aktivasi; di sini
// divalidasi ulang supaya cfg rakitan manual/tes tetap aman).
function activeComboOf(cfg) {
  if (!cfg || !cfg.activeCombo) return null;
  const combos = normalizeCombos(cfg.combos);
  const combo = combos[cfg.activeCombo];
  if (!combo) return null;
  return { name: cfg.activeCombo, strategy: combo.strategy, members: combo.members };
}

// cfg turunan untuk satu anggota: baseURL/apiKey/parameter MILIK
// provider anggota itu, model anggota itu. Kunci provider lain
// tidak pernah dikirim ke alamat anggota ini. activeCombo/combos
// ikut terbawa (rantai dihitung ulang dari combo, bukan dari cfg
// anggota); comboTurn pemanggil dipertahankan apa adanya.
function cfgForMember(cfg, member) {
  const p = ((cfg && cfg.providers) || {})[member.provider] || {};
  const out = {
    ...cfg,
    provider: member.provider,
    baseURL: String(p.baseURL || '').replace(/\/+$/, ''),
    apiKey: p.apiKey || '',
    model: member.model,
    params: normalizeProviderParams(p),
    gzipRequest: p.gzipRequest === true,
    providerConfigured: true,
    baseURLWarning: null,
    _comboMember: { provider: member.provider, model: member.model, index: member.index },
  };
  out.contextWindow = resolveContextWindow(out);
  return out;
}

// Urutan kandidat request dari combo: anggota yang bisa dipakai,
// mulai dari startIndex (indeks anggota di daftar combo).
// wrap=true (rotasi): sesudah anggota terakhir lanjut ke awal;
// wrap=false (fallback/vote): hanya ke depan — anggota yang sudah
// failed di giliran ini tidak dicoba ulang.
function comboCandidates(cfg, combo, { startIndex = 0, wrap = false } = {}) {
  const usable = usableMembers(cfg, combo);
  if (!usable.length) return [];
  let pos = usable.findIndex(m => m.index >= startIndex);
  if (pos < 0) pos = wrap ? 0 : usable.length - 1;
  const ordered = wrap
    ? [...usable.slice(pos), ...usable.slice(0, pos)]
    : usable.slice(pos);
  return ordered.map(m => cfgForMember(cfg, m));
}

// Info header/status: combo active + model yang melayani giliran
// terakhir (atau yang akan melayani giliran berikut untuk rotasi).
function comboInfo(cfg) {
  const combo = activeComboOf(cfg);
  if (!combo) return null;
  const state = (cfg && cfg._comboState) || {};
  const usable = usableMembers(cfg, combo);
  let model = null;
  let provider = null;
  if (combo.strategy === 'rotasi' && usable.length) {
    const next = usable.find(m => m.index >= (state.nextIndex || 0)) || usable[0];
    model = next.model; provider = next.provider;
  } else if (state.lastServed && state.lastServed.combo === combo.name) {
    model = state.lastServed.model; provider = state.lastServed.provider;
  } else if (usable.length) {
    model = usable[0].model; provider = usable[0].provider;
  }
  return { name: combo.name, strategy: combo.strategy, model: model || '-', provider };
}
function comboSegment(cfg) {
  const info = comboInfo(cfg);
  if (!info) return null;
  return `combo ${info.name}·${info.strategy}`;
}

// Suara mayoritas deterministik: jawaban dinormalisasi ringan
// (spasi diringkas) lalu dihitung persis; seri dimenangkan
// anggota paling awal di antara yang seri. Tanpa mayoritas
// (semua beda) anggota pertama yang menang — disebut jujur oleh
// pemanggil, bukan diklaim konsensus.
function normalizeAnswer(text) {
  return String(text || '').trim().replace(/\s+/g, ' ');
}
function voteWinner(answers) {
  const counts = new Map();
  answers.forEach((a, i) => {
    const key = normalizeAnswer(a && a.content);
    if (!counts.has(key)) counts.set(key, { count: 0, firstIndex: i });
    counts.get(key).count++;
  });
  let best = null;
  for (const [key, v] of counts) {
    if (!best || v.count > best.count ||
        (v.count === best.count && v.firstIndex < best.firstIndex)) {
      best = { key, count: v.count, firstIndex: v.firstIndex };
    }
  }
  return {
    winnerIndex: best ? best.firstIndex : 0,
    votes: best ? best.count : 0,
    total: answers.length,
    majority: !!best && best.count * 2 > answers.length,
  };
}

// Peringatan biaya vote: wajib tampil sebelum vote jalan
// (aktivasi + catatan giliran), bukan sesudah token terbakar.
function voteCostWarning(name, memberCount) {
  const n = Math.min(memberCount || 0, VOTE_MAX_MEMBERS);
  return `strategi vote combo "${name}": jawaban teks singkat ditanyakan ke ${copy.fmtInt(n)} model sekaligus — biaya tokens kira-kira ${copy.fmtInt(n)}× jawaban biasa (semua anggota tercatat di /cost, budget tetap menghentikan). Tool tidak pernah dijalankan dari jawaban vote; giliran yang butuh tool berjalan normal dari anggota pertama.`;
}

// Teks daftar combo (pipa + picker notice): nama, strategi,
// anggota berurutan, penanda active + anggota bermasalah jujur.
function formatComboList(cfg) {
  const combos = normalizeCombos(cfg && cfg.combos);
  const names = Object.keys(combos);
  const lines = [];
  if (cfg && cfg.comboEnvBlocked) {
    lines.push(`[combo] combo "${cfg.comboEnvBlocked}" tersimpan active di config, tapi env KEYA_MODEL/KEYA_PROVIDER session ini menang — combo tidak dipakai session ini.`);
  }
  if (!names.length) {
    lines.push('[combo] belum ada combo. Buat lewat /combo (terminal: picker) atau pipa: /combo buat <nama> <fallback|rotasi|vote> <provider/model,provider/model>');
    return lines.join('\n');
  }
  lines.push(`[combo] ${copy.fmtInt(names.length)} combo tersimpan${cfg && cfg.activeCombo ? ` · active: ${cfg.activeCombo}` : ' · tidak ada yang active'}:`);
  for (const name of names) {
    const combo = combos[name];
    const active = cfg && cfg.activeCombo === name;
    lines.push(`  ${copy.activeMarkColumn(active)}${name} [${combo.strategy}]`);
    for (const m of comboMembersWithStatus(cfg, combo)) {
      lines.push(`      ${m.index + 1}. ${m.provider}/${one(m.model)}${m.ok ? '' : ` — ⚠ dilewati: ${m.reason}`}`);
    }
    if (combo.strategy === 'vote') lines.push('      ⚠ ' + voteCostWarning(name, combo.members.length));
  }
  lines.push('Usage: /combo pakai <nama> · matikan: /combo pakai off · strategi: /combo strategi <nama> <fallback|rotasi|vote> · delete: /combo delete <nama>');
  lines.push('Combo active juga muncul sebagai pilihan di /models; memilih model/provider biasa mematikan combo.');
  return lines.join('\n');
}

// Persistensi combo: satu saveStore per perubahan (merge antar
// proses di config.js). Gagal writing tidak melempar — pemanggil
// menampilkan peringatan jujur, perubahan berlaku session ini.
function persistCombos(combos, activeCombo) {
  try {
    const store = loadStore(false);
    store.combos = normalizeCombos(combos);
    // activeCombo undefined = pertahankan yang tersimpan;
    // null = matikan; string = aktifkan nama itu.
    if (activeCombo === null) delete store.activeCombo;
    else if (activeCombo !== undefined) store.activeCombo = activeCombo;
    saveStore(store);
    return { saved: true, store };
  } catch (e) {
    return { saved: false, error: copy.humanError(e) };
  }
}
function persistActiveCombo(name) {
  try {
    const store = loadStore(false);
    if (name) store.activeCombo = name;
    else delete store.activeCombo;
    saveStore(store);
    return { saved: true, store };
  } catch (e) {
    return { saved: false, error: copy.humanError(e) };
  }
}

// Parse daftar anggota pipa: "provider/model,provider/model-lain".
// Model boleh ber-slash; provider adalah segmen sebelum slash
// pertama dan harus provider terkonfigurasi. Return {members} |
// {error}.
function parseMembersArg(cfg, text) {
  const parts = String(text || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return { error: 'daftar anggota kosong — format: <provider/model,provider/model>' };
  const providers = (cfg && cfg.providers) || {};
  const members = [];
  for (const part of parts) {
    const slash = part.indexOf('/');
    if (slash <= 0 || slash === part.length - 1) {
      return { error: `anggota "${part}" tidak berbentuk <provider/model>` };
    }
    const provider = part.slice(0, slash).trim();
    const model = part.slice(slash + 1).trim();
    if (!hasOwn(providers, provider) || isPlaceholderProvider(provider, providers[provider])) {
      const known = Object.keys(providers).filter(n => !isPlaceholderProvider(n, providers[n]));
      return { error: `provider "${provider}" tidak ada di config — provider terkonfigurasi: ${known.join(', ') || '(belum ada)'}` };
    }
    members.push({ provider, model });
  }
  const normalized = normalizeMembers(members);
  if (normalized.length < 1) return { error: 'daftar anggota kosong sesudah dibersihkan' };
  return { members: normalized };
}

// --- Orkestrasi giliran combo (dipakai lib/agent.js) ---
// Siapkan combo giliran ini: rotasi giliran induk (depth 0) mulai
// dari anggota berikutnya bergiliran (state per session di
// cfg._comboState, mulai anggota pertama); indeks dimajukan
// SEKARANG supaya giliran yang failed tidak mengacaukan urutan.
// Subagent tidak memajukan rotasi. Return {combo, turnCfg} —
// turnCfg = cfg bila tidak ada combo active.
function prepareComboTurn(cfg, depth) {
  const combo = activeComboOf(cfg);
  if (!combo) return { combo: null, turnCfg: cfg };
  if (!cfg._comboState || typeof cfg._comboState !== 'object') {
    cfg._comboState = { nextIndex: 0, lastServed: null };
  }
  let startIndex = 0;
  if (combo.strategy === 'rotasi' && depth === 0) {
    const n = combo.members.length;
    startIndex = ((cfg._comboState.nextIndex || 0) % n + n) % n;
    cfg._comboState.nextIndex = (startIndex + 1) % n;
  }
  return { combo, turnCfg: { ...cfg, comboTurn: { name: combo.name, startIndex } } };
}
// Catat anggota yang benar-benar melayani (header/separator
// jujur) + lengket ke anggota itu untuk sisa giliran: steps
// berikut tidak mencoba ulang anggota yang sudah failed.
function adoptComboServed(cfg, combo, servedCfg, turnCfg) {
  if (!combo || !servedCfg || !servedCfg._comboMember) return turnCfg;
  if (!cfg._comboState || typeof cfg._comboState !== 'object') {
    cfg._comboState = { nextIndex: 0, lastServed: null };
  }
  cfg._comboState.lastServed = {
    combo: combo.name, provider: servedCfg.provider, model: servedCfg.model,
  };
  if (combo.strategy === 'vote') return turnCfg;
  return {
    ...turnCfg,
    comboTurn: { name: combo.name, startIndex: servedCfg._comboMember.index },
  };
}
function comboFailoverText(info) {
  return `combo ${info.combo}: ${info.from}/${info.fromModel} gangguan (${info.reason}) — pindah ke anggota berikut ${info.to}/${info.toModel} untuk sisa giliran ini; tool yang sudah done tidak diulang`;
}
// Catatan vote giliran: biaya disebut SEBELUM request tambahan,
// hasil + mayoritas/tidak disebut sesudahnya.
function comboVoteNote(info) {
  if (info.phase === 'asking') {
    return `combo ${info.combo} vote: jawaban teks singkat — menanyakan ke ${copy.fmtInt(info.extra)} model lain juga (total ${copy.fmtInt(info.members)} model, biaya tokens kira-kira ${copy.fmtInt(info.members)}×; semua tercatat di /cost)`;
  }
  if (info.phase === 'skipped-budget') {
    return `combo ${info.combo} vote: budget tokens session habis — vote tambahan tidak dikirim, jawaban anggota pertama dipakai`;
  }
  if (info.phase === 'done') {
    return `combo ${info.combo} vote: ${copy.fmtInt(info.answered)}/${copy.fmtInt(info.members)} model answering${info.failed.length ? ` (failed: ${info.failed.join(', ')})` : ''} — ${info.majority ? `mayoritas ${copy.fmtInt(info.votes)}/${copy.fmtInt(info.total)} suara` : 'tidak ada mayoritas, jawaban anggota paling awal yang seri dipakai'}: ${info.winner.provider}/${info.winner.model}`;
  }
  return null;
}
// Akuntansi vote: tiap anggota yang ditanya tercatat per modelnya
// (label combo-vote), termasuk yang kalah/failed sesudah request
// terkirim; pemenang tidak dihitung dobel.
function recordComboVoteCost(stats, vote, inputEstimate, content) {
  const costLib = require('./cost');
  for (const m of vote.members) {
    costLib.recordCost(stats, m.cfg || { provider: m.provider, model: m.model },
      m.usage, {
        input: inputEstimate,
        output: Math.ceil(String(content || '').length / 4),
      }, 'combo-vote');
  }
}

// Opsi vote satu request giliran: hanya depth 0 (subagent/lane
// tidak melipatgandakan biaya), budget habis = vote tambahan
// tidak dikirim, catatan biaya sebelum jalan.
function voteRequestOpts({ depth, stats, tokenBudget, note }) {
  const resilience = require('./resilience');
  return {
    allowVote: depth === 0,
    beforeVoteExtra: async () => {
      const st = resilience.budgetStatus(
        (stats.total || 0) + (stats.reserved || 0), tokenBudget);
      return !st || st.level !== 'habis';
    },
    onVote: (info) => {
      const text = comboVoteNote(info);
      if (text) note(text);
    },
  };
}
// Handler failover giliran: perkiraan input percobaan failed
// tercatat per provider/model asal + catatan jujur (combo
// disebut namanya, bukan "provider active config").
function failoverHandlers({ note, recordEstimate, activeProvider }) {
  const noteFailover = (info) => {
    if (info.combo) note(comboFailoverText(info));
    else {
      note(`failover: provider ${info.from} gangguan (${info.reason}) sesudah retry habis — pindah ke ${info.to} (model ${info.toModel}) untuk sisa giliran ini; provider active config tetap ${activeProvider || info.from}`);
    }
  };
  const onFailover = (info) => { recordEstimate(info); noteFailover(info); };
  return { noteFailover, onFailover };
}

// Pencatatan biaya satu respons giliran: vote per anggota,
// selain itu satu lines model yang melayani.
function recordTurnCost(stats, res, turnCfg, usage, content, inputEstimate, costLabel) {
  if (res.vote && Array.isArray(res.vote.members)) {
    recordComboVoteCost(stats, res.vote, inputEstimate, content);
    return;
  }
  require('./cost').recordCost(stats, turnCfg, usage, {
    input: inputEstimate,
    output: Math.ceil(((content || '').length + (res.reasoning || '').length) / 4),
  }, costLabel);
}

module.exports = {
  STRATEGIES, STRATEGY_LABELS, normalizeStrategy,
  COMBO_MAX, COMBO_MAX_MEMBERS, VOTE_MAX_MEMBERS, VOTE_MAX_CHARS,
  comboNameError, normalizeMembers, normalizeCombos,
  memberStatus, comboMembersWithStatus, usableMembers, comboProblems,
  activeComboOf, cfgForMember, comboCandidates, comboInfo, comboSegment,
  normalizeAnswer, voteWinner, voteCostWarning, formatComboList,
  persistCombos, persistActiveCombo, parseMembersArg,
  prepareComboTurn, adoptComboServed, comboFailoverText, comboVoteNote,
  recordComboVoteCost, voteRequestOpts, failoverHandlers, recordTurnCost,
};
