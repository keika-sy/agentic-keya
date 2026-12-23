'use strict';
// Compact riwayat (dipisah dari lib/agent.js, v0.36.0): split/build
// ringkasan, auto-compact sekali per giliran, persen konteks.
const copy = require('./copy');
const resilience = require('./resilience');
const contextLib = require('./context');
const { resolveContextWindow } = require('./config');
const { redactUrlsInText } = require('./redact');
const { fetchProvider, parseRetryAfterMs } = require('./agent-transport');

// --- /compact (v0.9.0) ---
// Bagi riwayat jadi { system, head, tail }: tail = maksimal 2 giliran
// terakhir UTUH (dipotong di batas pesan user supaya rantai tool tidak
// yatim), head = sisanya yang akan diringkas. Return null bila riwayat
// masih pendek (<= 2 giliran) — tidak ada yang layak diringkas.
function splitForCompact(messages) {
  const system = messages.filter(m => m.role === 'system');
  const rest = messages.filter(m => m.role !== 'system');
  const userIdx = [];
  rest.forEach((m, i) => { if (m.role === 'user') userIdx.push(i); });
  if (userIdx.length <= 2) return null;
  const cut = userIdx[userIdx.length - 2];
  if (cut <= 0) return null;
  return { system, head: rest.slice(0, cut), tail: rest.slice(cut) };
}

// Susun riwayat baru hasil compact: system + pesan ringkasan + ack singkat
// + tail utuh. Helper murni.
function buildCompacted(messages, summary) {
  const split = splitForCompact(messages);
  if (!split) return messages;
  return [
    ...split.system,
    { role: 'user', content: '[Ringkasan sesi sebelumnya — dibuat oleh /compact]\n' + String(summary).trim() },
    { role: 'assistant', content: 'Siap, saya lanjutkan berdasarkan ringkasan itu.' },
    ...split.tail,
  ];
}

// Estimasi kasar ukuran riwayat: jumlah pesan non-system + token (~char/4).
function historyStats(messages) {
  let chars = 0, count = 0;
  for (const m of messages) {
    if (m.role === 'system') continue;
    count++;
    if (typeof m.content === 'string') chars += m.content.length;
  }
  return { count, tokens: Math.ceil(chars / 4) };
}

const COMPACT_PROMPT = [
  'Ringkas percakapan antara user dan coding agent berikut ini dalam Bahasa Indonesia.',
  'Pertahankan: tujuan tugas, fakta penting, path file yang dibuat/diubah beserta isinya secara garis besar, keputusan yang sudah diambil, error penting, dan hal yang belum selesai.',
  'Buang: basa-basi, output tool yang panjang (cukup sebut hasilnya), dan pengulangan.',
  'Tulis sebagai catatan padat beberapa paragraf / poin. Jangan menambah informasi baru.',
].join(' ');

// Minta model aktif meringkas head riwayat (non-streaming). Return teks
// ringkasan; error dilempar (pemanggil membatalkan compact tanpa mengubah
// riwayat).
async function summarizeHistory(cfg, head, { signal = null, onFailover = null, onServed = null } = {}) {
  const lines = [];
  // Content parts (gambar): hanya teks + penanda yang masuk transkrip
  // ringkasan — base64 tidak dikirim ulang ke provider (temuan 57).
  const textOf = (content) => {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      const texts = content.filter(part => part && part.type === 'text').map(part => part.text);
      const n = content.filter(part => part && part.type === 'image_url').length;
      return texts.join('\n') + (n ? `\n[gambar terlampir: ${n} gambar]` : '');
    }
    return '';
  };
  for (const m of head) {
    // Cap per pesan: transkrip ringkasan sendiri tidak boleh
    // melebihi window yang sedang diselamatkan (temuan 27).
    const cap = (t) => t.length > 4000 ? t.slice(0, 4000) + '…[dipotong]' : t;
    if (m.role === 'user') lines.push('USER: ' + cap(textOf(m.content)));
    else if (m.role === 'assistant') {
      let s = 'KEYA: ' + cap(textOf(m.content));
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        s += ' [memanggil tool: ' + m.tool_calls.map(c => (c.function && c.function.name) || '?').join(', ') + ']';
      }
      lines.push(s);
    } else if (m.role === 'tool') lines.push('HASIL TOOL: ' + String(m.content || '').slice(0, 500));
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  const onOuterAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  // Failover ringkasan (v0.33.0): gangguan transien provider utama
  // dicoba ke cadangan berikutnya; error permanen berhenti jujur.
  const candidates = resilience.providerCandidates(cfg);
  let lastError = null;
  try {
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    try {
      const text = await summarizeOnce(cand, lines, ctrl.signal);
      if (typeof onServed === 'function') { try { onServed(cand); } catch {} }
      return text;
    } catch (e) {
      lastError = e;
      const next = candidates[i + 1];
      if (!next || (signal && signal.aborted) || ctrl.signal.aborted ||
          !resilience.isFailoverEligible(e)) throw e;
      if (typeof onFailover === 'function') {
        try {
          onFailover({
            from: cand.provider || '-', to: next.provider || '-',
            fromModel: cand.model, toModel: next.model,
            status: e.status || null, reason: resilience.failoverReason(e),
          });
        } catch {}
      }
    }
  }
  throw lastError;
  } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onOuterAbort); }
}

async function summarizeOnce(cfg, lines, signal) {
    const res = await fetchProvider(cfg, '/chat/completions', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {}) },
      body: JSON.stringify({
        model: cfg.model,
        stream: false,
        messages: [{ role: 'user', content: COMPACT_PROMPT + '\n\n--- TRANSKRIP ---\n' + lines.join('\n') }],
      }),
    });
    // Body (res.text/res.json) dibaca SEBELUM clearTimeout (audit S1):
    // header tiba bukan berarti selesai — body menggantung harus kena
    // timeout yang sama, bukan hang selamanya.
    if (!res.ok) {
      const err = new Error(copy.providerErrorText(res.status, redactUrlsInText((await res.text()).slice(0, 300)), { model: cfg.model }));
      err.status = res.status;
      err.retryAfterMs = parseRetryAfterMs(
        res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null);
      throw err;
    }
    const j = await res.json();
    const content = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    return typeof content === 'string' ? content : '';
}
// Auto-compact (temuan 27): konteks mendekati batas window yang
// diketahui (>=85% estimasi) atau provider menolak karena konteks
// penuh -> riwayat lama diringkas otomatis SEKALI per giliran lalu
// giliran lanjut; user diberi tahu jujur, tidak loop. Window tidak
// diketahui = persen tidak dikarang, hanya jalur error provider.
// Return true bila riwayat benar-benar diganti ringkasan.
function autoCompactSplit(messages) {
  const split = splitForCompact(messages);
  if (split) return split;
  // Cadangan: <=2 giliran tapi isinya raksasa (mis. hasil tool besar
  // di giliran berjalan). Ringkas semua kecuali giliran user terakhir
  // utuh (rantai tool giliran berjalan tidak yatim).
  const system = messages.filter(m => m && m.role === 'system');
  const rest = messages.filter(m => m && m.role !== 'system');
  let lastUser = -1;
  rest.forEach((m, i) => { if (m.role === 'user') lastUser = i; });
  if (lastUser <= 0) return null;
  return { system, head: rest.slice(0, lastUser), tail: rest.slice(lastUser) };
}
async function autoCompactMessages(cfg, messages, { signal, toolDefs, onBeforeCompact, note, reason, onFailover, onServed } = {}) {
  if (cfg.autoCompact === false) return false;
  const split = autoCompactSplit(messages);
  if (!split || !split.head.length) return false;
  const before = messages.length;
  const summary = await summarizeHistory(cfg, split.head, { signal, onFailover, onServed });
  if (!summary || !summary.trim()) return false;
  let backup = null;
  if (typeof onBeforeCompact === 'function') {
    try { backup = onBeforeCompact(messages); } catch {}
  }
  const compacted = [
    ...split.system,
    { role: 'user', content: '[Ringkasan sesi sebelumnya — dibuat oleh auto-compact]\n' + summary.trim() },
    { role: 'assistant', content: 'Siap, saya lanjutkan berdasarkan ringkasan itu.' },
    ...split.tail,
  ];
  messages.splice(0, messages.length, ...compacted);
  if (typeof note === 'function') {
    note(`auto-compact: ${reason || 'konteks mendekati batas'} — riwayat lama diringkas otomatis (${before} → ${messages.length} pesan) dan giliran dilanjutkan` +
      (backup ? ` · backup riwayat penuh: ${backup}` : ''));
  }
  return true;
}
function contextUsagePercent(cfg, messages, toolDefs) {
  const win = resolveContextWindow(cfg) ||
    (Number(cfg.contextWindow) > 0 ? Math.floor(Number(cfg.contextWindow)) : null);
  if (!win) return null;
  const a = contextLib.analyzeContext({ messages, contextWindow: win, toolDefs: toolDefs || null });
  return a.percent;
}

module.exports = { autoCompactSplit, autoCompactMessages, contextUsagePercent, splitForCompact, buildCompacted, historyStats, summarizeHistory };
