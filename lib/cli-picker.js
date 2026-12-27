'use strict';
// Picker interaktif /theme, /skills, /agents, /commands, /trust
// (v0.60.0): memakai komponen filter bersama yang sama dengan
// /models dan /sessions (lib/prompt.js createFilterState di mode
// simpel, waitFilterPicker di dashboard) — panah ↑↓/j/k, ketik
// filter, PgUp/PgDn, Enter, Esc, Ctrl+D untuk hapus/cabut dengan
// konfirmasi berbawaan Batal. Pipa/non-TTY tidak lewat sini:
// processSlash tetap mencetak daftar teks lama.
//
// pick(opts) = callback platform, hasil { value, action?,
// cancelled?, summarized? } (bentuk sama seperti cli-model).
// askText({label, hint}) = isian satu baris untuk argumen command,
// hasil { value } | { cancelled }.
const path = require('path');
const ui = require('./ui');
const copy = require('./copy');
const skillsLib = require('./skills');
const agentsLib = require('./agents');
const commandsLib = require('./commands');
const trustLib = require('./trust');
const { BUILTIN_SLASH } = require('./cli-help');
const { projectTrustItems } = require('./cli-project');
const { applyTheme, loadManualSkill, normalizePickResult } = require('./cli-model');
const { sanitizeTerminalText } = require('./frontmatter');
const { cutWord, clipMiddle } = require('./brief');

const one = (v) => sanitizeTerminalText(String(v == null ? '' : v)).replace(/\s+/g, ' ').trim();

// Pratinjau isi untuk tampilan detail picker: baris pertama saja,
// tiap baris dibatasi, sisa disebut jujur. Teks disanitasi supaya
// isi file pihak ketiga tidak memalsukan tampilan picker.
function previewLines(body, maxLines = 12) {
  const all = sanitizeTerminalText(String(body || '')).split('\n');
  const shown = all.slice(0, maxLines).map(l => cutWord(l.replace(/\t/g, '  '), 160));
  if (all.length > maxLines) {
    shown.push(`… ${copy.fmtInt(all.length - maxLines)} baris lain tidak ditampilkan di pratinjau`);
  }
  return shown;
}

// Konfirmasi picker bersama: bawaan Batal (initial menunjuk Batal),
// Esc = batal. detail tampil sebagai notice di atas pilihan.
async function confirmPick(pick, { title, yesLabel, detail = '' }) {
  const conf = normalizePickResult(await pick({
    title,
    items: [
      { label: yesLabel, value: 'y' },
      { label: 'Batal', value: 'n', hint: 'tidak ada yang berubah' },
    ],
    initial: 1,
    allowManual: false,
    notice: detail,
  }));
  return !conf.cancelled && conf.value === 'y';
}

// --- 1. /theme: pratinjau langsung, Enter simpan, Esc pulihkan ---
async function chooseThemeInteractive(ctx, pick) {
  const original = ui.getTheme();
  let applied = false;
  try {
    const result = normalizePickResult(await pick({
      title: 'Pilih tema (pratinjau langsung)',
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

// --- 2. /skills: Enter detail, Ctrl+D hapus skill global ---
function skillDetailText(skill, untrusted) {
  const lines = [
    `${skill.name} [${skill.source}]${skill.version ? ' v' + one(skill.version) : ''}`,
    skill.description ? one(skill.description) : '(tanpa deskripsi)',
    'file: ' + clipMiddle(String(skill.path || ''), 72),
  ];
  if (untrusted) {
    lines.push('belum dipercaya — tidak aktif dan tidak bisa dimuat; izinkan dengan /trust skills/' + skill.name);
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
      title: 'Pilih skill',
      items: entries.map(({ skill: s, untrusted }) => ({
        label: s.name,
        value: { skill: s, untrusted },
        hint: `[${s.source}]${untrusted ? ' belum dipercaya' : ''} ${s.description ? one(s.description) : ''}`,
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
      // Hanya skill global yang boleh dihapus dari picker (jalur
      // removeSkill yang sama dengan `keya skill remove`); skill
      // project milik folder project, tidak disentuh dari sini.
      if (skill.source !== 'global' || untrusted) {
        notice = `⚠ skill ${skill.name} berasal dari project (.keya/skills) — tidak dihapus dari picker; hapus foldernya manual bila memang mau, atau matikan lewat /trust matikan skills/${skill.name}`;
        continue;
      }
      const dest = path.join(skillsLib.globalSkillsDir(), skill.name);
      if (path.resolve(skill.dir || '') !== path.resolve(dest)) {
        notice = `⚠ skill ${skill.name} tinggal di folder ${skill.dir} (nama folder beda dari nama skill) — tidak dihapus dari picker supaya tidak salah sasaran; hapus manual folder itu`;
        continue;
      }
      const ok = await confirmPick(pick, {
        title: `Hapus skill ${skill.name}?`,
        yesLabel: 'Ya, hapus permanen',
        detail: [skill.description ? one(skill.description) : '(tanpa deskripsi)',
          'folder: ' + clipMiddle(String(skill.dir), 72),
          'Folder skill global ini hilang permanen dan tidak bisa dikembalikan.'].join('\n'),
      });
      if (!ok) { notice = 'Hapus skill dibatalkan — tidak ada yang dihapus.'; continue; }
      try {
        skillsLib.removeSkill(skill.name);
        notice = `✓ skill dihapus: ${skill.name}`;
      } catch (e) {
        notice = '⚠ [hapus skill] ' + e.message;
      }
      continue;
    }
    // Enter = detail: pratinjau isi + aksi muat/isi penuh/kembali.
    const detailItems = untrusted
      ? [{ label: 'Kembali ke daftar', value: 'back' }]
      : [
        { label: 'Muat skill ini', value: 'load', hint: 'berlaku mulai giliran berikut' },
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
          shown.push(`… ${copy.fmtInt(all.length - cap)} baris lain tidak ditampilkan — isi utuh di ${skill.path}`);
        }
        return { output: `[skill ${skill.name} · ${skill.source}]\n` + shown.join('\n'), summarized: true };
      } catch (e) {
        notice = '⚠ [skill] gagal memuat: ' + e.message;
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
    lines.push('belum dipercaya — tidak bisa didelegasikan; izinkan dengan /trust agents/' + agent.name);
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
      title: 'Pilih agent',
      items: result.agents.map(a => ({
        label: a.name,
        value: a,
        hint: `[${a.source}]${a.source === 'project' && !a.trusted ? ' belum dipercaya' : ''} ${a.description ? one(a.description) : ''}`,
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

// --- 4. /commands: Enter menjalankan command terpilih ---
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
      title: 'Pilih command',
      items: entries.map(({ cmd: c, shadowed }) => ({
        label: '/' + c.name + (c.argumentHint ? ' ' + one(c.argumentHint) : ''),
        value: { cmd: c, shadowed },
        hint: `[${c.source}]${c.conflict ? ' bentrok builtin' : shadowed || (c.source === 'project' && !c.trusted) ? ' belum dipercaya' : ''} ${c.description ? one(c.description) : ''}`,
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
      notice = `⚠ /${cmd.name} versi project belum dipercaya dan tidak menimpa versi global yang aktif — izinkan dulu dengan /trust commands/${cmd.name}`;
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
        notice = `Menjalankan /${cmd.name} dibatalkan — command tidak dijalankan.`;
        continue;
      }
      args = String(ans.value || '').trim();
    }
    // Pemanggil menjalankan runSlash persis seperti user mengetiknya
    // (trust prompt, mode/model/agent frontmatter, giliran user) —
    // sesudah sesi picker ditutup, jadi prompt izin tidak bentrok
    // dengan stdin raw picker.
    return { output: '', runSlash: '/' + cmd.name + (args ? ' ' + args : ''), summarized: true };
  }
}

// --- 5. /trust: Enter/Ctrl+D cabut izin item aktif ---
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
        output: notice || '[trust] tidak ada item project yang sedang dipercaya/aktif di folder ini — daftar + status lengkap tetap di /trust <argumen> atau pipa; nyalakan item dengan /trust nyalakan <jenis>/<nama>.',
        summarized: !!notice,
      };
    }
    const picked = normalizePickResult(await pick({
      title: 'Cabut izin item project',
      items: active.map(({ kind, item }) => ({
        label: trustDisplayName(kind, item),
        value: { kind, item },
        group: TRUST_KIND_LABELS[kind] || kind,
        hint: item.detail ? one(item.detail) : (item.description ? one(item.description) : 'aktif'),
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
      `${TRUST_KIND_LABELS[kind] || kind}: ${trustDisplayName(kind, item)} — aktif`,
      'file: ' + clipMiddle(String(item.path || ''), 72),
      item.description ? one(item.description) : null,
      item.detail ? one(item.detail) : null,
      'Sesudah dicabut item ini tidak aktif lagi sampai dinyalakan dengan /trust nyalakan '
        + `${kind}/${item.name}.`,
    ].filter(Boolean).join('\n');
    const ok = await confirmPick(pick, {
      title: `Cabut izin ${trustDisplayName(kind, item)}?`,
      yesLabel: 'Ya, cabut izin',
      detail,
    });
    if (!ok) { notice = 'Cabut izin dibatalkan — tidak ada yang berubah.'; continue; }
    try {
      trustLib.recordUntrust(item.trustPath || item.path);
      notice = `✓ izin dicabut: ${trustDisplayName(kind, item)} — tidak aktif mulai pemakaian berikut; nyalakan lagi: /trust nyalakan ${kind}/${item.name}`;
    } catch (e) {
      notice = '⚠ [trust] gagal mencatat: ' + e.message;
    }
  }
}

module.exports = {
  chooseThemeInteractive, chooseSkillInteractive, chooseAgentInteractive,
  chooseCommandInteractive, chooseTrustInteractive,
  commandNeedsArgs, trustDisplayName,
};
