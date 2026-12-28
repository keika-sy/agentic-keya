'use strict';
// Test audit temuan 25-38: izin file session/history/undo, redaksi+timeout
// /doctor, cost usage kosong/negatif, batas /expand, strip reasoning
// case/atribut/nesting/contoh sah, ID tool duplikat, token tempelan
// sekali pakai, PromptSession UTF-8 + daftar kosong, batas ask_user,
// checkpoint auto skipped + sapu yatim, reset state /clear//resume,
// Ctrl+C antrean/slash/askContinue, save session saat abort/error,
// nama generik di fixture.
// HOME temp diset SEBELUM require lib yang reading path saat load.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-5-'));
process.env.HOME = tmpHome;
process.env.TERM = 'xterm';

const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const modeOf = (p) => fs.statSync(p).mode & 0o777;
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

// Jalankan bin/keya.js mode pipa dengan HOME + cwd temp.
function spawnKeya({ home, cwd, base, env = {} }) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'keya.js')], {
    cwd,
    env: {
      ...process.env, HOME: home, TERM: 'xterm', NO_COLOR: '1', KEYA_NO_ANIM: '1',
      KEYA_BASE_URL: base || 'http://127.0.0.1:9/v1', KEYA_API_KEY: '', KEYA_MODEL: 'model-x',
      ...env,
    },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  const exited = new Promise(res => child.on('exit', res));
  return { child, exited, out: () => out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '') };
}
async function waitFor(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(50); }
  return fn();
}

// ---------- 25: izin file session/history/undo ----------
test('25: session/history 0600 + folder 0700 (folder lama 755 diperketat), tanpa tmp tertinggal', async () => {
  const home = tmp('keya-25-home-');
  const cwd = tmp('keya-25-proj-');
  const sessionsDir = path.join(home, '.keya', 'sessions');
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.chmodSync(path.join(home, '.keya'), 0o755);
  fs.chmodSync(sessionsDir, 0o755);
  fs.writeFileSync(path.join(home, '.keya', 'history'), 'lama\n');
  fs.chmodSync(path.join(home, '.keya', 'history'), 0o644);

  const mock = await startMock((req, res) => {
    if (!req.url.includes('chat/completions')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    sse(res, [textEv('halo juga')]);
  });
  const { child, exited } = spawnKeya({ home, cwd, base: mock.base });
  child.stdin.write('halo\n/exit\n');
  child.stdin.end();
  await exited;
  mock.server.close();

  assert.strictEqual(modeOf(path.join(home, '.keya')), 0o700);
  assert.strictEqual(modeOf(sessionsDir), 0o700);
  assert.strictEqual(modeOf(path.join(home, '.keya', 'history')), 0o600);
  const files = fs.readdirSync(sessionsDir);
  assert.ok(files.some(f => f.endsWith('.json')), files.join(','));
  assert.ok(!files.some(f => f.includes('.tmp-')), 'tmp atomik tertinggal: ' + files.join(','));
  for (const f of files) assert.strictEqual(modeOf(path.join(sessionsDir, f)), 0o600, f);
});

test('25: undo folder lama 755 diperketat, stack+backup 0600', () => {
  const undo = require('../lib/undo');
  const cwd = tmp('keya-25-undo-');
  fs.mkdirSync(undo.UNDO_DIR, { recursive: true });
  fs.chmodSync(undo.UNDO_DIR, 0o755);
  undo.pushUndo(cwd, 'a.txt', 'isi lama', 'isi baru');
  assert.strictEqual(modeOf(undo.UNDO_DIR), 0o700);
  assert.strictEqual(modeOf(undo.stackPath(cwd)), 0o600);
  const stack = undo.readStack(cwd);
  assert.strictEqual(modeOf(path.join(undo.UNDO_DIR, stack.entries[0].backup)), 0o600);
});

// ---------- 26: /doctor redaksi + timeout ----------
test('26: /doctor meredaksi userinfo baseURL + error, fetch menggantung kena timeout', async () => {
  const { runDoctor } = require('../lib/doctor');
  const cfg = { provider: 'prov', baseURL: 'https://user:rahasia@host.example/v1', apiKey: 'k', model: 'model-x' };
  let r = await runDoctor({
    cfg, cwd: tmp('keya-26-'),
    fetchModelsImpl: async () => { throw new Error('failed https://user:rahasia@host.example/v1/models'); },
  });
  assert.ok(!r.text.includes('rahasia'), r.text);
  assert.ok(r.text.includes('https://***@host.example/v1'), r.text);

  const t0 = Date.now();
  r = await runDoctor({ cfg, cwd: tmp('keya-26b-'), timeoutMs: 120, fetchModelsImpl: () => new Promise(() => {}) });
  assert.ok(Date.now() - t0 < 3000, 'doctor menggantung');
  assert.match(r.text, /batas waktu 0,1s/);
});

// ---------- 27: cost usage kosong/negatif ----------
test('27: usage:{} jadi perkiraan, angka negatif/NaN di-clamp >= 0', () => {
  const cost = require('../lib/cost');
  const s = cost.newCostStats();
  cost.recordCost(s, { provider: 'p', model: 'm' }, {}, { input: 10, output: 5 });
  let row = Object.values(s.byKey)[0];
  assert.strictEqual(row.total, 15);
  assert.strictEqual(row.estimated, 1);
  cost.recordCost(s, { provider: 'p', model: 'm' },
    { prompt_tokens: -100, completion_tokens: NaN, total_tokens: -5 }, { input: 999, output: 999 });
  row = Object.values(s.byKey)[0];
  assert.strictEqual(row.total, 15, 'negatif tidak mengurangi total, perkiraan tidak ikut');
  assert.strictEqual(s.total, 15);
  cost.recordCost(s, { provider: 'p', model: 'm' }, { prompt_tokens: 7, completion_tokens: 3 });
  assert.strictEqual(Object.values(s.byKey)[0].total, 25);
});

// ---------- 28: batas /expand ----------
test('28: expandDiffData/Text dibatasi lines+byte dengan penanda jujur', () => {
  const { expandDiffData, expandDiffText, mergeExpandDiff, EXPAND_MAX_LINES } = require('../lib/agent');
  const big = Array.from({ length: 5000 }, (_, i) => 'lines ' + i).join('\n');
  const d = expandDiffData('write_file', { path: 'big.js', content: big }, { oldContent: null });
  assert.strictEqual(d.lines.length, EXPAND_MAX_LINES);
  assert.strictEqual(d.hidden, 3000);
  assert.strictEqual(d.add, 5000, 'hitungan asli tetap jujur');
  const text = expandDiffText([d], '', { width: 60, plain: true });
  assert.match(text, /3\.000 lines diff tersembunyi tidak ditampilkan/);
  assert.ok(text.split('\n').length <= EXPAND_MAX_LINES + 2);

  const long = expandDiffData('write_file', { path: 'x.js', content: 'x'.repeat(400000) }, { oldContent: null });
  assert.ok(long.lines[0].length <= 256 * 1024);
  assert.match(expandDiffText([long], '', { width: 60, plain: true }), /lines sangat panjang dipotong/);

  const merged = expandDiffData('write_file', { path: 'big.js', content: big }, { oldContent: null });
  mergeExpandDiff(merged, d);
  assert.ok(merged.lines.length <= EXPAND_MAX_LINES, 'gabungan edit tetap berbatas');
  assert.ok(merged.hidden >= 3000);
});

// ---------- 29: strip reasoning ----------
test('29: <THINK>/atribut/nesting dibuang, contoh tengah teks + blok kode dipertahankan', () => {
  const { stripThinkBlocks, ThinkStripper } = require('../lib/agent');
  assert.strictEqual(stripThinkBlocks('<THINK>rahasia</THINK>halo'), 'halo');
  assert.strictEqual(stripThinkBlocks('<think type="x">rahasia</think>halo'), 'halo');
  assert.strictEqual(stripThinkBlocks('<think>a<think>b</think>c</think>halo'), 'halo');
  assert.strictEqual(stripThinkBlocks('<think>a<thinking>b</thinking>c</think>halo'), 'halo');
  assert.strictEqual(stripThinkBlocks('pakai tag <think>contoh</think> buat reasoning'),
    'pakai tag <think>contoh</think> buat reasoning');
  assert.strictEqual(stripThinkBlocks('```\n<think>contoh kode</think>\n```\nberes'),
    '```\n<think>contoh kode</think>\n```\nberes');
  // Streaming per karakter: tag terpotong antar chunk tetap dikenali.
  const st = new ThinkStripper();
  let out = '';
  for (const ch of '<THINK a="1">x<think>y</think>z</THINK>halo') out += st.push(ch);
  out += st.flush();
  assert.strictEqual(out, 'halo');
  assert.strictEqual(st.stripped, 'xyz');
});

// ---------- 30: ID tool call duplikat ----------
test('30: ID tool call duplikat diberi sufiks unik, hasil berpasangan', async () => {
  const { runTurn } = require('../lib/agent');
  const cwd = tmp('keya-30-');
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'isi');
  let n = 0;
  const { server, base } = await startMock((req, res) => {
    req.resume();
    n++;
    if (n === 1) sse(res, [toolEv('sama', 'read_file', { path: 'a.txt' }, 0), toolEv('sama', 'read_file', { path: 'a.txt' }, 1)]);
    else sse(res, [textEv('beres')]);
  });
  try {
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'baca' }];
    await runTurn(mockCfg(base), messages, { cwd, gate: GATE_YOLO, renderer: new StubRenderer() });
    const asst = messages.find(m => m.role === 'assistant' && m.tool_calls);
    const ids = asst.tool_calls.map(c => c.id);
    assert.strictEqual(new Set(ids).size, 2, ids.join(','));
    const toolIds = messages.filter(m => m.role === 'tool').map(m => m.tool_call_id);
    assert.deepStrictEqual(toolIds.sort(), ids.sort());
  } finally { server.close(); }
});

// ---------- 31: token tempelan sekali pakai ----------
test('31: token tempelan habis sesudah sekali kirim, isi literal tidak expand ulang', () => {
  const { InputTransformer } = require('../lib/multiline');
  const tr = new InputTransformer();
  const isi = Array.from({ length: 10 }, (_, i) => `lines ${i} ⏎ [tempelan 9 lines #99]`).join('\n');
  const token = tr.feed('\x1b[200~' + isi + '\x1b[201~');
  assert.match(token, /^\[tempelan 10 lines #1\]$/);
  assert.strictEqual(tr.restore('cek ' + token), 'cek ' + isi, 'placeholder/token di dalam isi tetap literal');
  assert.strictEqual(tr.restore('lagi ' + token), 'lagi ' + token, 'token kedua kali tidak expand');
});

// ---------- 32: PromptSession UTF-8 + daftar kosong ----------
test('32: UTF-8 terpotong antar chunk utuh, selectList/choice kosong tidak crash', async () => {
  const { PromptSession } = require('../lib/prompt');
  const ask = require('../lib/ask');
  const input = new EventEmitter();
  input.isTTY = true; input.setRawMode = () => {}; input.resume = () => {}; input.pause = () => {};
  const session = new PromptSession({ input, output: { write() {}, columns: 80, isTTY: true } });
  const buf = Buffer.from('😀éx', 'utf8');
  session.feed(buf.slice(0, 2));
  session.feed(buf.slice(2, 5));
  session.feed(buf.slice(5));
  assert.deepStrictEqual(session.keys.map(k => k.ch), ['😀', 'é', 'x']);
  await assert.rejects(session.selectList({ title: 'Kosong', items: [] }), /kosong/);
  const st = ask.createChoiceState({ question: 'q', options: [], allowOther: false, multi: false });
  ask.choiceKey(st, { type: 'down' });
  assert.deepStrictEqual(st.done, { cancelled: true });
  assert.ok(ask.choiceLines(st).length >= 1);
});

// ---------- 33: ask_user raksasa + escape ----------
test('33: ask_user dibatasi panjang, escape sequence dibuang utuh', () => {
  const ask = require('../lib/ask');
  const spec = ask.validateAskUser({
    question: 'Q'.repeat(5000) + ' \x1b[31mmerah\x1b[0m',
    options: [{ label: 'A'.repeat(500), description: 'D'.repeat(2000) }, 'b'],
  });
  assert.ok(spec.question.length <= ask.ASK_MAX_QUESTION);
  assert.ok(spec.options[0].label.length <= ask.ASK_MAX_LABEL);
  assert.ok(spec.options[0].description.length <= ask.ASK_MAX_DESCRIPTION);
  assert.ok(!spec.question.includes('[31m') && !spec.question.includes('\x1b'));
  assert.ok(spec.question.endsWith('…'));
});

// ---------- 34: checkpoint auto skipped + sapu yatim ----------
test('34: folder checkpoint yatim tua disapu, segar+sah dibiarkan; skipped tercatat', () => {
  const cp = require('../lib/checkpoint');
  const cwd = tmp('keya-34-');
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'isi');
  const sah = cp.snapshotPaths(cwd, ['a.txt'], { name: 'sah' }).manifest;
  assert.ok(sah);
  const orphanOld = path.join(cp.checkpointsDir(), '20200101-000000-abcd');
  const orphanFresh = path.join(cp.checkpointsDir(), '20200102-000000-abcd');
  fs.mkdirSync(path.join(orphanOld, 'files'), { recursive: true });
  fs.mkdirSync(path.join(orphanFresh, 'files'), { recursive: true });
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(orphanOld, old, old);
  const swept = cp.sweepOrphanCheckpoints(new Set([sah.id]));
  assert.strictEqual(swept, 1);
  assert.ok(!fs.existsSync(orphanOld), 'yatim tua disapu');
  assert.ok(fs.existsSync(orphanFresh), 'yatim segar dibiarkan (mungkin proses lain)');
  assert.ok(cp.readManifest(sah.id), 'checkpoint sah utuh');
  fs.rmSync(orphanFresh, { recursive: true, force: true });

  // File >10MB: skipped tercatat di manifest (note auto menyebutnya).
  const big = cp.createCheckpoint({
    cwd, auto: true,
    entries: [{ path: 'a.txt', content: 'isi' }, { path: 'big.bin', content: Buffer.alloc(11 * 1024 * 1024) }],
  });
  assert.strictEqual(big.files.length, 1);
  assert.strictEqual(big.skipped.length, 1);
  assert.match(big.skipped[0], /big\.bin/);
});

// ---------- 35: reset state session ----------
test('35: resetSessionScopedState membersihkan auto kategori, readCache, diff', () => {
  const { resetSessionScopedState } = require('../lib/sessions');
  const ctx = {
    gate: { auto: true, autoCats: new Set(['bash', 'tulis']) },
    readCache: new Map([['a.txt', {}]]),
    lastDiff: [{ path: 'a.txt' }],
    lastDiffs: [{ path: 'a.txt', lines: [] }],
  };
  resetSessionScopedState(ctx);
  assert.strictEqual(ctx.gate.auto, false);
  assert.strictEqual(ctx.gate.autoCats.size, 0);
  assert.strictEqual(ctx.readCache.size, 0);
  assert.strictEqual(ctx.lastDiff, null);
  assert.deepStrictEqual(ctx.lastDiffs, []);
});

// ---------- 36+37: Ctrl+C antrean + save session/cost saat abort ----------
test('36+37: Ctrl+C membuang antrean, session+cost tetap tersimpan sesudah abort', async () => {
  const home = tmp('keya-3637-home-');
  const cwd = tmp('keya-3637-proj-');
  let requests = 0;
  const { server, base } = await startMock((req, res) => {
    req.resume();
    requests++;
    // Gantung: tidak pernah membalas — Ctrl+C yang mengakhiri.
  });
  try {
    const { child, exited, out } = spawnKeya({ home, cwd, base });
    child.stdin.write('halo pertama\n');
    assert.ok(await waitFor(() => requests >= 1), 'request pertama tidak jalan');
    child.stdin.write('antre-jangan-jalan\n');
    await sleep(200);
    child.kill('SIGINT');
    assert.ok(await waitFor(() => /dibatalkan/.test(out())), out());
    child.stdin.write('/cost\n/exit\n');
    child.stdin.end();
    await exited;
    assert.strictEqual(requests, 1, 'lines antrean tidak boleh jalan sesudah Ctrl+C');
    assert.match(out(), /antrean dibuang/);
    const sessionsDir = path.join(home, '.keya', 'sessions');
    const files = fs.readdirSync(sessionsDir).filter(f => f.endsWith('.json'));
    assert.strictEqual(files.length, 1, files.join(','));
    const data = JSON.parse(fs.readFileSync(path.join(sessionsDir, files[0]), 'utf8'));
    assert.ok(JSON.stringify(data).includes('halo pertama'), 'session abort tersimpan');
    assert.ok(fs.existsSync(path.join(sessionsDir, files[0] + '.cost')), 'cost sidecar tersimpan');
    assert.match(out(), /\[cost\]|Tokens session/);
  } finally { if (server.closeAllConnections) server.closeAllConnections(); server.close(); }
});

test('36: askContinue Ctrl+C tidak bocor menelan lines berikutnya', async () => {
  const home = tmp('keya-36-home-');
  const cwd = tmp('keya-36-proj-');
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'isi');
  let n = 0;
  const { server, base } = await startMock((req, res) => {
    req.resume();
    n++;
    sse(res, [toolEv('c' + n, 'read_file', { path: 'a.txt' }), { choices: [], usage: { total_tokens: 5 } }]);
  });
  try {
    const { child, exited, out } = spawnKeya({ home, cwd, base, env: { KEYA_MAX_STEPS: '1' } });
    child.stdin.write('baca terus\n');
    assert.ok(await waitFor(() => /Lanjut 1 steps lagi/.test(out())), out());
    child.kill('SIGINT');
    await sleep(400);
    child.stdin.write('/cost\n/exit\n');
    child.stdin.end();
    await exited;
    assert.match(out(), /Tokens session ini per model/, '/cost tertelan waiter askContinue:\n' + out());
  } finally { server.close(); }
});

// ---------- 38: fixture generik ----------
test('38: komentar ui.js + fixture box.test.js tanpa nama provider/model pribadi', () => {
  // Nama generik yang dipakai sekarang; pola lama tidak ditulis di sini.
  const uiSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'ui.js'), 'utf8');
  const boxSrc = fs.readFileSync(path.join(__dirname, 'box.test.js'), 'utf8');
  assert.ok(uiSrc.includes('model-x · prov'));
  assert.ok(boxSrc.includes("provider: 'prov'"));
  assert.ok(boxSrc.includes("model: 'model-x'"));
});

test('36: Ctrl+C membatalkan slash async (/doctor) + antrean, bukan quit proses', async () => {
  const home = tmp('keya-36s-home-');
  const cwd = tmp('keya-36s-proj-');
  let modelsReq = 0;
  const { server, base } = await startMock((req, res) => {
    req.resume();
    if (req.url.includes('/models')) { modelsReq++; return; } // gantung
    sse(res, [textEv('tidak boleh jalan')]);
  });
  try {
    const { child, exited, out } = spawnKeya({ home, cwd, base });
    child.stdin.write('/doctor\n');
    assert.ok(await waitFor(() => modelsReq >= 1), 'doctor tidak fetch');
    child.stdin.write('halo-antre\n');
    await sleep(200);
    const t0 = Date.now();
    child.kill('SIGINT');
    assert.ok(await waitFor(() => /dibatalkan/.test(out()), 4000), out());
    assert.ok(Date.now() - t0 < 4000, 'doctor tidak cancel cepat (timeout 5s?)');
    child.stdin.write('/exit\n');
    child.stdin.end();
    await exited;
    assert.ok(!out().includes('tidak boleh jalan'), 'antrean slash jalan sesudah Ctrl+C');
  } finally { if (server.closeAllConnections) server.closeAllConnections(); server.close(); }
});

test('37: error provider pun menyimpan session+cost', async () => {
  const home = tmp('keya-37-home-');
  const cwd = tmp('keya-37-proj-');
  const { server, base } = await startMock((req, res) => {
    req.resume();
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('upstream mati');
  });
  try {
    const { child, exited, out } = spawnKeya({ home, cwd, base });
    child.stdin.write('halo error\n/exit\n');
    child.stdin.end();
    await exited;
    assert.match(out(), /Server provider bermasalah \(HTTP 500\)/);
    const sessionsDir = path.join(home, '.keya', 'sessions');
    const files = fs.readdirSync(sessionsDir).filter(f => f.endsWith('.json'));
    assert.strictEqual(files.length, 1, files.join(','));
    assert.ok(JSON.stringify(JSON.parse(fs.readFileSync(path.join(sessionsDir, files[0]), 'utf8'))).includes('halo error'));
    assert.ok(fs.existsSync(path.join(sessionsDir, files[0] + '.cost')));
  } finally { server.close(); }
});

test('34: note checkpoint otomatis menyebut file skipped (>10MB)', async () => {
  const { runTurn } = require('../lib/agent');
  const cwd = tmp('keya-34auto-');
  fs.writeFileSync(path.join(cwd, 'big.txt'), 'x'.repeat(11 * 1024 * 1024));
  for (const f of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(cwd, f), 'lama');
  const targets = ['big.txt', 'a.txt', 'b.txt', 'c.txt'];
  let n = 0;
  const { server, base } = await startMock((req, res) => {
    req.resume();
    n++;
    if (n <= targets.length) sse(res, [toolEv('c' + n, 'write_file', { path: targets[n - 1], content: 'baru' })]);
    else sse(res, [textEv('beres')]);
  });
  try {
    const r = new StubRenderer();
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'edit semua' }];
    await runTurn(mockCfg(base), messages, { cwd, gate: GATE_YOLO, renderer: r });
    const note = r.notes.find(t => t.includes('checkpoint otomatis'));
    assert.ok(note, r.notes.join(' | '));
    assert.match(note, /TIDAK ikut tersimpan/);
    assert.match(note, /big\.txt/);
  } finally { server.close(); }
});
