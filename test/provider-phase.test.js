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
  assert.match(text, /menunggu provider… 10,0 dtk/);
  assert.match(bar.phase, /menunggu provider \(model berpikir\) 10,0 dtk/);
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
