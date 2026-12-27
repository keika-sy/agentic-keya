'use strict';
// Perilaku trust lama kini mode ketat (bawaan v0.29.11 percaya).
process.env.KEYA_TRUST_PROJECT = '0';
// Test v0.29.0 — Fase 4: MCP client stdio (.keya/mcp.json + ~/.keya/mcp.json,
// trust project, gate izin, timeout/error jujur) + worktree
// (/worktree new/list/rm, spawn_agent isolation:"worktree").
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync, execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const BIN = path.join(__dirname, '..', 'bin', 'keya.js');
const DUMMY = path.join(__dirname, 'mcp-dummy.js');
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function writeFile(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}
function writeConfig(home, baseURL) {
  writeFile(home, '.keya/config.json', JSON.stringify({
    activeProvider: 'satu',
    providers: { satu: { baseURL, apiKey: 'kunci-uji', model: 'model-utama' } },
  }, null, 2));
}
function dummyServer(extra = {}) {
  return { command: process.execPath, args: [DUMMY], ...extra };
}
function writeMcp(root, rel, servers) {
  writeFile(root, rel, JSON.stringify({ servers }, null, 2));
}
function runPipe(home, proj, input, args = []) {
  const r = spawnSync('node', [BIN, ...args], {
    cwd: proj,
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm', KEYA_MODEL: '', KEYA_PROVIDER: '', KEYA_CONTEXT_WINDOW: '' },
    input, encoding: 'utf8', timeout: 30000,
  });
  return { out: stripAnsi(r.stdout + r.stderr), status: r.status };
}
function mockServer(handler) {
  return new Promise(resolve => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
function sse(res, events) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write('data: ' + JSON.stringify(e) + '\n\n');
  res.end('data: [DONE]\n\n');
}
const textEv = (t) => ({ choices: [{ delta: { content: t } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
const toolEv = (name, args, id = 'call_1') => ({
  choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }],
});
const outSink = () => ({ write: () => {}, isTTY: false, columns: 80 });
const gateYolo = () => ({ mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' });
function bodyOf(req, cb) {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => cb(body ? JSON.parse(body) : {}));
}
function gitRepo() {
  const proj = tmp('keya-v029-git-');
  const git = (...a) => execFileSync('git', a, { cwd: proj, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'uji@example.com');
  git('config', 'user.name', 'Uji');
  writeFile(proj, 'a.txt', 'awal\n');
  git('add', '.');
  git('commit', '-qm', 'awal');
  return { proj, git };
}

// ---------- MCP: discovery + trust ----------
test('mcp discover: global+project, project menang, entri rusak dilewati, timeout dibatasi, trust', () => {
  const { discoverMcp } = require('../lib/mcp');
  const home = tmp('keya-v029-home-');
  const proj = tmp('keya-v029-proj-');
  writeMcp(home, '.keya/mcp.json', {
    dummy: dummyServer(),
    bersama: { command: 'cmd-global' },
    rusak: { args: [] },
    'nama aneh!': { command: 'x' },
  });
  writeMcp(proj, '.keya/mcp.json', {
    bersama: { command: 'cmd-project', timeout: 99999 },
    proyek: dummyServer({ timeout: 5 }),
  });
  const r = discoverMcp({ cwd: proj, home });
  const byName = Object.fromEntries(r.servers.map(s => [s.name, s]));
  assert.ok(byName.dummy && byName.dummy.source === 'global' && byName.dummy.trusted, 'global tanpa trust');
  assert.strictEqual(byName.bersama.source, 'project', 'project menang atas global');
  assert.strictEqual(byName.bersama.command, 'cmd-project');
  assert.ok(byName.bersama.timeout <= 300, 'timeout dibatasi maks 300: ' + byName.bersama.timeout);
  assert.strictEqual(byName.proyek.timeout, 5);
  assert.strictEqual(byName.proyek.trusted, false, 'server project belum dipercaya');
  assert.ok(!byName.rusak && !byName['nama aneh!'], 'entri rusak tidak jadi server');
  assert.ok(r.problems.length >= 2, 'masalah dilaporkan: ' + JSON.stringify(r.problems));
  assert.ok(r.overridden.some(o => o.name === 'bersama'));
});

test('mcp discover: JSON rusak dilaporkan, bukan crash', () => {
  const { discoverMcp } = require('../lib/mcp');
  const home = tmp('keya-v029-home-');
  const proj = tmp('keya-v029-proj-');
  writeFile(proj, '.keya/mcp.json', '{bukan json');
  const r = discoverMcp({ cwd: proj, home });
  assert.strictEqual(r.servers.length, 0);
  assert.ok(r.problems.some(p => /JSON|rusak/i.test(p.reason)), JSON.stringify(r.problems));
});

// ---------- MCP: end-to-end dummy ----------
test('mcp e2e: initialize + tools/list + tools/call, sanitasi nama, env apiKey tidak bocor', async () => {
  const { createMcpManager } = require('../lib/mcp');
  const home = tmp('keya-v029-home-');
  const proj = tmp('keya-v029-proj-');
  const logFile = path.join(proj, 'dummy.log');
  writeMcp(home, '.keya/mcp.json', {
    dummy: dummyServer({ env: { MCP_DUMMY_LOG: logFile, DUMMY_CUSTOM: 'nilai-custom' } }),
  });
  process.env.KEYA_API_KEY = 'rahasia-uji-jangan-bocor';
  const mgr = createMcpManager({ cwd: proj, home, version: '0.29.0' });
  try {
    const defs = await mgr.toolDefs();
    const names = defs.map(d => d.function.name);
    assert.ok(names.includes('mcp__dummy__sapa'), names.join(','));
    assert.ok(names.includes('mcp__dummy__hitung_total'), 'titik disanitasi: ' + names.join(','));
    const sapa = defs.find(d => d.function.name === 'mcp__dummy__sapa');
    assert.strictEqual(sapa.function.parameters.properties.nama.type, 'string', 'skema dari inputSchema server');
    assert.deepStrictEqual(sapa.function.parameters.required, ['nama']);
    assert.strictEqual(await mgr.callTool('mcp__dummy__sapa', { nama: 'Pengguna' }), 'halo Pengguna');
    assert.strictEqual(await mgr.callTool('mcp__dummy__hitung_total', { a: 2, b: 3 }), '5', 'nama asli server dipakai saat call');
    const envOut = await mgr.callTool('mcp__dummy__cek_env', {});
    assert.match(envOut, /KEYA_API_KEY=tidak-ada/, 'apiKey env tidak bocor ke anak: ' + envOut);
    assert.match(envOut, /DUMMY_CUSTOM=nilai-custom/, 'env eksplisit config diteruskan');
    assert.match(envOut, /PATH=ada/, 'PATH dasar tetap ada');
    const log = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const init = log.find(e => e.method === 'initialize');
    assert.ok(init, 'initialize terkirim');
    assert.ok(init.params.protocolVersion, 'protocolVersion ada');
    assert.strictEqual(init.params.clientInfo.name, 'Agentic Keya');
    assert.ok(log.some(e => e.method === 'notifications/initialized'), 'notifications/initialized terkirim');
    assert.ok(log.some(e => e.method === 'tools/list'));
    assert.ok(log.some(e => e.method === 'tools/call'));
    await assert.rejects(() => mgr.callTool('mcp__dummy__gagal', {}), /dummy gagal total/, 'isError jadi error jujur');
    await assert.rejects(() => mgr.callTool('mcp__tidakada__x', {}), /tidak dikenal|tidak tersedia/);
  } finally {
    delete process.env.KEYA_API_KEY;
    await mgr.closeAll();
  }
});

test('mcp project belum trust: tidak di-start, sesudah trust jalan; config berubah = trust lagi', async () => {
  const { createMcpManager, discoverMcp } = require('../lib/mcp');
  const trust = require('../lib/trust');
  const home = tmp('keya-v029-home-');
  const proj = tmp('keya-v029-proj-');
  const logFile = path.join(proj, 'dummy.log');
  writeMcp(proj, '.keya/mcp.json', { dummy: dummyServer({ env: { MCP_DUMMY_LOG: logFile } }) });
  const mgr = createMcpManager({ cwd: proj, home });
  try {
    assert.deepStrictEqual(await mgr.toolDefs(), [], 'belum trust: tool tidak terekspos');
    assert.ok(!fs.existsSync(logFile), 'server belum trust tidak di-start');
    const status = mgr.status();
    assert.ok(status.some(s => s.name === 'dummy' && s.state === 'belum-dipercaya'), JSON.stringify(status));
    const srv = discoverMcp({ cwd: proj, home }).servers[0];
    trust.recordTrust(srv.trustPath, srv.hash, { home });
    const defs = await mgr.toolDefs();
    assert.ok(defs.some(d => d.function.name === 'mcp__dummy__sapa'), 'sesudah trust tool muncul');
    assert.strictEqual(await mgr.callTool('mcp__dummy__sapa', { nama: 'A' }), 'halo A');
    // Config server berubah -> hash beda -> tidak dipercaya lagi, server lama dimatikan.
    writeMcp(proj, '.keya/mcp.json', { dummy: dummyServer({ env: { MCP_DUMMY_LOG: logFile, LAIN: '1' } }) });
    assert.deepStrictEqual(await mgr.toolDefs(), [], 'config berubah: trust gugur');
  } finally { await mgr.closeAll(); }
});

test('mcp timeout + server mati: error jujur, sesi lanjut, restart panggilan berikut', async () => {
  const { createMcpManager } = require('../lib/mcp');
  const home = tmp('keya-v029-home-');
  const proj = tmp('keya-v029-proj-');
  writeMcp(home, '.keya/mcp.json', { dummy: dummyServer({ timeout: 1 }) });
  const mgr = createMcpManager({ cwd: proj, home });
  try {
    await mgr.toolDefs();
    await assert.rejects(() => mgr.callTool('mcp__dummy__lambat', {}), /timeout/i);
    assert.strictEqual(await mgr.callTool('mcp__dummy__sapa', { nama: 'B' }), 'halo B', 'sesudah timeout server tetap bisa dipanggil');
    await assert.rejects(() => mgr.callTool('mcp__dummy__mati', {}), /mati|keluar|putus/i);
    assert.strictEqual(await mgr.callTool('mcp__dummy__sapa', { nama: 'C' }), 'halo C', 'server di-restart panggilan berikut');
  } finally { await mgr.closeAll(); }
});

test('mcp command tidak ada: status error jujur, toolDefs kosong, tidak throw', async () => {
  const { createMcpManager, formatMcp } = require('../lib/mcp');
  const home = tmp('keya-v029-home-');
  const proj = tmp('keya-v029-proj-');
  writeMcp(home, '.keya/mcp.json', { hantu: { command: 'perintah-yang-tidak-ada-keya', args: [] } });
  const mgr = createMcpManager({ cwd: proj, home });
  try {
    assert.deepStrictEqual(await mgr.toolDefs(), []);
    const st = mgr.status();
    assert.ok(st.some(s => s.name === 'hantu' && s.state === 'error'), JSON.stringify(st));
    assert.match(formatMcp(mgr), /hantu/);
    assert.match(formatMcp(mgr), /error/i);
  } finally { await mgr.closeAll(); }
});

// ---------- MCP: gate izin ----------
test('mcp gate: plan menolak, ask prompt, yolo lolos, non-interaktif menolak', async () => {
  const { checkPermission } = require('../lib/agent');
  const name = 'mcp__dummy__sapa';
  const plan = await checkPermission({ mode: 'plan', interactive: true, ask: async () => 'y' }, name, { nama: 'A' }, '/tmp');
  assert.match(String(plan), /mode plan \(project tidak diubah\)/, 'plan menolak tool MCP: ' + plan);
  let summary = '';
  const askNo = await checkPermission(
    { mode: 'ask', interactive: true, auto: false, ask: async (s) => { summary = s; return 'n'; } },
    name, { nama: 'A' }, '/tmp');
  assert.match(String(askNo), /Ditolak/);
  assert.match(summary, /mcp__dummy__sapa/, 'prompt izin menyebut tool MCP: ' + summary);
  assert.strictEqual(await checkPermission(
    { mode: 'ask', interactive: true, auto: false, ask: async () => 'y' }, name, {}, '/tmp'), true);
  assert.strictEqual(await checkPermission(gateYolo(), name, {}, '/tmp'), true);
  const nonInt = await checkPermission(
    { mode: 'ask', interactive: false, auto: false, ask: async () => 'y' }, name, {}, '/tmp');
  assert.match(String(nonInt), /Ditolak.*--yolo/);
});

test('mcp runTurn: tool terekspos ke model, hasil balik; plan ditolak tanpa memanggil server', async () => {
  const { runTurn } = require('../lib/agent');
  const { createMcpManager } = require('../lib/mcp');
  const home = tmp('keya-v029-home-');
  const proj = tmp('keya-v029-proj-');
  const logFile = path.join(proj, 'dummy.log');
  writeMcp(home, '.keya/mcp.json', { dummy: dummyServer({ env: { MCP_DUMMY_LOG: logFile } }) });
  const requests = [];
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    requests.push(body);
    const last = body.messages[body.messages.length - 1];
    if (last.role === 'tool') return sse(res, [textEv('Selesai: ' + last.content)]);
    return sse(res, [toolEv('mcp__dummy__sapa', { nama: 'Pengguna' })]);
  }));
  const mgr = createMcpManager({ cwd: proj, home });
  try {
    const cfg = { baseURL: base, apiKey: '', model: 'model-utama', provider: 'satu' };
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'sapa' }];
    await runTurn(cfg, messages, { cwd: proj, home, gate: gateYolo(), out: outSink(), mcp: mgr });
    assert.ok(requests[0].tools.some(t => t.function.name === 'mcp__dummy__sapa'), 'tool MCP ditawarkan ke model');
    assert.match(messages.find(m => m.role === 'tool').content, /halo Pengguna/);
    // Mode plan: tool tetap ditawarkan tapi eksekusi ditolak gate, server tidak dipanggil lagi.
    const callsBefore = fs.readFileSync(logFile, 'utf8').split('tools/call').length;
    const messages2 = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'sapa lagi' }];
    await runTurn(cfg, messages2, {
      cwd: proj, home, out: outSink(), mcp: mgr,
      gate: { mode: 'plan', interactive: false, auto: false, ask: async () => 'n' },
    });
    assert.match(messages2.find(m => m.role === 'tool').content, /Ditolak: mode plan/);
    assert.strictEqual(fs.readFileSync(logFile, 'utf8').split('tools/call').length, callsBefore,
      'plan: tools/call tidak sampai ke server');
  } finally { await mgr.closeAll(); srv.close(); }
});

// ---------- MCP: /mcp, /trust, doctor lewat pipa ----------
test('pipa: /mcp belum trust -> /trust mcp/dummy -> /mcp daftar tool; doctor menyebut MCP', () => {
  const home = tmp('keya-v029-home-');
  const proj = tmp('keya-v029-proj-');
  writeConfig(home, 'http://127.0.0.1:9/v1');
  writeMcp(proj, '.keya/mcp.json', { dummy: dummyServer() });
  const r = runPipe(home, proj, '/mcp\n/trust mcp/dummy\n/mcp\n/doctor\n/exit\n');
  assert.match(r.out, /dummy/, r.out);
  assert.match(r.out, /belum dipercaya/, 'status trust tampil: ' + r.out);
  assert.match(r.out, /\/trust mcp\/dummy/, 'petunjuk trust mcp: ' + r.out);
  assert.match(r.out, /mcp__dummy__sapa/, 'sesudah trust daftar tool tampil: ' + r.out);
  assert.match(r.out, /MCP/i, 'doctor memeriksa MCP: ' + r.out);
});

test('doctor: config MCP rusak + belum trust dilaporkan tanpa men-start server', async () => {
  const { runDoctor } = require('../lib/doctor');
  const home = tmp('keya-v029-home-');
  const proj = tmp('keya-v029-proj-');
  const logFile = path.join(proj, 'dummy.log');
  writeConfig(home, 'http://127.0.0.1:9/v1');
  writeMcp(proj, '.keya/mcp.json', { dummy: dummyServer({ env: { MCP_DUMMY_LOG: logFile } }) });
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const r = await runDoctor({ cfg: { provider: 'satu', baseURL: 'http://127.0.0.1:9/v1', apiKey: 'x', model: 'm' }, cwd: proj, home });
    assert.match(r.text, /MCP/, r.text);
    assert.match(r.text, /belum dipercaya.*dummy|dummy.*belum dipercaya/s, r.text);
    assert.ok(!fs.existsSync(logFile), 'doctor tidak men-start server');
  } finally { process.env.HOME = oldHome; }
});

// ---------- Worktree ----------
test('worktree: new/list/rm, duplikat ditolak, branch dipertahankan tanpa --branch', () => {
  const { createWorktree, listWorktrees, removeWorktree } = require('../lib/worktree');
  const { proj, git } = gitRepo();
  const wt = createWorktree({ cwd: proj, name: 'fitur-a' });
  assert.strictEqual(wt.branch, 'keya/fitur-a');
  assert.strictEqual(wt.path, path.join(proj, '.keya', 'worktrees', 'fitur-a'));
  assert.strictEqual(fs.readFileSync(path.join(wt.path, 'a.txt'), 'utf8'), 'awal\n');
  assert.throws(() => createWorktree({ cwd: proj, name: 'fitur-a' }), /sudah ada/);
  const list = listWorktrees({ cwd: proj });
  assert.ok(list.some(w => w.name === 'fitur-a' && w.branch === 'keya/fitur-a' && !w.dirty), JSON.stringify(list));
  const rm = removeWorktree({ cwd: proj, name: 'fitur-a' });
  assert.ok(!fs.existsSync(wt.path), 'worktree terhapus');
  assert.match(git('branch', '--list', 'keya/fitur-a'), /keya\/fitur-a/, 'branch dipertahankan tanpa --branch');
  assert.match(rm.text, /branch.*dipertahankan|dipertahankan.*branch/i);
  // Buat lagi nama sama sesudah rm: branch lama masih ada -> tolak jujur.
  assert.throws(() => createWorktree({ cwd: proj, name: 'fitur-a' }), /branch.*sudah ada|sudah ada.*branch/i);
  git('branch', '-D', 'keya/fitur-a');
  createWorktree({ cwd: proj, name: 'fitur-b' });
  const rm2 = removeWorktree({ cwd: proj, name: 'fitur-b', branch: true });
  assert.strictEqual(git('branch', '--list', 'keya/fitur-b').trim(), '', '--branch menghapus branch');
  assert.match(rm2.text, /branch.*dihapus|dihapus.*branch/i);
});

test('worktree: kotor ditolak tanpa --force, --force menghapus', () => {
  const { createWorktree, removeWorktree, listWorktrees } = require('../lib/worktree');
  const { proj } = gitRepo();
  const wt = createWorktree({ cwd: proj, name: 'kotor' });
  writeFile(wt.path, 'baru.txt', 'belum commit\n');
  assert.ok(listWorktrees({ cwd: proj }).find(w => w.name === 'kotor').dirty, 'status kotor terdeteksi');
  assert.throws(() => removeWorktree({ cwd: proj, name: 'kotor' }), /kotor|belum.*commit|--force/i);
  assert.ok(fs.existsSync(wt.path), 'ditolak = tidak terhapus');
  removeWorktree({ cwd: proj, name: 'kotor', force: true });
  assert.ok(!fs.existsSync(wt.path));
});

test('worktree: nama invalid + bukan repo git ditolak jujur', () => {
  const { createWorktree, listWorktrees, validateWorktreeName } = require('../lib/worktree');
  const { proj } = gitRepo();
  for (const bad of ['../x', 'a b', '', '-x', 'a..b', 'a/b', '.tersembunyi', 'x'.repeat(100)]) {
    assert.throws(() => validateWorktreeName(bad), /nama/i, JSON.stringify(bad));
    assert.throws(() => createWorktree({ cwd: proj, name: bad }), /nama/i, JSON.stringify(bad));
  }
  const bukan = tmp('keya-v029-bukan-git-');
  assert.throws(() => createWorktree({ cwd: bukan, name: 'x' }), /bukan repo git/i);
  assert.throws(() => listWorktrees({ cwd: bukan }), /bukan repo git/i);
});

test('pipa: /worktree new/list/rm + /help memuat /mcp dan /worktree', () => {
  const home = tmp('keya-v029-home-');
  const { proj } = gitRepo();
  writeConfig(home, 'http://127.0.0.1:9/v1');
  const r = runPipe(home, proj, '/help\n/worktree list\n/worktree new coba\n/worktree list\n/worktree rm coba\n/worktree list\n/exit\n');
  assert.match(r.out, /\/mcp/, r.out);
  assert.match(r.out, /\/worktree/, r.out);
  assert.match(r.out, /keya\/coba/, r.out);
  assert.match(r.out, /\.keya\/worktrees\/coba/, r.out);
  assert.ok(!fs.existsSync(path.join(proj, '.keya', 'worktrees', 'coba')), 'rm lewat pipa menghapus');
  const bukan = tmp('keya-v029-bukan-git-');
  const r2 = runPipe(home, bukan, '/worktree list\n/mcp\n/exit\n');
  assert.match(r2.out, /bukan repo git/i, r2.out);
  assert.match(r2.out, /belum ada server MCP|belum ada.*mcp/i, r2.out);
});

// ---------- spawn_agent isolation worktree ----------
test('spawn_agent isolation worktree: anak menulis di worktree, induk utuh, laporan path+branch', async () => {
  const { runTurn } = require('../lib/agent');
  const home = tmp('keya-v029-home-');
  const { proj } = gitRepo();
  writeFile(home, '.keya/agents/penulis.md',
    '---\ndescription: Menulis file\ntools: [write_file, read_file]\n---\nKAMU-PENULIS-UNIK. Tulis file yang diminta.\n');
  const requests = [];
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    requests.push(body);
    const sys = body.messages[0].content;
    const last = body.messages[body.messages.length - 1];
    if (sys.includes('KAMU-PENULIS-UNIK')) {
      if (last.role === 'tool') return sse(res, [textEv('LAPORAN-ANAK: hasil.txt ditulis.')]);
      return sse(res, [toolEv('write_file', { path: 'hasil.txt', content: 'dari anak\n' }, 'c-anak')]);
    }
    if (last.role === 'tool') return sse(res, [textEv('Induk selesai.')]);
    return sse(res, [toolEv('spawn_agent',
      { agent: 'penulis', task: 'Tulis hasil.txt', isolation: 'worktree' }, 'c-induk')]);
  }));
  try {
    const cwdBefore = process.cwd();
    const messages = [{ role: 'system', content: 'sys induk' }, { role: 'user', content: 'delegasikan' }];
    await runTurn(
      { baseURL: base, apiKey: '', model: 'model-utama', provider: 'satu' },
      messages,
      { cwd: proj, home, gate: gateYolo(), out: outSink() });
    const toolMsg = messages.find(m => m.role === 'tool');
    assert.match(toolMsg.content, /LAPORAN-ANAK/);
    const m = toolMsg.content.match(/worktree: (\S+) \(branch (keya\/\S+)\)/);
    assert.ok(m, 'laporan menyebut path + branch worktree: ' + toolMsg.content);
    assert.ok(m[1].startsWith(path.join(proj, '.keya', 'worktrees')), m[1]);
    assert.strictEqual(fs.readFileSync(path.join(m[1], 'hasil.txt'), 'utf8'), 'dari anak\n',
      'tulisan anak mendarat di worktree');
    assert.ok(!fs.existsSync(path.join(proj, 'hasil.txt')), 'folder induk tidak disentuh');
    assert.strictEqual(process.cwd(), cwdBefore, 'cwd proses utama tidak berpindah');
    const childReq = requests.find(r => r.messages[0].content.includes('KAMU-PENULIS-UNIK'));
    assert.match(childReq.messages[0].content, /worktree/i, 'anak tahu dia di worktree');
  } finally { srv.close(); }
});

test('spawn_agent isolation: plan menolak, nilai asing ditolak, tool def memuat isolation', async () => {
  const { spawnSubagent } = require('../lib/agent');
  const { TOOL_DEFS, summarize } = require('../lib/tools');
  const home = tmp('keya-v029-home-');
  const { proj } = gitRepo();
  const cfg = { baseURL: 'http://127.0.0.1:9/v1', apiKey: '', model: 'm', provider: 'satu' };
  await assert.rejects(
    () => spawnSubagent({ cfg, cwd: proj, home, task: 'x', isolation: 'worktree',
      gate: { mode: 'plan', interactive: false, auto: false, ask: async () => 'n' } }),
    /mode plan \(project tidak diubah\)/, 'plan menolak membuat worktree');
  await assert.rejects(
    () => spawnSubagent({ cfg, cwd: proj, home, task: 'x', isolation: 'kotak-pasir', gate: gateYolo() }),
    /isolation/, 'nilai isolation asing ditolak jujur');
  const def = TOOL_DEFS.find(t => t.function.name === 'spawn_agent');
  assert.ok(def.function.parameters.properties.isolation, 'parameter isolation di skema spawn_agent');
  assert.match(summarize('spawn_agent', { task: 't', isolation: 'worktree' }, proj), /worktree/);
});
