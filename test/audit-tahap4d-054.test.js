'use strict';
// Regresi audit tahap 4d v0.54.0 (temuan SEDANG 37-41,
// performa/konteks): pruning riwayat kirim + peringatan token
// tempelan/@file + gzip opt-in, /context jujur (MCP active, swarm,
// kategori terpisah, penanda gambar), cache discovery tervalidasi
// stat, cache walk/isi grep, render tempelan ringkas + cap byte
// riwayat input.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const { pruneForRequest, largeInputWarning } = require('../lib/request-history');

// ---------- 37: pruning riwayat kirim ----------
test('37: hasil tool/tempelan lama dipruning di salinan kirim, session utuh, ekor+user terakhir utuh', () => {
  const skill = 'K'.repeat(256 * 1024);
  const paste = 'P'.repeat(1024 * 1024);
  const messages = [
    { role: 'system', content: 'S'.repeat(50000) },
    { role: 'user', content: paste },
    { role: 'assistant', content: null, tool_calls: [{ id: '1', type: 'function', function: { name: 'load_skill', arguments: '{"name":"x"}' } }] },
    { role: 'tool', tool_call_id: '1', content: skill },
    { role: 'user', content: 'lanjut' },
  ];
  const { messages: sent, pruned, savedChars } = pruneForRequest(messages);
  assert.ok(pruned >= 2 && savedChars > 1200000, `pruned=${pruned} saved=${savedChars}`);
  assert.strictEqual(sent[0].content.length, 50000, 'system tidak dipruning');
  assert.ok(sent[1].content.length < 6000 && /dipruning di riwayat kirim/.test(sent[1].content));
  assert.ok(sent[3].content.length < 3000 && /load_skill force:true/.test(sent[3].content),
    'penanda jujur + cara ambil lagi: ' + sent[3].content.slice(0, 200));
  assert.strictEqual(sent[4].content, 'lanjut');
  // Riwayat session asal TIDAK dimutasi (isi penuh tetap di file session).
  assert.strictEqual(messages[1].content.length, 1024 * 1024);
  assert.strictEqual(messages[3].content.length, 256 * 1024);
  const before = Buffer.byteLength(JSON.stringify(messages));
  const after = Buffer.byteLength(JSON.stringify(sent));
  assert.ok(after < before / 20, `body ${before} -> ${after}`);

  // Batch tool di ekor (baru done, belum dibaca model) utuh:
  // load_skill yang baru dimuat tidak boleh langsung jadi cuplikan.
  const fresh = pruneForRequest(messages.slice(0, 4));
  assert.strictEqual(fresh.messages[3].content.length, 256 * 1024);
  // User terakhir besar utuh (tugas berjalan).
  const lastBig = pruneForRequest([
    { role: 'user', content: 'a' }, { role: 'assistant', content: 'b' },
    { role: 'user', content: paste },
  ]);
  assert.strictEqual(lastBig.messages[2].content.length, 1024 * 1024);
  // Argumen tool_call lama raksasa dipangkas, JSON tetap valid.
  const args = pruneForRequest([
    { role: 'user', content: 'tulis' },
    { role: 'assistant', content: null, tool_calls: [{ id: '9', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'a.txt', content: 'W'.repeat(100000) }) } }] },
    { role: 'tool', tool_call_id: '9', content: 'OK' },
    { role: 'user', content: 'lanjut' },
  ]);
  const parsed = JSON.parse(args.messages[1].tool_calls[0].function.arguments);
  assert.strictEqual(parsed.path, 'a.txt');
  assert.ok(parsed.content.length < 3000 && /dipotong di riwayat kirim/.test(parsed.content));
});

test('37: runTurn mengirim riwayat terpruning ke provider (mock), riwayat session tetap utuh', async () => {
  const bodies = [];
  const srv = http.createServer((req, res) => {
    let data = '';
    req.on('data', c => { data += c; });
    req.on('end', () => {
      bodies.push(data);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"siap"}}]}\n\ndata: [DONE]\n\n');
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const { runTurn } = require('../lib/agent');
    const cwd = tmp('keya-4d-proj-');
    const messages = [
      { role: 'system', content: 'sistem' },
      { role: 'user', content: 'P'.repeat(200000) },
      { role: 'assistant', content: 'oke' },
      { role: 'user', content: 'lanjut' },
    ];
    const cfg = { baseURL: `http://127.0.0.1:${srv.address().port}/v1`, apiKey: 'x', model: 'model-x', provider: 'satu' };
    const gate = { mode: 'ask', interactive: false, ask: async () => 'n' };
    const out = { write() {}, isTTY: false };
    await runTurn(cfg, messages, { cwd, gate, out, home: tmp('keya-4d-home-') });
    assert.strictEqual(bodies.length, 1);
    assert.ok(bodies[0].length < 30000, 'body terkirim kecil: ' + bodies[0].length);
    assert.match(bodies[0], /dipruning di riwayat kirim/);
    assert.strictEqual(messages[1].content.length, 200000, 'session utuh');
  } finally { srv.close(); }
});

test('37: peringatan token tempelan/@file besar; kecil diam', () => {
  assert.strictEqual(largeInputWarning(1000, 'tempelan'), null);
  const w = largeInputWarning(128 * 1024, 'isi @file');
  assert.match(w, /128,0 KB \(~32\.768 tokens\)/);
  assert.match(w, /dipruning/);
  const { expandAtFiles } = require('../lib/atfile');
  const cwd = tmp('keya-4d-at-');
  fs.writeFileSync(path.join(cwd, 'besar.txt'), 'x'.repeat(30000));
  fs.writeFileSync(path.join(cwd, 'kecil.txt'), 'halo');
  const big = expandAtFiles('cek @besar.txt', cwd);
  assert.ok(big.notes.some(n => /tokens\) masuk konteks/.test(n)), JSON.stringify(big.notes));
  assert.ok(big.stats.estimatedTokens >= 7500);
  const small = expandAtFiles('cek @kecil.txt', cwd);
  assert.ok(!small.notes.some(n => /tokens/.test(n)));
});

test('37: gzip body hanya opt-in per provider + body besar, terverifikasi mock gunzip', async () => {
  const { encodeRequestBody } = require('../lib/agent-transport');
  const { gzipRequestFor } = require('../lib/config');
  const big = JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(50000) }] });
  const off = encodeRequestBody({ provider: 'satu', providers: { satu: {} } }, big);
  assert.strictEqual(typeof off.body, 'string', 'bawaan mati: body polos');
  const on = encodeRequestBody({ provider: 'satu', providers: { satu: { gzipRequest: true } } }, big);
  assert.ok(Buffer.isBuffer(on.body) && on.headers['Content-Encoding'] === 'gzip');
  assert.strictEqual(zlib.gunzipSync(on.body).toString('utf8'), big);
  assert.ok(on.body.length < big.length / 5, 'kompresi nyata');
  const small = encodeRequestBody({ gzipRequest: true }, '{"a":1}');
  assert.strictEqual(typeof small.body, 'string', 'body kecil tidak dikompresi');
  assert.strictEqual(gzipRequestFor({ provider: 'satu', providers: { satu: { gzipRequest: false } }, gzipRequest: true }), false,
    'pilihan per provider menang atas snapshot cfg');

  // Mock server menerima Content-Encoding gzip + body terkompresi.
  let seen = null;
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      seen = { enc: req.headers['content-encoding'], raw: Buffer.concat(chunks) };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const { streamChat } = require('../lib/agent-transport');
    const cfg = { baseURL: `http://127.0.0.1:${srv.address().port}/v1`, apiKey: 'x', model: 'm', provider: 'satu', providers: { satu: { gzipRequest: true } } };
    const res = await streamChat(cfg, [{ role: 'user', content: 'y'.repeat(40000) }], { toolDefs: [] });
    assert.strictEqual(res.content, 'ok');
    assert.strictEqual(seen.enc, 'gzip');
    assert.match(zlib.gunzipSync(seen.raw).toString('utf8'), /yyyy/);
  } finally { srv.close(); }
});

test('37: compatFetch meminta + mendekompresi respons gzip (Node lama)', async () => {
  const srv = http.createServer((req, res) => {
    assert.match(String(req.headers['accept-encoding'] || ''), /gzip/);
    const body = zlib.gzipSync('halo gzip');
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' });
    res.end(body);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const { compatFetch } = require('../lib/compat');
    const res = await compatFetch(`http://127.0.0.1:${srv.address().port}/`);
    assert.strictEqual(await res.text(), 'halo gzip');
  } finally { srv.close(); }
});

// ---------- 38: /context jujur ----------
test('38: /context menghitung MCP active + swarm, kategori terpisah, penanda gambar cocok', () => {
  const { analyzeContext, formatContext, countImageMarkers } = require('../lib/context');
  assert.strictEqual(countImageMarkers('[gambar terlampir: 2 gambar — sudah dikirim]'), 2);
  assert.strictEqual(countImageMarkers('[gambar: a.png · 10,0 KB]'), 1);
  const parts = {
    rules: 'RULES-' + 'r'.repeat(400), skills: 'SKILLS-' + 's'.repeat(400),
    agents: 'AGENTS-' + 'a'.repeat(400), instructions: 'INSTR-' + 'i'.repeat(400),
    extra: 'TODO-' + 't'.repeat(400),
  };
  const messages = [
    { role: 'system', content: 'INTI-' + 'x'.repeat(400) + '\n' + Object.values(parts).join('\n') },
    { role: 'user', content: 'u'.repeat(400) + '\n[gambar terlampir: 2 gambar — sudah dikirim ke model, tidak tersimpan di riwayat]' },
    { role: 'assistant', content: 'a'.repeat(400), tool_calls: [{ id: '1', type: 'function', function: { name: 'read_file', arguments: '{"path":"' + 'p'.repeat(400) + '"}' } }] },
    { role: 'tool', tool_call_id: '1', content: 't'.repeat(400) + '\n\n[rule: js (project) — berlaku untuk a.js]\n' + 'r'.repeat(400) },
    { role: 'user', content: 'lanjut' },
  ];
  const a = analyzeContext({
    messages, systemParts: parts,
    toolDefs: [{ type: 'function', function: { name: 'read_file', description: 'd'.repeat(400) } }],
    mcpToolDefs: [{ type: 'function', function: { name: 'mcp__srv__tool', description: 'm'.repeat(800) } }],
    swarmText: 'SWARM-' + 'w'.repeat(800),
  });
  const cat = Object.fromEntries(a.categories.map(c => [c.key, c.tokens]));
  for (const k of ['system', 'rules', 'skills', 'agents', 'instructions', 'extra', 'swarm', 'history', 'toolArgs', 'tools', 'toolSchema', 'mcpToolSchema']) {
    assert.ok(cat[k] > 0, k + ' terhitung: ' + JSON.stringify(cat));
  }
  assert.strictEqual(a.images.markers, 2);
  const txt = formatContext(a, {});
  assert.match(txt, /skema tool MCP active \(1\)/);
  assert.match(txt, /instruksi swarm \(per request\)/);
  assert.match(txt, /indeks agent/);
  assert.match(txt, /instruksi project/);
  assert.match(txt, /argumen tool_call/);
  assert.match(txt, /2 gambar terkirim sebelumnya/);
  assert.ok(!/perkiraan bawah/.test(txt), 'semua terhitung, bukan perkiraan bawah: ' + txt);

  // Total mencerminkan pruning kirim + hematnya disebut jujur.
  const big = analyzeContext({
    messages: [
      { role: 'user', content: 'P'.repeat(200000) },
      { role: 'assistant', content: 'oke' },
      { role: 'user', content: 'lanjut' },
    ],
    toolDefs: [], mcpToolDefs: [],
  });
  assert.ok(big.total < 5000, 'total sesudah pruning: ' + big.total);
  assert.ok(big.pruned.count >= 1 && big.pruned.savedTokens > 40000);
  assert.match(formatContext(big, {}), /dipruning jadi cuplikan di riwayat kirim — hemat ~/);
});

// ---------- 39: cache discovery ----------
test('39: cache discovery — perubahan file/trust/config tetap terdeteksi tanpa restart', () => {
  const home = tmp('keya-4d-home2-');
  const proj = tmp('keya-4d-proj2-');
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.mkdirSync(path.join(proj, '.keya', 'rules'), { recursive: true });
  fs.mkdirSync(path.join(proj, '.keya', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({ trustProject: false, providers: {} }));
  const ruleFile = path.join(proj, '.keya', 'rules', 'gaya.md');
  fs.writeFileSync(ruleFile, '---\ndescription: gaya\n---\nISI-PERTAMA');
  fs.writeFileSync(path.join(proj, '.keya', 'agents', 'peninjau.md'), '---\ndescription: peninjau\n---\nKAMU-PENINJAU');
  fs.writeFileSync(path.join(proj, '.keya', 'hooks.json'),
    JSON.stringify({ hooks: { Stop: [{ command: 'echo satu' }] } }));
  fs.writeFileSync(path.join(proj, '.keya', 'mcp.json'),
    JSON.stringify({ servers: { srv: { command: 'echo', args: ['satu'] } } }));
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), 'INSTRUK-SI-SATU');

  const rules = require('../lib/rules');
  const agents = require('../lib/agents');
  const hooks = require('../lib/hooks');
  const mcp = require('../lib/mcp');
  const trust = require('../lib/trust');

  let r = rules.discoverRules({ cwd: proj, home });
  assert.strictEqual(r.rules[0].body, 'ISI-PERTAMA');
  assert.strictEqual(r.rules[0].trusted, false, 'mode ketat: untrusted');
  r = rules.discoverRules({ cwd: proj, home }); // jalur cache
  assert.strictEqual(r.rules[0].body, 'ISI-PERTAMA');

  // Isi berubah (ukuran sama persis) tetap terdeteksi.
  fs.writeFileSync(ruleFile, '---\ndescription: gaya\n---\nISI-KEDUA!!');
  r = rules.discoverRules({ cwd: proj, home });
  assert.strictEqual(r.rules[0].body, 'ISI-KEDUA!!');

  // Trust dicatat -> langsung active; dimatikan -> langsung mati.
  trust.recordTrust(ruleFile, r.rules[0].hash, { home });
  assert.strictEqual(rules.discoverRules({ cwd: proj, home }).rules[0].trusted, true);
  trust.recordUntrust(ruleFile, { home });
  assert.strictEqual(rules.discoverRules({ cwd: proj, home }).rules[0].trusted, false);

  // Config ketat -> bawaan: agent project langsung terpercaya.
  assert.strictEqual(agents.discoverAgents({ cwd: proj, home }).agents[0].trusted, false);
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({ providers: {} }));
  assert.strictEqual(agents.discoverAgents({ cwd: proj, home }).agents[0].trusted, true);

  // hooks/mcp config berubah terdeteksi.
  assert.strictEqual(hooks.discoverHooks({ cwd: proj, home }).hooks[0].command, 'echo satu');
  fs.writeFileSync(path.join(proj, '.keya', 'hooks.json'),
    JSON.stringify({ hooks: { Stop: [{ command: 'echo dua' }] } }));
  assert.strictEqual(hooks.discoverHooks({ cwd: proj, home }).hooks[0].command, 'echo dua');
  assert.deepStrictEqual(mcp.discoverMcp({ cwd: proj, home }).servers[0].args, ['satu']);
  fs.writeFileSync(path.join(proj, '.keya', 'mcp.json'),
    JSON.stringify({ servers: { srv: { command: 'echo', args: ['dua'] } } }));
  assert.deepStrictEqual(mcp.discoverMcp({ cwd: proj, home }).servers[0].args, ['dua']);

  // Instruksi project berubah terdeteksi.
  assert.match(trust.projectInstructionsText(proj, { home }), /INSTRUK-SI-SATU/);
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), 'INSTRUK-SI-DUA');
  assert.match(trust.projectInstructionsText(proj, { home }), /INSTRUK-SI-DUA/);
});

// ---------- 40: cache walk/grep ----------
test('40: grep/glob cache — hasil identik, perubahan isi/file/.gitignore terdeteksi', async () => {
  const { execTool } = require('../lib/tools');
  const cwd = tmp('keya-4d-repo-');
  fs.mkdirSync(path.join(cwd, 'src'));
  fs.writeFileSync(path.join(cwd, 'src', 'a.js'), 'const alpha = 1;\n');
  fs.writeFileSync(path.join(cwd, 'src', 'b.js'), 'const beta = 2;\n');
  fs.writeFileSync(path.join(cwd, '.env'), 'RAHASIA=alpha\n');

  const g1 = await execTool('grep_search', { pattern: 'alpha' }, { cwd });
  assert.match(g1, /src\/a\.js:1/);
  assert.match(g1, /1 file rahasia dilewati/);
  const g2 = await execTool('grep_search', { pattern: 'alpha' }, { cwd });
  assert.strictEqual(g2, g1, 'grep berulang identik (cache)');

  // Isi berubah: hasil baru langsung terlihat.
  fs.writeFileSync(path.join(cwd, 'src', 'b.js'), 'const alphaBaru = 3;\n');
  const g3 = await execTool('grep_search', { pattern: 'alphaBaru' }, { cwd });
  assert.match(g3, /src\/b\.js:1/);

  // File baru + terdelete terdeteksi glob.
  assert.match(await execTool('glob', { pattern: '**/*.js' }, { cwd }), /src\/a\.js/);
  fs.writeFileSync(path.join(cwd, 'src', 'c.js'), 'x');
  assert.match(await execTool('glob', { pattern: '**/*.js' }, { cwd }), /src\/c\.js/);
  fs.unlinkSync(path.join(cwd, 'src', 'c.js'));
  assert.ok(!(await execTool('glob', { pattern: '**/*.js' }, { cwd })).includes('c.js'));

  // .gitignore baru/diubah terdeteksi.
  fs.writeFileSync(path.join(cwd, '.gitignore'), 'src/b.js\n');
  assert.ok(!(await execTool('glob', { pattern: '**/*.js' }, { cwd })).includes('b.js'));
  fs.writeFileSync(path.join(cwd, '.gitignore'), '');
  assert.match(await execTool('glob', { pattern: '**/*.js' }, { cwd }), /src\/b\.js/);

  // Prefilter tidak mengubah semantik ^/$ per lines.
  const g4 = await execTool('grep_search', { pattern: '^const alpha' }, { cwd });
  assert.match(g4, /src\/a\.js:1/);
  const g5 = await execTool('grep_search', { pattern: 'tidak-ada-sama-sekali' }, { cwd });
  assert.match(g5, /tidak ditemukan/);
});

// ---------- 41: render ringkas + cap riwayat input ----------
test('41: tempelan besar diringkas di tampilan, kecil apa adanya', () => {
  const ui = require('../lib/ui');
  assert.strictEqual(ui.compactLargeText('halo\ndunia'), 'halo\ndunia');
  const big = Array.from({ length: 5000 }, (_, i) => 'lines ' + i).join('\n');
  const shown = ui.compactLargeText(big);
  assert.ok(shown.length < 2000, 'ringkas: ' + shown.length);
  assert.match(shown, /lines 0/);
  assert.match(shown, /lines 4999/);
  assert.match(shown, /tempelan besar diringkas untuk tampilan: total 5\.000 lines/);
  assert.match(shown, /isi lengkap tetap terkirim ke model/);
  const oneLine = ui.compactLargeText('x'.repeat(100000));
  assert.ok(oneLine.length < 2000);
});

test('41: riwayat input dicap byte per entri + total, penanda jujur', () => {
  const { capHistoryEntry, capHistoryEntries, HISTORY_ENTRY_MAX_BYTES, HISTORY_MAX_BYTES } =
    require('../lib/cli-session');
  const entry = capHistoryEntry('y'.repeat(1024 * 1024));
  assert.ok(Buffer.byteLength(entry, 'utf8') <= HISTORY_ENTRY_MAX_BYTES);
  assert.match(entry, /tempelan dipotong di riwayat input: aslinya 1,0 MB/);
  const many = capHistoryEntries(Array.from({ length: 100 }, () => 'z'.repeat(64 * 1024)));
  const total = many.reduce((n, e) => n + Buffer.byteLength(e, 'utf8') + 1, 0);
  assert.ok(total <= HISTORY_MAX_BYTES, 'total ' + total);
  assert.ok(many.length < 100, 'entri terlama dibuang: ' + many.length); // 500 tempelan besar tidak lagi ±500 MB
  assert.deepStrictEqual(capHistoryEntries(['satu', 'dua']), ['satu', 'dua']);
});
