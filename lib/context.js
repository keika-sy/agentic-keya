'use strict';
// Rincian pemakaian konteks (v0.26.0, /context): estimasi tokens per
// kategori dari isi messages saat ini + skema tool yang dikirim tiap
// request (temuan 58: dulu skema tool tidak dihitung sama sekali,
// totalnya meremehkan pemakaian sebenarnya). Estimasi jujur: ~4
// char/token untuk teks (tokenizer tiap model beda, angka ini kasar),
// gambar ~1.000 tokens per gambar (biaya vision tiap provider beda).
// Persen
// terhadap context window hanya ditampilkan bila window diketahui
// (config contextWindow / contextWindows) — tidak dikarang.
const { fmtId } = require('./cost');

const CHARS_PER_TOKEN = 4;
const IMAGE_TOKENS_ESTIMATE = 1000;

function estimateTokens(text) {
  const n = typeof text === 'string' ? text.length : 0;
  return Math.ceil(n / CHARS_PER_TOKEN);
}
function charsToTokens(chars) { return Math.ceil(Math.max(0, chars) / CHARS_PER_TOKEN); }

// systemParts: { rules, skills } = teks blok rules selalu-aktif dan
// indeks skill yang benar-benar dimasukkan ke system prompt (dicatat
// pemanggil saat membangunnya), supaya kategori system/rules/skill
// terpisah jujur. Blok yang tidak ditemukan di system prompt tidak
// dihitung. Rule path-scoped yang sudah disuntikkan ke hasil tool
// dihitung ke kategori rules lewat penanda [rule: nama].
function analyzeContext({ messages = [], contextWindow = null, systemParts = null, toolDefs = null, bebas = false } = {}) {
  const chars = { system: 0, rules: 0, skills: 0, history: 0, tools: 0 };
  let imageCount = 0;
  let imageMarkers = 0;
  let messageCount = 0;
  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role !== 'system') messageCount++;
    if (m.role === 'system') {
      let content = typeof m.content === 'string' ? m.content : '';
      for (const [key, part] of [['rules', systemParts && systemParts.rules], ['skills', systemParts && systemParts.skills]]) {
        if (part && content.includes(part)) {
          chars[key] += part.length;
          content = content.replace(part, '');
        }
      }
      chars.system += content.length;
      continue;
    }
    if (m.role === 'tool') {
      let content = typeof m.content === 'string' ? m.content : '';
      // Blok rule suntikan menempel di akhir hasil tool.
      const idx = content.indexOf('\n\n[rule: ');
      if (idx >= 0) {
        chars.rules += content.length - idx;
        content = content.slice(0, idx);
      }
      chars.tools += content.length;
      continue;
    }
    // user / assistant: riwayat. Content bisa string atau parts.
    if (typeof m.content === 'string') {
      chars.history += m.content.length;
      const markers = m.content.match(/\[gambar: /g);
      if (markers) imageMarkers += markers.length;
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'image_url') imageCount++;
        else if (typeof part.text === 'string') chars.history += part.text.length;
      }
    }
    for (const c of m.tool_calls || []) {
      const fn = (c && c.function) || {};
      chars.history += String(fn.name || '').length + String(fn.arguments || '').length;
    }
  }
  // Skema tool (temuan 58): JSON definisi tool yang benar-benar
  // dikirim ke provider tiap request. toolDefs null = pemanggil tidak
  // menyerahkan daftarnya -> kategori tidak dikarang, formatContext
  // melabeli total sebagai perkiraan bawah.
  const toolSchemaChars = Array.isArray(toolDefs)
    ? toolDefs.reduce((n, t) => { try { return n + JSON.stringify(t).length; } catch { return n; } }, 0)
    : null;
  const categories = [
    { key: 'system', label: 'system prompt', tokens: charsToTokens(chars.system) },
    { key: 'rules', label: 'rules', tokens: charsToTokens(chars.rules) },
    { key: 'skills', label: 'indeks skill', tokens: charsToTokens(chars.skills) },
    { key: 'history', label: 'riwayat (user+assistant)', tokens: charsToTokens(chars.history) },
    { key: 'tools', label: 'hasil tool', tokens: charsToTokens(chars.tools) },
    ...(toolSchemaChars != null
      ? [{ key: 'toolSchema', label: `skema tool (${fmtId(toolDefs.length)})`, tokens: charsToTokens(toolSchemaChars) }]
      : []),
    { key: 'images', label: `gambar (${imageCount})`, tokens: imageCount * IMAGE_TOKENS_ESTIMATE },
  ];
  const total = categories.reduce((s, c) => s + c.tokens, 0);
  const win = Number(contextWindow) > 0 ? Math.floor(Number(contextWindow)) : null;
  const percent = win ? (total / win) * 100 : null;
  return {
    categories, total, contextWindow: win, percent, messageCount,
    toolSchemaCounted: toolSchemaChars != null,
    bebas: !!bebas,
    // Mode bebas: ukuran system prompt normal yang TIDAK dikirim
    // (dihitung lokal pemanggil) untuk perbandingan jujur.
    normalSystemTokens: bebas && systemParts && Number(systemParts.normalChars) > 0
      ? charsToTokens(systemParts.normalChars) : null,
    images: { count: imageCount, markers: imageMarkers },
    warning: percent == null ? null : percent >= 60 ? 60 : percent >= 40 ? 40 : null,
  };
}

function pctText(p) {
  return (Math.round(p * 10) / 10).toString().replace('.', ',') + '%';
}

function formatContext(analysis, { model, provider } = {}) {
  const a = analysis;
  const lines = [];
  lines.push(`Konteks sesi ini${model ? ` — ${model}` : ''}${provider ? ` · ${provider}` : ''} · ${fmtId(a.messageCount)} pesan`);
  if (a.bebas) {
    const sys = a.categories.find(c => c.key === 'system');
    lines.push(`Mode bebas aktif: system prompt Keya satu baris netral (~${fmtId(sys ? sys.tokens : 0)} tokens), tanpa injeksi instruksi/skill/rules/todo/ringkasan — perilaku agent dari prompt bawaan model.`);
    if (a.normalSystemTokens != null) {
      lines.push(`  Bandingkan mode normal: system + injeksi ~${fmtId(a.normalSystemTokens)} tokens per request (tidak dikirim di mode bebas).`);
    }
  }
  lines.push('Estimasi tokens (~4 karakter/token; gambar ~1.000 tokens/gambar) — angka kasar, tokenizer tiap model berbeda:');
  // Dua baris per kategori: tabel padEnd jebol di lebar HP saat
  // di-wrap (padding kolaps, persen yatim) — audit tampilan v0.38.0.
  for (const c of a.categories) {
    const share = a.total > 0 ? pctText((c.tokens / a.total) * 100) : '0%';
    lines.push(`  ${c.label}`);
    lines.push(`    ~${fmtId(c.tokens)} tokens (${share})`);
  }
  if (a.contextWindow) {
    const filled = Math.max(0, Math.min(20, Math.round((a.percent / 100) * 20)));
    const bar = '█'.repeat(filled) + '░'.repeat(20 - filled);
    lines.push(`  TOTAL ~${fmtId(a.total)} / ${fmtId(a.contextWindow)} tokens (${pctText(a.percent)} jendela konteks)`);
    lines.push(`  [${bar}]`);
    if (a.warning === 60) {
      lines.push('  ⚠ Konteks sudah ≥60% jendela konteks — pertimbangkan /compact supaya tidak mentok di tengah tugas.');
    } else if (a.warning === 40) {
      lines.push('  ⚠ Konteks sudah ≥40% jendela konteks — mulai besar; /compact bisa meringkas riwayat bila perlu.');
    }
  } else {
    lines.push(`  TOTAL ~${fmtId(a.total)} tokens`);
    lines.push('  Jendela konteks (context window) model ini tidak diketahui — persen tidak ditampilkan. Isi "contextWindow" (atau "contextWindows" per model) di provider config.json untuk melihat persen + peringatan 40%/60%.');
  }
  if (!a.toolSchemaCounted) {
    lines.push('  (skema tool tidak ikut dihitung di total ini — total adalah perkiraan bawah; pemakaian request sebenarnya lebih besar.)');
  } else {
    lines.push('  (skema tool bawaan ikut dihitung; skema tool MCP yang belum start tidak — total tetap perkiraan.)');
  }
  if (a.images.markers > 0 && a.images.count === 0) {
    lines.push(`  (${fmtId(a.images.markers)} gambar terkirim sebelumnya hanya tinggal penanda teks di konteks — base64 tidak tersimpan.)`);
  }
  return lines.join('\n');
}

module.exports = { analyzeContext, formatContext, estimateTokens, CHARS_PER_TOKEN, IMAGE_TOKENS_ESTIMATE };
