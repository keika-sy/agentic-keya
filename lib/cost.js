'use strict';
// Rincian token sesi per model+provider (v0.25.0, /cost). Usage asli
// provider dipakai bila ada; bila provider tidak mengirim usage,
// perkiraan char/4 dicatat dan ditandai perkiraan. TANPA harga uang:
// tarif model tidak diketahui, tidak dikarang.
const fs = require('fs');

function newCostStats() { return { total: 0, byKey: {} }; }

function fmtId(n) {
  const v = Math.round(Number(n) || 0);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// Catat satu respons model. usage: {prompt_tokens, completion_tokens,
// total_tokens} | null. estimate: {input, output} bila usage tidak ada.
function recordCost(stats, cfg, usage, estimate = null) {
  if (!stats || typeof stats !== 'object') return stats;
  if (!stats.byKey || typeof stats.byKey !== 'object') stats.byKey = {};
  const provider = (cfg && cfg.provider) || '-';
  const model = (cfg && cfg.model) || '-';
  const key = provider + '|' + model;
  const row = stats.byKey[key] || (stats.byKey[key] = {
    provider, model, requests: 0, input: 0, output: 0, total: 0, estimated: 0,
  });
  row.requests++;
  if (usage && (usage.total_tokens != null || usage.prompt_tokens != null || usage.completion_tokens != null)) {
    const input = Number(usage.prompt_tokens) || 0;
    const output = Number(usage.completion_tokens) || 0;
    const total = Number(usage.total_tokens) || (input + output);
    row.input += input; row.output += output; row.total += total;
    stats.total = (stats.total || 0) + total;
  } else if (estimate) {
    const input = Math.max(0, Math.round(estimate.input || 0));
    const output = Math.max(0, Math.round(estimate.output || 0));
    row.input += input; row.output += output; row.total += input + output;
    row.estimated++;
    stats.total = (stats.total || 0) + input + output;
  }
  return stats;
}

function formatCost(stats) {
  const rows = Object.values((stats && stats.byKey) || {})
    .sort((a, b) => b.total - a.total);
  if (!rows.length) return '[cost] belum ada request model sesi ini.';
  const lines = ['Token sesi ini per model:'];
  for (const r of rows) {
    lines.push(`  ${r.model} · ${r.provider} — ${r.requests}x request · masuk ${fmtId(r.input)} · keluar ${fmtId(r.output)} · total ${fmtId(r.total)}${r.estimated ? ` (termasuk ${r.estimated}x perkiraan)` : ''}`);
  }
  lines.push(`  TOTAL sesi: ${fmtId(stats.total || rows.reduce((s, r) => s + r.total, 0))} token`);
  lines.push('  (tanpa harga uang — tarif tiap model/provider berbeda dan tidak diketahui keya)');
  return lines.join('\n');
}

// Persisten per sesi: sidecar di samping file sesi (<file>.cost),
// format file sesi (array pesan) tidak berubah.
function saveCostSidecar(sessionFile, stats) {
  if (!sessionFile || !stats) return;
  try { fs.writeFileSync(sessionFile + '.cost', JSON.stringify(stats)); } catch {}
}
function loadCostSidecar(sessionFile) {
  try {
    const j = JSON.parse(fs.readFileSync(sessionFile + '.cost', 'utf8'));
    if (j && typeof j === 'object' && j.byKey) return { total: Number(j.total) || 0, byKey: j.byKey };
  } catch {}
  return newCostStats();
}

module.exports = { newCostStats, recordCost, formatCost, saveCostSidecar, loadCostSidecar, fmtId };
