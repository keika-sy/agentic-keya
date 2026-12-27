'use strict';
// Compact riwayat (dipisah dari lib/agent.js, v0.36.0): split/build
// ringkasan, auto-compact sekali per giliran, persen konteks.
const copy = require('./copy');
const resilience = require('./resilience');
const comboLib = require('./combo');
const contextLib = require('./context');
const { resolveContextWindow } = require('./config');
const { redactUrlsInText } = require('./redact');
const { fetchProvider, parseRetryAfterMs, contentTextOf, encodeRequestBody } = require('./agent-transport');
const { fmtId } = require('./cost');
const { readTextCapped } = require('./compat');

// Ambang auto-compact preventif (v0.49.0, audit tahap 2 temuan 6):
// 85% terlalu mepet — satu hasil tool besar bisa melompati window
// sebelum sempat meringkas. 75% memberi ruang napas.
const AUTO_COMPACT_PERCENT = 75;
const AUTO_COMPACT_MAX_ATTEMPTS = 2; // per giliran; boleh ulang, tidak loop
// Cap total transkrip ringkasan (~15k token): dulu cap per pesan
// saja, totalnya bisa melebihi window yang sedang diselamatkan.
const COMPACT_TRANSCRIPT_MAX_CHARS = 60 * 1024;
const COMPACT_MAX_TOKENS = 2048; // ringkasan tidak boleh membengkak
// Timeout PER KANDIDAT (v0.51.0 temuan 20): dulu satu timer 60 dtk
// untuk semua kandidat dan timeout-nya menyamar AbortError/Ctrl+C.
// Sekarang tiap kandidat dapat jatahnya sendiri, timeout disebut
// timeout (bukan dibatalkan user), dan kandidat berikut dicoba.
const COMPACT_TIMEOUT_MS = 60000;

function capTranscript(lines, maxChars = COMPACT_TRANSCRIPT_MAX_CHARS) {
  const joined = lines.join('\n');
  if (joined.length <= maxChars) return joined;
  const marker = `\n…[transkrip ringkasan dipotong di tengah: total ${joined.length} karakter, anggaran ${maxChars}]…\n`;
  const keep = Math.max(0, maxChars - marker.length);
  const headLen = Math.floor(keep * 0.6);
  return joined.slice(0, headLen) + marker + joined.slice(joined.length - (keep - headLen));
}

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

// Susun riwayat baru hasil compact: system + ringkasan berlabel
// + tail utuh, tanpa ack karangan. Helper murni.
function buildCompacted(messages, summary) {
  const split = splitForCompact(messages);
  if (!split) return messages;
  return compactedFromParts(split.system, summary, split.tail);
}
// Susun hasil compact tanpa ack assistant karangan (temuan 46:
// 'Siap, saya lanjutkan…' adalah persona palsu yang tidak pernah
// dikatakan model). Ringkasan = pesan user berlabel jujur; bila
// tail diawali pesan user, ringkasan digabung ke depannya supaya
// tidak ada dua peran user berurutan.
function compactedFromParts(system, summary, tail, label = '/compact') {
  const head = `[Ringkasan sesi sebelumnya — dibuat oleh ${label}]\n` + String(summary).trim();
  const rest = [...(tail || [])];
  if (rest.length && rest[0].role === 'user' && typeof rest[0].content === 'string') {
    rest[0] = { ...rest[0], content: head + '\n\n' + rest[0].content };
    return [...system, ...rest];
  }
  return [...system, { role: 'user', content: head }, ...rest];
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
  'Ringkas percakapan berikut ini dalam bahasa yang sama dengan percakapannya.',
  'Pertahankan: tujuan tugas, fakta penting, path file yang dibuat/diubah beserta isinya secara garis besar, keputusan yang sudah diambil, error penting, dan hal yang belum selesai.',
  'Buang: basa-basi, output tool yang panjang (cukup sebut hasilnya), dan pengulangan.',
  'Tulis sebagai catatan padat beberapa paragraf / poin. Jangan menambah informasi baru.',
].join(' ');

// Minta model aktif meringkas head riwayat (non-streaming). Return teks
// ringkasan; error dilempar (pemanggil membatalkan compact tanpa mengubah
// riwayat).
async function summarizeHistory(cfg, head, { signal = null, onFailover = null, onServed = null, onUsage = null, timeoutMs = COMPACT_TIMEOUT_MS } = {}) {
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
      let s = 'ASSISTANT: ' + cap(textOf(m.content));
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        s += ' [memanggil tool: ' + m.tool_calls.map(c => (c.function && c.function.name) || '?').join(', ') + ']';
      }
      lines.push(s);
    } else if (m.role === 'tool') lines.push('HASIL TOOL: ' + String(m.content || '').slice(0, 500));
  }
  // Failover ringkasan (v0.33.0): gangguan transien provider utama
  // dicoba ke cadangan berikutnya; error permanen berhenti jujur.
  // Combo aktif (v0.62.0): rantai anggota combo menggantikan
  // cadangan, sama seperti request giliran.
  const combo = comboLib.activeComboOf(cfg);
  const candidates = combo
    ? comboLib.comboCandidates(cfg, combo, {
        startIndex: cfg.comboTurn && cfg.comboTurn.name === combo.name
          ? cfg.comboTurn.startIndex || 0 : 0,
        wrap: combo.strategy === 'rotasi',
      })
    : resilience.providerCandidates(cfg);
  if (combo && !candidates.length) {
    const err = new Error(`Combo "${combo.name}" aktif tapi tidak punya anggota yang bisa dipakai — ringkasan tidak dikirim. Perbaiki lewat /combo.`);
    err.code = 'KEYA_COMBO_NO_MEMBER';
    throw err;
  }
  let lastError = null;
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    try {
      const { text, usage, inputChars } = await summarizeOnce(cand, lines, signal, timeoutMs);
      if (typeof onServed === 'function') { try { onServed(cand); } catch {} }
      // Biaya ringkasan tercatat di /cost (temuan 7): usage asli
      // bila provider mengirim, perkiraan char/4 bila tidak.
      if (typeof onUsage === 'function') {
        try {
          onUsage(cand, usage, {
            input: Math.ceil(inputChars / 4),
            output: Math.ceil(String(text || '').length / 4),
          });
        } catch {}
      }
      return text;
    } catch (e) {
      lastError = e;
      const next = candidates[i + 1];
      const eligible = resilience.isFailoverEligible(e) ||
        (e && e.code === 'KEYA_COMPACT_TIMEOUT') ||
        (!!combo && e && e.status === 404);
      if (!next || (signal && signal.aborted) || !eligible) throw e;
      if (typeof onFailover === 'function') {
        try {
          onFailover({
            from: cand.provider || '-', to: next.provider || '-',
            fromModel: cand.model, toModel: next.model,
            status: e.status || null, combo: combo ? combo.name : null,
            reason: e.code === 'KEYA_COMPACT_TIMEOUT' ? 'batas waktu ringkasan per provider'
              : combo && e.status === 404 && !resilience.isFailoverEligible(e)
                ? 'model tidak ditemukan (HTTP 404)' : resilience.failoverReason(e),
          });
        } catch {}
      }
    }
  }
  throw lastError;
}

async function summarizeOnce(cfg, lines, signal, timeoutMs = COMPACT_TIMEOUT_MS) {
    const transcript = capTranscript(lines);
    const ctrl = new AbortController();
    let timedOut = false;
    // Tanpa unref: sama seperti MCP — timer menahan loop selama fetch
    // ringkasan menggantung.
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
    const onOuterAbort = () => ctrl.abort();
    if (signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    const timeoutError = () => {
      const secs = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} detik` : `${timeoutMs} ms`;
      const err = new Error(`ringkasan compact melewati batas waktu ${secs} per provider (model ${cfg.model}) — bukan dibatalkan user; riwayat tidak berubah, coba lagi atau ganti /model`);
      err.name = 'CompactTimeoutError';
      err.code = 'KEYA_COMPACT_TIMEOUT';
      return err;
    };
    try {
    const encoded = encodeRequestBody(cfg, JSON.stringify({
      model: cfg.model,
      stream: false,
      max_tokens: COMPACT_MAX_TOKENS,
      messages: [{ role: 'user', content: COMPACT_PROMPT + '\n\n--- TRANSKRIP ---\n' + transcript }],
    }));
    const res = await fetchProvider(cfg, '/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...encoded.headers, ...(cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {}) },
      body: encoded.body,
    });
    // Body (res.text/res.json) dibaca SEBELUM clearTimeout (audit S1):
    // header tiba bukan berarti selesai — body menggantung harus kena
    // timeout yang sama, bukan hang selamanya.
    if (!res.ok) {
      const errText = (await readTextCapped(res, 4096)).text;
      const err = new Error(copy.providerErrorText(res.status, redactUrlsInText(errText.slice(0, 300)), { model: cfg.model }));
      err.status = res.status;
      err.retryAfterMs = parseRetryAfterMs(
        res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null);
      throw err;
    }
    const capped = await readTextCapped(res, 2 * 1024 * 1024);
    if (capped.truncated) throw new Error('respons ringkasan compact melebihi 2,0 MB — ditolak, riwayat tidak berubah');
    const j = JSON.parse(capped.text);
    const content = j && Array.isArray(j.choices) && j.choices[0] && j.choices[0].message
      ? j.choices[0].message.content : null;
    return {
      text: contentTextOf(content),
      usage: (j && j.usage) || null,
      inputChars: COMPACT_PROMPT.length + transcript.length,
    };
    } catch (e) {
      if (signal && signal.aborted) {
        const err = new Error('Dibatalkan oleh user (Ctrl+C).');
        err.name = 'AbortError';
        throw err;
      }
      if (timedOut) throw timeoutError();
      throw e;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
}
// Auto-compact (temuan 27; v0.49.0 temuan 6): konteks mendekati
// batas window yang diketahui (>=75% estimasi) atau provider
// menolak karena konteks penuh -> riwayat lama diringkas otomatis
// (maks 2x per giliran, boleh ulang bila masih penuh/gagal) lalu
// giliran lanjut. Pemberitahuan MULAI + HASIL dengan angka token
// estimasi — tidak lagi senyap sampai 60 detik. Window tidak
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
async function autoCompactMessages(cfg, messages, { signal, toolDefs, onBeforeCompact, note, reason, onFailover, onServed, onUsage } = {}) {
  if (cfg.autoCompact === false) return false;
  const split = autoCompactSplit(messages);
  if (!split || !split.head.length) return false;
  const before = messages.length;
  const beforeTokens = contextLib.analyzeContext({ messages, toolDefs: toolDefs || null }).total;
  if (typeof note === 'function') {
    note(`auto-compact: konteks ~${fmtId(beforeTokens)} tokens (${reason || 'mendekati batas'}) — meringkas riwayat lama, tunggu sebentar…`);
  }
  const summary = await summarizeHistory(cfg, split.head, { signal, onFailover, onServed, onUsage });
  if (!summary || !summary.trim()) return false;
  let backup = null;
  if (typeof onBeforeCompact === 'function') {
    try { backup = onBeforeCompact(messages); } catch {}
  }
  const compacted = compactedFromParts(split.system, summary, split.tail, 'auto-compact');
  messages.splice(0, messages.length, ...compacted);
  if (typeof note === 'function') {
    const afterTokens = contextLib.analyzeContext({ messages, toolDefs: toolDefs || null }).total;
    note(`auto-compact: konteks dipadatkan ~${fmtId(beforeTokens)} → ~${fmtId(afterTokens)} tokens (${before} → ${messages.length} pesan) — giliran dilanjutkan` +
      (backup ? ` · cadangan riwayat penuh: ${backup}` : ''));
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

module.exports = { autoCompactSplit, autoCompactMessages, contextUsagePercent, splitForCompact, buildCompacted, historyStats, summarizeHistory, AUTO_COMPACT_PERCENT, AUTO_COMPACT_MAX_ATTEMPTS, COMPACT_TRANSCRIPT_MAX_CHARS, COMPACT_MAX_TOKENS, COMPACT_TIMEOUT_MS, capTranscript };
