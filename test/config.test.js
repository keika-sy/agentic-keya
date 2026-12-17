'use strict';
// loadConfig yang rusak memanggil process.exit -> uji lewat child process
// dengan HOME temp (tidak menyentuh ~/.keya asli).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const CONFIG_LIB = path.join(__dirname, '..', 'lib', 'config.js');
const SNIPPET = `const c = require(${JSON.stringify(CONFIG_LIB)}); const cfg = c.loadConfig(); console.log(JSON.stringify({ provider: cfg.provider, model: cfg.model, baseURL: cfg.baseURL }));`;

function runWithHome(home) {
  try {
    const out = execFileSync(process.execPath, ['-e', SNIPPET], {
      env: { ...process.env, HOME: home },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout: out, stderr: '' };
  } catch (e) {
    return { status: e.status, stdout: e.stdout || '', stderr: e.stderr || '' };
  }
}

test('config: file rusak -> exit 1 + pesan jelas, file tidak diubah', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-cfg-'));
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  const cfgPath = path.join(home, '.keya', 'config.json');
  fs.writeFileSync(cfgPath, '{ ini bukan json,,');
  const r = runWithHome(home);
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /Config rusak di ~\/.keya\/config\.json/);
  assert.strictEqual(fs.readFileSync(cfgPath, 'utf8'), '{ ini bukan json,,'); // tidak ditimpa
});

test('config: file tidak ada -> default wajar', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-cfg-'));
  const r = runWithHome(home);
  assert.strictEqual(r.status, 0, r.stderr);
  const cfg = JSON.parse(r.stdout.trim());
  assert.strictEqual(cfg.baseURL, 'https://api.example.com/v1');
  assert.strictEqual(cfg.model, 'nama-model');
  assert.strictEqual(cfg.provider, 'default');
});

test('config: file valid v2 terbaca apa adanya', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-cfg-'));
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'punyaku',
    providers: { punyaku: { baseURL: 'https://contoh.invalid/v1', apiKey: 'x', model: 'm-1' } },
  }));
  const r = runWithHome(home);
  assert.strictEqual(r.status, 0, r.stderr);
  const cfg = JSON.parse(r.stdout.trim());
  assert.strictEqual(cfg.provider, 'punyaku');
  assert.strictEqual(cfg.model, 'm-1');
});
