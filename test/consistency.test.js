'use strict';
// Test konsistensi temuan 39-54: guard brand/domain semua file tracked,
// README <-> kode dua arah (slash + env), dokumentasi CLI/signature,
// tool/arsitektur/path lengkap, klaim data + tersimpan yang jujur,
// --help/--version posisi pertama, istilah + error ✗ seragam.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'keya.js');
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
// Sejak v0.29.4 detail tinggal di docs/*.md + CHANGELOG.md (skill
// readme-profesional): penjaga konsistensi memindai semuanya.
const docFiles = ['README.md', 'README.npm.md', 'CHANGELOG.md',
  ...fs.readdirSync(path.join(ROOT, 'docs')).filter(f => f.endsWith('.md')).sort().map(f => 'docs/' + f)];
const docs = Object.fromEntries(docFiles.map(f => [f, fs.readFileSync(path.join(ROOT, f), 'utf8')]));
const allDocs = docFiles.map(f => docs[f]).join('\n');
const binSrc = fs.readFileSync(path.join(ROOT, 'lib', 'cli-help.js'), 'utf8'); // SLASH_HELP+HELP (v0.32.0)
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function trackedFiles() {
  const r = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().split('\n');
  const out = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const p = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), p);
      else out.push(p);
    }
  };
  walk(ROOT, '');
  return out;
}

// 39+42: satu daftar terlarang untuk SEMUA file tracked. Nama brand /
// pribadi tidak disimpan mentah — dirakit dari potongan/pola, jadi file
// test ini sendiri ikut terpindai tanpa memicu dirinya. Nama
// protokol hanya sah dengan akhiran -compatible/-style/format.
const FORBIDDEN = [
  new RegExp('\\b' + 'open' + 'code' + '\\b', 'i'),
  new RegExp('\\b' + 'clau' + 'de' + '\\b', 'i'),
  new RegExp('\\b' + 'anthro' + 'pic' + '\\b', 'i'),
  new RegExp('\\b' + 'chat' + 'gpt' + '\\b', 'i'),
  new RegExp('\\b' + 'co' + 'dex' + '\\b', 'i'),
  new RegExp('\\b' + 'gem' + 'ini' + '\\b', 'i'),
  new RegExp('\\b' + 'wind' + 'surf' + '\\b', 'i'),
  new RegExp('\\b' + 'copi' + 'lot' + '\\b', 'i'),
  new RegExp('\\b' + 'ai' + 'der' + '\\b', 'i'),
  new RegExp('\\b' + 'ban' + 'sos' + '\\b', 'i'),
  new RegExp('cur' + 'sor' + '(?:\\.(?:ai|com)\\b| (?:cli|editor|agent)\\b)', 'i'),
  new RegExp('kei' + 'kanasy' + 'gor', 'i'),
  // Nama model/provider pribadi berbentuk id berprefix (v0.53.0
  // temuan 34): pola generik prefix/nama-vX.Y…free — contoh model
  // pribadi di komentar kode tertangkap tanpa menulis namanya di sini.
  /\b[a-z]{2,}\/[a-z][a-z0-9]*-v\d+(?:\.\d+)+[a-z0-9-]*free\b/i,
  new RegExp('\\b' + 'deep' + 'seek' + '\\b', 'i'),
  new RegExp('\\b' + 'qw' + 'en' + '\\b', 'i'),
  new RegExp('\\b' + 'lla' + 'ma' + '\\b', 'i'),
  new RegExp('\\b' + 'mist' + 'ral' + '\\b', 'i'),
  new RegExp('open' + 'ai' + '(?!-(?:compatible|style)| format)', 'i'),
  // Nama pribadi pemilik: pola, bukan mentah; slug repo pemilik
  // (diikuti -) bukan nama pribadi yang bocor ke isi.
  new RegExp('\\b' + 'kei' + 'ka' + '(?![-\\w])', 'i'),
  // Domain pribadi + subdomain deploy acak spesifik.
  /\.(?:biz|my)\.id\b/i,
  /[a-z]+-[a-z]+-[0-9a-f]{6,}\.(?:netlify|vercel)\.app\b/i,
];

test('42: guard brand/domain memindai semua file tracked, satu daftar terlarang', () => {
  const hits = [];
  for (const rel of [...new Set([...trackedFiles(), ...docFiles])]) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const re of FORBIDDEN) {
      const m = text.match(re);
      if (m) hits.push(`${rel}: ${m[0]}`);
    }
  }
  assert.deepStrictEqual(hits, []);
});

test('43: slash README <-> SLASH_HELP dua arah sama persis', () => {
  const helpBlock = binSrc.split('const SLASH_HELP = [')[1].split('];')[0];
  const code = new Set([...helpBlock.matchAll(/\['\/([a-z]+)/g)].map(m => m[1]));
  const sec = docs['docs/mulai-cepat.md'].split('### Slash command di REPL')[1].split('## Konfigurasi')[0];
  const doc = new Set();
  for (const line of sec.split('\n')) {
    if (!line.startsWith('| `/')) continue;
    for (const m of line.split('|')[1].matchAll(/`\/([a-z]+)/g)) doc.add(m[1]);
  }
  assert.deepStrictEqual([...code].sort(), [...doc].sort());
});

test('43+51: env kode = tabel README = HELP, semantik 0|1 disebut', () => {
  const code = new Set();
  for (const dir of ['lib', 'bin']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir))) {
      if (!f.endsWith('.js')) continue;
      const src = fs.readFileSync(path.join(ROOT, dir, f), 'utf8');
      for (const m of src.matchAll(/(?:process\.env|env)\.(KEYA_[A-Z_]+)/g)) code.add(m[1]);
    }
  }
  const envSec = docs['docs/mulai-cepat.md'].split('### Environment variable')[1];
  const doc = new Set([...envSec.matchAll(/KEYA_[A-Z_]+/g)].map(m => m[0]));
  const help = new Set(require('../lib/cli-help').HELP_ENV.flatMap(g => g[1].map(v => v[0])));
  assert.deepStrictEqual([...code].sort(), [...doc].sort(), 'kode vs README');
  assert.deepStrictEqual([...code].sort(), [...help].sort(), 'kode vs HELP');
  assert.match(allDocs, /hanya menerima persis `1`[\s\S]{0,80}nilai lain diabaikan/);
  assert.match(require('../lib/cli-help').helpText(80), /nilai lain diabaikan/);
});

test('44+46+47: CLI + signature slash terdokumentasi di README dan HELP', () => {
  const home = tmp('keya-cons-home-');
  const r = spawnSync('node', [BIN, '--help'], {
    env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 20000,
  });
  const help = stripAnsi(r.stdout);
  for (const s of ['keya provider list', 'keya skill ', '-h', '-v',
    '/theme', '/trust', '/doctor', '/exit']) {
    assert.ok(help.includes(s), 'HELP memuat ' + s);
  }
  for (const s of ['`keya provider list`', '`keya skill`', '`keya -h`', '`keya -v`',
    '/checkpoint hapus <nomor\\|id>', '/theme [nama\\|nomor]',
    '/trust [matikan\\|nyalakan\\|ketat\\|bawaan\\|semua\\|<jenis>/<nama>]', '/revert <nomor\\|path>', '/quit']) {
    assert.ok(allDocs.includes(s), 'README/docs memuat ' + s);
  }
  assert.ok(!help.includes('/revert [nomor|path]'), 'revert wajib argumen, bukan []');
});

test('45: --help/--version/-h/-v hanya argumen pertama', () => {
  const home = tmp('keya-cons-home-');
  const env = { ...process.env, HOME: home };
  const run = (args) => spawnSync('node', [BIN, ...args], { env, encoding: 'utf8', timeout: 20000 });
  assert.match(run(['--help']).stdout, /Pakai:/);
  assert.match(run(['-h']).stdout, /Pakai:/);
  assert.match(run(['--version']).stdout.trim(), /^\d+\.\d+\.\d+$/);
  assert.match(run(['-v']).stdout.trim(), /^\d+\.\d+\.\d+$/);
  // Posisi bukan pertama = argumen perintah, bukan bantuan/versi.
  const p = run(['provider', '--help']);
  assert.ok(!p.stdout.includes('Pakai:'), 'provider --help tidak membuka bantuan');
  assert.match(p.stderr, /✗ Sub-perintah provider tidak dikenal: --help/);
  const v = run(['skill', '-v']);
  assert.match(v.stderr, /✗ Sub-perintah skill tidak dikenal: -v/);
});

test('48+49+50: semua tool, file arsitektur, dan path state terdokumentasi', () => {
  const toolsSrc = fs.readFileSync(path.join(ROOT, 'lib', 'tools.js'), 'utf8');
  const tools = [...toolsSrc.matchAll(/\{ name: '([a-z_]+)'/g)].map(m => m[1]);
  assert.ok(tools.includes('list_skills'));
  for (const t of tools) assert.ok(allDocs.includes('`' + t + '`'), 'tool terdokumentasi: ' + t);
  const arch = docs['docs/arsitektur.md'];
  for (const f of fs.readdirSync(path.join(ROOT, 'lib'))) {
    if (f.endsWith('.js')) assert.ok(arch.includes('lib/' + f), 'arsitektur memuat lib/' + f);
  }
  const cfg = docs['docs/mulai-cepat.md'].split('## Konfigurasi')[1].split('### Environment variable')[0];
  for (const p of ['~/.keya/config.json', '~/.keya/sessions/', '.cost', '~/.keya/backups/',
    '~/.keya/undo/', '~/.keya/checkpoints/', '~/.keya/history', '~/.keya/skills/',
    '.keya/skills/', '~/.keya/commands/', '.keya/commands/', '~/.keya/rules/',
    '.keya/rules/', '~/.keya/agents/', '.keya/agents/', '~/.keya/hooks.json',
    '.keya/hooks.json', '~/.keya/trust.json', '~/.keya/mcp.json', '.keya/mcp.json',
    '.keya/worktrees/', 'AGENTS.md', 'KEYA.md', '~/.keya/config.json.bak']) {
    assert.ok(cfg.includes(p), 'path config/state: ' + p);
  }
});

test('40: klaim data dibatasi, pengecualian web/clone disebut', () => {
  assert.ok(!allDocs.includes('yang\n  dikirim keluar hanya request ke provider'));
  assert.match(allDocs, /Pengecualian[\s\S]{0,200}web_search[\s\S]{0,200}install_skill[\s\S]{0,120}clone/);
});

test('52+53: contoh tampilan hasil renderer + istilah tokens/sesi seragam', () => {
  const contoh = readme.split('## 🖥️ Tampilan')[1].split('## ✨ Fitur')[0];
  assert.match(contoh, /dihasilkan renderer aslinya/);
  assert.match(contoh, /assets\/demo\.svg/, 'demo visual asli ditampilkan di README');
  const demo = fs.readFileSync(path.join(ROOT, 'assets/demo.svg'), 'utf8');
  assert.match(demo, /sesi 6 pesan · total 12\.345 tokens/, 'demo memakai teks renderer asli');
  assert.match(demo, /selesai · 3,2 dtk · 3 langkah/);
  assert.match(demo, /prefers-reduced-motion/, 'demo hormat reduced-motion');
  assert.ok(!readme.includes('↑ Kembali ke atas'), 'README tanpa tombol kembali ke atas (vonis user)');
  assert.match(readme, /\btokens\b/, 'README memakai "tokens" (pilihan eksplisit user)');
  assert.ok(!/total [\d.]+ token\b/.test(allDocs), 'docs tanpa "total N token" singular');
  assert.ok(!/ON —|OFF —/.test(binSrc), 'status aktif/mati, bukan ON/OFF');
});

function writeConfig(home) {
  const dir = path.join(home, '.keya');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: { satu: { baseURL: 'https://api.example.com/v1', apiKey: 'k', model: 'm' } },
  }));
}
function runPipe(home, proj, input, extraEnv = {}, args = []) {
  const r = spawnSync('node', [...args, BIN], {
    cwd: proj,
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm',
      KEYA_MODEL: '', KEYA_PROVIDER: '', KEYA_THEME: '', KEYA_MARKDOWN: '',
      KEYA_SYNTAX: '', KEYA_TREE_DIFF: '', KEYA_MAX_STEPS: '', ...extraEnv },
    input, encoding: 'utf8', timeout: 20000,
  });
  return stripAnsi(r.stdout + r.stderr);
}

test('41: theme/swarm/markdown/syntax/treediff tersimpan; gagal tulis = peringatan jujur', () => {
  const home = tmp('keya-cons-home-');
  const proj = tmp('keya-cons-proj-');
  writeConfig(home);
  const input = '/theme mono\n/swarm on\n/tampilan markdown off\n/tampilan syntax off\n/tampilan treediff off\n/exit\n';
  const out = runPipe(home, proj, input);
  assert.strictEqual((out.match(/tersimpan di config/g) || []).length, 5, out);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
  assert.strictEqual(cfg.theme, 'mono');
  assert.strictEqual(cfg.swarm.enabled, true);
  assert.strictEqual(cfg.markdown, false);
  assert.strictEqual(cfg.syntaxHighlight, false);
  assert.strictEqual(cfg.treeDiff, false);

  // Gagal rename config.json disuntik (root mengabaikan chmod).
  const preload = path.join(proj, 'gagal-tulis.js');
  fs.writeFileSync(preload, `'use strict';
const fs = require('fs');
const orig = fs.renameSync;
fs.renameSync = (a, b) => {
  if (String(b).endsWith('config.json')) throw Object.assign(new Error('izin ditolak uji'), { code: 'EACCES' });
  return orig(a, b);
};
`);
  const gagal = runPipe(home, proj, input, {}, ['-r', preload]);
  assert.strictEqual((gagal.match(/⚠ tidak tersimpan ke config \(izin ditolak uji \(kode EACCES\)\) — berlaku sesi ini saja/g) || []).length, 5, gagal);
  assert.ok(!/— tersimpan di config/.test(gagal), 'tidak mengklaim tersimpan saat gagal: ' + gagal);
});

test('51: env boolean nilai selain 0/1 diabaikan, catatan env jujur', () => {
  const home = tmp('keya-cons-home-');
  const proj = tmp('keya-cons-proj-');
  writeConfig(home);
  const aneh = runPipe(home, proj, '/tampilan\n/exit\n', { KEYA_MARKDOWN: 'banana' });
  assert.match(aneh, /markdown — render markdown penuh di jawaban terminal: aktif \(on\)/);
  assert.ok(!aneh.includes('(dari env KEYA_MARKDOWN)'), aneh);
  const nol = runPipe(home, proj, '/tampilan\n/exit\n', { KEYA_MARKDOWN: '0' });
  assert.match(nol, /markdown — render markdown penuh di jawaban terminal: mati \(off\) \(dari env KEYA_MARKDOWN\)/);
});

test('54: error tampil pengguna berawalan ✗ Bahasa Indonesia', () => {
  const home = tmp('keya-cons-home-');
  const env = { ...process.env, HOME: home };
  const run = (args) => spawnSync('node', [BIN, ...args], { env, encoding: 'utf8', timeout: 20000 });
  assert.match(run(['provider', 'ngawur']).stderr, /^✗ Sub-perintah provider tidak dikenal: ngawur/m);
  assert.match(run(['skill', 'show']).stderr, /^✗ Pakai: keya skill show <nama>/m);
  assert.match(run(['ngawur']).stderr, /^✗ Perintah tidak dikenal/m);
  for (const f of ['bin/keya.js', 'lib/cli-help.js', 'lib/tui.js', 'lib/jobs.js', 'lib/agent.js']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!src.includes("'Error: '"), f + ' tanpa prefix Error:');
  }
});

test('README landing ringkas: <=250 baris, tautan docs/changelog ada', () => {
  assert.ok(readme.split('\n').length <= 250, 'README landing page, bukan ensiklopedia');
  for (const m of readme.matchAll(/\]\((docs\/[a-z-]+\.md|CHANGELOG\.md)(#[^)]+)?\)/g)) {
    assert.ok(fs.existsSync(path.join(ROOT, m[1])), 'tautan docs ada: ' + m[1]);
  }
  for (const f of docFiles.slice(1)) {
    if (f === 'README.npm.md') continue; // versi npm, bukan tautan landing
    assert.ok(readme.includes('](' + f + ')'), 'README menautkan ' + f);
  }
});

test('README npm beda dari GitHub; npm pack menukar lalu memulihkan', () => {
  const npmReadme = fs.readFileSync(path.join(ROOT, 'README.npm.md'), 'utf8');
  assert.notStrictEqual(npmReadme, readme, 'dua README memang berbeda');
  assert.match(npmReadme, /npm install -g agentic-keya/, 'README npm fokus instalasi npm');
  assert.ok(!npmReadme.includes('assets/banner'), 'README npm tanpa banner besar');
  assert.ok(!npmReadme.includes('assets/demo'), 'README npm tanpa demo SVG');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.scripts.prepack, 'node scripts/pack-readme.js swap');
  assert.strictEqual(pkg.scripts.postpack, 'node scripts/pack-readme.js restore');

  // Pack sungguhan di salinan temp (menukar README di ROOT bisa
  // balapan dengan test lain yang membaca README): tarball berisi
  // README versi npm, salinan pulih utuh sesudahnya.
  const salin = tmp('keya-pack-src-');
  for (const f of ['package.json', 'README.md', 'README.npm.md', 'LICENSE']) {
    fs.copyFileSync(path.join(ROOT, f), path.join(salin, f));
  }
  for (const d of ['bin', 'lib', 'scripts']) {
    fs.cpSync(path.join(ROOT, d), path.join(salin, d), { recursive: true });
  }
  const dest = tmp('keya-pack-');
  const before = fs.readFileSync(path.join(salin, 'README.md'), 'utf8');
  // --pack-destination baru ada di npm 7; npm bawaan Node 13 pack
  // di cwd, tarball-nya dipindah sendiri ke dest.
  const npmVer = spawnSync('npm', ['--version'], { encoding: 'utf8', timeout: 20000 });
  const npmMajor = parseInt(String(npmVer.stdout || '0').split('.')[0], 10) || 0;
  const packArgs = npmMajor >= 7 ? ['pack', '--pack-destination', dest] : ['pack'];
  const r = spawnSync('npm', packArgs,
    { cwd: salin, encoding: 'utf8', timeout: 60000 });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  if (npmMajor < 7) {
    const made = fs.readdirSync(salin).find(f => f.endsWith('.tgz'));
    assert.ok(made, 'tarball terbentuk di cwd (npm lama)');
    fs.renameSync(path.join(salin, made), path.join(dest, made));
  }
  const tgz = fs.readdirSync(dest).find(f => f.endsWith('.tgz'));
  assert.ok(tgz, 'tarball terbentuk');
  const isi = spawnSync('tar', ['-xzOf', path.join(dest, tgz), 'package/README.md'],
    { encoding: 'utf8', timeout: 20000 });
  if (npmMajor >= 7) {
    assert.strictEqual(isi.stdout, npmReadme, 'README di tarball = versi npm');
  } else {
    // npm 6 (bawaan Node 13) tidak menjalankan prepack saat pack;
    // tarball dari registry tetap versi npm karena diterbitkan
    // dengan npm modern. Di sini mekanisme tukarnya dibuktikan
    // langsung lewat script-nya.
    const swap = spawnSync(process.execPath, ['scripts/pack-readme.js', 'swap'],
      { cwd: salin, encoding: 'utf8', timeout: 20000 });
    assert.strictEqual(swap.status, 0, swap.stdout + swap.stderr);
    assert.strictEqual(fs.readFileSync(path.join(salin, 'README.md'), 'utf8'), npmReadme,
      'swap manual menghasilkan README npm');
    const restore = spawnSync(process.execPath, ['scripts/pack-readme.js', 'restore'],
      { cwd: salin, encoding: 'utf8', timeout: 20000 });
    assert.strictEqual(restore.status, 0, restore.stdout + restore.stderr);
  }
  const daftar = spawnSync('tar', ['-tzf', path.join(dest, tgz)],
    { encoding: 'utf8', timeout: 20000 }).stdout;
  // npm selalu menyertakan file README*, jadi README.npm.md ikut
  // tarball sebagai file ekstra kecil; yang tampil di npm tetap
  // package/README.md versi npm di atas.
  assert.ok(!daftar.includes('.readme-github-backup'), 'backup tidak ikut tarball');
  assert.strictEqual(fs.readFileSync(path.join(salin, 'README.md'), 'utf8'), before,
    'README GitHub pulih utuh sesudah pack');
  assert.ok(!fs.existsSync(path.join(salin, '.readme-github-backup.md')),
    'backup dibersihkan sesudah pack');
  assert.strictEqual(fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'), readme,
    'README ROOT tidak tersentuh test pack');
});
