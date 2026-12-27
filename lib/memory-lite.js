'use strict';
// Memory-lite (v0.39.0, adaptasi ECC hooks-memory, MIT): session
// summary cap karakter opt-in, instinct atomik via /learn eksplisit,
// strategic compact advisor saran-manual. BUKAN hooks auto/observer:
// tidak ada yang jalan sendiri; summary hanya dimuat bila user
// menyalakan, instinct tidak pernah auto-inject/auto-approve.
// Simpan di ~/.keya/memory/<hash-project>/ (pola todo v0.34.0),
// semua lewat scrubSecrets sebelum persist, file 0600 dir 0700.
const fs = require('fs');
const copy = require('./copy');
const path = require('path');
const { keyaDir, hashContent } = require('./trust');
const { scrubSecrets } = require('./redact');

const SUMMARY_CAP = 8000;

function memoryDir({ cwd, home } = {}) {
  const abs = path.resolve(cwd || process.cwd());
  let real = abs;
  try { real = fs.realpathSync(abs); } catch {}
  return path.join(keyaDir(home), 'memory', hashContent(real).slice(0, 32));
}
function writePrivate(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + `.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
  return file;
}
function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter(p => p && p.type === 'text').map(p => p.text).join('\n');
  return '';
}

// Ringkasan mekanis: prompt user + penutup assistant, tanpa system,
// di-scrub, dipotong cap (ekor dipertahankan: keadaan terakhir).
function buildSessionSummary(messages, cap = SUMMARY_CAP) {
  const lines = [];
  for (const m of messages || []) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const t = textOf(m.content).trim();
    if (t) lines.push((m.role === 'user' ? 'User: ' : 'Keya: ') + t);
  }
  let s = scrubSecrets(lines.join('\n\n'));
  if (s.length > cap) s = '…(dipotong)\n' + s.slice(s.length - cap + 12);
  return s;
}
function summaryPath(opts) { return path.join(memoryDir(opts), 'session-summary.md'); }
function writeSessionSummary({ cwd, home, messages } = {}) {
  return writePrivate(summaryPath({ cwd, home }), buildSessionSummary(messages));
}
function loadSessionSummary({ cwd, home, enabled, cap = SUMMARY_CAP } = {}) {
  if (!enabled) return '';
  try {
    const s = fs.readFileSync(summaryPath({ cwd, home }), 'utf8');
    return s.length > cap ? s.slice(s.length - cap) : s;
  } catch { return ''; }
}
function deleteSessionSummary({ cwd, home } = {}) {
  try { fs.unlinkSync(summaryPath({ cwd, home })); return true; } catch { return false; }
}

// Instinct atomik: trigger, action, confidence awal 0,3 (rendah —
// naik hanya lewat bukti/user, tidak auto), scope project, evidence,
// tanggal. Disimpan JSON per project.
function instinctsPath(opts) { return path.join(memoryDir(opts), 'instincts.json'); }
function listInstincts({ cwd, home } = {}) {
  try {
    const v = JSON.parse(fs.readFileSync(instinctsPath({ cwd, home }), 'utf8'));
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}
function addInstinct({ cwd, home, trigger, action, evidence } = {}) {
  const item = {
    trigger: scrubSecrets(String(trigger || '').trim()).slice(0, 300),
    action: scrubSecrets(String(action || '').trim()).slice(0, 1000),
    confidence: 0.3,
    scope: 'project',
    evidence: scrubSecrets(String(evidence || 'perintah /learn user')).slice(0, 300),
    date: new Date().toISOString().slice(0, 10),
  };
  if (!item.action) throw new Error('/learn: pelajaran kosong');
  if (!item.trigger) item.trigger = '(umum)';
  const list = listInstincts({ cwd, home });
  list.push(item);
  writePrivate(instinctsPath({ cwd, home }), JSON.stringify(list, null, 2));
  return item;
}
function removeInstinct({ cwd, home, index } = {}) {
  const list = listInstincts({ cwd, home });
  const i = Number(index) - 1;
  if (!Number.isInteger(i) || i < 0 || i >= list.length) return false;
  list.splice(i, 1);
  writePrivate(instinctsPath({ cwd, home }), JSON.stringify(list, null, 2));
  return true;
}
function formatInstincts(list) {
  if (!list.length) return '[learn] belum ada instinct project ini — tambah: /learn <pelajaran> (atau /learn <trigger> => <pelajaran>)';
  return ['[learn] instinct project (confidence awal 0,3, tidak auto-inject):',
    ...list.map((it, i) => `  ${i + 1}. [${it.date} · confidence ${copy.fmtConfidence(it.confidence)}] ${it.trigger} => ${it.action}`)].join('\n');
}

// Strategic compact advisor: SARAN manual saja, tidak memadatkan
// sendiri. Ambang tool-call 50 lalu tiap 25; ambang token sadar
// jendela (lantai 60k, maks 160k / 250k untuk jendela >=1M), re-arm
// sesudah pemakaian turun di bawah ambang.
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
        return `[compact-advisor] ${toolCalls} tool-call sesi ini — pertimbangkan /compact di batas fase ini supaya konteks tidak mentok di tengah tugas (saran saja, tidak otomatis; matikan: /compact-advisor off)`;
      }
      if (tokenArmed && tokens >= th) {
        tokenArmed = false;
        return `[compact-advisor] estimasi konteks ~${copy.fmtTokens(tokens)} melewati ambang ${copy.fmtTokens(th)} — pertimbangkan /compact di batas fase ini (saran saja, tidak otomatis; matikan: /compact-advisor off)`;
      }
      return null;
    },
  };
}

function normalizeMemoryLite(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return { summary: r.summary === true, compactAdvisor: r.compactAdvisor !== false };
}

module.exports = {
  SUMMARY_CAP, memoryDir, buildSessionSummary, writeSessionSummary,
  loadSessionSummary, deleteSessionSummary, listInstincts, addInstinct,
  removeInstinct, formatInstincts, createCompactAdvisor, tokenThreshold,
  normalizeMemoryLite,
};
