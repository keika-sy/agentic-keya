'use strict';
// Konsistensi v0.31.2 (temuan 22, 23, 49-53, 57, 58 + rendah docs):
// penjaga diperluas ke area yang pernah basi diam-diam — versi
// badge/demo/roadmap/changelog, angka suite, kunci config docs vs
// kode, contoh custom command docs vs builtin, klaim Node
// install.sh vs engines, cakupan doctor, judul ganda, diagram
// arsitektur, empty state, dan kualifikasi klaim.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'keya.js');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));
const readme = read('README.md');
const npmReadme = read('README.npm.md');
const changelog = read('CHANGELOG.md');
const roadmap = read('docs/roadmap.md');
const fitur = read('docs/fitur.md');
const mulai = read('docs/mulai-cepat.md');
const keamanan = read('docs/keamanan.md');
const arsitektur = read('docs/arsitektur.md');
const pengembangan = read('docs/pengembangan.md');
const binSrc = read('lib/cli-help.js'); // SLASH_HELP + HELP (v0.32.0: bin tipis)
const allDocs = [readme, npmReadme, changelog,
  ...fs.readdirSync(path.join(ROOT, 'docs')).filter(f => f.endsWith('.md')).sort()
    .map(f => read('docs/' + f))].join('\n');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

function builtinSlash() {
  const helpBlock = binSrc.split('const SLASH_HELP = [')[1].split('];')[0];
  return [...new Set([...helpBlock.matchAll(/\['\/([a-z]+)/g)].map(m => m[1]).concat(['full', 'quit']))];
}

test('53: versi package = status README = demo = roadmap = changelog teratas; badge versi tidak dobel', () => {
  const v = pkg.version;
  assert.match(readme, new RegExp('Versi ' + v.replace(/\./g, '\\.') + ', suite test \\d+ hijau'));
  assert.ok(read('assets/demo.svg').includes('Agentic Keya v' + v), 'demo.svg versi sama');
  assert.ok(roadmap.includes('versi ' + v), 'roadmap versi sama');
  const top = changelog.match(/- \*\*v(\d+\.\d+\.\d+)\*\*/);
  assert.strictEqual(top[1], v, 'entri changelog teratas = versi package');
  // Badge versi cukup satu (npm dinamis); badge statis dobel dilarang.
  assert.ok(!readme.includes('badge/versi-'), 'tanpa badge versi statis dobel');
  assert.strictEqual((readme.match(/img\.shields\.io/g) || []).length, 2, 'badge kecil: npm + lisensi');
});

test('53: angka suite README = roadmap', () => {
  const a = readme.match(/suite test (\d+) hijau/);
  const b = roadmap.match(/suite\ntest (\d+) hijau/);
  assert.ok(a && b, 'kedua angka suite disebut');
  assert.strictEqual(a[1], b[1]);
});

test('22+53: contoh custom command docs tidak bentrok builtin dan benar-benar jalan', () => {
  const builtins = builtinSlash();
  // Semua contoh file command di docs (komentar path) bukan builtin.
  for (const m of allDocs.matchAll(/commands\/([a-z][a-z0-9_-]*)\.md/g)) {
    assert.ok(!builtins.includes(m[1]), 'contoh command /' + m[1] + ' bukan builtin');
  }
  // Contoh persis dari docs/fitur.md diekstrak lalu dijalankan.
  const block = fitur.match(/<!-- \.keya\/commands\/([a-z-]+)\.md -->\n([\s\S]*?)```/);
  assert.ok(block, 'contoh command ada di fitur.md');
  const [, name, body] = block;
  assert.ok(!builtins.includes(name));
  assert.ok(fitur.includes('`/' + name + ' app.js keamanan`'), 'contoh pemakaian menyebut nama yang sama');
  const proj = tmp('keya-v0312-proj-');
  const home = tmp('keya-v0312-home-');
  fs.mkdirSync(path.join(proj, '.keya', 'commands'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.keya', 'commands', name + '.md'), body);
  const commands = require('../lib/commands');
  const found = commands.discoverCommands({ cwd: proj, home, builtinNames: builtins });
  const cmd = commands.findCommand(found, name);
  assert.ok(cmd, 'command contoh ditemukan');
  assert.strictEqual(cmd.conflict, false, 'tidak bentrok builtin');
  const expanded = commands.expandCommand(cmd, 'app.js keamanan');
  assert.match(expanded, /Periksa app\.js dengan fokus app\.js keamanan/);
});

test('23+53: install.sh menerima Node >= engines, shebang Termux+Linux, contoh update konsisten', () => {
  const sh = read('install.sh');
  const minNode = pkg.engines.node.replace(/[^0-9]/g, '');
  assert.strictEqual(sh.split('\n')[0], '#!/usr/bin/env sh', 'shebang env: Linux + Termux (termux-exec)');
  assert.ok(sh.includes('-lt ' + minNode), 'cek mayor Node < ' + minNode + ' ditolak');
  assert.ok(!/>=\s*18|≥\s*18/.test(sh), 'tidak ada klaim Node >= 18');
  assert.ok(!allDocs.includes('Node.js >= 18') && !allDocs.includes('Node.js ≥ 18'));
  for (const doc of [readme, mulai]) {
    assert.ok(doc.includes('git pull && ./install.sh'), 'contoh update sama');
    assert.ok(doc.includes('install.sh` jalan di Termux dan Linux'), 'install.sh dua platform disebut');
  }
  // Jalankan sungguhan dengan node/npm stub: Node 13 diterima, 12 ditolak.
  const dir = tmp('keya-v0312-install-');
  fs.copyFileSync(path.join(ROOT, 'install.sh'), path.join(dir, 'install.sh'));
  const stub = path.join(dir, 'stub');
  fs.mkdirSync(stub);
  const runWith = (version) => {
    fs.writeFileSync(path.join(stub, 'node'),
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo ' + version + '; fi\n', { mode: 0o755 });
    fs.writeFileSync(path.join(stub, 'npm'),
      '#!/bin/sh\necho "npm-stub $@"\n', { mode: 0o755 });
    return spawnSync('sh', ['install.sh'], {
      cwd: dir, encoding: 'utf8', timeout: 20000,
      env: { PATH: stub + ':/usr/bin:/bin', HOME: dir },
    });
  };
  const ok = runWith('v13.14.0');
  assert.strictEqual(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /npm-stub install -g \./);
  const old = runWith('v12.22.0');
  assert.strictEqual(old.status, 1);
  assert.match(old.stderr, />= 13/);
});

test('52+53: kunci config docs = kode (KNOWN_FIELDS + per provider), dan benar-benar dibaca', () => {
  const { KNOWN_FIELDS } = require('../lib/config');
  const sec = mulai.split('## Konfigurasi')[1].split('### Environment variable')[0];
  for (const key of KNOWN_FIELDS) {
    assert.ok(sec.includes('`' + key + '`'), 'kunci config terdokumentasi: ' + key);
  }
  for (const key of ['baseURL', 'apiKey', 'model', 'models', 'contextWindow', 'contextWindows']) {
    assert.ok(sec.includes('`' + key + '`'), 'kunci per provider terdokumentasi: ' + key);
  }
  // autoCompact/retry/envAllow dari config sungguhan sampai ke cfg.
  const home = tmp('keya-v0312-home-');
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: { satu: { baseURL: 'https://api.example.com/v1', apiKey: 'k', model: 'm', models: ['m', 'lain'] } },
    webSearch: false, autoCompact: false, retryMax: 1, retryBaseMs: 42,
    envAllow: ['TOKEN_KHUSUS'], trustProject: false,
  }));
  const probe = 'const c=require(process.argv[1]).loadConfig();'
    + 'console.log(JSON.stringify({webSearch:c.webSearch,autoCompact:c.autoCompact,'
    + 'retryMax:c.retryMax,retryBaseMs:c.retryBaseMs,trustProject:c.trustProject,'
    + 'allow:process.env.KEYA_ENV_ALLOW}));';
  const r = spawnSync(process.execPath, ['-e', probe, path.join(ROOT, 'lib', 'config.js')], {
    env: { ...process.env, HOME: home, KEYA_ENV_ALLOW: '', KEYA_RETRY_MAX: '', KEYA_RETRY_BASE_MS: '' },
    encoding: 'utf8', timeout: 20000,
  });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()), {
    webSearch: false, autoCompact: false, retryMax: 1, retryBaseMs: 42,
    trustProject: false, allow: 'TOKEN_KHUSUS',
  });
  // Env retry menang atas config.
  const r2 = spawnSync(process.execPath, ['-e', probe, path.join(ROOT, 'lib', 'config.js')], {
    env: { ...process.env, HOME: home, KEYA_ENV_ALLOW: '', KEYA_RETRY_MAX: '5', KEYA_RETRY_BASE_MS: '7' },
    encoding: 'utf8', timeout: 20000,
  });
  const got2 = JSON.parse(r2.stdout.trim());
  assert.strictEqual(got2.retryMax, 5);
  assert.strictEqual(got2.retryBaseMs, 7);
});

test('49: tabel keamanan lengkap — trust eksekusi, env tersaring, jalur eksekusi', () => {
  const table = keamanan.split('## Perlindungan per jalur')[1].split('\n## ')[0];
  for (const s of ['Hook project', 'Server MCP project', 'izin terpisah sekali per hash',
    'environment proses anak disaring', 'KEYA_ENV_ALLOW', 'bash', 'job background',
    'cek `/goal`', 'Item prompt project', 'Subagent', 'Web', 'Config', '/doctor']) {
    assert.ok(table.includes(s), 'tabel keamanan memuat: ' + s);
  }
});

test('49+rendah: tidak ada judul ganda H1=H2 di docs', () => {
  const files = ['README.md', 'README.npm.md', 'CHANGELOG.md', 'CONTRIBUTING.md',
    ...fs.readdirSync(path.join(ROOT, 'docs')).filter(f => f.endsWith('.md')).map(f => 'docs/' + f)];
  for (const f of files) {
    const text = read(f).replace(/```[\s\S]*?```/g, '');
    const h1 = (text.match(/^# (.+)$/m) || [])[1];
    if (!h1) continue;
    const norm = (s) => s.replace(/[^\p{L}\p{N} ]/gu, '').trim().toLowerCase();
    for (const m of text.matchAll(/^## (.+)$/gm)) {
      assert.notStrictEqual(norm(m[1]), norm(h1), f + ': judul H2 ganda dengan H1: ' + m[1]);
    }
  }
});

test('50: panduan test menyebut runner Node 13; scripts/ terdaftar di arsitektur', () => {
  assert.ok(pengembangan.includes('scripts/test-node13.js'), 'runner Node 13 disebut');
  assert.ok(pengembangan.includes('npm run lint'));
  for (const f of fs.readdirSync(path.join(ROOT, 'scripts'))) {
    assert.ok(arsitektur.includes('scripts/' + f), 'arsitektur memuat scripts/' + f);
  }
});

test('51+rendah: klaim config/doctor berkualifikasi; cakupan doctor sama antar docs', () => {
  assert.ok(!allDocs.includes('tidak tersentuh update'), 'klaim mutlak config hilang');
  assert.match(allDocs, /Update tidak menghapus atau menimpa config/);
  // CHANGELOG adalah sejarah, bukan klaim saat ini — dikecualikan.
  const currentDocs = allDocs.replace(changelog, '');
  assert.ok(!/doctor[^\n]*read-only/i.test(currentDocs), 'doctor tidak lagi diklaim read-only mutlak');
  const scope = 'config/provider/skills/agent/hook/MCP/Node/git/folder project';
  for (const [name, doc] of [['README', readme], ['README.npm', npmReadme],
    ['fitur', fitur], ['mulai-cepat', mulai]]) {
    assert.ok(doc.includes(scope), 'cakupan doctor sama di ' + name);
  }
  assert.ok(binSrc.includes(scope), 'cakupan doctor sama di bantuan CLI');
  assert.match(fitur, /menghubungi provider/);
});

test('57: lint zero-deps sebagai npm script + CONTRIBUTING ada dan tertaut', () => {
  assert.strictEqual(pkg.scripts.lint, 'node scripts/lint.js');
  assert.ok(!pkg.dependencies && !pkg.devDependencies, 'tetap zero dependencies');
  const contrib = read('CONTRIBUTING.md');
  assert.match(contrib, /npm run lint/);
  assert.match(contrib, /npm test/);
  assert.ok(pengembangan.includes('CONTRIBUTING.md'), 'pengembangan menautkan CONTRIBUTING');
  assert.ok(readme.includes('](CONTRIBUTING.md)'), 'README menautkan CONTRIBUTING');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'lint.js')],
    { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test('58: kriteria sunset Node 13 tertulis di roadmap + pengembangan', () => {
  assert.match(roadmap, /## Kriteria sunset Node 13/);
  assert.match(roadmap, /pengguna nyata/);
  assert.match(roadmap, /breaking/);
  assert.match(pengembangan, /sunset/);
  assert.ok(pengembangan.includes('roadmap.md#kriteria-sunset-node-13'));
});

test('rendah: slogan izin terkualifikasi, alias trust longgar, state path lengkap, diagram trust benar', () => {
  assert.match(readme, /izin terpisah per hash khusus eksekusi/);
  assert.match(readme, /item prompt project aktif bawaan/);
  assert.match(fitur, /\/trust longgar` adalah alias lama `\/trust bawaan`/);
  assert.match(mulai, /alias lama `longgar`/);
  for (const p of ['~/.keya/config.json.lock', '~/.keya/checkpoints/<id>/',
    'manifest.json', '~/.keya/sessions/<file>.cost']) {
    assert.ok(mulai.includes(p), 'state path lengkap: ' + p);
  }
  const diagram = arsitektur.split('```mermaid')[1].split('```')[0];
  assert.ok(!/G --> S/.test(diagram), 'gate izin tidak digambar melindungi item prompt');
  assert.match(diagram, /Izin trust eksekusi/);
  assert.match(diagram, /-->.*\| SA/);
  assert.match(diagram, /-->.*\| M\n/);
  assert.match(arsitektur, /Gate itu tidak\nmelindungi pemuatan ekstensi/);
});

test('rendah: empty state menyebut langkah berikut', () => {
  const home = tmp('keya-v0312-home-');
  const proj = tmp('keya-v0312-proj-');
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: { satu: { baseURL: 'https://api.example.com/v1', apiKey: 'k', model: 'm' } },
  }));
  const r = spawnSync(process.execPath, [BIN], {
    cwd: proj, input: '/copy\n/diff\n/sessions\n/undo\n/goal\n/trust\n/exit\n',
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm' },
    encoding: 'utf8', timeout: 30000,
  });
  const out = stripAnsi(r.stdout + r.stderr);
  for (const s of ['kirim pesan dulu, lalu /copy', 'ubah file lewat keya dulu, lalu /diff',
    'mulai chat dulu, lalu /resume', 'daftar perubahan sesi ini: /diff',
    'Mulai: /goal <kondisi>', 'Tidak ada command/rule/agent/hook/skill/instruksi/server MCP project']) {
    assert.ok(out.includes(s), 'empty state langkah berikut: ' + s + '\n' + out.slice(-2000));
  }
});
