'use strict';
// Test regresi audit v0.10.0 -> hardening v0.11.0. HOME temp diset SEBELUM
// require modul yang membaca os.homedir() saat load (undo/config).
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-'));
process.env.HOME = tmpHome;
delete process.env.KEYA_NO_BAR;
process.env.TERM = 'xterm';

const test = require('node:test');
const assert = require('node:assert');
const { execTool, summarize, runBash } = require('../lib/tools');
const { runTurn, fetchModels, toolChild } = require('../lib/agent');
const { pushUndo, readStack, sessionChanges, revertPath, UNDO_DIR } = require('../lib/undo');
const cfgLib = require('../lib/config');
const ui = require('../lib/ui');
const { Tui } = require('../lib/tui');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function proj() { return fs.mkdtempSync(path.join(os.tmpdir(), 'keya-hard-')); }

// --- Mock provider OpenAI-compatible (SSE) ---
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
const toolEv = (index, id, name, args) => ({
  choices: [{ delta: { tool_calls: [{ ...(index != null ? { index } : {}), ...(id ? { id } : {}), function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } }] } }],
});
const textEv = (t) => ({ choices: [{ delta: { content: t } }] });
const usageEv = () => ({ choices: [], usage: { total_tokens: 5, prompt_tokens: 3, completion_tokens: 2 } });
const GATE_YOLO = { mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' };
const mockCfg = (base) => ({ baseURL: base, apiKey: '', model: 'mock', provider: 'mock' });

class StubRenderer {
  constructor(onToolResult) { this.onToolResult = onToolResult; this.toolResults = []; }
  setStatus() {}
  beginResponse() {}
  text() {}
  endResponse() {}
  reasoningFallback() {}
  toolStart() {}
  toolExec() {}
  toolResult(name, result, isErr) { this.toolResults.push({ name, result, isErr }); if (this.onToolResult) this.onToolResult(name, result, isErr); }
  usageDelta() {}
  async usage() {}
}

// ---------- K1: edit_file literal, pola $ tidak ditafsir ----------
test('K1: edit_file dengan new_string berisi $& $\' $1 menulis persis literal', async () => {
  const cwd = proj();
  const f = path.join(cwd, 'a.js');
  fs.writeFileSync(f, 'const x = OLD;\n');
  const newStr = "pre $& mid $' post $1 end $`";
  // Preview gate (summarize) juga harus literal:
  const prev = summarize('edit_file', { path: 'a.js', old_string: 'OLD', new_string: newStr }, cwd);
  assert.ok(prev.includes(newStr), 'preview diff harus memuat new_string literal');
  const out = await execTool('edit_file', { path: 'a.js', old_string: 'OLD', new_string: newStr }, { cwd });
  assert.match(out, /^OK:/);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'const x = ' + newStr + ';\n');
});

test('K1: toolChild edit_file menghitung diff dari penggantian literal', () => {
  const child = toolChild('edit_file', { old_string: 'OLD', new_string: '$&' }, 'OK: a diedit', false, { oldContent: 'x OLD y' });
  assert.strictEqual(child, '+1 −1 baris');
});

// ---------- R1: validasi argumen wajib ----------
test('R1: write_file tanpa content -> error jelas, file TIDAK tercipta', async () => {
  const cwd = proj();
  await assert.rejects(execTool('write_file', { path: 'x.txt' }, { cwd }), /argumen tidak valid.*content/);
  assert.strictEqual(fs.existsSync(path.join(cwd, 'x.txt')), false);
  await assert.rejects(execTool('write_file', { path: 'x.txt', content: 42 }, { cwd }), /content/);
  // content '' tetap sah (file kosong disengaja):
  const ok = await execTool('write_file', { path: 'kosong.txt', content: '' }, { cwd });
  assert.match(ok, /^OK:/);
  assert.strictEqual(fs.readFileSync(path.join(cwd, 'kosong.txt'), 'utf8'), '');
});

test('R1: bash tanpa command & edit_file tanpa new_string -> error jelas', async () => {
  const cwd = proj();
  await assert.rejects(execTool('bash', {}, { cwd }), /command/);
  await assert.rejects(execTool('edit_file', { path: 'a.txt', old_string: 'x' }, { cwd }), /new_string/);
  await assert.rejects(execTool('read_file', {}, { cwd }), /path/);
  await assert.rejects(execTool('grep_search', {}, { cwd }), /pattern/);
});

// ---------- T2: Ctrl+C membunuh proses anak bash ----------
test('T2: runBash dengan AbortSignal — sleep 5 mati < 3 detik sesudah abort', async () => {
  const cwd = proj();
  const ctrl = new AbortController();
  const t0 = Date.now();
  const p = runBash(cwd, 'sleep 5', 60, ctrl.signal);
  setTimeout(() => ctrl.abort(), 150);
  const out = await p;
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 3000, `bash harus mati cepat sesudah abort, aktual ${elapsed}ms`);
  assert.match(out, /ABORT_ERR|timeout\/killed/);
});

// ---------- T1: abort menghentikan loop tool ----------
test('T1: abort sesudah tool ke-1 -> tool ke-2 TIDAK dieksekusi', async () => {
  const cwd = proj();
  const { server, base } = await startMock((req, res) => {
    sse(res, [
      toolEv(0, 'c1', 'write_file', { path: 'f1.txt', content: 'satu' }),
      toolEv(1, 'c2', 'write_file', { path: 'f2.txt', content: 'dua' }),
      usageEv(),
    ]);
  });
  try {
    const ctrl = new AbortController();
    const renderer = new StubRenderer(() => ctrl.abort()); // abort tepat sesudah tool pertama selesai
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'buat dua file' }];
    await assert.rejects(
      runTurn(mockCfg(base), messages, { cwd, gate: GATE_YOLO, signal: ctrl.signal, renderer }),
      (e) => e.name === 'AbortError'
    );
    assert.strictEqual(fs.existsSync(path.join(cwd, 'f1.txt')), true);
    assert.strictEqual(fs.existsSync(path.join(cwd, 'f2.txt')), false);
    const toolMsgs = messages.filter(m => m.role === 'tool');
    assert.strictEqual(toolMsgs.length, 2); // placeholder wajib ada untuk call yang dibatalkan
    assert.match(toolMsgs[1].content, /Dibatalkan/);
  } finally { server.close(); }
});

// ---------- R1 (loop): argumen JSON rusak = error jelas ke model ----------
test('R1: argumen tool bukan JSON valid -> pesan error jelas, tool tidak jalan', async () => {
  const cwd = proj();
  let n = 0;
  const { server, base } = await startMock((req, res) => {
    n++;
    if (n === 1) return sse(res, [toolEv(0, 'c1', 'write_file', '{bukan json'), usageEv()]);
    return sse(res, [textEv('baik'), usageEv()]);
  });
  try {
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'tulis file' }];
    await runTurn(mockCfg(base), messages, { cwd, gate: GATE_YOLO, renderer: new StubRenderer() });
    const toolMsg = messages.find(m => m.role === 'tool');
    assert.match(toolMsg.content, /bukan JSON valid/);
    assert.deepStrictEqual(fs.readdirSync(cwd), []); // tidak ada file tercipta
  } finally { server.close(); }
});

// ---------- R5 + R4: tool call tanpa index & tanpa id ----------
test('R5/R4: delta tool_calls tanpa index/id -> dua call terpisah, id unik', async () => {
  const cwd = proj();
  let n = 0;
  const { server, base } = await startMock((req, res) => {
    n++;
    if (n === 1) {
      return sse(res, [
        toolEv(null, null, 'write_file', { path: 's1.txt', content: 'satu' }),
        toolEv(null, null, 'write_file', { path: 's2.txt', content: 'dua' }),
        usageEv(),
      ]);
    }
    return sse(res, [textEv('selesai'), usageEv()]);
  });
  try {
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'buat dua' }];
    await runTurn(mockCfg(base), messages, { cwd, gate: GATE_YOLO, renderer: new StubRenderer() });
    assert.strictEqual(fs.readFileSync(path.join(cwd, 's1.txt'), 'utf8'), 'satu');
    assert.strictEqual(fs.readFileSync(path.join(cwd, 's2.txt'), 'utf8'), 'dua');
    const asst = messages.find(m => m.role === 'assistant' && m.tool_calls);
    assert.strictEqual(asst.tool_calls.length, 2);
    const ids = asst.tool_calls.map(c => c.id);
    assert.strictEqual(new Set(ids).size, 2);
    assert.match(ids[0], /^call_write_file_0$/);
    assert.match(ids[1], /^call_write_file_1$/);
  } finally { server.close(); }
});

// ---------- S4: batas langkah eksplisit (maxSteps terisi) ----------
// Bawaan tak terbatas sejak v0.64.0 (dites di slash-simplify);
// maxSteps yang diisi pengguna tetap menghentikan loop.
test('S4: provider selalu minta tool + maxSteps 50 -> berhenti di 50 langkah + baris penutup eksplisit', async () => {
  const cwd = proj();
  fs.writeFileSync(path.join(cwd, 'target.txt'), 'isi\n');
  let n = 0;
  const { server, base } = await startMock((req, res) => {
    n++;
    sse(res, [toolEv(0, 'c' + n, 'read_file', { path: 'target.txt' }), usageEv()]);
  });
  try {
    const out = { buf: '', write(s) { this.buf += String(s); } };
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'baca terus' }];
    await runTurn(mockCfg(base), messages, { cwd, gate: GATE_YOLO, renderer: new StubRenderer(), out, maxSteps: 50 });
    assert.strictEqual(n, 51, '50 langkah tool + 1 penutup tanpa tool (temuan 59)');
    assert.match(out.buf, /Batas 50 langkah tercapai/);
  } finally { server.close(); }
});

// ---------- S1: fetchModels timeout mencakup body ----------
test('S1: body /models menggantung -> timeout menembak, bukan hang', async () => {
  const { server, base } = await startMock((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"data":['); // body tidak pernah selesai
  });
  try {
    const t0 = Date.now();
    await assert.rejects(fetchModels({ baseURL: base, apiKey: '' }, { timeoutMs: 400 }), /Provider tidak menjawab dalam 0,4 dtk/);
    assert.ok(Date.now() - t0 < 3000, 'harus selesai karena timeout, bukan menunggu body');
  } finally { if (server.closeAllConnections) server.closeAllConnections(); server.close(); }
});

// ---------- S2: regex katastrofik ditolak, grep normal jalan ----------
test('S2: pola (a+)+$ ditolak seketika; pola & panjang berlebih juga ditolak', async () => {
  const cwd = proj();
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'a'.repeat(45) + 'b');
  fs.writeFileSync(path.join(cwd, 'b.txt'), 'halo dunia');
  const t0 = Date.now();
  await assert.rejects(execTool('grep_search', { pattern: '(a+)+$' }, { cwd }), /kuantifier bersarang/);
  assert.ok(Date.now() - t0 < 2000, 'penolakan harus seketika');
  await assert.rejects(execTool('grep_search', { pattern: 'x'.repeat(201) }, { cwd }), /terlalu panjang/);
  const ok = await execTool('grep_search', { pattern: 'halo' }, { cwd });
  assert.match(ok, /b\.txt:1: halo dunia/);
  const okRe = await execTool('grep_search', { pattern: '(halo|dunia)+' }, { cwd }); // grup dikuantifier tapi isi tanpa kuantifier -> sah
  assert.match(okRe, /b\.txt/);
});

// ---------- S3: read_file file raksasa ----------
test('S3: file 300MB — limit kecil dibaca via rentang (cepat), tanpa limit ditolak', async () => {
  const cwd = proj();
  const f = path.join(cwd, 'big.txt');
  fs.writeFileSync(f, 'BARIS_SATU\n');
  fs.truncateSync(f, 300 * 1024 * 1024);
  const t0 = Date.now();
  const ranged = await execTool('read_file', { path: 'big.txt', limit: 1 }, { cwd });
  assert.match(ranged, /BARIS_SATU/);
  assert.ok(Date.now() - t0 < 3000, 'baca rentang tidak boleh memuat seluruh file');
  await assert.rejects(execTool('read_file', { path: 'big.txt' }, { cwd }), /terlalu besar/);
  await assert.rejects(execTool('read_file', { path: 'big.txt', limit: 2000 }, { cwd }), /terlalu besar/);
});

// ---------- S5: /diff & /revert hanya sesi ini ----------
test('S5: sessionChanges/revertPath disaring penanda sesi', () => {
  const cwd = proj();
  const f = path.join(cwd, 'f.txt');
  fs.writeFileSync(f, 'v1');
  pushUndo(cwd, 'f.txt', 'v0', 'v1');
  const future = Date.now() + 60000;
  assert.strictEqual(sessionChanges(cwd, future).length, 0); // entry lama bukan sesi ini
  assert.strictEqual(sessionChanges(cwd, 0).length, 1);
  assert.strictEqual(sessionChanges(cwd, Date.now() - 60000).length, 1);
  assert.strictEqual(revertPath(cwd, 'f.txt', future), null); // di luar cakupan sesi
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'v1'); // tidak disentuh
  const r = revertPath(cwd, 'f.txt', 0);
  assert.ok(r && !r.conflict);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'v0');
});

// ---------- R6: GC backup yatim ----------
test('R6+24: backup .bak yatim TUA disapu saat stack dibaca, yang segar/dirujuk utuh', () => {
  const cwd = proj();
  pushUndo(cwd, 'g.txt', 'lama', 'baru');
  const stack = readStack(cwd);
  const backupName = stack.entries[stack.entries.length - 1].backup;
  assert.ok(backupName);
  const prefix = backupName.split('-')[0];
  const orphan = path.join(UNDO_DIR, `${prefix}-111-222.bak`);
  fs.writeFileSync(orphan, 'yatim');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(orphan, old, old); // temuan 24: GC hanya file tua
  readStack(cwd); // memicu GC
  assert.strictEqual(fs.existsSync(orphan), false);
  assert.strictEqual(fs.existsSync(path.join(UNDO_DIR, backupName)), true);
});

// ---------- R2: izin config ----------
test('R2: config.json 0600 + ~/.keya 0700, file longgar diperketat saat load', () => {
  cfgLib.saveStore({ activeProvider: 'x', providers: { x: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'm' } }, theme: 'default' });
  assert.strictEqual(fs.statSync(cfgLib.CONFIG_PATH).mode & 0o777, 0o600);
  assert.strictEqual(fs.statSync(cfgLib.KEYA_DIR).mode & 0o777, 0o700);
  fs.chmodSync(cfgLib.CONFIG_PATH, 0o644); // longgarkan manual
  cfgLib.loadStore();
  assert.strictEqual(fs.statSync(cfgLib.CONFIG_PATH).mode & 0o777, 0o600);
});

// ---------- R10: StatusBar menyusut < 6 baris ----------
test('R10: resize ke rows<6 -> bar nonaktif rapi + region direset', () => {
  const out = { isTTY: true, rows: 24, columns: 80, buf: [], write(s) { this.buf.push(String(s)); } };
  const bar = new ui.StatusBar(out);
  assert.strictEqual(bar.start({ provider: 'p', model: 'm' }), true);
  assert.strictEqual(bar.active, true);
  out.rows = 4;
  process.emit('SIGWINCH');
  assert.strictEqual(bar.active, false);
  assert.ok(out.buf.join('').includes('\x1b[r'), 'scroll region harus direset');
});

// ---------- S6: antrean TUI bukan jawaban izin ----------
test('S6: baris terantre sebelum izin tampil TIDAK termakan sebagai jawaban', async () => {
  const tui = new Tui({ version: '0.0.0', cfg: { provider: 'p', model: 'm' }, cwd: proj(), getMode: () => 'ask', onLine: async () => {} });
  tui.draw = () => {};
  tui.lineQueue.push('n'); // user mengetik prompt lain saat agent sibuk
  let resolved = null;
  const wp = tui.waitPermission('izin: bash x');
  wp.then(v => { resolved = v; });
  await sleep(60);
  assert.strictEqual(resolved, null); // izin masih menunggu jawaban BARU
  assert.deepStrictEqual(tui.lineQueue, ['n']); // prompt user utuh di antrean
  tui.input = 'y';
  tui.submit();
  assert.strictEqual(await wp, 'y');
  assert.strictEqual(resolved, 'y');
  assert.deepStrictEqual(tui.lineQueue, ['n']); // tetap utuh sesudah izin selesai
});

// ---------- T3: REPL linear mengantre input (child process) ----------
async function waitFor(fn, timeoutMs) {
  const t0 = Date.now();
  for (;;) {
    if (fn()) return;
    if (Date.now() - t0 > timeoutMs) throw new Error('waitFor timeout');
    await sleep(50);
  }
}

test('T3: input di tengah giliran diproses BERURUTAN sesudah giliran selesai', { timeout: 30000 }, async () => {
  let n = 0;
  const { server, base } = await startMock((req, res) => {
    n++;
    if (n === 1) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify(textEv('JAWAB_')) + '\n\n');
      setTimeout(() => res.end('data: ' + JSON.stringify(textEv('SATU')) + '\n\n' + 'data: [DONE]\n\n'), 500);
    } else {
      sse(res, [textEv('JAWAB_DUA'), usageEv()]);
    }
  });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-'));
  const cwd = proj();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'keya.js')], {
    cwd,
    env: { ...process.env, HOME: home, KEYA_BASE_URL: base, KEYA_API_KEY: '', KEYA_MODEL: 'mock', KEYA_NO_ANIM: '1' },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  try {
    child.stdin.write('satu\n');
    child.stdin.write('dua\n'); // dikirim saat giliran 1 masih streaming
    await waitFor(() => out.includes('JAWAB_DUA'), 15000);
    child.stdin.write('/exit\n');
    await new Promise(r => child.on('exit', r));
    const sessDir = path.join(home, '.keya', 'sessions');
    const files = fs.readdirSync(sessDir).filter(f => f.endsWith('.json'));
    assert.strictEqual(files.length, 1);
    const sessData = JSON.parse(fs.readFileSync(path.join(sessDir, files[0]), 'utf8'));
    const msgs = Array.isArray(sessData) ? sessData : sessData.messages; // format v2 (v0.28.0)
    const body = msgs.filter(m => m.role !== 'system');
    assert.deepStrictEqual(body.map(m => m.role), ['user', 'assistant', 'user', 'assistant']);
    assert.strictEqual(body[0].content, 'satu');
    assert.match(body[1].content, /JAWAB_SATU/);
    assert.strictEqual(body[2].content, 'dua');
    assert.match(body[3].content, /JAWAB_DUA/);
  } finally {
    try { child.kill('SIGKILL'); } catch {}
    server.close();
  }
});
