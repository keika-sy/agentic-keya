'use strict';
// Test v0.24.8 — pilihan model/provider tersimpan permanen ke config.
// Bug: picker /model hanya mengubah memori session; quit-masuk keya
// model balik ke lama dan banner menampilkan nama basi.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const BIN = path.join(__dirname, '..', 'bin', 'keya.js');
const MODELS = Array.from({ length: 10 }, (_, i) => `grup/model-${String(i).padStart(2, '0')}`);
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function writeConfig(home, baseURL = 'https://api.example.com/v1') {
  const dir = path.join(home, '.keya');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: {
      satu: { baseURL, apiKey: 'kunci-uji-rahasia', model: 'grup/model-00', models: MODELS, catatan: 'jangan hilang' },
      dua: { baseURL, apiKey: 'kunci-uji-dua', model: 'grup/model-07', models: MODELS },
    },
    theme: 'matrix',
  }, null, 2));
}
function readConfig(home) {
  return JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
}
function runPipe(home, proj, input, extraEnv = {}, args = []) {
  const r = spawnSync('node', [...args, BIN], {
    cwd: proj,
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm', KEYA_MODEL: '', KEYA_PROVIDER: '', ...extraEnv },
    input, encoding: 'utf8', timeout: 20000,
  });
  return stripAnsi(r.stdout + r.stderr);
}

test('pipa: picker nomor + /model <nama> + /provider tersimpan, field lain utuh, restart banner konsisten', () => {
  const home = tmp('keya-persist-home-');
  const proj = tmp('keya-persist-proj-');
  writeConfig(home);

  let out = runPipe(home, proj, '/models\n2\n/exit\n');
  assert.match(out, /model: grup\/model-01 · provider: satu \(tersimpan di config\)/);
  let cfg = readConfig(home);
  assert.strictEqual(cfg.providers.satu.model, 'grup/model-01', 'pilihan picker tertulis ke config');
  assert.strictEqual(cfg.providers.satu.apiKey, 'kunci-uji-rahasia', 'apiKey tidak tersentuh');
  assert.strictEqual(cfg.providers.satu.catatan, 'jangan hilang', 'field ekstra utuh');
  assert.deepStrictEqual(cfg.providers.satu.models, MODELS);
  assert.strictEqual(cfg.theme, 'matrix');
  assert.ok(!out.includes('kunci-uji-rahasia'), 'apiKey tidak tercetak');

  out = runPipe(home, proj, '/model satu/grup/model-03\n/exit\n');
  assert.match(out, /grup\/model-01 · satu/, 'banner restart memakai model tersimpan, bukan model awal');
  assert.match(out, /model: grup\/model-03 · provider: satu \(tersimpan di config\)/);
  assert.strictEqual(readConfig(home).providers.satu.model, 'grup/model-03');

  out = runPipe(home, proj, '/provider\n2\n/exit\n');
  assert.match(out, /grup\/model-03 · satu/, 'banner sebelum ganti provider konsisten');
  assert.match(out, /\[provider active: dua · model grup\/model-07 · tersimpan di config\]/);
  cfg = readConfig(home);
  assert.strictEqual(cfg.activeProvider, 'dua', 'provider active tertulis ke config');
  assert.strictEqual(cfg.providers.satu.model, 'grup/model-03', 'model provider lama tidak ikut berubah');

  out = runPipe(home, proj, '/exit\n');
  assert.match(out, /grup\/model-07 · dua/, 'banner restart memakai provider + model tersimpan');
});

test('restart: request chat memakai model hasil pilihan session sebelumnya', async () => {
  const requests = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      requests.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Jawaban mock.' } }] }) + '\n\n'
        + 'data: ' + JSON.stringify({ choices: [], usage: { total_tokens: 5 } }) + '\n\n'
        + 'data: [DONE]\n\n');
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const home = tmp('keya-persist-req-home-');
    const proj = tmp('keya-persist-req-proj-');
    writeConfig(home, `http://127.0.0.1:${srv.address().port}/v1`);
    runPipe(home, proj, '/model satu/grup/model-04\n/exit\n');
    assert.strictEqual(readConfig(home).providers.satu.model, 'grup/model-04');

    const out = await new Promise((resolve, reject) => {
      const child = spawn('node', [BIN], {
        cwd: proj,
        env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm', KEYA_MODEL: '', KEYA_PROVIDER: '' },
      });
      let buf = '';
      let exited = false;
      const timer = setInterval(() => {
        if (!exited && stripAnsi(buf).includes('Jawaban mock.')) {
          exited = true;
          clearInterval(timer);
          child.stdin.end('/exit\n');
        }
      }, 50);
      setTimeout(() => { clearInterval(timer); try { child.kill('SIGKILL'); } catch {} }, 15000).unref();
      child.stdout.on('data', d => { buf += d; });
      child.stderr.on('data', d => { buf += d; });
      child.on('error', reject);
      child.on('exit', () => { clearInterval(timer); resolve(stripAnsi(buf)); });
      child.stdin.write('halo\n');
    });
    assert.match(out, /grup\/model-04 · satu/, 'banner session baru model pilihan');
    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].model, 'grup/model-04', 'request memakai model tersimpan');
  } finally {
    srv.close();
  }
});

test('failed writing config: peringatan jujur, session tetap model baru, config lama utuh', () => {
  const home = tmp('keya-persist-fail-home-');
  const proj = tmp('keya-persist-fail-proj-');
  writeConfig(home);
  // Root mengabaikan chmod read-only, jadi kegagalan rename disuntik
  // lewat preload yang hanya menggagalkan penulisan config.json.
  const preload = path.join(proj, 'failed-tulis.js');
  fs.writeFileSync(preload, `'use strict';
const fs = require('fs');
const orig = fs.renameSync;
fs.renameSync = (a, b) => {
  if (String(b).endsWith('config.json')) throw Object.assign(new Error('izin denied uji'), { code: 'EACCES' });
  return orig(a, b);
};
`);
  const out = runPipe(home, proj, '/model satu/grup/model-03\n/models\nq\n/exit\n', {}, ['-r', preload]);
  assert.match(out, /model: grup\/model-03 · provider: satu \(⚠ tidak tersimpan ke config \(izin denied uji \(kode EACCES\)\) — berlaku session ini saja\)/);
  assert.match(out, /• active grup\/model-03/, 'session tetap memakai model baru walau failed save');
  const cfg = readConfig(home);
  assert.strictEqual(cfg.providers.satu.model, 'grup/model-00', 'config lama tidak rusak/setengah tertulis');
  assert.strictEqual(cfg.providers.satu.apiKey, 'kunci-uji-rahasia');
  const sisa = fs.readdirSync(path.join(home, '.keya')).filter(n => n.includes('.tmp-'));
  assert.deepStrictEqual(sisa, [], 'file sementara dibersihkan saat failed');
});
