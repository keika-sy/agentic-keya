'use strict';
// Pruning riwayat KIRIM (v0.54.0, audit temuan 37): dulu seluruh
// riwayat dikirim utuh tiap steps — hasil load_skill 256 KB,
// tempelan 1 MB, dan isi @file 128 KB menetap permanen di tiap
// request sesudahnya. Sekarang salinan yang DIKIRIM ke provider
// memangkas isi lama yang besar jadi cuplikan kepala+ekor berpenanda
// jujur; riwayat session di memori/file TIDAK diubah (isi penuh tetap
// tersimpan, /resume dan ekspor melihat utuh).
//
// Yang TIDAK pernah dipruning:
// - msgs system (instruksi inti + injeksi),
// - msgs user TERAKHIR (tugas berjalan — tempelan/@file giliran ini),
// - batch hasil tool di ekor riwayat (baru done, model belum
//   reading-nya — mis. load_skill yang baru dimuat),
// - msgs kecil (di bawah ambang).
// Hasil tool lama dipertahankan utuh dari yang terbaru sampai
// anggaran total; selebihnya (dan satu hasil >64 KB sendirian)
// jadi cuplikan. Model diberi tahu cara mengambil isi penuh lagi
// (baca ulang file / load_skill force:true) — bukan hilang diam-diam.
const copy = require('./copy');

const TOOL_KEEP_TOTAL_CHARS = 48 * 1024; // hasil tool lama utuh maks total ini
const TOOL_PRUNE_MIN_CHARS = 2048;       // hasil tool di bawah ini selalu utuh
const TOOL_SINGLE_MAX_CHARS = 64 * 1024; // satu hasil lama di atas ini selalu cuplikan
const TEXT_PRUNE_MIN_CHARS = 16 * 1024;  // user/assistant lama di atas ini cuplikan
const ARGS_PRUNE_MIN_CHARS = 8 * 1024;   // argumen tool_call lama di atas ini dipangkas
const LARGE_INPUT_WARN_CHARS = 16 * 1024; // ambang peringatan token tempelan/@file

function excerpt(text, headChars, tailChars, marker) {
  const t = String(text);
  if (t.length <= headChars + tailChars + marker.length) return t;
  return t.slice(0, headChars) + marker + t.slice(t.length - tailChars);
}

function pruneMarker(kind, originalChars) {
  return `\n…[${kind} lama dipruning di riwayat kirim: aslinya ${copy.fmtBytes(originalChars)} (~${copy.fmtInt(Math.ceil(originalChars / 4))} tokens), ditampilkan cuplikan kepala+ekor saja supaya tidak diulang utuh tiap steps. Isi penuh tetap di file session; bila masih dibutuhkan, ambil lagi (read_file / load_skill force:true / minta user tempel ulang bagian pentingnya).]…\n`;
}

// Pangkas string panjang di dalam argumen tool_call lama (mis. isi
// write_file raksasa) sambil menjaga JSON tetap valid: nilai string
// >2 KB diganti cuplikan berpenanda; JSON rusak diganti objek
// penanda. Return string argumen baru, atau null bila tidak perlu.
function pruneToolCallArgs(argsText) {
  const t = String(argsText || '');
  if (t.length <= ARGS_PRUNE_MIN_CHARS) return null;
  let parsed;
  try { parsed = JSON.parse(t); } catch {
    return JSON.stringify({ _pruned: `argumen lama ${copy.fmtBytes(t.length)} dipruning di riwayat kirim — tool sudah dijalankan, isi penuh ada di file session` });
  }
  const cut = (v, depth) => {
    if (typeof v === 'string') {
      return v.length > 2048
        ? v.slice(0, 1024) + `\n…[dipotong di riwayat kirim: aslinya ${copy.fmtBytes(v.length)}; tool sudah dijalankan, isi penuh di file session]…\n` + v.slice(-256)
        : v;
    }
    if (Array.isArray(v) && depth < 4) return v.map(x => cut(x, depth + 1));
    if (v && typeof v === 'object' && depth < 4) {
      const out = {};
      for (const [k, val] of Object.entries(v)) out[k] = cut(val, depth + 1);
      return out;
    }
    return v;
  };
  const out = JSON.stringify(cut(parsed, 0));
  return out.length < t.length ? out : null;
}

// Return { messages, pruned, savedChars }: messages = salinan kirim
// (objek msgs yang tidak berubah dipakai apa adanya; yang dipruning
// adalah objek baru — array asal tidak dimutasi).
function pruneForRequest(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let lastUserIdx = -1;
  list.forEach((m, i) => { if (m && m.role === 'user') lastUserIdx = i; });
  // Batch tool di ekor: hasil yang baru done dan belum dibaca model.
  let tailToolStart = list.length;
  while (tailToolStart > 0 && list[tailToolStart - 1] && list[tailToolStart - 1].role === 'tool') tailToolStart--;
  // Anggaran hasil tool lama: jalan dari terbaru ke terlama.
  const keepTool = new Set();
  let keptToolChars = 0;
  for (let i = tailToolStart - 1; i >= 0; i--) {
    const m = list[i];
    if (!m || m.role !== 'tool' || typeof m.content !== 'string') continue;
    if (m.content.length <= TOOL_PRUNE_MIN_CHARS) { keepTool.add(i); continue; }
    if (m.content.length <= TOOL_SINGLE_MAX_CHARS &&
        keptToolChars + m.content.length <= TOOL_KEEP_TOTAL_CHARS) {
      keepTool.add(i);
      keptToolChars += m.content.length;
    }
  }
  let pruned = 0;
  let savedChars = 0;
  const out = list.map((m, i) => {
    if (!m || typeof m !== 'object' || m.role === 'system') return m;
    let next = m;
    if (m.role === 'tool' && i < tailToolStart && typeof m.content === 'string' &&
        m.content.length > TOOL_PRUNE_MIN_CHARS && !keepTool.has(i)) {
      const text = excerpt(m.content, 1024, 256, pruneMarker('hasil tool', m.content.length));
      if (text.length < m.content.length) {
        next = { ...m, content: text };
        pruned++; savedChars += m.content.length - text.length;
      }
    } else if ((m.role === 'user' || m.role === 'assistant') && i !== lastUserIdx &&
        typeof m.content === 'string' && m.content.length > TEXT_PRUNE_MIN_CHARS) {
      const kind = m.role === 'user' ? 'msgs user (tempelan/@file)' : 'jawaban assistant';
      const text = excerpt(m.content, 4096, 1024, pruneMarker(kind, m.content.length));
      if (text.length < m.content.length) {
        next = { ...next, content: text };
        pruned++; savedChars += m.content.length - text.length;
      }
    }
    if (m.role === 'assistant' && i !== lastUserIdx && Array.isArray(m.tool_calls)) {
      let changed = false;
      const calls = m.tool_calls.map(c => {
        const fn = c && c.function;
        if (!fn || typeof fn.arguments !== 'string') return c;
        const cutArgs = pruneToolCallArgs(fn.arguments);
        if (cutArgs == null) return c;
        changed = true;
        pruned++; savedChars += fn.arguments.length - cutArgs.length;
        return { ...c, function: { ...fn, arguments: cutArgs } };
      });
      if (changed) next = { ...next, tool_calls: calls };
    }
    return next;
  });
  return { messages: out, pruned, savedChars };
}

// Peringatan token untuk tempelan/@file besar (temuan 37): user tahu
// SEBELUM terkirim bahwa isi besar masuk konteks, berapa perkiraan
// tokens-nya, dan bahwa sesudah giliran ini ia dipruning di riwayat
// kirim (bukan diulang utuh selamanya). Return null bila kecil.
function largeInputWarning(chars, label) {
  const n = Math.floor(Number(chars) || 0);
  if (n < LARGE_INPUT_WARN_CHARS) return null;
  return `${label} besar: ${copy.fmtBytes(n)} (~${copy.fmtInt(Math.ceil(n / 4))} tokens) masuk konteks giliran ini. Sesudah giliran ini isinya dipruning jadi cuplikan di riwayat kirim (isi penuh tetap di file session) — /compact bila konteks mulai penuh.`;
}

module.exports = {
  pruneForRequest, pruneToolCallArgs, largeInputWarning,
  TOOL_KEEP_TOTAL_CHARS, TOOL_PRUNE_MIN_CHARS, TOOL_SINGLE_MAX_CHARS,
  TEXT_PRUNE_MIN_CHARS, ARGS_PRUNE_MIN_CHARS, LARGE_INPUT_WARN_CHARS,
};
