'use strict';
// Regresi v0.31.0 ketahanan giliran (swarm audit RILIS 2):
// temuan 7-13, 26, 27, 29, 32, 33, 37-40 + rendah terkait.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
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
function mockServer(handler) {
  return new Promise(resolve => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
function readBody(req) {
  return new Promise(resolve => {
    let b = '';
    req.on('data', d => { b += d; });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}
function sseText(res, text) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\ndata: [DONE]\n\n');
}
class FakeRenderer {
  constructor() { this.texts = []; this.notes = []; this.tools = []; }
  setStatus() {} beginResponse() {} endResponse() {} reasoningFallback() {}
  text(t) { this.texts.push(t); }
  toolStart() {} toolExec() {}
  toolResult(name, result, isErr) { this.tools.push({ name, result, isErr }); }
  usageDelta() {} flushTree() {}
  note(t) { this.notes.push(String(t)); }
  async usage() {}
}
const GATE_YOLO = { mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' };
const mockCfg = (base, extra = {}) => ({ baseURL: base, apiKey: '', model: 'mock', provider: 'mock', retryBaseMs: 1, ...extra });

// --- 7: toolDefs MCP tidak menumpuk global -------------------------------
test('7: toolDefsFor salinan — push MCP tidak menumpuk TOOL_DEFS antar giliran', async () => {
  const { TOOL_DEFS, toolDefsFor } = require('../lib/tools');
  const before = TOOL_DEFS.length;
  const defs = toolDefsFor({});
  defs.push({ type: 'function', function: { name: 'mcp__x__y', parameters: { type: 'object', properties: {} } } });
  assert.strictEqual(TOOL_DEFS.length, before);
  assert.strictEqual(toolDefsFor({}).length, before);

  // Dua giliran dengan MCP palsu: daftar tool terkirim tidak bertambah.
  const toolCounts = [];
  const { srv, base } = await mockServer(async (req, res) => {
    const body = await readBody(req);
    toolCounts.push((body.tools || []).filter(t => t.function.name === 'mcp__x__y').length);
    sseText(res, 'ok');
  });
  try {
    const { runTurn } = require('../lib/agent');
    const proj = tmp('keya-310-proj-');
    const mcp = { toolDefs: async () => [{ type: 'function', function: { name: 'mcp__x__y', description: 'x', parameters: { type: 'object', properties: {} } } }] };
    for (let i = 0; i < 2; i++) {
      await runTurn(mockCfg(base),
        [{ role: 'system', content: 's' }, { role: 'user', content: 'halo' }],
        { cwd: proj, gate: GATE_YOLO, renderer: new FakeRenderer(), mcp, home: tmp('keya-310-home-') });
    }
    assert.deepStrictEqual(toolCounts, [1, 1], 'tool MCP tepat satu per giliran');
  } finally { srv.close(); }
});

// --- 8+9+33: index __proto__, argumen null, SSE tanpa newline akhir -----
test('8/9/33: tool_call index __proto__ + argumen null jadi error tool, riwayat berpasangan, lines SSE terakhir terbaca', async () => {
  let calls = 0;
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    calls++;
    if (calls === 1) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      // Tanpa newline penutup sama sekali.
      res.end('data: ' + JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: '__proto__', id: 'c1', function: { name: 'bash', arguments: 'null' } }] } }],
      }));
    } else {
      sseText(res, 'sudah kuperbaiki');
    }
  });
  try {
    const { runTurn } = require('../lib/agent');
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'jalan' }];
    const r = new FakeRenderer();
    await runTurn(mockCfg(base), messages,
      { cwd: tmp('keya-310-proj-'), gate: GATE_YOLO, renderer: r, home: tmp('keya-310-home-') });
    assert.strictEqual(calls, 2, 'model dapat kesempatan memperbaiki argumen');
    const assistant = messages.find(m => m.tool_calls);
    assert.ok(assistant && assistant.tool_calls[0].function.name === 'bash', 'call __proto__ tidak hilang');
    const toolMsg = messages.find(m => m.role === 'tool');
    assert.ok(toolMsg && toolMsg.tool_call_id === 'c1', 'hasil tool berpasangan');
    assert.match(toolMsg.content, /tool bash args not valid JSON/);
    assert.strictEqual(messages[messages.length - 1].content, 'sudah kuperbaiki');
    assert.strictEqual({}.polluted, undefined);
  } finally { srv.close(); }

  const { execTool, summarize } = require('../lib/tools');
  await assert.rejects(() => execTool('bash', null, { cwd: process.cwd() }), /must be a JSON object/);
  await assert.rejects(() => execTool('bash', [1], { cwd: process.cwd() }), /must be a JSON object/);
  assert.doesNotThrow(() => summarize('bash', null, process.cwd()));
});

test('33: respons non-SSE JSON utuh dipakai; non-SSE bukan JSON error jelas', async () => {
  let mode = 'json';
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    if (mode === 'json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'jawaban json' } }] }));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>page login</body></html>');
    }
  });
  try {
    const { streamChat } = require('../lib/agent');
    const r = await streamChat(mockCfg(base), [{ role: 'user', content: 'x' }], {});
    assert.strictEqual(r.content, 'jawaban json');
    mode = 'html';
    await assert.rejects(() => streamChat(mockCfg(base), [{ role: 'user', content: 'x' }], {}),
      /non-SSE.*text\/html/);
  } finally { srv.close(); }
});

// --- 10: body web timeout total + Ctrl+C ----------------------------------
test('10: body web_fetch/web_search menggantung kena timeout total dan Ctrl+C', async () => {
  const web = require('../lib/web');
  const hanging = async () => ({
    ok: true, status: 200,
    headers: { get: () => 'text/html' },
    body: { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => {} }) },
  });
  const t0 = Date.now();
  await assert.rejects(
    () => web.webFetch('https://example.com/', { fetchImpl: hanging, timeoutMs: 60 }),
    /timeout/);
  assert.ok(Date.now() - t0 < 2000, 'tidak menggantung');

  const ctrl = new AbortController();
  const p = web.webFetch('https://example.com/', { fetchImpl: hanging, timeoutMs: 60000, signal: ctrl.signal });
  setTimeout(() => ctrl.abort(), 30);
  await assert.rejects(p, (e) => e.name === 'AbortError');

  await assert.rejects(
    () => web.webSearch('uji', {
      fetchImpl: hanging, timeoutMs: 60,
      endpoints: [{ name: 'Uji', url: q => 'https://example.com/?q=' + q, parse: () => [] }],
    }),
    /timeout/);
});

// --- 11: spawnCollect eskalasi SIGKILL ------------------------------------
test('11: proses abaikan SIGTERM dieskalasi SIGKILL grup (timeout + abort)', async () => {
  const { spawnCollect } = require('../lib/tools');
  const t0 = Date.now();
  const r = await spawnCollect('/bin/sh', ['-c', "trap '' TERM; echo siap; sleep 30"],
    { cwd: process.cwd(), timeout: 200, killGraceMs: 150, maxBuffer: 1024 * 1024 }, null);
  assert.ok(Date.now() - t0 < 4000, 'done jauh sebelum sleep 30: ' + (Date.now() - t0));
  assert.match(r.stdout, /siap/);
  assert.ok(r.err && r.err.killed);
});

// --- 12: flag dalam prompt tidak terparse ---------------------------------
test('12: keya run "... --yolo" prompt utuh; --yolo sebelum run tetap flag', async () => {
  const prompts = [];
  const { srv, base } = await mockServer(async (req, res) => {
    const body = await readBody(req);
    const user = [...body.messages].reverse().find(m => m.role === 'user');
    prompts.push(typeof user.content === 'string' ? user.content : JSON.stringify(user.content));
    sseText(res, 'ok');
  });
  try {
    const home = tmp('keya-310-home-');
    writeFile(home, '.keya/config.json', JSON.stringify({
      activeProvider: 'mock',
      providers: { mock: { baseURL: base, apiKey: '', model: 'mock' } },
    }));
    const env = { ...process.env, HOME: home, NO_COLOR: '1', KEYA_NO_ANIM: '1' };
    delete env.KEYA_YOLO; delete env.KEYA_BASE_URL; delete env.KEYA_MODEL; delete env.KEYA_API_KEY;
    const bin = path.join(__dirname, '..', 'bin', 'keya.js');
    // Spawn async: server mock di proses test yang sama harus tetap
    // bisa membalas (spawnSync akan memblokir event loop-nya).
    const runCli = (args) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [bin, ...args],
        { cwd: tmp('keya-310-proj-'), env });
      let stdout = '', stderr = '';
      child.stdout.on('data', d => { stdout += d; });
      child.stderr.on('data', d => { stderr += d; });
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('CLI timeout: ' + stdout + stderr)); }, 20000);
      child.on('exit', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    });
    const a = await runCli(['run', 'halo', '--yolo']);
    assert.strictEqual(a.status, 0, a.stderr);
    assert.ok(!/yolo mode/.test(a.stderr), 'flag dalam prompt tidak menyalakan yolo: ' + a.stderr);
    assert.match(prompts[0], /halo --yolo/, 'prompt utuh: ' + prompts[0]);

    const b = await runCli(['--yolo', 'run', 'halo']);
    assert.strictEqual(b.status, 0, b.stderr);
    assert.match(b.stderr, /yolo mode/, 'flag sebelum run berlaku');
    assert.strictEqual(prompts[1].trim(), 'halo');
  } finally { srv.close(); }
});

// --- 13: snapshot error baca bukan file baru ------------------------------
test('13: checkpoint snapshot error baca dilewati, bukan dicatat file baru; ENOENT tetap file baru', async () => {
  const home = tmp('keya-310-home-');
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const checkpoint = require('../lib/checkpoint');
    const proj = tmp('keya-310-proj-');
    fs.symlinkSync('/etc/hostname', path.join(proj, 'tautan.txt'));
    const bad = checkpoint.snapshotPaths(proj, ['tautan.txt']);
    assert.strictEqual(bad.manifest, null, 'tidak ada snapshot dari file tak terbaca');
    assert.ok(bad.notes.some(n => /dilewati|denied/.test(n)), bad.notes.join('; '));

    const fresh = checkpoint.snapshotPaths(proj, ['belum-ada.txt']);
    assert.ok(fresh.manifest);
    assert.strictEqual(fresh.manifest.files[0].existed, false, 'ENOENT = belum ada');
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  }
});

// --- 26: retry provider ----------------------------------------------------
test('26: 429+Retry-After dan 500 di-retry; 400 tidak; status retry dilaporkan', async () => {
  const { streamChat, parseRetryAfterMs, isTransientProviderError } = require('../lib/agent');
  assert.strictEqual(parseRetryAfterMs('2'), 2000);
  assert.strictEqual(parseRetryAfterMs('bukan-tanggal'), null);
  assert.strictEqual(isTransientProviderError(Object.assign(new Error('x'), { status: 429 })), true);
  assert.strictEqual(isTransientProviderError(Object.assign(new Error('x'), { status: 400 })), false);

  let calls = 0;
  const retries = [];
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    calls++;
    if (calls === 1) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0' });
      res.end(JSON.stringify({ error: 'rate limited' }));
    } else if (calls === 2) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'upstream' }));
    } else {
      sseText(res, 'akhirnya');
    }
  });
  try {
    const r = await streamChat(mockCfg(base), [{ role: 'user', content: 'x' }],
      { onRetry: (info) => retries.push(info) });
    assert.strictEqual(r.content, 'akhirnya');
    assert.strictEqual(calls, 3);
    assert.deepStrictEqual(retries.map(x => x.status), [429, 500]);
  } finally { srv.close(); }

  let calls400 = 0;
  const bad = await mockServer(async (req, res) => {
    await readBody(req);
    calls400++;
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'bad request' }));
  });
  try {
    await assert.rejects(() => streamChat(mockCfg(bad.base), [{ role: 'user', content: 'x' }], {}),
      /Provider rejected request \(HTTP 400\)/);
    assert.strictEqual(calls400, 1, '4xx permanen tidak di-retry');
  } finally { bad.srv.close(); }
});

test('26: retry stopped saat Ctrl+C selama backoff', async () => {
  const { streamChat } = require('../lib/agent');
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    res.writeHead(503, { 'Retry-After': '30' });
    res.end('{}');
  });
  try {
    const ctrl = new AbortController();
    const t0 = Date.now();
    const p = streamChat(mockCfg(base), [{ role: 'user', content: 'x' }], { signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 60);
    await assert.rejects(p, (e) => e.name === 'AbortError');
    assert.ok(Date.now() - t0 < 3000, 'backoff 30 detik dibatalkan Ctrl+C');
  } finally { srv.close(); }
});

// --- 27: auto-compact -------------------------------------------------------
function compactAwareServer({ contextFullFirst = false } = {}) {
  const seen = { chat: 0, compact: 0 };
  return mockServer(async (req, res) => {
    const body = await readBody(req);
    const text = JSON.stringify(body.messages || []);
    if (/Summarize the conversation/.test(text)) {
      seen.compact++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ringkasan padat session' } }] }));
      return;
    }
    seen.chat++;
    if (contextFullFirst && seen.chat === 1) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'maximum context length exceeded' } }));
      return;
    }
    sseText(res, 'lanjut beres');
  }).then(({ srv, base }) => ({ srv, base, seen }));
}
const longHistory = () => {
  const msgs = [{ role: 'system', content: 'sistem' }];
  for (let i = 0; i < 4; i++) {
    msgs.push({ role: 'user', content: 'tugas ' + i + ' ' + 'x'.repeat(400) });
    msgs.push({ role: 'assistant', content: 'jawaban ' + i + ' ' + 'y'.repeat(400) });
  }
  msgs.push({ role: 'user', content: 'tugas terakhir' });
  return msgs;
};

test('27: error konteks penuh -> auto-compact sekali lalu lanjut, jujur ke user', async () => {
  const { srv, base, seen } = await compactAwareServer({ contextFullFirst: true });
  try {
    const { runTurn } = require('../lib/agent');
    const messages = longHistory();
    const r = new FakeRenderer();
    let archived = 0;
    await runTurn(mockCfg(base), messages, {
      cwd: tmp('keya-310-proj-'), gate: GATE_YOLO, renderer: r, home: tmp('keya-310-home-'),
      onBeforeCompact: () => { archived++; return '/tmp/arsip.json'; },
    });
    assert.strictEqual(seen.compact, 1, 'compact tepat sekali');
    assert.strictEqual(seen.chat, 2, 'request diulang sekali sesudah compact');
    assert.strictEqual(archived, 1);
    assert.ok(messages.some(m => /auto-compact/.test(String(m.content))));
    assert.ok(r.notes.some(n => /auto-compact/.test(n)), r.notes.join(' | '));
    assert.strictEqual(messages[messages.length - 1].content, 'lanjut beres');
  } finally { srv.close(); }
});

test('27: konteks >=85% window diketahui -> auto-compact preventif', async () => {
  const { srv, base, seen } = await compactAwareServer();
  try {
    const { runTurn } = require('../lib/agent');
    const messages = longHistory();
    const r = new FakeRenderer();
    const cfg = mockCfg(base, { providers: { mock: { contextWindow: 500 } } });
    await runTurn(cfg, messages, {
      cwd: tmp('keya-310-proj-'), gate: GATE_YOLO, renderer: r, home: tmp('keya-310-home-'),
    });
    assert.strictEqual(seen.compact, 1);
    assert.strictEqual(seen.chat, 1, 'chat hanya sekali sesudah compact preventif');
    assert.ok(r.notes.some(n => /auto-compact.*%/.test(n)), r.notes.join(' | '));
  } finally { srv.close(); }
});

// --- 29: env rahasia tersaring ---------------------------------------------
test('29: env rahasia tidak diteruskan ke bash/job/hook/goal; PATH/HOME tetap; KEYA_ENV_ALLOW pengecualian', async () => {
  const { childEnv, isSecretEnvName } = require('../lib/env');
  assert.strictEqual(isSecretEnvName('MY_API_KEY'), true);
  assert.strictEqual(isSecretEnvName('DATABASE_URL'), true);
  assert.strictEqual(isSecretEnvName('PATH'), false);
  assert.strictEqual(isSecretEnvName('PWD'), false);
  assert.strictEqual(isSecretEnvName('SSH_AUTH_SOCK'), false);
  const filtered = childEnv({ PATH: '/bin', HOME: '/h', MY_TOKEN: 'x', BIASA: 'y', KEYA_ENV_ALLOW: 'MY_TOKEN' });
  assert.strictEqual(filtered.MY_TOKEN, 'x', 'allowlist eksplisit user diteruskan');
  assert.strictEqual(filtered.BIASA, 'y');

  process.env.KEYA_UJI_SECRET_TOKEN = 'jangan-bocor';
  process.env.KEYA_UJI_BIASA = 'boleh-lewat';
  try {
    const { runBash } = require('../lib/tools');
    const out = await runBash(process.cwd(),
      'echo "secret=[$KEYA_UJI_SECRET_TOKEN] biasa=[$KEYA_UJI_BIASA] path=[$PATH]"');
    assert.match(out, /secret=\[\]/);
    assert.match(out, /biasa=\[boleh-lewat\]/);
    assert.match(out, /path=\[\//);

    const { JobManager } = require('../lib/jobs');
    const jobs = new JobManager();
    const job = jobs.start('echo "job=[$KEYA_UJI_SECRET_TOKEN]"', process.cwd());
    await job._closed;
    assert.match(job.output, /job=\[\]/);

    const { runCheckCommand } = require('../lib/goal');
    const check = await runCheckCommand(process.cwd(), 'echo "goal=[$KEYA_UJI_SECRET_TOKEN]"');
    assert.match(check.output, /goal=\[\]/);
  } finally {
    delete process.env.KEYA_UJI_SECRET_TOKEN;
    delete process.env.KEYA_UJI_BIASA;
  }
});

// --- 32: Ctrl+C tembus hook/goal; run abort exit bukan 0 -------------------
test('32: hook dan goal check yang abaikan SIGTERM dibatalkan Ctrl+C', async () => {
  const hooks = require('../lib/hooks');
  const proj = tmp('keya-310-proj-');
  const result = { hooks: [{ event: 'PreToolUse', command: "trap '' TERM; sleep 30", timeout: 30, trusted: true, source: 'global' }] };
  const ctrl = new AbortController();
  const t0 = Date.now();
  const p = hooks.runHooks(result, 'PreToolUse', { tool: 'bash', args: {} }, { cwd: proj, signal: ctrl.signal });
  setTimeout(() => ctrl.abort(), 60);
  const r = await p;
  assert.ok(Date.now() - t0 < 4000, 'hook tidak menggantung: ' + (Date.now() - t0));
  assert.strictEqual(r.results[0].status, 'aborted');
  assert.strictEqual(r.blocked, null, 'abort bukan blokir');

  const { runCheckCommand } = require('../lib/goal');
  const ctrl2 = new AbortController();
  const t1 = Date.now();
  const p2 = runCheckCommand(proj, "trap '' TERM; sleep 30", { signal: ctrl2.signal, killGraceMs: 150 });
  setTimeout(() => ctrl2.abort(), 60);
  const check = await p2;
  assert.ok(Date.now() - t1 < 4000);
  assert.strictEqual(check.aborted, true);
});

test('32: keya run dibatalkan SIGINT exit 130, SIGINT kedua memaksa quit', async () => {
  let requestArrived;
  const arrived = new Promise(res => { requestArrived = res; });
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    requestArrived(); // handler SIGINT anak pasti sudah terpasang
    // Provider menggantung: giliran hanya done lewat Ctrl+C.
    req.on('close', () => { try { res.end(); } catch {} });
  });
  try {
    const home = tmp('keya-310-home-');
    writeFile(home, '.keya/config.json', JSON.stringify({
      activeProvider: 'mock',
      providers: { mock: { baseURL: base, apiKey: '', model: 'mock' } },
    }));
    const env = { ...process.env, HOME: home, NO_COLOR: '1', KEYA_NO_ANIM: '1' };
    delete env.KEYA_BASE_URL; delete env.KEYA_MODEL; delete env.KEYA_API_KEY;
    const child = spawn(process.execPath,
      [path.join(__dirname, '..', 'bin', 'keya.js'), 'run', 'halo'],
      { cwd: tmp('keya-310-proj-'), env });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    // Tunggu request benar-benar sampai provider (bukan tidur tetap:
    // di suite penuh anak bisa belum memasang handler SIGINT dalam
    // 700ms dan mati oleh sinyal, bukan exit 130).
    await Promise.race([arrived, sleep(10000)]);
    child.kill('SIGINT');
    const code = await Promise.race([
      new Promise(res => child.on('exit', res)),
      sleep(6000).then(() => { child.kill('SIGINT'); return new Promise(res => child.on('exit', res)); }),
    ]);
    assert.strictEqual(code, 130, 'exit abort bukan 0; output: ' + out);
  } finally { srv.close(); }
});

// --- 37: MCP ensure balapan + handshake abort -------------------------------
test('37: ensure MCP bersamaan hanya start satu server; call lambat bisa Ctrl+C', async () => {
  const home = tmp('keya-310-home-');
  const proj = tmp('keya-310-proj-');
  const logFile = path.join(proj, 'dummy.log');
  writeFile(home, '.keya/mcp.json', JSON.stringify({
    servers: { dummy: { command: process.execPath, args: [path.join(__dirname, 'mcp-dummy.js')], env: { MCP_DUMMY_LOG: logFile } } },
  }));
  const { createMcpManager } = require('../lib/mcp');
  const mgr = createMcpManager({ cwd: proj, home });
  try {
    const [a, b, c] = await Promise.all([mgr.toolDefs(), mgr.toolDefs(), mgr.ensure()]);
    assert.ok(a.length && b.length && c);
    const log = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.strictEqual(log.filter(e => e.method === 'initialize').length, 1,
      'satu proses server saja, tidak ada yatim');

    const ctrl = new AbortController();
    const t0 = Date.now();
    const p = mgr.callTool('mcp__dummy__lambat', {}, ctrl.signal);
    setTimeout(() => ctrl.abort(), 80);
    await assert.rejects(p, (e) => e.name === 'AbortError');
    assert.ok(Date.now() - t0 < 3000, 'call MCP dibatalkan, tidak waiting 5 detik');
  } finally { await mgr.closeAll(); }
});

test('37: handshake MCP menggantung bisa Ctrl+C (tidak waiting timeout server)', async () => {
  const home = tmp('keya-310-home-');
  const proj = tmp('keya-310-proj-');
  writeFile(home, '.keya/mcp.json', JSON.stringify({
    servers: { bisu: { command: process.execPath, args: ['-e', 'setTimeout(()=>{},30000)'], timeout: 30 } },
  }));
  const { createMcpManager } = require('../lib/mcp');
  const mgr = createMcpManager({ cwd: proj, home });
  try {
    const ctrl = new AbortController();
    const t0 = Date.now();
    const p = mgr.toolDefs(ctrl.signal);
    setTimeout(() => ctrl.abort(), 100);
    await assert.rejects(p, (e) => e.name === 'AbortError');
    assert.ok(Date.now() - t0 < 4000, 'handshake dibatalkan: ' + (Date.now() - t0));
  } finally { await mgr.closeAll(); }
});

// --- 38: session rusak ---------------------------------------------------------
test('38: session [null] tidak meruntuhkan picker; entri rusak dibuang/ditandai', async () => {
  const sessions = require('../lib/sessions');
  assert.strictEqual(sessions.parseSessionData([null]), null);
  const mixed = sessions.parseSessionData([null, { role: 'user', content: 'halo' }, 42]);
  assert.strictEqual(mixed.messages.length, 1);

  const home = tmp('keya-310-home-');
  writeFile(home, '.keya/config.json', JSON.stringify({
    activeProvider: 'mock',
    providers: { mock: { baseURL: 'http://127.0.0.1:9/v1', apiKey: '', model: 'mock' } },
  }));
  writeFile(home, '.keya/sessions/2026-01-01T00-00-00.json', '[null]');
  const env = { ...process.env, HOME: home, NO_COLOR: '1', KEYA_NO_ANIM: '1', TERM: 'xterm' };
  delete env.KEYA_BASE_URL; delete env.KEYA_MODEL; delete env.KEYA_API_KEY;
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'keya.js')],
    { cwd: tmp('keya-310-proj-'), env, input: '/resume\nq\n/exit\n', encoding: 'utf8', timeout: 20000 });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /broken session/);
});

// --- 39: provider __proto__ + config rusak tengah session ----------------------
test('39: provider bernama __proto__ denied jelas; config rusak tengah session tidak exit mendadak', async () => {
  const home = tmp('keya-310-home-');
  writeFile(home, '.keya/config.json', JSON.stringify({
    activeProvider: 'mock',
    providers: { mock: { baseURL: 'http://127.0.0.1:9/v1', apiKey: '', model: 'mock' } },
  }));
  const env = { ...process.env, HOME: home, NO_COLOR: '1', KEYA_NO_ANIM: '1' };
  delete env.KEYA_BASE_URL; delete env.KEYA_MODEL; delete env.KEYA_API_KEY;
  const bin = path.join(__dirname, '..', 'bin', 'keya.js');
  const add = spawnSync(process.execPath,
    [bin, 'provider', 'add', '--name', '__proto__', '--base-url', 'https://api.example.com/v1', '--model', 'm'],
    { cwd: tmp('keya-310-proj-'), env, encoding: 'utf8', timeout: 20000 });
  assert.strictEqual(add.status, 1);
  assert.match(add.stderr, /forbidden/);
  const saved = JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
  assert.deepStrictEqual(Object.keys(saved.providers), ['mock'], 'provider tidak hilang/tercemar diam-diam');

  // Config dirusak di tengah session REPL: slash berikutnya error jujur,
  // proses tetap hidup sampai /exit.
  const child = spawn(process.execPath, [bin],
    { cwd: tmp('keya-310-proj-'), env: { ...env, TERM: 'xterm' } });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  // Tunggu REPL benar-benar start (banner/prompt tampil) sebelum
  // merusak config — ini uji tengah session, bukan startup.
  for (let i = 0; i < 100 && !/keya|You|›/.test(out); i++) await sleep(100);
  await sleep(300);
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), '{rusak');
  child.stdin.write('/theme mono\n');
  await sleep(600);
  const aliveBeforeExit = child.exitCode === null;
  child.stdin.write('/exit\n');
  child.stdin.end();
  const code = await Promise.race([
    new Promise(res => child.on('exit', res)),
    sleep(8000).then(() => { child.kill('SIGKILL'); return 'timeout'; }),
  ]);
  assert.strictEqual(aliveBeforeExit, true, 'session tidak exit mendadak; output: ' + out);
  assert.strictEqual(code, 0, 'quit bersih lewat /exit; output: ' + out);
  assert.match(out, /Broken config|not saved/);
});

// --- 40: compat fetch redirect Authorization --------------------------------
test('40: shim fetch tidak meneruskan Authorization lintas origin saat redirect', async () => {
  const { compatFetch } = require('../lib/compat');
  let seenAuth = 'belum';
  const target = await mockServer((req, res) => {
    seenAuth = req.headers.authorization || null;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('tujuan');
  });
  const origin = await mockServer((req, res) => {
    res.writeHead(302, { Location: target.base.replace(/\/v1$/, '') + '/akhir' });
    res.end();
  });
  try {
    const res = await compatFetch(origin.base.replace(/\/v1$/, '') + '/awal', {
      headers: { Authorization: 'Bearer rahasia-uji' },
    });
    assert.strictEqual(await res.text(), 'tujuan');
    assert.strictEqual(seenAuth, null, 'Authorization distrip lintas origin (port beda)');
  } finally { origin.srv.close(); target.srv.close(); }
});

// --- rendah: prompt izin subagent bawa signal -------------------------------
test('rendah: prompt izin subagent meneruskan signal Ctrl+C', async () => {
  let calls = 0;
  const { srv, base } = await mockServer(async (req, res) => {
    const body = await readBody(req);
    calls++;
    if (calls === 1) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: ' + JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 's1', function: { name: 'spawn_agent', arguments: JSON.stringify({ task: 'cek file' }) } }] } }],
      }) + '\n\ndata: [DONE]\n\n');
    } else if (calls === 2) {
      // Anak meminta bash -> prompt izin anak harus membawa signal.
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: ' + JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 'b1', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo hai' }) } }] } }],
      }) + '\n\ndata: [DONE]\n\n');
    } else {
      sseText(res, 'done');
    }
  });
  try {
    const { runTurn } = require('../lib/agent');
    const ctrl = new AbortController();
    let askSignal = null;
    const gate = {
      mode: 'ask', interactive: true,
      ask: async (summary, signal) => { askSignal = signal; return 'y'; },
    };
    // spawn_agent sendiri tidak kategori izin; bash anak yang ditanya.
    // Allowlist anak default tanpa bash -> pakai definisi agent global.
    const home = tmp('keya-310-home-');
    writeFile(home, '.keya/agents/pekerja.md',
      '---\nname: pekerja\ndescription: pekerja uji\ntools: bash\n---\nKamu pekerja.\n');
    // Panggil spawn_agent dengan agent pekerja: sesuaikan mock panggilan 1
    // lewat msgs user saja tidak cukup; gunakan spawnSubagent langsung.
    const { spawnSubagent } = require('../lib/agent');
    calls = 1; // panggilan berikut = anak minta bash
    await spawnSubagent({
      cfg: mockCfg(base), cwd: tmp('keya-310-proj-'), gate, signal: ctrl.signal,
      agentName: 'pekerja', task: 'cek', home,
    });
    assert.strictEqual(askSignal, ctrl.signal, 'signal diteruskan ke prompt izin anak');
  } finally { srv.close(); }
});
