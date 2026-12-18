'use strict';
// /doctor (v0.25.0): cek kesehatan config/provider/skills/lingkungan.
// Read-only, tidak mengubah apa pun, apiKey TIDAK pernah dicetak
// (hanya terisi/tidak). Offline = ⚠ jujur, bukan ✗ palsu.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const skillsLib = require('./skills');

function keyaDir() { return path.join(process.env.HOME || os.homedir(), '.keya'); }

function check(ok, label, detail = '') {
  return { mark: ok === true ? '✓' : ok === false ? '✗' : '⚠', label, detail };
}

// fetchModelsImpl(cfg, {timeoutMs}) -> Promise<string[]> (disuntik dari
// agent.js supaya tidak ada sirkular; test menyuntik mock).
async function runDoctor({ cfg, cwd, fetchModelsImpl = null, timeoutMs = 5000 } = {}) {
  const rows = [];

  // Config terbaca + valid (dibaca sendiri: config rusak = laporan,
  // bukan process.exit seperti loadStore).
  const configPath = path.join(keyaDir(), 'config.json');
  let store = null;
  try {
    const txt = fs.readFileSync(configPath, 'utf8');
    store = JSON.parse(txt);
    rows.push(check(true, 'config terbaca + JSON valid', configPath.replace(os.homedir(), '~')));
  } catch (e) {
    if (e.code === 'ENOENT') rows.push(check(null, 'config belum ada', 'jalankan keya provider add'));
    else rows.push(check(false, 'config rusak', e.message));
  }

  const provider = cfg && cfg.provider;
  const p = store && store.providers && provider ? store.providers[provider] : null;
  if (store) {
    rows.push(p
      ? check(true, `provider aktif "${provider}" ada di config`)
      : check(false, `provider aktif "${provider || '-'}" tidak ada di config`));
  }

  // baseURL valid.
  let urlOk = false;
  try {
    const u = new URL(String((cfg && cfg.baseURL) || ''));
    urlOk = u.protocol === 'http:' || u.protocol === 'https:';
    rows.push(check(urlOk, 'baseURL valid', cfg.baseURL));
  } catch {
    rows.push(check(false, 'baseURL tidak valid', String((cfg && cfg.baseURL) || '(kosong)')));
  }

  rows.push(cfg && cfg.apiKey
    ? check(true, 'apiKey terisi')
    : check(null, 'apiKey kosong', 'provider lokal tanpa key tetap bisa jalan'));

  // Provider bisa dihubungi + model aktif ada di daftar.
  if (urlOk && fetchModelsImpl) {
    try {
      const models = await fetchModelsImpl(cfg, { timeoutMs });
      rows.push(check(true, 'provider bisa dihubungi', `${models.length} model`));
      if (models.length && cfg.model) {
        rows.push(models.includes(cfg.model)
          ? check(true, `model aktif "${cfg.model}" ada di daftar provider`)
          : check(null, `model aktif "${cfg.model}" tidak ada di daftar provider`, 'mungkin tetap jalan; cek /model'));
      }
    } catch (e) {
      rows.push(check(null, 'provider tidak terhubungi', e.message + ' (offline/provider mati — bukan vonis config)'));
    }
  }

  // Skills global + project.
  try {
    const res = skillsLib.discoverSkills({ cwd });
    const globalCount = res.skills.filter(s => s.source === 'global').length;
    const projectCount = res.skills.filter(s => s.source === 'project').length;
    rows.push(check(true, 'folder skills terbaca', `global ${globalCount} · project ${projectCount}`));
    if (res.problems && res.problems.length) {
      rows.push(check(null, `${res.problems.length} skill bermasalah dilewati`, res.problems.map(x => x.name).join(', ')));
    }
  } catch (e) {
    rows.push(check(null, 'skills tidak terbaca', e.message));
  }

  // Node.
  const major = parseInt(process.versions.node.split('.')[0], 10);
  rows.push(check(major >= 18, `Node ${process.versions.node}`, major >= 18 ? '' : 'butuh ≥ 18'));

  // cwd bisa ditulis.
  try {
    fs.accessSync(cwd, fs.constants.W_OK);
    rows.push(check(true, 'folder project bisa ditulis', cwd));
  } catch {
    rows.push(check(false, 'folder project tidak bisa ditulis', cwd));
  }

  // git ada/tidak.
  try {
    const r = spawnSync('git', ['--version'], { encoding: 'utf8', timeout: 3000 });
    rows.push(r.status === 0
      ? check(true, 'git tersedia', String(r.stdout || '').trim())
      : check(null, 'git tidak tersedia', 'tool git_status/git_diff tidak akan jalan'));
  } catch {
    rows.push(check(null, 'git tidak tersedia', 'tool git_status/git_diff tidak akan jalan'));
  }

  const bad = rows.filter(r => r.mark === '✗').length;
  const warn = rows.filter(r => r.mark === '⚠').length;
  const summary = bad
    ? `${bad} masalah, ${warn} peringatan — perbaiki yang ✗ dulu.`
    : warn ? `sehat, ${warn} peringatan.` : 'semua sehat.';
  const lines = rows.map(r => `${r.mark} ${r.label}${r.detail ? ' — ' + r.detail : ''}`);
  lines.push('— ' + summary);
  return { rows, bad, warn, summary, text: lines.join('\n') };
}

module.exports = { runDoctor };
