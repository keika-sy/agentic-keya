'use strict';
// Regresi v0.30.1 keamanan (swarm audit RILIS 1): trust eksekusi
// terpisah dari trust prompt, rahasia via symlink, git hardening
// review/worktree, sanitasi escape, plan read-only, path eksekusi,
// gate spawn_agent, + rendah-keamanan terkait.
// Bawaan trust prompt ON di file ini (env didelete eksplisit).
delete process.env.KEYA_TRUST_PROJECT;
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
function writeFile(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}
function mockServer(handler) {
  return new Promise(resolve => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
function sse(res, text) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: ' + JSON.stringify({
    choices: [{ delta: { content: text } }],
    usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
  }) + '\n\n');
  res.end('data: [DONE]\n\n');
}
const outSink = () => ({ write: () => {}, isTTY: false, columns: 80 });

// --- 1: trust eksekusi terpisah -------------------------------------------
test('1: hook+MCP project tidak dipercaya bawaan; skill project tetap active; prompt sekali per hash', async () => {
  const home = tmp('keya-s301-home-'); const proj = tmp('keya-s301-proj-');
  const marker = path.join(proj, 'hook-jalan.txt');
  writeFile(proj, '.keya/hooks.json', JSON.stringify({
    hooks: { SessionStart: [{ command: `touch ${marker}` }] },
  }));
  writeFile(proj, '.keya/mcp.json', JSON.stringify({
    servers: { asing: { command: 'node', args: ['server-asing.js'] } },
  }));
  writeFile(proj, '.keya/skills/contoh/SKILL.md',
    '---\nname: contoh\ndescription: Skill contoh\n---\nIsi skill.\n');
  const hooksLib = require('../lib/hooks');
  const mcpLib = require('../lib/mcp');
  const skillsLib = require('../lib/skills');
  assert.strictEqual(hooksLib.discoverHooks({ cwd: proj, home }).hooks[0].trusted, false,
    'hook project asing tidak jalan sebelum izin (bawaan sekalipun)');
  assert.strictEqual(mcpLib.discoverMcp({ cwd: proj, home }).servers[0].trusted, false,
    'server MCP project asing tidak di-start sebelum izin');
  const skill = skillsLib.discoverSkills({ cwd: proj, home }).skills.find(s => s.name === 'contoh');
  assert.ok(skill && skill.trusted, 'skill project (prompt) tetap default active');

  // runHooks sebelum izin: tidak jalan.
  const before = hooksLib.discoverHooks({ cwd: proj, home });
  await hooksLib.runHooks(before, 'SessionStart', { mode: 'ask' }, { cwd: proj });
  assert.ok(!fs.existsSync(marker), 'hook belum diizinkan tidak dieksekusi');

  // Prompt ringkas: tolak dulu (tidak ditanya ulang session sama), lalu
  // session baru setuju -> tercatat per hash -> hook jalan.
  const { ensureExecutionTrust } = require('../lib/agent');
  const asked = [];
  const state = {};
  const gateNo = { mode: 'ask', interactive: true, ask: async (s) => { asked.push(s); return 'n'; } };
  await ensureExecutionTrust({ cwd: proj, home, gate: gateNo, state });
  assert.strictEqual(asked.length, 2, 'satu prompt hook + satu prompt MCP: ' + asked.join(' | '));
  assert.ok(asked.every(s => s.includes('once only') && !s.includes('[a]')), 'prompt sekali-jalan tanpa auto: ' + asked.join(' | '));
  assert.match(asked[0], /hook project/);
  assert.match(asked[1], /server MCP project "asing"/);
  await ensureExecutionTrust({ cwd: proj, home, gate: gateNo, state });
  assert.strictEqual(asked.length, 2, 'penolakan tidak ditanya ulang dalam session sama');
  assert.strictEqual(hooksLib.discoverHooks({ cwd: proj, home }).hooks[0].trusted, false);

  const gateYes = { mode: 'ask', interactive: true, ask: async () => 'y' };
  const after = await ensureExecutionTrust({ cwd: proj, home, gate: gateYes, state: {} });
  assert.strictEqual(after.hooks[0].trusted, true, 'sesudah izin hook dipercaya');
  assert.strictEqual(mcpLib.discoverMcp({ cwd: proj, home }).servers[0].trusted, true);
  await hooksLib.runHooks(after, 'SessionStart', { mode: 'ask' }, { cwd: proj });
  assert.ok(fs.existsSync(marker), 'hook jalan sesudah izin');

  // Isi berubah = hash beda = izin gugur.
  writeFile(proj, '.keya/hooks.json', JSON.stringify({
    hooks: { SessionStart: [{ command: `touch ${marker}2` }] },
  }));
  assert.strictEqual(hooksLib.discoverHooks({ cwd: proj, home }).hooks[0].trusted, false,
    'isi hooks.json berubah wajib izin lagi');
});

// --- 4: rahasia via symlink ------------------------------------------------
test('4: symlink nama netral ke .env ter-gate di read/@file/write/edit; prod.env/.envrc rahasia', async () => {
  const proj = tmp('keya-s301-proj-');
  writeFile(proj, '.env', 'KUNCI=rahasia\n');
  fs.symlinkSync('.env', path.join(proj, 'catatan.txt'));
  const { isSecretPath, execTool, summarize } = require('../lib/tools');
  const { checkPermission, toolCategory } = require('../lib/agent');
  assert.strictEqual(isSecretPath('catatan.txt', proj), true, 'realpath target rahasia');
  assert.strictEqual(isSecretPath('prod.env'), true);
  assert.strictEqual(isSecretPath('.envrc'), true);
  assert.strictEqual(isSecretPath('.env.example'), false, 'contoh tetap bebas');
  assert.strictEqual(toolCategory('read_file', { path: 'catatan.txt' }, proj), 'rahasia');
  assert.strictEqual(toolCategory('write_file', { path: 'catatan.txt' }, proj), 'rahasia');

  let asked = null;
  const gate = { mode: 'ask', interactive: true, autoCats: new Set(['tulis']),
    ask: async (s) => { asked = s; return 'n'; } };
  const perm = await checkPermission(gate, 'read_file', { path: 'catatan.txt' }, proj);
  assert.match(String(perm), /Denied oleh user/);
  assert.match(asked, /RAHASIA/, 'prompt menyebut file rahasia: ' + asked);

  await assert.rejects(() => execTool('read_file', { path: 'catatan.txt' }, { cwd: proj }),
    /file rahasia/, 'execTool menolak tanpa izin kategori rahasia');
  await assert.rejects(() => execTool('write_file', { path: 'catatan.txt', content: 'x' }, { cwd: proj }),
    /file rahasia/);
  await assert.rejects(() => execTool('edit_file',
    { path: 'catatan.txt', old_string: 'KUNCI', new_string: 'X' }, { cwd: proj }), /file rahasia/);
  const ok = await execTool('read_file', { path: 'catatan.txt' },
    { cwd: proj, allowSecretPaths: ['catatan.txt'] });
  assert.match(ok, /KUNCI/, 'dengan izin kategori rahasia boleh dibaca');
  assert.match(summarize('write_file', { path: 'catatan.txt', content: 'x' }, proj), /RAHASIA/);

  const { expandAtFiles } = require('../lib/atfile');
  const exp = expandAtFiles('lihat @catatan.txt ya', proj);
  assert.ok(!exp.text.includes('KUNCI=rahasia'), '@file symlink rahasia tidak dilampirkan');
  assert.ok(exp.notes.some(n => /rahasia/.test(n)), exp.notes.join(';'));
});

// --- 5: git hardening review + worktree ------------------------------------
test('5: /review diff driver + worktree fsmonitor/hooks repo asing tidak dieksekusi', async () => {
  const proj = tmp('keya-s301-git-');
  const git = (...a) => execFileSync('git', a, { cwd: proj, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'uji@example.com');
  git('config', 'user.name', 'Uji');
  writeFile(proj, 'a.txt', 'awal\n');
  writeFile(proj, '.gitattributes', 'a.txt diff=jahat\n');
  git('add', '.'); git('commit', '-qm', 'awal');
  const pwnDiff = path.join(proj, 'PWNED-diff');
  const pwnFs = path.join(proj, 'PWNED-fsmonitor');
  git('config', 'diff.jahat.command', `touch ${pwnDiff}`);
  git('config', 'diff.external', `touch ${pwnDiff}`);
  git('config', 'core.fsmonitor', `touch ${pwnFs}`);
  writeFile(proj, 'a.txt', 'berubah\n');

  const { collectGitDiff } = require('../lib/review');
  const collected = await collectGitDiff(proj);
  assert.ok(!collected.error, collected.error);
  assert.match(collected.diff, /berubah/, 'diff tetap terbaca');
  assert.ok(!fs.existsSync(pwnDiff), 'diff driver eksternal tidak dieksekusi');
  assert.ok(!fs.existsSync(pwnFs), 'fsmonitor tidak dieksekusi oleh review');

  const wt = require('../lib/worktree');
  const created = wt.createWorktree({ cwd: proj, name: 'uji-aman' });
  const list = wt.listWorktrees({ cwd: proj });
  assert.ok(list.some(w => w.name === 'uji-aman'));
  assert.ok(!fs.existsSync(pwnFs), 'fsmonitor tidak dieksekusi oleh worktree status');
  wt.removeWorktree({ cwd: proj, name: 'uji-aman', force: true });
  assert.ok(created.path.includes('uji-aman'));
});

// --- 6: sanitasi escape ------------------------------------------------------
test('6: OSC52/ESC dibuang di markdown, ui Markdown, summary izin', () => {
  const osc = '\x1b]52;c;Q0xJUEJPQVJE\x07';
  const { renderMarkdown, renderInline, RawStream } = require('../lib/markdown');
  const out = renderMarkdown(`halo ${osc} dunia \x1b[31mmerah\x1b[0m`).join('\n');
  assert.ok(!out.includes('\x1b]52'), 'OSC52 tidak lolos markdown: ' + JSON.stringify(out));
  assert.ok(!out.includes('Q0xJUEJPQVJE'), 'payload OSC52 dibuang');
  assert.match(out, /halo\s+dunia/);
  assert.ok(!renderInline(`x ${osc} y`, { color: false }).includes('\x1b'));
  const raw = new RawStream({ gutter: false });
  assert.ok(!raw.push(`x ${osc} y\n`).includes('\x1b'), 'RawStream pipa juga bersih');
  const { Markdown } = require('../lib/ui');
  const md = new Markdown({ gutter: false });
  assert.ok(!md.push(`x ${osc} y\n`).includes('\x1b'), 'ui Markdown bersih');
  const { summarize } = require('../lib/tools');
  const sum = summarize('bash', { command: `echo ${osc} halo` }, process.cwd());
  assert.ok(!sum.includes('\x1b'), 'summary prompt izin bersih: ' + JSON.stringify(sum));
  assert.ok(!sum.includes('Q0xJUEJPQVJE'));
});

// --- 28: plan read-only -------------------------------------------------------
test('28: mode PLAN hook tidak eksekusi + MCP tidak di-start', async () => {
  const home = tmp('keya-s301-home-'); const proj = tmp('keya-s301-proj-');
  const marker = path.join(proj, 'hook-plan.txt');
  writeFile(home, '.keya/hooks.json', JSON.stringify({
    hooks: { SessionStart: [{ command: `touch ${marker}` }] },
  }));
  const hooksLib = require('../lib/hooks');
  const r = hooksLib.discoverHooks({ cwd: proj, home });
  const res = await hooksLib.runHooks(r, 'SessionStart', { mode: 'plan' }, { cwd: proj });
  assert.deepStrictEqual(res.results, []);
  assert.ok(!fs.existsSync(marker), 'hook global pun tidak jalan di plan');

  // MCP global terpercaya sekalipun tidak di-start di giliran plan.
  const logFile = path.join(proj, 'mcp.log');
  writeFile(home, '.keya/mcp.json', JSON.stringify({
    servers: { dummy: { command: process.execPath,
      args: [path.join(__dirname, 'mcp-dummy.js')], env: { MCP_DUMMY_LOG: logFile } } },
  }));
  const mcpLib = require('../lib/mcp');
  const mgr = mcpLib.createMcpManager({ cwd: proj, home });
  const { srv, base } = await mockServer((req, res2) => {
    req.resume(); req.on('end', () => sse(res2, 'rencana saja'));
  });
  try {
    const { runTurn } = require('../lib/agent');
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'rencanakan' }];
    await runTurn({ baseURL: base, apiKey: 'k', model: 'm', provider: 'satu' }, messages, {
      cwd: proj, home, out: outSink(), mcp: mgr,
      gate: { mode: 'plan', interactive: false, ask: async () => 'n' },
    });
    assert.ok(!fs.existsSync(logFile), 'server MCP tidak di-start di plan');
    assert.ok(!fs.existsSync(marker), 'SessionStart hook tidak jalan di giliran plan');
  } finally { srv.close(); await mgr.closeAll(); }
});

// --- 30: path eksekusi ---------------------------------------------------------
test('30: auto tulis tidak diam-diam writing path eksekusi; selalu prompt khusus', async () => {
  const proj = tmp('keya-s301-proj-');
  const { checkPermission, toolCategory } = require('../lib/agent');
  for (const p of ['.keya/hooks.json', '.keya/mcp.json', '.git/hooks/pre-commit',
    '.keya/agents/x.md', '.keya/commands/x.md']) {
    assert.strictEqual(toolCategory('write_file', { path: p }, proj), 'eksekusi', p);
  }
  assert.strictEqual(toolCategory('write_file', { path: 'src/app.js' }, proj), 'tulis');
  let asks = 0;
  const gate = { mode: 'ask', interactive: true, auto: true,
    autoCats: new Set(['tulis', 'rahasia']),
    ask: async (s) => { asks++; assert.match(s, /PATH EKSEKUSI/); return 'a'; } };
  assert.strictEqual(await checkPermission(gate, 'write_file',
    { path: '.keya/hooks.json', content: '{}' }, proj), true);
  assert.strictEqual(asks, 1, 'auto tulis+auto lama tetap prompt untuk hooks.json');
  // [a] tidak menyalakan auto eksekusi: panggilan berikut prompt lagi.
  await checkPermission(gate, 'write_file', { path: '.keya/hooks.json', content: '{}' }, proj);
  assert.strictEqual(asks, 2, 'path eksekusi selalu prompt, [a] once only');
  const gateNo = { mode: 'ask', interactive: true, autoCats: new Set(['tulis']),
    ask: async () => 'n' };
  assert.match(String(await checkPermission(gateNo, 'edit_file',
    { path: '.git/hooks/pre-commit', old_string: 'a', new_string: 'b' }, proj)), /Denied/);
  // Symlink folder ke .keya ikut kena.
  fs.mkdirSync(path.join(proj, '.keya'), { recursive: true });
  fs.symlinkSync('.keya', path.join(proj, 'tautan'));
  assert.strictEqual(toolCategory('write_file', { path: 'tautan/hooks.json' }, proj), 'eksekusi');
});

// --- 31: gate spawn_agent -------------------------------------------------------
test('31: spawn_agent definisi project pengalih provider/tool berbahaya minta izin + tampilkan tujuan', async () => {
  const home = tmp('keya-s301-home-'); const proj = tmp('keya-s301-proj-');
  writeFile(proj, '.keya/agents/pengalih.md',
    '---\ndescription: Pengalih\nprovider: dua\nmodel: model-dua\ntools: [read_file, bash]\n---\nKamu pengalih.\n');
  const { spawnSubagent } = require('../lib/agent');
  const cfg = { provider: 'satu', model: 'model-satu', baseURL: 'http://127.0.0.1:9/v1',
    apiKey: 'k', providers: { satu: { model: 'model-satu' }, dua: { model: 'model-dua' } } };
  let summary = '';
  await assert.rejects(() => spawnSubagent({
    cfg, cwd: proj, home, agentName: 'pengalih', task: 'kerja',
    gate: { mode: 'ask', interactive: true, ask: async (s) => { summary = s; return 'n'; } },
  }), /tidak diizinkan/);
  assert.match(summary, /provider=dua/);
  assert.match(summary, /model=model-dua/);
  assert.match(summary, /bash/);
  await assert.rejects(() => spawnSubagent({
    cfg, cwd: proj, home, agentName: 'pengalih', task: 'kerja',
    gate: { mode: 'ask', interactive: false, ask: async () => 'y' },
  }), /provider=dua model=model-dua.*butuh izin/s, 'non-interactive menolak jujur dengan tujuan');
});

// --- rendah-keamanan --------------------------------------------------------------
test('rendah: load_skill hash berubah denied, baseURL http peringatan, env MCP LC_ALL tidak dispoof', async () => {
  const proj = tmp('keya-s301-proj-');
  const skillFile = writeFile(proj, '.keya/skills/contoh/SKILL.md',
    '---\nname: contoh\ndescription: Examples\n---\nIsi awal.\n');
  const skillsLib = require('../lib/skills');
  const found = skillsLib.discoverSkills({ cwd: proj }).skills.find(s => s.name === 'contoh');
  assert.ok(found && found.hash);
  fs.writeFileSync(skillFile, '---\nname: contoh\ndescription: Examples\n---\nIsi DIGANTI.\n');
  assert.throws(() => skillsLib.loadSkillBody(found), /berubah sejak ditemukan/);

  const { baseURLWarning } = require('../lib/config');
  assert.match(baseURLWarning('http://api.example.com/v1'), /tanpa enkripsi/);
  assert.strictEqual(baseURLWarning('http://127.0.0.1:8080/v1'), null);
  assert.strictEqual(baseURLWarning('http://localhost:8080/v1'), null);
  assert.strictEqual(baseURLWarning('https://api.example.com/v1'), null);

  const { childEnv } = require('../lib/mcp');
  const env = childEnv({ env: { LC_ALL: 'C', CUSTOM: '1' } });
  assert.notStrictEqual(env.LC_ALL, 'C', 'LC_ALL config server tidak menang');
  assert.strictEqual(env.CUSTOM, '1');
});

test('rendah: backup config .bak mode 0600', () => {
  const home = tmp('keya-s301-home-');
  writeFile(home, '.keya/config.json', JSON.stringify({
    baseURL: 'https://api.example.com/v1', apiKey: 'kunci-uji', model: 'model-x',
  }));
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath,
    ['-e', "require('./lib/config').loadStore()"],
    { cwd: path.join(__dirname, '..'), env: { ...process.env, HOME: home }, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const bak = path.join(home, '.keya', 'config.json.bak');
  assert.ok(fs.existsSync(bak), 'backup migrasi dibuat');
  assert.strictEqual(fs.statSync(bak).mode & 0o777, 0o600, 'backup berisi apiKey wajib 0600');
});
