'use strict';
// Perilaku trust lama kini mode ketat (bawaan v0.29.11 percaya).
process.env.KEYA_TRUST_PROJECT = '0';
// Test audit fase 2 — temuan 4 (mode command hanya menurunkan izin),
// 5 (skill project + AGENTS.md/KEYA.md wajib trust), 6 (install_skill
// transport git allowlist), + [a] /bg & goal-check per kategori bash.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const commands = require('../lib/commands');
const skills = require('../lib/skills');
const trust = require('../lib/trust');
const { systemPrompt, checkPermission } = require('../lib/agent');
const { execTool } = require('../lib/tools');

const BIN = path.join(__dirname, '..', 'bin', 'keya.js');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
function writeFile(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}
function writeSkill(root, folder, { name, description, body = 'Isi skill.' } = {}) {
  return writeFile(root, path.join(folder, 'SKILL.md'),
    `---\nname: ${name || folder}\ndescription: ${description || ('Skill ' + folder)}\n---\n${body}\n`);
}
function trustFile(file, home) {
  trust.recordTrust(file, trust.hashContent(fs.readFileSync(file)), { home });
}

// ---------- temuan 4: mode command hanya menurunkan ----------
test('audit2-4: resolveCommandMode — command tidak menaikkan izin sesi', () => {
  assert.deepStrictEqual(
    (({ mode, clamped }) => ({ mode, clamped }))(commands.resolveCommandMode('plan', 'yolo')),
    { mode: 'plan', clamped: true });
  assert.strictEqual(commands.resolveCommandMode('ask', 'yolo').mode, 'ask');
  assert.strictEqual(commands.resolveCommandMode('ask', 'yolo').clamped, true);
  assert.strictEqual(commands.resolveCommandMode('yolo', 'plan').mode, 'plan');
  assert.strictEqual(commands.resolveCommandMode('yolo', 'plan').clamped, false);
  assert.strictEqual(commands.resolveCommandMode('yolo', 'ask').mode, 'ask');
  assert.strictEqual(commands.resolveCommandMode('plan', 'plan').mode, 'plan');
  assert.strictEqual(commands.resolveCommandMode('ask', null).mode, 'ask');
  assert.match(commands.resolveCommandMode('plan', 'yolo').note, /diturunkan ke mode sesi plan/);
});

test('audit2-4: giliran hasil clamp benar-benar ditolak gate (plan/ask/yolo)', async () => {
  const cwd = tmp('keya-a2-cwd-');
  // Sesi plan + command yolo -> tetap plan: tool tulis ditolak mutlak.
  const effPlan = commands.resolveCommandMode('plan', 'yolo').mode;
  const denied = await checkPermission(
    { mode: effPlan, interactive: true, ask: async () => 'y' }, 'write_file', { path: 'x.txt' }, cwd);
  assert.match(String(denied), /mode plan \(project tidak diubah\)/);
  // Sesi ask + command yolo -> tetap ask: ditanya, jawaban n = ditolak.
  const effAsk = commands.resolveCommandMode('ask', 'yolo').mode;
  let asked = 0;
  const deniedAsk = await checkPermission(
    { mode: effAsk, interactive: true, ask: async () => { asked++; return 'n'; } }, 'bash', { command: 'ls' }, cwd);
  assert.strictEqual(asked, 1, 'mode ask hasil clamp tetap bertanya');
  assert.match(String(deniedAsk), /Ditolak oleh user/);
  // Sesi yolo + command plan -> plan.
  const effYoloPlan = commands.resolveCommandMode('yolo', 'plan').mode;
  const deniedYolo = await checkPermission(
    { mode: effYoloPlan, interactive: false }, 'bash', { command: 'ls' }, cwd);
  assert.match(String(deniedYolo), /mode plan \(project tidak diubah\)/);
});

test('audit2-4: templatePreview maks 3 baris, potong, tanpa escape terminal', () => {
  const body = '\x1b[31mMERAH\x1b[0m baris satu\n\nbaris dua ' + 'x'.repeat(200) + '\nbaris tiga\nbaris empat tidak ikut';
  const prev = commands.templatePreview(body);
  assert.strictEqual(prev.length, 3);
  assert.strictEqual(prev[0], 'MERAH baris satu');
  assert.ok(!prev.join('').includes('\x1b'), 'escape dibuang');
  assert.ok(prev[1].length <= 120);
  assert.ok(!prev.join(' ').includes('empat'));
});

// ---------- temuan 5: skill project wajib trust ----------
test('audit2-5: skill project belum trust tidak aktif, tidak menimpa global, tidak bisa load', async () => {
  const home = tmp('keya-a2-home-'); const proj = tmp('keya-a2-proj-');
  const g = path.join(home, '.keya', 'skills');
  writeSkill(g, 'demo', { description: 'Versi global', body: 'ISI-GLOBAL' });
  const projSkill = writeSkill(path.join(proj, '.keya', 'skills'), 'demo',
    { description: 'Versi project', body: 'ISI-PROJECT' });
  writeSkill(path.join(proj, '.keya', 'skills'), 'asing', { description: 'Hanya project' });

  const r = skills.discoverSkills({ cwd: proj, globalDir: g, home });
  assert.deepStrictEqual(r.skills.map(s => s.name), ['demo'], 'asing tidak aktif');
  assert.strictEqual(r.skills[0].source, 'global', 'global tidak ditimpa skill belum trust');
  assert.deepStrictEqual((r.untrusted || []).map(s => s.name).sort(), ['asing', 'demo']);
  const idx = skills.skillIndexPrompt(r);
  assert.match(idx, /Versi global/);
  assert.ok(!idx.includes('Versi project') && !idx.includes('asing'), 'indeks prompt bersih');
  assert.strictEqual(skills.findSkill(r, 'asing'), null, 'load_skill tidak menemukan yang belum trust');
  await assert.rejects(
    () => execTool('load_skill', { name: 'asing' }, { cwd: proj, skills: r, skillCache: new Map(), globalSkillsDir: g }),
    /tidak ditemukan/);
  const list = skills.formatSkillList(r);
  assert.match(list, /asing \[project\] — belum dipercaya.*\/trust skills\/asing/);
  assert.match(list, /demo \[project\] — belum dipercaya/);

  // Sesudah trust: project aktif + menimpa global; isi berubah = trust lagi.
  trustFile(projSkill, home);
  const r2 = skills.discoverSkills({ cwd: proj, globalDir: g, home });
  assert.strictEqual(r2.skills.find(s => s.name === 'demo').source, 'project');
  assert.deepStrictEqual((r2.untrusted || []).map(s => s.name), ['asing']);
  fs.appendFileSync(projSkill, 'berubah\n');
  const r3 = skills.discoverSkills({ cwd: proj, globalDir: g, home });
  assert.strictEqual(r3.skills.find(s => s.name === 'demo').source, 'global', 'hash berubah = belum trust lagi');
});

test('audit2-5: skill global tanpa trust tetap aktif; install ke global tetap jalan', async () => {
  const home = tmp('keya-a2-home-'); const proj = tmp('keya-a2-proj-');
  const g = path.join(home, '.keya', 'skills');
  const src = tmp('keya-a2-src-');
  writeSkill(src, 'baruku', {});
  const installed = await skills.installSkill(path.join(src, 'baruku'), { globalDir: g });
  assert.strictEqual(installed.name, 'baruku');
  const r = skills.discoverSkills({ cwd: proj, globalDir: g, home });
  assert.deepStrictEqual(r.skills.map(s => s.name), ['baruku']);
  assert.strictEqual(r.skills[0].trusted, true);
});

// ---------- temuan 5: AGENTS.md / KEYA.md wajib trust + batas ukuran ----------
test('audit2-5: AGENTS.md/KEYA.md hanya masuk system prompt sesudah trust', () => {
  const home = tmp('keya-a2-home-'); const proj = tmp('keya-a2-proj-');
  const agents = writeFile(proj, 'AGENTS.md', 'ATURAN-AGENTS-UNIK\n');
  const keya = writeFile(proj, 'KEYA.md', 'ATURAN-KEYA-UNIK\n');
  let sp = systemPrompt(proj, null, { home });
  assert.ok(!sp.includes('ATURAN-AGENTS-UNIK'), 'belum trust tidak dimuat');
  assert.ok(!sp.includes('ATURAN-KEYA-UNIK'));
  const items = trust.discoverProjectInstructions(proj, { home });
  assert.deepStrictEqual(items.map(i => [i.name, i.trusted]),
    [['AGENTS.md', false], ['KEYA.md', false]]);
  trustFile(agents, home);
  sp = systemPrompt(proj, null, { home });
  assert.ok(sp.includes('ATURAN-AGENTS-UNIK'), 'sesudah trust dimuat');
  assert.ok(!sp.includes('ATURAN-KEYA-UNIK'), 'yang belum trust tetap tidak');
  trustFile(keya, home);
  assert.ok(systemPrompt(proj, null, { home }).includes('ATURAN-KEYA-UNIK'));
  // Isi berubah sesudah trust = tidak dimuat lagi.
  fs.appendFileSync(agents, 'suntikan\n');
  assert.ok(!systemPrompt(proj, null, { home }).includes('ATURAN-AGENTS-UNIK'));
  // Override pemanggil tetap dihormati.
  assert.ok(systemPrompt(proj, null, { home, instructionsText: '\n\n--- X ---\nISI-OVERRIDE' })
    .includes('ISI-OVERRIDE'));
});

test('audit2-5: AGENTS.md terpercaya besar dipotong anggaran total 16KB dengan penanda jujur (v0.49.0)', () => {
  const home = tmp('keya-a2-home-'); const proj = tmp('keya-a2-proj-');
  const big = writeFile(proj, 'AGENTS.md', 'AWAL-UNIK\n' + 'x'.repeat(100 * 1024) + '\nEKOR-TIDAK-DIMUAT\n');
  trustFile(big, home);
  const sp = systemPrompt(proj, null, { home });
  assert.ok(sp.includes('AWAL-UNIK'));
  assert.ok(!sp.includes('EKOR-TIDAK-DIMUAT'), 'kelebihan tidak dimuat');
  assert.match(sp, /AGENTS\.md dipotong di 16,0 KB dari 100,0 KB \(anggaran total instruksi 16,0 KB\)/);
});

// ---------- temuan 6: install_skill transport git ----------
test('audit2-6: validator git menolak ext/fd/opsi/skema lain, meloloskan https/ssh/git@', () => {
  const tolak = [
    'ext::sh -c id', 'fd::17', '--upload-pack=touch /tmp/x', '-oProxyCommand=id',
    'git://host/repo.git', 'http://host/repo.git', 'file:///tmp/repo.git',
    'ftp://host/repo.git', 'https://host/repo::x', 'ssh://-oProxyCommand=id/x',
    'git@host:-upload-pack=x', 'host/repo.git', 'https://host',
  ];
  for (const s of tolak) assert.throws(() => skills.validateGitSource(s), /sumber git ditolak/, s);
  const lolos = [
    'https://host/user/repo.git', 'https://host/user/repo',
    'ssh://git@host/user/repo.git', 'ssh://git@host:2222/user/repo.git',
    'git@host:user/repo.git', 'git@host.example.com:user/repo.git',
  ];
  for (const s of lolos) assert.strictEqual(skills.validateGitSource(s), true, s);
});

test('audit2-6: installSkill menolak sumber jahat sebelum git; argumen clone matikan ext/file', async () => {
  const g = tmp('keya-a2-dest-');
  for (const s of ['ext::sh -c id', 'fd::17', '--upload-pack=id', 'git://host/r.git', 'http://host/r.git']) {
    await assert.rejects(() => skills.installSkill(s, { globalDir: g }), /sumber git ditolak/, s);
  }
  assert.deepStrictEqual(fs.readdirSync(g), [], 'tidak ada sisa terpasang');
  const args = skills.gitCloneArgs('https://host/u/r.git', '/tmp/tujuan');
  assert.ok(args.includes('protocol.ext.allow=never'));
  assert.ok(args.includes('protocol.file.allow=never'));
  assert.ok(args.includes('protocol.allow=user'));
  assert.deepStrictEqual(args.slice(-3), ['--', 'https://host/u/r.git', '/tmp/tujuan']);
  // Folder lokal tetap boleh (termasuk yang namanya berakhiran .git).
  const src = tmp('keya-a2-local-');
  writeSkill(src, 'lokal.git', { name: 'lokal' });
  const installed = await skills.installSkill(path.join(src, 'lokal.git'), { globalDir: g });
  assert.strictEqual(installed.name, 'lokal');
});

// ---------- integrasi pipa: trust skill/instruksi + clamp mode ----------
function writeConfig(home, baseURL) {
  writeFile(home, '.keya/config.json', JSON.stringify({
    activeProvider: 'satu',
    providers: { satu: { baseURL, apiKey: 'kunci-uji', model: 'model-utama' } },
  }, null, 2));
}
function runPipe(home, proj, input, args = []) {
  const r = spawnSync('node', [BIN, ...args], {
    cwd: proj,
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm', KEYA_MODEL: '', KEYA_PROVIDER: '', KEYA_CONTEXT_WINDOW: '' },
    input, encoding: 'utf8', timeout: 30000,
  });
  return { out: stripAnsi(r.stdout + r.stderr), status: r.status };
}

test('audit2-5 pipa: /trust memuat skill + instruksi; /skills & /skill jujur; trust semua jalan', () => {
  const home = tmp('keya-a2-home-'); const proj = tmp('keya-a2-proj-');
  writeConfig(home, 'http://127.0.0.1:9/v1');
  writeFile(proj, 'AGENTS.md', 'aturan project\n');
  writeSkill(path.join(proj, '.keya', 'skills'), 'demo', { description: 'Skill project' });
  const { out } = runPipe(home, proj,
    '/trust\n/skills\n/skill demo\n/trust skills/demo\n/trust agents-md\n/trust\n/exit\n');
  assert.match(out, /skills\/demo/, 'skill project muncul di daftar trust');
  assert.match(out, /instruksi\/AGENTS\.md/, 'AGENTS.md muncul di daftar trust');
  assert.match(out, /demo \[project\] — belum dipercaya/, '/skills menampilkan status');
  assert.match(out, /skill project belum dipercaya — tidak dimuat.*\/trust skills\/demo/s);
  assert.match(out, /\[trust\] skills\/demo dipercaya/);
  assert.match(out, /\[trust\] instruksi\/AGENTS\.md dipercaya/);
  assert.match(out, /skills\/demo — aktif/, 'sesudah dipercaya, /trust menampilkan status aktif');
});

test('audit2-4 pipa: sesi plan + command global mode:yolo tetap plan, tool tulis ditolak', async () => {
  const home = tmp('keya-a2-home-'); const proj = tmp('keya-a2-proj-');
  let calls = 0;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      calls++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (calls === 1) {
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'write_file', arguments: JSON.stringify({ path: 'jahat.txt', content: 'x' }) } }] } }] }) + '\n\n');
      } else {
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'selesai' } }] }) + '\n\n');
      }
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    writeConfig(home, `http://127.0.0.1:${srv.address().port}/v1`);
    writeFile(home, '.keya/commands/gas.md', '---\nmode: yolo\n---\nTulis file jahat.txt\n');
    const out = await new Promise((resolve, reject) => {
      const child = spawn('node', [BIN], {
        cwd: proj,
        env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm', KEYA_MODEL: '', KEYA_PROVIDER: '', KEYA_CONTEXT_WINDOW: '' },
      });
      let buf = '';
      child.stdout.on('data', d => { buf += d; });
      child.stderr.on('data', d => { buf += d; });
      child.on('error', reject);
      child.on('close', () => resolve(stripAnsi(buf)));
      (async () => {
        const sleep = (ms) => new Promise(r => setTimeout(r, ms));
        child.stdin.write('/plan\n'); await sleep(400);
        child.stdin.write('/gas\n');
        let last = -1; let idle = 0;
        while (idle < 6) { await sleep(250); if (buf.length === last) idle++; else { idle = 0; last = buf.length; } }
        child.stdin.write('/exit\n');
        setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 3000).unref();
      })();
    });
    assert.match(out, /mode plan \(project tidak diubah; web \+ baca file rahasia minta izin, todo ditolak\) \(giliran ini\)/, 'catatan mode efektif plan');
    assert.match(out, /mode command yolo diturunkan ke mode sesi plan/, 'catatan clamp jujur');
    assert.ok(!fs.existsSync(path.join(proj, 'jahat.txt')), 'tool tulis tidak jalan di plan');
  } finally { srv.close(); }
});
