'use strict';
// /review (v0.28.0): review read-only atas git diff (staged +
// unstaged). Provider/model kedua dari config dipakai bila ada
// (cross-model); satu provider = model sama konteks bersih dan
// dilabeli jujur bukan cross-model. Tool reviewer dibatasi allowlist
// read-only di semua mode izin, termasuk yolo; mode plan tetap boleh
// karena memang read-only. Diff besar dipotong dengan catatan.
const { execFile } = require('child_process');
const { GIT_SAFE_ARGS, gitSafeEnv, gitDiffFiltered, secretDiffNote } = require('./tools');

const REVIEW_TOOLS = ['read_file', 'list_dir', 'glob', 'grep_search', 'git_status', 'git_diff'];
const MAX_DIFF_CHARS = 60000;

// Git hardening yang sama dengan git_status/git_diff (v0.30.1):
// fsmonitor/hooks/pager/diff-driver eksternal repo asing mati,
// config berbahaya dinetralkan lewat -c, env repo dibuang.
function git(cwd, args) {
  return new Promise(resolve => {
    execFile('git', [...GIT_SAFE_ARGS, ...args],
      { cwd, maxBuffer: 16 * 1024 * 1024, env: gitSafeEnv() }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: stdout || '',
        stderr: stderr || '',
      });
    });
  });
}

// Kumpulkan diff staged + unstaged. Return { empty, diff, untracked,
// secretExcluded } atau { error } (bukan repo git / git tidak ada).
// File untracked tidak masuk diff — dicatat jujur supaya tidak dikira
// sudah direview. File rahasia (.env/kunci, v0.48.0) dikecualikan
// dari diff + dicatat: isinya tidak dikirim ke provider reviewer
// (yang bisa provider kedua) tanpa izin kategori rahasia.
async function collectGitDiff(cwd) {
  const inside = await git(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') {
    return { error: '[review] this directory is not a git repo — no diff to review.' };
  }
  const maxBuffer = 16 * 1024 * 1024;
  const unstaged = await gitDiffFiltered(cwd, { maxBuffer });
  const staged = await gitDiffFiltered(cwd, { staged: true, maxBuffer });
  if (unstaged.code !== 0 && staged.code !== 0) {
    return { error: '[review] git diff failed: ' + (unstaged.stderr || staged.stderr || 'unknown error').trim() };
  }
  const status = await git(cwd, ['status', '--porcelain']);
  const untracked = status.stdout.split('\n').filter(l => l.startsWith('?? ')).map(l => l.slice(3));
  const secretExcluded = [...new Set([...(staged.secretExcluded || []), ...(unstaged.secretExcluded || [])])];
  const parts = [];
  if (staged.stdout.trim()) parts.push('--- staged (git diff --cached) ---\n' + staged.stdout);
  if (unstaged.stdout.trim()) parts.push('--- unstaged (git diff) ---\n' + unstaged.stdout);
  const diff = parts.join('\n');
  return { empty: !diff.trim(), diff, untracked, secretExcluded };
}

function truncateDiff(diff, maxChars = MAX_DIFF_CHARS) {
  const text = String(diff || '');
  if (text.length <= maxChars) return { text, truncated: false, note: null };
  const head = Math.floor(maxChars * 0.7);
  const tail = maxChars - head;
  const cut = text.length - maxChars;
  return {
    text: text.slice(0, head) + `\n… [diff cut: ${cut} chars in middle discarded] …\n` + text.slice(-tail),
    truncated: true,
    note: `large diff (${text.length} chars) cut to ${maxChars} chars for review — middle part not reviewed.`,
  };
}

// Tentukan provider/model reviewer. Argumen "[provider/]model":
// segmen pertama yang cocok nama provider = provider; selain itu
// seluruh argumen adalah nama model di provider active (nama model
// sering mengandung "/"). Tanpa argumen: provider kedua dari config
// (modelnya sendiri) bila ada, selain itu provider/model active.
function resolveReviewTarget(cfg, arg) {
  const providers = (cfg && cfg.providers) || {};
  const names = Object.keys(providers);
  const active = cfg && cfg.provider;
  const activeModel = cfg && cfg.model;
  let provider = null;
  let model = null;
  const wanted = String(arg || '').trim();
  if (wanted) {
    const slash = wanted.indexOf('/');
    if (slash > 0 && providers[wanted.slice(0, slash)]) {
      provider = wanted.slice(0, slash);
      model = wanted.slice(slash + 1) || providers[provider].model;
    } else {
      provider = active;
      model = wanted;
    }
  } else {
    const second = names.find(n => n !== active);
    if (second) {
      provider = second;
      model = providers[second].model || activeModel;
    } else {
      provider = active;
      model = activeModel;
    }
  }
  const p = providers[provider] || {};
  const crossModel = provider !== active || model !== activeModel;
  const label = crossModel
    ? `cross-model · ${provider}/${model} (active: ${active}/${activeModel})`
    : `clean context · ${provider}/${model} · not cross-model (only one provider/model; same-model reviewer without conversation history)`;
  return {
    provider,
    model,
    baseURL: String(p.baseURL || (cfg && cfg.baseURL) || '').replace(/\/+$/, ''),
    apiKey: p.apiKey != null ? p.apiKey : (cfg && cfg.apiKey) || '',
    crossModel,
    label,
  };
}

function reviewTask(diffText, { untracked = [], truncatedNote = null, secretExcluded = [] } = {}) {
  const lines = [
    'Review the code changes below (git diff staged + unstaged). READ-ONLY: change no files; write/bash tools unavailable.',
    'Check: bugs, regressions, edge cases, security, missing tests. You may read related files with read-only tools if context is needed.',
    'Answer format: numbered findings, each starting with severity [HIGH], [MEDIUM], or [LOW], then file/line and a short explanation + fix suggestion. Order worst first. If no findings, say so explicitly.',
  ];
  if (untracked.length) lines.push(`Note: untracked files are not in the diff and not reviewed: ${untracked.join(', ')}`);
  if (secretExcluded.length) lines.push('Note: ' + secretDiffNote(secretExcluded) + ' Those files are not reviewed.');
  if (truncatedNote) lines.push('Note: ' + truncatedNote);
  lines.push('', diffText);
  return lines.join('\n');
}

// --- /review --thermos (v0.37.0) ---
// Adaptasi rubrik thermos (cursor/plugins, MIT): dua reviewer
// read-only paralel dengan rubrik terpisah — kebenaran/keamanan
// dan code-quality — lalu sintesis dedupe. Opt-in; /review biasa
// tidak berubah. Token dobel+ per review adalah harga opt-in ini.
function parseReviewArgs(raw) {
  const parts = String(raw || '').trim().split(/\s+/).filter(Boolean);
  const thermos = parts.includes('--thermos');
  const target = parts.filter(p => p !== '--thermos').join(' ');
  return { thermos, target };
}

function thermosTasks(diffText, { untracked = [], truncatedNote = null, secretExcluded = [] } = {}) {
  const catatan = [];
  if (untracked.length) catatan.push(`Note: untracked files are not in the diff and not reviewed: ${untracked.join(', ')}`);
  if (secretExcluded.length) catatan.push('Note: ' + secretDiffNote(secretExcluded) + ' Those files are not reviewed.');
  if (truncatedNote) catatan.push('Note: ' + truncatedNote);
  const ekor = [...catatan, '', diffText].join('\n');
  const format = 'Format: numbered findings, each starting [HIGH]/[MEDIUM]/[LOW], file/line, short explanation + fix suggestion, worst first. Report only what concerns code added/changed by this diff, not untouched old code. Do not inflate severity; finish tracing before reporting (no "if the backend already handles it"). If no findings, say so explicitly.';
  const kebenaran = [
    'Review security + correctness of the changes below (git diff staged + unstaged). READ-ONLY; write/bash tools unavailable.',
    'Trace cross-module side effects of changed code: bugs, regressions of working features, security holes.',
    'Devex-breaking: changes breaking how developers run/build the project (env name changed, port moved, secret reading changed, new required manual steps) — report; new optional alternatives are not devex-breaking.',
    'Feature-flag leak: features that should stay behind an internal flag/gate must not leak into the general path; leaks are often subtle, check the default path.',
    'Intended-breakage: if the diff deliberately breaks/deletes something with clearly narrow scope, do not report it as a finding; report only if impact seems unintended by the author or far wider than intended.',
    format, ekor,
  ].join('\n');
  const kualitas = [
    'Strict code-quality review of the changes below (git diff staged + unstaged). READ-ONLY; write/bash tools unavailable.',
    'Look for code-judo: restructuring that keeps behavior but makes implementation far simpler — branches/helpers/layers that can vanish entirely.',
    'Files crossing 1000 lines (1k): a diff pushing a file from under 1k to over 1k lines is a presumptive blocker absent a very strong reason; suggest module/helper extraction.',
    'Spaghetti: ad-hoc conditionals and special cases spreading into unrelated flows are design findings, not nits — suggest an abstraction/state machine/dedicated module.',
    'Thin abstractions that only wrap without reducing complexity, feature logic leaking into shared paths, and sequential orchestration that should be parallel are also findings.',
    format, ekor,
  ].join('\n');
  return [kebenaran, kualitas];
}

function thermosSynthesisTask(temuanKebenaran, temuanKualitas) {
  return [
    'Synthesize two read-only reviews of the same diff (correctness/security rubric and code-quality rubric). You are READ-ONLY; change no files.',
    'Dedupe: same finding from both rubrics merges into one (overlap raises its weight, say so). Order worst first, keep [HIGH]/[MEDIUM]/[LOW] labels and file/line. Add no new findings absent from both results, drop none without stating why.',
    '',
    '## Temuan rubrik kebenaran/keamanan',
    String(temuanKebenaran || '(empty)'),
    '',
    '## Temuan rubrik code-quality',
    String(temuanKualitas || '(empty)'),
  ].join('\n');
}

module.exports = {
  REVIEW_TOOLS, MAX_DIFF_CHARS, collectGitDiff, truncateDiff,
  resolveReviewTarget, reviewTask,
  parseReviewArgs, thermosTasks, thermosSynthesisTask,
};
