'use strict';
// Regresi audit tahap 4e v0.55.0 (temuan RENDAH 42-49, penutup
// audit 49 temuan): trust informatif, sanitasi konsisten, residual
// keamanan, fase/retry jujur, antre/replay/tree/menu, docs, istilah
// + markdown sempit, startup/render/cache/skema ringkas.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
function mockServer(handler) {
  return new Promise(resolve => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}` }));
  });
}
const readReq = (req) => new Promise(res => {
  let b = ''; req.on('data', d => { b += d; }); req.on('end', () => res(b));
});
const mockCfg = (base, extra = {}) => ({
  baseURL: base + '/v1', apiKey: '', model: 'mock', provider: 'mock', retryBaseMs: 1, ...extra,
});

// ---------- 42: /trust menampilkan apa yang dipercaya ----------
test('42: /trust menampilkan perintah hook + URL/command MCP, nilai env/header tidak', async () => {
  const home = tmp('keya-home42-');
  const proj = tmp('keya-proj42-');
  fs.mkdirSync(path.join(proj, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.keya', 'hooks.json'), JSON.stringify({
    hooks: { PreToolUse: [{ matcher: 'bash', command: 'echo hook-rahasia-perintah' }] },
  }));
  fs.writeFileSync(path.join(proj, '.keya', 'mcp.json'), JSON.stringify({
    servers: {
      web: { url: 'https://mcp.example.com/mcp?api_key=JANGAN-TAMPIL', headers: { Authorization: 'Bearer JANGAN-TAMPIL' } },
      lokal: { command: 'node', args: ['server.js'], env: { TOKEN_X: 'JANGAN-TAMPIL' } },
    },
  }));
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const { processSlash } = require('../lib/cli-slash');
    const ctx = {
      cwd: proj, cfg: {}, gate: { mode: 'ask', interactive: false },
      getMessages: () => [], setMessages: () => {}, isTTY: false,
    };
    const r = await processSlash('/trust', ctx);
    assert.match(r.output, /akan menjalankan: PreToolUse \[bash\]: echo hook-rahasia-perintah/);
    assert.match(r.output, /akan menghubungi: https:\/\/mcp\.example\.com\/mcp\?api_key=\*\*\*/);
    assert.match(r.output, /akan menjalankan: node server\.js/);
    assert.match(r.output, /env: TOKEN_X \(nilai tidak ditampilkan\)/);
    assert.ok(!r.output.includes('JANGAN-TAMPIL'), 'nilai kredensial tidak tampil: ' + r.output);
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  }
});

// ---------- 43: sanitasi konsisten + bidi/zero-width ----------
test('43: bidi/zero-width dibuang; queue/snippet/job/model bersih', () => {
  const { sanitizeTerminalText } = require('../lib/frontmatter');
  assert.strictEqual(sanitizeTerminalText('a\u202Etxt\u200Bb\u2066c\uFEFF'), 'atxtbc');
  const resilience = require('../lib/resilience');
  const q = resilience.formatQueue(
    [{ id: 'x1', text: 'halo\u202E\x1b[31mmerah', cwd: '/tmp/\u200Bproj', queuedAt: '' }], '/lain');
  assert.ok(!/[\u202E\u200B\x1b]/.test(q), q);
  const sessions = require('../lib/sessions');
  const snip = sessions.sessionSnippet(
    [{ role: 'user', content: 'tolong \u202E\x1b[2Jhapus' }], '');
  assert.ok(!/[\u202E\x1b]/.test(snip), snip);
  const jobs = require('../lib/jobs');
  const jobText = jobs.formatJob({
    id: 1, status: 'gagal', command: 'echo \u202Ejahat', output: 'baris\x1b[31m merah\u200B',
    startedAt: Date.now(), endedAt: Date.now(), exitCode: 1,
  });
  assert.ok(!/[\u202E\u200B\x1b]/.test(jobText), jobText);
  const ui = require('../lib/ui');
  const head = ui.compactHeader(
    { provider: 'prov\u202Eider', model: 'mod\x1b[31mel', mode: 'ask' }, 60);
  assert.ok(!head.includes('\u202E'), head);
  assert.ok(!/\x1b\[31m/.test(head), 'SGR dari nama model tidak lolos: ' + JSON.stringify(head));
});

// ---------- 44: residual keamanan ----------
test('44: redactUrl query kredensial + scrub JSON apiKey', () => {
  const { redactUrl, redactUrlsInText, scrubSecrets } = require('../lib/redact');
  assert.ok(!redactUrl('https://h/v1?api_key=RAHASIA1&x=1').includes('RAHASIA1'));
  assert.ok(!redactUrlsInText('GET https://h/v1?token=RAHASIA2&y=2').includes('RAHASIA2'));
  const scrubbed = scrubSecrets(JSON.stringify({ apiKey: 'RAHASIA3', nested: { password: 'RAHASIA4' } }));
  assert.ok(!scrubbed.includes('RAHASIA3') && !scrubbed.includes('RAHASIA4'), scrubbed);
});

test('44: redirect provider lintas origin ditolak, body tidak terkirim ulang', async () => {
  let evilHits = 0;
  const evil = await mockServer(async (req, res) => {
    evilHits++; await readReq(req); res.writeHead(200); res.end('{}');
  });
  const main = await mockServer(async (req, res) => {
    await readReq(req);
    res.writeHead(307, { Location: evil.base + '/v1/chat/completions' });
    res.end();
  });
  try {
    const { streamChat } = require('../lib/agent');
    await assert.rejects(
      () => streamChat(mockCfg(main.base), [{ role: 'user', content: 'rahasia prompt' }], {}),
      /redirect HTTP 307 ke origin lain/);
    assert.strictEqual(evilHits, 0, 'body tidak diteruskan ke origin lain');
  } finally { main.srv.close(); evil.srv.close(); }
});

test('44: body cap dibaca saat mengalir (readTextCapped berhenti di cap)', async () => {
  const { readTextCapped } = require('../lib/compat');
  let cancelled = false;
  const chunks = [new Uint8Array(1000).fill(97), new Uint8Array(1000).fill(98),
    new Uint8Array(1000).fill(99)];
  let i = 0;
  const res = { body: { getReader: () => ({
    read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }),
    cancel: async () => { cancelled = true; },
  }) } };
  const capped = await readTextCapped(res, 1500);
  assert.strictEqual(capped.truncated, true);
  assert.strictEqual(capped.text.length, 1500);
  assert.strictEqual(cancelled, true);
  assert.strictEqual(i, 2, 'chunk ketiga tidak dibaca');
});

test('44: queue rusak dicadangkan sebelum ditimpa; ekspor tidak menimpa tanpa konfirmasi', async () => {
  const resilience = require('../lib/resilience');
  const dir = tmp('keya-q44-');
  const file = path.join(dir, 'queue.json');
  fs.writeFileSync(file, '{rusak total');
  resilience.enqueuePrompt(file, { text: 'prompt baru', cwd: dir });
  const backups = fs.readdirSync(dir).filter(f => f.includes('.rusak-'));
  assert.strictEqual(backups.length, 1, 'salinan rusak tersimpan');
  assert.strictEqual(fs.readFileSync(path.join(dir, backups[0]), 'utf8'), '{rusak total');
  assert.strictEqual(resilience.loadQueue(file).items.length, 1);

  const proj = tmp('keya-exp44-');
  fs.writeFileSync(path.join(proj, 'keluar.md'), 'ISI LAMA');
  const { processSlash } = require('../lib/cli-slash');
  const ctx = {
    cwd: proj, cfg: {}, gate: { mode: 'ask', interactive: false }, isTTY: false,
    getMessages: () => [{ role: 'user', content: 'halo' }], setMessages: () => {},
  };
  const refused = await processSlash('/sessions ekspor md keluar.md', ctx);
  assert.match(refused.output, /tidak ditimpa tanpa konfirmasi/);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'keluar.md'), 'utf8'), 'ISI LAMA');
  const forced = await processSlash('/sessions ekspor md keluar.md --force', ctx);
  assert.match(forced.output, /\[ekspor sesi\]/);
  assert.match(fs.readFileSync(path.join(proj, 'keluar.md'), 'utf8'), /halo/);
});

test('44: MCP OAuth menolak endpoint https IP privat literal', async () => {
  const oauth = require('../lib/mcp-oauth');
  const server = { name: 'x', url: 'https://mcp.example.com/mcp', timeout: 5 };
  const fetchImpl = async () => ({
    status: 200, ok: true,
    headers: { get: () => null },
    body: { getReader: () => ({ read: async () => ({ done: true }), cancel: async () => {} }) },
    text: async () => JSON.stringify({
      resource: 'https://mcp.example.com/mcp',
      authorization_servers: ['https://10.0.0.5'],
    }),
  });
  // readTextCapped memakai reader; sediakan reader berisi JSON.
  const body = Buffer.from(JSON.stringify({
    resource: 'https://mcp.example.com/mcp',
    authorization_servers: ['https://10.0.0.5'],
  }));
  let sent = false;
  fetchImpl.body = null;
  const fetch2 = async () => ({
    status: 200, ok: true, headers: { get: () => null },
    body: { getReader: () => ({
      read: async () => (sent ? { done: true } : (sent = true, { done: false, value: new Uint8Array(body) })),
      cancel: async () => {},
    }) },
  });
  await assert.rejects(() => oauth.discover(server, { fetchImpl: fetch2 }), /IP privat/);
});

// ---------- 45: fase/retry jujur ----------
test('45: 429 kuota tidak di-retry; Retry-After raksasa tidak dipotong diam-diam', async () => {
  const { streamChat } = require('../lib/agent');
  let quotaCalls = 0;
  const quota = await mockServer(async (req, res) => {
    await readReq(req); quotaCalls++;
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'insufficient_quota: kuota habis' }));
  });
  try {
    await assert.rejects(
      () => streamChat(mockCfg(quota.base), [{ role: 'user', content: 'x' }], {}),
      /Kuota\/kredit provider habis/);
    assert.strictEqual(quotaCalls, 1, 'kuota habis tidak di-retry membabi buta');
  } finally { quota.srv.close(); }

  let raCalls = 0;
  const ra = await mockServer(async (req, res) => {
    await readReq(req); raCalls++;
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '3600' });
    res.end(JSON.stringify({ error: 'rate limited' }));
  });
  try {
    await assert.rejects(
      () => streamChat(mockCfg(ra.base), [{ role: 'user', content: 'x' }], {}),
      /Retry-After/);
    assert.strictEqual(raCalls, 1, 'tidak retry lebih cepat dari Retry-After');
  } finally { ra.srv.close(); }
});

test('45: spasi pertama tidak mengunci retry (teks bermakna yang mengunci)', async () => {
  const { streamChat } = require('../lib/agent');
  let calls = 0;
  const { srv, base } = await mockServer(async (req, res) => {
    await readReq(req); calls++;
    if (calls === 1) {
      // Spasi lalu koneksi putus di tengah stream (error jaringan).
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '   ' } }] }) + '\n\n');
      setTimeout(() => res.socket.destroy(), 20);
    } else {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'jawaban' } }] }) + '\n\ndata: [DONE]\n\n');
    }
  });
  try {
    const seen = [];
    const r = await streamChat(mockCfg(base), [{ role: 'user', content: 'x' }],
      { onText: t => seen.push(t) });
    assert.strictEqual(r.content.trim(), 'jawaban');
    assert.strictEqual(calls, 2, 'retry jalan walau spasi sudah tampil');
  } finally { srv.close(); }
});

// ---------- 46: replay/tree/compact ----------
test('46: replay cabang merah untuk bash exit nonzero + dibatalkan; hijau untuk sukses', () => {
  const { replayCall } = require('../lib/history-replay');
  const call = (id) => ({ id, function: { name: 'bash', arguments: '{"command":"false"}' } });
  const results = new Map([
    ['a', 'output\n[exit] 1'],
    ['b', 'Dibatalkan oleh user (Ctrl+C) — tool tidak dijalankan.'],
    ['c', 'semua beres, tidak ada yang gagal'],
    ['d', 'Status tool bash tidak diketahui: giliran terputus'],
  ]);
  assert.strictEqual(replayCall(call('a'), results).err, true);
  assert.strictEqual(replayCall(call('b'), results).err, true);
  assert.strictEqual(replayCall(call('c'), results).err, false);
  assert.strictEqual(replayCall(call('d'), results).err, true);
});

test('46: compact tanpa ack karangan; tree finalize diam saat geometri berubah', () => {
  const { buildCompacted } = require('../lib/agent');
  const msgs = [{ role: 'system', content: 's' }];
  for (let i = 1; i <= 4; i++) {
    msgs.push({ role: 'user', content: 'tanya ' + i });
    msgs.push({ role: 'assistant', content: 'jawab ' + i });
  }
  const out = buildCompacted(msgs, 'RINGKASAN');
  assert.ok(!out.some(m => /Siap, saya/.test(String(m.content || ''))));
  assert.match(out[1].content, /RINGKASAN/);

  const { LinearRenderer } = require('../lib/agent');
  const writes = [];
  const outStream = {
    isTTY: true, columns: 80, rows: 24,
    write: (s) => { writes.push(String(s)); return true; },
  };
  const r = new LinearRenderer(outStream, null, {});
  r._lastTreeLines = 1;
  r._lastTreeGeom = '80x24';
  outStream.rows = 12; // keyboard HP membuka: geometri berubah
  r._finalizeLastTreeItem({ _printed: true, name: 'bash', label: 'x' });
  assert.strictEqual(writes.length, 0, 'tidak redraw buta sesudah resize');
});

// ---------- 47: docs ----------
test('47: CHANGELOG 0.46 + FAQ persona/bebas + SECURITY.md ada', () => {
  const root = path.join(__dirname, '..');
  const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
  assert.match(changelog, /\*\*v0\.46\.0\*\*/);
  assert.ok(changelog.indexOf('**v0.47.0**') < changelog.indexOf('**v0.46.0**'));
  assert.ok(changelog.indexOf('**v0.46.0**') < changelog.indexOf('**v0.45.0**'));
  const faq = fs.readFileSync(path.join(root, 'docs', 'faq.md'), 'utf8');
  assert.match(faq, /persona/);
  assert.match(faq, /\/bebas/);
  const sec = fs.readFileSync(path.join(root, 'SECURITY.md'), 'utf8');
  assert.match(sec, /Melaporkan kerentanan/);
  assert.match(sec, /\/trust/);
});

// ---------- 48: istilah/label/markdown sempit ----------
test('48: label tool manusiawi, timeout dtk, tabel sempit tumpuk utuh', () => {
  const copy = require('../lib/copy');
  assert.strictEqual(copy.toolHumanName('multi_edit'), 'Edit beberapa file');
  assert.strictEqual(copy.toolHumanName('todo'), 'Daftar tugas');
  assert.strictEqual(copy.toolHumanName('glob'), 'Cari file pola');
  const hooks = require('../lib/hooks');
  const text = hooks.formatHooks({
    hooks: [{ event: 'PreToolUse', matcher: null, command: 'echo x', source: 'global', timeout: 10, trusted: true }],
    files: [], problems: [],
  });
  assert.match(text, /timeout 10 dtk/);
  assert.ok(!/timeout 10d\)/.test(text));

  const { renderMarkdown } = require('../lib/markdown');
  const md = '| Nama file yang panjang | Keterangan |\n|---|---|\n' +
    '| src/components/Button.tsx | komponen tombol utama aplikasi |';
  for (const w of [40, 50]) {
    const lines = renderMarkdown(md, { width: w, color: false });
    const joined = lines.join('\n');
    assert.ok(joined.includes('src/components/Button.tsx'), `w${w}: isi utuh\n${joined}`);
    assert.ok(joined.replace(/\s+/g, ' ').includes('komponen tombol utama aplikasi'), `w${w}:\n${joined}`);
    for (const l of lines) assert.ok(l.length <= w, `w${w} baris ${l.length}: ${l}`);
  }
});

// ---------- 49: startup/cache/skema/TUI inkremental ----------
test('49: animasi startup <= 300ms; cache provider dilaporkan; skema jarang ringkas', () => {
  const ui = require('../lib/ui');
  assert.ok(ui.STARTUP_ANIM_MS <= 300, 'animasi ' + ui.STARTUP_ANIM_MS + 'ms');
  const cost = require('../lib/cost');
  const stats = cost.newCostStats();
  cost.recordCost(stats, { provider: 'p', model: 'm' }, {
    prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010,
    prompt_tokens_details: { cached_tokens: 800 },
  });
  assert.match(cost.formatCost(stats), /dari cache provider 800/);
  const { TOOL_DEFS } = require('../lib/tools');
  const names = TOOL_DEFS.map(t => t.function.name);
  for (const n of ['install_skill', 'spawn_agent', 'ask_user', 'todo']) {
    assert.ok(names.includes(n), n + ' tetap ada (kemampuan tidak hilang)');
  }
  const totalChars = JSON.stringify(TOOL_DEFS).length;
  assert.ok(totalChars < 8000, 'skema total ringkas: ' + totalChars);
});

test('49: TUI render inkremental — delta kecil tidak render ulang utuh, hasil sama', () => {
  const { Tui } = require('../lib/tui');
  const { renderMarkdown } = require('../lib/markdown');
  const t = new Tui({ cfg: {}, cwd: '.', getMode: () => 'ask', onLine: async () => {} });
  const entry = { role: 'assistant', text: '' };
  t.chat.push(entry);
  const full = '# Judul\n\nParagraf **tebal** yang cukup panjang untuk dibungkus.\n\n- satu\n- dua\n\nPenutup.';
  for (let i = 0; i < full.length; i += 7) {
    entry.text = full.slice(0, i + 7);
    t.chatLines(48);
  }
  entry.text = full;
  const lines = t.chatLines(48).map(l => l.replace(/^\s+/, '').replace(/^keya: /, ''));
  const expected = renderMarkdown(full, { width: 48 - 'keya: '.length, syntax: true });
  assert.deepStrictEqual(lines.filter(Boolean), expected.filter(Boolean));
  // Entri yang sama tanpa teks baru: cache inkremental dipakai
  // (fed tidak mundur, lines stabil).
  const fedBefore = entry._mdInc.fed;
  t.chatLines(48);
  assert.strictEqual(entry._mdInc.fed, fedBefore);
});
