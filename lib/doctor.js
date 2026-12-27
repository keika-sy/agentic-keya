'use strict';
// /doctor (v0.25.0): cek kesehatan config/provider/skills/lingkungan.
// Read-only, tidak mengubah apa pun, apiKey TIDAK pernah dicetak
// (hanya terisi/tidak). Offline = ⚠ jujur, bukan ✗ palsu.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { childEnv } = require('./env');
const skillsLib = require('./skills');
const agentsLib = require('./agents');
const hooksLib = require('./hooks');
const mcpLib = require('./mcp');
const { redactUrl, redactUrlsInText } = require('./redact');
const copy = require('./copy');
const { normalizeProviderParams, providerParamsProblems } = require('./config');
const resilience = require('./resilience');
const comboLib = require('./combo');
const { C } = require('./ui');

function keyaDir() { return path.join(process.env.HOME || os.homedir(), '.keya'); }

function check(ok, label, detail = '') {
  return { mark: ok === true ? '✓' : ok === false ? '✗' : '⚠', label, detail };
}

// fetchModelsImpl(cfg, {timeoutMs}) -> Promise<string[]> (disuntik dari
// agent.js supaya tidak ada sirkular; test menyuntik mock).
async function runDoctor({ cfg, cwd, home, fetchModelsImpl = null, timeoutMs = 5000, signal = null } = {}) {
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
    else rows.push(check(false, 'config rusak', copy.humanError(e)));
  }

  const provider = cfg && cfg.provider;
  const p = store && store.providers && provider ? store.providers[provider] : null;
  const noProvider = !cfg || cfg.providerConfigured === false;
  if (noProvider) {
    rows.push(check(false, 'provider belum terkonfigurasi', 'tambahkan dulu: keya provider add'));
  } else if (store) {
    rows.push(p
      ? check(true, `provider aktif "${provider}" ada di config`)
      : check(false, `provider aktif "${provider || '-'}" tidak ada di config`));
  }

  // Alamat API valid (provider contoh tidak dinilai seolah config).
  let urlOk = false;
  if (!noProvider) {
    try {
      const u = new URL(String((cfg && cfg.baseURL) || ''));
      urlOk = u.protocol === 'http:' || u.protocol === 'https:';
      rows.push(check(urlOk, 'alamat API valid', redactUrl(cfg.baseURL)));
    } catch {
      rows.push(check(false, 'alamat API tidak valid', redactUrl(String((cfg && cfg.baseURL) || '(kosong)'))));
    }
    rows.push(cfg && cfg.apiKey
      ? check(true, 'kunci API terisi')
      : check(null, 'kunci API kosong', 'provider lokal tanpa kunci tetap bisa jalan'));
    // Parameter generasi per provider: yang sah disebut, yang rusak
    // diperingatkan (tidak diteruskan ke provider).
    if (p) {
      const params = normalizeProviderParams(p);
      const problems = providerParamsProblems(p);
      if (problems.length) rows.push(check(null, 'parameter provider bermasalah', problems.join('; ')));
      else if (Object.keys(params).length) {
        rows.push(check(true, 'parameter provider', Object.entries(params).map(([k, v]) => `${k}=${v}`).join(' · ')));
      }
    }
  }

  // Ketahanan jaringan (v0.33.0): cadangan failover yang sah/bermasalah,
  // budget token sesi, antre offline. Read-only, tanpa kunci.
  if (cfg) {
    const names = resilience.fallbackNames(cfg);
    const problems = resilience.fallbackProblems(cfg);
    if (names.length) rows.push(check(true, 'provider cadangan failover', names.join(' → ')));
    if (problems.length) rows.push(check(null, 'provider cadangan bermasalah', problems.join('; ')));
    // Combo models (v0.62.0): combo aktif + anggota bermasalah
    // (provider terhapus/model hilang) dilaporkan jujur.
    const combos = comboLib.normalizeCombos(cfg.combos);
    if (Object.keys(combos).length) {
      rows.push(check(true, 'combo models',
        Object.keys(combos).map(n => `${n} [${combos[n].strategy}]`).join(', ')
        + (cfg.activeCombo ? ` · aktif: ${cfg.activeCombo}` : ' · tidak ada yang aktif')
        + (cfg.comboEnvBlocked ? ` · "${cfg.comboEnvBlocked}" tersimpan aktif tapi env KEYA_MODEL/KEYA_PROVIDER menang sesi ini` : '')));
      const comboProblems = comboLib.comboProblems(cfg);
      if (comboProblems.length) rows.push(check(null, 'combo bermasalah', comboProblems.join('; ')));
    }
    if (cfg.tokenBudget) rows.push(check(true, 'budget tokens sesi', `${copy.fmtInt(cfg.tokenBudget)} tokens (/budget)`));
    if (cfg.swarm && cfg.swarm.enabled) rows.push(check(true, 'mode swarm otomatis', `aktif, maks ${cfg.swarm.maxAgents} lane paralel (/swarm)`));
    const queue = resilience.loadQueue(path.join(keyaDir(), 'queue.json'));
    if (queue.error) rows.push(check(null, 'antre offline bermasalah', queue.error));
    else if (queue.items.length) rows.push(check(null, 'prompt antre offline', `${copy.fmtInt(queue.items.length)} menunggu koneksi (/queue)`));
  }

  // Provider bisa dihubungi + model aktif ada di daftar.
  if (urlOk && fetchModelsImpl) {
    try {
      // Batas waktu ditegakkan di sini juga (temuan 26): implementasi
      // fetch yang mengabaikan timeoutMs / menggantung tidak boleh
      // menggantung /doctor; Ctrl+C (signal) membatalkan penantian.
      // Timer + listener abort WAJIB dibersihkan saat fetch menang:
      // dulu timer 5 dtk tertinggal dan menahan proses tetap hidup
      // sesudah /doctor selesai (keya doctor terasa menggantung).
      let doctorTimer = null;
      let onDoctorAbort = null;
      const models = await Promise.race([
        Promise.resolve().then(() => fetchModelsImpl(cfg, { timeoutMs, signal })),
        new Promise((_, reject) => {
          doctorTimer = setTimeout(() => reject(new Error(`batas waktu ${copy.fmtDurationMs(timeoutMs)} menunggu provider`)), timeoutMs);
          if (signal) {
            onDoctorAbort = () => reject(Object.assign(new Error('dibatalkan (Ctrl+C)'), { name: 'AbortError' }));
            if (signal.aborted) onDoctorAbort();
            else signal.addEventListener('abort', onDoctorAbort, { once: true });
          }
        }),
      ]).finally(() => {
        if (doctorTimer) clearTimeout(doctorTimer);
        if (signal && onDoctorAbort) signal.removeEventListener('abort', onDoctorAbort);
      });
      rows.push(check(true, 'provider bisa dihubungi', `${copy.fmtInt(models.length)} model`));
      if (models.length && cfg.model) {
        rows.push(models.includes(cfg.model)
          ? check(true, `model aktif "${cfg.model}" ada di daftar provider`)
          : check(null, `model aktif "${cfg.model}" tidak ada di daftar provider`, 'mungkin tetap jalan; cek /model'));
      }
    } catch (e) {
      rows.push(check(null, 'provider tidak terhubungi', redactUrlsInText(copy.humanError(e)) + ' (offline/provider mati — bukan vonis config)'));
    }
  }

  // Skills global + project.
  try {
    const res = skillsLib.discoverSkills({ cwd });
    const globalCount = res.skills.filter(s => s.source === 'global').length;
    const projectCount = res.skills.filter(s => s.source === 'project').length;
    rows.push(check(true, 'folder skills terbaca', `global ${copy.fmtInt(globalCount)} · project ${copy.fmtInt(projectCount)}`));
    if (res.problems && res.problems.length) {
      rows.push(check(null, `${copy.fmtInt(res.problems.length)} skill bermasalah dilewati`, res.problems.map(x => x.name).join(', ')));
    }
  } catch (e) {
    rows.push(check(null, 'skills tidak terbaca', copy.humanError(e)));
  }

  // Agent (subagent) global + project + status trust (v0.27.0).
  try {
    const res = agentsLib.discoverAgents({ cwd, home });
    const g = res.agents.filter(a => a.source === 'global').length;
    const pr = res.agents.filter(a => a.source === 'project').length;
    const untrusted = res.agents.filter(a => a.source === 'project' && !a.trusted);
    rows.push(check(untrusted.length ? null : true, 'agent terpasang',
      `global ${g} · project ${pr}` + (res.agents.length ? ' — ' + res.agents.map(a => a.name).join(', ') : '') +
      (untrusted.length ? ` · belum dipercaya: ${untrusted.map(a => a.name).join(', ')} (/trust agents/<nama>)` : '')));
    if (res.problems.length) {
      rows.push(check(null, `${copy.fmtInt(res.problems.length)} agent bermasalah dilewati`, res.problems.map(x => x.name).join(', ')));
    }
  } catch (e) {
    rows.push(check(null, 'agent tidak terbaca', copy.humanError(e)));
  }

  // Hooks global + project + status trust (v0.27.0).
  try {
    const res = hooksLib.discoverHooks({ cwd, home });
    const g = res.hooks.filter(h => h.source === 'global').length;
    const pr = res.hooks.filter(h => h.source === 'project').length;
    const untrustedFile = res.files.find(f => f.source === 'project' && !f.trusted && f.count > 0);
    rows.push(check(untrustedFile ? null : true, 'hook terpasang',
      `global ${g} · project ${pr}` +
      (untrustedFile ? ' · hooks project belum dipercaya, tidak jalan (/trust hooks)' : '')));
    if (res.problems.length) {
      rows.push(check(null, `${copy.fmtInt(res.problems.length)} hook bermasalah dilewati`, res.problems.map(x => x.reason).join('; ')));
    }
  } catch (e) {
    rows.push(check(null, 'hooks tidak terbaca', copy.humanError(e)));
  }

  // Server MCP global + project + status trust (v0.29.0). Doctor
  // TIDAK men-start server apa pun — hanya config + trust dibaca.
  try {
    const res = mcpLib.discoverMcp({ cwd, home });
    const g = res.servers.filter(x => x.source === 'global').length;
    const pr = res.servers.filter(x => x.source === 'project').length;
    const untrusted = res.servers.filter(x => x.source === 'project' && !x.trusted);
    rows.push(check(untrusted.length ? null : true, 'server MCP terpasang',
      `global ${g} · project ${pr}` + (res.servers.length ? ' — ' + res.servers.map(x => x.name).join(', ') : '') +
      (untrusted.length ? ` · belum dipercaya: ${untrusted.map(x => x.name).join(', ')} (/trust mcp/<nama>)` : '') +
      (() => {
        const oauthServers = res.servers.filter(x => x.oauth);
        if (!oauthServers.length) return '';
        const oauthLib = require('./mcp-oauth');
        return ' · OAuth: ' + oauthServers.map(x => {
          const st = oauthLib.oauthStatus(x, home).state;
          return x.name + '=' + (st === 'valid' ? 'login' : st === 'expired-refresh' ? 'refresh-otomatis' : 'belum-login (/mcp login ' + x.name + ')');
        }).join(', ');
      })()));
    if (res.problems.length) {
      rows.push(check(null, `${res.problems.length} config MCP bermasalah dilewati`, res.problems.map(x => x.reason).join('; ')));
    }
  } catch (e) {
    rows.push(check(null, 'MCP tidak terbaca', copy.humanError(e)));
  }

  // Node.
  const major = parseInt(process.versions.node.split('.')[0], 10);
  rows.push(check(major >= 13, `Node ${process.versions.node}`, major >= 13 ? 'didukung (≥ 13)' : 'butuh ≥ 13'));

  // cwd bisa ditulis.
  try {
    fs.accessSync(cwd, fs.constants.W_OK);
    rows.push(check(true, 'folder project bisa ditulis', cwd));
  } catch {
    rows.push(check(false, 'folder project tidak bisa ditulis', cwd));
  }

  // git ada/tidak.
  try {
    const r = spawnSync('git', ['--version'], { encoding: 'utf8', timeout: 3000, env: childEnv() });
    rows.push(r.status === 0
      ? check(true, 'git tersedia', String(r.stdout || '').trim().replace(/^git version /, 'versi '))
      : check(null, 'git tidak tersedia', 'tool git_status/git_diff tidak akan jalan'));
  } catch {
    rows.push(check(null, 'git tidak tersedia', 'tool git_status/git_diff tidak akan jalan'));
  }

  const bad = rows.filter(r => r.mark === '✗').length;
  const warn = rows.filter(r => r.mark === '⚠').length;
  const summary = bad
    ? `${bad} masalah, ${warn} peringatan — perbaiki yang ✗ dulu.`
    : warn ? `${warn} peringatan — tidak ada yang gagal.` : 'semua sehat.';
  const paintMark = (m) => m === '✓' ? C.green(m) : m === '✗' ? C.red(m) : C.yellow(m);
  const lines = rows.map(r => `${paintMark(r.mark)} ${r.label}${r.detail ? ' — ' + C.dim(r.detail) : ''}`);
  lines.push('— ' + (bad ? C.red(summary) : warn ? C.yellow(summary) : C.green(summary)));
  return { rows, bad, warn, summary, text: lines.join('\n') };
}

module.exports = { runDoctor };
