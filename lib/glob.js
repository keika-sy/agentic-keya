'use strict';
// Satu semantik glob untuk seluruh repo (v0.32.0): dipakai rules
// (paths:), tool glob, dan pencocok .gitignore dasar. Sebelumnya
// tools.js punya globToRegExp sendiri dengan semantik beda (*
// melintasi /) sehingga pola yang sama berarti lain di dua tempat.
//
// Didukung: ** (lintas folder), * (satu segmen), ? (satu karakter
// non-/), {a,b} (alternatif). Pola tanpa "/" cocok dengan basename
// di folder mana pun (mis. "*.md"). "**/*.js" juga cocok file di
// root. Path dinormalisasi ke pemisah "/".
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

// --- .gitignore dasar (temuan 55) ---
// Didukung: komentar #, negasi !, khusus-folder pola/, pola berjangkar
// (/ di awal/tengah = relatif root .gitignore itu), pola tanpa / =
// basename di kedalaman mana pun, **, *, ?. Bukan implementasi git
// penuh: negasi di dalam folder yang sudah terabaikan tidak
// menghidupkan lagi isinya (sama seperti git), dan pola character
// class [abc] tidak didukung (diperlakukan literal oleh glob di atas
// sesudah escape — jujur: jarang dipakai di .gitignore).
function parseGitignore(text, base = '') {
  const rules = [];
  for (const rawLine of String(text || '').split('\n')) {
    let line = rawLine.replace(/\r$/, '');
    if (!line.trim() || line.startsWith('#')) continue;
    let negate = false;
    if (line.startsWith('!')) { negate = true; line = line.slice(1); }
    else if (line.startsWith('\\!') || line.startsWith('\\#')) line = line.slice(1);
    line = line.replace(/\s+$/, '');
    if (!line) continue;
    let dirOnly = false;
    if (line.endsWith('/')) { dirOnly = true; line = line.slice(0, -1); }
    if (!line) continue;
    const anchored = line.startsWith('/') || line.slice(0, -1).includes('/');
    const pat = line.replace(/^\//, '');
    let re;
    try {
      re = anchored ? globToRegExp(pat.includes('/') || pat.startsWith('**') ? pat : pat)
        : globToRegExp(pat);
      // Pola berjangkar tanpa / (mis. "/build") hanya root: globToRegExp
      // menambah **/ untuk pola tanpa /, jadi jangkar ulang manual.
      if (anchored && !pat.includes('/')) {
        const esc = pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]');
        re = new RegExp('^' + esc + '$');
      }
    } catch { continue; }
    rules.push({ negate, dirOnly, re, base });
  }
  return rules;
}
// rules: hasil parseGitignore (boleh gabungan beberapa file, urutan
// file induk dulu lalu anak — pola terakhir yang cocok menang).
// rel: path relatif root project pemisah "/". isDir: folder?
function gitignoreMatch(rules, rel, isDir) {
  const p = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p === '.') return false;
  const parts = p.split('/');
  let ignored = false;
  // Periksa tiap awalan folder + path utuh: folder terabaikan menelan
  // isinya; negasi yang cocok pada path utuh bisa membatalkan pola
  // file (bukan pola folder induk yang sudah menelan — batas git).
  for (let depth = 1; depth <= parts.length; depth++) {
    const prefix = parts.slice(0, depth).join('/');
    const prefixIsDir = depth < parts.length || !!isDir;
    let levelIgnored = null;
    for (const rule of rules || []) {
      let target = prefix;
      if (rule.base) {
        if (prefix !== rule.base && !prefix.startsWith(rule.base + '/')) continue;
        target = prefix.slice(rule.base.length).replace(/^\//, '');
        if (!target) continue;
      }
      if (rule.dirOnly && !prefixIsDir) continue;
      if (rule.re.test(target)) levelIgnored = !rule.negate;
    }
    if (levelIgnored !== null) {
      if (depth < parts.length && levelIgnored) return true; // folder induk terabaikan
      ignored = levelIgnored;
    }
  }
  return ignored;
}
module.exports = { globToRegExp, parseGitignore, gitignoreMatch };
