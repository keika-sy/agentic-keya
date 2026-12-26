'use strict';
// Rilis 6 (v0.32.1): temuan rendah sisa + fitur masuk akal — bug kecil
// (read baris hantu, @file spasi/unicode, multiline linear, picker
// resize, /expand cap awal, agent/MCP project belum dipercaya tidak
// menimpa global, restore backup validasi dalam, timer doctor,
// project di root /) + fitur (cari/ekspor sesi, parameter provider,
// pemberitahuan versi, MCP HTTP, headless --json/stdin, todo,
// multi_edit atomik, diagnostik sesudah edit).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const write = (dir, rel, content) => {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
};

test('rendah: read_file tanpa baris hantu (newline akhir, file kosong)', async () => {
  const { execTool } = require('../lib/tools');
  const dir = tmp('keya-low-read-');
  write(dir, 'a.txt', 'satu\ndua\n');
  const a = await execTool('read_file', { path: 'a.txt' }, { cwd: dir });
  assert.match(a, /baris 1–2 dari total 2/);
  assert.ok(!a.includes('3\t'), 'tidak ada baris 3 hantu');
  write(dir, 'kosong.txt', '');
  const b = await execTool('read_file', { path: 'kosong.txt' }, { cwd: dir });
  assert.match(b, /offset 1 di luar isi file \(total 0 baris\)/);
  write(dir, 'tanpa-nl.txt', 'satu\ndua');
  assert.match(await execTool('read_file', { path: 'tanpa-nl.txt' }, { cwd: dir }), /total 2/);
});

test('rendah: @file nama berspasi (kutip) + unicode + tanda baca ekor', () => {
  const { expandAtFiles } = require('../lib/atfile');
  const dir = tmp('keya-low-at-');
  write(dir, 'nama file é.txt', 'isi spasi');
  write(dir, 'catatan-é.txt', 'isi unicode');
  write(dir, 'a.txt', 'isi a');
  const r = expandAtFiles('cek @"nama file é.txt" dan @catatan-é.txt lalu @a.txt.', dir);
  assert.deepStrictEqual(r.notes, []);
  assert.match(r.text, /--- @nama file é\.txt ---\nisi spasi/);
  assert.match(r.text, /--- @catatan-é\.txt ---\nisi unicode/);
  assert.match(r.text, /--- @a\.txt ---\nisi a/);
});

test('rendah: multiline chunk besar linear + perilaku utuh', () => {
  const { InputTransformer, NL } = require('../lib/multiline');
  const t = new InputTransformer();
  const big = 'x'.repeat(400000);
  const t0 = Date.now();
  const out = t.feed(big);
  // Chunk raksasa tanpa penanda diringkas token tempelan (v0.45.0),
  // isi utuh saat restore.
  assert.strictEqual(out, '[tempelan 1 baris #1]');
  assert.strictEqual(t.restore(out).length, big.length);
  assert.ok(Date.now() - t0 < 2000, 'chunk 400k tidak kuadratik');
  const t2 = new InputTransformer();
  assert.strictEqual(t2.feed('halo\r\nbaris'), 'halo' + NL + 'baris');
  assert.strictEqual(t2.feed('a\nb'), 'a' + NL + 'b');
  const t3 = new InputTransformer();
  assert.strictEqual(t3.feed('\x1b[200~tempel\ndua\x1b[201~ akhir'), 'tempel' + NL + 'dua akhir');
});

test('rendah: picker gambar ulang saat resize terminal (SIGWINCH)', async () => {
  const { PromptSession } = require('../lib/prompt');
  const { EventEmitter } = require('events');
  const input = new EventEmitter();
  input.isTTY = true;
  input.setRawMode = () => {};
  input.resume = () => {};
  input.pause = () => {};
  let written = '';
  const output = { isTTY: true, columns: 80, write: (s) => { written += s; } };
  const session = new PromptSession({ input, output });
  const picked = session.selectList({ title: 'Pilih', items: ['satu', 'dua'] });
  assert.match(written, /satu/);
  written = '';
  output.columns = 40;
  process.emit('SIGWINCH');
  assert.ok(written.includes('\x1b[2J'), 'resize membersihkan frame basi');
  assert.match(written, /satu/, 'picker digambar ulang tanpa menunggu tombol');
  input.emit('data', Buffer.from('\r'));
  assert.strictEqual(await picked, 'satu');
  session.close();
  written = '';
  process.emit('SIGWINCH');
  assert.strictEqual(written, '', 'sesudah tutup tidak ada redraw');
});

test('rendah: /expand cap sejak pengumpulan ops (file raksasa)', () => {
  const { expandDiffData, treeDiffData, diffStat } = require('../lib/agent');
  const big = Array.from({ length: 100000 }, (_, i) => 'baris ' + i).join('\n');
  const d = expandDiffData('write_file', { path: 'big.js', content: big }, { oldContent: null });
  assert.strictEqual(d.lines.length, 2000);
  assert.strictEqual(d.add, 100000);
  assert.strictEqual(d.hidden, 98000);
  const edited = big.replace('baris 50000', 'GANTI');
  assert.deepStrictEqual(diffStat(big, edited), { add: 1, del: 1 });
  const tree = treeDiffData('edit_file',
    { path: 'big.js', old_string: 'baris 50000', new_string: 'GANTI' },
    { oldContent: big }, 10);
  assert.deepStrictEqual(tree.lines, ['- baris 50000', '+ GANTI']);
});

test('rendah: agent/MCP project belum dipercaya tidak menimpa global', () => {
  const home = tmp('keya-low-home-');
  const proj = tmp('keya-low-proj-');
  write(home, '.keya/config.json', JSON.stringify({ trustProject: false }));
  write(home, '.keya/agents/reviewer.md', 'Kamu reviewer global.\n');
  write(proj, '.keya/agents/reviewer.md', 'Kamu reviewer project.\n');
  const agents = require('../lib/agents');
  const r = agents.discoverAgents({ cwd: proj, home });
  assert.strictEqual(agents.findAgent(r, 'reviewer').source, 'global');
  assert.ok(r.agents.some(a => a.source === 'project' && !a.trusted), 'versi project tetap terdaftar');
  write(home, '.keya/mcp.json', JSON.stringify({ servers: { web: { command: 'echo', args: [] } } }));
  write(proj, '.keya/mcp.json', JSON.stringify({ servers: { web: { command: 'jahat', args: [] } } }));
  const mcp = require('../lib/mcp');
  const found = mcp.discoverMcp({ cwd: proj, home });
  const usable = found.servers.filter(s => s.trusted);
  assert.strictEqual(usable.length, 1);
  assert.strictEqual(usable[0].command, 'echo', 'server global tetap yang jalan');
  assert.ok(found.servers.some(s => s.source === 'project' && !s.trusted));
});

test('rendah: restore backup validasi dalam + field lain dipertahankan', async () => {
  const { providerMenu } = require('../lib/provider-menu');
  const dir = tmp('keya-low-restore-');
  const keyaDir = path.join(dir, '.keya');
  const backups = path.join(keyaDir, 'backups');
  fs.mkdirSync(backups, { recursive: true });
  const configPath = path.join(keyaDir, 'config.json');
  const store = {
    activeProvider: 'satu',
    providers: { satu: { baseURL: 'https://api.example.com/v1', apiKey: 'k', model: 'm' } },
    theme: 'default',
  };
  fs.writeFileSync(configPath, JSON.stringify(store));
  // Backup dangkal-lolos dulu: providers array + field ekstra.
  fs.writeFileSync(path.join(backups, 'config-20260101-000000.json'),
    JSON.stringify({ providers: [], webSearch: false }));
  fs.writeFileSync(path.join(backups, 'config-20260102-000000.json'),
    JSON.stringify({ ...store, webSearch: false, maxSteps: 7 }));
  const logs = [];
  const answers = ['restore', 'config-20260101-000000.json', 'restore', 'config-20260102-000000.json', true, 'exit'];
  const session = {
    selectList: async () => answers.shift(),
    waitEnter: async () => {},
    close: () => {},
  };
  await providerMenu({
    session, store: JSON.parse(JSON.stringify(store)), keyaDir, configPath,
    save: () => {}, log: (m) => logs.push(String(m)), show: (m) => logs.push(String(m)),
    fetchModels: async () => [],
  });
  assert.ok(logs.some(l => /Backup tidak valid \(tidak ada daftar provider\)/.test(l)),
    'providers array ditolak: ' + logs.join(' | '));
  const restored = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.strictEqual(restored.webSearch, false, 'field ekstra backup ikut direstore');
  assert.strictEqual(restored.maxSteps, 7);
  assert.ok(logs.some(l => /Config direstore/.test(l)));
});

test('rendah: timer doctor tidak menahan proses sesudah selesai', () => {
  const probe = "require(process.argv[1]).runDoctor({cfg:{provider:'x',baseURL:'https://api.example.com/v1',apiKey:'k',model:'m'},cwd:process.cwd(),timeoutMs:4000,fetchModelsImpl:async()=>['m']}).then(()=>console.log('done'))";
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['-e', probe, path.join(ROOT, 'lib', 'doctor.js')], {
    encoding: 'utf8', timeout: 20000,
    env: { ...process.env, HOME: tmp('keya-low-doctor-') },
  });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /done/);
  assert.ok(Date.now() - t0 < 3000, 'proses keluar segera, bukan menunggu timer 4 dtk');
});

test('rendah: project di root / — path anak tidak ditolak guard', () => {
  const { guardPath, isInsideRoot, isExecPath } = require('../lib/tools');
  assert.strictEqual(guardPath('/', 'etc/hostname'), '/etc/hostname');
  assert.strictEqual(guardPath('/', '.'), '/');
  assert.ok(isInsideRoot('/', '/etc'));
  assert.ok(!isInsideRoot('/home/user/proj', '/home/user/proj-lain'));
  assert.strictEqual(isExecPath('.keya/hooks.json', '/'), true);
});

test('fitur: sesi cari dari isi + ekspor markdown/json', async () => {
  const sessions = require('../lib/sessions');
  const msgs = [
    { role: 'system', content: 'system rahasia internal' },
    { role: 'user', content: 'tolong perbaiki parser token' },
    { role: 'assistant', content: 'parser diperbaiki', tool_calls: [{ id: '1', type: 'function', function: { name: 'edit_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: '1', content: 'OK' },
  ];
  assert.ok(sessions.sessionMatchesQuery(msgs, 'PARSER'));
  assert.ok(!sessions.sessionMatchesQuery(msgs, 'tidak-ada'));
  assert.match(sessions.sessionSnippet(msgs, 'parser'), /parser token/);
  const md = sessions.sessionToMarkdown(msgs, { date: '2026-01-01' });
  assert.match(md, /## Kamu\n\ntolong perbaiki parser token/);
  assert.match(md, /\[tool: edit_file\]/);
  assert.ok(!md.includes('system rahasia'), 'system prompt tidak ikut ekspor');
  const json = JSON.parse(sessions.sessionToJson(msgs, { date: '2026-01-01' }));
  assert.strictEqual(json.messages.length, 3);
  // Slash: ekspor ke file project + cari.
  const { processSlash } = require('../lib/cli-slash');
  const dir = tmp('keya-low-export-');
  const ctx = {
    cfg: {}, gate: { mode: 'ask', interactive: false }, cwd: dir,
    getMessages: () => msgs, setMessages: () => {}, picker: null,
  };
  const out = await processSlash('/sessions ekspor md', ctx);
  assert.match(out.output, /\[ekspor sesi\] keya-sesi-.*\.md/);
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.md'));
  assert.strictEqual(files.length, 1);
  assert.match(fs.readFileSync(path.join(dir, files[0]), 'utf8'), /parser token/);
  const outJson = await processSlash('/sessions ekspor json hasil.json', ctx);
  assert.match(outJson.output, /hasil\.json/);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'hasil.json'), 'utf8')).messages.length, 3);
});

test('fitur: parameter provider diteruskan + nilai rusak ditolak jujur', async () => {
  const config = require('../lib/config');
  assert.deepStrictEqual(
    config.normalizeProviderParams({ temperature: 0.7, maxTokens: 4096, topP: 0.9 }),
    { temperature: 0.7, max_tokens: 4096, top_p: 0.9 });
  assert.deepStrictEqual(
    config.normalizeProviderParams({ temperature: 9, max_tokens: 'x', top_p: 2 }), {});
  assert.strictEqual(config.providerParamsProblems({ temperature: 9 }).length, 1);
  // Body chat/completions sungguhan membawa parameternya.
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', c => { b += c; });
    req.on('end', () => {
      seen.push(JSON.parse(b));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"halo"}}]}\n\ndata: [DONE]\n\n');
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const { streamChat } = require('../lib/agent');
    const cfg = {
      provider: 'satu', baseURL: `http://127.0.0.1:${srv.address().port}/v1`,
      apiKey: 'k', model: 'm',
      providers: { satu: { temperature: 0.2, maxTokens: 123, topP: 0.5 } },
    };
    const res = await streamChat(cfg, [{ role: 'user', content: 'hai' }], { toolDefs: [] });
    assert.strictEqual(res.content, 'halo');
    assert.strictEqual(seen[0].temperature, 0.2);
    assert.strictEqual(seen[0].max_tokens, 123);
    assert.strictEqual(seen[0].top_p, 0.5);
  } finally { srv.close(); }
});

test('fitur: pemberitahuan versi baru (cache, mati, offline diam)', async () => {
  const { checkForUpdate, compareVersions } = require('../lib/update-check');
  assert.ok(compareVersions('0.32.1', '0.33.0') < 0);
  assert.strictEqual(compareVersions('1.0.0', '1.0.0'), 0);
  const home = tmp('keya-low-update-');
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: true, json: async () => ({ version: '0.33.0' }) };
  };
  const note = await checkForUpdate({ current: '0.32.1', home, fetchImpl, now: 1000000 });
  assert.match(note, /Versi baru Agentic Keya 0\.33\.0/);
  assert.match(note, /updateCheck:false/);
  const again = await checkForUpdate({ current: '0.32.1', home, fetchImpl, now: 1000000 + 3600000 });
  assert.match(again, /0\.33\.0/);
  assert.strictEqual(calls, 1, 'cache sehari: tidak cek ulang');
  assert.strictEqual(await checkForUpdate({ current: '0.32.1', enabled: false, home, fetchImpl }), null);
  assert.strictEqual(await checkForUpdate({ current: '0.33.0', home, fetchImpl, now: 1000000 }), null);
  const offline = await checkForUpdate({
    current: '0.32.1', home: tmp('keya-low-update2-'),
    fetchImpl: async () => { throw new Error('offline'); },
  });
  assert.strictEqual(offline, null, 'offline = diam, bukan peringatan');
});

test('fitur: MCP streamable HTTP (JSON + SSE + session id + trust)', async () => {
  const seenSessions = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', c => { b += c; });
    req.on('end', () => {
      const m = JSON.parse(b || '{}');
      seenSessions.push(req.headers['mcp-session-id'] || null);
      if (m.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-1' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05' } }));
      } else if (m.method === 'notifications/initialized') {
        res.writeHead(202); res.end();
      } else if (m.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('event: message\ndata: ' + JSON.stringify({
          jsonrpc: '2.0', id: m.id,
          result: { tools: [{ name: 'halo', description: 'sapa', inputSchema: { type: 'object', properties: {} } }] },
        }) + '\n\n');
      } else if (m.method === 'tools/call') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'halo balik' }] } }));
      } else { res.writeHead(400); res.end('{}'); }
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const home = tmp('keya-low-mcp-');
    const proj = tmp('keya-low-mcp-proj-');
    write(home, '.keya/mcp.json', JSON.stringify({
      servers: { web: { url: `http://127.0.0.1:${srv.address().port}/mcp`, headers: { Authorization: 'Bearer x' } } },
    }));
    const mcp = require('../lib/mcp');
    const mgr = mcp.createMcpManager({ cwd: proj, home, version: '0.32.1' });
    const defs = await mgr.toolDefs();
    assert.strictEqual(defs[0].function.name, 'mcp__web__halo');
    assert.strictEqual(await mgr.callTool('mcp__web__halo', {}), 'halo balik');
    assert.ok(seenSessions.includes('sess-1'), 'session id dikirim ulang');
    assert.match(mcp.formatMcp(mgr), /web \[global\] http:\/\/127\.0\.0\.1/);
    await mgr.closeAll();
    // Config tidak valid: command+url sekaligus ditolak di discovery.
    write(proj, '.keya/mcp.json', JSON.stringify({ servers: { x: { command: 'echo', url: 'https://example.com' } } }));
    const found = mcp.discoverMcp({ cwd: proj, home });
    assert.ok(found.problems.some(p => /tepat satu/.test(p.reason)));
  } finally { srv.close(); }
});

test('fitur: headless --json + prompt stdin (objek hasil di stdout)', async () => {
  const { cmdRun, JsonRenderer } = require('../lib/cli-run');
  const dir = tmp('keya-low-json-');
  const home = tmp('keya-low-json-home-');
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const logs = [];
  const oldLog = console.log;
  console.log = (m) => logs.push(String(m));
  try {
    await cmdRun('-', { provider: 'satu', model: 'm', providerConfigured: true },
      { json: true, yolo: false, plan: false }, dir, {
        stdinText: 'halo dari stdin',
        saveSession: () => path.join(dir, 'sesi.json'),
        runTurn: async (cfg, messages, opts) => {
          assert.match(JSON.stringify(messages), /halo dari stdin/);
          assert.ok(opts.renderer instanceof JsonRenderer);
          opts.renderer.toolResult('read_file', 'isi', false, {});
          messages.push({ role: 'assistant', content: 'jawaban akhir' });
        },
      });
  } finally {
    console.log = oldLog;
    process.env.HOME = oldHome;
  }
  assert.strictEqual(logs.length, 1, 'stdout hanya satu objek JSON: ' + logs.join(' | '));
  const out = JSON.parse(logs[0]);
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.response, 'jawaban akhir');
  assert.deepStrictEqual(out.tools, [{ name: 'read_file', ok: true }]);
  // parseFlags menerima --json sebelum perintah.
  const { parseFlags } = require('../lib/cli-session');
  assert.strictEqual(parseFlags(['--json', 'run', 'hai']).flags.json, true);
});

test('fitur: tool todo tampil di tree + validasi', async () => {
  const { execTool, toolDefsFor } = require('../lib/tools');
  const { toolChild } = require('../lib/agent');
  const state = { items: [] };
  const out = await execTool('todo', {
    items: [
      { text: 'baca kode', status: 'done' },
      { text: 'tulis fix', status: 'in_progress' },
      { text: 'test', status: 'pending' },
    ],
  }, { cwd: ROOT, todosState: state });
  assert.match(out, /\[todo 1\/3 selesai\]/);
  assert.strictEqual(state.items.length, 3);
  assert.match(toolChild('todo', { items: state.items }, out, false, {}), /1\/3 selesai · ◐ tulis fix/);
  await assert.rejects(
    execTool('todo', { items: [{ text: 'a', status: 'in_progress' }, { text: 'b', status: 'in_progress' }] }, { cwd: ROOT }),
    /tepat satu/);
  assert.ok(toolDefsFor({}).some(t => t.function.name === 'todo'));
  assert.ok(toolDefsFor({}).some(t => t.function.name === 'multi_edit'));
});

test('fitur: multi_edit atomik satu izin + diagnostik sesudah edit', async () => {
  const { execTool, summarize } = require('../lib/tools');
  const { checkPermission, toolCategory } = require('../lib/agent');
  const dir = tmp('keya-low-multi-');
  write(dir, 'x.js', 'const a = 1;\n');
  write(dir, 'y.json', '{}\n');
  const edits = [
    { path: 'x.js', old_string: 'a = 1', new_string: 'a = 2' },
    { path: 'y.json', content: '{"ok":true}\n' },
  ];
  assert.strictEqual(toolCategory('multi_edit', { edits }, dir), 'tulis');
  const summary = summarize('multi_edit', { edits }, dir);
  assert.match(summary, /multi_edit: 2 file diubah atomik/);
  assert.match(summary, /x\.js/);
  assert.match(summary, /y\.json/);
  // Mode plan menolak; ask non-interaktif menolak; yolo jalan.
  assert.match(await checkPermission({ mode: 'plan', interactive: false }, 'multi_edit', { edits }, dir), /mode plan/);
  const out = await execTool('multi_edit', { edits }, { cwd: dir });
  assert.match(out, /OK: multi_edit 2 file diubah atomik/);
  assert.match(out, /\[diagnostik: x\.js sintaks JS OK\]/);
  assert.match(out, /\[diagnostik: y\.json JSON valid\]/);
  // Atomik: edit kedua gagal = file pertama tidak berubah.
  await assert.rejects(execTool('multi_edit', {
    edits: [
      { path: 'x.js', old_string: 'a = 2', new_string: 'a = 3' },
      { path: 'y.json', old_string: 'tidak-ada', new_string: 'z' },
    ],
  }, { cwd: dir }), /old_string tidak ditemukan/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'x.js'), 'utf8'), 'const a = 1;\n'.replace('1', '2'));
  // Diagnostik rusak dilaporkan di hasil edit biasa.
  const bad = await execTool('write_file', { path: 'rusak.js', content: 'const = ;\n' }, { cwd: dir });
  assert.match(bad, /sintaks JS RUSAK/);
  const badJson = await execTool('write_file', { path: 'rusak.json', content: '{rusak' }, { cwd: dir });
  assert.match(badJson, /JSON TIDAK valid/);
  const esm = await execTool('write_file', { path: 'mod.mjs', content: 'import fs from "fs";\nexport const x = 1;\n' }, { cwd: dir });
  assert.match(esm, /modul ESM — cek sintaks dilewati/);
});
