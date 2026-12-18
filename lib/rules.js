'use strict';
const { str: strOrEmpty } = require('./compat');
// Rules (v0.26.0): file .keya/rules/<nama>.md (project) dan
// ~/.keya/rules/<nama>.md (global) berisi instruksi kerja.
//   - Tanpa frontmatter paths: selalu aktif, masuk system prompt.
//   - Dengan paths (glob, boleh banyak): path-scoped — disuntikkan ke
//     konteks saat tool menyentuh file yang cocok, sekali per sesi per
//     rule (dilampirkan ke hasil tool itu, jadi model membacanya sebelum
//     langkah berikutnya).
// Rule project = instruksi pihak ketiga: wajib trust (hash isi file)
// sebelum aktif; yang belum dipercaya tidak masuk konteks sama sekali
// dan TIDAK menimpa/mematikan rule global bernama sama (temuan 15):
// global tetap aktif, versi project masuk daftar `untrusted`.
// Rule global milik user sendiri. Isi rule adalah konteks, bukan izin
// tool — gate ask/plan/yolo tidak berubah.
const path = require('path');
const { parseFrontmatter, metaList, metaString, sanitizeTerminalText } = require('./frontmatter');
const { scanMdRoot } = require('./md-files');
const { isTrusted, keyaDir } = require('./trust');

// Rule selalu-aktif membebani tiap request: batas file lebih ketat dari
// command (64KB) supaya system prompt tidak membengkak diam-diam.
const MAX_RULE_FILE = 64 * 1024;

function globalRulesDir(home) { return path.join(keyaDir(home), 'rules'); }
function projectRulesDir(cwd) { return path.join(cwd || process.cwd(), '.keya', 'rules'); }

function discoverRules({ cwd = process.cwd(), home } = {}) {
  const problems = [];
  const found = [];
  for (const [root, source] of [[globalRulesDir(home), 'global'], [projectRulesDir(cwd), 'project']]) {
    const r = scanMdRoot(root, source, { maxBytes: MAX_RULE_FILE });
    problems.push(...r.problems);
    found.push(...r.files);
  }
  const byName = new Map();
  const overridden = [];
  const untrusted = [];
  for (const f of found) {
    const { meta, body } = parseFrontmatter(f.content);
    const rule = {
      name: f.name,
      description: metaString(meta, 'description'),
      paths: metaList(meta, 'paths'),
      body: body.trim(),
      path: f.path,
      source: f.source,
      hash: f.hash,
      trusted: f.source === 'global' ? true : isTrusted(f.path, f.hash, { home }),
    };
    const prev = byName.get(rule.name);
    if (rule.source === 'project' && !rule.trusted && prev && prev.source === 'global') {
      untrusted.push(rule); // global tetap aktif (temuan 15)
      continue;
    }
    if (prev) overridden.push({ name: prev.name, source: prev.source, by: rule.source });
    byName.set(rule.name, rule); // project terpercaya menang atas global
  }
  const rules = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  untrusted.sort((a, b) => a.name.localeCompare(b.name));
  return { rules, untrusted, problems, overridden };
}

// Glob -> RegExp. Didukung: ** (lintas folder), * (satu segmen), ?
// (satu karakter non-/), {a,b} (alternatif). Pola tanpa "/" cocok dengan
// basename di folder mana pun (mis. "*.md"). "**/*.js" juga cocok file
// di root. Path dinormalisasi ke pemisah "/".
function globToRegExp(glob) {
  let g = String(glob).trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!g.includes('/')) g = '**/' + g;
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === '*') {
      if (g[i + 1] === '*') {
        // "**/" = nol atau lebih folder; "**" sisanya = apa pun.
        if (g[i + 2] === '/') { re += '(?:.*/)?'; i += 2; }
        else { re += '.*'; i += 1; }
      } else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else if (ch === '{') {
      const close = g.indexOf('}', i);
      if (close < 0) { re += '\\{'; continue; }
      const alts = g.slice(i + 1, close).split(',').map(a =>
        a.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]'));
      re += '(?:' + alts.join('|') + ')';
      i = close;
    } else if ('.+^$()|[]\\'.includes(ch)) re += '\\' + ch;
    else re += ch;
  }
  return new RegExp('^' + re + '$');
}

// Normalisasi path relatif untuk pencocokan rule (temuan 18):
// "src/../x.js" -> "x.js", "./src//a.js" -> "src/a.js". Path yang
// lolos ke atas root ("../x.js", "src/../../x.js") -> null: rule
// project tidak boleh bocor ke file di luar cwd. Path absolut hanya
// diterima bila di dalam cwd (relativisasi dulu); absolut tanpa cwd
// atau di luar cwd -> null.
function normalizeRulePath(input, cwd) {
  let p = strOrEmpty(input).trim();
  if (!p) return null;
  if (path.isAbsolute(p)) {
    if (!cwd) return null;
    const rel = path.relative(path.resolve(cwd), path.resolve(p));
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return null;
    p = rel;
  }
  const parts = [];
  for (const seg of p.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null; // lolos keluar root
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.length ? parts.join('/') : '.';
}

function matchGlob(pattern, relPath, cwd) {
  const p = normalizeRulePath(relPath, cwd);
  if (!p || p === '.') {
    // Root sendiri hanya cocok pola yang memang menunjuk root.
    return p === '.' && ['.', './', '**'].includes(String(pattern).trim());
  }
  // Pola ikut dinormalisasi segmen "."/".." non-glob-nya supaya
  // "src/../src/*.js" berperilaku sama dengan "src/*.js".
  let pat = String(pattern).trim().replace(/\\/g, '/');
  if (!/[*?{]/.test(pat.split('/').slice(0, -1).join('/'))) {
    const segs = [];
    let ok = true;
    for (const seg of pat.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') { if (!segs.length) { ok = false; break; } segs.pop(); continue; }
      segs.push(seg);
    }
    if (!ok) return false;
    pat = segs.join('/');
  } else {
    pat = pat.replace(/^\.\//, '');
  }
  try { return globToRegExp(pat).test(p); } catch { return false; }
}

function ruleMatchesPath(rule, relPath, cwd) {
  return (rule.paths || []).some(pat => matchGlob(pat, relPath, cwd));
}

// Rule selalu-aktif yang boleh masuk system prompt (terpercaya/global,
// tanpa paths, isi tidak kosong).
function alwaysRules(result) {
  return ((result && result.rules) || []).filter(r => r.trusted && !r.paths.length && r.body);
}

function alwaysRulesText(result) {
  const rules = alwaysRules(result);
  if (!rules.length) return '';
  const blocks = rules.map(r => `--- rule: ${r.name} (${r.source}) ---\n${r.body}`);
  return [
    'Rules yang selalu berlaku (instruksi kerja tersimpan lokal; konteks, bukan izin tool):',
    ...blocks,
  ].join('\n\n');
}

// Rule path-scoped terpercaya yang cocok dengan path dan belum pernah
// disuntikkan sesi ini (injected = Set nama rule).
function rulesForPath(result, relPath, injected, cwd) {
  const seen = injected instanceof Set ? injected : new Set();
  if (!normalizeRulePath(relPath, cwd)) return []; // di luar cwd: tidak bocor
  return ((result && result.rules) || []).filter(r =>
    r.trusted && r.paths.length && r.body && !seen.has(r.name) && ruleMatchesPath(r, relPath, cwd));
}

// Blok suntikan yang dilampirkan ke hasil tool. Penanda [rule: nama]
// dipakai /context (kategori rules) dan pemulihan sesi /resume.
function ruleInjectionText(rule, relPath, cwd) {
  const shown = normalizeRulePath(relPath, cwd) || sanitizeTerminalText(relPath);
  return `\n\n[rule: ${sanitizeTerminalText(rule.name)} (${rule.source}) — berlaku untuk ${shown}]\n${rule.body}`;
}

// Path file yang "disentuh" sebuah tool call, untuk pencocokan rule.
// bash tidak ditebak isinya (perintah shell bebas); glob/grep tanpa path
// file konkret juga tidak. Return array path relatif apa adanya.
function toolTouchedPaths(name, args) {
  if (!args || typeof args !== 'object') return [];
  if (['read_file', 'write_file', 'edit_file', 'list_dir'].includes(name)) {
    return typeof args.path === 'string' && args.path ? [args.path] : name === 'list_dir' ? ['.'] : [];
  }
  if (name === 'grep_search' && typeof args.path === 'string' && args.path) return [args.path];
  return [];
}

function formatRules(result, injected) {
  const rules = (result && result.rules) || [];
  const untrusted = (result && result.untrusted) || [];
  const problems = (result && result.problems) || [];
  const seen = injected instanceof Set ? injected : new Set();
  const one = (v) => sanitizeTerminalText(v).replace(/\s+/g, ' ').trim();
  if (!rules.length && !untrusted.length && !problems.length) {
    return '[rules] belum ada rule. Buat .keya/rules/<nama>.md di project atau ~/.keya/rules/<nama>.md untuk global; frontmatter paths: menentukan file yang cocok, tanpa paths = selalu aktif.';
  }
  const lines = ['Rules:'];
  for (const r of rules) {
    let status;
    if (!r.trusted) status = 'belum dipercaya — tidak aktif (izinkan dengan /trust rules/' + r.name + ')';
    else if (!r.paths.length) status = 'aktif selalu (system prompt)';
    else if (seen.has(r.name)) status = 'path-scoped — sudah disuntikkan sesi ini';
    else status = 'path-scoped — menunggu tool menyentuh file cocok';
    lines.push(`  ${one(r.name)} [${r.source}]${r.paths.length ? ' paths: ' + r.paths.map(one).join(', ') : ''} — ${status}`);
    if (r.description) lines.push('      ' + one(r.description));
  }
  for (const r of untrusted) {
    lines.push(`  ${one(r.name)} [project]${r.paths.length ? ' paths: ' + r.paths.map(one).join(', ') : ''} — belum dipercaya, tidak menimpa versi global yang aktif (izinkan dengan /trust rules/${one(r.name)})`);
    if (r.description) lines.push('      ' + one(r.description));
  }
  for (const o of (result && result.overridden) || []) {
    lines.push(`  (${one(o.name)} [${o.source}] ditimpa versi ${o.by})`);
  }
  if (problems.length) {
    lines.push('Bermasalah (dilewati):');
    for (const p of problems) lines.push(`  ⚠ ${one(p.name)} [${p.source}]: ${one(p.reason)}`);
  }
  return lines.join('\n');
}

module.exports = {
  discoverRules, alwaysRules, alwaysRulesText, rulesForPath, ruleMatchesPath,
  matchGlob, globToRegExp, ruleInjectionText, toolTouchedPaths, formatRules, normalizeRulePath,
  globalRulesDir, projectRulesDir, MAX_RULE_FILE,
};
