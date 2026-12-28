'use strict';
// Picker interactive /theme, /skills, /agents, /commands, /trust
// (v0.60.0) + /mcp, /fallback, /rewind (+/checkpoint daftar, /rollback),
// /todo, /jobs, /queue (v0.61.0): memakai komponen filter bersama
// yang sama dengan /models dan /sessions (lib/prompt.js
// createFilterState di mode simpel, waitFilterPicker di dashboard)
// — panah ↑↓/j/k, type to filter, PgUp/PgDn, Enter, Esc, Ctrl+D
// untuk delete/cancel dengan konfirmasi berbawaan Cancel. Pipa/non-TTY
// tidak lewat sini: processSlash tetap mencetak daftar teks lama.
//
// pick(opts) = callback platform, hasil { value, action?,
// cancelled?, summarized? } (bentuk sama seperti cli-model).
// askText({label, hint}) = isian satu lines untuk argumen command,
// hasil { value } | { cancelled }.
const path = require('path');
const ui = require('./ui');
const copy = require('./copy');
const skillsLib = require('./skills');
const agentsLib = require('./agents');
const commandsLib = require('./commands');
const trustLib = require('./trust');
const mcpLib = require('./mcp');
const todoLib = require('./todo');
const jobsLib = require('./jobs');
const checkpointLib = require('./checkpoint');
const sessionsLib = require('./sessions');
const resilience = require('./resilience');
const { loadStore, configuredProviderNames, normalizeFallbackProviders } = require('./config');
const { redactUrl } = require('./redact');
const { BUILTIN_SLASH } = require('./cli-help');
const { projectTrustItems, getMcp, getTodos } = require('./cli-project');
const { ctxSnapshots, saveCtxSession } = require('./cli-session');
const { applyTheme, loadManualSkill, normalizePickResult, persistSetting, providerCatalog, applyComboSelection, deactivateCombo, tampilanItems, applyUIToggle } = require('./cli-model');
const comboLib = require('./combo');
const { sanitizeTerminalText } = require('./frontmatter');
const { cutWord, clipMiddle } = require('./brief');

const one = (v) => sanitizeTerminalText(String(v == null ? '' : v)).replace(/\s+/g, ' ').trim();

// Pratinjau isi untuk tampilan detail picker: lines pertama saja,
// tiap lines dibatasi, sisa disebut jujur. Teks disanitasi supaya
// isi file pihak ketiga tidak memalsukan tampilan picker.
function previewLines(body, maxLines = 12) {
  const all = sanitizeTerminalText(String(body || '')).split('\n');
  const shown = all.slice(0, maxLines).map(l => cutWord(l.replace(/\t/g, '  '), 160));
  if (all.length > maxLines) {
    shown.push(`… ${copy.fmtInt(all.length - maxLines)} more lines not shown`);
  }
  return shown;
}

// Konfirmasi picker bersama: bawaan Cancel (initial menunjuk Cancel),
// Esc = cancel. detail tampil sebagai notice di atas pilihan.
async function confirmPick(pick, { title, yesLabel, detail = '' }) {
  const conf = normalizePickResult(await pick({
    title,
    items: [
      { label: yesLabel, value: 'y' },
      { label: 'Cancel', value: 'n', hint: 'no changes' },
    ],
    initial: 1,
    allowManual: false,
    notice: detail,
  }));
  return !conf.cancelled && conf.value === 'y';
}

// --- 1. /theme: pratinjau langsung, Enter save, Esc pulihkan ---
async function chooseThemeInteractive(ctx, pick) {
  const original = ui.getTheme();
  let applied = false;
  try {
    const result = normalizePickResult(await pick({
      title: 'Select theme (live preview)',
      items: ui.THEMES.map(t => ({
        label: ui.THEME_LABELS[t] || t,
        value: t,
        active: t === original,
        search: t,
        summaryLabel: t,
      })),
      initial: Math.max(0, ui.THEMES.indexOf(original)),
      allowManual: false,
      enterLabel: 'apply',
      // Sorotan bergerak = tema langsung berubah di layar, TANPA
      // menyimpan ke config dan tanpa mengubah cfg.theme.
      onHighlight: (value) => { if (value) ui.setTheme(value); },
    }));
    if (result.cancelled || !ui.normalizeThemeName(result.value)) {
      return { output: `[theme picker cancelled — theme stays ${original}]`, summarized: true };
    }
    applied = true;
    return { output: applyTheme(result.value, ctx), summarized: true, compactHeader: true };
  } finally {
    // Esc/Ctrl+C/error: tema semula kembali persis seperti sebelum
    // picker dibuka (pratinjau tidak meninggalkan bekas).
    if (!applied) ui.setTheme(original);
  }
}

// --- 2. /skills: Enter detail, Ctrl+D delete skill global ---
function skillDetailText(skill, untrusted) {
  const lines = [
    `${skill.name} [${skill.source}]${skill.version ? ' v' + one(skill.version) : ''}`,
    skill.description ? one(skill.description) : '(no description)',
    'file: ' + clipMiddle(String(skill.path || ''), 72),
  ];
  if (untrusted) {
    lines.push('untrusted — inactive, cannot load; allow: /trust skills/' + skill.name);
  }
  try {
    const body = skillsLib.loadSkillBody(skill).body;
    lines.push('', ...previewLines(body));
  } catch (e) {
    lines.push('', '(cannot read content: ' + e.message + ')');
  }
  return lines.join('\n');
}

async function chooseSkillInteractive(ctx, pick) {
  let notice = '';
  for (;;) {
    const result = skillsLib.discoverSkills({ cwd: ctx.cwd });
    const entries = [
      ...result.skills.map(s => ({ skill: s, untrusted: false })),
      ...(result.untrusted || []).map(s => ({ skill: s, untrusted: true })),
    ];
    if (!entries.length) {
      return { output: notice || skillsLib.formatSkillList(result, { color: true }), summarized: !!notice };
    }
    const picked = normalizePickResult(await pick({
      title: 'Select skill',
      items: entries.map(({ skill: s, untrusted }) => ({
        label: s.name,
        value: { skill: s, untrusted },
        hint: `[${s.source}]${untrusted ? ' untrusted' : ''} ${s.description ? one(s.description) : ''}`,
        search: `${s.source} ${s.description || ''}`,
        summaryLabel: s.name,
      })),
      initial: 0,
      allowManual: false,
      deleteAction: true,
      enterLabel: 'detail',
      notice,
    }));
    notice = '';
    if (picked.cancelled) return { output: '[skills picker cancelled]', summarized: true };
    const entry = picked.value && picked.value.skill ? picked.value
      : (picked.value && picked.value.value && picked.value.value.skill ? picked.value.value : null);
    if (!entry) return { output: '[skills picker cancelled]', summarized: true };
    const { skill, untrusted } = entry;
    const action = picked.action || (picked.value && picked.value.action);
    if (action === 'delete') {
      // Hanya skill global yang boleh didelete dari picker (jalur
      // removeSkill yang sama dengan `keya skill remove`); skill
      // project milik folder project, tidak disentuh dari sini.
      if (skill.source !== 'global' || untrusted) {
        notice = `⚠ skill ${skill.name} is a project skill — not deleted here; delete folder manually, or turn off: /trust matikan skills/${skill.name}`;
        continue;
      }
      const dest = path.join(skillsLib.globalSkillsDir(), skill.name);
      if (path.resolve(skill.dir || '') !== path.resolve(dest)) {
        notice = `⚠ skill ${skill.name} folder name differs (${skill.dir}) — not deleted here; delete that folder manually`;
        continue;
      }
      const ok = await confirmPick(pick, {
        title: `Delete skill ${skill.name}?`,
        yesLabel: 'Yes, delete permanently',
        detail: [skill.description ? one(skill.description) : '(no description)',
          'folder: ' + clipMiddle(String(skill.dir), 72),
          'This global skill folder is permanently deleted.'].join('\n'),
      });
      if (!ok) { notice = 'Skill delete cancelled — nothing deleted.'; continue; }
      try {
        skillsLib.removeSkill(skill.name);
        notice = `✓ skill deleted: ${skill.name}`;
      } catch (e) {
        notice = '⚠ [delete skill] ' + e.message;
      }
      continue;
    }
    // Enter = detail: pratinjau isi + aksi muat/isi penuh/kembali.
    const detailItems = untrusted
      ? [{ label: 'Back to list', value: 'back' }]
      : [
        { label: 'Load this skill', value: 'load', hint: 'from next turn' },
        { label: 'Show full content', value: 'full' },
        { label: 'Back to list', value: 'back' },
      ];
    const detail = normalizePickResult(await pick({
      title: 'Skill ' + skill.name,
      items: detailItems,
      initial: detailItems.length - 1,
      allowManual: false,
      notice: skillDetailText(skill, untrusted),
    }));
    if (detail.cancelled || detail.value === 'back') continue;
    if (detail.value === 'load') {
      return { output: loadManualSkill(ctx, skill.name), summarized: true };
    }
    if (detail.value === 'full') {
      try {
        const body = skillsLib.loadSkillBody(skill).body;
        const all = sanitizeTerminalText(body).split('\n');
        const cap = 500;
        const shown = all.slice(0, cap);
        if (all.length > cap) {
          shown.push(`… ${copy.fmtInt(all.length - cap)} more lines — full content: ${skill.path}`);
        }
        return { output: `[skill ${skill.name} · ${skill.source}]\n` + shown.join('\n'), summarized: true };
      } catch (e) {
        notice = '⚠ [skill] failed to load: ' + e.message;
        continue;
      }
    }
  }
}

// --- 3. /agents: Enter lihat definisi ringkas ---
function agentDetailText(agent) {
  const lines = [
    `${agent.name} [${agent.source}]`,
    agent.description ? one(agent.description) : '(no description)',
    [
      agent.provider ? 'provider=' + one(agent.provider) : null,
      agent.model ? 'model=' + clipMiddle(one(agent.model), 48) : null,
      agent.tools
        ? 'tools=' + (agent.tools.length ? agent.tools.map(one).join(', ') : '(none)')
        : 'safe default tools',
    ].filter(Boolean).join(' · '),
    'file: ' + clipMiddle(String(agent.path || ''), 72),
  ];
  if (agent.source === 'project' && !agent.trusted) {
    lines.push('untrusted — cannot delegate; allow: /trust agents/' + agent.name);
  }
  lines.push('', ...previewLines(agent.body));
  return lines.join('\n');
}

async function chooseAgentInteractive(ctx, pick) {
  let notice = '';
  for (;;) {
    const result = agentsLib.discoverAgents({ cwd: ctx.cwd });
    if (!result.agents.length) {
      return { output: notice || agentsLib.formatAgents(result), summarized: !!notice };
    }
    const picked = normalizePickResult(await pick({
      title: 'Select agent',
      items: result.agents.map(a => ({
        label: a.name,
        value: a,
        hint: `[${a.source}]${a.source === 'project' && !a.trusted ? ' untrusted' : ''} ${a.description ? one(a.description) : ''}`,
        search: `${a.source} ${a.description || ''} ${a.model || ''}`,
        summaryLabel: a.name,
      })),
      initial: 0,
      allowManual: false,
      enterLabel: 'definition',
      notice,
    }));
    notice = '';
    if (picked.cancelled || !picked.value || !picked.value.name) {
      return { output: '[agents picker cancelled]', summarized: true };
    }
    const agent = picked.value;
    const detail = normalizePickResult(await pick({
      title: 'Agent ' + agent.name,
      items: [{ label: 'Back to list', value: 'back' }],
      initial: 0,
      allowManual: false,
      notice: agentDetailText(agent),
    }));
    if (detail.cancelled || detail.value === 'back') continue;
  }
}

// --- 4. /commands: Enter running command terselect ---
function commandNeedsArgs(cmd) {
  return !!(cmd.argumentHint || /\$ARGUMENTS\b|\$[1-9]/.test(String(cmd.body || '')));
}

async function chooseCommandInteractive(ctx, pick, askText) {
  let notice = '';
  for (;;) {
    const result = commandsLib.discoverCommands({ cwd: ctx.cwd, builtinNames: BUILTIN_SLASH });
    const entries = [
      ...result.commands.map(c => ({ cmd: c, shadowed: false })),
      ...(result.untrusted || []).map(c => ({ cmd: c, shadowed: true })),
    ];
    if (!entries.length) {
      return { output: notice || commandsLib.formatCommands(result), summarized: !!notice };
    }
    const picked = normalizePickResult(await pick({
      title: 'Select command',
      items: entries.map(({ cmd: c, shadowed }) => ({
        label: '/' + c.name + (c.argumentHint ? ' ' + one(c.argumentHint) : ''),
        value: { cmd: c, shadowed },
        hint: `[${c.source}]${c.conflict ? ' builtin conflict' : shadowed || (c.source === 'project' && !c.trusted) ? ' untrusted' : ''} ${c.description ? one(c.description) : ''}`,
        search: `${c.source} ${c.description || ''}`,
        summaryLabel: '/' + c.name,
      })),
      initial: 0,
      allowManual: false,
      enterLabel: 'run',
      notice,
    }));
    notice = '';
    if (picked.cancelled) return { output: '[commands picker cancelled]', summarized: true };
    const entry = picked.value && picked.value.cmd ? picked.value : null;
    if (!entry) return { output: '[commands picker cancelled]', summarized: true };
    const { cmd, shadowed } = entry;
    if (cmd.conflict) {
      notice = `⚠ /${cmd.name} conflicts with builtin — builtin wins, this will not run`;
      continue;
    }
    if (shadowed) {
      notice = `⚠ /${cmd.name} project version untrusted, global stays on — allow: /trust commands/${cmd.name}`;
      continue;
    }
    let args = '';
    if (commandNeedsArgs(cmd)) {
      if (typeof askText !== 'function') {
        return { output: `[command /${cmd.name}] needs arguments${cmd.argumentHint ? ' ' + one(cmd.argumentHint) : ''} — type: /${cmd.name} <args>`, summarized: true };
      }
      const ans = await askText({
        label: `Arguments /${cmd.name}`,
        hint: (cmd.argumentHint ? one(cmd.argumentHint) + ' · ' : '')
          + (cmd.description ? one(cmd.description) : 'leave empty if not needed'),
      });
      if (!ans || ans.cancelled) {
        notice = `/${cmd.name} cancelled — command not run.`;
        continue;
      }
      args = String(ans.value || '').trim();
    }
    // Pemanggil running runSlash persis seperti user mengetiknya
    // (trust prompt, mode/model/agent frontmatter, giliran user) —
    // sesudah session picker ditutup, jadi prompt izin tidak bentrok
    // dengan stdin raw picker.
    return { output: '', runSlash: '/' + cmd.name + (args ? ' ' + args : ''), summarized: true };
  }
}

// --- 5. /trust: Enter/Ctrl+D cabut izin item active ---
const TRUST_KIND_LABELS = {
  commands: 'Command', rules: 'Rule', agents: 'Agent', hooks: 'Hook',
  skills: 'Skill', instruksi: 'Instructions', mcp: 'MCP server',
};
function trustDisplayName(kind, item) {
  return kind === 'hooks' ? 'hooks (hooks.json)' : `${kind}/${item.name}`;
}

async function chooseTrustInteractive(ctx, pick) {
  let notice = '';
  for (;;) {
    const active = projectTrustItems(ctx.cwd)
      .filter(({ item }) => item.trusted && !trustLib.isDenied(item.trustPath || item.path));
    if (!active.length) {
      return {
        output: notice || '[trust] no trusted/on project items here — full list: /trust; turn on: /trust nyalakan <kind>/<name>.',
        summarized: !!notice,
      };
    }
    const picked = normalizePickResult(await pick({
      title: 'Revoke project item trust',
      items: active.map(({ kind, item }) => ({
        label: trustDisplayName(kind, item),
        value: { kind, item },
        group: TRUST_KIND_LABELS[kind] || kind,
        hint: item.detail ? one(item.detail) : (item.description ? one(item.description) : 'active'),
        search: `${kind} ${item.name} ${item.detail || ''} ${item.path || ''}`,
        summaryLabel: trustDisplayName(kind, item),
      })),
      initial: 0,
      allowManual: false,
      deleteAction: true,
      deleteLabel: 'revoke',
      enterLabel: 'revoke',
      notice,
    }));
    notice = '';
    if (picked.cancelled) return { output: '[trust picker cancelled]', summarized: true };
    const entry = picked.value && picked.value.item ? picked.value
      : (picked.value && picked.value.value && picked.value.value.item ? picked.value.value : null);
    if (!entry) return { output: '[trust picker cancelled]', summarized: true };
    const { kind, item } = entry;
    // Info cukup SEBELUM cabut (pola audit v0.55): apa yang selama
    // ini diizinkan — perintah hook / command-URL MCP tampil apa
    // adanya (kredensial sudah diredaksi di trustItemDetail).
    const detail = [
      `${TRUST_KIND_LABELS[kind] || kind}: ${trustDisplayName(kind, item)} — on`,
      'file: ' + clipMiddle(String(item.path || ''), 72),
      item.description ? one(item.description) : null,
      item.detail ? one(item.detail) : null,
      'After revoke, inactive until turned on: /trust nyalakan '
        + `${kind}/${item.name}.`,
    ].filter(Boolean).join('\n');
    const ok = await confirmPick(pick, {
      title: `Revoke trust ${trustDisplayName(kind, item)}?`,
      yesLabel: 'Yes, revoke',
      detail,
    });
    if (!ok) { notice = 'Revoke cancelled — no changes.'; continue; }
    try {
      trustLib.recordUntrust(item.trustPath || item.path);
      notice = `✓ trust revoked: ${trustDisplayName(kind, item)} — off from next use; on again: /trust nyalakan ${kind}/${item.name}`;
    } catch (e) {
      notice = '⚠ [trust] failed to save: ' + e.message;
    }
  }
}

// --- Pembantu picker 6–10 (v0.61.0) ---
function fmtWhen(ts) {
  if (!ts) return 'time not recorded';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return 'time not recorded';
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
// Nilai item picker dibungkus {kind, ...}; dashboard/simpel sama.
function pickedEntry(picked, kind) {
  const v = picked && picked.value;
  if (v && typeof v === 'object' && v.kind === kind) return v;
  if (v && v.value && typeof v.value === 'object' && v.value.kind === kind) return v.value;
  return null;
}

// --- 6. /mcp: status server, Enter aksi kontekstual ---
function mcpStateText(s) {
  if (s.state === 'jalan') return `running · ${copy.fmtInt(s.tools.length)} tools`;
  if (s.state === 'belum-dipercaya') return 'untrusted — not started';
  if (s.state === 'error') return 'error: ' + one(s.error || 'unknown');
  return 'not started';
}
function mcpOauthText(s) {
  if (!s.oauth) return null;
  const o = s.oauth;
  if (o.state === 'valid') return `OAuth: logged in${o.expiresAt ? ' (expires ' + fmtWhen(o.expiresAt) + ', auto-refresh)' : ' (no expiry)'}${o.scope ? ' · scope: ' + one(o.scope) : ''}`;
  if (o.state === 'expired-refresh') return 'OAuth: token expired, auto-refresh on use';
  if (o.state === 'expired') return 'OAuth: token expired, no refresh — log in again';
  if (o.state === 'pending') return `OAuth: waiting for code — finish: /mcp login ${s.name} <redirect-url>`;
  return 'OAuth: not logged in';
}
function mcpDetailText(s) {
  const target = s.transport === 'http'
    ? redactUrl(String(s.url || ''))
    : `${s.command || ''}${s.args && s.args.length ? ' ' + s.args.join(' ') : ''}`;
  const lines = [
    `${s.name} [${s.source}] ${s.transport}`,
    clipMiddle(one(target), 96),
    'status: ' + mcpStateText(s) + ` · timeout ${s.timeout}s`,
  ];
  const oauth = mcpOauthText(s);
  if (oauth) lines.push(oauth);
  if (!s.trusted) {
    lines.push(`untrusted — server not started, login sends nothing; allow: /trust mcp/${s.name}`);
  }
  if (s.tools && s.tools.length) lines.push('tool: ' + previewLines(s.tools.join(', '), 4).join('\n'));
  lines.push('file: ' + clipMiddle(String(s.path || ''), 72));
  return lines.join('\n');
}

async function chooseMcpInteractive(ctx, pick) {
  const mgr = getMcp(ctx);
  const planMode = !!(ctx.gate && ctx.gate.mode === 'plan');
  let notice = '';
  for (;;) {
    // Sama seperti slash /mcp: mode plan hanya discovery (server
    // tidak di-start); selain itu ensure() men-start yang
    // terpercaya/global saja — untrusted tidak pernah jalan.
    if (planMode) mgr.discoveryOnly();
    else await mgr.ensure(ctx.slashSignal || null);
    const status = mgr.status();
    const discovery = mgr.discovery();
    if (!status.length) {
      return {
        output: notice || mcpLib.formatMcp(mgr) + (planMode ? '\n(plan mode: MCP servers not started)' : ''),
        summarized: !!notice,
      };
    }
    const problems = (discovery.problems || []).map(p => `⚠ ${p.name} [${p.source}]: ${one(p.reason)}`);
    const picked = normalizePickResult(await pick({
      title: 'MCP servers',
      items: status.map(s => ({
        label: s.name,
        value: { kind: 'mcp', name: s.name },
        hint: `[${s.source}] ${mcpStateText(s)}${s.oauth ? ' · ' + mcpOauthText(s).replace(/^OAuth: /, 'OAuth ') : ''}`,
        search: `${s.source} ${s.transport} ${s.state}`,
        summaryLabel: s.name,
      })),
      initial: 0,
      allowManual: false,
      enterLabel: 'actions',
      notice: [notice, ...problems, planMode ? '(plan mode: MCP servers not started)' : '']
        .filter(Boolean).join('\n'),
    }));
    notice = '';
    if (picked.cancelled) return { output: '[mcp picker cancelled]', summarized: true };
    const entry = pickedEntry(picked, 'mcp');
    const server = entry && status.find(s => s.name === entry.name);
    if (!server) return { output: '[mcp picker cancelled]', summarized: true };
    // Aksi kontekstual: login bila OAuth belum/expired dan server
    // dipercaya; logout bila token ada (termasuk login waiting);
    // selain itu detail saja. Login/logout dijalankan sebagai slash
    // persis seperti diketik (runSlash) sesudah session picker ditutup,
    // supaya URL otorisasi + wait redirect tidak bentrok stdin raw
    // picker dan cek plan/trust slash tetap berlaku apa adanya.
    const oauthState = server.oauth ? server.oauth.state : null;
    const canLogin = !!(server.oauth && server.trusted
      && (oauthState === 'none' || oauthState === 'expired'));
    const canLogout = !!(server.oauth
      && ['valid', 'expired-refresh', 'expired', 'pending'].includes(oauthState));
    const actionItems = [];
    if (canLogin) {
      actionItems.push({
        label: 'Login OAuth', value: 'login',
        hint: planMode ? 'denied in plan mode' : 'open auth URL in browser',
      });
    }
    if (canLogout) {
      actionItems.push({ label: 'Logout OAuth (revoke token)', value: 'logout' });
    }
    actionItems.push({ label: 'View detail', value: 'detail' });
    actionItems.push({ label: 'Back to list', value: 'back' });
    const action = normalizePickResult(await pick({
      title: 'MCP server ' + server.name,
      items: actionItems,
      initial: 0,
      allowManual: false,
      notice: mcpDetailText(server),
    }));
    if (action.cancelled || action.value === 'back') continue;
    if (action.value === 'detail') {
      const detail = normalizePickResult(await pick({
        title: 'MCP detail ' + server.name,
        items: [{ label: 'Back to list', value: 'back' }],
        initial: 0,
        allowManual: false,
        notice: mcpDetailText(server),
      }));
      if (detail.cancelled || detail.value === 'back') continue;
      continue;
    }
    if (action.value === 'login') {
      if (planMode) {
        notice = '[mcp login] denied: plan mode — OAuth login sends requests + opens browser. Switch with /build.';
        continue;
      }
      return { output: '', runSlash: '/mcp login ' + server.name, summarized: true };
    }
    if (action.value === 'logout') {
      const ok = await confirmPick(pick, {
        title: `Logout OAuth ${server.name}?`,
        yesLabel: 'Yes, revoke token',
        detail: [mcpDetailText(server),
          'Token deleted from ~/.keya/mcp-oauth.json and revoked if supported. Log in again: /mcp login ' + server.name + '.'].join('\n'),
      });
      if (!ok) { notice = 'Logout cancelled — token kept.'; continue; }
      return { output: '', runSlash: '/mcp logout ' + server.name, summarized: true };
    }
  }
}

// --- 7. /fallback: urutan fallback provider ---
async function chooseFallbackInteractive(ctx, pick) {
  const cfg = ctx.cfg;
  let notice = '';
  let focusName = null;
  let changed = false;
  const envNote = process.env.KEYA_FALLBACK_PROVIDERS !== undefined
    ? ' (note: env KEYA_FALLBACK_PROVIDERS wins next start)' : '';
  const saveOrder = (names) => {
    cfg.fallbackProviders = names;
    cfg.providers = loadStore(false).providers;
    changed = true;
    return persistSetting('fallbackProviders', names) + envNote;
  };
  for (;;) {
    const store = loadStore(false);
    const known = configuredProviderNames(store);
    const order = normalizeFallbackProviders(cfg.fallbackProviders)
      .filter(n => known.includes(n) && n !== cfg.provider);
    const problems = resilience.fallbackProblems(cfg);
    const modelOf = (n) => {
      const p = (store.providers || {})[n] || {};
      if (!p.baseURL || !p.model) return 'incomplete (baseURL/model empty) — skipped';
      return 'model ' + clipMiddle(one(p.model), 40);
    };
    const items = [];
    if (cfg.provider) {
      items.push({
        label: cfg.provider,
        value: { kind: 'fallback', role: 'active', name: cfg.provider },
        active: true,
        group: 'Provider on',
        hint: 'on — cannot be its own fallback',
        search: 'active',
        summaryLabel: cfg.provider,
      });
    }
    order.forEach((n, i) => items.push({
      label: `${i + 1}. ${n}`,
      value: { kind: 'fallback', role: 'cadangan', name: n },
      group: 'Fallback order',
      hint: modelOf(n),
      search: n,
      summaryLabel: n,
    }));
    for (const n of known) {
      if (n === cfg.provider || order.includes(n)) continue;
      items.push({
        label: n,
        value: { kind: 'fallback', role: 'tambah', name: n },
        group: 'Add fallback',
        hint: 'Enter adds at end · ' + modelOf(n),
        search: n,
        summaryLabel: n,
      });
    }
    if (!items.length) {
      return {
        output: notice || '[fallback] no providers configured — add one: /provider.',
        summarized: !!notice,
      };
    }
    const initial = Math.max(0, items.findIndex(it => it.value.name === focusName));
    const picked = normalizePickResult(await pick({
      title: 'Fallback providers',
      items,
      initial,
      allowManual: false,
      deleteAction: true,
      deleteLabel: 'delete',
      enterLabel: 'edit',
      notice: [notice, ...problems.map(p => '⚠ ' + p),
        order.length ? '' : 'No fallbacks yet — Enter a provider below to add.']
        .filter(Boolean).join('\n'),
    }));
    notice = '';
    if (picked.cancelled) {
      return {
        output: changed
          ? `[fallback] order: ${order.length ? order.join(' → ') : '(none)'} — active provider stays ${cfg.provider || '-'}`
          : '[fallback picker cancelled — order unchanged]',
        summarized: true,
      };
    }
    const entry = pickedEntry(picked, 'fallback');
    if (!entry) return { output: '[fallback picker cancelled]', summarized: true };
    focusName = entry.name;
    const action = picked.action || (picked.value && picked.value.action);
    if (action === 'delete') {
      if (entry.role !== 'cadangan') {
        notice = entry.role === 'active'
          ? `⚠ ${entry.name} is the active provider — not deleted here; switch via /provider.`
          : `⚠ ${entry.name} is not a fallback yet — nothing deleted.`;
        continue;
      }
      const next = order.filter(n => n !== entry.name);
      notice = `✓ ${entry.name} removed from fallbacks — ${saveOrder(next)}`;
      focusName = next[Math.min(order.indexOf(entry.name), next.length - 1)] || cfg.provider;
      continue;
    }
    if (entry.role === 'active') {
      notice = `${entry.name} is active — failover only after transient retries, that turn only; config unchanged.`;
      continue;
    }
    if (entry.role === 'tambah') {
      const next = [...order, entry.name];
      notice = `✓ ${entry.name} added as fallback #${next.length} — ${saveOrder(next)}`;
      continue;
    }
    // Cadangan terselect: naik/turun/delete dari submenu.
    const idx = order.indexOf(entry.name);
    const sub = normalizePickResult(await pick({
      title: `Fallback ${idx + 1}. ${entry.name}`,
      items: [
        { label: 'Move up', value: 'naik', hint: idx === 0 ? 'already top' : `becomes #${idx}` },
        { label: 'Move down', value: 'turun', hint: idx === order.length - 1 ? 'already bottom' : `becomes #${idx + 2}` },
        { label: 'Remove from fallbacks', value: 'delete' },
        { label: 'Back to list', value: 'back' },
      ],
      initial: 3,
      allowManual: false,
      notice: `Order now: ${order.join(' → ')} · active: ${cfg.provider || '-'}`,
    }));
    if (sub.cancelled || sub.value === 'back') continue;
    if (sub.value === 'delete') {
      const next = order.filter(n => n !== entry.name);
      notice = `✓ ${entry.name} removed from fallbacks — ${saveOrder(next)}`;
      focusName = next[Math.min(idx, next.length - 1)] || cfg.provider;
      continue;
    }
    const swapWith = sub.value === 'naik' ? idx - 1 : idx + 1;
    if (swapWith < 0 || swapWith >= order.length) {
      notice = `⚠ ${entry.name} already ${idx === 0 ? 'top' : 'bottom'} — order unchanged.`;
      continue;
    }
    const next = [...order];
    next[idx] = order[swapWith];
    next[swapWith] = entry.name;
    notice = `✓ fallback order: ${next.join(' → ')} — ${saveOrder(next)}`;
  }
}

// --- 8. /rewind + checkpoint: picker titik rollback ---
// Teks hasil rollback dipakai bersama slash /rollback (lazy require
// supaya tidak ada siklus muat cli-picker <-> cli-slash).
function rollbackText(r) {
  return require('./cli-slash').rollbackResultText(r);
}
function applyRewind(ctx, plan) {
  ctx.setMessages(plan.messages);
  ctx.snapshots = plan.snapshots;
  ctx.checkpointMarks = (ctx.checkpointMarks || []).filter(m => m.turn <= plan.toTurn);
  ctx.lastDiffs = [];
  ctx.ruleInjected = new Set();
  for (const m of plan.messages) {
    if (m.role === 'tool' && typeof m.content === 'string') {
      for (const hit of m.content.matchAll(/\[rule: ([A-Za-z0-9_-]+) \(/g)) ctx.ruleInjected.add(hit[1]);
    }
  }
  saveCtxSession(ctx, plan.messages);
}

async function chooseRewindInteractive(ctx, pick) {
  const planMode = !!(ctx.gate && ctx.gate.mode === 'plan');
  let notice = '';
  for (;;) {
    const msgs = ctx.getMessages();
    const fromTurn = sessionsLib.userTurns(msgs);
    const snaps = ctxSnapshots(ctx, msgs);
    const storedTs = new Map((ctx.snapshots || [])
      .filter(s => s && Number.isInteger(s.turn) && s.ts)
      .map(s => [s.turn, s.ts]));
    const userTexts = msgs.filter(m => m && m.role === 'user')
      .map(m => one(sessionsLib.messageText(m)));
    const checkpoints = checkpointLib.listCheckpoints()
      .filter(m => path.resolve(m.cwd || '') === path.resolve(ctx.cwd))
      .reverse(); // terbaru dulu
    const items = [];
    for (const snap of [...snaps].reverse()) {
      if (snap.turn >= fromTurn) continue; // titik sekarang bukan rollback
      const preview = snap.turn === 0
        ? 'session start (before first turn)'
        : (userTexts[snap.turn - 1] || '(no text)');
      items.push({
        label: `turn ${snap.turn}`,
        value: { kind: 'rewind', role: 'snapshot', turn: snap.turn },
        group: 'Chat (turn snapshots)',
        hint: `${fmtWhen(storedTs.get(snap.turn))} · ${preview}${snap.checkpointId ? ' · has file checkpoint' : ''}`,
        search: preview,
        summaryLabel: `turn ${snap.turn}`,
      });
    }
    for (const m of checkpoints) {
      items.push({
        label: m.name ? one(m.name) : m.id,
        value: { kind: 'rewind', role: 'checkpoint', id: m.id },
        group: 'File checkpoints (files only)',
        hint: `${fmtWhen(m.ts)} · ${copy.fmtInt((m.files || []).length)} files${m.auto ? ' · auto' : ''} · ${m.id}`,
        search: `${m.id} ${m.name || ''}`,
        summaryLabel: m.name ? one(m.name) : m.id,
      });
    }
    if (!items.length) {
      return {
        output: notice || '[rewind] no rollback points yet — no turns or file checkpoints here. Create: /checkpoint.',
        summarized: !!notice,
      };
    }
    const picked = normalizePickResult(await pick({
      title: 'Select rollback point',
      items,
      initial: 0,
      allowManual: false,
      enterLabel: 'select point',
      notice,
    }));
    notice = '';
    if (picked.cancelled) {
      return { output: '[rewind picker cancelled — nothing changed]', summarized: true };
    }
    const entry = pickedEntry(picked, 'rewind');
    if (!entry) return { output: '[rewind picker cancelled — nothing changed]', summarized: true };

    if (entry.role === 'checkpoint') {
      const manifest = checkpointLib.findCheckpoint(entry.id);
      if (!manifest) { notice = '⚠ checkpoint gone — list refreshed.'; continue; }
      if (planMode) {
        notice = '[rollback] denied: plan mode.';
        continue;
      }
      const rbPlan = checkpointLib.planRollback(ctx.cwd, manifest.id);
      if (rbPlan.error) { notice = '⚠ [rollback] ' + rbPlan.error; continue; }
      const detail = [
        `checkpoint ${manifest.id}${manifest.name ? ' (' + one(manifest.name) + ')' : ''} · ${fmtWhen(manifest.ts)}`,
        `Scope: files only (${copy.fmtInt((manifest.files || []).length)} files) — chat not rewound.`,
        ...previewLines(checkpointLib.formatRollbackPlan(rbPlan).join('\n'), 14),
        'Current state snapshotted first, so this can be undone.',
      ].join('\n');
      const ok = await confirmPick(pick, {
        title: 'Roll back files to here?',
        yesLabel: 'Yes, roll back files',
        detail,
      });
      if (!ok) { notice = 'Rollback cancelled — no files changed.'; continue; }
      return { output: rollbackText(checkpointLib.rollbackCheckpoint(ctx.cwd, manifest.id)), summarized: true };
    }

    // Titik snapshot percakapan.
    const n = fromTurn - entry.turn;
    const plan = sessionsLib.planRewind(msgs, ctxSnapshots(ctx, msgs), n);
    if (plan.error) { notice = '⚠ ' + plan.error; continue; }
    const checkpoint = plan.checkpointId ? checkpointLib.findCheckpoint(plan.checkpointId) : null;
    const rbPlan = checkpoint ? checkpointLib.planRollback(ctx.cwd, checkpoint.id) : null;
    const scopeLines = [
      `Point: turn ${plan.toTurn} · ${fmtWhen(storedTs.get(plan.toTurn))}`,
      `Scope: back ${copy.fmtInt(n)} turns (${copy.fmtInt(plan.fromTurn)} → ${copy.fmtInt(plan.toTurn)}). Later msgs leave context; used tokens not refunded.`,
    ];
    if (checkpoint && rbPlan && !rbPlan.error) {
      scopeLines.push(`Matching file checkpoint ${checkpoint.id}${checkpoint.name ? ' (' + one(checkpoint.name) + ')' : ''} · ${fmtWhen(checkpoint.ts)}:`);
      scopeLines.push(...previewLines(checkpointLib.formatRollbackPlan(rbPlan).join('\n'), 10));
      if (planMode) scopeLines.push('(plan mode: chat only, no file rollback)');
    } else if (checkpoint) {
      scopeLines.push(`[files not rolled back] matching checkpoint problem: ${rbPlan ? rbPlan.error : 'not found'}`);
    } else {
      scopeLines.push('[files not rolled back] no matching checkpoint.');
    }
    const canFiles = !!(checkpoint && rbPlan && !rbPlan.error && !planMode);
    const scopeItems = [
      { label: 'Rewind chat only', value: 'chat' },
    ];
    if (canFiles) {
      scopeItems.push({ label: 'Rewind + roll back files', value: 'files', hint: 'current state snapshotted first' });
    }
    scopeItems.push({ label: 'Cancel', value: 'n', hint: 'no changes' });
    const scope = normalizePickResult(await pick({
      title: `Roll back to turn ${plan.toTurn}?`,
      items: scopeItems,
      initial: scopeItems.length - 1, // bawaan Cancel
      allowManual: false,
      notice: scopeLines.join('\n'),
    }));
    if (scope.cancelled || scope.value === 'n') {
      notice = 'Rewind cancelled — chat and files unchanged.';
      continue;
    }
    const lines = [`[rewind] back ${copy.fmtInt(n)} turns (${copy.fmtInt(plan.fromTurn)} → ${copy.fmtInt(plan.toTurn)}). Used tokens not refunded.`];
    if (scope.value === 'files' && checkpoint) {
      lines.push(rollbackText(checkpointLib.rollbackCheckpoint(ctx.cwd, checkpoint.id)));
    } else if (checkpoint) {
      lines.push(`[files not rolled back] matching checkpoint ${checkpoint.id} — anytime: /rollback ${checkpoint.id}`);
    } else {
      lines.push('[files not rolled back] no matching checkpoint.');
    }
    applyRewind(ctx, plan);
    return { output: lines.join('\n'), summarized: true };
  }
}

// --- 9. /todo: tandai done/buka lagi, Ctrl+D delete ---
async function chooseTodoInteractive(ctx, pick) {
  const state = getTodos(ctx);
  // Membuka /todo = pengguna meminta daftarnya: sejak sekarang todo
  // ikut konteks model di session ini (v0.57.0). Picker hanya jalan
  // karena pengguna opening /todo — session baru tetap bersih.
  ctx.todoRevealed = true;
  state.revealed = true;
  let notice = '';
  let lastAction = '';
  let focusIdx = 0;
  const mark = { pending: '○', in_progress: '◐', done: '●' };
  const statusLabel = { pending: 'pending', in_progress: 'in progress', done: 'done' };
  // Cari ulang nomor todo dari id sesudah refresh: daftar bisa
  // berubah dari session lain di antara picker dibuka dan aksi.
  const locate = (id, text) => {
    state.refresh();
    let i = state.items.findIndex(t => id && t.id === id);
    if (i < 0) i = state.items.findIndex(t => t.text === text);
    return i;
  };
  for (;;) {
    state.refresh();
    if (!state.items.length) {
      const head = state.corrupt
        ? '[todo] ⚠ todo file corrupt (' + state.file + ') — starting empty, old file backed up on next write\n' : '';
      return {
        output: lastAction || head + todoLib.formatTodos(state.items, { numbered: true })
          + '\nUsage: /todo add <text> · saved in ~/.keya/todos (per project).',
        summarized: !!lastAction,
      };
    }
    const done = state.items.filter(t => t.status === 'done').length;
    const picked = normalizePickResult(await pick({
      title: `Todo (${done}/${state.items.length} done)`,
      items: state.items.map((t, i) => ({
        label: `${mark[t.status] || '○'} ${t.text}`,
        value: { kind: 'todo', id: t.id || null, text: t.text, index: i },
        active: t.status === 'in_progress',
        hint: `${statusLabel[t.status] || t.status} · Enter ${t.status === 'done' ? 'reopen' : 'mark done'}`,
        search: t.status,
        summaryLabel: t.text,
      })),
      initial: Math.min(focusIdx, state.items.length - 1),
      allowManual: false,
      deleteAction: true,
      deleteLabel: 'delete',
      enterLabel: 'toggle',
      notice: [notice, state.corrupt ? '⚠ todo file corrupt — starting empty, old file backed up on next write' : '']
        .filter(Boolean).join('\n'),
    }));
    notice = '';
    if (picked.cancelled) {
      return {
        output: lastAction ? lastAction + '\n[todo picker closed]' : '[todo picker cancelled]',
        summarized: true,
      };
    }
    const entry = pickedEntry(picked, 'todo');
    if (!entry) return { output: '[todo picker cancelled]', summarized: true };
    focusIdx = entry.index;
    const action = picked.action || (picked.value && picked.value.action);
    try {
      if (action === 'delete') {
        const ok = await confirmPick(pick, {
          title: 'Delete this todo?',
          yesLabel: 'Yes, delete todo',
          detail: entry.text,
        });
        if (!ok) { notice = 'Todo delete cancelled — nothing deleted.'; continue; }
        const i = locate(entry.id, entry.text);
        if (i < 0) { notice = '⚠ todo gone — list refreshed.'; continue; }
        const r = todoLib.removeTodo(i + 1, { cwd: ctx.cwd, home: state.home });
        state.items = r.items;
        lastAction = `[todo] deleted: ${r.removed.text}`;
        notice = '✓ ' + lastAction;
        focusIdx = Math.min(i, Math.max(0, state.items.length - 1));
        continue;
      }
      const i = locate(entry.id, entry.text);
      if (i < 0) { notice = '⚠ todo gone — list refreshed.'; continue; }
      const current = state.items[i];
      const nextStatus = current.status === 'done' ? 'pending' : 'done';
      state.items = todoLib.setTodoStatus(i + 1, nextStatus, { cwd: ctx.cwd, home: state.home });
      lastAction = `[todo] ${nextStatus === 'done' ? 'done' : 'reopened'}: ${current.text}`;
      notice = '✓ ' + lastAction;
      focusIdx = i;
    } catch (e) {
      notice = '⚠ [todo] ' + e.message;
    }
  }
}

// --- 10. /jobs + /queue: detail, Ctrl+D batalkan/delete ---
async function chooseJobsInteractive(ctx, pick) {
  if (!ctx.jobs) return { output: '[jobs] background jobs unavailable in this mode.', summarized: true };
  let notice = '';
  let lastAction = '';
  let focusId = null;
  const running = (j) => j.status === 'jalan' || j.status === 'menghentikan' || j.status === 'stops';
  const stopJob = async (job) => {
    const stopped = await ctx.jobs.stop(job.id);
    if (stopped && (stopped.status === 'dihentikan' || stopped.status === 'stopped')) {
      return `[jobs #${stopped.id}] stopped (process confirmed dead).`;
    }
    return `[jobs #${job.id}] still alive after SIGTERM+SIGKILL — status ${stopped ? stopped.status : 'unknown'}, check /jobs.`;
  };
  for (;;) {
    const list = ctx.jobs.list();
    if (!list.length) {
      return { output: lastAction || jobsLib.formatJobs(ctx.jobs), summarized: !!lastAction };
    }
    const initial = Math.max(0, list.findIndex(j => j.id === focusId));
    const picked = normalizePickResult(await pick({
      title: 'Background jobs',
      items: list.map(j => ({
        label: `#${j.id} [${j.status}] ${jobsLib.briefCommand(j.command)}`,
        value: { kind: 'job', id: j.id },
        active: running(j),
        hint: `${jobsLib.fmtDuration(j)}${running(j) ? ' · Ctrl+D stop' : ' · ' + j.status}`,
        search: `${j.status} ${j.command}`,
        summaryLabel: `#${j.id}`,
      })),
      initial,
      allowManual: false,
      deleteAction: true,
      deleteLabel: 'cancel',
      enterLabel: 'detail',
      notice,
    }));
    notice = '';
    if (picked.cancelled) {
      return {
        output: lastAction ? lastAction + '\n[jobs picker closed]' : '[jobs picker cancelled]',
        summarized: true,
      };
    }
    const entry = pickedEntry(picked, 'job');
    if (!entry) return { output: '[jobs picker cancelled]', summarized: true };
    focusId = entry.id;
    const job = ctx.jobs.get(entry.id);
    if (!job) { notice = '⚠ job gone — list refreshed.'; continue; }
    const action = picked.action || (picked.value && picked.value.action);
    if (action === 'delete' || !running(job)) {
      if (action === 'delete' && !running(job)) {
        notice = `⚠ job #${job.id} already ${job.status} — cannot cancel.`;
        continue;
      }
      if (action !== 'delete') {
        // Enter pada job done: detail saja.
        const detail = normalizePickResult(await pick({
          title: `Job #${job.id} [${job.status}]`,
          items: [{ label: 'Back to list', value: 'back' }],
          initial: 0,
          allowManual: false,
          notice: previewLines(jobsLib.formatJob(job), 24).join('\n'),
        }));
        if (detail.cancelled || detail.value === 'back') continue;
        continue;
      }
    }
    if (action !== 'delete') {
      // Enter pada job jalan: detail + opsi hentikan.
      const detail = normalizePickResult(await pick({
        title: `Job #${job.id} [${job.status}]`,
        items: [
          { label: 'Stop this job', value: 'stop' },
          { label: 'Back to list', value: 'back' },
        ],
        initial: 1,
        allowManual: false,
        notice: previewLines(jobsLib.formatJob(job), 24).join('\n'),
      }));
      if (detail.cancelled || detail.value === 'back') continue;
      if (detail.value !== 'stop') continue;
    }
    const fresh = ctx.jobs.get(entry.id);
    if (!fresh || !running(fresh)) {
      notice = `⚠ job #${entry.id} already ${fresh ? fresh.status : 'gone'} — cannot cancel.`;
      continue;
    }
    const ok = await confirmPick(pick, {
      title: `Stop job #${fresh.id}?`,
      yesLabel: 'Yes, stop job',
      detail: [
        one(fresh.command),
        `running ${jobsLib.fmtDuration(fresh)} · limit ${jobsLib.fmtJobLimit(fresh.timeoutMs)}`,
        'SIGTERM to process group, then SIGKILL if ignored — waits until dead.',
      ].join('\n'),
    });
    if (!ok) { notice = 'Stop cancelled — job still running.'; continue; }
    lastAction = await stopJob(fresh);
    notice = '✓ ' + lastAction;
  }
}

async function chooseQueueInteractive(ctx, pick) {
  const file = (ctx.queueControl && ctx.queueControl.file) || resilience.defaultQueueFile();
  let notice = '';
  let lastAction = '';
  let focusId = null;
  const removeItem = (item) => {
    const removed = resilience.removeQueued(file, item.id);
    if (ctx.queueControl && ctx.queueControl.onChanged) ctx.queueControl.onChanged();
    return removed.length;
  };
  for (;;) {
    const { items, error } = resilience.loadQueue(file);
    const resumePending = !!(ctx.queueControl && ctx.queueControl.resumePending);
    if (!items.length && !resumePending) {
      const lines = [];
      if (error) lines.push('[queue] ⚠ ' + error);
      lines.push(resilience.formatQueue(items, ctx.cwd));
      if (ctx.cfg && ctx.cfg.offlineQueue === false) {
        lines.push('[queue] offline queue off (offlineQueue:false / KEYA_OFFLINE_QUEUE=0) — new prompts not queued.');
      }
      return { output: lastAction || lines.join('\n'), summarized: !!lastAction };
    }
    const pickerItems = items.map((item, i) => ({
      label: `${i + 1}. ${one(item.text)}`,
      value: { kind: 'queue', id: item.id },
      hint: `${fmtWhen(item.queuedAt ? Date.parse(item.queuedAt) : null)}${item.cwd && item.cwd !== ctx.cwd ? ' · other folder' : ''}`,
      search: item.text,
      summaryLabel: `${i + 1}. ${one(item.text).slice(0, 40)}`,
    }));
    if (resumePending) {
      pickerItems.push({
        label: 'interrupted turn waiting for connection',
        value: { kind: 'queue', id: '__resume__' },
        hint: 'auto-resumes online · /queue lanjut',
        search: 'resume lanjut',
        summaryLabel: 'interrupted turn',
      });
    }
    const initial = Math.max(0, pickerItems.findIndex(it => it.value.id === focusId));
    const picked = normalizePickResult(await pick({
      title: 'Offline prompt queue',
      items: pickerItems,
      initial,
      allowManual: false,
      deleteAction: true,
      deleteLabel: 'cancel',
      enterLabel: 'detail',
      notice: [notice, error ? '⚠ ' + error : ''].filter(Boolean).join('\n'),
    }));
    notice = '';
    if (picked.cancelled) {
      return {
        output: lastAction ? lastAction + '\n[queue picker closed]' : '[queue picker cancelled]',
        summarized: true,
      };
    }
    const entry = pickedEntry(picked, 'queue');
    if (!entry) return { output: '[queue picker cancelled]', summarized: true };
    focusId = entry.id;
    const action = picked.action || (picked.value && picked.value.action);

    if (entry.id === '__resume__') {
      if (action !== 'delete') {
        const detail = normalizePickResult(await pick({
          title: 'Interrupted turn',
          items: [
            { label: 'Cancel auto-resume', value: 'cancel' },
            { label: 'Back to list', value: 'back' },
          ],
          initial: 1,
          allowManual: false,
          notice: 'Interrupted turn waiting for connection — auto-resumes online, or now: /queue lanjut.',
        }));
        if (detail.cancelled || detail.value === 'back') continue;
        if (detail.value !== 'cancel') continue;
      }
      const ok = await confirmPick(pick, {
        title: 'Cancel auto-resume?',
        yesLabel: 'Yes, cancel',
        detail: 'Will not auto-resume when connection returns. History kept; resume manually: /queue lanjut.',
      });
      if (!ok) { notice = 'Cancel aborted — auto-resume stays on.'; continue; }
      if (ctx.queueControl && ctx.queueControl.cancelResume) ctx.queueControl.cancelResume();
      if (ctx.queueControl && ctx.queueControl.onChanged) ctx.queueControl.onChanged();
      lastAction = '[queue] auto-resume cancelled.';
      notice = '✓ ' + lastAction;
      continue;
    }

    const item = items.find(i => i.id === entry.id);
    if (!item) { notice = '⚠ queued prompt gone — list refreshed.'; continue; }
    if (action !== 'delete') {
      const detail = normalizePickResult(await pick({
        title: 'Queued prompt',
        items: [
          { label: 'Cancel this prompt', value: 'cancel' },
          { label: 'Back to list', value: 'back' },
        ],
        initial: 1,
        allowManual: false,
        notice: [
          `[${item.id}] · ${fmtWhen(item.queuedAt ? Date.parse(item.queuedAt) : null)}${item.cwd && item.cwd !== ctx.cwd ? ' · from ' + clipMiddle(item.cwd, 60) + ' (not auto-sent from here)' : ''}`,
          '',
          ...previewLines(item.text, 16),
        ].join('\n'),
      }));
      if (detail.cancelled || detail.value === 'back') continue;
      if (detail.value !== 'cancel') continue;
    }
    const ok = await confirmPick(pick, {
      title: 'Cancel this queued prompt?',
      yesLabel: 'Yes, cancel prompt',
      detail: previewLines(item.text, 8).join('\n') + '\nThis prompt will not send.',
    });
    if (!ok) { notice = 'Cancel aborted — prompt stays queued.'; continue; }
    if (!removeItem(item)) { notice = '⚠ queued prompt gone — list refreshed.'; continue; }
    lastAction = '[queue] 1 queued prompt cancelled — will not send.';
    notice = '✓ ' + lastAction;
  }
}


// --- /tampilan: toggle markdown/syntax/treediff/notify +
// aksi header/full (v0.63.0, gabungan enam slash lama) ---
async function chooseUIInteractive(ctx, pick) {
  let notice = '';
  let lastAction = '';
  let focusKey = null;
  for (;;) {
    const items = tampilanItems(ctx);
    const picked = normalizePickResult(await pick({
      title: 'UI',
      items: items.map(item => ({
        label: item.label,
        value: { kind: 'tampilan', key: item.key },
        active: !!item.on,
        hint: item.hint,
        search: item.key,
        summaryLabel: item.key,
      })),
      initial: Math.max(0, items.findIndex(i => i.key === focusKey)),
      allowManual: false,
      enterLabel: 'select',
      notice,
    }));
    notice = '';
    if (picked.cancelled) {
      return {
        output: lastAction ? lastAction + '\n[UI picker closed]' : '[UI picker cancelled]',
        summarized: true,
      };
    }
    const entry = pickedEntry(picked, 'tampilan');
    if (!entry) return { output: '[UI picker cancelled]', summarized: true };
    focusKey = entry.key;
    if (entry.key === 'header' || entry.key === 'full') {
      // Aksi dijalankan persis seperti slash-nya sesudah picker tutup.
      return { runSlash: '/tampilan ' + entry.key, summarized: true };
    }
    lastAction = applyUIToggle(ctx, entry.key);
    notice = '✓ ' + lastAction;
  }
}

// --- 11. /combo: buat/edit/delete combo models (v0.62.0) ---
function comboDetailText(ctx, name, combo) {
  const probeCfg = { ...ctx.cfg, providers: loadStore(false).providers };
  const lines = [
    `combo ${name} [${combo.strategy}]${ctx.cfg.activeCombo === name ? ' · on' : ''}`,
    ...comboLib.comboMembersWithStatus(probeCfg, combo).map(m =>
      `  ${m.index + 1}. ${m.provider}/${one(m.model)}${m.ok ? '' : ` — ⚠ skipped: ${m.reason}`}`),
  ];
  if (combo.strategy === 'vote') lines.push('⚠ ' + comboLib.voteCostWarning(name, combo.members.length));
  if (combo.strategy === 'rotasi') lines.push('Rotation: next member each turn, from first each session/activation.');
  if (combo.strategy === 'fallback') lines.push('Fallback: transient fail/slow first token/missing model → next member; done tools not rerun.');
  return lines.join('\n');
}

async function pickComboStrategy(pick, current) {
  const hints = {
    fallback: 'first member fails/slow → next',
    rotasi: 'next member each turn',
    vote: '⚠ short answer asked of all members — token cost multiplies',
  };
  const picked = normalizePickResult(await pick({
    title: 'Combo strategy',
    items: comboLib.STRATEGIES.map(s => ({
      label: s, value: s, active: s === current, hint: hints[s], summaryLabel: s,
    })),
    initial: Math.max(0, comboLib.STRATEGIES.indexOf(current || 'fallback')),
    allowManual: false,
  }));
  if (picked.cancelled || !comboLib.STRATEGIES.includes(picked.value)) return null;
  return picked.value;
}

// Select anggota combo: Enter menambah/mengdelete model dari
// daftar (urutan = urutan diselect), item pertama done.
// Katalog dari cache config — tanpa jaringan, sama seperti
// /models. Return members[] | null (cancel).
async function pickComboMembers(ctx, pick, initialMembers, strategy) {
  const catalog = providerCatalog(ctx);
  if (!catalog.length) return null;
  let selected = [...initialMembers];
  let notice = strategy === 'vote'
    ? '⚠ Vote needs at least 2 members, token cost multiplies (max '
      + comboLib.VOTE_MAX_MEMBERS + ' asked).'
    : '';
  const keyOf = (m) => m.provider + '\n' + m.model;
  for (;;) {
    const items = [{
      label: `Done (${selected.length} members)`,
      value: { kind: 'combo-member', role: 'done' },
      hint: selected.length
        ? selected.map(m => `${m.provider}/${m.model}`).join(' → ')
        : 'select at least 1 member',
      summaryLabel: 'done',
    }];
    for (const g of catalog) {
      for (const model of g.models) {
        const at = selected.findIndex(m => keyOf(m) === g.name + '\n' + model);
        items.push({
          label: model,
          value: { kind: 'combo-member', role: 'toggle', provider: g.name, model },
          group: g.name,
          search: g.name,
          active: at >= 0,
          hint: at >= 0 ? `member #${at + 1} · Enter remove` : 'Enter add',
          summaryLabel: `${g.name} · ${model}`,
        });
      }
    }
    const picked = normalizePickResult(await pick({
      title: 'Combo members (Enter add/remove)',
      items,
      initial: 0,
      allowManual: false,
      enterLabel: 'select',
      notice,
    }));
    notice = '';
    if (picked.cancelled) return null;
    const entry = pickedEntry(picked, 'combo-member');
    if (!entry) return null;
    if (entry.role === 'done') {
      const min = strategy === 'vote' ? 2 : 1;
      if (selected.length < min) {
        notice = `⚠ Combo ${strategy} needs at least ${min} members — select more.`;
        continue;
      }
      return selected;
    }
    const at = selected.findIndex(m => keyOf(m) === entry.provider + '\n' + entry.model);
    if (at >= 0) selected = selected.filter((_, i) => i !== at);
    else if (selected.length >= comboLib.COMBO_MAX_MEMBERS) {
      notice = `⚠ Max ${comboLib.COMBO_MAX_MEMBERS} members per combo.`;
    } else selected = [...selected, { provider: entry.provider, model: entry.model }];
  }
}

async function chooseComboInteractive(ctx, pick, askText) {
  let notice = '';
  const saveCombos = (combos, activeCombo) => {
    const r = comboLib.persistCombos(combos, activeCombo);
    ctx.cfg.combos = comboLib.normalizeCombos(combos);
    ctx.cfg.providers = loadStore(false).providers;
    return r.saved ? 'saved to config'
      : `⚠ not saved (${r.error}) — this session only`;
  };
  for (;;) {
    const store = loadStore(false);
    const combos = comboLib.normalizeCombos(store.combos);
    ctx.cfg.combos = combos;
    const names = Object.keys(combos);
    const items = names.map(name => ({
      label: `combo ${name} [${combos[name].strategy}]`,
      value: { kind: 'combo', role: 'combo', name },
      active: ctx.cfg.activeCombo === name,
      hint: combos[name].members.map(m => `${m.provider}/${m.model}`).join(' → ')
        + (combos[name].strategy === 'vote' ? ' · ⚠ cost multiplies' : ''),
      search: `${combos[name].strategy} ${combos[name].members.map(m => `${m.provider} ${m.model}`).join(' ')}`,
      summaryLabel: `combo ${name}`,
    }));
    items.push({
      label: '+ New combo',
      value: { kind: 'combo', role: 'create' },
      hint: 'name → strategy → members across providers',
      summaryLabel: 'new combo',
    });
    if (ctx.cfg.activeCombo || ctx.cfg.comboEnvBlocked) {
      items.push({
        label: 'Turn combo off',
        value: { kind: 'combo', role: 'off' },
        hint: `active: ${ctx.cfg.activeCombo || ctx.cfg.comboEnvBlocked}`,
        summaryLabel: 'combo off',
      });
    }
    const picked = normalizePickResult(await pick({
      title: 'Combo models',
      items,
      initial: Math.max(0, items.findIndex(it => it.value.name === ctx.cfg.activeCombo)),
      allowManual: false,
      deleteAction: true,
      deleteLabel: 'delete',
      enterLabel: 'edit',
      notice: [notice,
        ctx.cfg.comboEnvBlocked
          ? `⚠ Combo "${ctx.cfg.comboEnvBlocked}" saved on, but env KEYA_MODEL/KEYA_PROVIDER wins — combo unused this session.`
          : '',
        names.length ? '' : 'No combos yet — create the first. Combos also appear in /models.']
        .filter(Boolean).join('\n'),
    }));
    notice = '';
    if (picked.cancelled) return { output: '[combo picker cancelled]', summarized: true };
    const entry = pickedEntry(picked, 'combo');
    if (!entry) return { output: '[combo picker cancelled]', summarized: true };
    const action = picked.action || (picked.value && picked.value.action);

    if (entry.role === 'off') {
      const name = ctx.cfg.activeCombo || ctx.cfg.comboEnvBlocked;
      deactivateCombo(ctx);
      return {
        output: `[combo] combo "${name}" off — model/provider stays ${ctx.cfg.provider || '-'}/${ctx.cfg.model || '-'}; /fallback applies again.`,
        summarized: true, compactHeader: true,
      };
    }
    if (entry.role === 'create') {
      if (names.length >= comboLib.COMBO_MAX) {
        notice = `⚠ Max ${comboLib.COMBO_MAX} combos saved — delete an unused one first.`;
        continue;
      }
      if (typeof askText !== 'function') {
        return {
          output: '[combo] needs a name — pipe: /combo create <name> <fallback|rotasi|vote> <provider/model,...>',
          summarized: true,
        };
      }
      const ans = await askText({
        label: 'Combo name',
        hint: 'no spaces/slashes, e.g. fast-cheap',
      });
      if (!ans || ans.cancelled) { notice = 'New combo cancelled.'; continue; }
      const name = String(ans.value || '').trim();
      const nameErr = comboLib.comboNameError(name);
      if (nameErr) { notice = '⚠ ' + nameErr; continue; }
      if (Object.prototype.hasOwnProperty.call(combos, name)) {
        notice = `⚠ Combo "${name}" exists — edit from list.`;
        continue;
      }
      const strategy = await pickComboStrategy(pick, 'fallback');
      if (!strategy) { notice = 'New combo cancelled.'; continue; }
      const members = await pickComboMembers(ctx, pick, [], strategy);
      if (!members) { notice = 'New combo cancelled — nothing saved.'; continue; }
      combos[name] = { strategy, members };
      notice = `✓ combo "${name}" [${strategy}] created: ${members.map(m => `${m.provider}/${m.model}`).join(' → ')} — ${saveCombos(combos)}. Turn on here or /combo use ${name}.`
        + (strategy === 'vote' ? '\n⚠ ' + comboLib.voteCostWarning(name, members.length) : '');
      continue;
    }

    const name = entry.name;
    const combo = combos[name];
    if (!combo) { notice = `⚠ Combo "${name}" gone — list refreshed.`; continue; }
    if (action === 'delete') {
      const ok = await confirmPick(pick, {
        title: `Delete combo ${name}?`,
        yesLabel: 'Yes, delete combo',
        detail: comboDetailText(ctx, name, combo)
          + (ctx.cfg.activeCombo === name ? '\nThis combo is on — after delete it turns off, model/provider stays.' : ''),
      });
      if (!ok) { notice = 'Combo delete cancelled.'; continue; }
      const wasActive = ctx.cfg.activeCombo === name || ctx.cfg.comboEnvBlocked === name;
      delete combos[name];
      const note = saveCombos(combos, wasActive ? null : undefined);
      if (wasActive) { ctx.cfg.activeCombo = null; ctx.cfg.comboEnvBlocked = null; }
      notice = `✓ combo "${name}" deleted${wasActive ? ' (was on — combo off)' : ''} — ${note}`;
      continue;
    }
    const sub = normalizePickResult(await pick({
      title: `Combo ${name} [${combo.strategy}]`,
      items: [
        { label: 'Use this combo', value: 'pakai', hint: ctx.cfg.activeCombo === name ? 'on' : 'saved, from next turn' },
        { label: 'Edit members', value: 'anggota', hint: 'add/remove models, order kept' },
        { label: 'Switch strategy', value: 'strategi', hint: comboLib.STRATEGY_LABELS[combo.strategy] },
        { label: 'Delete combo', value: 'delete' },
        { label: 'Back to list', value: 'back' },
      ],
      initial: 4,
      allowManual: false,
      notice: comboDetailText(ctx, name, combo),
    }));
    if (sub.cancelled || sub.value === 'back') continue;
    if (sub.value === 'pakai') {
      const applied = applyComboSelection(ctx, name);
      return { output: applied.output, summarized: true, compactHeader: true };
    }
    if (sub.value === 'delete') {
      const ok = await confirmPick(pick, {
        title: `Delete combo ${name}?`,
        yesLabel: 'Yes, delete combo',
        detail: comboDetailText(ctx, name, combo),
      });
      if (!ok) { notice = 'Combo delete cancelled.'; continue; }
      const wasActive = ctx.cfg.activeCombo === name || ctx.cfg.comboEnvBlocked === name;
      delete combos[name];
      const note = saveCombos(combos, wasActive ? null : undefined);
      if (wasActive) { ctx.cfg.activeCombo = null; ctx.cfg.comboEnvBlocked = null; }
      notice = `✓ combo "${name}" deleted${wasActive ? ' (was on — combo off)' : ''} — ${note}`;
      continue;
    }
    if (sub.value === 'strategi') {
      const strategy = await pickComboStrategy(pick, combo.strategy);
      if (!strategy) { notice = 'Strategy switch cancelled.'; continue; }
      if (strategy === 'vote' && combo.members.length < 2) {
        notice = '⚠ Vote needs at least 2 members — add via Edit members first.';
        continue;
      }
      combos[name] = { ...combo, strategy };
      const note = saveCombos(combos);
      if (ctx.cfg.activeCombo === name && ctx.cfg._comboState) {
        ctx.cfg._comboState.nextIndex = 0;
        ctx.cfg._comboState.lastServed = null;
      }
      notice = `✓ combo "${name}" strategy: ${strategy} — ${note}`
        + (strategy === 'vote' ? '\n⚠ ' + comboLib.voteCostWarning(name, combo.members.length) : '');
      continue;
    }
    if (sub.value === 'anggota') {
      const members = await pickComboMembers(ctx, pick, combo.members, combo.strategy);
      if (!members) { notice = 'Edit members cancelled — combo unchanged.'; continue; }
      combos[name] = { ...combo, members };
      const note = saveCombos(combos);
      if (ctx.cfg.activeCombo === name && ctx.cfg._comboState) {
        ctx.cfg._comboState.nextIndex = 0;
        ctx.cfg._comboState.lastServed = null;
      }
      notice = `✓ combo "${name}" members: ${members.map(m => `${m.provider}/${m.model}`).join(' → ')} — ${note}`;
      continue;
    }
  }
}

module.exports = {
  chooseThemeInteractive, chooseSkillInteractive, chooseAgentInteractive,
  chooseCommandInteractive, chooseTrustInteractive, chooseMcpInteractive,
  chooseFallbackInteractive, chooseRewindInteractive, chooseTodoInteractive,
  chooseJobsInteractive, chooseQueueInteractive, chooseComboInteractive, chooseUIInteractive,
  commandNeedsArgs, trustDisplayName,
};
