'use strict';
// Custom commands (v0.26.0): file .keya/commands/<nama>.md (project) dan
// ~/.keya/commands/<nama>.md (global) menjadi slash command /<nama>.
// Isi file = template prompt dengan placeholder $ARGUMENTS dan $1..$9.
// Frontmatter opsional: description, argument-hint, model, mode, agent.
//   - model/mode: berlaku untuk giliran command itu saja, lalu dipulihkan.
//   - agent: prompt hasil substitusi didelegasikan ke subagent itu
//     (v0.27.0, lib/agents.js); agent tidak ditemukan / belum dipercaya
//     = command ditolak jujur, tidak jalan sebagai prompt biasa.
// Nama bentrok builtin: builtin menang, custom-nya ditandai conflict dan
// tidak pernah jalan. Project menang atas global bila nama sama.
// Command project = prompt pihak ketiga: wajib trust (hash isi file di
// ~/.keya/trust.json) sebelum jalan pertama; global milik user sendiri.
const path = require('path');
const { parseFrontmatter, metaString } = require('./frontmatter');
const { scanMdRoot } = require('./md-files');
const { isTrusted, keyaDir } = require('./trust');

const VALID_MODES = ['ask', 'plan', 'yolo'];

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
  for (const f of found) {
    const { meta, body } = parseFrontmatter(f.content);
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
      trusted: f.source === 'global' ? true : isTrusted(f.path, f.hash, { home }),
      conflict: builtins.has(f.name.toLowerCase()),
    };
    const prev = byName.get(cmd.name);
    if (prev) overridden.push({ name: prev.name, source: prev.source, by: cmd.source });
    byName.set(cmd.name, cmd); // project dipindai belakangan: menang
  }
  const commands = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { commands, problems, overridden };
}

function findCommand(result, name) {
  const q = String(name || '').trim().toLowerCase();
  return ((result && result.commands) || []).find(c => c.name.toLowerCase() === q) || null;
}

// Pisah argumen menghormati kutip: satu "dua tiga" 'empat lima' ->
// [satu, dua tiga, empat lima]. Kutip tak tertutup: sisa jadi satu argumen.
function splitArgs(argString) {
  const s = String(argString ?? '');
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
  const args = String(argString ?? '').trim();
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
  const problems = (result && result.problems) || [];
  const lines = [];
  if (!commands.length && !problems.length) {
    return '[commands] belum ada custom command. Buat .keya/commands/<nama>.md di project atau ~/.keya/commands/<nama>.md untuk global, lalu panggil /<nama>.';
  }
  lines.push('Custom commands:');
  for (const c of commands) {
    const hint = c.argumentHint ? ' ' + c.argumentHint : '';
    const status = c.conflict
      ? ' — ⚠ bentrok dengan builtin /' + c.name + ': builtin menang, command ini tidak jalan'
      : c.source === 'project' && !c.trusted
        ? ' — belum dipercaya (izinkan dengan /trust ' + c.name + ')'
        : '';
    lines.push(`  /${c.name}${hint} [${c.source}]${c.description ? ' — ' + c.description : ''}${status}`);
    const meta = [
      c.model ? 'model=' + c.model : null,
      c.mode ? 'mode=' + c.mode : null,
      c.agent ? 'agent=' + c.agent + ' (delegasi subagent)' : null,
    ].filter(Boolean);
    if (meta.length) lines.push('      ' + meta.join(' · '));
  }
  for (const o of (result && result.overridden) || []) {
    lines.push(`  (${o.name} [${o.source}] ditimpa versi ${o.by})`);
  }
  if (problems.length) {
    lines.push('Bermasalah (dilewati):');
    for (const p of problems) lines.push(`  ⚠ ${p.name} [${p.source}]: ${p.reason}`);
  }
  return lines.join('\n');
}

module.exports = {
  discoverCommands, findCommand, expandCommand, splitArgs, formatCommands,
  globalCommandsDir, projectCommandsDir, VALID_MODES,
};
