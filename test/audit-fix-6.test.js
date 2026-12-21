'use strict';
// Test audit temuan 55-61 + koreksi istilah tokens:
// 55 TOCTOU symlink (validasi fd sesudah buka, sebelum baca/potong),
// 56 file rahasia project (.env/kunci) gate kategori rahasia di
//    read/grep/@file, .env.example bebas,
// 57 arsip /compact + file sesi bebas base64 gambar,
// 58 /context menghitung skema tool / melabeli perkiraan bawah,
// 59 batas langkah: efek tool terakhir dilaporkan + langkah penutup
//    tanpa tool,
// 60 streaming: cap baris SSE/argumen + timeout absolut,
// 61 env override diterapkan ulang sesudah ganti provider.
// HOME temp diset SEBELUM require lib yang membaca path saat load.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-6-'));
process.env.HOME = tmpHome;
process.env.TERM = 'xterm';

const test = require('node:test');
const assert = require('node:assert');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function startMock(handler) {
  const server = http.createServer(handler);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}/v1` };
}
function sse(res, events) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write('data: ' + JSON.stringify(e) + '\n\n');
  res.end('data: [DONE]\n\n');
}
const textEv = (t) => ({ choices: [{ delta: { content: t } }] });
const toolEv = (id, name, args, index = 0) => ({ choices: [{ delta: { tool_calls: [{ index, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
class StubRenderer {
  constructor() { this.texts = []; this.notes = []; }
  setStatus() {} beginResponse() {} endResponse() {} reasoningFallback() {}
  text(t) { this.texts.push(t); }
  toolStart() {} toolExec() {} toolResult() {} usageDelta() {}
  note(t) { this.notes.push(t); }
  flushTree() {}
  async usage() {}
}
const GATE_YOLO = { mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' };
const mockCfg = (base, extra = {}) => ({ baseURL: base, apiKey: '', model: 'mock', provider: 'mock', ...extra });

const tools = require('../lib/tools');
const { execTool, guardPath, openGuarded, readGuardedFile, writeGuardedFile, isSecretPath } = tools;
const { checkPermission, toolCategory, runTurn, summarizeHistory } = require('../lib/agent');
const { expandAtFiles } = require('../lib/atfile');
const sessionsLib = require('../lib/sessions');
const contextLib = require('../lib/context');
const cfgLib = require('../lib/config');
const costLib = require('../lib/cost');
const ui = require('../lib/ui');

// ---------- 55: TOCTOU symlink ----------
test('55: symlink ditukar sesudah guardPath — buka fd tetap menolak target luar', () => {
  const proj = tmp('keya-55-');
  const outside = tmp('keya-55-out-');
  fs.writeFileSync(path.join(outside, 'rahasia.txt'), 'luar\n');
  fs.writeFileSync(path.join(proj, 'a.txt'), 'dalam\n');
  guardPath(proj, 'a.txt'); // validasi awal lolos (file sah)
  // Tukar jadi symlink keluar SEBELUM dibuka (jendela TOCTOU).
  fs.unlinkSync(path.join(proj, 'a.txt'));
  fs.symlinkSync(path.join(outside, 'rahasia.txt'), path.join(proj, 'a.txt'));
  assert.throws(() => readGuardedFile(proj, 'a.txt', 'utf8'), /symlink ditolak/);
  assert.throws(() => openGuarded(proj, 'a.txt', 'r'), /symlink ditolak/);
});

test('55: tulis lewat folder symlink keluar ditolak, file luar tidak disentuh; symlink dalam tetap boleh', async () => {
  const proj = tmp('keya-55b-');
  const outside = tmp('keya-55b-out-');
  fs.writeFileSync(path.join(outside, 'target.txt'), 'asli\n');
  fs.symlinkSync(outside, path.join(proj, 'keluar'));
  assert.throws(() => writeGuardedFile(proj, 'keluar/target.txt', 'timpa\n'), /symlink ditolak/);
  assert.strictEqual(fs.readFileSync(path.join(outside, 'target.txt'), 'utf8'), 'asli\n', 'isi luar tidak dipotong/ditimpa');
  assert.throws(() => writeGuardedFile(proj, 'keluar/baru.txt', 'x'), /symlink ditolak/);
  assert.ok(!fs.existsSync(path.join(outside, 'baru.txt')), 'file baru tidak tercipta di luar');
  // Symlink yang targetnya tetap di dalam project tetap diizinkan.
  fs.mkdirSync(path.join(proj, 'nyata'));
  fs.symlinkSync(path.join(proj, 'nyata'), path.join(proj, 'alias'));
  writeGuardedFile(proj, 'alias/b.txt', 'isi\n');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'nyata', 'b.txt'), 'utf8'), 'isi\n');
  const out = await execTool('read_file', { path: 'alias/b.txt' }, { cwd: proj });
  assert.match(out, /isi/);
});

// ---------- 56: file rahasia ----------
test('56: klasifikasi rahasia — .env/kunci ya, .env.example/.pub tidak', () => {
  for (const p of ['.env', '.env.local', 'config/.env.production', 'kunci.pem', 'server.key',
    'id_ed25519', 'id_rsa', 'credentials.json', 'secrets.yaml', '.npmrc', 'service-account-x.json',
    'secrets/prod.txt', '.keya/mcp.json']) {
    assert.strictEqual(isSecretPath(p), true, p);
  }
  for (const p of ['.env.example', '.env.sample', 'id_ed25519.pub', 'src/token.js',
    'secret-utils.js', 'README.md', '.env.example.local']) {
    // .env.example.local: bukan contoh murni -> rahasia (suffix bukan example)
    assert.strictEqual(isSecretPath(p), p === '.env.example.local', p);
  }
});

test('56: read_file .env ditolak tanpa izin rahasia, .env.example bebas, izin eksplisit membuka', async () => {
  const proj = tmp('keya-56-');
  fs.writeFileSync(path.join(proj, '.env'), 'KUNCI=abc123\n');
  fs.writeFileSync(path.join(proj, '.env.example'), 'KUNCI=\n');
  await assert.rejects(execTool('read_file', { path: '.env' }, { cwd: proj }), /file rahasia/);
  const contoh = await execTool('read_file', { path: '.env.example' }, { cwd: proj });
  assert.match(contoh, /KUNCI=/);
  const dibuka = await execTool('read_file', { path: '.env' }, { cwd: proj, allowSecretPaths: ['.env'] });
  assert.match(dibuka, /abc123/);
});

test('56: grep umum melewati file rahasia + catatan; grep eksplisit butuh izin', async () => {
  const proj = tmp('keya-56b-');
  fs.writeFileSync(path.join(proj, '.env'), 'KUNCI=abc123\n');
  fs.writeFileSync(path.join(proj, 'a.txt'), 'KUNCI=publik\n');
  const umum = await execTool('grep_search', { pattern: 'KUNCI' }, { cwd: proj });
  assert.match(umum, /a\.txt/);
  assert.ok(!umum.includes('abc123'), 'isi .env tidak bocor lewat grep umum');
  assert.match(umum, /file rahasia dilewati/);
  await assert.rejects(
    execTool('grep_search', { pattern: 'abc', path: '.env' }, { cwd: proj }), /file rahasia/);
  const eksplisit = await execTool('grep_search', { pattern: 'abc', path: '.env' },
    { cwd: proj, allowSecretPaths: ['.env'] });
  assert.match(eksplisit, /abc123/);
});

test('56: gate kategori rahasia — ask/plan minta izin, non-interaktif menolak, auto kategori lain tidak membuka', async () => {
  const proj = tmp('keya-56c-');
  assert.strictEqual(toolCategory('read_file', { path: '.env' }), 'rahasia');
  assert.strictEqual(toolCategory('read_file', { path: 'a.txt' }), null);
  assert.strictEqual(toolCategory('grep_search', { pattern: 'x' }), null);
  let asked = '';
  const gateAsk = { mode: 'ask', interactive: true, ask: async (s) => { asked = s; return 'y'; } };
  assert.strictEqual(await checkPermission(gateAsk, 'read_file', { path: '.env' }, proj), true);
  assert.match(asked, /RAHASIA/);
  assert.match(asked, /kategori rahasia saja/);
  const gatePlan = { mode: 'plan', interactive: true, ask: async () => 'n' };
  assert.strictEqual(await checkPermission(gatePlan, 'read_file', { path: '.env' }, proj), 'Ditolak oleh user.');
  const gatePlanNo = { mode: 'plan', interactive: false, ask: async () => 'y' };
  assert.match(await checkPermission(gatePlanNo, 'read_file', { path: '.env' }, proj), /kategori rahasia/);
  const gateAutoLain = { mode: 'ask', interactive: true, autoCats: new Set(['tulis', 'bash', 'web']), ask: async () => 'n' };
  assert.strictEqual(await checkPermission(gateAutoLain, 'read_file', { path: '.env' }, proj), 'Ditolak oleh user.');
  const gateYolo = { mode: 'yolo', interactive: false, ask: async () => 'n' };
  assert.strictEqual(await checkPermission(gateYolo, 'read_file', { path: '.env' }, proj), true);
});

test('56: @file rahasia ditolak dengan catatan, @.env.example tetap dilampirkan', () => {
  const proj = tmp('keya-56d-');
  fs.writeFileSync(path.join(proj, '.env'), 'KUNCI=abc123\n');
  fs.writeFileSync(path.join(proj, '.env.example'), 'KUNCI=\n');
  const r = expandAtFiles('cek @.env dan @.env.example ya', proj);
  assert.ok(!r.text.includes('abc123'), 'isi .env tidak masuk prompt');
  assert.match(r.text, /--- @\.env\.example ---/);
  assert.match(r.notes.join('\n'), /file rahasia, tidak dilampirkan/);
});

// ---------- 57: arsip compact bebas base64 ----------
test('57: stripImageData + serializeSession tidak menyimpan base64, riwayat asli utuh', () => {
  const b64 = 'data:image/png;base64,' + 'A'.repeat(500);
  const messages = [
    { role: 'system', content: 's' },
    { role: 'user', content: [{ type: 'text', text: 'lihat ini' }, { type: 'image_url', image_url: { url: b64 } }] },
    { role: 'assistant', content: 'oke ' + b64 },
  ];
  const clean = sessionsLib.stripImageData(messages);
  assert.ok(!JSON.stringify(clean).includes('data:image'), 'arsip bebas data URI gambar');
  assert.ok(!JSON.stringify(clean).includes('A'.repeat(100)), 'isi base64 tidak ikut');
  assert.match(clean[1].content, /gambar terlampir: 1 gambar/);
  assert.strictEqual(messages[1].content[1].type, 'image_url', 'riwayat hidup tidak diubah');
  const data = sessionsLib.serializeSession({ messages });
  assert.ok(!JSON.stringify(data).includes('data:image'), 'file sesi + snapshot bebas data URI gambar');
});

test('57: transkrip ringkasan /compact tidak mengirim base64 / [object Object]', async () => {
  let body = '';
  const { server, base } = await startMock((req, res) => {
    req.on('data', c => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ringkasan' } }] }));
    });
  });
  try {
    const head = [
      { role: 'user', content: [{ type: 'text', text: 'lihat' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
      { role: 'assistant', content: 'siap' },
    ];
    const out = await summarizeHistory(mockCfg(base), head);
    assert.strictEqual(out, 'ringkasan');
    assert.ok(!body.includes('base64'), 'base64 tidak dikirim ulang');
    assert.ok(!body.includes('[object Object]'));
    assert.match(body, /gambar terlampir: 1 gambar/);
  } finally { server.close(); }
});

// ---------- 58: /context skema tool ----------
test('58: /context menghitung skema tool; tanpa daftar dilabeli perkiraan bawah', () => {
  const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'halo' }];
  const defs = tools.toolDefsFor({});
  const a = contextLib.analyzeContext({ messages, toolDefs: defs });
  const schema = a.categories.find(c => c.key === 'toolSchema');
  assert.ok(schema && schema.tokens > 1000, 'skema tool terhitung: ' + JSON.stringify(schema));
  assert.strictEqual(a.toolSchemaCounted, true);
  assert.match(contextLib.formatContext(a, {}), /skema tool \(\d+\)\s+~\S+ tokens/);
  const b = contextLib.analyzeContext({ messages });
  assert.strictEqual(b.toolSchemaCounted, false);
  assert.ok(b.total < a.total, 'tanpa skema total lebih kecil (itulah yang dulu disembunyikan)');
  assert.match(contextLib.formatContext(b, {}), /perkiraan bawah/);
});

// ---------- 59: batas langkah + penutup ----------
test('59: mentok batas — efek tool terakhir dilaporkan + langkah penutup tanpa tool merangkum', async () => {
  const proj = tmp('keya-59-');
  fs.writeFileSync(path.join(proj, 't.txt'), 'isi penting\n');
  const bodies = [];
  let n = 0;
  const { server, base } = await startMock((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      n++;
      bodies.push(JSON.parse(body));
      if (n <= 2) sse(res, [toolEv('c' + n, 'read_file', { path: 't.txt' })]);
      else sse(res, [textEv('Ringkasan penutup: t.txt sudah dibaca, tugas belum selesai.')]);
    });
  });
  try {
    const r = new StubRenderer();
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'baca terus' }];
    await runTurn(mockCfg(base), messages, { cwd: proj, gate: GATE_YOLO, renderer: r, maxSteps: 2 });
    assert.strictEqual(n, 3, '2 langkah tool + 1 penutup');
    assert.ok(bodies[0].tools && bodies[0].tools.length, 'langkah tool membawa skema tool');
    assert.ok(!bodies[2].tools, 'langkah penutup TANPA tool');
    assert.match(r.notes.join('\n'), /Batas 2 langkah tercapai/);
    assert.match(r.notes.join('\n'), /Tool terakhir: read_file ✓/);
    assert.match(r.texts.join(''), /Ringkasan penutup/);
    assert.strictEqual(messages[messages.length - 1].role, 'assistant');
    assert.match(messages[messages.length - 1].content, /Ringkasan penutup/);
  } finally { server.close(); }
});

test('59: penutup gagal/kosong dicatat jujur, giliran tidak jatuh', async () => {
  const proj = tmp('keya-59b-');
  fs.writeFileSync(path.join(proj, 't.txt'), 'isi\n');
  let n = 0;
  const { server, base } = await startMock((req, res) => {
    req.resume();
    req.on('end', () => {
      n++;
      if (n <= 1) sse(res, [toolEv('c1', 'read_file', { path: 't.txt' })]);
      else { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('upstream mati'); }
    });
  });
  try {
    const r = new StubRenderer();
    const messages = [{ role: 'user', content: 'baca' }];
    await runTurn(mockCfg(base), messages, { cwd: proj, gate: GATE_YOLO, renderer: r, maxSteps: 1 });
    assert.strictEqual(n, 2, '1 langkah tool + 1 penutup yang gagal');
    assert.match(r.notes.join('\n'), /Tool terakhir: read_file ✓/);
    assert.match(r.notes.join('\n'), /langkah penutup gagal/);
  } finally { server.close(); }
});

// ---------- 60: cap streaming + timeout absolut ----------
test('60: baris SSE raksasa tanpa newline dihentikan cap, bukan buffer tanpa batas', async () => {
  const proj = tmp('keya-60-');
  const { server, base } = await startMock((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + 'x'.repeat(1200 * 1024)); // > cap 1MB, tanpa newline
      setTimeout(() => { try { res.end(); } catch {} }, 2000).unref();
    });
  });
  try {
    await assert.rejects(
      runTurn(mockCfg(base), [{ role: 'user', content: 'x' }], { cwd: proj, gate: GATE_YOLO, renderer: new StubRenderer() }),
      /batas streaming/);
  } finally { server.close(); }
});

test('60: argumen tool raksasa dihentikan cap per tool call', async () => {
  const proj = tmp('keya-60b-');
  const chunk = 'y'.repeat(512 * 1024);
  const { server, base } = await startMock((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (let i = 0; i < 9; i++) {
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: i === 0 ? 'bash' : '', arguments: chunk } }] } }] }) + '\n\n');
      }
      res.end('data: [DONE]\n\n');
    });
  });
  try {
    await assert.rejects(
      runTurn(mockCfg(base), [{ role: 'user', content: 'x' }], { cwd: proj, gate: GATE_YOLO, renderer: new StubRenderer() }),
      /batas streaming: argumen satu tool call/);
  } finally { server.close(); }
});

test('60: timeout absolut menghentikan tetesan berkala yang menahan timeout diam', async () => {
  const proj = tmp('keya-60c-');
  const prevAbs = process.env.KEYA_STREAM_TIMEOUT_MS;
  const prevIdle = process.env.KEYA_IDLE_TIMEOUT_MS;
  process.env.KEYA_STREAM_TIMEOUT_MS = '400';
  process.env.KEYA_IDLE_TIMEOUT_MS = '60000';
  const { server, base } = await startMock((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const iv = setInterval(() => {
        try { res.write('data: ' + JSON.stringify(textEv('.')) + '\n\n'); } catch { clearInterval(iv); }
      }, 50);
      res.on('close', () => clearInterval(iv));
      setTimeout(() => { clearInterval(iv); try { res.end(); } catch {} }, 5000).unref();
    });
  });
  try {
    const t0 = Date.now();
    await assert.rejects(
      runTurn(mockCfg(base), [{ role: 'user', content: 'x' }], { cwd: proj, gate: GATE_YOLO, renderer: new StubRenderer() }),
      /batas waktu absolut/);
    assert.ok(Date.now() - t0 < 3000, 'berhenti karena timeout absolut, bukan menunggu tetesan selesai');
  } finally {
    server.close();
    if (prevAbs === undefined) delete process.env.KEYA_STREAM_TIMEOUT_MS; else process.env.KEYA_STREAM_TIMEOUT_MS = prevAbs;
    if (prevIdle === undefined) delete process.env.KEYA_IDLE_TIMEOUT_MS; else process.env.KEYA_IDLE_TIMEOUT_MS = prevIdle;
  }
});

// ---------- 61: env override ganti provider ----------
test('61: applyEnvOverrides menimpa baseURL/key/model, opsi model eksplisit dihormati', () => {
  const prev = { ...process.env };
  process.env.KEYA_BASE_URL = 'https://env.example.com/v1/';
  process.env.KEYA_API_KEY = 'kunci-env';
  process.env.KEYA_MODEL = 'model-env';
  try {
    const cfg = { baseURL: 'https://store.example.com/v1', apiKey: 'kunci-store', model: 'model-store' };
    const applied = cfgLib.applyEnvOverrides(cfg);
    assert.deepStrictEqual(applied, ['KEYA_BASE_URL', 'KEYA_API_KEY', 'KEYA_MODEL']);
    assert.strictEqual(cfg.baseURL, 'https://env.example.com/v1');
    assert.strictEqual(cfg.apiKey, 'kunci-env');
    assert.strictEqual(cfg.model, 'model-env');
    const cfg2 = { baseURL: 'x', apiKey: 'y', model: 'model-eksplisit' };
    cfgLib.applyEnvOverrides(cfg2, { model: false });
    assert.strictEqual(cfg2.model, 'model-eksplisit');
  } finally {
    for (const k of ['KEYA_BASE_URL', 'KEYA_API_KEY', 'KEYA_MODEL']) {
      if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
    }
  }
});

test('61: /provider di REPL menerapkan ulang env + menyebutnya jujur', async () => {
  const home = tmp('keya-61-home-');
  const proj = tmp('keya-61-');
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: {
      satu: { baseURL: 'https://satu.example.com/v1', apiKey: 'k1', model: 'model-satu' },
      dua: { baseURL: 'https://dua.example.com/v1', apiKey: 'k2', model: 'model-dua' },
    },
  }));
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'keya.js')], {
    cwd: proj,
    env: {
      ...process.env, HOME: home, TERM: 'xterm', NO_COLOR: '1', KEYA_NO_ANIM: '1',
      KEYA_BASE_URL: 'https://env.example.com/v1', KEYA_API_KEY: 'kunci-env', KEYA_MODEL: 'model-env',
    },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  child.stdin.write('/provider dua\n');
  await sleep(600);
  child.stdin.write('/exit\n');
  await Promise.race([new Promise(r => child.on('close', r)), sleep(5000).then(() => child.kill())]);
  const flat = out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  assert.match(flat, /provider aktif: dua · model model-env/, flat);
  assert.match(flat, /env KEYA_BASE_URL\/KEYA_API_KEY\/KEYA_MODEL tetap menang sesi ini/, flat);
});

// ---------- koreksi 53: tokens ----------
test('53: tampilan pengguna memakai "tokens" (kotak selesai, /cost)', () => {
  const box = ui.turnDoneBox({ model: 'm', provider: 'p', messages: 2, total: 12345, steps: 1, dur: '1.0' }, 68);
  assert.match(box, /total 12\.345 tokens/);
  const stats = costLib.newCostStats();
  costLib.recordCost(stats, { provider: 'p', model: 'm' }, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
  const txt = costLib.formatCost(stats);
  assert.match(txt, /Tokens sesi ini per model/);
  assert.match(txt, /TOTAL sesi: 15 tokens/);
});
