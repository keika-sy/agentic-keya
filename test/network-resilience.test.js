'use strict';
// Ketahanan jaringan (v0.33.0): failover provider otomatis, antre
// prompt saat offline + lanjut giliran tanpa mengulang tool, dan
// budget token sesi (mode hemat kuota).
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'bin', 'keya.js');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function mockServer(handler) {
  return new Promise(resolve => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}/v1`, port: srv.address().port }));
  });
}
function readBody(req) {
  return new Promise(resolve => {
    let b = '';
    req.on('data', d => { b += d; });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}
function sseText(res, text, usage) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  let out = 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n';
  if (usage) out += 'data: ' + JSON.stringify({ choices: [], usage }) + '\n\n';
  res.end(out + 'data: [DONE]\n\n');
}
class FakeRenderer {
  constructor() { this.texts = []; this.notes = []; this.tools = []; this.usageCfg = null; }
  setStatus() {} beginResponse() {} endResponse() {} reasoningFallback() {}
  text(t) { this.texts.push(t); }
  toolStart() {} toolExec() {}
  toolResult(name, result, isErr) { this.tools.push({ name, result, isErr }); }
  usageDelta() {} flushTree() {}
  note(t) { this.notes.push(String(t)); }
  async usage(u, cfg) { this.usageCfg = cfg; }
}
const GATE_YOLO = { mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' };
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

function twoProviderCfg(primaryBase, fallbackBase, extra = {}) {
  return {
    provider: 'utama', activeProvider: 'utama',
    baseURL: primaryBase, apiKey: 'kunci-utama', model: 'model-utama',
    providers: {
      utama: { baseURL: primaryBase, apiKey: 'kunci-utama', model: 'model-utama' },
      cadangan: { baseURL: fallbackBase, apiKey: 'kunci-cadangan', model: 'model-cadangan' },
    },
    fallbackProviders: ['cadangan'],
    retryMax: 1, retryBaseMs: 1,
    ...extra,
  };
}

// --- 1. Failover provider -------------------------------------------------
test('failover: 429 sesudah retry habis pindah ke cadangan (model+kunci cadangan), catatan jujur, provider aktif tidak berubah', async () => {
  let primaryHits = 0;
  const bad = await mockServer(async (req, res) => {
    await readBody(req); primaryHits++;
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'rate limited' } }));
  });
  let fbBody = null; let fbAuth = null;
  const good = await mockServer(async (req, res) => {
    fbBody = await readBody(req); fbAuth = req.headers.authorization;
    sseText(res, 'dari cadangan', { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
  });
  try {
    const { runTurn } = require('../lib/agent');
    const cfg = twoProviderCfg(bad.base, good.base);
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'halo' }];
    const r = new FakeRenderer();
    const stats = { total: 0, byKey: {} };
    await runTurn(cfg, messages, {
      cwd: tmp('keya-fo-proj-'), gate: GATE_YOLO, renderer: r,
      home: tmp('keya-fo-home-'), sessionStats: stats,
    });
    assert.strictEqual(primaryHits, 2, 'utama dicoba 1 + 1 retry sebelum failover');
    assert.strictEqual(fbBody.model, 'model-cadangan', 'model cadangan per provider');
    assert.strictEqual(fbAuth, 'Bearer kunci-cadangan', 'kunci cadangan, bukan kunci utama yang bocor');
    assert.strictEqual(messages[messages.length - 1].content, 'dari cadangan');
    assert.ok(r.notes.some(n => /failover/i.test(n) && n.includes('utama') && n.includes('cadangan')),
      'catatan pindah terlihat: ' + r.notes.join(' | '));
    assert.strictEqual(cfg.provider, 'utama', 'provider aktif di cfg tidak ditimpa');
    assert.strictEqual(cfg.activeProvider, 'utama');
    assert.ok(stats.byKey['cadangan|model-cadangan'], 'biaya tercatat ke provider yang melayani');
    assert.strictEqual(r.usageCfg.provider, 'cadangan', 'separator jujur soal provider yang melayani');
  } finally { bad.srv.close(); good.srv.close(); }
});

test('failover: error permanen 401 tidak failover, berhenti jujur', async () => {
  const bad = await mockServer(async (req, res) => {
    await readBody(req);
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'bad key' } }));
  });
  let fbHits = 0;
  const good = await mockServer(async (req, res) => { await readBody(req); fbHits++; sseText(res, 'tidak boleh'); });
  try {
    const { runTurn } = require('../lib/agent');
    const cfg = twoProviderCfg(bad.base, good.base);
    await assert.rejects(
      runTurn(cfg, [{ role: 'system', content: 's' }, { role: 'user', content: 'halo' }],
        { cwd: tmp('keya-fo-proj-'), gate: GATE_YOLO, renderer: new FakeRenderer(), home: tmp('keya-fo-home-') }),
      /401/);
    assert.strictEqual(fbHits, 0, 'cadangan tidak dihubungi untuk 401');
  } finally { bad.srv.close(); good.srv.close(); }
});

test('failover di tengah giliran: tool yang sudah jalan tidak diulang, riwayat tool tetap berpasangan', async () => {
  let primaryHits = 0;
  const bad = await mockServer(async (req, res) => {
    await readBody(req); primaryHits++;
    if (primaryHits === 1) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: ' + JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo sekali-saja' }) } }] } }],
      }) + '\n\ndata: [DONE]\n\n');
    } else {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'down' } }));
    }
  });
  let fbBody = null;
  const good = await mockServer(async (req, res) => { fbBody = await readBody(req); sseText(res, 'selesai dari cadangan'); });
  try {
    const { runTurn } = require('../lib/agent');
    const cfg = twoProviderCfg(bad.base, good.base, { retryMax: 0 });
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'jalan' }];
    const r = new FakeRenderer();
    await runTurn(cfg, messages, { cwd: tmp('keya-fo-proj-'), gate: GATE_YOLO, renderer: r, home: tmp('keya-fo-home-') });
    assert.strictEqual(r.tools.filter(t => t.name === 'bash').length, 1, 'bash jalan tepat sekali');
    const toolMsgs = messages.filter(m => m.role === 'tool');
    assert.strictEqual(toolMsgs.length, 1);
    assert.strictEqual(toolMsgs[0].tool_call_id, 'c1');
    assert.ok(fbBody.messages.some(m => m.role === 'tool' && m.tool_call_id === 'c1'),
      'cadangan menerima hasil tool yang berpasangan');
    assert.strictEqual(messages[messages.length - 1].content, 'selesai dari cadangan');
  } finally { bad.srv.close(); good.srv.close(); }
});

test('config: fallbackProviders/tokenBudget/offlineQueue dibaca, env menang, nama cadangan tak dikenal disaring saat dipakai', () => {
  const home = tmp('keya-fo-home-');
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'utama',
    providers: {
      utama: { baseURL: 'https://api.example.com/v1', apiKey: 'k', model: 'm1' },
      cadangan: { baseURL: 'https://api2.example.com/v1', apiKey: 'k2', model: 'm2' },
    },
    fallbackProviders: ['cadangan', 'tidak-ada', 'utama', 'cadangan'],
    tokenBudget: 123456,
    offlineQueue: false,
  }));
  const probe = 'const c=require(process.argv[1]);const cfg=c.loadConfig();'
    + 'const r=require(process.argv[2]);'
    + 'console.log(JSON.stringify({fb:cfg.fallbackProviders,names:r.fallbackNames(cfg),'
    + 'budget:cfg.tokenBudget,queue:cfg.offlineQueue}));';
  const run = (env) => spawnSync(process.execPath,
    ['-e', probe, path.join(ROOT, 'lib', 'config.js'), path.join(ROOT, 'lib', 'resilience.js')],
    { env: { ...process.env, HOME: home, ...env }, encoding: 'utf8', timeout: 20000 });
  const r1 = run({});
  assert.strictEqual(r1.status, 0, r1.stdout + r1.stderr);
  assert.deepStrictEqual(JSON.parse(r1.stdout.trim()), {
    fb: ['cadangan', 'tidak-ada', 'utama'], names: ['cadangan'], budget: 123456, queue: false,
  });
  const r2 = run({ KEYA_FALLBACK_PROVIDERS: '', KEYA_TOKEN_BUDGET: '0', KEYA_OFFLINE_QUEUE: '1' });
  const got2 = JSON.parse(r2.stdout.trim());
  assert.deepStrictEqual(got2.fb, [], 'env kosong = tanpa cadangan');
  assert.strictEqual(got2.budget, null, 'KEYA_TOKEN_BUDGET=0 mematikan budget');
  assert.strictEqual(got2.queue, true);
});

// --- 2. Antre offline + lanjut giliran ------------------------------------
test('antre offline: persisten antar restart, bisa batal, cap + file rusak jujur', () => {
  const resilience = require('../lib/resilience');
  const dir = tmp('keya-q-');
  const file = path.join(dir, 'queue.json');
  const a = resilience.enqueuePrompt(file, { text: 'prompt satu', cwd: '/proj' });
  const b = resilience.enqueuePrompt(file, { text: 'prompt dua', cwd: '/proj' });
  assert.ok(a.id && b.id && a.id !== b.id);
  // "Restart": baca ulang dari file.
  let loaded = resilience.loadQueue(file);
  assert.strictEqual(loaded.error, null);
  assert.deepStrictEqual(loaded.items.map(i => i.text), ['prompt satu', 'prompt dua']);
  assert.strictEqual(fs.statSync(file).mode & 0o077, 0, 'file antre 0600 (isi prompt pribadi)');
  const removed = resilience.removeQueued(file, '1');
  assert.strictEqual(removed.length, 1);
  assert.deepStrictEqual(resilience.loadQueue(file).items.map(i => i.text), ['prompt dua']);
  resilience.removeQueued(file, 'semua');
  assert.deepStrictEqual(resilience.loadQueue(file).items, []);
  // File rusak: error jujur, tidak diam-diam dianggap kosong tanpa jejak.
  fs.writeFileSync(file, '{rusak');
  loaded = resilience.loadQueue(file);
  assert.ok(loaded.error, 'error file rusak dilaporkan');
  assert.deepStrictEqual(loaded.items, []);
});

test('probe + tunggu online: backoff berlipat terbatas, respons HTTP apa pun = online', async () => {
  const resilience = require('../lib/resilience');
  const srv = await mockServer((req, res) => { res.writeHead(401); res.end('{}'); });
  try {
    assert.strictEqual(await resilience.probeOnline({ baseURL: srv.base, apiKey: 'k' }), true,
      '401 tetap bukti jaringan hidup');
  } finally { srv.srv.close(); }
  assert.strictEqual(await resilience.probeOnline({ baseURL: 'http://127.0.0.1:1/v1', apiKey: '' }, { timeoutMs: 1000 }), false);
  let probes = 0; const delays = [];
  const ok = await resilience.waitForOnline({
    probe: async () => ++probes >= 4,
    baseMs: 100, maxMs: 250,
    sleep: async (ms) => { delays.push(ms); },
  });
  assert.strictEqual(ok, true);
  assert.deepStrictEqual(delays, [100, 200, 250], 'backoff 100→200→cap 250');
});

test('lanjut giliran terputus: hasil tool tercatat tidak dieksekusi ulang', async () => {
  const proj = tmp('keya-resume-proj-');
  let body = null;
  const good = await mockServer(async (req, res) => { body = await readBody(req); sseText(res, 'lanjut selesai'); });
  try {
    const resilience = require('../lib/resilience');
    const messages = [
      { role: 'system', content: 's' },
      { role: 'user', content: 'buat file' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'hasil.txt', content: 'x' }) } }] },
      { role: 'tool', tool_call_id: 'c1', content: 'OK tertulis' },
    ];
    assert.strictEqual(resilience.analyzePendingTurn(messages).state, 'awaiting-model');
    const { runTurn } = require('../lib/agent');
    await runTurn(
      { baseURL: good.base, apiKey: '', model: 'mock', provider: 'mock', retryBaseMs: 1 },
      messages,
      { cwd: proj, gate: GATE_YOLO, renderer: new FakeRenderer(), home: tmp('keya-resume-home-') });
    assert.strictEqual(fs.existsSync(path.join(proj, 'hasil.txt')), false, 'write_file tidak diulang');
    assert.ok(body.messages.some(m => m.role === 'tool' && m.tool_call_id === 'c1'));
    assert.strictEqual(messages[messages.length - 1].content, 'lanjut selesai');
    assert.strictEqual(resilience.analyzePendingTurn(messages).state, 'complete');
  } finally { good.srv.close(); }
});

test('tool status tidak diketahui: terdeteksi + ditandai jujur, tidak ditebak sudah jalan', () => {
  const resilience = require('../lib/resilience');
  const messages = [
    { role: 'system', content: 's' },
    { role: 'user', content: 'jalan' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c9', type: 'function', function: { name: 'bash', arguments: '{"command":"rm x"}' } }] },
  ];
  const a = resilience.analyzePendingTurn(messages);
  assert.strictEqual(a.state, 'unknown-tools');
  assert.deepStrictEqual(a.pending.map(p => p.name), ['bash']);
  resilience.markUnknownTools(messages, a.pending);
  const tool = messages.find(m => m.role === 'tool');
  assert.strictEqual(tool.tool_call_id, 'c9');
  assert.match(tool.content, /tidak diketahui/);
  assert.match(tool.content, /tidak dieksekusi ulang/);
  assert.strictEqual(resilience.analyzePendingTurn(messages).state, 'awaiting-model');
});

test('REPL: prompt saat offline diantre terlihat, terkirim otomatis saat koneksi balik', async () => {
  // Port bebas lalu ditutup: provider "offline" dulu, server naik belakangan.
  const probeSrv = await mockServer((req, res) => res.end('{}'));
  const port = probeSrv.port;
  await new Promise(r => probeSrv.srv.close(r));
  const home = tmp('keya-q-home-');
  const proj = tmp('keya-q-proj-');
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: { satu: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'mock' } },
    retryMax: 0,
  }));
  const child = spawn(process.execPath, [BIN], {
    cwd: proj,
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', KEYA_OFFLINE_PROBE_MS: '200', TERM: 'xterm' },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  const waitFor = async (re, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (re.test(stripAnsi(out))) return true; await sleep(50); }
    return false;
  };
  let srv = null;
  try {
    child.stdin.write('halo saat offline\n');
    assert.ok(await waitFor(/antre/i, 8000), 'status antre terlihat:\n' + stripAnsi(out).slice(-1500));
    const queueFile = path.join(home, '.keya', 'queue.json');
    assert.ok(fs.existsSync(queueFile), 'antre persisten di file');
    assert.match(fs.readFileSync(queueFile, 'utf8'), /halo saat offline/);
    // Koneksi balik: server naik di port yang sama.
    srv = http.createServer(async (req, res) => {
      if (req.url.includes('/models')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"data":[]}'); }
      await readBody(req);
      sseText(res, 'jawaban sesudah online');
    });
    await new Promise(r => srv.listen(port, '127.0.0.1', r));
    assert.ok(await waitFor(/jawaban sesudah online/, 10000),
      'prompt antre terkirim otomatis:\n' + stripAnsi(out).slice(-2000));
    child.stdin.write('/exit\n');
    await Promise.race([new Promise(r => child.on('exit', r)), sleep(5000)]);
    const left = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
    assert.deepStrictEqual(left.items, [], 'antre kosong sesudah terkirim');
  } finally {
    try { child.kill('SIGKILL'); } catch {}
    if (srv) srv.close();
  }
});

// --- 3. Budget token sesi ---------------------------------------------------
function longHistory() {
  const msgs = [{ role: 'system', content: 's' }];
  for (let i = 0; i < 4; i++) {
    msgs.push({ role: 'user', content: 'tugas ' + i + ' ' + 'x'.repeat(200) });
    msgs.push({ role: 'assistant', content: 'jawaban ' + i + ' ' + 'y'.repeat(200) });
  }
  msgs.push({ role: 'user', content: 'lanjutkan' });
  return msgs;
}

test('budget: peringatan 80% sekali + kompresi agresif saat menipis', async () => {
  const kinds = [];
  const good = await mockServer(async (req, res) => {
    const body = await readBody(req);
    if (body.stream === false) {
      kinds.push('ringkas');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ choices: [{ message: { content: 'ringkasan padat' } }] }));
    }
    kinds.push('chat');
    sseText(res, 'ok hemat', { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
  });
  try {
    const { runTurn } = require('../lib/agent');
    // v0.49.0: biaya compact ikut tercatat, jadi fixture budget
    // diperbesar supaya tetap di zona peringatan 85%, bukan habis.
    const cfg = { baseURL: good.base, apiKey: '', model: 'mock', provider: 'mock', retryBaseMs: 1, tokenBudget: 4000 };
    const stats = { total: 3400, byKey: {} };
    const messages = longHistory();
    const r = new FakeRenderer();
    await runTurn(cfg, messages, {
      cwd: tmp('keya-b-proj-'), gate: GATE_YOLO, renderer: r,
      home: tmp('keya-b-home-'), sessionStats: stats,
    });
    assert.ok(r.notes.some(n => /budget/i.test(n) && /85%|sisa/.test(n)),
      'peringatan budget terlihat: ' + r.notes.join(' | '));
    assert.deepStrictEqual(kinds, ['ringkas', 'chat'], 'kompresi agresif sebelum request utama');
    assert.ok(messages.some(m => typeof m.content === 'string' && m.content.includes('ringkasan padat')),
      'riwayat benar-benar diringkas');
    // Giliran berikut: peringatan tidak diulang membabi buta.
    const r2 = new FakeRenderer();
    messages.push({ role: 'user', content: 'lagi' });
    await runTurn(cfg, messages, {
      cwd: tmp('keya-b-proj-'), gate: GATE_YOLO, renderer: r2,
      home: tmp('keya-b-home-'), sessionStats: stats,
    });
    assert.ok(!r2.notes.some(n => /peringatan budget/i.test(n)), 'peringatan 80% sekali per sesi');
  } finally { good.srv.close(); }
});

test('budget habis: berhenti jujur tanpa request; ditanya bila interaktif, lanjut hanya atas izin', async () => {
  let hits = 0;
  const good = await mockServer(async (req, res) => { await readBody(req); hits++; sseText(res, 'jalan terus'); });
  try {
    const { runTurn } = require('../lib/agent');
    const cfg = { baseURL: good.base, apiKey: '', model: 'mock', provider: 'mock', retryBaseMs: 1, tokenBudget: 1000 };
    const base = () => [{ role: 'system', content: 's' }, { role: 'user', content: 'halo' }];
    // Non-interaktif: berhenti, tidak diam-diam lanjut boros.
    await assert.rejects(
      runTurn(cfg, base(), {
        cwd: tmp('keya-b-proj-'), gate: GATE_YOLO, renderer: new FakeRenderer(),
        home: tmp('keya-b-home-'), sessionStats: { total: 1000, byKey: {} },
      }), /budget/i);
    assert.strictEqual(hits, 0, 'tidak ada request sesudah budget habis');
    // Interaktif menolak: tetap berhenti.
    await assert.rejects(
      runTurn(cfg, base(), {
        cwd: tmp('keya-b-proj-'), gate: GATE_YOLO, renderer: new FakeRenderer(),
        home: tmp('keya-b-home-'), sessionStats: { total: 1500, byKey: {} },
        askBudgetContinue: async () => false,
      }), /budget/i);
    assert.strictEqual(hits, 0);
    // Interaktif mengizinkan: lanjut giliran ini.
    const messages = base();
    await runTurn(cfg, messages, {
      cwd: tmp('keya-b-proj-'), gate: GATE_YOLO, renderer: new FakeRenderer(),
      home: tmp('keya-b-home-'), sessionStats: { total: 1500, byKey: {} },
      askBudgetContinue: async () => true,
    });
    assert.strictEqual(hits, 1);
    assert.strictEqual(messages[messages.length - 1].content, 'jalan terus');
    // Budget mati (tidak diatur): perilaku lama persis.
    const cfgOff = { ...cfg, tokenBudget: null };
    await runTurn(cfgOff, base(), {
      cwd: tmp('keya-b-proj-'), gate: GATE_YOLO, renderer: new FakeRenderer(),
      home: tmp('keya-b-home-'), sessionStats: { total: 999999, byKey: {} },
    });
    assert.strictEqual(hits, 2);
  } finally { good.srv.close(); }
});

test('separator/status menampilkan sisa budget; /cost ikut menyebutnya', () => {
  const ui = require('../lib/ui');
  const box = stripAnsi(ui.turnDoneBox(
    { kind: 'selesai', durationMs: 1000, steps: 1, model: 'm', provider: 'p', messages: 2, total: 850, budgetRemaining: 150 }, 72));
  assert.match(box, /sisa budget 150/);
  const line = ui.fitStatusLine(
    { model: 'm', provider: 'p', mode: 'ask', messages: 2, total: 850, budgetRemaining: 150 }, 100);
  assert.match(line, /sisa budget 150/);
  const cost = require('../lib/cost');
  const text = cost.formatCost({ total: 850, byKey: {} }, { tokenBudget: 1000 });
  assert.match(text, /budget/i);
  assert.match(text, /sisa 150/);
});

test('slash /budget /fallback /queue: tampil, atur, tersimpan config', () => {
  const home = tmp('keya-slash-home-');
  const proj = tmp('keya-slash-proj-');
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'utama',
    providers: {
      utama: { baseURL: 'https://api.example.com/v1', apiKey: 'k', model: 'm1' },
      cadangan: { baseURL: 'https://api2.example.com/v1', apiKey: 'k2', model: 'm2' },
    },
  }));
  const r = spawnSync(process.execPath, [BIN], {
    cwd: proj, encoding: 'utf8', timeout: 30000,
    input: '/budget\n/budget 200000\n/budget\n/fallback\n/fallback cadangan\n/fallback\n/queue\n/budget off\n/exit\n',
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm' },
  });
  const out = stripAnsi(r.stdout + r.stderr);
  assert.strictEqual(r.status, 0, out.slice(-2000));
  assert.match(out, /budget.*(mati|belum diatur)/i);
  assert.match(out, /200\.000/);
  assert.match(out, /cadangan/);
  assert.match(out, /antre.*kosong|tidak ada prompt antre/i);
  const saved = JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
  assert.deepStrictEqual(saved.fallbackProviders, ['cadangan'], 'urutan cadangan tersimpan');
  assert.ok(!saved.tokenBudget, '/budget off menghapus budget dari config');
});
