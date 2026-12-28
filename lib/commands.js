'use strict';
const { str: strOrEmpty } = require('./compat');
// Custom commands (v0.26.0): file .keya/commands/<nama>.md (project) dan
// ~/.keya/commands/<nama>.md (global) menjadi slash command /<nama>.
// Isi file = template prompt dengan placeholder $ARGUMENTS dan $1..$9.
// Frontmatter opsional: description, argument-hint, model, mode, agent.
//   - model/mode: berlaku untuk giliran command itu saja, lalu dipulihkan.
//   - agent: prompt hasil substitusi didelegasikan ke subagent itu
//     (v0.27.0, lib/agents.js); agent tidak ditemukan / untrusted
//     = command denied jujur, tidak jalan sebagai prompt biasa.
// Nama bentrok builtin: builtin menang, custom-nya ditandai conflict dan
// tidak pernah jalan. Project TERPERCAYA menang atas global bila nama
// sama; project belum-terpercaya TIDAK menimpa/mematikan global bernama
// sama (audit temuan 15, pola skills) — ia masuk daftar `untrusted`
// terpisah untuk /trust + /commands, global tetap yang jalan.
// Command project = prompt pihak ketiga: wajib trust (hash isi file di
// ~/.keya/trust.json) sebelum jalan pertama; global milik user sendiri.
const path = require('path');
const { parseFrontmatter, metaString, sanitizeTerminalText } = require('./frontmatter');
const { scanMdRoot } = require('./md-files');
const { isTrusted, keyaDir, trustSnapshot } = require('./trust');
const { cutWord, clipMiddle } = require('./brief');

const VALID_MODES = ['ask', 'plan', 'yolo'];

// Urutan izin mode: plan (read-only) < ask (tanya dulu) < yolo (bebas).
// Mode frontmatter command hanya boleh MENURUNKAN izin relatif mode session
// saat ini, tidak pernah menaikkan: command mode:yolo di session plan/ask
// tetap jalan di mode session (catatan jujur ke user), command mode:plan di
// session yolo menurunkan giliran itu ke plan. Tanpa ini, command project
// (atau global yang lupa) bisa diam-diam meng-escalate session plan jadi
// yolo — persis yang mode plan harus cegah.
const MODE_RANK = { plan: 0, ask: 1, yolo: 2 };

function resolveCommandMode(sessionMode, commandMode) {
  const session = MODE_RANK[sessionMode] !== undefined ? sessionMode : 'ask';
  if (!commandMode || MODE_RANK[commandMode] === undefined) {
    return { mode: session, requested: commandMode || null, clamped: false, note: null };
  }
  if (MODE_RANK[commandMode] <= MODE_RANK[session]) {
    return { mode: commandMode, requested: commandMode, clamped: false, note: null };
  }
  return {
    mode: session,
    requested: commandMode,
    clamped: true,
    note: `mode command ${commandMode} diturunkan ke mode session ${session} (command tidak boleh menaikkan izin session)`,
  };
}

// sanitizeTerminalText: lib/frontmatter (temuan 19) — dipakai templatePreview.

// Overview isi template untuk prompt trust: maks 3 lines pertama yang
// tidak kosong, tiap lines dipotong 120 char, sudah disanitasi.
function templatePreview(body, maxLines = 3) {
  const lines = sanitizeTerminalText(body).split(/\r?\n/)
    .map(l => l.trim()).filter(Boolean).slice(0, maxLines)
    .map(l => (l.length > 120 ? l.slice(0, 119) + '…' : l));
  return lines;
}

function globalCommandsDir(home) { return path.join(keyaDir(home), 'commands'); }
function projectCommandsDir(cwd) { return path.join(cwd || process.cwd(), '.keya', 'commands'); }

function discoverCommands({ cwd = process.cwd(), home, builtinNames = [] } = {}) {
  const builtins = new Set(builtinNames.map(s => String(s).toLowerCase()));
  const problems = [];
  const found = [];
  for (const [root, source] of [[globalCommandsDir(home), 'global'], [projectCommandsDir(cwd), 'project']]) {
    const r = scanMdRoot(root, source);
    problems.push(...r.problems);
    found.push(...r.files);
  }
  const byName = new Map();
  const overridden = [];
  const untrusted = [];
  const snapshot = trustSnapshot(home);
  for (const f of found) {
    const { meta, body } = f.parsed || parseFrontmatter(f.content); // parsed dari cache discovery (temuan 39)
    const cmd = {
      name: f.name,
      description: metaString(meta, 'description'),
      argumentHint: metaString(meta, 'argument-hint') || metaString(meta, 'argumenthint'),
      model: metaString(meta, 'model') || null,
      mode: metaString(meta, 'mode').toLowerCase() || null,
      agent: metaString(meta, 'agent') || null,
      body: body.trim(),
      path: f.path,
      source: f.source,
      hash: f.hash,
      trusted: f.source === 'global' ? true : isTrusted(f.path, f.hash, { home, snapshot }),
      conflict: builtins.has(f.name.toLowerCase()),
    };
    const prev = byName.get(cmd.name);
    // Temuan 15: project belum-terpercaya tidak boleh menimpa global.
    // Bila global bernama sama ada, global tetap active dan versi project
    // hanya tercatat di `untrusted` (tetap bisa di-/trust). Tanpa global,
    // command project tetap di daftar utama supaya pemanggilan /<nama>
    // memicu prompt trust seperti sebelumnya.
    if (cmd.source === 'project' && !cmd.trusted && prev && prev.source === 'global') {
      untrusted.push(cmd);
      continue;
    }
    if (prev) overridden.push({ name: prev.name, source: prev.source, by: cmd.source });
    byName.set(cmd.name, cmd); // project terpercaya dipindai belakangan: menang
  }
  const commands = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  untrusted.sort((a, b) => a.name.localeCompare(b.name));
  return { commands, untrusted, problems, overridden };
}

function findCommand(result, name) {
  const q = String(name || '').trim().toLowerCase();
  return ((result && result.commands) || []).find(c => c.name.toLowerCase() === q) || null;
}

// Pisah argumen menghormati kutip: satu "dua tiga" 'empat lima' ->
// [satu, dua tiga, empat lima]. Kutip tak tertutup: sisa jadi satu argumen.
function splitArgs(argString) {
  const s = strOrEmpty(argString);
  const out = [];
  let cur = '';
  let quote = null;
  let started = false;
  for (const ch of s) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started || cur) { out.push(cur); cur = ''; started = false; }
    } else {
      cur += ch;
      started = true;
    }
  }
  if (started || cur) out.push(cur);
  return out;
}

// Expand template: $ARGUMENTS = seluruh argumen apa adanya, $1..$9 =
// argumen posisional (kutip dihormati), yang tidak ada jadi kosong.
// Template tanpa placeholder tapi user memberi argumen: argumen ditempel
// di akhir — tidak hilang diam-diam.
function expandCommand(cmd, argString) {
  const args = strOrEmpty(argString).trim();
  const parts = splitArgs(args);
  const body = String((cmd && cmd.body) || '');
  let used = false;
  const out = body.replace(/\$ARGUMENTS\b|\$([1-9])/g, (m, n) => {
    used = true;
    return n ? (parts[Number(n) - 1] || '') : args;
  });
  if (!used && args) return out + '\n\n' + args;
  return out;
}

function formatCommands(result) {
  const commands = (result && result.commands) || [];
  const untrusted = (result && result.untrusted) || [];
  const problems = (result && result.problems) || [];
  const one = (v) => sanitizeTerminalText(v).replace(/\s+/g, ' ').trim();
  // List di HP sempit (temuan 36): deskripsi/hint/meta dipotong
  // elipsis satu lines, bukan dinding teks tak berujung.
  const desc = (v) => cutWord(one(v), 100);
  const lines = [];
  if (!commands.length && !untrusted.length && !problems.length) {
    return '[commands] belum ada custom command. Buat .keya/commands/<nama>.md di project atau ~/.keya/commands/<nama>.md untuk global, lalu panggil /<nama>.';
  }
  lines.push('Custom commands:');
  for (const c of commands) {
    const hint = c.argumentHint ? ' ' + cutWord(one(c.argumentHint), 40) : '';
    const status = c.conflict
      ? ' — ⚠ bentrok dengan builtin /' + c.name + ': builtin menang, command ini tidak jalan'
      : c.source === 'project' && !c.trusted
        ? ' — untrusted (izinkan dengan /trust ' + c.name + ')'
        : '';
    lines.push(`  /${one(c.name)}${hint} [${c.source}]${c.description ? ' — ' + desc(c.description) : ''}${status}`);
    const meta = [
      c.model ? 'model=' + clipMiddle(one(c.model), 40) : null,
      c.mode ? 'mode ' + one(c.mode) : null,
      c.agent ? 'agent=' + cutWord(one(c.agent), 40) + ' (delegasi subagent)' : null,
    ].filter(Boolean);
    if (meta.length) lines.push('      ' + meta.join(' · '));
  }
  for (const c of untrusted) {
    lines.push(`  /${one(c.name)} [project]${c.description ? ' — ' + desc(c.description) : ''} — untrusted, tidak menimpa versi global yang active (izinkan dengan /trust ${one(c.name)})`);
  }
  for (const o of (result && result.overridden) || []) {
    lines.push(`  (${one(o.name)} [${o.source}] ditimpa versi ${o.by})`);
  }
  if (problems.length) {
    lines.push('Bermasalah (dilewati):');
    for (const p of problems) lines.push(`  ⚠ ${one(p.name)} [${p.source}]: ${cutWord(one(p.reason), 140)}`);
  }
  return lines.join('\n');
}

module.exports = {
  discoverCommands, findCommand, expandCommand, splitArgs, formatCommands,
  globalCommandsDir, projectCommandsDir, VALID_MODES,
  MODE_RANK, resolveCommandMode, sanitizeTerminalText, templatePreview,
};
