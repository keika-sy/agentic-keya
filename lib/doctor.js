'use strict';
// /doctor (v0.25.0): cek keokan config/provider/skills/lingkungan.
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
    rows.push(check(true, 'config readable + JSON valid', configPath.replace(os.homedir(), '~')));
  } catch (e) {
    if (e.code === 'ENOENT') rows.push(check(null, 'config not created yet', 'run keya provider add'));
    else rows.push(check(false, 'config broken', copy.humanError(e)));
  }

  const provider = cfg && cfg.provider;
  const p = store && store.providers && provider ? store.providers[provider] : null;
  const noProvider = !cfg || cfg.providerConfigured === false;
  if (noProvider) {
    rows.push(check(false, 'provider not configured', 'add first: keya provider add'));
  } else if (store) {
    rows.push(p
      ? check(true, `provider active "${provider}" exists in config`)
      : check(false, `provider active "${provider || '-'}" not in config`));
  }

  // Alamat API valid (provider contoh tidak dinilai seolah config).
  let urlOk = false;
  if (!noProvider) {
    try {
      const u = new URL(String((cfg && cfg.baseURL) || ''));
      urlOk = u.protocol === 'http:' || u.protocol === 'https:';
      rows.push(check(urlOk, 'API URL valid', redactUrl(cfg.baseURL)));
    } catch {
      rows.push(check(false, 'invalid API URL', redactUrl(String((cfg && cfg.baseURL) || '(empty)'))));
    }
    rows.push(cfg && cfg.apiKey
      ? check(true, 'API key filled')
      : check(null, 'API key empty', 'local provider without a key can still run'));
    // Parameter generasi per provider: yang sah disebut, yang rusak
    // diperingatkan (tidak diteruskan ke provider).
    if (p) {
      const params = normalizeProviderParams(p);
      const problems = providerParamsProblems(p);
      if (problems.length) rows.push(check(null, 'provider parameters problematic', problems.join('; ')));
      else if (Object.keys(params).length) {
        rows.push(check(true, 'parameter provider', Object.entries(params).map(([k, v]) => `${k}=${v}`).join(' · ')));
      }
    }
  }

  // Ketahanan jaringan (v0.33.0): cadangan failover yang sah/bermasalah,
  // budget token session, antre offline. Read-only, tanpa kunci.
  if (cfg) {
    const names = resilience.fallbackNames(cfg);
    const problems = resilience.fallbackProblems(cfg);
    if (names.length) rows.push(check(true, 'fallback provider failover', names.join(' → ')));
    if (problems.length) rows.push(check(null, 'fallback providers problematic', problems.join('; ')));
    // Combo models (v0.62.0): combo active + anggota bermasalah
    // (provider terdelete/model hilang) dilaporkan jujur.
    const combos = comboLib.normalizeCombos(cfg.combos);
    if (Object.keys(combos).length) {
      rows.push(check(true, 'combo models',
        Object.keys(combos).map(n => `${n} [${combos[n].strategy}]`).join(', ')
        + (cfg.activeCombo ? ` · active: ${cfg.activeCombo}` : ' · none active')
        + (cfg.comboEnvBlocked ? ` · "${cfg.comboEnvBlocked}" stored active tapi env KEYA_MODEL/KEYA_PROVIDER menang this session` : '')));
      const comboProblems = comboLib.comboProblems(cfg);
      if (comboProblems.length) rows.push(check(null, 'combos problematic', comboProblems.join('; ')));
    }
    if (cfg.tokenBudget) rows.push(check(true, 'budget tokens session', `${copy.fmtInt(cfg.tokenBudget)} tokens (/budget)`));
    if (cfg.swarm && cfg.swarm.enabled) rows.push(check(true, 'mode swarm automatic', `active, max ${cfg.swarm.maxAgents} lane parallel (/swarm)`));
    const queue = resilience.loadQueue(path.join(keyaDir(), 'queue.json'));
    if (queue.error) rows.push(check(null, 'offline queue problematic', queue.error));
    else if (queue.items.length) rows.push(check(null, 'offline queued prompts', `${copy.fmtInt(queue.items.length)} waiting for connection (/queue)`));
  }

  // Provider bisa dihubungi + model active ada di daftar.
  if (urlOk && fetchModelsImpl) {
    try {
      // Limits waktu ditegakkan di sini juga (temuan 26): implementasi
      // fetch yang mengabaikan timeoutMs / menggantung tidak boleh
      // menggantung /doctor; Ctrl+C (signal) membatalkan penantian.
      // Timer + listener abort WAJIB dibersihkan saat fetch menang:
      // dulu timer 5s tertinggal dan menahan proses tetap hidup
      // sesudah /doctor done (keya doctor terasa menggantung).
      let doctorTimer = null;
      let onDoctorAbort = null;
      const models = await Promise.race([
        Promise.resolve().then(() => fetchModelsImpl(cfg, { timeoutMs, signal })),
        new Promise((_, reject) => {
          doctorTimer = setTimeout(() => reject(new Error(`timeout ${copy.fmtDurationMs(timeoutMs)} waiting for provider`)), timeoutMs);
          if (signal) {
            onDoctorAbort = () => reject(Object.assign(new Error('cancelled (Ctrl+C)'), { name: 'AbortError' }));
            if (signal.aborted) onDoctorAbort();
            else signal.addEventListener('abort', onDoctorAbort, { once: true });
          }
        }),
      ]).finally(() => {
        if (doctorTimer) clearTimeout(doctorTimer);
        if (signal && onDoctorAbort) signal.removeEventListener('abort', onDoctorAbort);
      });
      rows.push(check(true, 'provider reachable', `${copy.fmtInt(models.length)} model`));
      if (models.length && cfg.model) {
        rows.push(models.includes(cfg.model)
          ? check(true, `model active "${cfg.model}" in provider list`)
          : check(null, `model active "${cfg.model}" not in provider list`, 'may still run; check /model'));
      }
    } catch (e) {
      rows.push(check(null, 'provider unreachable', redactUrlsInText(copy.humanError(e)) + ' (offline/provider down — not a config verdict)'));
    }
  }

  // Skills global + project.
  try {
    const res = skillsLib.discoverSkills({ cwd });
    const globalCount = res.skills.filter(s => s.source === 'global').length;
    const projectCount = res.skills.filter(s => s.source === 'project').length;
    rows.push(check(true, 'skills folder readable', `global ${copy.fmtInt(globalCount)} · project ${copy.fmtInt(projectCount)}`));
    if (res.problems && res.problems.length) {
      rows.push(check(null, `${copy.fmtInt(res.problems.length)} skill problematic skipped`, res.problems.map(x => x.name).join(', ')));
    }
  } catch (e) {
    rows.push(check(null, 'skills unreadable', copy.humanError(e)));
  }

  // Agent (subagent) global + project + status trust (v0.27.0).
  try {
    const res = agentsLib.discoverAgents({ cwd, home });
    const g = res.agents.filter(a => a.source === 'global').length;
    const pr = res.agents.filter(a => a.source === 'project').length;
    const untrusted = res.agents.filter(a => a.source === 'project' && !a.trusted);
    rows.push(check(untrusted.length ? null : true, 'agent installed',
      `global ${g} · project ${pr}` + (res.agents.length ? ' — ' + res.agents.map(a => a.name).join(', ') : '') +
      (untrusted.length ? ` · untrusted: ${untrusted.map(a => a.name).join(', ')} (/trust agents/<name>)` : '')));
    if (res.problems.length) {
      rows.push(check(null, `${copy.fmtInt(res.problems.length)} agent problematic skipped`, res.problems.map(x => x.name).join(', ')));
    }
  } catch (e) {
    rows.push(check(null, 'agents unreadable', copy.humanError(e)));
  }

  // Hooks global + project + status trust (v0.27.0).
  try {
    const res = hooksLib.discoverHooks({ cwd, home });
    const g = res.hooks.filter(h => h.source === 'global').length;
    const pr = res.hooks.filter(h => h.source === 'project').length;
    const untrustedFile = res.files.find(f => f.source === 'project' && !f.trusted && f.count > 0);
    rows.push(check(untrustedFile ? null : true, 'hook installed',
      `global ${g} · project ${pr}` +
      (untrustedFile ? ' · project hooks untrusted, not run (/trust hooks)' : '')));
    if (res.problems.length) {
      rows.push(check(null, `${copy.fmtInt(res.problems.length)} hook problematic skipped`, res.problems.map(x => x.reason).join('; ')));
    }
  } catch (e) {
    rows.push(check(null, 'hooks unreadable', copy.humanError(e)));
  }

  // Server MCP global + project + status trust (v0.29.0). Doctor
  // TIDAK men-start server apa pun — hanya config + trust dibaca.
  try {
    const res = mcpLib.discoverMcp({ cwd, home });
    const g = res.servers.filter(x => x.source === 'global').length;
    const pr = res.servers.filter(x => x.source === 'project').length;
    const untrusted = res.servers.filter(x => x.source === 'project' && !x.trusted);
    rows.push(check(untrusted.length ? null : true, 'MCP server installed',
      `global ${g} · project ${pr}` + (res.servers.length ? ' — ' + res.servers.map(x => x.name).join(', ') : '') +
      (untrusted.length ? ` · untrusted: ${untrusted.map(x => x.name).join(', ')} (/trust mcp/<name>)` : '') +
      (() => {
        const oauthServers = res.servers.filter(x => x.oauth);
        if (!oauthServers.length) return '';
        const oauthLib = require('./mcp-oauth');
        return ' · OAuth: ' + oauthServers.map(x => {
          const st = oauthLib.oauthStatus(x, home).state;
          return x.name + '=' + (st === 'valid' ? 'login' : st === 'expired-refresh' ? 'auto-refresh' : 'not-logged-in (/mcp login ' + x.name + ')');
        }).join(', ');
      })()));
    if (res.problems.length) {
      rows.push(check(null, `${res.problems.length} config MCP problematic skipped`, res.problems.map(x => x.reason).join('; ')));
    }
  } catch (e) {
    rows.push(check(null, 'MCP unreadable', copy.humanError(e)));
  }

  // Node.
  const major = parseInt(process.versions.node.split('.')[0], 10);
  rows.push(check(major >= 13, `Node ${process.versions.node}`, major >= 13 ? 'supported (≥ 13)' : 'needs ≥ 13'));

  // cwd bisa ditulis.
  try {
    fs.accessSync(cwd, fs.constants.W_OK);
    rows.push(check(true, 'project folder writable', cwd));
  } catch {
    rows.push(check(false, 'project folder not writable', cwd));
  }

  // git ada/tidak.
  try {
    const r = spawnSync('git', ['--version'], { encoding: 'utf8', timeout: 3000, env: childEnv() });
    rows.push(r.status === 0
      ? check(true, 'git available', String(r.stdout || '').trim().replace(/^git version /, 'version '))
      : check(null, 'git unavailable', 'git_status/git_diff tools will not run'));
  } catch {
    rows.push(check(null, 'git unavailable', 'git_status/git_diff tools will not run'));
  }

  const bad = rows.filter(r => r.mark === '✗').length;
  const warn = rows.filter(r => r.mark === '⚠').length;
  const summary = bad
    ? `${bad} problems, ${warn} warnings — fix the ✗ ones first.`
    : warn ? `${warn} warnings — nothing failed.` : 'all ok.';
  const paintMark = (m) => m === '✓' ? C.green(m) : m === '✗' ? C.red(m) : C.yellow(m);
  const lines = rows.map(r => `${paintMark(r.mark)} ${r.label}${r.detail ? ' — ' + C.dim(r.detail) : ''}`);
  lines.push('— ' + (bad ? C.red(summary) : warn ? C.yellow(summary) : C.green(summary)));
  return { rows, bad, warn, summary, text: lines.join('\n') };
}

module.exports = { runDoctor };
