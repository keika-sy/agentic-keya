'use strict';
// v0.51.0 audit tahap 4a (temuan SEDANG 13-20): parser SSE rapuh,
// tempelan per-lines memilih/answering sendiri, heuristik burst
// menelan Enter manusia + kontrol lolos + cap mentah, bracketed
// paste TUI mengunci, eksekusi live paralel/lane, prompt lane
// terserialisasi, MCP HTTP macet, compact timeout menyamar Ctrl+C.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function mockServer(handler) {
  return new Promise(resolve => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
function readBody(req, cb) {
  let b = '';
  req.on('data', d => { b += d; });
  req.on('end', () => cb(b ? JSON.parse(b) : {}));
}
const cfgFor = (base, extra = {}) => ({
  provider: 'satu', baseURL: base, apiKey: '', model: 'mock',
  providers: { satu: { baseURL: base, apiKey: '', model: 'mock' } },
  providerConfigured: true, retryBaseMs: 1, ...extra,
});
function sseRaw(res, raw) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(raw);
}
const ev = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';

// ---------- 13: parser SSE ----------
test('13: content array, tool_calls bukan array, nama kumulatif, data multi-lines, finish length', async () => {
  const { streamChat } = require('../lib/agent-transport');
  const multi = JSON.stringify({ choices: [{ delta: { content: 'multi-lines ' } }] }, null, 1)
    .split('\n').map(l => 'data: ' + l).join('\n') + '\n\n';
  const { srv, base } = await mockServer((req, res) => readBody(req, () => {
    sseRaw(res,
      ': keepalive\n' +
      'event: message\n' +
      multi +
      ev({ choices: [{ delta: { content: [{ type: 'text', text: 'halo ' }, { type: 'output_text', text: 'dunia' }, { type: 'image_url', image_url: { url: 'x' } }] } }] }) +
      ev({ choices: [{ delta: { tool_calls: { index: 0, function: { name: 'bash' } } } }] }) +
      ev({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'ba', arguments: '{"command":' } }] } }] }) +
      ev({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'bash', arguments: '"ls"}' } }] }, finish_reason: 'length' }] }) +
      'data: [DONE]\n\n');
  }));
  try {
    const seen = [];
    const res = await streamChat(cfgFor(base), [{ role: 'user', content: 'x' }],
      { toolDefs: [], onText: t => seen.push(t) });
    assert.strictEqual(res.content, 'multi-lines halo dunia');
    assert.ok(!seen.join('').includes('[object Object]'), seen.join(''));
    assert.strictEqual(res.toolCalls.length, 1);
    assert.strictEqual(res.toolCalls[0].name, 'bash', 'nama kumulatif bukan babash');
    assert.strictEqual(res.toolCalls[0].arguments, '{"command":"ls"}');
    assert.strictEqual(res.finishReason, 'length');
    assert.strictEqual(res.truncated, true);
  } finally { srv.close(); }
});

test('13: jawaban terpotong length dicatat jujur ke user + riwayat', async () => {
  const { runTurn } = require('../lib/agent');
  const { srv, base } = await mockServer((req, res) => readBody(req, () => {
    sseRaw(res,
      ev({ choices: [{ delta: { content: 'jawaban separuh' }, finish_reason: 'length' }] }) +
      'data: [DONE]\n\n');
  }));
  try {
    const notes = [];
    const renderer = {
      setStatus() {}, beginResponse() {}, endResponse() {}, text() {},
      reasoningFallback() {}, toolStart() {}, toolStartLive() {}, toolExec() {},
      toolResult() {}, usageDelta() {}, flushTree() {},
      note(t) { notes.push(String(t)); }, async usage() {},
    };
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'x' }];
    await runTurn(cfgFor(base), messages, {
      cwd: tmp('keya-051-proj-'), home: tmp('keya-051-home-'), renderer,
      gate: { mode: 'yolo', interactive: false, ask: async () => 'n' },
    });
    assert.ok(notes.some(n => /terpotong/.test(n) && /length/.test(n)), notes.join(' | '));
    const last = messages[messages.length - 1];
    assert.match(last.content, /jawaban separuh/);
    assert.match(last.content, /terpotong.*length/);
  } finally { srv.close(); }
});

// ---------- 14/15: tempelan per-lines + burst ----------
function fakePrompt(opts = {}) {
  const { PromptSession } = require('../lib/prompt');
  const input = new EventEmitter();
  input.isTTY = true; input.isRaw = false;
  input.setRawMode = (v) => { input.isRaw = v; };
  input.resume = () => {}; input.pause = () => {};
  const output = { isTTY: true, columns: 80, rows: 24, write() {} };
  const session = new PromptSession({ input, output, ...opts });
  const send = (...seqs) => { for (const s of seqs) input.emit('data', Buffer.from(s)); };
  return { session, send };
}

test('14: tempelan per-lines di picker/filter/choice tidak memilih sendiri', async () => {
  const a = fakePrompt();
  let doneA = false;
  const pa = a.session.filterSelect({ title: 'Model', items: ['satu', 'dua'] })
    .then(v => { doneA = true; return v; });
  a.send('satu\r', 'dua\r'); // tempelan dua lines, chunk per lines
  await sleep(220);
  assert.strictEqual(doneA, false, 'filter tidak memilih sendiri');
  a.send('\x15', 'dua');
  await sleep(160); // lewat jendela tahan Enter
  a.send('\r');
  assert.strictEqual(await pa, 'dua');
  a.session.close();

  const b = fakePrompt();
  let doneB = false;
  const pb = b.session.choiceList({
    question: 'Select?', options: [{ label: 'Ya' }, { label: 'Tidak' }],
    multi: false, allowOther: false,
  }).then(v => { doneB = true; return v; });
  b.send('1\r', '2\r'); // angka aksi + Enter per lines
  await sleep(220);
  assert.strictEqual(doneB, false, 'choice tidak memilih sendiri');
  b.send('\r');
  assert.deepStrictEqual((await pb).selected, ['Ya']);
  b.session.close();
});

test('14: tempelan per-lines y\\r tidak answering izin; Enter manusia tetap answering', async () => {
  const { InputTransformer } = require('../lib/multiline');
  const flushed = [];
  const tr = new InputTransformer({ onFlush: s => flushed.push(s) });
  tr.multiline = false;
  let out = tr.feed('y\r');
  out += tr.feed('lines lain\r');
  out += tr.feed('y');
  assert.ok(!out.includes('\r'), 'tidak ada Enter yang answering: ' + JSON.stringify(out));
  assert.strictEqual(out, 'y lines lain y');
  await sleep(220);
  assert.deepStrictEqual(flushed, [], 'tidak ada Enter tertahan yang bocor');
  // Manusia: y + Enter, sunyi -> terkirim utuh (terslow sebentar).
  const flushed2 = [];
  const tr2 = new InputTransformer({ onFlush: s => flushed2.push(s) });
  tr2.multiline = false;
  assert.strictEqual(tr2.feed('y'), 'y');
  tr2.feed('\r');
  await sleep(220);
  assert.deepStrictEqual(flushed2, ['\r']);
});

test('15: Enter mandiri sesudah burst/IME terkirim, bukan jadi newline', async () => {
  const { InputTransformer, NL } = require('../lib/multiline');
  const flushed = [];
  const tr = new InputTransformer({ onFlush: s => flushed.push(s) });
  tr.feed('halo dunia ini');      // chunk IME/teks cepat
  tr.feed('lagi cepat sekali');   // burst laju terpicu
  const out = tr.feed('\r');      // Enter mandiri manusia
  assert.strictEqual(out, '', 'Enter ditahan sebentar, bukan newline');
  await sleep(220);
  assert.deepStrictEqual(flushed, ['\r'], 'sunyi = Enter terkirim');
  // Tempelan multi-lines tetap satu input (perilaku v0.45 utuh).
  const tr2 = new InputTransformer({ onFlush: () => {} });
  const paste = tr2.feed('satu\rdua\rtiga');
  assert.strictEqual(tr2.restore(paste), 'satu\ndua\ntiga');
  assert.ok(paste.includes(NL));
});

test('15: kontrol/ANSI tempelan mentah dibuang, cap mentah ditegakkan', async () => {
  const { InputTransformer } = require('../lib/multiline');
  const tr = new InputTransformer({ onFlush: () => {} });
  const out = tr.feed('halo\x03dunia\x15lagi\rlines\x1b[31mmerah\x1b[0m');
  assert.ok(!out.includes('\x03'), 'Ctrl+C tempelan tidak lolos');
  assert.ok(!out.includes('\x15'), 'Ctrl+U tempelan tidak lolos');
  assert.ok(!out.includes('\x1b'), 'ANSI tempelan tidak lolos: ' + JSON.stringify(out));
  assert.match(tr.restore(out), /halodunialagi\nlinesmerah/);
  // Cap: tempelan mentah melewati batas dipotong + ditandai jujur.
  const tr2 = new InputTransformer({ onFlush: () => {}, pasteMaxChars: 100 });
  const big = tr2.feed('x'.repeat(500) + '\r' + 'y'.repeat(500));
  const isi = tr2.restore(big);
  assert.ok(isi.length < 400, 'isi terpotong cap: ' + isi.length);
  assert.match(isi, /tempelan terpotong/);
  // Kontrol manusia sebagai chunk sendiri tetap diteruskan.
  const tr3 = new InputTransformer({ onFlush: () => {} });
  assert.strictEqual(tr3.feed('\x03'), '\x03');
});

// ---------- 16: bracketed paste TUI ----------
test('16: TUI bracketed paste cap + timeout + Ctrl+C membatalkan', async () => {
  const { Tui } = require('../lib/tui');
  const mk = (opts = {}) => {
    const tui = new Tui({
      version: '0.0.0', cfg: { provider: 'p', model: 'm' }, cwd: process.cwd(),
      getMode: () => 'ask', onLine: async () => {}, ...opts,
    });
    tui.draw = () => {};
    return tui;
  };
  const PS = '\x1b[200~', PE = '\x1b[201~';
  // Ctrl+C di dalam paste tanpa penanda akhir.
  let ctrlC = 0;
  const a = mk({ onCtrlC: () => { ctrlC++; } });
  a.handleData(Buffer.from(PS + 'isi tempelan tanpa akhir'));
  assert.strictEqual(a._paste, true);
  a.handleData(Buffer.from('\x03'));
  assert.strictEqual(ctrlC, 1, 'Ctrl+C tetap membatalkan');
  assert.strictEqual(a._paste, false);
  a.handleData(Buffer.from('x'));
  assert.ok(a.input.endsWith('x'), 'input berikutnya tidak tertelan');
  // Cap ukuran.
  const b = mk({ pasteMaxChars: 10 });
  b.handleData(Buffer.from(PS + '1234567890ABCDEF' + PE));
  assert.ok(b.input.startsWith('1234567890'), b.input);
  assert.ok(!b.input.includes('ABCDEF'), 'kelebihan dibuang');
  assert.match(b.input, /tempelan terpotong/);
  // Timeout tanpa penanda akhir.
  const c = mk({ pasteTimeoutMs: 40 });
  c.handleData(Buffer.from(PS + 'halo'));
  assert.strictEqual(c._paste, true);
  await sleep(110);
  assert.strictEqual(c._paste, false, 'paste ditutup sendiri sesudah timeout');
  assert.match(c.input, /tidak tertutup/);
  c.handleData(Buffer.from('y'));
  assert.ok(c.input.endsWith('y'));
});

// ---------- 17/18: live paralel/lane + serialisasi prompt ----------
test('17: tool paralel tampil live saat mulai, durasi nyata di hasil', async () => {
  const { runTurn } = require('../lib/agent');
  let calls = 0;
  const { srv, base } = await mockServer((req, res) => readBody(req, () => {
    calls++;
    if (calls === 1) {
      const toolCalls = [1, 2].map(i => ({
        index: i - 1, id: 'c' + i,
        function: { name: 'web_fetch', arguments: JSON.stringify({ url: 'https://contoh.test/' + i }) },
      }));
      sseRaw(res, ev({ choices: [{ delta: { tool_calls: toolCalls } }] }) + 'data: [DONE]\n\n');
    } else {
      sseRaw(res, ev({ choices: [{ delta: { content: 'done' } }] }) + 'data: [DONE]\n\n');
    }
  }));
  try {
    const events = [];
    const renderer = {
      setStatus() {}, beginResponse() {}, endResponse() {}, text() {},
      reasoningFallback() {}, toolStart() { events.push('toolStart'); },
      toolStartLive(name) { events.push('live:' + name); },
      toolExec() {},
      toolResult(name, result, isErr, args, meta) {
        events.push(`result:${name}:${meta && meta.durationMs}`);
      },
      usageDelta() {}, flushTree() {}, note() {}, async usage() {},
    };
    const fetchImpl = async (url) => {
      events.push('fetch:' + url);
      await sleep(150);
      return { ok: true, status: 200, url, headers: { get: () => 'text/plain' },
        text: async () => 'isi', body: null };
    };
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'ambil' }];
    await runTurn(cfgFor(base), messages, {
      cwd: tmp('keya-051-proj-'), home: tmp('keya-051-home-'), renderer, fetchImpl,
      gate: { mode: 'yolo', interactive: false, ask: async () => 'n' },
    });
    const liveAt = events.findIndex(e => e.startsWith('live:'));
    const fetchAt = events.findIndex(e => e.startsWith('fetch:'));
    assert.ok(liveAt >= 0 && fetchAt >= 0 && liveAt < fetchAt,
      'live sebelum eksekusi jalan: ' + events.join(' | '));
    assert.strictEqual(events.filter(e => e.startsWith('live:')).length, 2);
    const durations = events.filter(e => e.startsWith('result:'))
      .map(e => Number(e.split(':')[2]));
    assert.ok(durations.every(d => d >= 100), 'durasi nyata, bukan ~0: ' + durations);
  } finally { srv.close(); }
});

test('17/18: lane swarm tampil live + ask_user antar-lane terserialisasi', async () => {
  const { runTurn } = require('../lib/agent');
  const isCoordinator = (body) => (body.messages || [])
    .some(m => m.role === 'system' && /MODE SWARM/.test(String(m.content || '')));
  const hasToolResult = (body) => (body.messages || []).some(m => m.role === 'tool');
  const { srv, base } = await mockServer((req, res) => readBody(req, (body) => {
    if (isCoordinator(body) && !hasToolResult(body)) {
      const toolCalls = ['satu', 'dua'].map((lane, i) => ({
        index: i, id: 'call_' + lane,
        function: { name: 'spawn_agent', arguments: JSON.stringify({ lane, task: `Lane ${lane}: tanya lalu lapor.` }) },
      }));
      return sseRaw(res, ev({ choices: [{ delta: { tool_calls: toolCalls } }] }) + 'data: [DONE]\n\n');
    }
    if (isCoordinator(body)) {
      return sseRaw(res, ev({ choices: [{ delta: { content: 'Sintesis done.' } }] }) + 'data: [DONE]\n\n');
    }
    if (hasToolResult(body)) {
      return sseRaw(res, ev({ choices: [{ delta: { content: 'laporan lane' } }] }) + 'data: [DONE]\n\n');
    }
    // Lane anak: minta ask_user.
    return sseRaw(res, ev({ choices: [{ delta: { tool_calls: [{
      index: 0, id: 'ask1',
      function: { name: 'ask_user', arguments: JSON.stringify({
        question: 'Select?', options: [{ label: 'Ya' }, { label: 'Tidak' }],
      }) },
    }] } }] }) + 'data: [DONE]\n\n');
  }));
  try {
    let activeAsk = 0, maxAsk = 0;
    const askUser = async () => {
      activeAsk++; maxAsk = Math.max(maxAsk, activeAsk);
      await sleep(80);
      activeAsk--;
      return { selected: ['Ya'], other: null };
    };
    const events = [];
    const renderer = {
      setStatus() {}, beginResponse() {}, endResponse() {}, text() {},
      reasoningFallback() {}, toolStart() {},
      toolStartLive(name, args) { events.push('live:' + name + ':' + (args.lane || '')); },
      toolExec() {},
      toolResult(name, result, isErr, args, meta) {
        if (name === 'spawn_agent') events.push('dur:' + (meta && meta.durationMs));
      },
      usageDelta() {}, flushTree() {}, note() {}, async usage() {},
    };
    const messages = [
      { role: 'system', content: 'Kerja di direktori project saat ini.' },
      { role: 'user', content: 'audit keamanan, cek konsistensi, cek microcopy, dan analisis performa seluruh repo ini' },
    ];
    await runTurn(cfgFor(base, { swarm: { enabled: true, maxAgents: 5 } }), messages, {
      cwd: tmp('keya-051-proj-'), home: tmp('keya-051-home-'), renderer, askUser,
      gate: { mode: 'yolo', interactive: true, ask: async () => 'y', askUser },
    });
    assert.strictEqual(maxAsk, 1, 'ask_user lane tidak berebut stdin');
    assert.ok(events.includes('live:spawn_agent:satu'), events.join(' | '));
    assert.ok(events.includes('live:spawn_agent:dua'), events.join(' | '));
    const durations = events.filter(e => e.startsWith('dur:')).map(e => Number(e.slice(4)));
    assert.ok(durations.length === 2 && durations.every(d => d >= 50),
      'durasi lane nyata: ' + durations);
  } finally { srv.close(); }
});

// ---------- 19: MCP HTTP ----------
function mcpResponse({ status = 200, body = '', headers = {}, reader = null } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[String(k).toLowerCase()] || null },
    body: reader ? { getReader: () => reader } : null,
    text: async () => body,
  };
}
function stringReader(text) {
  let sent = false;
  return {
    cancelled: false,
    async read() {
      if (sent) return { done: true };
      sent = true;
      return { done: false, value: new TextEncoder().encode(text) };
    },
    async cancel() { this.cancelled = true; },
  };
}
const mcpServerCfg = { name: 'uji', url: 'https://mcp.contoh.test/mcp', headers: {}, timeout: 5, oauth: null };

test('19: session MCP 404 dibuang + re-init, request diulang sekali', async () => {
  const { McpHttpConnection } = require('../lib/mcp');
  let inits = 0;
  const seenSessions = [];
  const fetchImpl = async (url, opts) => {
    const payload = JSON.parse(opts.body);
    seenSessions.push(opts.headers['Mcp-Session-Id'] || null);
    if (payload.method === 'initialize') {
      inits++;
      return mcpResponse({
        body: JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: {} }),
        headers: { 'mcp-session-id': 'session-' + inits },
        reader: stringReader(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: {} })),
      });
    }
    if (payload.method === 'notifications/initialized') {
      return mcpResponse({ status: 202, body: '', reader: stringReader('') });
    }
    if (opts.headers['Mcp-Session-Id'] === 'session-1') {
      return mcpResponse({ status: 404, body: 'session gone', reader: stringReader('session gone') });
    }
    const out = JSON.stringify({ jsonrpc: '2.0', id: payload.id, result: { tools: [] } });
    return mcpResponse({ body: out, reader: stringReader(out) });
  };
  const conn = new McpHttpConnection(mcpServerCfg, { version: '0.51.0', fetchImpl });
  await conn.handshake();
  assert.strictEqual(conn.sessionId, 'session-1');
  const res = await conn.request('tools/list', {});
  assert.deepStrictEqual(res, { tools: [] });
  assert.strictEqual(inits, 2, 're-init sekali sesudah 404');
  assert.strictEqual(conn.sessionId, 'session-2');
});

test('19: id respons MCP tidak cocok denied jujur', async () => {
  const { McpHttpConnection } = require('../lib/mcp');
  const fetchImpl = async (url, opts) => {
    const payload = JSON.parse(opts.body);
    const out = JSON.stringify({ jsonrpc: '2.0', id: payload.id + 999, result: { tools: [] } });
    return mcpResponse({ body: out, reader: stringReader(out) });
  };
  const conn = new McpHttpConnection(mcpServerCfg, { version: '0.51.0', fetchImpl });
  await assert.rejects(conn.request('tools/list', {}), /id tidak cocok/);
});

test('19: body MCP dicap saat reading; timeout body bukan Ctrl+C', async () => {
  const { McpHttpConnection } = require('../lib/mcp');
  // Cap saat reading: reader dibatalkan, body tidak dimuat utuh.
  const bigReader = {
    cancelled: false, sent: 0,
    async read() {
      this.sent++;
      return { done: false, value: new Uint8Array(1024 * 1024) };
    },
    async cancel() { this.cancelled = true; },
  };
  const connBig = new McpHttpConnection(mcpServerCfg, {
    version: '0.51.0',
    fetchImpl: async () => mcpResponse({ reader: bigReader }),
  });
  await assert.rejects(connBig.request('tools/list', {}), /lebih dari 4,0 MB/);
  assert.strictEqual(bigReader.cancelled, true, 'reader dibatalkan saat cap kena');
  // Timeout saat body menggantung: McpTimeoutError, bukan AbortError.
  const hangingFetch = async (url, opts) => mcpResponse({
    reader: {
      async read() {
        return new Promise((resolve, reject) => {
          opts.signal.addEventListener('abort', () => {
            const e = new Error('aborted'); e.name = 'AbortError'; reject(e);
          }, { once: true });
        });
      },
      async cancel() {},
    },
  });
  const connHang = new McpHttpConnection(mcpServerCfg, { version: '0.51.0', fetchImpl: hangingFetch });
  await assert.rejects(connHang.request('tools/list', {}, 0.05),
    (e) => e.name === 'McpTimeoutError' && /timeout/.test(e.message));
  // Ctrl+C user saat body menggantung tetap AbortError.
  const ctrl = new AbortController();
  const connAbort = new McpHttpConnection(mcpServerCfg, { version: '0.51.0', fetchImpl: hangingFetch });
  const p = connAbort.request('tools/list', {}, 5, ctrl.signal);
  await sleep(20);
  ctrl.abort();
  await assert.rejects(p, (e) => e.name === 'AbortError');
});

// ---------- 20: compact timeout per kandidat ----------
test('20: compact timeout per kandidat, failover, msgs bukan Ctrl+C', async () => {
  const { summarizeHistory, COMPACT_TIMEOUT_MS } = require('../lib/agent-compact');
  assert.strictEqual(COMPACT_TIMEOUT_MS, 60000);
  const slow = await mockServer((req, res) => readBody(req, async () => {
    await sleep(400);
    if (!res.destroyed) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ringkasan slow' } }] }));
    }
  }));
  const fast = await mockServer((req, res) => readBody(req, () => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: [{ type: 'text', text: 'ringkasan cadangan' }] } }] }));
  }));
  try {
    const cfg = {
      provider: 'satu', baseURL: slow.base, apiKey: '', model: 'mock',
      providers: {
        satu: { baseURL: slow.base, apiKey: '', model: 'mock' },
        cadangan: { baseURL: fast.base, apiKey: '', model: 'mock-2' },
      },
      fallbackProviders: ['cadangan'],
    };
    const failovers = [];
    const head = [
      { role: 'user', content: 'tugas awal' },
      { role: 'assistant', content: 'siap' },
    ];
    const out = await summarizeHistory(cfg, head, {
      timeoutMs: 80,
      onFailover: (info) => failovers.push(info),
    });
    assert.strictEqual(out, 'ringkasan cadangan');
    assert.strictEqual(failovers.length, 1);
    assert.match(failovers[0].reason, /batas waktu/);
    // Tanpa cadangan: error timeout jujur, bukan AbortError.
    const cfgSolo = { ...cfg, fallbackProviders: [] };
    await assert.rejects(
      summarizeHistory(cfgSolo, head, { timeoutMs: 80 }),
      (e) => e.name === 'CompactTimeoutError' && /bukan dibatalkan user/.test(e.message));
    // Ctrl+C user tetap AbortError.
    const ctrl = new AbortController();
    const p = summarizeHistory(cfgSolo, head, { timeoutMs: 5000, signal: ctrl.signal });
    await sleep(20);
    ctrl.abort();
    await assert.rejects(p, (e) => e.name === 'AbortError');
  } finally { slow.srv.close(); fast.srv.close(); }
});
