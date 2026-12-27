'use strict';
// Mode swarm otomatis (v0.36.0): /swarm saklar sesi + config + env,
// koordinator membagi tugas besar ke lane spawn_agent PARALEL,
// tugas kecil dikerjakan langsung, Ctrl+C membatalkan semua lane,
// budget token gabungan, lane gagal tidak membunuh lane lain.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const BIN = path.join(__dirname, '..', 'bin', 'keya.js');
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const outSink = () => ({ write: () => {}, isTTY: false, columns: 80 });
const gateYolo = () => ({ mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' });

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
function sse(res, events) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write('data: ' + JSON.stringify(e) + '\n\n');
  res.end('data: [DONE]\n\n');
}
const textEv = (t, usage) => ({ choices: [{ delta: { content: t } }], ...(usage ? { usage } : {}) });
const usageEv = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
function bodyOf(req, cb) {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => cb(body ? JSON.parse(body) : {}));
}
const cfgFor = (base, extra = {}) => ({
  provider: 'satu', baseURL: base, apiKey: 'kunci-uji', model: 'model-utama',
  providers: { satu: { baseURL: base, apiKey: 'kunci-uji', model: 'model-utama' } },
  providerConfigured: true, ...extra,
});
const msgText = (m) => typeof m.content === 'string' ? m.content : '';
const isCoordinator = (body) => (body.messages || []).some(m => m.role === 'system' && /MODE SWARM/.test(msgText(m)));
const hasToolResult = (body) => (body.messages || []).some(m => m.role === 'tool');
const lastUser = (body) => [...(body.messages || [])].reverse().find(m => m.role === 'user');

test('swarm: normalisasi config, parse argumen, heuristik tugas besar vs kecil', () => {
  const { normalizeSwarm, parseSwarmArg, assessSwarmTask, DEFAULT_MAX_AGENTS } = require('../lib/swarm');
  assert.deepStrictEqual(normalizeSwarm(undefined), { enabled: false, maxAgents: DEFAULT_MAX_AGENTS });
  assert.deepStrictEqual(normalizeSwarm(true), { enabled: true, maxAgents: DEFAULT_MAX_AGENTS });
  assert.deepStrictEqual(normalizeSwarm({ enabled: true, maxAgents: 3 }), { enabled: true, maxAgents: 3 });
  assert.strictEqual(normalizeSwarm({ enabled: true, maxAgents: 99 }).maxAgents, 10, 'maks dibatasi 10');
  assert.strictEqual(normalizeSwarm({ enabled: true, maxAgents: 1 }).maxAgents, 2, 'min 2 lane');
  assert.deepStrictEqual(parseSwarmArg('on', normalizeSwarm(undefined)), { enabled: true, maxAgents: DEFAULT_MAX_AGENTS });
  assert.deepStrictEqual(parseSwarmArg('off', { enabled: true, maxAgents: 3 }), { enabled: false, maxAgents: 3 });
  assert.deepStrictEqual(parseSwarmArg('4', { enabled: false, maxAgents: 5 }), { enabled: true, maxAgents: 4 });
  assert.strictEqual(parseSwarmArg('ngawur', normalizeSwarm(undefined)), null);
  assert.strictEqual(assessSwarmTask('halo').large, false);
  assert.strictEqual(assessSwarmTask('perbaiki typo di README').large, false);
  assert.strictEqual(assessSwarmTask('audit keamanan, cek konsistensi, cek microcopy, dan analisis performa seluruh repo').large, true);
  assert.strictEqual(assessSwarmTask('1. buat fitur A\n2. buat fitur B\n3. tulis docs\n4. tambah tes').large, true);
});

test('swarm: tugas besar -> lane spawn_agent paralel bersamaan lalu sintesis', async () => {
  const { runTurn } = require('../lib/agent');
  const home = tmp('keya-swarm-home-');
  const proj = tmp('keya-swarm-proj-');
  let active = 0; let maxActive = 0; let coordinatorCalls = 0;
  const { srv, base } = await mockServer((req, res) => bodyOf(req, async (body) => {
    if (isCoordinator(body) && !hasToolResult(body)) {
      coordinatorCalls++;
      const calls = ['keamanan', 'konsistensi'].map((lane, i) => ({
        index: i, id: 'call_' + lane,
        function: { name: 'spawn_agent', arguments: JSON.stringify({ lane, task: `Lane ${lane}: periksa bidang ${lane} dan laporkan temuan.` }) },
      }));
      return sse(res, [{ choices: [{ delta: { tool_calls: calls } }] }, textEv('', usageEv)]);
    }
    if (isCoordinator(body) && hasToolResult(body)) {
      coordinatorCalls++;
      const toolText = body.messages.filter(m => m.role === 'tool').map(msgText).join('\n');
      assert.match(toolText, /temuan keamanan/);
      assert.match(toolText, /temuan konsistensi/);
      return sse(res, [textEv('Sintesis swarm: kedua lane selesai.', usageEv)]);
    }
    // Lane anak: tahan sebentar supaya tumpang tindih terbukti.
    active++; maxActive = Math.max(maxActive, active);
    await sleep(200);
    active--;
    const task = msgText(lastUser(body));
    const lane = /Lane (\w+)/.exec(task)[1];
    return sse(res, [textEv(`temuan ${lane}`, usageEv)]);
  }));
  try {
    const notes = [];
    const renderer = {
      setStatus() {}, beginResponse() {}, text() {}, endResponse() {},
      reasoningFallback() {}, toolStart() {}, toolExec() {},
      toolResult(name, result) { notes.push(name + ':' + String(result).slice(0, 60)); },
      usageDelta() {}, async usage() {}, note(t) { notes.push(t); }, flushTree() {},
    };
    const stats = { total: 0, byKey: {} };
    const messages = [
      { role: 'system', content: 'Kerja di direktori project saat ini.' },
      { role: 'user', content: 'audit keamanan, cek konsistensi, cek microcopy, dan analisis performa seluruh repo ini' },
    ];
    await runTurn(cfgFor(base, { swarm: { enabled: true, maxAgents: 5 } }), messages, {
      cwd: proj, gate: gateYolo(), out: outSink(), renderer, sessionStats: stats, home,
    });
    assert.ok(maxActive >= 2, `lane jalan bersamaan (maks aktif ${maxActive})`);
    assert.strictEqual(coordinatorCalls, 2, 'koordinator: bagi lane lalu sintesis');
    const final = messages[messages.length - 1];
    assert.match(final.content, /Sintesis swarm/);
    assert.ok(notes.some(n => /swarm/i.test(n) && /keamanan/.test(n)), 'progres lane keamanan tampil: ' + notes.join(' | '));
    assert.ok(notes.some(n => /swarm/i.test(n) && /konsistensi/.test(n)), 'progres lane konsistensi tampil');
    assert.ok(stats.total >= 60, 'token koordinator + lane gabungan tercatat: ' + stats.total);
  } finally { srv.close(); }
});

test('swarm: tugas kecil dikerjakan langsung tanpa spawn; swarm off perilaku lama', async () => {
  const { runTurn } = require('../lib/agent');
  const home = tmp('keya-swarm-home-');
  const proj = tmp('keya-swarm-proj-');
  let sawSwarmInstruction = false; let requests = 0;
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    requests++;
    if (isCoordinator(body)) sawSwarmInstruction = true;
    return sse(res, [textEv('halo juga', usageEv)]);
  }));
  try {
    const notes = [];
    const renderer = {
      setStatus() {}, beginResponse() {}, text() {}, endResponse() {},
      reasoningFallback() {}, toolStart() {}, toolExec() {}, toolResult() {},
      usageDelta() {}, async usage() {}, note(t) { notes.push(t); }, flushTree() {},
    };
    const messages = [
      { role: 'system', content: 'Kerja di direktori project saat ini.' },
      { role: 'user', content: 'halo' },
    ];
    await runTurn(cfgFor(base, { swarm: { enabled: true, maxAgents: 5 } }), messages, {
      cwd: proj, gate: gateYolo(), out: outSink(), renderer, home,
    });
    assert.strictEqual(requests, 1, 'satu request, nol lane');
    assert.ok(notes.some(n => /swarm/i.test(n) && /langsung|kecil/i.test(n)),
      'dinyatakan dikerjakan langsung: ' + notes.join(' | '));
    // Swarm off: tidak ada instruksi koordinator sama sekali.
    sawSwarmInstruction = false;
    const messages2 = [
      { role: 'system', content: 'Kerja di direktori project saat ini.' },
      { role: 'user', content: 'audit keamanan, cek konsistensi, cek microcopy, dan analisis performa seluruh repo ini' },
    ];
    await runTurn(cfgFor(base, { swarm: { enabled: false, maxAgents: 5 } }), messages2, {
      cwd: proj, gate: gateYolo(), out: outSink(), renderer, home,
    });
    assert.strictEqual(sawSwarmInstruction, false, 'swarm off = tanpa instruksi koordinator');
  } finally { srv.close(); }
});

test('swarm: lane gagal tidak membunuh lane lain; laporan menyebut kegagalan', async () => {
  const { runTurn } = require('../lib/agent');
  const home = tmp('keya-swarm-home-');
  const proj = tmp('keya-swarm-proj-');
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    if (isCoordinator(body) && !hasToolResult(body)) {
      const calls = [
        { index: 0, id: 'c1', function: { name: 'spawn_agent', arguments: JSON.stringify({ lane: 'rusak', agent: 'tidak-ada', task: 'Lane rusak: kerjakan.' }) } },
        { index: 1, id: 'c2', function: { name: 'spawn_agent', arguments: JSON.stringify({ lane: 'sehat', task: 'Lane sehat: kerjakan.' }) } },
      ];
      return sse(res, [{ choices: [{ delta: { tool_calls: calls } }] }, textEv('', usageEv)]);
    }
    if (isCoordinator(body)) return sse(res, [textEv('Sintesis: satu lane gagal, satu selesai.', usageEv)]);
    return sse(res, [textEv('hasil lane sehat', usageEv)]);
  }));
  try {
    const messages = [
      { role: 'system', content: 'Kerja di direktori project saat ini.' },
      { role: 'user', content: 'audit keamanan, cek konsistensi, cek microcopy, dan analisis performa seluruh repo ini' },
    ];
    await runTurn(cfgFor(base, { swarm: { enabled: true, maxAgents: 5 } }), messages, {
      cwd: proj, gate: gateYolo(), out: outSink(), home,
    });
    const toolResults = messages.filter(m => m.role === 'tool').map(msgText);
    assert.strictEqual(toolResults.length, 2);
    assert.ok(toolResults.some(t => /tidak ditemukan|✗/.test(t)), 'lane gagal dilaporkan: ' + toolResults.join(' | '));
    assert.ok(toolResults.some(t => /hasil lane sehat/.test(t)), 'lane sehat tetap selesai');
    assert.match(messages[messages.length - 1].content, /Sintesis/);
  } finally { srv.close(); }
});

test('swarm: Ctrl+C membatalkan semua lane', async () => {
  const { runTurn } = require('../lib/agent');
  const home = tmp('keya-swarm-home-');
  const proj = tmp('keya-swarm-proj-');
  let childStarted = 0;
  const { srv, base } = await mockServer((req, res) => bodyOf(req, async (body) => {
    if (isCoordinator(body) && !hasToolResult(body)) {
      const calls = ['satu', 'dua'].map((lane, i) => ({
        index: i, id: 'c' + i,
        function: { name: 'spawn_agent', arguments: JSON.stringify({ lane, task: `Lane ${lane}: kerja lama.` }) },
      }));
      return sse(res, [{ choices: [{ delta: { tool_calls: calls } }] }, textEv('', usageEv)]);
    }
    if (isCoordinator(body)) return sse(res, [textEv('tidak boleh sampai sini', usageEv)]);
    childStarted++;
    await sleep(5000);
    if (!res.destroyed) sse(res, [textEv('terlambat', usageEv)]);
  }));
  try {
    const ctrl = new AbortController();
    const messages = [
      { role: 'system', content: 'Kerja di direktori project saat ini.' },
      { role: 'user', content: 'audit keamanan, cek konsistensi, cek microcopy, dan analisis performa seluruh repo ini' },
    ];
    const turn = runTurn(cfgFor(base, { swarm: { enabled: true, maxAgents: 5 } }), messages, {
      cwd: proj, gate: gateYolo(), out: outSink(), home, signal: ctrl.signal,
    });
    const t0 = Date.now();
    while (childStarted < 2 && Date.now() - t0 < 5000) await sleep(25);
    assert.strictEqual(childStarted, 2, 'kedua lane mulai');
    ctrl.abort();
    await assert.rejects(turn, (e) => e.name === 'AbortError');
    assert.ok(Date.now() - t0 < 4000, 'batal cepat, tidak menunggu lane selesai');
    const toolResults = messages.filter(m => m.role === 'tool');
    assert.strictEqual(toolResults.length, 2, 'kedua tool_call berpasangan hasil batal');
  } finally { srv.close(); }
});

test('swarm: budget token gabungan menghentikan lane berikut', async () => {
  const { runTurn } = require('../lib/agent');
  const home = tmp('keya-swarm-home-');
  const proj = tmp('keya-swarm-proj-');
  let childRequests = 0;
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    if (isCoordinator(body) && !hasToolResult(body)) {
      const calls = ['satu', 'dua'].map((lane, i) => ({
        index: i, id: 'c' + i,
        function: { name: 'spawn_agent', arguments: JSON.stringify({ lane, task: `Lane ${lane}: kerjakan lalu pakai tool.` }) },
      }));
      // Koordinator sendiri sudah menghabiskan hampir semua budget.
      return sse(res, [{ choices: [{ delta: { tool_calls: calls } }] },
        textEv('', { prompt_tokens: 900, completion_tokens: 90, total_tokens: 990 })]);
    }
    if (isCoordinator(body)) return sse(res, [textEv('Sintesis hemat.', usageEv)]);
    childRequests++;
    return sse(res, [textEv('hasil lane', { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 })]);
  }));
  try {
    const stats = { total: 0, byKey: {} };
    const messages = [
      { role: 'system', content: 'Kerja di direktori project saat ini.' },
      { role: 'user', content: 'audit keamanan, cek konsistensi, cek microcopy, dan analisis performa seluruh repo ini' },
    ];
    // Budget 1000: koordinator 990, lane pertama +60 melewati batas,
    // lane tidak boleh lanjut memboroskan request berikutnya diam-diam.
    await runTurn(cfgFor(base, { swarm: { enabled: true, maxAgents: 5 }, tokenBudget: 1000 }), messages, {
      cwd: proj, gate: gateYolo(), out: outSink(), home, sessionStats: stats,
    }).catch(e => {
      assert.match(e.message, /budget/i, 'berhenti karena budget gabungan: ' + e.message);
    });
    assert.ok(stats.total >= 990, 'total gabungan tercatat: ' + stats.total);
    assert.ok(childRequests <= 2, 'lane tidak beranak request tanpa batas');
  } finally { srv.close(); }
});

test('swarm: /swarm saklar tersimpan config + tampil di header; env menang', async () => {
  const home = tmp('keya-swarm-home-');
  const proj = tmp('keya-swarm-proj-');
  const { srv, base } = await mockServer((req, res) => bodyOf(req, () => sse(res, [textEv('ok', usageEv)])));
  try {
    writeFile(home, '.keya/config.json', JSON.stringify({
      activeProvider: 'satu',
      providers: { satu: { baseURL: base, apiKey: 'kunci-uji', model: 'model-utama' } },
    }, null, 2));
    const run = (input, env = {}) => {
      const r = spawnSync('node', [BIN], {
        cwd: proj, input, encoding: 'utf8', timeout: 30000,
        env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm', KEYA_MODEL: '', KEYA_PROVIDER: '', ...env },
      });
      return stripAnsi(r.stdout + r.stderr);
    };
    let out = run('/swarm\n/swarm on\n/swarm\n/tampilan header\n/exit\n');
    assert.match(out, /\[swarm\] mati/i);
    assert.match(out, /\[swarm\] aktif.*maks 5/i);
    assert.match(out, /swarm.*5/i, 'header menyebut swarm aktif + maks');
    let saved = JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
    assert.deepStrictEqual(saved.swarm, { enabled: true, maxAgents: 5 }, 'tersimpan di config');
    out = run('/swarm 3\n/swarm off\n/swarm\n/exit\n');
    assert.match(out, /maks 3/i);
    saved = JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
    assert.deepStrictEqual(saved.swarm, { enabled: false, maxAgents: 3 });
    out = run('/swarm\n/exit\n', { KEYA_SWARM: '1', KEYA_SWARM_MAX_AGENTS: '4' });
    assert.match(out, /\[swarm\] aktif.*maks 4/i, 'env KEYA_SWARM + KEYA_SWARM_MAX_AGENTS menang');
  } finally { srv.close(); }
});
