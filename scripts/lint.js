'use strict';
// Lint ringan zero-dependencies: `node --check` semua file JS
// (bin/, lib/, scripts/, test/) + aturan sederhana yang memang
// dijaga repo ini. Bukan pengganti formatter/linter penuh —
// tujuannya menangkap file rusak sintaks dan kebiasaan yang
// sudah disepakati, tanpa menambah dependency.
// Pakai: npm run lint
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIRS = ['bin', 'lib', 'scripts', 'test'];

function jsFiles() {
  const out = [];
  for (const dir of DIRS) {
    for (const name of fs.readdirSync(path.join(ROOT, dir)).sort()) {
      if (name.endsWith('.js')) out.push(dir + '/' + name);
    }
  }
  return out;
}

function lintFile(rel) {
  const problems = [];
  const abs = path.join(ROOT, rel);
  const check = spawnSync(process.execPath, ['--check', abs], { encoding: 'utf8' });
  if (check.status !== 0) {
    problems.push(rel + ': sintaks rusak — ' + String(check.stderr || '').split('\n')[0]);
    return problems; // aturan teks tidak berarti bila file tidak ter-parse
  }
  const text = fs.readFileSync(abs, 'utf8');
  const lines = text.split('\n');
  // 'use strict' wajib di dua baris pertama (baris 1 boleh shebang).
  const head = lines.slice(0, 2).join('\n');
  if (!head.includes("'use strict';")) problems.push(rel + ": tanpa 'use strict'; di awal file");
  if (!text.endsWith('\n')) problems.push(rel + ': tanpa newline di akhir file');
  lines.forEach((line, i) => {
    if (/[ \t]+$/.test(line)) problems.push(rel + ':' + (i + 1) + ': spasi/tab menggantung di akhir baris');
    if (line.includes('\t')) problems.push(rel + ':' + (i + 1) + ': karakter tab (indentasi repo ini spasi)');
    if (new RegExp('\\b' + 'debug' + 'ger\\b').test(line)) problems.push(rel + ':' + (i + 1) + ': pernyataan debug tertinggal');
  });
  return problems;
}

function main() {
  const files = jsFiles();
  const problems = [];
  for (const rel of files) problems.push(...lintFile(rel));
  if (problems.length) {
    for (const p of problems) console.error('✗ ' + p);
    console.error('lint: ' + problems.length + ' masalah di ' + files.length + ' file');
    process.exitCode = 1;
    return;
  }
  console.log('lint: ' + files.length + ' file bersih (node --check + aturan sederhana)');
}

if (require.main === module) main();
module.exports = { jsFiles, lintFile };
