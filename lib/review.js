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
    return { error: '[review] direktori ini bukan repo git — tidak ada diff yang bisa direview.' };
  }
  const maxBuffer = 16 * 1024 * 1024;
  const unstaged = await gitDiffFiltered(cwd, { maxBuffer });
  const staged = await gitDiffFiltered(cwd, { staged: true, maxBuffer });
  if (unstaged.code !== 0 && staged.code !== 0) {
    return { error: '[review] git diff gagal: ' + (unstaged.stderr || staged.stderr || 'error tidak dikenal').trim() };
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
    text: text.slice(0, head) + `\n… [diff dipotong: ${cut} karakter di tengah dibuang] …\n` + text.slice(-tail),
    truncated: true,
    note: `diff besar (${text.length} karakter) dipotong jadi ${maxChars} karakter untuk review — bagian tengah tidak direview.`,
  };
}

// Tentukan provider/model reviewer. Argumen "[provider/]model":
// segmen pertama yang cocok nama provider = provider; selain itu
// seluruh argumen adalah nama model di provider aktif (nama model
// sering mengandung "/"). Tanpa argumen: provider kedua dari config
// (modelnya sendiri) bila ada, selain itu provider/model aktif.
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
    ? `cross-model · ${provider}/${model} (aktif: ${active}/${activeModel})`
    : `konteks bersih · ${provider}/${model} · bukan cross-model (hanya satu provider/model; reviewer model yang sama tanpa riwayat percakapan)`;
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
    'Review perubahan kode berikut (git diff staged + unstaged). READ-ONLY: jangan mengubah file apa pun; tool tulis/bash tidak tersedia.',
    'Periksa: bug, regresi, kasus tepi, keamanan, dan tes yang kurang. Boleh membaca file terkait dengan tool read-only bila perlu konteks.',
    'Format jawaban: temuan bernomor, tiap temuan diawali tingkat keparahan [TINGGI], [SEDANG], atau [RENDAH], lalu file/baris dan penjelasan singkat + saran perbaikan. Urutkan dari paling parah. Bila tidak ada temuan, katakan eksplisit tidak ada temuan.',
  ];
  if (untracked.length) lines.push(`Catatan: file untracked tidak masuk diff dan tidak direview: ${untracked.join(', ')}`);
  if (secretExcluded.length) lines.push('Catatan: ' + secretDiffNote(secretExcluded) + ' File itu tidak direview.');
  if (truncatedNote) lines.push('Catatan: ' + truncatedNote);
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
  if (untracked.length) catatan.push(`Catatan: file untracked tidak masuk diff dan tidak direview: ${untracked.join(', ')}`);
  if (secretExcluded.length) catatan.push('Catatan: ' + secretDiffNote(secretExcluded) + ' File itu tidak direview.');
  if (truncatedNote) catatan.push('Catatan: ' + truncatedNote);
  const ekor = [...catatan, '', diffText].join('\n');
  const format = 'Format: temuan bernomor, tiap temuan diawali [TINGGI]/[SEDANG]/[RENDAH], file/baris, penjelasan singkat + saran perbaikan, urut paling parah. Hanya laporkan yang menyangkut kode yang ditambah/diubah diff ini, bukan kode lama yang tidak disentuh. Jangan menggelembungkan tingkat keparahan; selesaikan penelusuran sebelum melaporkan (jangan "kalau di backend sudah ditangani"). Bila tidak ada temuan, katakan eksplisit.';
  const kebenaran = [
    'Review keamanan + kebenaran perubahan berikut (git diff staged + unstaged). READ-ONLY; tool tulis/bash tidak tersedia.',
    'Telusuri efek samping lintas modul dari kode yang berubah: bug, regresi fitur yang sudah jalan, celah keamanan.',
    'Devex-breaking: perubahan yang merusak cara developer menjalankan/membangun proyek (nama env berubah, port dipindah, cara baca secret berubah, langkah manual baru yang wajib) — laporkan; alternatif baru yang opsional bukan devex-breaking.',
    'Feature-flag leak: fitur yang seharusnya di belakang flag/gate internal jangan sampai bocor ke jalur umum; kebocoran sering halus, periksa jalur default-nya.',
    'Intended-breakage: bila diff memang sengaja memutus/menghapus sesuatu dan cakupannya sempit jelas, jangan laporkan sebagai temuan; laporkan hanya bila dampaknya tampaknya tidak disadari penulis atau jauh lebih luas dari maksudnya.',
    format, ekor,
  ].join('\n');
  const kualitas = [
    'Review code-quality yang ketat atas perubahan berikut (git diff staged + unstaged). READ-ONLY; tool tulis/bash tidak tersedia.',
    'Cari code-judo: restrukturisasi yang menjaga perilaku tapi membuat implementasi jauh lebih sederhana — cabang/helper/layer yang bisa hilang seluruhnya.',
    'File tembus 1000 baris (1k): diff yang mendorong file dari bawah 1k ke atas 1k baris adalah presumptive blocker kecuali ada alasan sangat kuat; sarankan ekstraksi modul/helper.',
    'Spaghetti: kondisional ad-hoc dan kasus khusus yang menyebar di alur yang tidak terkait adalah temuan desain, bukan nit — sarankan abstraksi/state machine/modul khusus.',
    'Abstraksi tipis yang hanya membungkus tanpa mengurangi kompleksitas, logika fitur yang bocor ke jalur bersama, dan orkestrasi sekuensial yang seharusnya paralel juga temuan.',
    format, ekor,
  ].join('\n');
  return [kebenaran, kualitas];
}

function thermosSynthesisTask(temuanKebenaran, temuanKualitas) {
  return [
    'Sintesis dua hasil review read-only atas diff yang sama (rubrik kebenaran/keamanan dan rubrik code-quality). Kamu READ-ONLY; jangan mengubah file.',
    'Dedupe: temuan yang sama dari dua rubrik digabung jadi satu (tumpang tindih dua rubrik menaikkan bobotnya, sebutkan itu). Urutkan dari paling parah, pertahankan label [TINGGI]/[SEDANG]/[RENDAH] dan file/baris. Jangan menambah temuan baru yang tidak ada di dua hasil ini, jangan membuang temuan tanpa menyebut alasannya.',
    '',
    '## Temuan rubrik kebenaran/keamanan',
    String(temuanKebenaran || '(kosong)'),
    '',
    '## Temuan rubrik code-quality',
    String(temuanKualitas || '(kosong)'),
  ].join('\n');
}

module.exports = {
  REVIEW_TOOLS, MAX_DIFF_CHARS, collectGitDiff, truncateDiff,
  resolveReviewTarget, reviewTask,
  parseReviewArgs, thermosTasks, thermosSynthesisTask,
};
