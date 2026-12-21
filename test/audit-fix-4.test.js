'use strict';
// Perilaku trust lama kini mode ketat (bawaan v0.29.11 percaya).
process.env.KEYA_TRUST_PROJECT = '0';
// Test audit temuan 15-24: untrusted project tidak menimpa global,
// clone skill berbatas, ringkasan izin bash background jujur + batas
// waktu job, rule path-scoped normalisasi/sukses-saja, frontmatter
// tanpa escape terminal, batas lampiran @file, race config, validasi
// manifest checkpoint, guard path undo, GC undo file tua + atomik.
// HOME temp diset SEBELUM require lib/config + lib/undo.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-4-'));
process.env.HOME = tmpHome;

const test = require('node:test');
const assert = require('node:assert');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function writeFile(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}
const ESC = '\x1b';

// ---------- 15: untrusted project tidak menimpa global ----------
test('15: command/rule/skill project belum-terpercaya tidak mematikan global; sesudah trust project menang', () => {
  const trust = require('../lib/trust');
  const { discoverCommands, findCommand, formatCommands } = require('../lib/commands');
  const { discoverRules, alwaysRulesText, formatRules } = require('../lib/rules');
  const skills = require('../lib/skills');
  const home = tmp('keya-15-home-');
  const proj = tmp('keya-15-proj-');
  writeFile(home, '.keya/commands/sapa.md', '---\ndescription: global\n---\nSapa global\n');
  const cmdProj = writeFile(proj, '.keya/commands/sapa.md', '---\ndescription: project\n---\nSapa project\n');
  writeFile(home, '.keya/rules/aturan.md', 'Aturan global aktif.\n');
  const ruleProj = writeFile(proj, '.keya/rules/aturan.md', 'Aturan project.\n');
  writeFile(home, '.keya/skills/demo/SKILL.md', '---\nname: demo\ndescription: skill global\n---\nisi global\n');
  const skillProj = writeFile(proj, '.keya/skills/demo/SKILL.md', '---\nname: demo\ndescription: skill project\n---\nisi project\n');

  let c = discoverCommands({ cwd: proj, home, builtinNames: [] });
  assert.strictEqual(findCommand(c, 'sapa').source, 'global', 'global tetap yang jalan');
  assert.strictEqual(c.untrusted.length, 1);
  assert.strictEqual(c.untrusted[0].source, 'project');
  assert.match(formatCommands(c), /tidak menimpa versi global/);

  let r = discoverRules({ cwd: proj, home });
  assert.strictEqual(r.rules.find(x => x.name === 'aturan').source, 'global');
  assert.strictEqual(r.untrusted.length, 1);
  assert.match(alwaysRulesText(r), /Aturan global aktif/);
  assert.ok(!alwaysRulesText(r).includes('Aturan project'));
  assert.match(formatRules(r), /tidak menimpa versi global/);

  let sk = skills.discoverSkills({ cwd: proj, globalDir: path.join(home, '.keya', 'skills'), home });
  assert.strictEqual(sk.skills.find(x => x.name === 'demo').source, 'global');
  assert.strictEqual(sk.untrusted.length, 1);

  // Sesudah trust ketiganya: project menang seperti sebelumnya.
  for (const f of [cmdProj, ruleProj, skillProj]) {
    trust.recordTrust(f, trust.hashContent(fs.readFileSync(f)), { home });
  }
  c = discoverCommands({ cwd: proj, home, builtinNames: [] });
  assert.strictEqual(findCommand(c, 'sapa').source, 'project');
  assert.strictEqual(c.untrusted.length, 0);
  r = discoverRules({ cwd: proj, home });
  assert.strictEqual(r.rules.find(x => x.name === 'aturan').source, 'project');
  sk = skills.discoverSkills({ cwd: proj, globalDir: path.join(home, '.keya', 'skills'), home });
  assert.strictEqual(sk.skills.find(x => x.name === 'demo').source, 'project');
});

// ---------- 16: clone berbatas selama unduhan ----------
test('16: gitClone membunuh unduhan melewati batas ukuran + membersihkan tujuan', async () => {
  const skills = require('../lib/skills');
  const dir = tmp('keya-16-');
  const fakeGit = writeFile(dir, 'fake-git.js',
    "const fs=require('fs'),path=require('path');const dest=process.argv[process.argv.length-1];" +
    "fs.mkdirSync(dest,{recursive:true});fs.writeFileSync(path.join(dest,'big.bin'),Buffer.alloc(300000));" +
    "setTimeout(()=>{},30000);\n");
  fs.chmodSync(fakeGit, 0o755);
  // gitBin dijalankan langsung: pakai shim shell yang memanggil node.
  const shim = writeFile(dir, 'git-shim', `#!/bin/sh\nexec node ${fakeGit} "$@"\n`);
  fs.chmodSync(shim, 0o755);
  const dest = path.join(dir, 'repo');
  const t0 = Date.now();
  await assert.rejects(
    skills.gitClone('https://contoh.invalid/r.git', dest, { gitBin: shim, maxBytes: 100000, timeoutMs: 20000, pollMs: 50 }),
    /melebihi batas ukuran unduhan/);
  assert.ok(Date.now() - t0 < 10000, 'dibunuh saat unduhan, bukan menunggu timeout');
  assert.strictEqual(fs.existsSync(dest), false, 'tujuan dibersihkan');
});

test('16: gitClone timeout membunuh proses menggantung + bersih', async () => {
  const skills = require('../lib/skills');
  const dir = tmp('keya-16b-');
  const shim = writeFile(dir, 'git-shim', '#!/bin/sh\nsleep 30\n');
  fs.chmodSync(shim, 0o755);
  const dest = path.join(dir, 'repo');
  const t0 = Date.now();
  await assert.rejects(
    skills.gitClone('https://contoh.invalid/r.git', dest, { gitBin: shim, timeoutMs: 300, pollMs: 50 }),
    /melebihi batas waktu/);
  assert.ok(Date.now() - t0 < 5000);
  assert.strictEqual(fs.existsSync(dest), false);
});

// ---------- 17: ringkasan izin + batas waktu job ----------
test('17: summarize bash background jujur; job melewati batas waktu dihentikan status timeout', async () => {
  const { summarize, execTool } = require('../lib/tools');
  const { JobManager, formatJobs } = require('../lib/jobs');
  assert.match(summarize('bash', { command: 'sleep 9', background: true }), /bash \(background, batas waktu 60 menit/);
  assert.match(summarize('bash', { command: 'sleep 9', background: true, timeout: 120 }), /batas waktu 2 menit/);
  assert.match(summarize('bash', { command: 'sleep 9', background: true, timeout: 99999 }), /batas waktu 60 menit/, 'timeout raksasa dipotong batas job');
  assert.match(summarize('bash', { command: 'ls' }), /bash \(batas waktu 60 detik\)/);

  const proj = tmp('keya-17-');
  const jm = new JobManager({ termGraceMs: 200, killWaitMs: 2000 });
  const job = jm.start('sleep 30', proj, { timeoutMs: 300 });
  assert.match(formatJobs(jm), /maks 0 detik|maks 1 detik/);
  for (let i = 0; i < 50 && job.status !== 'timeout'; i++) await sleep(100);
  assert.strictEqual(job.status, 'timeout');
  assert.match(job.output, /batas waktu job/);
  assert.strictEqual(job.child, null, 'proses benar-benar mati');

  // Lewat execTool: timeout argumen diteruskan ke job.
  const jm2 = new JobManager({ termGraceMs: 200, killWaitMs: 2000 });
  const out = await execTool('bash', { command: 'sleep 30', background: true, timeout: 1 }, { cwd: proj, jobs: jm2 });
  assert.match(out, /batas waktu 1 detik/);
  const j2 = jm2.list()[0];
  for (let i = 0; i < 50 && j2.status !== 'timeout'; i++) await sleep(100);
  assert.strictEqual(j2.status, 'timeout');
});

// ---------- 18: rule path-scoped ----------
test('18: normalisasi path rule — src/../x, absolut dalam cwd cocok, luar cwd tidak bocor', () => {
  const { matchGlob, normalizeRulePath, rulesForPath } = require('../lib/rules');
  assert.strictEqual(normalizeRulePath('src/../x.js'), 'x.js');
  assert.strictEqual(normalizeRulePath('./src//a.js'), 'src/a.js');
  assert.strictEqual(normalizeRulePath('../x.js'), null);
  assert.strictEqual(normalizeRulePath('src/../../x.js'), null);
  assert.strictEqual(matchGlob('*.js', 'src/../x.js'), true);
  assert.strictEqual(matchGlob('src/*.js', 'src/../x.js'), false, 'hasil normalisasi x.js bukan di src');
  assert.strictEqual(matchGlob('src/../src/*.js', 'src/a.js'), true);
  assert.strictEqual(matchGlob('**/*.js', '/proj/src/a.js', '/proj'), true, 'absolut dalam cwd');
  assert.strictEqual(matchGlob('**/*.js', '/lain/a.js', '/proj'), false, 'absolut luar cwd');
  assert.strictEqual(matchGlob('*.js', '../rahasia.js'), false, 'relatif lolos root tidak bocor');
  const result = { rules: [{ name: 'js', source: 'global', trusted: true, paths: ['**/*.js'], body: 'aturan' }] };
  assert.strictEqual(rulesForPath(result, '/proj/a.js', new Set(), '/proj').length, 1);
  assert.strictEqual(rulesForPath(result, '../a.js', new Set(), '/proj').length, 0);
});

test('18: runTurn menyuntik rule hanya sesudah tool sukses, tidak menetap dari tool gagal', async () => {
  const { runTurn } = require('../lib/agent');
  const { discoverRules } = require('../lib/rules');
  const home = tmp('keya-18-home-');
  const proj = tmp('keya-18-proj-');
  writeFile(proj, 'app.js', 'console.log(1);\n');
  writeFile(home, '.keya/rules/js.md', '---\npaths: "**/*.js"\n---\nJS-RULE-18: aturan.\n');
  let turn = 0;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      turn++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const ev = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n');
      if (turn === 1) {
        // read_file gagal (file tidak ada) tapi path cocok rule.
        ev({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: JSON.stringify({ path: 'hilang.js' }) } }] } }] });
      } else if (turn === 2) {
        ev({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c2', function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/../app.js' }) } }] } }] });
      } else {
        ev({ choices: [{ delta: { content: 'beres' } }] });
      }
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const cfg = { baseURL: `http://127.0.0.1:${srv.address().port}/v1`, apiKey: '', model: 'mock', maxSteps: 10 };
    const messages = [{ role: 'system', content: 'system' }, { role: 'user', content: 'cek' }];
    const injected = new Set();
    const gate = { mode: 'yolo', interactive: false, auto: false, ask: async () => 'y' };
    await runTurn(cfg, messages, {
      cwd: proj, gate, home, ruleInjected: injected,
      rulesResult: discoverRules({ cwd: proj, home }),
      out: { write() {}, isTTY: false },
    });
    const toolMsgs = messages.filter(m => m.role === 'tool').map(m => String(m.content));
    assert.strictEqual(toolMsgs.length, 2);
    assert.ok(!toolMsgs[0].includes('JS-RULE-18'), 'tool gagal: rule tidak disuntik ke riwayat');
    assert.ok(toolMsgs[1].includes('JS-RULE-18'), 'tool sukses path ternormalisasi: rule disuntik');
    assert.ok(toolMsgs[1].includes('berlaku untuk app.js'), 'label path ternormalisasi');
    assert.deepStrictEqual([...injected], ['js']);
  } finally { srv.close(); }
});

// ---------- 19: frontmatter tanpa escape terminal ----------
test('19: frontmatter command/rule/skill membuang ANSI/OSC/kontrol saat scan + tampil', () => {
  const { discoverCommands, formatCommands } = require('../lib/commands');
  const { discoverRules, formatRules } = require('../lib/rules');
  const skills = require('../lib/skills');
  const home = tmp('keya-19-home-');
  const proj = tmp('keya-19-proj-');
  writeFile(home, '.keya/commands/aman.md',
    `---\ndescription: halo${ESC}[31mMERAH${ESC}]8;;https://jahat.invalid${'\x07'}klik${ESC}]8;;${'\x07'}\nargument-hint: "[x]${ESC}[2J"\nmodel: m${ESC}[1Aodel\n---\nIsi\n`);
  writeFile(home, '.keya/rules/aman.md',
    `---\ndescription: aturan${ESC}[32mhijau\npaths: ["**/*.js${ESC}[0m"]\n---\nIsi aturan\n`);
  writeFile(home, '.keya/skills/aman/SKILL.md',
    `---\nname: aman${ESC}[31m\ndescription: skill${ESC}]0;judul${'\x07'}bersih\nversion: 1${ESC}[2J.0\n---\nisi\n`);
  const c = discoverCommands({ cwd: proj, home, builtinNames: [] });
  const r = discoverRules({ cwd: proj, home });
  const sk = skills.discoverSkills({ cwd: proj, globalDir: path.join(home, '.keya', 'skills'), home });
  const shown = [formatCommands(c), formatRules(r), skills.formatSkillList(sk),
    skills.skillIndexPrompt(sk), c.commands[0].description, c.commands[0].model,
    r.rules[0].paths.join(','), sk.skills[0].name, sk.skills[0].version].join('\n');
  assert.ok(!shown.includes(ESC), 'tidak ada ESC lolos: ' + JSON.stringify(shown));
  assert.ok(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(shown), 'tidak ada kontrol lain');
  assert.match(shown, /haloMERAHklik/);
});

// ---------- 20: batas lampiran @file ----------
test('20: @file/gambar dibatasi jumlah + total ukuran per prompt, kelebihan ditolak jujur', () => {
  const { expandAtFiles, MAX_ATTACHMENTS, MAX_TOTAL_TEXT } = require('../lib/atfile');
  const proj = tmp('keya-20-');
  // 12 file teks kecil: hanya 10 masuk.
  const names = [];
  for (let i = 0; i < 12; i++) { writeFile(proj, `f${i}.txt`, 'isi ' + i); names.push('@f' + i + '.txt'); }
  let r = expandAtFiles(names.join(' '), proj);
  assert.strictEqual((r.text.match(/--- @f/g) || []).length, MAX_ATTACHMENTS);
  assert.match(r.notes.join('\n'), /melebihi batas 10 lampiran/);

  // 5 file 32KB: total teks dipotong di 128KB.
  const big = 'x'.repeat(40000);
  const bn = [];
  for (let i = 0; i < 5; i++) { writeFile(proj, `big${i}.txt`, big); bn.push('@big' + i + '.txt'); }
  r = expandAtFiles(bn.join(' '), proj);
  const injected = r.text.length - bn.join(' ').length;
  assert.ok(injected <= MAX_TOTAL_TEXT + 2000, `total teks ${injected} <= 128KB + label`);
  assert.match(r.text + r.notes.join('\n'), /128 KB/);

  // 3 gambar 4MB valid PNG header: total maks 10MB -> gambar ketiga ditolak.
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(4 * 1024 * 1024)]);
  for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(proj, `g${i}.png`), png);
  r = expandAtFiles('@g0.png @g1.png @g2.png', proj);
  assert.strictEqual(r.images.length, 2);
  assert.match(r.notes.join('\n'), /total gambar per prompt melebihi batas 10 MB/);
});

// ---------- 21: race config antarproses ----------
test('21: dua proses mengubah field berbeda bersamaan — tidak ada lost update', async () => {
  const home = tmp('keya-21-home-');
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: { satu: { baseURL: 'https://contoh.invalid/v1', apiKey: '', model: 'awal' } },
    theme: 'default',
  }));
  const worker = (field, value) => new Promise((resolve, reject) => {
    const code = `
      const c = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'config.js'))});
      for (let i = 0; i < 25; i++) {
        const s = c.loadStore(false);
        if (${JSON.stringify(field)} === 'theme') s.theme = ${JSON.stringify(value)};
        else s.providers.satu.model = ${JSON.stringify(value)};
        c.saveStore(s);
      }`;
    const child = spawn('node', ['-e', code], { env: { ...process.env, HOME: home } });
    let err = '';
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('close', (code2) => code2 === 0 ? resolve() : reject(new Error('worker gagal: ' + err)));
  });
  await Promise.all([worker('theme', 'mono'), worker('model', 'model-baru')]);
  const final = JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
  assert.strictEqual(final.theme, 'mono', 'perubahan proses A selamat');
  assert.strictEqual(final.providers.satu.model, 'model-baru', 'perubahan proses B selamat');
  assert.strictEqual(fs.existsSync(path.join(home, '.keya', 'config.json.lock')), false, 'lock dilepas');
});

// ---------- 22: manifest checkpoint ----------
test('22: manifest id/backup ../ ditolak, symlink backup keluar ditolak, checkpoint sah tetap rollback', () => {
  const cp = require('../lib/checkpoint');
  const proj = tmp('keya-22-proj-');
  writeFile(proj, 'a.txt', 'isi awal');
  const { manifest } = cp.snapshotPaths(proj, ['a.txt'], { name: 'sah' });
  const cpDir = path.join(tmpHome, '.keya', 'checkpoints');
  const manifestPath = path.join(cpDir, manifest.id, 'manifest.json');
  const original = fs.readFileSync(manifestPath, 'utf8');

  // backup ../.. -> entry gagal, file tidak disentuh.
  let j = JSON.parse(original);
  j.files[0].backup = '../../config.json';
  fs.writeFileSync(manifestPath, JSON.stringify(j));
  writeFile(proj, 'a.txt', 'isi sekarang');
  let plan = cp.planRollback(proj, manifest.id);
  assert.strictEqual(plan.entries[0].action, 'gagal');
  assert.match(plan.entries[0].reason, /nama backup tidak valid/);
  let r = cp.rollbackCheckpoint(proj, manifest.id);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'isi sekarang');

  // id manifest tidak sama folder / berbentuk traversal -> tidak terdaftar.
  j = JSON.parse(original);
  j.id = '../..';
  fs.writeFileSync(manifestPath, JSON.stringify(j));
  assert.strictEqual(cp.findCheckpoint(manifest.id), null);
  assert.strictEqual(cp.deleteCheckpoint(manifest.id), null);
  assert.ok(fs.existsSync(path.join(cpDir, manifest.id)), 'folder tidak terhapus lewat id palsu');

  // symlink backup menunjuk keluar -> gagal.
  fs.writeFileSync(manifestPath, original);
  const backupPath = path.join(cpDir, manifest.id, 'files', '0');
  const saved = fs.readFileSync(backupPath);
  fs.unlinkSync(backupPath);
  const secret = writeFile(tmpHome, 'rahasia.txt', 'isi awal');
  fs.symlinkSync(secret, backupPath);
  plan = cp.planRollback(proj, manifest.id);
  assert.strictEqual(plan.entries[0].action, 'gagal');
  assert.match(plan.entries[0].reason, /symlink|tidak terbaca/);

  // Pulihkan: rollback sah jalan.
  fs.unlinkSync(backupPath);
  fs.writeFileSync(backupPath, saved);
  r = cp.rollbackCheckpoint(proj, manifest.id);
  assert.deepStrictEqual(r.changed, ['a.txt']);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'isi awal');
});

// ---------- 23+24: undo guard + GC + atomik ----------
test('23: popUndo/revertPath menolak entry path/backup di luar project', () => {
  const undo = require('../lib/undo');
  const proj = tmp('keya-23-proj-');
  const luar = writeFile(tmpHome, 'luar-23.txt', 'jangan disentuh');
  // Stack jahat ditulis manual: path absolut keluar + backup traversal.
  fs.mkdirSync(undo.UNDO_DIR, { recursive: true });
  fs.writeFileSync(undo.stackPath(proj), JSON.stringify({
    cwd: proj,
    entries: [{ path: luar, backup: null, ts: Date.now() }],
  }));
  let r = undo.popUndo(proj);
  assert.strictEqual(r.conflict, true);
  assert.match(r.reason, /di luar project/);
  assert.strictEqual(fs.readFileSync(luar, 'utf8'), 'jangan disentuh', 'file luar tidak dihapus');

  r = undo.revertPath(proj, '../luar-23.txt');
  assert.strictEqual(r.conflict, true);
  assert.match(r.reason, /di luar project/);

  // Entry path sah tapi backup traversal.
  writeFile(proj, 'a.txt', 'baru');
  fs.writeFileSync(undo.stackPath(proj), JSON.stringify({
    cwd: proj,
    entries: [{ path: 'a.txt', backup: '../../rahasia.txt', ts: Date.now() }],
  }));
  r = undo.popUndo(proj);
  assert.strictEqual(r.conflict, true);
  assert.match(r.reason, /backup .* tidak valid/);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'baru');

  // pushUndo path keluar ditolak; src/../a.txt ternormalisasi.
  assert.throws(() => undo.pushUndo(proj, '../x.txt', 'lama', 'baru'), /di luar project/);
  fs.writeFileSync(undo.stackPath(proj), JSON.stringify({ cwd: proj, entries: [] }));
  undo.pushUndo(proj, 'src/../a.txt', 'lama', 'baru');
  assert.strictEqual(undo.readStack(proj).entries[0].path, 'a.txt');
  r = undo.popUndo(proj);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'lama');
});

test('24: GC hanya menghapus backup yatim tua; stack tertulis atomik tanpa sisa tmp', () => {
  const undo = require('../lib/undo');
  const proj = tmp('keya-24-proj-');
  writeFile(proj, 'a.txt', 'baru');
  undo.pushUndo(proj, 'a.txt', 'lama', 'baru');
  const key = undo.keyFor(proj);
  const segar = path.join(undo.UNDO_DIR, `${key}-${Date.now()}-111111.bak`);
  const tua = path.join(undo.UNDO_DIR, `${key}-${Date.now() - 7200000}-222222.bak`);
  fs.writeFileSync(segar, 'backup proses lain yang belum menulis stack');
  fs.writeFileSync(tua, 'yatim lama');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(tua, old, old);
  undo.readStack(proj); // memicu GC
  assert.ok(fs.existsSync(segar), 'backup segar proses lain tidak dihapus GC');
  assert.strictEqual(fs.existsSync(tua), false, 'backup yatim tua disapu');
  const leftovers = fs.readdirSync(undo.UNDO_DIR).filter(f => f.endsWith('.tmp'));
  assert.deepStrictEqual(leftovers, [], 'tidak ada tmp stack tertinggal');
  // Stack tetap valid + undo jalan sesudah GC.
  const r = undo.popUndo(proj);
  assert.strictEqual(r.action, 'dipulihkan');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'lama');
});
