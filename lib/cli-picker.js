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
    shown.push(`… ${copy.fmtInt(all.length - maxLines)} lines lain tidak ditampilkan di pratinjau`);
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
      title: 'Select tema (pratinjau langsung)',
      items: ui.THEMES.map(t => ({
        label: ui.THEME_LABELS[t] || t,
        value: t,
        active: t === original,
        search: t,
        summaryLabel: t,
      })),
      initial: Math.max(0, ui.THEMES.indexOf(original)),
      allowManual: false,
      enterLabel: 'terapkan',
      // Sorotan bergerak = tema langsung berubah di layar, TANPA
      // menyimpan ke config dan tanpa mengubah cfg.theme.
      onHighlight: (value) => { if (value) ui.setTheme(value); },
    }));
    if (result.cancelled || !ui.normalizeThemeName(result.value)) {
      return { output: `[picker tema dibatalkan — tema tetap ${original}]`, summarized: true };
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
    skill.description ? one(skill.description) : '(tanpa deskripsi)',
    'file: ' + clipMiddle(String(skill.path || ''), 72),
  ];
  if (untrusted) {
    lines.push('untrusted — tidak active dan tidak bisa dimuat; izinkan dengan /trust skills/' + skill.name);
  }
  try {
    const body = skillsLib.loadSkillBody(skill).body;
    lines.push('', ...previewLines(body));
  } catch (e) {
    lines.push('', '(isi tidak bisa dibaca: ' + e.message + ')');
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
    if (picked.cancelled) return { output: '[picker skills dibatalkan]', summarized: true };
    const entry = picked.value && picked.value.skill ? picked.value
      : (picked.value && picked.value.value && picked.value.value.skill ? picked.value.value : null);
    if (!entry) return { output: '[picker skills dibatalkan]', summarized: true };
    const { skill, untrusted } = entry;
    const action = picked.action || (picked.value && picked.value.action);
    if (action === 'delete') {
      // Hanya skill global yang boleh didelete dari picker (jalur
      // removeSkill yang sama dengan `keya skill remove`); skill
      // project milik folder project, tidak disentuh dari sini.
      if (skill.source !== 'global' || untrusted) {
        notice = `⚠ skill ${skill.name} berasal dari project (.keya/skills) — tidak didelete dari picker; delete foldernya manual bila memang mau, atau matikan lewat /trust matikan skills/${skill.name}`;
        continue;
      }
      const dest = path.join(skillsLib.globalSkillsDir(), skill.name);
      if (path.resolve(skill.dir || '') !== path.resolve(dest)) {
        notice = `⚠ skill ${skill.name} tinggal di folder ${skill.dir} (nama folder beda dari nama skill) — tidak didelete dari picker supaya tidak salah sasaran; delete manual folder itu`;
        continue;
      }
      const ok = await confirmPick(pick, {
        title: `Delete skill ${skill.name}?`,
        yesLabel: 'Ya, delete permanen',
        detail: [skill.description ? one(skill.description) : '(tanpa deskripsi)',
          'folder: ' + clipMiddle(String(skill.dir), 72),
          'Folder skill global ini hilang permanen dan tidak bisa dikembalikan.'].join('\n'),
      });
      if (!ok) { notice = 'Delete skill dibatalkan — tidak ada yang didelete.'; continue; }
      try {
        skillsLib.removeSkill(skill.name);
        notice = `✓ skill didelete: ${skill.name}`;
      } catch (e) {
        notice = '⚠ [delete skill] ' + e.message;
      }
      continue;
    }
    // Enter = detail: pratinjau isi + aksi muat/isi penuh/kembali.
    const detailItems = untrusted
      ? [{ label: 'Kembali ke daftar', value: 'back' }]
      : [
        { label: 'Load skill ini', value: 'load', hint: 'berlaku mulai giliran berikut' },
        { label: 'Tampilkan isi penuh', value: 'full' },
        { label: 'Kembali ke daftar', value: 'back' },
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
          shown.push(`… ${copy.fmtInt(all.length - cap)} lines lain tidak ditampilkan — isi utuh di ${skill.path}`);
        }
        return { output: `[skill ${skill.name} · ${skill.source}]\n` + shown.join('\n'), summarized: true };
      } catch (e) {
        notice = '⚠ [skill] failed memuat: ' + e.message;
        continue;
      }
    }
  }
}

// --- 3. /agents: Enter lihat definisi ringkas ---
function agentDetailText(agent) {
  const lines = [
    `${agent.name} [${agent.source}]`,
    agent.description ? one(agent.description) : '(tanpa deskripsi)',
    [
      agent.provider ? 'provider=' + one(agent.provider) : null,
      agent.model ? 'model=' + clipMiddle(one(agent.model), 48) : null,
      agent.tools
        ? 'tools=' + (agent.tools.length ? agent.tools.map(one).join(', ') : '(kosong — tanpa tool)')
        : 'tool bawaan yang aman',
    ].filter(Boolean).join(' · '),
    'file: ' + clipMiddle(String(agent.path || ''), 72),
  ];
  if (agent.source === 'project' && !agent.trusted) {
    lines.push('untrusted — tidak bisa didelegasikan; izinkan dengan /trust agents/' + agent.name);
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
      enterLabel: 'definisi',
      notice,
    }));
    notice = '';
    if (picked.cancelled || !picked.value || !picked.value.name) {
      return { output: '[picker agents dibatalkan]', summarized: true };
    }
    const agent = picked.value;
    const detail = normalizePickResult(await pick({
      title: 'Agent ' + agent.name,
      items: [{ label: 'Kembali ke daftar', value: 'back' }],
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
        hint: `[${c.source}]${c.conflict ? ' bentrok builtin' : shadowed || (c.source === 'project' && !c.trusted) ? ' untrusted' : ''} ${c.description ? one(c.description) : ''}`,
        search: `${c.source} ${c.description || ''}`,
        summaryLabel: '/' + c.name,
      })),
      initial: 0,
      allowManual: false,
      enterLabel: 'jalankan',
      notice,
    }));
    notice = '';
    if (picked.cancelled) return { output: '[picker commands dibatalkan]', summarized: true };
    const entry = picked.value && picked.value.cmd ? picked.value : null;
    if (!entry) return { output: '[picker commands dibatalkan]', summarized: true };
    const { cmd, shadowed } = entry;
    if (cmd.conflict) {
      notice = `⚠ /${cmd.name} bentrok dengan builtin /${cmd.name} — builtin yang menang, command ini tidak jalan`;
      continue;
    }
    if (shadowed) {
      notice = `⚠ /${cmd.name} versi project untrusted dan tidak menimpa versi global yang active — izinkan dulu dengan /trust commands/${cmd.name}`;
      continue;
    }
    let args = '';
    if (commandNeedsArgs(cmd)) {
      if (typeof askText !== 'function') {
        return { output: `[command /${cmd.name}] butuh argumen${cmd.argumentHint ? ' ' + one(cmd.argumentHint) : ''} — ketik langsung: /${cmd.name} <argumen>`, summarized: true };
      }
      const ans = await askText({
        label: `Argumen /${cmd.name}`,
        hint: (cmd.argumentHint ? one(cmd.argumentHint) + ' · ' : '')
          + (cmd.description ? one(cmd.description) : 'kosongkan bila tidak perlu'),
      });
      if (!ans || ans.cancelled) {
        notice = `Menjalankan /${cmd.name} dibatalkan — command not run.`;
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
  skills: 'Skill', instruksi: 'Instruksi', mcp: 'Server MCP',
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
        output: notice || '[trust] tidak ada item project yang sedang dipercaya/active di folder ini — daftar + status lengkap tetap di /trust <argumen> atau pipa; nyalakan item dengan /trust nyalakan <jenis>/<nama>.',
        summarized: !!notice,
      };
    }
    const picked = normalizePickResult(await pick({
      title: 'Cabut izin item project',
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
      deleteLabel: 'cabut',
      enterLabel: 'cabut',
      notice,
    }));
    notice = '';
    if (picked.cancelled) return { output: '[picker trust dibatalkan]', summarized: true };
    const entry = picked.value && picked.value.item ? picked.value
      : (picked.value && picked.value.value && picked.value.value.item ? picked.value.value : null);
    if (!entry) return { output: '[picker trust dibatalkan]', summarized: true };
    const { kind, item } = entry;
    // Info cukup SEBELUM cabut (pola audit v0.55): apa yang selama
    // ini diizinkan — perintah hook / command-URL MCP tampil apa
    // adanya (kredensial sudah diredaksi di trustItemDetail).
    const detail = [
      `${TRUST_KIND_LABELS[kind] || kind}: ${trustDisplayName(kind, item)} — active`,
      'file: ' + clipMiddle(String(item.path || ''), 72),
      item.description ? one(item.description) : null,
      item.detail ? one(item.detail) : null,
      'Sesudah dicabut item ini tidak active lagi sampai dinyalakan dengan /trust nyalakan '
        + `${kind}/${item.name}.`,
    ].filter(Boolean).join('\n');
    const ok = await confirmPick(pick, {
      title: `Cabut izin ${trustDisplayName(kind, item)}?`,
      yesLabel: 'Ya, cabut izin',
      detail,
    });
    if (!ok) { notice = 'Cabut izin dibatalkan — no changes.'; continue; }
    try {
      trustLib.recordUntrust(item.trustPath || item.path);
      notice = `✓ izin dicabut: ${trustDisplayName(kind, item)} — tidak active mulai pemakaian berikut; nyalakan lagi: /trust nyalakan ${kind}/${item.name}`;
    } catch (e) {
      notice = '⚠ [trust] failed mencatat: ' + e.message;
    }
  }
}

// --- Pembantu picker 6–10 (v0.61.0) ---
function fmtWhen(ts) {
  if (!ts) return 'waktu tidak tercatat';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return 'waktu tidak tercatat';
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
  if (s.state === 'jalan') return `jalan · ${copy.fmtInt(s.tools.length)} tool`;
  if (s.state === 'belum-dipercaya') return 'untrusted — tidak di-start';
  if (s.state === 'error') return 'error: ' + one(s.error || 'tidak diketahui');
  return 'belum di-start';
}
function mcpOauthText(s) {
  if (!s.oauth) return null;
  const o = s.oauth;
  if (o.state === 'valid') return `OAuth: login${o.expiresAt ? ' (token kedaluwarsa ' + fmtWhen(o.expiresAt) + ', refresh otomatis)' : ' (token tanpa kedaluwarsa)'}${o.scope ? ' · scope: ' + one(o.scope) : ''}`;
  if (o.state === 'expired-refresh') return 'OAuth: token kedaluwarsa, di-refresh otomatis saat dipakai';
  if (o.state === 'expired') return 'OAuth: token kedaluwarsa tanpa refresh — login ulang';
  if (o.state === 'pending') return `OAuth: login waiting kode — selesaikan dengan /mcp login ${s.name} <url-redirect>`;
  return 'OAuth: belum login';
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
    lines.push(`untrusted — server tidak di-start dan login tidak mengirim request apa pun; izinkan dulu dengan /trust mcp/${s.name}`);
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
        output: notice || mcpLib.formatMcp(mgr) + (planMode ? '\n(mode plan: server MCP tidak di-start)' : ''),
        summarized: !!notice,
      };
    }
    const problems = (discovery.problems || []).map(p => `⚠ ${p.name} [${p.source}]: ${one(p.reason)}`);
    const picked = normalizePickResult(await pick({
      title: 'Server MCP',
      items: status.map(s => ({
        label: s.name,
        value: { kind: 'mcp', name: s.name },
        hint: `[${s.source}] ${mcpStateText(s)}${s.oauth ? ' · ' + mcpOauthText(s).replace(/^OAuth: /, 'OAuth ') : ''}`,
        search: `${s.source} ${s.transport} ${s.state}`,
        summaryLabel: s.name,
      })),
      initial: 0,
      allowManual: false,
      enterLabel: 'aksi',
      notice: [notice, ...problems, planMode ? '(mode plan: server MCP tidak di-start)' : '']
        .filter(Boolean).join('\n'),
    }));
    notice = '';
    if (picked.cancelled) return { output: '[picker mcp dibatalkan]', summarized: true };
    const entry = pickedEntry(picked, 'mcp');
    const server = entry && status.find(s => s.name === entry.name);
    if (!server) return { output: '[picker mcp dibatalkan]', summarized: true };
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
        hint: planMode ? 'denied di mode plan' : 'buka URL otorisasi di browser',
      });
    }
    if (canLogout) {
      actionItems.push({ label: 'Logout OAuth (cabut token)', value: 'logout' });
    }
    actionItems.push({ label: 'Lihat detail', value: 'detail' });
    actionItems.push({ label: 'Kembali ke daftar', value: 'back' });
    const action = normalizePickResult(await pick({
      title: 'Server MCP ' + server.name,
      items: actionItems,
      initial: 0,
      allowManual: false,
      notice: mcpDetailText(server),
    }));
    if (action.cancelled || action.value === 'back') continue;
    if (action.value === 'detail') {
      const detail = normalizePickResult(await pick({
        title: 'Detail MCP ' + server.name,
        items: [{ label: 'Kembali ke daftar', value: 'back' }],
        initial: 0,
        allowManual: false,
        notice: mcpDetailText(server),
      }));
      if (detail.cancelled || detail.value === 'back') continue;
      continue;
    }
    if (action.value === 'login') {
      if (planMode) {
        notice = '[mcp login] denied: mode plan (project tidak diubah) — login OAuth mengirim request dan opening browser. Switch mode dengan /build dulu.';
        continue;
      }
      return { output: '', runSlash: '/mcp login ' + server.name, summarized: true };
    }
    if (action.value === 'logout') {
      const ok = await confirmPick(pick, {
        title: `Logout OAuth ${server.name}?`,
        yesLabel: 'Ya, cabut token',
        detail: [mcpDetailText(server),
          'Token didelete dari ~/.keya/mcp-oauth.json dan dicabut di server bila endpoint revokasi ada. Login lagi kapan pun dengan /mcp login ' + server.name + '.'].join('\n'),
      });
      if (!ok) { notice = 'Logout dibatalkan — token tidak dicabut.'; continue; }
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
    ? ' (catatan: env KEYA_FALLBACK_PROVIDERS session ini tetap menang saat start berikut)' : '';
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
      if (!p.baseURL || !p.model) return 'belum lengkap (baseURL/model kosong) — dilewati failover';
      return 'model ' + clipMiddle(one(p.model), 40);
    };
    const items = [];
    if (cfg.provider) {
      items.push({
        label: cfg.provider,
        value: { kind: 'fallback', role: 'active', name: cfg.provider },
        active: true,
        group: 'Provider active',
        hint: 'active — tidak bisa jadi cadangannya sendiri',
        search: 'active',
        summaryLabel: cfg.provider,
      });
    }
    order.forEach((n, i) => items.push({
      label: `${i + 1}. ${n}`,
      value: { kind: 'fallback', role: 'cadangan', name: n },
      group: 'Cadangan berurutan',
      hint: modelOf(n),
      search: n,
      summaryLabel: n,
    }));
    for (const n of known) {
      if (n === cfg.provider || order.includes(n)) continue;
      items.push({
        label: n,
        value: { kind: 'fallback', role: 'tambah', name: n },
        group: 'Add cadangan',
        hint: 'Enter tambah di akhir · ' + modelOf(n),
        search: n,
        summaryLabel: n,
      });
    }
    if (!items.length) {
      return {
        output: notice || '[fallback] belum ada provider terkonfigurasi — tambah provider dulu dengan /provider.',
        summarized: !!notice,
      };
    }
    const initial = Math.max(0, items.findIndex(it => it.value.name === focusName));
    const picked = normalizePickResult(await pick({
      title: 'Provider cadangan (failover)',
      items,
      initial,
      allowManual: false,
      deleteAction: true,
      deleteLabel: 'delete',
      enterLabel: 'atur',
      notice: [notice, ...problems.map(p => '⚠ ' + p),
        order.length ? '' : 'Belum ada cadangan — Enter pada provider di bawah untuk menambah.']
        .filter(Boolean).join('\n'),
    }));
    notice = '';
    if (picked.cancelled) {
      return {
        output: changed
          ? `[fallback] cadangan berurutan: ${order.length ? order.join(' → ') : '(tidak ada)'} — provider active tetap ${cfg.provider || '-'}`
          : '[picker fallback dibatalkan — urutan tidak berubah]',
        summarized: true,
      };
    }
    const entry = pickedEntry(picked, 'fallback');
    if (!entry) return { output: '[picker fallback dibatalkan]', summarized: true };
    focusName = entry.name;
    const action = picked.action || (picked.value && picked.value.action);
    if (action === 'delete') {
      if (entry.role !== 'cadangan') {
        notice = entry.role === 'active'
          ? `⚠ ${entry.name} adalah provider active — tidak didelete dari sini; ganti provider active dengan /provider.`
          : `⚠ ${entry.name} belum jadi cadangan — tidak ada yang didelete.`;
        continue;
      }
      const next = order.filter(n => n !== entry.name);
      notice = `✓ ${entry.name} didelete dari cadangan — ${saveOrder(next)}`;
      focusName = next[Math.min(order.indexOf(entry.name), next.length - 1)] || cfg.provider;
      continue;
    }
    if (entry.role === 'active') {
      notice = `${entry.name} adalah provider active — failover hanya pindah ke cadangan sesudah retry transien habis, untuk sisa giliran itu saja; provider active config tidak berubah.`;
      continue;
    }
    if (entry.role === 'tambah') {
      const next = [...order, entry.name];
      notice = `✓ ${entry.name} ditambah sebagai cadangan ke-${next.length} — ${saveOrder(next)}`;
      continue;
    }
    // Cadangan terselect: naik/turun/delete dari submenu.
    const idx = order.indexOf(entry.name);
    const sub = normalizePickResult(await pick({
      title: `Cadangan ${idx + 1}. ${entry.name}`,
      items: [
        { label: 'Naik satu urutan', value: 'naik', hint: idx === 0 ? 'sudah paling atas' : `jadi ke-${idx}` },
        { label: 'Turun satu urutan', value: 'turun', hint: idx === order.length - 1 ? 'sudah paling bawah' : `jadi ke-${idx + 2}` },
        { label: 'Delete from cadangan', value: 'delete' },
        { label: 'Kembali ke daftar', value: 'back' },
      ],
      initial: 3,
      allowManual: false,
      notice: `Urutan sekarang: ${order.join(' → ')} · provider active: ${cfg.provider || '-'}`,
    }));
    if (sub.cancelled || sub.value === 'back') continue;
    if (sub.value === 'delete') {
      const next = order.filter(n => n !== entry.name);
      notice = `✓ ${entry.name} didelete dari cadangan — ${saveOrder(next)}`;
      focusName = next[Math.min(idx, next.length - 1)] || cfg.provider;
      continue;
    }
    const swapWith = sub.value === 'naik' ? idx - 1 : idx + 1;
    if (swapWith < 0 || swapWith >= order.length) {
      notice = `⚠ ${entry.name} sudah ${idx === 0 ? 'paling atas' : 'paling bawah'} — urutan tidak berubah.`;
      continue;
    }
    const next = [...order];
    next[idx] = order[swapWith];
    next[swapWith] = entry.name;
    notice = `✓ urutan cadangan: ${next.join(' → ')} — ${saveOrder(next)}`;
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
        ? 'awal session (sebelum giliran pertama)'
        : (userTexts[snap.turn - 1] || '(tanpa teks)');
      items.push({
        label: `giliran ${snap.turn}`,
        value: { kind: 'rewind', role: 'snapshot', turn: snap.turn },
        group: 'Percakapan (snapshot giliran)',
        hint: `${fmtWhen(storedTs.get(snap.turn))} · ${preview}${snap.checkpointId ? ' · ada checkpoint file' : ''}`,
        search: preview,
        summaryLabel: `giliran ${snap.turn}`,
      });
    }
    for (const m of checkpoints) {
      items.push({
        label: m.name ? one(m.name) : m.id,
        value: { kind: 'rewind', role: 'checkpoint', id: m.id },
        group: 'Checkpoint file (rollback file saja)',
        hint: `${fmtWhen(m.ts)} · ${copy.fmtInt((m.files || []).length)} file${m.auto ? ' · otomatis' : ''} · ${m.id}`,
        search: `${m.id} ${m.name || ''}`,
        summaryLabel: m.name ? one(m.name) : m.id,
      });
    }
    if (!items.length) {
      return {
        output: notice || '[rewind] belum ada titik rollback — belum ada giliran percakapan dan belum ada checkpoint file untuk folder ini. Buat checkpoint dengan /checkpoint.',
        summarized: !!notice,
      };
    }
    const picked = normalizePickResult(await pick({
      title: 'Select titik rollback',
      items,
      initial: 0,
      allowManual: false,
      enterLabel: 'select titik',
      notice,
    }));
    notice = '';
    if (picked.cancelled) {
      return { output: '[picker rewind dibatalkan — tidak ada yang diubah]', summarized: true };
    }
    const entry = pickedEntry(picked, 'rewind');
    if (!entry) return { output: '[picker rewind dibatalkan — tidak ada yang diubah]', summarized: true };

    if (entry.role === 'checkpoint') {
      const manifest = checkpointLib.findCheckpoint(entry.id);
      if (!manifest) { notice = '⚠ checkpoint tidak ditemukan lagi — daftar disegarkan.'; continue; }
      if (planMode) {
        notice = '[rollback] denied: mode plan (project tidak diubah).';
        continue;
      }
      const rbPlan = checkpointLib.planRollback(ctx.cwd, manifest.id);
      if (rbPlan.error) { notice = '⚠ [rollback] ' + rbPlan.error; continue; }
      const detail = [
        `checkpoint ${manifest.id}${manifest.name ? ' (' + one(manifest.name) + ')' : ''} · ${fmtWhen(manifest.ts)}`,
        `Cakupan: file saja (${copy.fmtInt((manifest.files || []).length)} file tercatat) — percakapan tidak dimundurkan.`,
        ...previewLines(checkpointLib.formatRollbackPlan(rbPlan).join('\n'), 14),
        'Keadaan sekarang di-snapshot dulu sebagai pengaman, jadi rollback ini bisa dibatalkan.',
      ].join('\n');
      const ok = await confirmPick(pick, {
        title: 'Rollback file ke titik ini?',
        yesLabel: 'Ya, rollback file',
        detail,
      });
      if (!ok) { notice = 'Rollback dibatalkan — tidak ada file diubah.'; continue; }
      return { output: rollbackText(checkpointLib.rollbackCheckpoint(ctx.cwd, manifest.id)), summarized: true };
    }

    // Titik snapshot percakapan.
    const n = fromTurn - entry.turn;
    const plan = sessionsLib.planRewind(msgs, ctxSnapshots(ctx, msgs), n);
    if (plan.error) { notice = '⚠ ' + plan.error; continue; }
    const checkpoint = plan.checkpointId ? checkpointLib.findCheckpoint(plan.checkpointId) : null;
    const rbPlan = checkpoint ? checkpointLib.planRollback(ctx.cwd, checkpoint.id) : null;
    const scopeLines = [
      `Titik: giliran ${plan.toTurn} · ${fmtWhen(storedTs.get(plan.toTurn))}`,
      `Cakupan: mundur ${copy.fmtInt(n)} giliran percakapan (giliran ${copy.fmtInt(plan.fromTurn)} → ${copy.fmtInt(plan.toTurn)}). Pesan sesudah titik ini hilang dari konteks session; tokens yang sudah terpakai tidak kembali.`,
    ];
    if (checkpoint && rbPlan && !rbPlan.error) {
      scopeLines.push(`Checkpoint file bersesuaian ${checkpoint.id}${checkpoint.name ? ' (' + one(checkpoint.name) + ')' : ''} · ${fmtWhen(checkpoint.ts)}:`);
      scopeLines.push(...previewLines(checkpointLib.formatRollbackPlan(rbPlan).join('\n'), 10));
      if (planMode) scopeLines.push('(mode plan: rollback file tidak boleh — hanya percakapan)');
    } else if (checkpoint) {
      scopeLines.push(`[file tidak di-rollback] checkpoint bersesuaian bermasalah: ${rbPlan ? rbPlan.error : 'tidak ditemukan'}`);
    } else {
      scopeLines.push('[file tidak di-rollback] tidak ada checkpoint bersesuaian untuk titik ini.');
    }
    const canFiles = !!(checkpoint && rbPlan && !rbPlan.error && !planMode);
    const scopeItems = [
      { label: 'Mundur percakapan saja', value: 'chat' },
    ];
    if (canFiles) {
      scopeItems.push({ label: 'Mundur + rollback file', value: 'files', hint: 'keadaan sekarang di-snapshot pengaman dulu' });
    }
    scopeItems.push({ label: 'Cancel', value: 'n', hint: 'no changes' });
    const scope = normalizePickResult(await pick({
      title: `Rollback ke giliran ${plan.toTurn}?`,
      items: scopeItems,
      initial: scopeItems.length - 1, // bawaan Cancel
      allowManual: false,
      notice: scopeLines.join('\n'),
    }));
    if (scope.cancelled || scope.value === 'n') {
      notice = 'Rewind dibatalkan — percakapan dan file tidak diubah.';
      continue;
    }
    const lines = [`[rewind] mundur ${copy.fmtInt(n)} giliran (giliran ${copy.fmtInt(plan.fromTurn)} → ${copy.fmtInt(plan.toTurn)}). Tokens session yang sudah terpakai tidak kembali.`];
    if (scope.value === 'files' && checkpoint) {
      lines.push(rollbackText(checkpointLib.rollbackCheckpoint(ctx.cwd, checkpoint.id)));
    } else if (checkpoint) {
      lines.push(`[file tidak di-rollback] checkpoint bersesuaian ${checkpoint.id} tersedia — rollback kapan pun: /rollback ${checkpoint.id}`);
    } else {
      lines.push('[file tidak di-rollback] tidak ada checkpoint bersesuaian untuk giliran ini.');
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
  const statusLabel = { pending: 'belum', in_progress: 'jalan', done: 'done' };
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
        ? '[todo] ⚠ file todo rusak (' + state.file + ') — daftar dimulai kosong, file lama dicadangkan saat penulisan berikut\n' : '';
      return {
        output: lastAction || head + todoLib.formatTodos(state.items, { numbered: true })
          + '\nUsage: /todo tambah <teks> · tersimpan persisten di ~/.keya/todos (per project, di luar repo).',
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
        hint: `${statusLabel[t.status] || t.status} · Enter ${t.status === 'done' ? 'buka lagi' : 'tandai done'}`,
        search: t.status,
        summaryLabel: t.text,
      })),
      initial: Math.min(focusIdx, state.items.length - 1),
      allowManual: false,
      deleteAction: true,
      deleteLabel: 'delete',
      enterLabel: 'tandai',
      notice: [notice, state.corrupt ? '⚠ file todo rusak — daftar dimulai kosong, file lama dicadangkan saat penulisan berikut' : '']
        .filter(Boolean).join('\n'),
    }));
    notice = '';
    if (picked.cancelled) {
      return {
        output: lastAction ? lastAction + '\n[picker todo ditutup]' : '[picker todo dibatalkan]',
        summarized: true,
      };
    }
    const entry = pickedEntry(picked, 'todo');
    if (!entry) return { output: '[picker todo dibatalkan]', summarized: true };
    focusIdx = entry.index;
    const action = picked.action || (picked.value && picked.value.action);
    try {
      if (action === 'delete') {
        const ok = await confirmPick(pick, {
          title: 'Delete todo ini?',
          yesLabel: 'Ya, delete todo',
          detail: entry.text,
        });
        if (!ok) { notice = 'Delete todo dibatalkan — tidak ada yang didelete.'; continue; }
        const i = locate(entry.id, entry.text);
        if (i < 0) { notice = '⚠ todo itu sudah tidak ada — daftar disegarkan.'; continue; }
        const r = todoLib.removeTodo(i + 1, { cwd: ctx.cwd, home: state.home });
        state.items = r.items;
        lastAction = `[todo] didelete: ${r.removed.text}`;
        notice = '✓ ' + lastAction;
        focusIdx = Math.min(i, Math.max(0, state.items.length - 1));
        continue;
      }
      const i = locate(entry.id, entry.text);
      if (i < 0) { notice = '⚠ todo itu sudah tidak ada — daftar disegarkan.'; continue; }
      const current = state.items[i];
      const nextStatus = current.status === 'done' ? 'pending' : 'done';
      state.items = todoLib.setTodoStatus(i + 1, nextStatus, { cwd: ctx.cwd, home: state.home });
      lastAction = `[todo] ${nextStatus === 'done' ? 'done' : 'dibuka lagi'}: ${current.text}`;
      notice = '✓ ' + lastAction;
      focusIdx = i;
    } catch (e) {
      notice = '⚠ [todo] ' + e.message;
    }
  }
}

// --- 10. /jobs + /queue: detail, Ctrl+D batalkan/delete ---
async function chooseJobsInteractive(ctx, pick) {
  if (!ctx.jobs) return { output: '[jobs] tugas background tidak tersedia di mode ini.', summarized: true };
  let notice = '';
  let lastAction = '';
  let focusId = null;
  const running = (j) => j.status === 'jalan' || j.status === 'menghentikan';
  const stopJob = async (job) => {
    const stopped = await ctx.jobs.stop(job.id);
    if (stopped && stopped.status === 'dihentikan') {
      return `[jobs #${stopped.id}] dihentikan (proses terkonfirmasi mati).`;
    }
    return `[jobs #${job.id}] belum mati sesudah SIGTERM+SIGKILL ke grup proses — status ${stopped ? stopped.status : 'tidak diketahui'}, cek lagi dengan /jobs.`;
  };
  for (;;) {
    const list = ctx.jobs.list();
    if (!list.length) {
      return { output: lastAction || jobsLib.formatJobs(ctx.jobs), summarized: !!lastAction };
    }
    const initial = Math.max(0, list.findIndex(j => j.id === focusId));
    const picked = normalizePickResult(await pick({
      title: 'Tugas background',
      items: list.map(j => ({
        label: `#${j.id} [${j.status}] ${jobsLib.briefCommand(j.command)}`,
        value: { kind: 'job', id: j.id },
        active: running(j),
        hint: `${jobsLib.fmtDuration(j)}${running(j) ? ' · Ctrl+D hentikan' : ' · sudah ' + j.status}`,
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
        output: lastAction ? lastAction + '\n[picker jobs ditutup]' : '[picker jobs dibatalkan]',
        summarized: true,
      };
    }
    const entry = pickedEntry(picked, 'job');
    if (!entry) return { output: '[picker jobs dibatalkan]', summarized: true };
    focusId = entry.id;
    const job = ctx.jobs.get(entry.id);
    if (!job) { notice = '⚠ job itu sudah tidak ada — daftar disegarkan.'; continue; }
    const action = picked.action || (picked.value && picked.value.action);
    if (action === 'delete' || !running(job)) {
      if (action === 'delete' && !running(job)) {
        notice = `⚠ job #${job.id} sudah ${job.status} — tidak bisa dibatalkan.`;
        continue;
      }
      if (action !== 'delete') {
        // Enter pada job done: detail saja.
        const detail = normalizePickResult(await pick({
          title: `Job #${job.id} [${job.status}]`,
          items: [{ label: 'Kembali ke daftar', value: 'back' }],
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
          { label: 'Hentikan job ini', value: 'stop' },
          { label: 'Kembali ke daftar', value: 'back' },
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
      notice = `⚠ job #${entry.id} sudah ${fresh ? fresh.status : 'tidak ada'} — tidak bisa dibatalkan.`;
      continue;
    }
    const ok = await confirmPick(pick, {
      title: `Hentikan job #${fresh.id}?`,
      yesLabel: 'Ya, hentikan job',
      detail: [
        one(fresh.command),
        `jalan ${jobsLib.fmtDuration(fresh)} · batas waktu ${jobsLib.fmtJobLimit(fresh.timeoutMs)}`,
        'SIGTERM ke grup proses, lalu SIGKILL bila diabaikan — diwait sampai mati.',
      ].join('\n'),
    });
    if (!ok) { notice = 'Hentikan job dibatalkan — job tetap jalan.'; continue; }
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
        lines.push('[queue] antre offline mati (offlineQueue:false / KEYA_OFFLINE_QUEUE=0) — prompt baru tidak diantre.');
      }
      return { output: lastAction || lines.join('\n'), summarized: !!lastAction };
    }
    const pickerItems = items.map((item, i) => ({
      label: `${i + 1}. ${one(item.text)}`,
      value: { kind: 'queue', id: item.id },
      hint: `${fmtWhen(item.queuedAt ? Date.parse(item.queuedAt) : null)}${item.cwd && item.cwd !== ctx.cwd ? ' · folder lain' : ''}`,
      search: item.text,
      summaryLabel: `${i + 1}. ${one(item.text).slice(0, 40)}`,
    }));
    if (resumePending) {
      pickerItems.push({
        label: 'giliran terputus waiting koneksi',
        value: { kind: 'queue', id: '__resume__' },
        hint: 'lanjut otomatis saat online · /queue lanjut',
        search: 'resume lanjut',
        summaryLabel: 'giliran terputus',
      });
    }
    const initial = Math.max(0, pickerItems.findIndex(it => it.value.id === focusId));
    const picked = normalizePickResult(await pick({
      title: 'Antre prompt offline',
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
        output: lastAction ? lastAction + '\n[picker queue ditutup]' : '[picker queue dibatalkan]',
        summarized: true,
      };
    }
    const entry = pickedEntry(picked, 'queue');
    if (!entry) return { output: '[picker queue dibatalkan]', summarized: true };
    focusId = entry.id;
    const action = picked.action || (picked.value && picked.value.action);

    if (entry.id === '__resume__') {
      if (action !== 'delete') {
        const detail = normalizePickResult(await pick({
          title: 'Giliran terputus',
          items: [
            { label: 'Cancel lanjut otomatis', value: 'cancel' },
            { label: 'Kembali ke daftar', value: 'back' },
          ],
          initial: 1,
          allowManual: false,
          notice: 'Ada giliran terputus waiting koneksi — lanjut otomatis saat online, atau sekarang lewat /queue lanjut.',
        }));
        if (detail.cancelled || detail.value === 'back') continue;
        if (detail.value !== 'cancel') continue;
      }
      const ok = await confirmPick(pick, {
        title: 'Cancel lanjut otomatis?',
        yesLabel: 'Ya, batalkan',
        detail: 'Giliran terputus tidak dilanjutkan otomatis saat koneksi balik. Riwayatnya tetap ada; lanjut manual kapan pun dengan /queue lanjut.',
      });
      if (!ok) { notice = 'Pembatalan dibatalkan — lanjut otomatis tetap active.'; continue; }
      if (ctx.queueControl && ctx.queueControl.cancelResume) ctx.queueControl.cancelResume();
      if (ctx.queueControl && ctx.queueControl.onChanged) ctx.queueControl.onChanged();
      lastAction = '[queue] lanjut otomatis giliran terputus dibatalkan.';
      notice = '✓ ' + lastAction;
      continue;
    }

    const item = items.find(i => i.id === entry.id);
    if (!item) { notice = '⚠ prompt antre itu sudah tidak ada — daftar disegarkan.'; continue; }
    if (action !== 'delete') {
      const detail = normalizePickResult(await pick({
        title: 'Prompt antre',
        items: [
          { label: 'Cancel prompt ini', value: 'cancel' },
          { label: 'Kembali ke daftar', value: 'back' },
        ],
        initial: 1,
        allowManual: false,
        notice: [
          `[${item.id}] · ${fmtWhen(item.queuedAt ? Date.parse(item.queuedAt) : null)}${item.cwd && item.cwd !== ctx.cwd ? ' · folder asal ' + clipMiddle(item.cwd, 60) + ' (tidak dikirim otomatis dari folder ini)' : ''}`,
          '',
          ...previewLines(item.text, 16),
        ].join('\n'),
      }));
      if (detail.cancelled || detail.value === 'back') continue;
      if (detail.value !== 'cancel') continue;
    }
    const ok = await confirmPick(pick, {
      title: 'Cancel prompt antre ini?',
      yesLabel: 'Ya, batalkan prompt',
      detail: previewLines(item.text, 8).join('\n') + '\nPrompt ini tidak akan dikirim.',
    });
    if (!ok) { notice = 'Pembatalan dibatalkan — prompt tetap antre.'; continue; }
    if (!removeItem(item)) { notice = '⚠ prompt antre itu sudah tidak ada — daftar disegarkan.'; continue; }
    lastAction = '[queue] 1 prompt antre dibatalkan — tidak akan dikirim.';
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
        output: lastAction ? lastAction + '\n[picker tampilan ditutup]' : '[picker tampilan dibatalkan]',
        summarized: true,
      };
    }
    const entry = pickedEntry(picked, 'tampilan');
    if (!entry) return { output: '[picker tampilan dibatalkan]', summarized: true };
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
    `combo ${name} [${combo.strategy}]${ctx.cfg.activeCombo === name ? ' · active' : ''}`,
    ...comboLib.comboMembersWithStatus(probeCfg, combo).map(m =>
      `  ${m.index + 1}. ${m.provider}/${one(m.model)}${m.ok ? '' : ` — ⚠ dilewati: ${m.reason}`}`),
  ];
  if (combo.strategy === 'vote') lines.push('⚠ ' + comboLib.voteCostWarning(name, combo.members.length));
  if (combo.strategy === 'rotasi') lines.push('Rotasi bergiliran tiap giliran, mulai anggota pertama tiap session/aktivasi.');
  if (combo.strategy === 'fallback') lines.push('Fallback: anggota failed transien/slow token pertama/model hilang → anggota berikut, tool done tidak diulang.');
  return lines.join('\n');
}

async function pickComboStrategy(pick, current) {
  const hints = {
    fallback: 'anggota pertama failed/slow → anggota berikut',
    rotasi: 'tiap giliran anggota berikutnya bergiliran',
    vote: '⚠ jawaban teks singkat ditanyakan ke semua anggota — biaya tokens berlipat',
  };
  const picked = normalizePickResult(await pick({
    title: 'Strategi combo',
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
    ? '⚠ Strategi vote butuh minimal 2 anggota dan biaya tokens berlipat (maks '
      + comboLib.VOTE_MAX_MEMBERS + ' anggota ditanya).'
    : '';
  const keyOf = (m) => m.provider + '\n' + m.model;
  for (;;) {
    const items = [{
      label: `Selesai (${selected.length} anggota)`,
      value: { kind: 'combo-member', role: 'done' },
      hint: selected.length
        ? selected.map(m => `${m.provider}/${m.model}`).join(' → ')
        : 'select minimal 1 anggota dulu',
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
          hint: at >= 0 ? `anggota ke-${at + 1} · Enter delete` : 'Enter tambah',
          summaryLabel: `${g.name} · ${model}`,
        });
      }
    }
    const picked = normalizePickResult(await pick({
      title: 'Anggota combo (Enter tambah/delete)',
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
        notice = `⚠ Combo ${strategy} butuh minimal ${min} anggota — select lagi.`;
        continue;
      }
      return selected;
    }
    const at = selected.findIndex(m => keyOf(m) === entry.provider + '\n' + entry.model);
    if (at >= 0) selected = selected.filter((_, i) => i !== at);
    else if (selected.length >= comboLib.COMBO_MAX_MEMBERS) {
      notice = `⚠ Maks ${comboLib.COMBO_MAX_MEMBERS} anggota per combo.`;
    } else selected = [...selected, { provider: entry.provider, model: entry.model }];
  }
}

async function chooseComboInteractive(ctx, pick, askText) {
  let notice = '';
  const saveCombos = (combos, activeCombo) => {
    const r = comboLib.persistCombos(combos, activeCombo);
    ctx.cfg.combos = comboLib.normalizeCombos(combos);
    ctx.cfg.providers = loadStore(false).providers;
    return r.saved ? 'tersimpan di config'
      : `⚠ tidak tersimpan ke config (${r.error}) — berlaku session ini saja`;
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
        + (combos[name].strategy === 'vote' ? ' · ⚠ biaya berlipat' : ''),
      search: `${combos[name].strategy} ${combos[name].members.map(m => `${m.provider} ${m.model}`).join(' ')}`,
      summaryLabel: `combo ${name}`,
    }));
    items.push({
      label: '+ Buat combo baru',
      value: { kind: 'combo', role: 'create' },
      hint: 'nama → strategi → anggota lintas provider',
      summaryLabel: 'buat combo',
    });
    if (ctx.cfg.activeCombo || ctx.cfg.comboEnvBlocked) {
      items.push({
        label: 'Matikan combo active',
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
      enterLabel: 'atur',
      notice: [notice,
        ctx.cfg.comboEnvBlocked
          ? `⚠ Combo "${ctx.cfg.comboEnvBlocked}" tersimpan active tapi env KEYA_MODEL/KEYA_PROVIDER session ini menang — combo tidak dipakai session ini.`
          : '',
        names.length ? '' : 'Belum ada combo — buat yang pertama. Combo juga muncul sebagai pilihan di /models.']
        .filter(Boolean).join('\n'),
    }));
    notice = '';
    if (picked.cancelled) return { output: '[picker combo dibatalkan]', summarized: true };
    const entry = pickedEntry(picked, 'combo');
    if (!entry) return { output: '[picker combo dibatalkan]', summarized: true };
    const action = picked.action || (picked.value && picked.value.action);

    if (entry.role === 'off') {
      const name = ctx.cfg.activeCombo || ctx.cfg.comboEnvBlocked;
      deactivateCombo(ctx);
      return {
        output: `[combo] combo "${name}" dimatikan — model/provider active tetap ${ctx.cfg.provider || '-'}/${ctx.cfg.model || '-'}; failover /fallback berlaku lagi.`,
        summarized: true, compactHeader: true,
      };
    }
    if (entry.role === 'create') {
      if (names.length >= comboLib.COMBO_MAX) {
        notice = `⚠ Maks ${comboLib.COMBO_MAX} combo tersimpan — delete yang tidak dipakai dulu.`;
        continue;
      }
      if (typeof askText !== 'function') {
        return {
          output: '[combo] buat combo butuh isian nama — pakai pipa: /combo buat <nama> <fallback|rotasi|vote> <provider/model,provider/model>',
          summarized: true,
        };
      }
      const ans = await askText({
        label: 'Nama combo',
        hint: 'tanpa spasi/garis miring, mis. hemat-cepat',
      });
      if (!ans || ans.cancelled) { notice = 'Buat combo dibatalkan.'; continue; }
      const name = String(ans.value || '').trim();
      const nameErr = comboLib.comboNameError(name);
      if (nameErr) { notice = '⚠ ' + nameErr; continue; }
      if (Object.prototype.hasOwnProperty.call(combos, name)) {
        notice = `⚠ Combo "${name}" sudah ada — edit dari daftar.`;
        continue;
      }
      const strategy = await pickComboStrategy(pick, 'fallback');
      if (!strategy) { notice = 'Buat combo dibatalkan.'; continue; }
      const members = await pickComboMembers(ctx, pick, [], strategy);
      if (!members) { notice = 'Buat combo dibatalkan — tidak ada yang disimpan.'; continue; }
      combos[name] = { strategy, members };
      notice = `✓ combo "${name}" [${strategy}] dibuat: ${members.map(m => `${m.provider}/${m.model}`).join(' → ')} — ${saveCombos(combos)}. Aktifkan dari daftar ini atau /combo pakai ${name}.`
        + (strategy === 'vote' ? '\n⚠ ' + comboLib.voteCostWarning(name, members.length) : '');
      continue;
    }

    const name = entry.name;
    const combo = combos[name];
    if (!combo) { notice = `⚠ Combo "${name}" sudah tidak ada — daftar disegarkan.`; continue; }
    if (action === 'delete') {
      const ok = await confirmPick(pick, {
        title: `Delete combo ${name}?`,
        yesLabel: 'Ya, delete combo',
        detail: comboDetailText(ctx, name, combo)
          + (ctx.cfg.activeCombo === name ? '\nCombo ini sedang active — sesudah didelete combo mati, model/provider efektif tetap.' : ''),
      });
      if (!ok) { notice = 'Delete combo dibatalkan.'; continue; }
      const wasActive = ctx.cfg.activeCombo === name || ctx.cfg.comboEnvBlocked === name;
      delete combos[name];
      const note = saveCombos(combos, wasActive ? null : undefined);
      if (wasActive) { ctx.cfg.activeCombo = null; ctx.cfg.comboEnvBlocked = null; }
      notice = `✓ combo "${name}" didelete${wasActive ? ' (sedang active — combo dimatikan)' : ''} — ${note}`;
      continue;
    }
    const sub = normalizePickResult(await pick({
      title: `Combo ${name} [${combo.strategy}]`,
      items: [
        { label: 'Usage combo ini', value: 'pakai', hint: ctx.cfg.activeCombo === name ? 'sedang active' : 'tersimpan, berlaku giliran berikut' },
        { label: 'Edit anggota', value: 'anggota', hint: 'tambah/delete model, urutan dipertahankan' },
        { label: 'Switch strategi', value: 'strategi', hint: comboLib.STRATEGY_LABELS[combo.strategy] },
        { label: 'Delete combo', value: 'delete' },
        { label: 'Kembali ke daftar', value: 'back' },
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
        yesLabel: 'Ya, delete combo',
        detail: comboDetailText(ctx, name, combo),
      });
      if (!ok) { notice = 'Delete combo dibatalkan.'; continue; }
      const wasActive = ctx.cfg.activeCombo === name || ctx.cfg.comboEnvBlocked === name;
      delete combos[name];
      const note = saveCombos(combos, wasActive ? null : undefined);
      if (wasActive) { ctx.cfg.activeCombo = null; ctx.cfg.comboEnvBlocked = null; }
      notice = `✓ combo "${name}" didelete${wasActive ? ' (sedang active — combo dimatikan)' : ''} — ${note}`;
      continue;
    }
    if (sub.value === 'strategi') {
      const strategy = await pickComboStrategy(pick, combo.strategy);
      if (!strategy) { notice = 'Switch strategi dibatalkan.'; continue; }
      if (strategy === 'vote' && combo.members.length < 2) {
        notice = '⚠ Strategi vote butuh minimal 2 anggota — tambah anggota dulu lewat Edit anggota.';
        continue;
      }
      combos[name] = { ...combo, strategy };
      const note = saveCombos(combos);
      if (ctx.cfg.activeCombo === name && ctx.cfg._comboState) {
        ctx.cfg._comboState.nextIndex = 0;
        ctx.cfg._comboState.lastServed = null;
      }
      notice = `✓ strategi combo "${name}": ${strategy} — ${note}`
        + (strategy === 'vote' ? '\n⚠ ' + comboLib.voteCostWarning(name, combo.members.length) : '');
      continue;
    }
    if (sub.value === 'anggota') {
      const members = await pickComboMembers(ctx, pick, combo.members, combo.strategy);
      if (!members) { notice = 'Edit anggota dibatalkan — combo tidak berubah.'; continue; }
      combos[name] = { ...combo, members };
      const note = saveCombos(combos);
      if (ctx.cfg.activeCombo === name && ctx.cfg._comboState) {
        ctx.cfg._comboState.nextIndex = 0;
        ctx.cfg._comboState.lastServed = null;
      }
      notice = `✓ anggota combo "${name}": ${members.map(m => `${m.provider}/${m.model}`).join(' → ')} — ${note}`;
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
