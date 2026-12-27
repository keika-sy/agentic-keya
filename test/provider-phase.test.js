'use strict';
// v0.41.0 indikator fase menunggu provider: menghubungi ->
// menunggu (reasoning tersaring tetap menunggu) -> menjawab,
// petunjuk provider lambat sekali per giliran, rincian tunggu di
// separator, fase kembali menghubungi sesudah tool.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const test = require('node:test');
const assert = require('node:assert');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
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
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
// Emulator terminal mini: terapkan \r, \n, ESC[K, ESC[nA ke baris-baris
// layar, supaya tes progres live menilai layar AKHIR (redraw di tempat
// tidak dihitung dobel), bukan aliran chunk mentah.
function screenText(raw) {
  const lines = [''];
  let row = 0;
  const s = String(raw).replace(/\x1b\[[0-9;]*m/g, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\x1b') {
      const m = s.slice(i).match(/^\x1b\[([0-9]*)([AK])/);
      if (m) {
        if (m[2] === 'A') row = Math.max(0, row - (Number(m[1]) || 1));
        else lines[row] = '';
        i += m[0].length - 1;
      }
      continue;
    }
    if (ch === '\r') continue;
    if (ch === '\n') { row++; if (lines[row] == null) lines[row] = ''; continue; }
    lines[row] = (lines[row] || '') + ch;
  }
  return lines.join('\n');
}
const mockCfg = (base, extra = {}) => ({ baseURL: base, apiKey: '', model: 'mock', provider: 'mock', retryBaseMs: 1, ...extra });

test('fase transport: menghubungi -> menunggu -> menunggu(reasoning), teks sesudahnya', async () => {
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    await sleep(120); // header lambat: fase menghubungi
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(sse({ choices: [{ delta: { reasoning_content: 'mikir dulu' } }] }));
    await sleep(80); // reasoning saja: tetap menunggu, bukan menjawab
    res.write(sse({ choices: [{ delta: { content: 'halo' } }] }));
    res.end('data: [DONE]\n\n');
  });
  try {
    const { streamChat } = require('../lib/agent-transport');
    const events = [];
    const res = await streamChat(mockCfg(base), [{ role: 'user', content: 'x' }], {
      onPhase: (kind, info) => events.push(info && info.reasoning ? kind + ':reasoning' : kind),
      onText: (t) => events.push('text:' + t),
    });
    assert.strictEqual(res.content, 'halo');
    assert.deepStrictEqual(events,
      ['menghubungi', 'menunggu', 'menunggu:reasoning', 'text:halo']);
  } finally { srv.close(); }
});

test('fase transport: blok think tersaring tetap menunggu, bukan menjawab', async () => {
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(sse({ choices: [{ delta: { content: '<think>rahasia</think>' } }] }));
    await sleep(50);
    res.write(sse({ choices: [{ delta: { content: 'jawaban' } }] }));
    res.end('data: [DONE]\n\n');
  });
  try {
    const { streamChat } = require('../lib/agent-transport');
    const events = [];
    const res = await streamChat(mockCfg(base), [{ role: 'user', content: 'x' }], {
      onPhase: (kind, info) => events.push(info && info.reasoning ? kind + ':reasoning' : kind),
      onText: (t) => events.push('text:' + t),
    });
    assert.strictEqual(res.content, 'jawaban');
    assert.ok(events.includes('menunggu:reasoning'), events.join(','));
    assert.ok(events.indexOf('text:jawaban') > events.indexOf('menunggu:reasoning'));
  } finally { srv.close(); }
});

test('fase runTurn: sesudah tool, request berikutnya kembali menghubungi', async () => {
  let calls = 0;
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    calls++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (calls === 1) {
      res.end(sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_dir', arguments: '{"path":"."}' } }] } }] }) + 'data: [DONE]\n\n');
    } else {
      res.end(sse({ choices: [{ delta: { content: 'selesai' } }] }) + 'data: [DONE]\n\n');
    }
  });
  try {
    const { runTurn } = require('../lib/agent');
    const events = [];
    const renderer = {
      setStatus() {}, beginResponse() { events.push('begin'); },
      providerPhase(kind) { events.push('phase:' + kind); },
      text(t) { events.push('text:' + t.trim()); },
      endResponse() {}, reasoningFallback() {},
      toolStart() { events.push('toolStart'); }, toolExec() {},
      toolResult() { events.push('toolResult'); },
      usageDelta() {}, flushTree() {}, note() {}, async usage() {},
    };
    const proj = tmp('keya-phase-proj-');
    await runTurn(mockCfg(base),
      [{ role: 'system', content: 's' }, { role: 'user', content: 'lihat' }],
      { cwd: proj, gate: { mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' },
        renderer, home: tmp('keya-phase-home-') });
    const toolAt = events.indexOf('toolResult');
    assert.ok(toolAt > 0, events.join(','));
    assert.ok(events.slice(toolAt).includes('phase:menghubungi'),
      'request sesudah tool kembali menghubungi: ' + events.join(','));
    assert.ok(events.includes('phase:menunggu'), events.join(','));
  } finally { srv.close(); }
});

test('renderer: petunjuk provider lambat sekali per giliran, label fase + timer', () => {
  const { LinearRenderer } = require('../lib/agent-render');
  const { strip } = require('../lib/ui');
  let now = 1000000;
  const chunks = [];
  const out = { isTTY: true, columns: 44, write: (t) => chunks.push(String(t)) };
  const bar = { active: true, info: {}, phase: null,
    setPhase(p) { this.phase = p; }, update() {}, draw() {} };
  const r = new LinearRenderer(out, bar, { box: true, env: {}, anim: true, now: () => now, slowHintMs: 15000 });
  r.setStatus('berpikir');
  r.beginResponse();
  now += 16000; // tunggu lewat ambang 15 dtk
  r.providerPhase('menunggu', { reasoning: true });
  now += 10000;
  r.providerPhase('menunggu', { reasoning: true }); // tick lagi: hint tidak spam
  r._phaseTick();
  const text = strip(chunks.join(''));
  assert.strictEqual(text.split('provider lambat').length - 1, 1, text);
  // Di 44 kolom catatan fase dibuang dari kotak supaya timer utuh;
  // status bar tetap membawa catatan + timer fase menunggu.
  // Timer tampil = timer giliran stabil (26 dtk), bukan per fase.
  assert.match(text, /menunggu provider… 26,0 dtk/);
  assert.match(bar.phase, /menunggu provider \(model berpikir\) 26,0 dtk/);
  r.text('halo\n');
  assert.strictEqual(r._phaseKind, 'menjawab');
  assert.ok(r._waitTotalMs() >= 26000, 'akumulasi tunggu: ' + r._waitTotalMs());
  r.endResponse();
  return r.usage({}, { model: 'm', provider: 'p' }, { durationMs: 30000, steps: 1, messageCount: 2, sessionTotal: 10 })
    .then(() => {
      const done = strip(chunks.join(''));
      assert.match(done, /tunggu provider 26,0 dtk|tunggu 26,0 dtk/);
    });
});

test('separator: rincian tunggu hanya bila dominan, muat lebar HP', () => {
  const ui = require('../lib/ui');
  const info = { kind: 'selesai', durationMs: 33500, waitMs: 31000, steps: 1, model: 'model-x', provider: 'prov', messages: 2, total: 100 };
  const wide = ui.strip(ui.turnDoneBox(info, 72));
  assert.match(wide, /selesai · 33,5 dtk \(tunggu provider 31,0 dtk\) · 1 langkah/);
  for (const w of [50, 44, 40]) {
    const box = ui.strip(ui.turnDoneBox(info, w));
    for (const line of box.split('\n')) {
      assert.ok(ui.visLen(line) <= w, `lebar ${w}: ${line}`);
    }
    assert.match(box, /tunggu( provider)? 31,0 dtk/);
  }
  const fast = ui.strip(ui.turnDoneBox({ ...info, durationMs: 2000, waitMs: 1500 }, 72));
  assert.ok(!fast.includes('tunggu'), fast);
  const toolHeavy = ui.strip(ui.turnDoneBox({ ...info, durationMs: 60000, waitMs: 10000 }, 72));
  assert.ok(!toolHeavy.includes('tunggu'), toolHeavy);
});

test('renderer pipa/NO_COLOR: nol frame fase, nol hint', () => {
  const { LinearRenderer } = require('../lib/agent-render');
  let now = 0;
  const chunks = [];
  const out = { isTTY: false, columns: 80, write: (t) => chunks.push(String(t)) };
  const r = new LinearRenderer(out, null, { box: false, env: { NO_COLOR: '' }, now: () => now, slowHintMs: 1000 });
  r.setStatus('berpikir');
  r.beginResponse();
  now += 60000;
  r.providerPhase('menunggu', {});
  r._phaseTick();
  r.text('halo\n');
  r.endResponse();
  if (r.spinner) r.spinner.stop();
  r._stopPhase();
  const text = chunks.join('');
  assert.ok(!text.includes('provider lambat'), text);
  assert.ok(!text.includes('menunggu provider'), text);
  assert.ok(!/\x1b\[/.test(text), JSON.stringify(text));
});


test('renderer v0.42: request pendek label tenang berpikir, lewat 3 dtk menunggu', () => {
  const { LinearRenderer } = require('../lib/agent-render');
  const { strip } = require('../lib/ui');
  let now = 5000000;
  const chunks = [];
  const out = { isTTY: true, columns: 50, write: (t) => chunks.push(String(t)) };
  const bar = { active: true, info: {}, phase: null,
    setPhase(p) { this.phase = p; }, update() {}, draw() {} };
  const r = new LinearRenderer(out, bar, { box: true, env: {}, anim: true, now: () => now });
  r.setStatus('berpikir');
  r.beginResponse();
  now += 800;
  r.providerPhase('menunggu', { composingTool: true });
  r._phaseTick();
  let text = strip(chunks.join(''));
  assert.match(text, /berpikir\.+ 0,8 dtk/);
  assert.ok(!/menghubungi|menunggu provider|menyusun tool/.test(text), text);
  assert.match(bar.phase, /^berpikir /);
  // Langkah tool selesai, request pendek berikutnya: tetap tenang,
  // timer giliran tidak reset ke nol.
  r.toolStart('bash', { command: 'ls' }, {});
  r.toolResult('bash', 'a.txt', false, { command: 'ls' }, {});
  r.beginResponse();
  now += 500;
  r.providerPhase('menunggu', { composingTool: true });
  r._phaseTick();
  text = strip(chunks.join(''));
  assert.ok(!/menghubungi|menunggu provider/.test(text), text);
  assert.match(bar.phase, /^berpikir 1,3 dtk/);
  // Request ini lewat 3 dtk tanpa teks: label jujur menunggu.
  now += 2600;
  r._phaseTick();
  text = strip(chunks.join(''));
  assert.match(text, /menunggu provider\.+ 3,9 dtk/);
  r._stopPhase();
});

test('renderer v0.42: hint lambat tidak di tengah tree, lahir sesudah tree', () => {
  const { LinearRenderer } = require('../lib/agent-render');
  const { strip } = require('../lib/ui');
  let now = 6000000;
  const chunks = [];
  const out = { isTTY: true, columns: 50, write: (t) => chunks.push(String(t)) };
  const bar = { active: true, info: {}, phase: null,
    setPhase(p) { this.phase = p; }, update() {}, draw() {} };
  const r = new LinearRenderer(out, bar, { box: true, env: {}, anim: true, now: () => now, slowHintMs: 15000 });
  r.setStatus('berpikir');
  r.beginResponse();
  r.toolStart('bash', { command: 'ls' }, {});
  r.toolResult('bash', 'a.txt', false, { command: 'ls' }, {});
  r.beginResponse();
  now += 16000;
  r.providerPhase('menunggu', { reasoning: true });
  r._phaseTick();
  let text = strip(chunks.join(''));
  assert.ok(!text.includes('provider lambat'), 'hint permanen belum lahir di tengah tree: ' + text);
  assert.match(bar.phase, /provider lambat/, 'hint pendamping di status bar');
  r.text('halo\n');
  text = strip(chunks.join(''));
  const treeAt = text.indexOf('╰─');
  const hintAt = text.indexOf('provider lambat');
  assert.ok(treeAt >= 0 && hintAt > treeAt, text);
  assert.strictEqual(text.split('provider lambat').length - 1, 1, text);
  r.endResponse();
  r._stopPhase();
});

test('renderer v0.42: retry satu baris status diperbarui, tidak bertumpuk', () => {
  const { LinearRenderer } = require('../lib/agent-render');
  const { strip } = require('../lib/ui');
  const chunks = [];
  const out = { isTTY: true, columns: 50, write: (t) => chunks.push(String(t)) };
  const bar = { active: true, info: {}, phase: null,
    setPhase(p) { this.phase = p; }, update() {}, draw() {} };
  const r = new LinearRenderer(out, bar, { box: true, env: {}, anim: true });
  r.setStatus('berpikir');
  r.beginResponse();
  for (let i = 1; i <= 3; i++) {
    r.retryNote({ attempt: i, maxRetries: 3, delayMs: 500, status: 429 });
  }
  const text = strip(chunks.join(''));
  assert.ok(!text.includes('gangguan sementara'), text);
  assert.match(bar.phase, /coba lagi 3\/3/);
  r._stopPhase();
  // Pipa: tetap tercatat ringkas per percobaan.
  const pipeChunks = [];
  const pipe = new LinearRenderer(
    { isTTY: false, columns: 80, write: (t) => pipeChunks.push(String(t)) },
    null, { box: false, env: { NO_COLOR: '' } });
  pipe.retryNote({ attempt: 1, maxRetries: 3, delayMs: 500, status: 429 });
  assert.match(strip(pipeChunks.join('')), /\[provider gangguan sementara \(HTTP 429\) — coba lagi 1\/3/);
});

test('tree live: 17 bash tampil individual satu-satu, detail utuh di expand langkah', () => {
  const { LinearRenderer } = require('../lib/agent-render');
  const { strip, } = require('../lib/ui');
  const { briefArgs } = require('../lib/brief');
  assert.strictEqual(
    briefArgs('bash', { command: "bash -c 'echo === audit ===; ls -la src'" }),
    '(bash -c) echo === audit ===; ls -la src');
  const chunks = [];
  const out = { isTTY: true, columns: 50, write: (t) => chunks.push(String(t)) };
  const store = { lastDiffs: [] };
  const r = new LinearRenderer(out, null, { box: true, env: {}, anim: true, diffStore: store });
  r.setStatus('berpikir');
  for (let i = 1; i <= 17; i++) {
    r.toolStart('bash', { command: `cek-${i} --semua` }, {});
    r.toolResult('bash', '(tidak ada output)', false, { command: `cek-${i} --semua` }, {});
  }
  r.flushTree(true);
  // Layar akhir: 17 cabang individual terlihat berurutan (pengelompokan
  // tidak menyembunyikan langkah live), tidak ada yang dobel/hilang.
  const text = screenText(chunks.join(''));
  assert.strictEqual((text.match(/Jalankan perintah/g) || []).length, 17, text);
  for (let i = 1; i <= 17; i++) {
    assert.strictEqual((text.match(new RegExp('cek-' + i + '(?![0-9])', 'g')) || []).length, 1, text);
  }
  assert.ok(!/17 perintah bash/.test(text), text);
  assert.ok(Array.isArray(store.lastTree) && store.lastTree.length >= 17,
    JSON.stringify(store.lastTree));
  const detail = store.lastTree.join('\n');
  for (let i = 1; i <= 17; i++) assert.ok(detail.includes(`cek-${i}`), detail);
  r._stopPhase();
});

test('error provider v0.42: kuota 429 ringkas manusiawi tanpa JSON/request_id', () => {
  const copy = require('../lib/copy');
  const raw = JSON.stringify({ error: {
    code: 'insufficient_credits', type: 'billing_error',
    message: 'Your credit balance is too low', request_id: 'req_rahasia123',
  } });
  const text = copy.providerErrorText(429, raw);
  assert.match(text, /Kuota\/kredit provider habis \(HTTP 429\)/);
  assert.match(text, /\/models/);
  assert.ok(!/[{}]|request_id|insufficient_credits|req_rahasia/.test(text), text);
  const generic = copy.providerErrorText(500,
    JSON.stringify({ error: { message: 'boom', request_id: 'req_x' } }));
  assert.ok(!/[{}]|request_id|req_x/.test(generic), generic);
});

test('progres live: tool jalan tampil, selesai tetap di atas spinner menunggu', () => {
  const { LinearRenderer } = require('../lib/agent-render');
  let now = 7000000;
  const chunks = [];
  const out = { isTTY: true, columns: 50, rows: 24, write: (t) => chunks.push(String(t)) };
  const r = new LinearRenderer(out, null, { box: true, env: {}, anim: true, now: () => now });
  r.setStatus('berpikir');
  r.beginResponse();
  // Tool lambat: baris jalan tampil SEBELUM hasil datang.
  r.toolStart('bash', { command: 'wc -c -l data.json' }, {});
  let screen = screenText(chunks.join(''));
  assert.match(screen, /Jalankan perintah wc -c -l data\.json/, screen);
  assert.ok(!screen.includes('✓'), 'belum selesai, belum ada centang: ' + screen);
  // Selesai: cabang ✓ + durasi + cuplikan hasil langsung tampil,
  // tanpa menunggu teks model/akhir giliran.
  r.toolResult('bash', '1234 data.json', false, { command: 'wc -c -l data.json' }, {});
  screen = screenText(chunks.join(''));
  assert.match(screen, /Jalankan perintah wc -c -l.*✓/, screen);
  // Menunggu provider sesudah tool: langkah selesai tetap terlihat
  // di atas spinner fase, bukan cuma animasi berpikir.
  r.beginResponse();
  now += 4000;
  r.providerPhase('menunggu', { reasoning: true });
  r._phaseTick();
  screen = screenText(chunks.join(''));
  const stepAt = screen.indexOf('Jalankan perintah');
  const waitAt = screen.indexOf('menunggu provider');
  assert.ok(stepAt >= 0 && waitAt > stepAt, screen);
  // Finalisasi: langkah yang sama tidak dobel di layar akhir.
  r.text('beres\n');
  r.endResponse();
  screen = screenText(chunks.join(''));
  assert.strictEqual((screen.match(/Jalankan perintah/g) || []).length, 1, screen);
  assert.match(screen, /╰─ .*Jalankan perintah/, screen);
  r._stopPhase();
});
