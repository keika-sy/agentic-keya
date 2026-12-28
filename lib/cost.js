'use strict';
// Rincian token session per model+provider (v0.25.0, /cost). Usage asli
// provider dipakai bila ada; bila provider tidak mengirim usage,
// perkiraan char/4 dicatat dan ditandai perkiraan. TANPA harga uang:
// tarif model tidak diketahui, tidak dikarang.
const fs = require('fs');
const path = require('path');

// Angka token sah: finite dan >= 0 (temuan 27). Negatif/NaN/Infinity
// dari provider rusak tidak boleh mengurangi/mengacaukan total session.
function clampTok(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}
// Usage dianggap asli hanya bila minimal satu field token berupa angka
// finite; usage:{} / semua null = provider tidak mengirim usage,
// jadi perkiraan yang dipakai (ditandai estimated).
function hasUsageNumbers(usage) {
  return !!usage && ['prompt_tokens', 'completion_tokens', 'total_tokens']
    .some(k => usage[k] != null && Number.isFinite(Number(usage[k])));
}

function newCostStats() { return { total: 0, byKey: {}, reserved: 0 }; }
// Token cache provider (temuan 49): sebagian provider melaporkan
// prompt yang dilayani cache (prompt_tokens_details.cached_tokens /
// cache_read_input_tokens / cached_tokens). Dilaporkan apa adanya
// di /cost bila ada — tidak dikarang, tidak mengurangi total
// (provider menghitung totalnya sendiri).
function cachedTokensOf(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const d = usage.prompt_tokens_details;
  return clampTok(
    (d && (d.cached_tokens != null ? d.cached_tokens : d.cache_read_input_tokens)) != null
      ? (d.cached_tokens != null ? d.cached_tokens : d.cache_read_input_tokens)
      : usage.cache_read_input_tokens != null ? usage.cache_read_input_tokens
      : usage.cached_tokens);
}

// Estimasi input satu request yang LENGKAP (v0.49.0, audit tahap 2
// temuan 7): semua msgs (termasuk tool_calls + content parts),
// gambar ~1.000 token, dan skema tool yang dikirim tiap request
// (dulu tidak dihitung: meremehkan ±2k token/request).
function estimateRequestInputTokens(messages, toolDefs) {
  let chars = 0, images = 0;
  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    if (typeof m.content === 'string') chars += m.content.length;
    else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'image_url') images++;
        else if (typeof part.text === 'string') chars += part.text.length;
      }
    }
    for (const c of m.tool_calls || []) {
      const fn = (c && c.function) || {};
      chars += String(fn.name || '').length + String(fn.arguments || '').length;
    }
    if (m.tool_call_id) chars += String(m.tool_call_id).length;
  }
  if (Array.isArray(toolDefs)) {
    for (const t of toolDefs) {
      try { chars += JSON.stringify(t).length; } catch {}
    }
  }
  return Math.ceil(chars / 4) + images * 1000;
}

// Reservasi in-flight (temuan 7): lane swarm/goal paralel mengecek
// budget terhadap total + reservasi request yang sedang jalan,
// bukan total basi — dulu semua lane lolos cek yang sama lalu
// burn bersamaan melewati budget. release() idempoten.
function reserveTokens(stats, tokens) {
  if (!stats || typeof stats !== 'object') return () => {};
  const n = clampTok(tokens);
  stats.reserved = clampTok(stats.reserved) + n;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    stats.reserved = Math.max(0, clampTok(stats.reserved) - n);
  };
}
function effectiveTotal(stats) {
  if (!stats || typeof stats !== 'object') return 0;
  return clampTok(stats.total) + clampTok(stats.reserved);
}

function fmtId(n) {
  const v = Math.round(Number(n) || 0);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// Catat satu respons model. usage: {prompt_tokens, completion_tokens,
// total_tokens} | null. estimate: {input, output} bila usage tidak ada.
// label (v0.27.0): penanda asal request, mis. "subagent:reviewer" —
// lines-nya terpisah dari request induk model yang sama di /cost.
function recordCost(stats, cfg, usage, estimate = null, label = null) {
  if (!stats || typeof stats !== 'object') return stats;
  if (!stats.byKey || typeof stats.byKey !== 'object') stats.byKey = {};
  const provider = (cfg && cfg.provider) || '-';
  const model = (cfg && cfg.model) || '-';
  const key = provider + '|' + model + (label ? '|' + label : '');
  const row = stats.byKey[key] || (stats.byKey[key] = {
    provider, model, ...(label ? { label } : {}), requests: 0, input: 0, output: 0, total: 0, estimated: 0,
  });
  row.requests++;
  if (hasUsageNumbers(usage)) {
    const input = clampTok(usage.prompt_tokens);
    const output = clampTok(usage.completion_tokens);
    const total = clampTok(usage.total_tokens) || (input + output);
    row.input += input; row.output += output; row.total += total;
    row.cached = (row.cached || 0) + cachedTokensOf(usage);
    stats.total = (stats.total || 0) + total;
  } else if (estimate) {
    const input = clampTok(estimate.input);
    const output = clampTok(estimate.output);
    row.input += input; row.output += output; row.total += input + output;
    row.estimated++;
    stats.total = (stats.total || 0) + input + output;
  }
  return stats;
}

function formatCost(stats, cfg = null) {
  const rows = Object.values((stats && stats.byKey) || {})
    .sort((a, b) => b.total - a.total);
  // Baris budget (v0.33.0) tampil juga sebelum request pertama.
  const budget = cfg && Number(cfg.tokenBudget) > 0 ? Math.floor(Number(cfg.tokenBudget)) : null;
  const used = (stats && stats.total) || 0;
  const budgetLine = budget
    ? `  budget session: terpakai ${fmtId(used)} dari ${fmtId(budget)} tokens (${Math.floor((used / budget) * 100)}%) · sisa ${fmtId(Math.max(0, budget - used))}`
    : null;
  if (!rows.length) {
    return '[cost] belum ada request model session ini.' + (budgetLine ? '\n' + budgetLine : '');
  }
  const lines = ['Tokens session ini per model:'];
  for (const r of rows) {
    lines.push(`  ${r.model} · ${r.provider}${r.label ? ' · ' + r.label : ''} — ${fmtId(r.requests)}× request · masuk ${fmtId(r.input)} · quit ${fmtId(r.output)} · total ${fmtId(r.total)}${r.cached ? ` · dari cache provider ${fmtId(r.cached)}` : ''}${r.estimated ? ` (termasuk ${fmtId(r.estimated)}× perkiraan)` : ''}`);
  }
  lines.push(`  TOTAL session: ${fmtId(stats.total || rows.reduce((s, r) => s + r.total, 0))} tokens`);
  if (budgetLine) lines.push(budgetLine);
  lines.push('  (tanpa harga uang — tarif tiap model/provider berbeda dan tidak diketahui keya)');
  return lines.join('\n');
}

// Persisten per session: sidecar di samping file session (<file>.cost),
// format file session (array msgs) tidak berubah.
function saveCostSidecar(sessionFile, stats) {
  if (!sessionFile || !stats) return;
  const target = sessionFile + '.cost';
  const tmp = target + `.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    try { fs.chmodSync(path.dirname(target), 0o700); } catch {}
    fs.writeFileSync(tmp, JSON.stringify({ total: stats.total || 0, byKey: stats.byKey || {} }), { mode: 0o600 });
    fs.renameSync(tmp, target);
    try { fs.chmodSync(target, 0o600); } catch {}
  } catch { try { fs.unlinkSync(tmp); } catch {} }
}
function loadCostSidecar(sessionFile) {
  try {
    const j = JSON.parse(fs.readFileSync(sessionFile + '.cost', 'utf8'));
    if (j && typeof j === 'object' && j.byKey) return { total: clampTok(j.total), byKey: j.byKey, reserved: 0 };
  } catch {}
  return newCostStats();
}

// Gabung statistik anak (subagent) ke statistik session induk: lines per
// provider|model|label dijumlahkan, total ikut naik.
function mergeCost(target, source) {
  if (!target || !source) return target;
  if (!target.byKey || typeof target.byKey !== 'object') target.byKey = {};
  for (const [key, r] of Object.entries(source.byKey || {})) {
    const row = target.byKey[key] || (target.byKey[key] = {
      provider: r.provider, model: r.model, ...(r.label ? { label: r.label } : {}),
      requests: 0, input: 0, output: 0, total: 0, estimated: 0,
    });
    row.requests += clampTok(r.requests);
    row.input += clampTok(r.input);
    row.output += clampTok(r.output);
    row.total += clampTok(r.total);
    row.estimated += clampTok(r.estimated);
  }
  target.total = clampTok(target.total) + clampTok(source.total);
  return target;
}

module.exports = { newCostStats, recordCost, cachedTokensOf, mergeCost, formatCost, saveCostSidecar, loadCostSidecar, fmtId, clampTok, hasUsageNumbers, estimateRequestInputTokens, reserveTokens, effectiveTotal };
