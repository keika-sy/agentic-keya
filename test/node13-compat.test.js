'use strict';
// Shim Node 13: diuji langsung walau suite jalan di Node modern,
// supaya jalur fallback tidak membusuk tanpa ketahuan.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const compat = require('../lib/compat');

function server(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: 'http://127.0.0.1:' + srv.address().port }));
  });
}

test('compat: str, randomUUID, base64url, rmSync', () => {
  assert.strictEqual(compat.str(null), '');
  assert.strictEqual(compat.str(undefined), '');
  assert.strictEqual(compat.str(0), '0');
  assert.match(compat.randomUUID(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.strictEqual(compat.base64UrlDecode('aHR0cHM6Ly9jb250b2guYXBwLw'), 'https://contoh.app/');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-compat-'));
  fs.mkdirSync(path.join(dir, 'a'));
  fs.writeFileSync(path.join(dir, 'a', 'b.txt'), 'x');
  compat.rmSync(dir, { recursive: true, force: true });
  assert.strictEqual(fs.existsSync(dir), false);
  compat.rmSync(dir, { recursive: true, force: true }); // force: tidak throw
});

test('compat fetch: POST JSON, header, streaming reader, redirect', async () => {
  const { srv, base } = await server((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { Location: '/akhir' }); res.end(); return; }
    if (req.url === '/akhir') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('sampai'); return; }
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Uji': 'ya' });
      res.write('data: ' + JSON.stringify({ echo: JSON.parse(body).halo, auth: req.headers.authorization }) + '\n\n');
      setTimeout(() => res.end('data: [DONE]\n\n'), 20);
    });
  });
  try {
    const res = await compat.compatFetch(base + '/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer uji' },
      body: JSON.stringify({ halo: 'dunia' }),
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.headers.get('x-uji'), 'ya');
    const reader = res.body.getReader();
    let text = '';
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      text += Buffer.from(r.value).toString('utf8');
    }
    assert.match(text, /"echo":"dunia"/);
    assert.match(text, /Bearer uji/);
    assert.match(text, /\[DONE\]/);

    const manual = await compat.compatFetch(base + '/redirect', { redirect: 'manual' });
    assert.strictEqual(manual.status, 302);
    assert.strictEqual(manual.headers.get('location'), '/akhir');
    await manual.body.cancel();

    const followed = await compat.compatFetch(base + '/redirect');
    assert.strictEqual(await followed.text(), 'sampai');
  } finally {
    srv.close();
  }
});

test('compat fetch + AbortController: abort sebelum dan saat streaming', async () => {
  const { srv, base } = await server((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.write('mulai');
    // Sengaja tidak diakhiri: abort harus memutus body yang mengalir.
  });
  try {
    const ctrl = new compat.AbortController();
    let fired = false;
    ctrl.signal.addEventListener('abort', () => { fired = true; }, { once: true });
    const res = await compat.compatFetch(base + '/', { signal: ctrl.signal });
    const reader = res.body.getReader();
    const first = await reader.read();
    assert.strictEqual(Buffer.from(first.value).toString(), 'mulai');
    ctrl.abort();
    assert.strictEqual(fired, true);
    assert.strictEqual(ctrl.signal.aborted, true);
    await assert.rejects(() => reader.read());

    const ctrl2 = new compat.AbortController();
    ctrl2.abort();
    await assert.rejects(
      () => compat.compatFetch(base + '/', { signal: ctrl2.signal }),
      (e) => e.name === 'AbortError'
    );
  } finally {
    srv.close();
  }
});
