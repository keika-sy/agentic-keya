'use strict';
// Kontrak handoff lane swarm (v0.37.0), adaptasi protokol
// orchestrate (cursor/plugins, MIT): kategori bukti verifikasi,
// failure taxonomy, measurements yang diverifikasi ulang koordinator.
// Klaim lane tidak lagi diterima sebagai narasi: kategori tertinggi
// hanya sah dengan bukti, phone-verified bukan hak lane (hanya user
// di perangkatnya yang bisa menyatakan itu), dan angka yang diklaim
// lane dicek ulang lewat perintah ukur read-only ber-gate izin.

const VERIFICATION_CATEGORIES = ['live-verified', 'test-verified', 'typecheck-only', 'blocked', 'failed'];
// Kategori yang menuntut lines Evidence: perintah/output nyata.
const EVIDENCE_REQUIRED = new Set(['live-verified', 'test-verified']);

// Parse laporan akhir lane: lines "Verification: <kategori>",
// "Evidence: ..." dan "Measure: <label> = <nilai> | cmd: <perintah>".
function parseLaneHandoff(text) {
  const t = String(text || '');
  const vMatch = t.match(/^\s*Verification:\s*([a-z-]+)/im);
  const claimed = vMatch ? vMatch[1].toLowerCase() : null;
  const hasEvidence = /^\s*Evidence:\s*\S/im.test(t);
  let effective;
  let note = null;
  if (!claimed) {
    effective = 'unverified';
    note = 'lane included no Verification: line — claim unverified';
  } else if (claimed === 'phone-verified') {
    effective = 'unverified';
    note = 'phone-verified cannot be claimed by a lane (only the user on their device) — lowered to unverified';
  } else if (!VERIFICATION_CATEGORIES.includes(claimed)) {
    effective = 'unverified';
    note = `verification category "${claimed}" unknown — lowered to unverified`;
  } else if (EVIDENCE_REQUIRED.has(claimed) && !hasEvidence) {
    effective = 'typecheck-only';
    note = `${claimed} without Evidence: line proof (command/output) — lowered to typecheck-only`;
  } else {
    effective = claimed;
  }
  const measurements = [];
  const re = /^\s*Measure:\s*(.+?)\s*=\s*(.+?)\s*\|\s*cmd:\s*(.+)$/gim;
  let m;
  while ((m = re.exec(t)) !== null) {
    measurements.push({ label: m[1].trim(), value: m[2].trim(), cmd: m[3].trim() });
  }
  return { verification: { claimed, effective, note }, measurements };
}

// --- Failure taxonomy lane ---
// Retry otomatis sengaja TIDAK diterapkan: lane failed adalah
// keputusan koordinator/user (retry buta membakar token dan bisa
// mengulang aksi yang denied izin). Yang baku adalah klasifikasinya
// + saran retry per mode, ditampilkan di catatan kegagalan.
const RETRY_ADVICE = {
  'timeout': 'may retry once with a narrowed task/looser timeout',
  'provider-error': 'may retry once after a pause; if repeated, switch provider/model (/fallback)',
  'tool-error': 'fix the tool cause first, then retry; do not repeat the exact same command',
  'context-exhausted': 'split lane smaller or summarize context, then retry',
  'permission-denied': 'do not retry — needs a user permission decision',
  'unknown': 'read the error first; retry only if the cause is clearly temporary',
};

function classifyLaneFailure(err) {
  const msg = String((err && err.message) || err || '');
  const lower = msg.toLowerCase();
  if (/timeout|timed out|etimedout|deadline/.test(lower)) return 'timeout';
  if (/context.*(length|window|exceed)|too many tokens|token.*limit|max_tokens/.test(lower)) return 'context-exhausted';
  if (/denied|permission|izin|blocked|unauthorized|forbidden/.test(lower)) return 'permission-denied';
  if (/http\s*5\d\d|http\s*429|provider|fetch failed|econn|enotfound|network|socket|rate.?limit/.test(lower)) return 'provider-error';
  if (/tool|hook|exit code|exit 1|command failed/.test(lower)) return 'tool-error';
  return 'unknown';
}

// Catatan kegagalan terstruktur — ditulis koordinator walau lane
// mati tanpa laporan, supaya sintesis tidak mengarang keberhasilan.
function laneFailureNote(lane, err) {
  const mode = classifyLaneFailure(err);
  const msg = String((err && err.message) || err || 'unknown error').slice(0, 300);
  return `[lane-failure] lane=${lane} mode=${mode} retry: ${RETRY_ADVICE[mode]} — ${msg}`;
}

// --- Measurements terverifikasi ---
// Commands ukur dari lane adalah kode pihak ketiga: hanya bentuk
// read-only allowlist TANPA metakarakter shell yang boleh jalan,
// dan itu pun lewat gate izin bash yang sudah ada (allow()).
const MEASURE_ALLOW = [
  /^ls(\s+[\w./-]+)*$/,
  /^wc\s+-[lwc](\s+[\w./-]+)+$/,
  /^git\s+(status|diff|log|show)(\s+--[\w-]+(=[\w./-]+)?)*(\s+[\w./-]+)*$/,
  /^node\s+--check\s+[\w./-]+$/,
  /^grep\s+-[a-z]*c[a-z]*\s+\S+(\s+[\w./-]+)+$/,
];
function isReadOnlyMeasureCommand(cmd) {
  const c = String(cmd || '').trim();
  if (!c || /[;|&><`$()\n\r\\]/.test(c)) return false;
  if (/\.\./.test(c)) return false;
  if (!MEASURE_ALLOW.some(re => re.test(c))) return false;
  // git log/show --patch dan git show polos mencetak diff commit —
  // bisa memuat isi file rahasia yang ter-commit (kelas temuan 1
  // v0.48.0). Ukur angka cukup bentuk stat/nama; git diff ukur
  // sudah mengecualikan file rahasia di measureRunner.
  const argv = c.split(/\s+/);
  if (argv[0] === 'git' && (argv[1] === 'log' || argv[1] === 'show') &&
      argv.some(a => a === '--patch' || a === '--full-diff')) return false;
  if (argv[0] === 'git' && argv[1] === 'show' &&
      !argv.some(a => /^--(stat|shortstat|numstat|name-only|name-status)$/.test(a))) return false;
  return true;
}

// verifyMeasurements(measurements, { run, allow }):
// allow(cmd) -> bool (gate izin); run(cmd) -> { code, stdout }.
// Status: cocok | drift | tidak-diverifikasi (alasan di note).
async function verifyMeasurements(measurements, { run, allow } = {}) {
  const results = [];
  for (const meas of measurements || []) {
    if (!isReadOnlyMeasureCommand(meas.cmd)) {
      results.push({ ...meas, status: 'tidak-diverifikasi', note: 'measure command not in read-only allowlist — not run' });
      continue;
    }
    let allowed = false;
    try { allowed = typeof allow === 'function' ? await allow(meas.cmd) : false; } catch { allowed = false; }
    if (!allowed) {
      results.push({ ...meas, status: 'tidak-diverifikasi', note: 'bash permission gate did not allow — not run' });
      continue;
    }
    try {
      const r = await run(meas.cmd);
      const out = String((r && r.stdout) || '');
      const claimedNum = Number(String(meas.value).replace(/[^\d.-]/g, ''));
      const nums = (out.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
      const cocok = out.includes(meas.value) || (Number.isFinite(claimedNum) && nums.includes(claimedNum));
      results.push({ ...meas, status: cocok ? 'cocok' : 'drift', note: cocok ? null : `claim "${meas.value}", re-measure output: ${out.trim().slice(0, 160) || '(empty)'}` });
    } catch (e) {
      results.push({ ...meas, status: 'tidak-diverifikasi', note: 'measure command failed to run: ' + e.message });
    }
  }
  return results;
}

// Overview handoff yang ditempel koordinator ke hasil lane, supaya
// model koordinator (dan user) melihat kategori efektif + status
// measurements, dan tidak mengklaim lebih tinggi dari lane.
function formatHandoffSummary(handoff, measureResults) {
  const v = handoff.verification;
  const lines = [`[handoff lane] Verification: ${v.effective}${v.claimed && v.claimed !== v.effective ? ` (diklaim ${v.claimed})` : ''}${v.note ? ' — ' + v.note : ''}`];
  for (const r of measureResults || []) {
    lines.push(`[handoff lane] Measure ${r.label} = ${r.value}: ${r.status}${r.note ? ' — ' + r.note : ''}`);
  }
  return lines.join('\n');
}

module.exports = {
  VERIFICATION_CATEGORIES, parseLaneHandoff,
  classifyLaneFailure, laneFailureNote, RETRY_ADVICE,
  isReadOnlyMeasureCommand, verifyMeasurements, formatHandoffSummary,
};
