'use strict';
// Rincian pemakaian konteks (v0.26.0, /context): estimasi tokens per
// kategori dari isi messages saat ini + skema tool yang dikirim tiap
// request (temuan 58: dulu skema tool tidak dihitung sama sekali,
// totalnya meremehkan pemakaian sebenarnya). Estimasi jujur: ~4
// char/token untuk teks (tokenizer tiap model beda, angka ini kasar),
// gambar ~1.000 tokens per gambar (biaya vision tiap provider beda).
// Persen terhadap context window hanya ditampilkan bila window
// diketahui (config contextWindow / contextWindows) — tidak dikarang.
//
// v0.54.0 (temuan 38): dulu /context meremehkan — skema tool MCP yang
// SEDANG AKTIF dan instruksi swarm per-request tidak dihitung,
// kategori tercampur (indeks agent/instruksi project/todo menempel di
// "system prompt", argumen tool_call menempel di "riwayat"), dan
// regex penanda gambar hanya cocok "[gambar: " padahal penanda yang
// benar-benar ditinggalkan di riwayat adalah "[gambar terlampir: N
// gambar …]". Sekarang semua kategori terpisah jujur, dan total
// adalah estimasi request BERIKUTNYA: riwayat lama yang besar sudah
// dipruning di salinan kirim (temuan 37) — hematnya disebut, isi
// penuh tetap di file session.
const { fmtId } = require('./cost');
const { pruneForRequest } = require('./request-history');

const CHARS_PER_TOKEN = 4;
const IMAGE_TOKENS_ESTIMATE = 1000;

function estimateTokens(text) {
  const n = typeof text === 'string' ? text.length : 0;
  return Math.ceil(n / CHARS_PER_TOKEN);
}
function charsToTokens(chars) { return Math.ceil(Math.max(0, chars) / CHARS_PER_TOKEN); }

// Penanda gambar yang ditinggalkan di riwayat teks: "[gambar: nama ·
// ukuran]" (tampilan lampiran) dan "[gambar terlampir: N gambar …]"
// (stripImageParts/compact). Keduanya dihitung jumlah gambarnya.
function countImageMarkers(text) {
  let n = 0;
  const attached = String(text).match(/\[(?:attached images|gambar terlampir): (\d+) (?:images?|gambar)/g) || [];
  for (const m of attached) n += parseInt(m.replace(/\D+/g, ''), 10) || 0;
  const named = String(text).match(/\[(?:image|gambar): /g) || [];
  return n + named.length;
}

// systemParts: { rules, skills, agents, instructions, extra } = teks
// blok yang benar-benar dimasukkan ke system prompt (dicatat
// pemanggil saat membangunnya), supaya tiap kategori terpisah jujur.
// Blok yang tidak ditemukan di system prompt tidak dihitung. Rule
// path-scoped yang sudah disuntikkan ke hasil tool dihitung ke
// kategori rules lewat penanda [rule: nama].
// toolDefs = skema tool bawaan; mcpToolDefs = skema tool MCP yang
// servernya sedang jalan (null = tidak diketahui/tidak diserahkan,
// dilabeli perkiraan bawah); swarmText = instruksi koordinator swarm
// yang disuntikkan per request (tidak masuk riwayat).
function analyzeContext({ messages = [], contextWindow = null, systemParts = null,
  toolDefs = null, mcpToolDefs = null, swarmText = '' } = {}) {
  const chars = { system: 0, rules: 0, skills: 0, agents: 0, instructions: 0,
    extra: 0, swarm: 0, history: 0, toolArgs: 0, tools: 0 };
  let imageCount = 0;
  let imageMarkers = 0;
  let messageCount = 0;
  // Total = estimasi request berikutnya: salinan kirim yang sudah
  // dipruning (temuan 37), bukan riwayat mentah di file session.
  const prunedInfo = pruneForRequest(messages || []);
  for (const m of prunedInfo.messages) {
    if (!m || typeof m !== 'object') continue;
    if (m.role !== 'system') messageCount++;
    if (m.role === 'system') {
      let content = typeof m.content === 'string' ? m.content : '';
      for (const key of ['rules', 'skills', 'agents', 'instructions', 'extra']) {
        const part = systemParts && systemParts[key];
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
      imageMarkers += countImageMarkers(m.content);
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'image_url') imageCount++;
        else if (typeof part.text === 'string') {
          chars.history += part.text.length;
          imageMarkers += countImageMarkers(part.text);
        }
      }
    }
    for (const c of m.tool_calls || []) {
      const fn = (c && c.function) || {};
      chars.toolArgs += String(fn.name || '').length + String(fn.arguments || '').length;
    }
  }
  chars.swarm = typeof swarmText === 'string' ? swarmText.length : 0;
  // Skema tool: JSON definisi yang benar-benar dikirim tiap request,
  // bawaan dan MCP active TERPISAH. null = pemanggil tidak
  // menyerahkan daftarnya -> kategori tidak dikarang, formatContext
  // melabeli total sebagai perkiraan bawah.
  const schemaChars = (defs) => Array.isArray(defs)
    ? defs.reduce((n, t) => { try { return n + JSON.stringify(t).length; } catch { return n; } }, 0)
    : null;
  const toolSchemaChars = schemaChars(toolDefs);
  const mcpSchemaChars = schemaChars(mcpToolDefs);
  const categories = [
    { key: 'system', label: 'core system prompt', tokens: charsToTokens(chars.system) },
    { key: 'rules', label: 'rules', tokens: charsToTokens(chars.rules) },
    { key: 'skills', label: 'skill index', tokens: charsToTokens(chars.skills) },
    { key: 'agents', label: 'agent index', tokens: charsToTokens(chars.agents) },
    { key: 'instructions', label: 'project instructions', tokens: charsToTokens(chars.instructions) },
    { key: 'extra', label: 'todo/session summary', tokens: charsToTokens(chars.extra) },
    ...(chars.swarm > 0
      ? [{ key: 'swarm', label: 'swarm instructions (per request)', tokens: charsToTokens(chars.swarm) }]
      : []),
    { key: 'history', label: 'history (user+assistant)', tokens: charsToTokens(chars.history) },
    { key: 'toolArgs', label: 'tool_call arguments', tokens: charsToTokens(chars.toolArgs) },
    { key: 'tools', label: 'tool results', tokens: charsToTokens(chars.tools) },
    ...(toolSchemaChars != null
      ? [{ key: 'toolSchema', label: `tool schema (${fmtId(toolDefs.length)})`, tokens: charsToTokens(toolSchemaChars) }]
      : []),
    ...(mcpSchemaChars != null
      ? [{ key: 'mcpToolSchema', label: `active MCP tool schema (${fmtId(mcpToolDefs.length)})`, tokens: charsToTokens(mcpSchemaChars) }]
      : []),
    { key: 'images', label: `image (${imageCount})`, tokens: imageCount * IMAGE_TOKENS_ESTIMATE },
  ];
  const total = categories.reduce((s, c) => s + c.tokens, 0);
  const win = Number(contextWindow) > 0 ? Math.floor(Number(contextWindow)) : null;
  const percent = win ? (total / win) * 100 : null;
  return {
    categories, total, contextWindow: win, percent, messageCount,
    toolSchemaCounted: toolSchemaChars != null,
    mcpToolSchemaCounted: mcpSchemaChars != null,
    swarmCounted: chars.swarm > 0,
    pruned: { count: prunedInfo.pruned, savedChars: prunedInfo.savedChars,
      savedTokens: charsToTokens(prunedInfo.savedChars) },
    truncated: (systemParts && Array.isArray(systemParts.truncated)) ? systemParts.truncated : [],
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
  lines.push(`Context this session${model ? ` — ${model}` : ''}${provider ? ` · ${provider}` : ''} · ${fmtId(a.messageCount)} msgs`);
  lines.push('Estimated next request tokens (~4 chars/token; image ~1,000 tokens/image) — rough number, each model tokenizer differs:');
  // Dua lines per kategori: tabel padEnd jebol di lebar HP saat
  // di-wrap (padding kolaps, persen yatim) — audit tampilan v0.38.0.
  for (const c of a.categories) {
    const share = a.total > 0 ? pctText((c.tokens / a.total) * 100) : '0%';
    lines.push(`  ${c.label}`);
    lines.push(`    ~${fmtId(c.tokens)} tokens (${share})`);
  }
  if (a.contextWindow) {
    const filled = Math.max(0, Math.min(20, Math.round((a.percent / 100) * 20)));
    const bar = '█'.repeat(filled) + '░'.repeat(20 - filled);
    lines.push(`  TOTAL ~${fmtId(a.total)} / ${fmtId(a.contextWindow)} tokens (${pctText(a.percent)} context window)`);
    lines.push(`  [${bar}]`);
    if (a.warning === 60) {
      lines.push('  ⚠ Context ≥60% of window — consider /compact so it does not stall mid-task.');
    } else if (a.warning === 40) {
      lines.push('  ⚠ Context ≥40% of window — getting large; /compact can summarize history if needed.');
    }
  } else {
    lines.push(`  TOTAL ~${fmtId(a.total)} tokens`);
    lines.push('  Context window of this model unknown — no percent shown. Set "contextWindow" (or per-model "contextWindows") in provider config.json for percent + 40%/60% warnings.');
  }
  if (a.truncated && a.truncated.length) {
    lines.push(`  (system prompt injection cut by total budget: ${a.truncated.join(', ')} — rest not loaded, not silently lost.)`);
  }
  if (a.pruned && a.pruned.count > 0) {
    lines.push(`  (${fmtId(a.pruned.count)} large old content pruned to snippets in sent history — saves ~${fmtId(a.pruned.savedTokens)} tokens per request; full content stays in session file.)`);
  }
  if (!a.toolSchemaCounted) {
    lines.push('  (tool schemas not counted here — total is a lower estimate; real request usage is larger.)');
  } else if (!a.mcpToolSchemaCounted) {
    lines.push('  (builtin tool schemas counted; active MCP tool schemas not passed to /context — total stays a lower estimate while MCP servers run.)');
  } else {
    lines.push('  (builtin + running MCP tool schemas counted; MCP servers not started send no schema.)');
  }
  if (a.images.markers > 0 && a.images.count === 0) {
    lines.push(`  (${fmtId(a.images.markers)} previously sent images remain as text markers in context — base64 not stored.)`);
  }
  return lines.join('\n');
}

module.exports = { analyzeContext, formatContext, estimateTokens, countImageMarkers, CHARS_PER_TOKEN, IMAGE_TOKENS_ESTIMATE };
