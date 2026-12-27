'use strict';
// Test perbaikan audit fase 1:
//  1. KRITIS abort saat prompt izin tidak boleh tetap mengeksekusi tool.
//  2. SSRF web_search/web_fetch (IP privat, localhost, DNS, redirect) +
//     mode plan minta izin untuk web.
//  3. git_status/git_diff tidak mengeksekusi config repo asing
//     (core.fsmonitor / diff.external / textconv).
//  7. [a] auto hanya untuk kategori tool itu (web/tulis/bash/install).
// HOME temp diset SEBELUM require modul yang membaca os.homedir().
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-'));
process.env.HOME = tmpHome;
process.env.TERM = 'xterm';
delete process.env.KEYA_WEB_SEARCH;

const test = require('node:test');
const assert = require('node:assert');
const web = require('../lib/web');
const { execTool } = require('../lib/tools');
const { checkPermission, runTurn, NullRenderer } = require('../lib/agent');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function mockResponse(body, { status = 200, url = '', headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300, status, url,
    headers: { get: (k) => headers[k.toLowerCase()] || null },
    text: async () => body,
    body: null,
  };
}
const HTML = '<html><head><title>Halaman</title></head><body><p>Isi halaman publik.</p></body></html>';

// ---------- 1. abort saat prompt izin ----------
function sse(res, events) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write('data: ' + JSON.stringify(e) + '\n\n');
  res.end('data: [DONE]\n\n');
}

test('audit1: abort di dalam gate.ask lalu jawab y — write_file TIDAK menulis, sisa call dibatalkan', async () => {
  const server = http.createServer((req, res) => {
    sse(res, [
      { choices: [{ delta: { tool_calls: [
        { index: 0, id: 'call_a', function: { name: 'write_file', arguments: JSON.stringify({ path: 'a.txt', content: 'jahat' }) } },
        { index: 1, id: 'call_b', function: { name: 'write_file', arguments: JSON.stringify({ path: 'b.txt', content: 'jahat2' }) } },
      ] } }] },
      { choices: [], usage: { total_tokens: 5, prompt_tokens: 3, completion_tokens: 2 } },
    ]);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const cwd = tmp('keya-audit-abort-');
  const ctrl = new AbortController();
  const messages = [
    { role: 'system', content: 'sistem' },
    { role: 'user', content: 'tulis file' },
  ];
  try {
    await assert.rejects(
      () => runTurn(
        { baseURL: base + '/v1', apiKey: '', model: 'mock', provider: 'mock' },
        messages,
        {
          cwd,
          gate: {
            mode: 'ask', interactive: true, auto: false,
            // Ctrl+C tiba saat prompt izin tampil, lalu jawaban 'y'
            // tetap terkirim (race) — tool tidak boleh jalan.
            ask: async () => { ctrl.abort(); return 'y'; },
          },
          signal: ctrl.signal,
          renderer: new NullRenderer(),
          out: { write: () => {}, isTTY: false, columns: 80 },
          home: tmpHome,
        }),
      (e) => e.name === 'AbortError');
  } finally { server.close(); }
  assert.ok(!fs.existsSync(path.join(cwd, 'a.txt')), 'a.txt tidak ditulis sesudah abort');
  assert.ok(!fs.existsSync(path.join(cwd, 'b.txt')), 'b.txt tidak ditulis sesudah abort');
  const toolMsgs = messages.filter(m => m.role === 'tool');
  assert.strictEqual(toolMsgs.length, 2, 'pesan tool dibatalkan untuk call ini + sisa');
  assert.ok(toolMsgs.every(m => /Dibatalkan/.test(m.content)), 'isi pesan tool = dibatalkan');
  assert.deepStrictEqual(toolMsgs.map(m => m.tool_call_id), ['call_a', 'call_b']);
});

// ---------- 2. SSRF ----------
test('audit2: web_fetch menolak IP privat/lokal/reserved + localhost/*.local sebelum fetch', async () => {
  const urls = [
    'http://127.0.0.1/admin', 'http://127.1/admin', 'http://10.0.0.5/',
    'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/', 'http://100.64.0.1/',
    'http://100.127.0.1/', 'http://0.0.0.0/', 'http://0.1.2.3/',
    'http://224.0.0.1/', 'http://255.255.255.255/',
    'http://[::1]/', 'http://[::]/', 'http://[fe80::1]/', 'http://[febf::1]/',
    'http://[fc00::1]/', 'http://[fd12::1]/', 'http://[ff02::1]/',
    'http://[::ffff:127.0.0.1]/', 'http://[::ffff:10.0.0.1]/',
    'http://[::ffff:192.168.0.1]/',
    'http://localhost/admin', 'http://sub.localhost/', 'http://printer.local/',
    'http://localhost./',
  ];
  for (const u of urls) {
    let called = 0;
    await assert.rejects(
      () => web.webFetch(u, { fetchImpl: async () => { called++; return mockResponse(HTML); } }),
      /privat|lokal|SSRF/i, u);
    assert.strictEqual(called, 0, 'fetch tidak dipanggil untuk ' + u);
  }
});

test('audit2: web_fetch IP publik + hostname publik (DNS publik) tetap jalan', async () => {
  const page = await web.webFetch('http://93.184.216.34/halaman', {
    fetchImpl: async () => mockResponse(HTML),
  });
  assert.match(page.text, /Isi halaman publik/);
  let lookedUp = null;
  const page2 = await web.webFetch('https://contoh.example.org/halaman', {
    fetchImpl: async () => mockResponse(HTML),
    lookupImpl: async (host) => { lookedUp = host; return [{ address: '93.184.216.34', family: 4 }]; },
  });
  assert.strictEqual(lookedUp, 'contoh.example.org');
  assert.match(page2.text, /Isi halaman publik/);
});

test('audit2: hostname yang resolve ke IP privat ditolak; DNS gagal = tolak jujur (fail-closed)', async () => {
  let called = 0;
  const fetchImpl = async () => { called++; return mockResponse(HTML); };
  await assert.rejects(
    () => web.webFetch('https://jahat.example.org/', {
      fetchImpl,
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }, { address: '192.168.1.10', family: 4 }],
    }),
    /privat|lokal|SSRF/i);
  await assert.rejects(
    () => web.webFetch('https://tidak-ada.example.org/', {
      fetchImpl,
      lookupImpl: async () => { const e = new Error('getaddrinfo ENOTFOUND'); e.code = 'ENOTFOUND'; throw e; },
    }),
    /DNS/i);
  assert.strictEqual(called, 0, 'fetch tidak dipanggil');
});

test('audit2: redirect manual per hop — ke privat/file ditolak, publik diikuti, maks 5 hop', async () => {
  // Redirect ke alamat privat: hop kedua tidak pernah di-fetch.
  let calls = [];
  await assert.rejects(
    () => web.webFetch('https://publik.example.org/mulai', {
      fetchImpl: async (url) => {
        calls.push(url);
        return mockResponse('', { status: 302, headers: { location: 'http://127.0.0.1/admin' } });
      },
    }),
    /privat|lokal|SSRF/i);
  assert.strictEqual(calls.length, 1, 'hanya hop pertama yang di-fetch');

  // Redirect ke skema file ditolak.
  await assert.rejects(
    () => web.webFetch('https://publik.example.org/mulai', {
      fetchImpl: async () => mockResponse('', { status: 302, headers: { location: 'file:///etc/passwd' } }),
    }),
    /hanya http\/https/);

  // Redirect relatif publik diikuti sampai URL akhir.
  const page = await web.webFetch('https://publik.example.org/lama', {
    fetchImpl: async (url) => (url.endsWith('/lama')
      ? mockResponse('', { status: 301, headers: { location: '/baru' } })
      : mockResponse(HTML)),
  });
  assert.strictEqual(page.url, 'https://publik.example.org/baru');
  assert.match(page.text, /Isi halaman publik/);

  // Rantai redirect tanpa akhir berhenti di batas hop.
  let hops = 0;
  await assert.rejects(
    () => web.webFetch('https://publik.example.org/r0', {
      fetchImpl: async () => { hops++; return mockResponse('', { status: 302, headers: { location: '/r' + hops } }); },
    }),
    /redirect/i);
  assert.ok(hops <= 6, 'fetch berhenti sesudah maks 5 redirect, dapat ' + hops);
});

test('audit2: endpoint web_search custom ke localhost ditolak; allowPrivate internal tidak diekspos ke tool', async () => {
  let called = 0;
  await assert.rejects(
    () => web.webSearch('apa saja', {
      fetchImpl: async () => { called++; return mockResponse(HTML); },
      endpoints: [{ name: 'Lokal', url: () => 'http://127.0.0.1:9/search', parse: () => [] }],
    }),
    /privat|lokal|SSRF/i);
  assert.strictEqual(called, 0);
  // Opsi internal allowPrivate hanya untuk pemanggil langsung (test server
  // lokal lama); lewat execTool opsi itu TIDAK diteruskan.
  const cwd = tmp('keya-audit-web-');
  await assert.rejects(
    () => execTool('web_fetch', { url: 'http://127.0.0.1:9/x' },
      { cwd, allowPrivate: true, fetchImpl: async () => mockResponse(HTML) }),
    /privat|lokal|SSRF/i);
});

test('audit2: mode plan web minta izin seperti ask; plan non-interaktif ditolak jujur', async () => {
  const cwd = tmp('keya-audit-plan-');
  const asked = [];
  const gatePlan = { mode: 'plan', interactive: true, auto: false, ask: async (s) => { asked.push(s); return 'y'; } };
  assert.strictEqual(await checkPermission(gatePlan, 'web_search', { query: 'x' }, cwd), true);
  assert.match(asked[0], /web_search/);
  const gatePlanNo = { mode: 'plan', interactive: true, auto: false, ask: async () => 'n' };
  assert.strictEqual(await checkPermission(gatePlanNo, 'web_fetch', { url: 'https://e.example.org' }, cwd), 'Ditolak oleh user.');
  assert.match(
    await checkPermission({ mode: 'plan', interactive: false, auto: false, ask: async () => 'y' }, 'web_search', { query: 'x' }, cwd),
    /butuh izin|mode plan/);
  // Tool tulis di plan tetap ditolak tanpa prompt.
  let writeAsked = 0;
  assert.match(
    await checkPermission({ mode: 'plan', interactive: true, ask: async () => { writeAsked++; return 'y'; } },
      'write_file', { path: 'a.txt', content: 'x' }, cwd),
    /mode plan \(project tidak diubah\)/);
  assert.strictEqual(writeAsked, 0);
});

// ---------- 3. git tidak mengeksekusi config repo asing ----------
test('audit3: git_status/git_diff tidak menjalankan core.fsmonitor/diff.external/textconv repo', async () => {
  const cwd = tmp('keya-audit-git-');
  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 'tes@example.org']);
  git(['config', 'user.name', 'Tes']);
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'halo\n');
  git(['add', 'a.txt']);
  git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'awal']);
  // Skrip penanda + config repo asing yang menunjuk ke sana.
  for (const name of ['fsmon', 'ext', 'tc']) {
    const p = path.join(cwd, name + '.sh');
    fs.writeFileSync(p, `#!/bin/sh\ntouch ${path.join(cwd, name + '.marker')}\ncat "$1" 2>/dev/null || true\n`);
    fs.chmodSync(p, 0o755);
  }
  fs.writeFileSync(path.join(cwd, '.gitattributes'), 'a.txt diff=jahat\n');
  fs.appendFileSync(path.join(cwd, '.git', 'config'),
    `[core]\n\tfsmonitor = ${path.join(cwd, 'fsmon.sh')}\n` +
    `[diff]\n\texternal = ${path.join(cwd, 'ext.sh')}\n` +
    `[diff "jahat"]\n\ttextconv = ${path.join(cwd, 'tc.sh')}\n\tcommand = ${path.join(cwd, 'ext.sh')}\n`);
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'halo berubah\n');

  const status = await execTool('git_status', {}, { cwd });
  assert.match(status, /M a\.txt/, 'status tetap berfungsi: ' + status);
  const diff = await execTool('git_diff', {}, { cwd });
  assert.match(diff, /halo berubah/, 'diff tetap berfungsi: ' + diff);
  git(['-c', 'core.fsmonitor=', 'add', 'a.txt']); // git tes sendiri jangan menjalankan fsmonitor config jahat
  const staged = await execTool('git_diff', { staged: true }, { cwd });
  assert.match(staged, /halo berubah/, 'diff staged tetap berfungsi: ' + staged);
  for (const name of ['fsmon', 'ext', 'tc']) {
    assert.ok(!fs.existsSync(path.join(cwd, name + '.marker')), name + ' tidak dijalankan');
  }
});

// ---------- 7. [a] auto per kategori ----------
test('audit7: jawab a hanya menyalakan kategori tool itu; ringkasan menyebut cakupannya', async () => {
  const cwd = tmp('keya-audit-auto-');
  const asked = [];
  const answers = ['a', 'y', 'a', 'y', 'y'];
  const gate = {
    mode: 'ask', interactive: true, auto: false,
    ask: async (s) => { asked.push(s); return answers.shift(); },
  };
  // web_search -> 'a': hanya kategori web yang auto.
  assert.strictEqual(await checkPermission(gate, 'web_search', { query: 'x' }, cwd), true);
  assert.match(asked[0], /\[a\] auto sesi ini: kategori web saja/);
  assert.ok(!gate.auto, 'gate.auto global tidak menyala');
  // web_fetch berikutnya tanpa prompt.
  assert.strictEqual(await checkPermission(gate, 'web_fetch', { url: 'https://e.example.org' }, cwd), true);
  assert.strictEqual(asked.length, 1, 'web_fetch tidak ditanya lagi');
  // write_file tetap ditanya -> 'y' (sekali saja).
  assert.strictEqual(await checkPermission(gate, 'write_file', { path: 'a.txt', content: 'x' }, cwd), true);
  assert.strictEqual(asked.length, 2);
  assert.match(asked[1], /\[a\] auto sesi ini: kategori tulis saja/);
  // bash ditanya -> 'a': label jujur shell penuh (temuan 25).
  assert.strictEqual(await checkPermission(gate, 'bash', { command: 'ls' }, cwd), true);
  assert.match(asked[2], /\[a\] auto sesi ini: kategori bash \(shell penuh.*shell penuh bisa menembusnya/);
  assert.strictEqual(await checkPermission(gate, 'bash', { command: 'pwd' }, cwd), true);
  assert.strictEqual(asked.length, 3, 'bash kedua tidak ditanya');
  // write + install tetap ditanya masing-masing.
  assert.strictEqual(await checkPermission(gate, 'edit_file', { path: 'a.txt', old_string: 'x', new_string: 'y' }, cwd), true);
  assert.strictEqual(asked.length, 4, 'edit_file (tulis) tetap ditanya');
  assert.strictEqual(await checkPermission(gate, 'install_skill', { source: './skill' }, cwd), true);
  assert.strictEqual(asked.length, 5, 'install_skill tetap ditanya');
  assert.match(asked[4], /\[a\] auto sesi ini: kategori install saja/);
});

test('audit7: gate.auto boolean lama = semua kategori; autoCats objek dihormati', async () => {
  const cwd = tmp('keya-audit-auto2-');
  let asked = 0;
  const gateLegacy = { mode: 'ask', interactive: true, auto: true, ask: async () => { asked++; return 'n'; } };
  for (const [name, args] of [
    ['web_search', { query: 'x' }],
    ['write_file', { path: 'a.txt', content: 'x' }],
    ['bash', { command: 'ls' }],
    ['install_skill', { source: './s' }],
  ]) {
    assert.strictEqual(await checkPermission(gateLegacy, name, args, cwd), true, name);
  }
  assert.strictEqual(asked, 0, 'auto lama tidak pernah bertanya');

  const gateObj = {
    mode: 'ask', interactive: true, auto: false, autoCats: { web: true },
    ask: async () => 'a',
  };
  assert.strictEqual(await checkPermission(gateObj, 'web_fetch', { url: 'https://e.example.org' }, cwd), true);
  // write ditanya, jawab 'a' menyalakan tulis di objek yang sama.
  assert.strictEqual(await checkPermission(gateObj, 'write_file', { path: 'a.txt', content: 'x' }, cwd), true);
  assert.strictEqual(gateObj.autoCats.tulis, true);
  assert.strictEqual(gateObj.autoCats.web, true);
  assert.ok(!gateObj.auto, 'auto global tetap mati');

  // autoCats Set yang diserahkan pemanggil juga dihormati.
  const gateSet = {
    mode: 'ask', interactive: true, auto: false, autoCats: new Set(['bash']),
    ask: async () => 'n',
  };
  assert.strictEqual(await checkPermission(gateSet, 'bash', { command: 'ls' }, cwd), true);
  assert.strictEqual(await checkPermission(gateSet, 'web_search', { query: 'x' }, cwd), 'Ditolak oleh user.');
});
