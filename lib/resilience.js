'use strict';
// Ketahanan jaringan (v0.33.0): failover provider otomatis, antre
// prompt offline, lanjut giliran terputus tanpa mengulang tool, dan
// budget token session. Modul ini murni logika + file antre; orkestrasi
// giliran tetap di lib/agent.js, tampilan antre di REPL.
const fs = require('fs');
const path = require('path');
const { AbortController, fetch, randomUUID } = require('./compat');
const {
  KEYA_DIR, isPlaceholderProvider, normalizeFallbackProviders,
  normalizeTokenBudget, normalizeProviderParams, resolveContextWindow,
} = require('./config');
const copy = require('./copy');
const providerStatus = require('./provider-status');
const { sanitizeTerminalText } = require('./frontmatter');

const hasOwn = (obj, key) => !!obj && Object.prototype.hasOwnProperty.call(obj, key);

// --- Klasifikasi error ----------------------------------------------------
// Error jaringan: fetch failed sebelum respons HTTP (DNS/putus/refused).
// fetchProvider menandainya transient + causeCode; status HTTP tidak ada.
const NETWORK_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED',
  'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);
function isNetworkError(e) {
  if (!e || e.name === 'AbortError') return false;
  if (typeof e.status === 'number') return false;
  if (e.causeCode && NETWORK_CODES.has(e.causeCode)) return true;
  return !!e.transient;
}
// Layak failover: gangguan transien yang sama dengan retry (408/425/
// 429/5xx/jaringan) + batas token pertama (v0.43.0: provider belum
// mengirim teks/tool apa pun, jadi request yang sama aman dicoba ke
// cadangan — belum ada efek yang bisa dobel). Error permanen
// (400/401/403/404 model tidak ada, konteks penuh, timeout
// diam/stream, respons kebesaran) TIDAK failover — itu jujur
// stopped / ditangani jalur lain (auto-compact). Di REPL interactive
// user ditanya dulu khusus batas token pertama (agent menahan
// failover hanya untuk itu, v0.48.0); error transien lain failover
// di semua mode.
function isFailoverEligible(e) {
  if (!e || e.name === 'AbortError') return false;
  if (e.name === 'FirstTokenTimeoutError') return true;
  if (e.name === 'IdleTimeoutError' || e.name === 'StreamTimeoutError' ||
      e.name === 'StreamTooLargeError' || e.name === 'VisionRejectError') return false;
  if (typeof e.status === 'number') {
    return e.status === 408 || e.status === 425 || e.status === 429 || e.status >= 500;
  }
  return isNetworkError(e);
}
function failoverReason(e) {
  if (e && e.name === 'FirstTokenTimeoutError') return 'belum ada teks/tool pertama sampai batas waktu';
  if (e && typeof e.status === 'number') return 'HTTP ' + e.status;
  return 'jaringan putus/failed';
}

// --- Failover provider ------------------------------------------------------
// Nama cadangan yang benar-benar bisa dipakai, sesuai urutan config:
// ada di providers, bukan placeholder contoh, bukan provider yang
// sedang melayani, punya baseURL + model.
function fallbackNames(cfg) {
  const providers = (cfg && cfg.providers) || {};
  return normalizeFallbackProviders(cfg && cfg.fallbackProviders).filter(name => {
    if (name === (cfg && cfg.provider)) return false;
    if (!hasOwn(providers, name)) return false;
    const p = providers[name];
    if (!p || isPlaceholderProvider(name, p)) return false;
    return !!(p.baseURL && p.model);
  });
}
// Cadangan yang terkonfigurasi tapi tidak bisa dipakai (untuk /doctor
// dan /fallback): nama tak dikenal / sama dengan active / belum lengkap.
function fallbackProblems(cfg) {
  const providers = (cfg && cfg.providers) || {};
  const problems = [];
  for (const name of normalizeFallbackProviders(cfg && cfg.fallbackProviders)) {
    if (name === (cfg && cfg.provider)) problems.push(`"${name}" adalah provider active — dilewati sebagai cadangan`);
    else if (!hasOwn(providers, name)) problems.push(`"${name}" tidak ada di daftar provider — dilewati`);
    else if (isPlaceholderProvider(name, providers[name])) problems.push(`"${name}" masih provider contoh — dilewati`);
    else if (!providers[name].baseURL || !providers[name].model) problems.push(`"${name}" belum lengkap (baseURL/model kosong) — dilewati`);
  }
  return problems;
}
// cfg turunan untuk fallback provider: baseURL/apiKey/model/parameter
// MILIK provider itu sendiri. Kunci provider utama (termasuk dari env
// KEYA_API_KEY) tidak pernah dikirim ke alamat cadangan. activeProvider
// sengaja TIDAK diubah: failover hanya untuk giliran berjalan, config
// provider active tetap pilihan user.
function cfgForProvider(cfg, name) {
  const p = (cfg.providers || {})[name] || {};
  const out = {
    ...cfg,
    provider: name,
    baseURL: String(p.baseURL || '').replace(/\/+$/, ''),
    apiKey: p.apiKey || '',
    model: p.model,
    params: normalizeProviderParams(p),
    providerConfigured: true,
    baseURLWarning: null,
  };
  out.contextWindow = resolveContextWindow(out);
  return out;
}
// Urutan percobaan satu request: provider yang sedang melayani dulu,
// lalu cadangan berurutan.
function providerCandidates(cfg) {
  return [cfg, ...fallbackNames(cfg).map(name => cfgForProvider(cfg, name))];
}

// --- Budget token session ------------------------------------------------------
const BUDGET_WARN_PERCENT = 80;
function budgetStatus(used, budget) {
  const b = normalizeTokenBudget(budget);
  if (!b) return null;
  const u = Math.max(0, Math.floor(Number(used) || 0));
  const percent = Math.floor((u / b) * 100);
  return {
    budget: b, used: u, remaining: Math.max(0, b - u), percent,
    level: u >= b ? 'habis' : percent >= BUDGET_WARN_PERCENT ? 'peringatan' : 'aman',
  };
}
function formatBudgetLine(used, budget) {
  const s = budgetStatus(used, budget);
  if (!s) return null;
  return `budget session: terpakai ${copy.fmtInt(s.used)} dari ${copy.fmtInt(s.budget)} tokens (${s.percent}%) · sisa ${copy.fmtInt(s.remaining)}`;
}

// Penjaga budget per giliran: >=80% peringatan sekali per session +
// kompresi agresif sekali per giliran (callback pemanggil); habis =
// tanya (callback ask) atau lempar BudgetExceededError — tidak
// pernah diam-diam lanjut boros. Mati bila tokenBudget tidak diatur.
function createBudgetGuard({ stats, tokenBudget, note, askContinue, compactAggressive, isAborted } = {}) {
  let override = false;
  let compactTried = false;
  return {
    get overridden() { return override; },
    async check() {
      // Total + reservasi in-flight (v0.49.0 temuan 7): lane paralel
      // tidak lagi lolos cek budget yang sama secara bersamaan.
      const usedNow = stats ? (Math.max(0, Math.floor(Number(stats.total) || 0)) +
        Math.max(0, Math.floor(Number(stats.reserved) || 0))) : 0;
      const st = budgetStatus(usedNow, tokenBudget);
      if (!st || override) return;
      if (st.level === 'habis') {
        const line = formatBudgetLine(usedNow, tokenBudget);
        let lanjut = false;
        if (askContinue && !(isAborted && isAborted())) {
          try { lanjut = !!(await askContinue(st)); } catch { lanjut = false; }
        }
        if (lanjut) {
          override = true;
          if (note) note(`budget tokens session sudah habis (${line}) — lanjut melewati budget atas izinmu untuk giliran ini saja; naikkan permanen lewat /budget <angka>`);
          return;
        }
        const err = new Error(
          `Budget tokens session habis (${line}) — giliran dihentikan sebelum request berikutnya, tidak lanjut diam-diam. ` +
          'Hasil tool yang sudah jalan tercatat di riwayat. Naikkan lewat /budget <angka>, matikan lewat /budget off, atau /clear untuk session baru.');
        err.name = 'BudgetExceededError';
        err.code = 'KEYA_BUDGET_EXCEEDED';
        throw err;
      }
      if (st.level === 'peringatan') {
        if (stats && !stats._budgetWarned) {
          stats._budgetWarned = true;
          if (note) note(`peringatan budget: ${formatBudgetLine(usedNow, tokenBudget)} — mendekati batas, riwayat diringkas agresif supaya hemat`);
        }
        if (!compactTried && compactAggressive && !(isAborted && isAborted())) {
          compactTried = true;
          await compactAggressive();
        }
      }
    },
  };
}

// --- Antre prompt offline ---------------------------------------------------
// Persisten di ~/.keya/queue.json (0600, tulis atomik): prompt yang
// failed terkirim karena jaringan tidak hilang saat proses mati.
// Isi prompt adalah data pribadi user — file tidak pernah dikirim ke
// mana pun selain provider saat prompt akhirnya dijalankan. Item
// menyimpan cwd asal: prompt dari folder lain not run
// otomatis di folder yang salah (lihat REPL).
const QUEUE_MAX_ITEMS = 20;
const QUEUE_MAX_CHARS = 100000;
function defaultQueueFile() { return path.join(KEYA_DIR, 'queue.json'); }
function loadQueue(file) {
  let txt;
  try { txt = fs.readFileSync(file, 'utf8'); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { items: [], error: null };
    return { items: [], error: 'file antre failed dibaca: ' + copy.humanError(e) };
  }
  try {
    const j = JSON.parse(txt);
    const items = (j && Array.isArray(j.items) ? j.items : [])
      .filter(i => i && typeof i.text === 'string' && i.text)
      .map(i => ({
        id: String(i.id || ''), text: i.text,
        cwd: typeof i.cwd === 'string' ? i.cwd : '',
        queuedAt: typeof i.queuedAt === 'string' ? i.queuedAt : '',
      }));
    return { items, error: null };
  } catch (e) {
    // Rusak = jujur dilaporkan pemanggil; file tidak ditimpa diam-diam
    // oleh load (enqueue berikutnya yang akan writing ulang).
    return { items: [], error: 'file antre rusak (' + copy.humanError(e) + ') — isinya tidak bisa dibaca' };
  }
}
// File antre rusak tidak ditimpa diam-diam (temuan 44): salinan
// rusaknya dicadangkan ke <file>.rusak-<ts> sebelum penulisan
// berikut, supaya prompt lama masih bisa diselamatkan manual.
function backupCorruptQueue(file) {
  const { error } = loadQueue(file);
  if (!error) return null;
  const dest = file + '.rusak-' + new Date().toISOString().replace(/[:.]/g, '-');
  try { fs.copyFileSync(file, dest); return dest; } catch { return null; }
}
function saveQueue(file, items) {
  backupCorruptQueue(file);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = file + `.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, items }, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch {}
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}
function enqueuePrompt(file, { text, cwd } = {}) {
  const clean = String(text || '');
  if (!clean.trim()) throw new Error('prompt kosong tidak diantre');
  if (clean.length > QUEUE_MAX_CHARS) {
    throw new Error(`prompt terlalu panjang untuk antre (${copy.fmtInt(clean.length)} karakter, maks ${copy.fmtInt(QUEUE_MAX_CHARS)})`);
  }
  const { items } = loadQueue(file);
  if (items.length >= QUEUE_MAX_ITEMS) {
    throw new Error(`antre penuh (${QUEUE_MAX_ITEMS} prompt) — batalkan sebagian lewat /queue cancel`);
  }
  const item = {
    id: randomUUID().slice(0, 8), text: clean,
    cwd: cwd || '', queuedAt: new Date().toISOString(),
  };
  items.push(item);
  saveQueue(file, items);
  return item;
}
// selector: nomor urut 1-based, id (atau awalan id), atau 'semua'.
// Return item yang terdelete. Id persis menang atas tafsir nomor:
// id antre 8 hex bisa kebetulan semua angka (mis. "12345678") dan
// picker /queue membatalkan lewat id itu — ditafsir nomor urut,
// itemnya tidak pernah ketemu (v0.61.0).
function removeQueued(file, selector) {
  const { items } = loadQueue(file);
  const sel = String(selector || '').trim().toLowerCase();
  let removed = [];
  let kept = items;
  if (sel === 'semua' || sel === 'all') {
    removed = items; kept = [];
  } else if (sel && items.some(i => i.id.toLowerCase() === sel)) {
    removed = items.filter(i => i.id.toLowerCase() === sel);
    kept = items.filter(i => !removed.includes(i));
  } else if (/^\d+$/.test(sel)) {
    const idx = parseInt(sel, 10) - 1;
    if (items[idx]) { removed = [items[idx]]; kept = items.filter((_, i) => i !== idx); }
  } else if (sel) {
    removed = items.filter(i => i.id.toLowerCase().startsWith(sel));
    kept = items.filter(i => !removed.includes(i));
  }
  if (removed.length) saveQueue(file, kept);
  return removed;
}
function formatQueue(items, cwd) {
  if (!items.length) return '[queue] tidak ada prompt antre — antre kosong.';
  const lines = [`[queue] ${copy.fmtInt(items.length)} prompt antre (terkirim otomatis saat koneksi balik):`];
  items.forEach((item, i) => {
    const first = sanitizeTerminalText(item.text).replace(/\s+/g, ' ').trim().slice(0, 70);
    const otherCwd = cwd && item.cwd && item.cwd !== cwd ? ` · folder asal ${sanitizeTerminalText(item.cwd)} (tidak dikirim otomatis dari folder ini)` : '';
    lines.push(`  ${i + 1}. [${item.id}] ${first}${item.text.length > 70 ? '…' : ''}${otherCwd}`);
  });
  lines.push('Cancel: /queue cancel <nomor|id|semua> · coba kirim sekarang: /queue kirim');
  return lines.join('\n');
}

// --- Probe koneksi ----------------------------------------------------------
// Probe ringan: GET {baseURL}/models dengan timeout pendek. Respons
// HTTP apa pun (termasuk 401) membuktikan jaringan hidup; failed
// jaringan/timeout = masih offline. Body tidak dibaca.
async function probeOnline(cfg, { fetchImpl, timeoutMs = 5000, signal = null } = {}) {
  const base = String((cfg && cfg.baseURL) || '').replace(/\/+$/, '');
  if (!base) return false;
  const doFetch = fetchImpl || fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (timer.unref) timer.unref();
  const onOuterAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) { clearTimeout(timer); return false; }
    signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const startedAt = Date.now();
  try {
    const res = await doFetch(base + '/models', {
      method: 'GET', signal: ctrl.signal,
      headers: cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {},
    });
    // Probe antre sekalian bukti titik status header: HTTP apa pun
    // = jaringan hidup untuk antre, tapi 401 tetap titik merah.
    providerStatus.recordHttp(providerStatus.keyFor(cfg), res && res.status, {
      latencyMs: Date.now() - startedAt, source: 'probe', slowMs: providerStatus.PROBE_SLOW_MS,
    });
    if (res && res.body && typeof res.body.cancel === 'function') {
      try { await res.body.cancel(); } catch {}
    }
    return true;
  } catch {
    if (!(signal && signal.aborted)) {
      providerStatus.recordFailure(providerStatus.keyFor(cfg),
        new Error('probe failed'), { source: 'probe', latencyMs: Date.now() - startedAt });
    }
    return false;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onOuterAbort);
  }
}
function abortableWait(ms, signal) {
  return new Promise(resolve => {
    if (signal && signal.aborted) return resolve(false);
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    // Timer antre tidak boleh menahan proses quit (REPL yang
    // menahan event loop lewat readline, bukan probe ini).
    if (timer.unref) timer.unref();
    const onAbort = () => { clearTimeout(timer); resolve(false); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}
// Tunggu sampai probe berhasil: coba langsung, lalu backoff berlipat
// terbatas (hemat baterai/kuota — bukan polling rapat). Return false
// bila dibatalkan signal.
async function waitForOnline({ probe, signal = null, baseMs = 5000, maxMs = 60000, sleep = null, onWait = null } = {}) {
  const wait = sleep || ((ms) => abortableWait(ms, signal));
  let delay = Math.max(0, baseMs);
  for (let attempt = 1; ; attempt++) {
    if (signal && signal.aborted) return false;
    let online = false;
    try { online = !!(await probe()); } catch { online = false; }
    if (online) return true;
    if (signal && signal.aborted) return false;
    if (typeof onWait === 'function') {
      try { onWait({ attempt, delayMs: delay }); } catch {}
    }
    const slept = await wait(delay);
    if (slept === false) return false;
    delay = Math.min(maxMs, Math.max(1, delay * 2));
  }
}

// --- Lanjut giliran terputus ------------------------------------------------
// Keadaan ekor riwayat:
//  complete       jawaban assistant terakhir utuh, tidak ada yang pending
//  awaiting-model prompt/hasil tool sudah tercatat, model belum answering
//                 -> aman dilanjutkan: request berikutnya saja, tool
//                 yang hasilnya tercatat TIDAK dieksekusi ulang
//  unknown-tools  ada tool_call tanpa hasil (proses mati/jaringan putus
//                 di tengah eksekusi): statusnya tidak diketahui —
//                 tidak boleh ditebak sudah/belum jalan
function analyzePendingTurn(messages) {
  const msgs = (messages || []).filter(m => m && m.role !== 'system');
  if (!msgs.length) return { state: 'complete', pending: [] };
  const answered = new Set();
  for (const m of msgs) if (m.role === 'tool' && m.tool_call_id) answered.add(m.tool_call_id);
  const pending = [];
  for (const m of msgs) {
    if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
    for (const c of m.tool_calls) {
      if (c && c.id && !answered.has(c.id)) {
        pending.push({ id: c.id, name: (c.function && c.function.name) || '?' });
      }
    }
  }
  if (pending.length) return { state: 'unknown-tools', pending };
  const last = msgs[msgs.length - 1];
  if (last.role === 'user' || last.role === 'tool') return { state: 'awaiting-model', pending: [] };
  return { state: 'complete', pending: [] };
}
// Tandai tool berstatus tidak diketahui dengan hasil jujur supaya
// riwayat berpasangan dan model tahu harus memeriksa keadaan nyata
// dulu — bukan mengarang hasil, bukan running ulang diam-diam.
function markUnknownTools(messages, pending) {
  for (const p of pending || []) {
    messages.push({
      role: 'tool', tool_call_id: p.id,
      content: `Status tool ${p.name} tidak diketahui: giliran terputus sebelum hasilnya tercatat, jadi tool ini mungkin sudah jalan, mungkin belum. ` +
        'Tool tidak dieksekusi ulang otomatis. Periksa keadaan nyata dulu (mis. baca file / git status) sebelum memutuskan mengulang atau melanjutkan.',
    });
  }
  return messages;
}

module.exports = {
  isNetworkError, isFailoverEligible, failoverReason,
  fallbackNames, fallbackProblems, cfgForProvider, providerCandidates,
  BUDGET_WARN_PERCENT, budgetStatus, formatBudgetLine, createBudgetGuard,
  QUEUE_MAX_ITEMS, QUEUE_MAX_CHARS, defaultQueueFile,
  loadQueue, saveQueue, enqueuePrompt, removeQueued, formatQueue, backupCorruptQueue,
  probeOnline, waitForOnline,
  analyzePendingTurn, markUnknownTools,
};
