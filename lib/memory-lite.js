'use strict';
// Saran compact advisor (v0.39.0, adaptasi ECC hooks-memory, MIT;
// sejak v0.63.0 saklarnya /compact advisor, sejak v0.64.0 ini
// satu-satunya isi file ini — /summary + /learn dicabut).
// SARAN manual saja, tidak memadatkan sendiri: ambang tool-call 50
// lalu tiap 25; ambang token sadar jendela (lantai 60k, maks 160k /
// 250k untuk jendela >=1M), re-arm sesudah pemakaian turun di bawah
// ambang. Config tersimpan tetap memoryLite:{compactAdvisor}
// supaya config lama aman dibaca (kunci summary lama diabaikan).
const copy = require('./copy');

function tokenThreshold(window) {
  if (!window || window <= 0) return Infinity;
  if (window >= 1000000) return 250000;
  return Math.max(60000, Math.min(160000, Math.floor(window * 0.8)));
}
function createCompactAdvisor({ enabled = true } = {}) {
  let nextTool = 50;
  let tokenArmed = true;
  return {
    check({ toolCalls = 0, tokens = 0, window = 0 } = {}) {
      if (!enabled) return null;
      const th = tokenThreshold(window);
      if (tokens < th) tokenArmed = true;
      if (toolCalls >= nextTool) {
        while (nextTool <= toolCalls) nextTool += 25;
        return `[compact advisor] ${toolCalls} tool-call session ini — pertimbangkan /compact di batas fase ini supaya konteks tidak mentok di tengah tugas (saran saja, tidak otomatis; matikan: /compact advisor off)`;
      }
      if (tokenArmed && tokens >= th) {
        tokenArmed = false;
        return `[compact advisor] estimasi konteks ~${copy.fmtTokens(tokens)} melewati ambang ${copy.fmtTokens(th)} — pertimbangkan /compact di batas fase ini (saran saja, tidak otomatis; matikan: /compact advisor off)`;
      }
      return null;
    },
  };
}

function normalizeMemoryLite(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return { compactAdvisor: r.compactAdvisor !== false };
}

module.exports = { createCompactAdvisor, tokenThreshold, normalizeMemoryLite };
