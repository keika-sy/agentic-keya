'use strict';
// v0.43.0 batas token bermakna pertama: chunk reasoning/keepalive
// tidak mereset batas; interaktif ditanya lanjut/ganti/batal,
// non-interaktif gagal jujur atau failover; tool yang sudah selesai
// tidak diulang.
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
const reasoningChunk = () => sse({ choices: [{ delta: { reasoning_content: 'mikir…' } }] });
const textChunk = (t) => sse({ choices: [{ delta: { content: t } }] });
// Server yang hanya mengirim reasoning berkala (keepalive) selamanya.
function reasoningForever(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(reasoningChunk());
  const iv = setInterval(() => { try { res.write(reasoningChunk()); } catch {} }, 40);
  res.on('close', () => clearInterval(iv));
}
const mockCfg = (base, extra = {}) => ({
  baseURL: base, apiKey: '', model: 'mock', provider: 'mock',
  retryBaseMs: 1, firstTokenTimeoutMs: 200, ...extra,
});
function mockRenderer(events = []) {
  return {
    setStatus() {}, beginResponse() { events.push('begin'); },
    providerPhase(kind, info) { events.push('phase:' + kind + (info && info.firstTokenLimitMs ? ':' + info.firstTokenLimitMs : '')); },
    text(t) { events.push('text:' + t.trim()); },
    endResponse() {}, reasoningFallback() {},
    toolStart() { events.push('toolStart'); }, toolExec() {},
    toolResult(name) { events.push('toolResult:' + name); },
    usageDelta() {}, flushTree() {}, note(t) { events.push('note:' + t); },
    async usage() {},
  };
}
const gate = () => ({ mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' });

test('transport: reasoning terus melewati batas -> FirstTokenTimeoutError', async () => {
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    reasoningForever(res);
  });
  try {
    const { streamChat } = require('../lib/agent-transport');
    const t0 = Date.now();
    await assert.rejects(
      streamChat(mockCfg(base), [{ role: 'user', content: 'x' }], {}),
      (e) => {
        assert.strictEqual(e.name, 'FirstTokenTimeoutError');
        assert.strictEqual(e.code, 'KEYA_FIRST_TOKEN_TIMEOUT');
        assert.match(e.message, /belum mengirim teks\/tool pertama/);
        assert.match(e.message, /\/models/);
        assert.match(e.message, /KEYA_FIRST_TOKEN_TIMEOUT_MS/);
        return true;
      });
    assert.ok(Date.now() - t0 < 2000, 'berhenti di batas, bukan menunggu stream 15 menit');
  } finally { srv.close(); }
});

test('transport: teks/tool sebelum batas normal, sesudahnya boleh lama', async () => {
  let calls = 0;
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    calls++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (calls === 1) {
      res.write(reasoningChunk());
      await sleep(60);
      res.write(textChunk('halo'));
      await sleep(300); // lewat batas, tapi token pertama sudah tiba
      res.end(textChunk(' dunia') + 'data: [DONE]\n\n');
    } else {
      // Delta tool-call = token bermakna, argumen boleh menyusul lama.
      res.write(sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_dir', arguments: '' } }] } }] }));
      await sleep(300);
      res.end(sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":"."}' } }] } }] }) + 'data: [DONE]\n\n');
    }
  });
  try {
    const { streamChat } = require('../lib/agent-transport');
    const a = await streamChat(mockCfg(base), [{ role: 'user', content: 'x' }], {});
    assert.strictEqual(a.content, 'halo dunia');
    const b = await streamChat(mockCfg(base), [{ role: 'user', content: 'x' }], {});
    assert.strictEqual(b.toolCalls.length, 1);
    assert.strictEqual(b.toolCalls[0].name, 'list_dir');
  } finally { srv.close(); }
});

test('transport: env KEYA_FIRST_TOKEN_TIMEOUT_MS override, 0 = mati', async () => {
  let calls = 0;
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    calls++;
    if (calls === 1) { reasoningForever(res); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(reasoningChunk());
    await sleep(300);
    res.end(textChunk('akhirnya') + 'data: [DONE]\n\n');
  });
  const prev = process.env.KEYA_FIRST_TOKEN_TIMEOUT_MS;
  try {
    const { streamChat, firstTokenTimeoutMs } = require('../lib/agent-transport');
    const cfg = mockCfg(base, { firstTokenTimeoutMs: undefined });
    delete cfg.firstTokenTimeoutMs;
    process.env.KEYA_FIRST_TOKEN_TIMEOUT_MS = '150';
    assert.strictEqual(firstTokenTimeoutMs(cfg), 150);
    await assert.rejects(
      streamChat(cfg, [{ role: 'user', content: 'x' }], {}),
      (e) => e.code === 'KEYA_FIRST_TOKEN_TIMEOUT');
    process.env.KEYA_FIRST_TOKEN_TIMEOUT_MS = '0';
    assert.strictEqual(firstTokenTimeoutMs(cfg), 0);
    const res = await streamChat(cfg, [{ role: 'user', content: 'x' }], {});
    assert.strictEqual(res.content, 'akhirnya');
    delete process.env.KEYA_FIRST_TOKEN_TIMEOUT_MS;
    assert.strictEqual(firstTokenTimeoutMs(cfg), 60000);
  } finally {
    if (prev === undefined) delete process.env.KEYA_FIRST_TOKEN_TIMEOUT_MS;
    else process.env.KEYA_FIRST_TOKEN_TIMEOUT_MS = prev;
    srv.close();
  }
});

test('runTurn interaktif: batas -> pilihan muncul, lanjut -> token datang selesai', async () => {
  let calls = 0;
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    calls++;
    if (calls === 1) { reasoningForever(res); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(textChunk('selesai') + 'data: [DONE]\n\n');
  });
  try {
    const { runTurn } = require('../lib/agent');
    const events = [];
    let specSeen = null;
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'audit' }];
    await runTurn(mockCfg(base), messages, {
      cwd: tmp('keya-ft-proj-'), gate: gate(), renderer: mockRenderer(events),
      home: tmp('keya-ft-home-'),
      askFirstTokenTimeout: async (spec) => {
        specSeen = spec;
        return { selected: [spec.options[0].label], other: null };
      },
    });
    assert.strictEqual(calls, 2, 'request dikirim ulang sekali atas pilihan lanjut');
    assert.ok(specSeen, 'pilihan ditampilkan');
    assert.strictEqual(specSeen.options.length, 3);
    assert.match(specSeen.options[0].label, /Lanjut menunggu/);
    assert.match(specSeen.options[1].label, /Ganti model \(\/models\)/);
    assert.match(specSeen.options[2].label, /Batalkan giliran/);
    assert.match(specSeen.question, /belum mengirim teks\/tool pertama/);
    assert.ok(events.includes('text:selesai'), events.join(','));
    assert.ok(events.some(e => e.startsWith('phase:menghubungi:200')), events.join(','));
  } finally { srv.close(); }
});

test('runTurn interaktif: batal sesudah tool selesai -> berhenti, tool tidak diulang', async () => {
  let calls = 0;
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    calls++;
    if (calls === 1) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_dir', arguments: '{"path":"."}' } }] } }] }) + 'data: [DONE]\n\n');
    } else {
      reasoningForever(res);
    }
  });
  try {
    const { runTurn } = require('../lib/agent');
    const events = [];
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'lihat lalu audit' }];
    await assert.rejects(
      runTurn(mockCfg(base), messages, {
        cwd: tmp('keya-ft-proj-'), gate: gate(), renderer: mockRenderer(events),
        home: tmp('keya-ft-home-'),
        askFirstTokenTimeout: async (spec) => ({ selected: [spec.options[2].label], other: null }),
      }),
      (e) => {
        assert.strictEqual(e.code, 'KEYA_FIRST_TOKEN_TIMEOUT');
        assert.match(e.message, /dibatalkan/);
        assert.match(e.message, /list_dir ✓/);
        assert.match(e.message, /tidak diulang/);
        return true;
      });
    assert.strictEqual(calls, 2, 'tidak ada request tambahan sesudah batal');
    assert.strictEqual(events.filter(e => e === 'toolResult:list_dir').length, 1,
      'tool selesai tepat sekali: ' + events.join(','));
    assert.ok(messages.some(m => m.role === 'tool'), 'hasil tool tercatat di riwayat');
  } finally { srv.close(); }
});

test('runTurn pipa: error ringkas; dengan cadangan -> failover', async () => {
  const slow = await mockServer(async (req, res) => {
    await readBody(req);
    reasoningForever(res);
  });
  const fast = await mockServer(async (req, res) => {
    await readBody(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(textChunk('dari cadangan') + 'data: [DONE]\n\n');
  });
  try {
    const { runTurn } = require('../lib/agent');
    // Tanpa cadangan: gagal jujur, tidak menggantung.
    const events1 = [];
    await assert.rejects(
      runTurn(mockCfg(slow.base), [{ role: 'user', content: 'x' }], {
        cwd: tmp('keya-ft-proj-'), gate: gate(), renderer: mockRenderer(events1),
        home: tmp('keya-ft-home-'), askFirstTokenTimeout: null,
      }),
      (e) => e.code === 'KEYA_FIRST_TOKEN_TIMEOUT' && /\/models/.test(e.message));
    // Dengan cadangan terkonfigurasi: request yang sama pindah.
    const events2 = [];
    const cfg = mockCfg(slow.base, {
      provider: 'utama',
      fallbackProviders: ['cadangan'],
      providers: {
        utama: { baseURL: slow.base, apiKey: '', model: 'mock' },
        cadangan: { baseURL: fast.base, apiKey: '', model: 'mock-cadangan' },
      },
    });
    const messages = [{ role: 'user', content: 'x' }];
    await runTurn(cfg, messages, {
      cwd: tmp('keya-ft-proj-'), gate: gate(), renderer: mockRenderer(events2),
      home: tmp('keya-ft-home-'), askFirstTokenTimeout: null,
    });
    assert.ok(events2.includes('text:dari cadangan'), events2.join(','));
    assert.ok(events2.some(e => /failover/.test(e)), events2.join(','));
  } finally { slow.srv.close(); fast.srv.close(); }
});

test('renderer: indikator menunggu menyebut lama request + batas, muat HP', () => {
  const { LinearRenderer } = require('../lib/agent-render');
  const ui = require('../lib/ui');
  let now = 7000000;
  const chunks = [];
  const out = { isTTY: true, columns: 44, write: (t) => chunks.push(String(t)) };
  const bar = { active: true, info: {}, phase: null,
    setPhase(p) { this.phase = p; }, update() {}, draw() {} };
  const r = new LinearRenderer(out, bar, { box: true, env: {}, anim: true, now: () => now });
  r.setStatus('berpikir');
  r.beginResponse();
  r.providerPhase('menghubungi', { firstTokenLimitMs: 60000 });
  now += 45000;
  r.providerPhase('menunggu', { reasoning: true, firstTokenLimitMs: 60000 });
  r._phaseTick();
  const text = ui.strip(chunks.join('')).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  assert.match(bar.phase, /menunggu provider \(model berpikir\) 45,0 dtk \(batas 60 dtk\)/);
  const phaseLines = text.split(/[\n\r]/).filter(l => l.includes('menunggu'));
  assert.ok(phaseLines.length, text);
  for (const line of phaseLines) {
    assert.ok(ui.visLen(line) <= 44, `lebar HP: ${line} (${ui.visLen(line)})`);
  }
  assert.match(phaseLines[phaseLines.length - 1], /45,0 dtk \(batas 60 dtk\)/);
  r._stopPhase();
});
