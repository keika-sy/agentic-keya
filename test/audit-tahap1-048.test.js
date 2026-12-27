'use strict';
// v0.48.0 audit tahap 1 (temuan 1-3):
//  1. git_diff + /review tidak mengirim diff file rahasia ke provider
//     (eksklusi path rahasia + catatan jujur, termasuk rename
//     rahasia->nama netral dan mode plan).
//  2. Measurement swarm: spawn array + env tersaring + hardening git
//     yang sama (core.fsmonitor repo asing tidak dieksekusi).
//  3. Failover interaktif: error transien (429) tetap failover ke
//     cadangan; batas token pertama interaktif tetap bertanya dan
//     tidak failover diam-diam sebelum pilihan user.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const write = (dir, name, content) => fs.writeFileSync(path.join(dir, name), content);
function gitRepo() {
  const proj = tmp('keya-tahap1-repo-');
  const git = (...args) => execFileSync('git', args, { cwd: proj, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'uji@contoh.id');
  git('config', 'user.name', 'Uji');
  return { proj, git };
}

// ---------- temuan 1: diff rahasia tidak bocor ----------
test('tahap1-1: git_diff mengecualikan .env/kunci (unstaged+staged), file normal + .env.example tetap tampil', async () => {
  const { proj, git } = gitRepo();
  write(proj, '.env', 'KUNCI=awal-rahasia\n');
  write(proj, 'app.js', 'console.log(1);\n');
  write(proj, '.env.example', 'KUNCI=contoh\n');
  git('add', '.'); git('commit', '-qm', 'awal');
  write(proj, '.env', 'KUNCI=bocor-unstaged-123\n');
  write(proj, 'app.js', 'console.log(2);\n');
  write(proj, '.env.example', 'KUNCI=contoh-baru\n');
  const { execTool } = require('../lib/tools');
  const unstaged = await execTool('git_diff', {}, { cwd: proj });
  assert.ok(!unstaged.includes('bocor-unstaged-123'), 'isi .env unstaged tidak terkirim: ' + unstaged);
  assert.ok(!unstaged.includes('awal-rahasia'), 'isi lama .env juga tidak terkirim');
  assert.match(unstaged, /console\.log\(2\)/, 'diff file normal tetap tampil');
  assert.match(unstaged, /contoh-baru/, '.env.example bukan rahasia, tetap tampil');
  assert.match(unstaged, /file rahasia dikecualikan: \.env/, 'catatan jujur menyebut file yang dikecualikan');

  write(proj, 'kunci.pem', '-----BEGIN CONTOH-----\nbocor-pem-456\n');
  git('add', '.env', 'kunci.pem');
  const staged = await execTool('git_diff', { staged: true }, { cwd: proj });
  assert.ok(!staged.includes('bocor-unstaged-123'), 'isi .env staged tidak terkirim');
  assert.ok(!staged.includes('bocor-pem-456'), 'isi .pem staged tidak terkirim');
  assert.match(staged, /file rahasia dikecualikan:/, 'catatan eksklusi staged ada');
});

test('tahap1-1: git_diff hanya-rahasia = catatan saja; rename rahasia->netral dikecualikan; plan tetap aman', async () => {
  const { proj, git } = gitRepo();
  write(proj, '.env', 'KUNCI=isi-rename-789\n');
  write(proj, 'a.txt', 'tetap\n');
  git('add', '.'); git('commit', '-qm', 'awal');
  write(proj, '.env', 'KUNCI=berubah-saja-000\n');
  const { execTool } = require('../lib/tools');
  const { checkPermission } = require('../lib/agent-permission');
  const planGate = { mode: 'plan', interactive: false, ask: async () => 'n' };
  assert.strictEqual(await checkPermission(planGate, 'git_diff', {}, proj), true,
    'git_diff tetap boleh di plan (read-only) — keamanannya dari eksklusi isi');
  const only = await execTool('git_diff', {}, { cwd: proj });
  assert.ok(!only.includes('berubah-saja-000') && !only.includes('isi-rename-789'),
    'diff hanya-rahasia tidak memuat isi: ' + only);
  assert.match(only, /file rahasia dikecualikan: \.env/);

  git('checkout', '--', '.env');
  git('mv', '.env', 'catatan.txt');
  const renamed = await execTool('git_diff', { staged: true }, { cwd: proj });
  assert.ok(!renamed.includes('isi-rename-789'),
    'rename .env->catatan.txt tidak membocorkan isi lewat nama netral: ' + renamed);
  assert.match(renamed, /file rahasia dikecualikan: \.env/);
});

test('tahap1-1: /review collectGitDiff mengecualikan rahasia + catatan ke reviewer', async () => {
  const { proj, git } = gitRepo();
  write(proj, '.env', 'KUNCI=awal\n');
  write(proj, 'app.js', 'satu\n');
  git('add', '.'); git('commit', '-qm', 'awal');
  write(proj, '.env', 'KUNCI=bocor-review-321\n');
  write(proj, 'app.js', 'dua\n');
  const R = require('../lib/review');
  const d = await R.collectGitDiff(proj);
  assert.ok(!d.error, d.error);
  assert.strictEqual(d.empty, false);
  assert.ok(!d.diff.includes('bocor-review-321'), 'diff review tidak memuat isi .env: ' + d.diff);
  assert.match(d.diff, /dua/, 'diff normal tetap direview');
  assert.deepStrictEqual(d.secretExcluded, ['.env']);
  const task = R.reviewTask(d.diff, { untracked: d.untracked, secretExcluded: d.secretExcluded });
  assert.match(task, /file rahasia dikecualikan: \.env/, 'reviewer diberi tahu ada yang tidak direview');
  assert.ok(!task.includes('bocor-review-321'));

  // Hanya rahasia yang berubah: empty jujur + secretExcluded tercatat.
  git('checkout', '--', 'app.js');
  const d2 = await R.collectGitDiff(proj);
  assert.strictEqual(d2.empty, true, 'tidak ada diff non-rahasia = empty');
  assert.deepStrictEqual(d2.secretExcluded, ['.env']);
  assert.ok(!d2.diff.includes('bocor-review-321'));
});

// ---------- temuan 2: measurement hardening ----------
test('tahap1-2: measurement git status tidak menjalankan core.fsmonitor repo asing', async () => {
  const { proj, git } = gitRepo();
  write(proj, 'a.txt', 'isi\n');
  git('add', '.'); git('commit', '-qm', 'awal');
  const pwn = path.join(proj, 'PWNED-fsmonitor');
  git('config', 'core.fsmonitor', `touch ${pwn}`);
  write(proj, 'a.txt', 'berubah\n');
  const { measureRunner } = require('../lib/agent-swarm');
  const run = measureRunner(proj, null);
  const r = await run('git status --porcelain');
  assert.match(r.stdout, /a\.txt/, 'status tetap terbaca: ' + r.stdout);
  assert.ok(!fs.existsSync(pwn), 'fsmonitor repo tidak dieksekusi measurement');
  // Env repo dari environment dibuang (gitSafeEnv): GIT_DIR bogus
  // tidak mengalihkan repo yang diukur.
  const prevGitDir = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(proj, 'bukan-repo');
  try {
    const r2 = await run('git status --porcelain');
    assert.match(r2.stdout, /a\.txt/, 'GIT_DIR lingkungan diabaikan: ' + r2.stdout);
  } finally {
    if (prevGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prevGitDir;
  }
  // Bukan allowlist = tidak dijalankan sama sekali (tanpa shell).
  await assert.rejects(run('git status; touch ' + pwn), /allowlist/);
  assert.ok(!fs.existsSync(pwn), 'metakarakter shell tidak dieksekusi');
});

test('tahap1-2: measurement git diff mengecualikan rahasia; git show/log --patch ditolak allowlist', async () => {
  const { proj, git } = gitRepo();
  write(proj, '.env', 'KUNCI=awal\n');
  write(proj, 'app.js', 'satu\n');
  git('add', '.'); git('commit', '-qm', 'awal');
  write(proj, '.env', 'KUNCI=bocor-measure-654\n');
  write(proj, 'app.js', 'dua\n');
  const { measureRunner } = require('../lib/agent-swarm');
  const { isReadOnlyMeasureCommand } = require('../lib/lane-handoff');
  const r = await measureRunner(proj, null)('git diff');
  assert.ok(!r.stdout.includes('bocor-measure-654'), 'measurement diff tidak memuat isi .env');
  assert.match(r.stdout, /dua/, 'diff normal tetap terukur');
  assert.match(r.stdout, /file rahasia dikecualikan: \.env/);
  assert.strictEqual(isReadOnlyMeasureCommand('git show'), false, 'git show polos = diff commit, ditolak');
  assert.strictEqual(isReadOnlyMeasureCommand('git show --patch'), false);
  assert.strictEqual(isReadOnlyMeasureCommand('git log --patch'), false);
  assert.strictEqual(isReadOnlyMeasureCommand('git show --stat'), true, 'bentuk stat tetap boleh diukur');
  assert.strictEqual(isReadOnlyMeasureCommand('git log --oneline'), true);
  assert.strictEqual(isReadOnlyMeasureCommand('git diff --stat'), true);
});

// ---------- temuan 3: failover interaktif ----------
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
const sseText = (res, text) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\ndata: [DONE]\n\n');
};
function mockRenderer(events) {
  return {
    setStatus() {}, beginResponse() {}, providerPhase() {},
    text(t) { events.push('text:' + t.trim()); },
    endResponse() {}, reasoningFallback() {}, toolStart() {}, toolExec() {},
    toolResult() {}, usageDelta() {}, flushTree() {},
    note(t) { events.push('note:' + t); }, async usage() {},
  };
}
const twoCfg = (primaryBase, fbBase) => ({
  baseURL: primaryBase, apiKey: '', model: 'model-utama', provider: 'utama',
  retryBaseMs: 1, retryMax: 0, firstTokenTimeoutMs: 200,
  fallbackProviders: ['cadangan'],
  providers: {
    utama: { baseURL: primaryBase, apiKey: '', model: 'model-utama' },
    cadangan: { baseURL: fbBase, apiKey: '', model: 'model-cadangan' },
  },
});
const gateYolo = () => ({ mode: 'yolo', interactive: true, auto: false, ask: async () => 'n' });

test('tahap1-3: interaktif 429 -> failover ke cadangan, prompt token-pertama tidak muncul', async () => {
  let primaryHits = 0; let fbHits = 0;
  const bad = await mockServer(async (req, res) => {
    await readBody(req); primaryHits++;
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'rate limited' } }));
  });
  const good = await mockServer(async (req, res) => {
    await readBody(req); fbHits++;
    sseText(res, 'dari cadangan');
  });
  try {
    const { runTurn } = require('../lib/agent');
    const events = [];
    let asked = 0;
    const messages = [{ role: 'user', content: 'halo' }];
    await runTurn(twoCfg(bad.base, good.base), messages, {
      cwd: tmp('keya-tahap1-proj-'), gate: gateYolo(), renderer: mockRenderer(events),
      home: tmp('keya-tahap1-home-'),
      askFirstTokenTimeout: async () => { asked++; return null; },
    });
    assert.strictEqual(primaryHits, 1, 'utama dicoba sekali (retryMax 0)');
    assert.strictEqual(fbHits, 1, 'cadangan kena hit di mode interaktif (dulu 0)');
    assert.strictEqual(asked, 0, '429 bukan kasus token pertama — tidak bertanya');
    assert.ok(events.includes('text:dari cadangan'), events.join(','));
    assert.ok(events.some(e => /failover/.test(e)), 'catatan failover jujur: ' + events.join(','));
  } finally { bad.srv.close(); good.srv.close(); }
});

test('tahap1-3: interaktif batas token pertama tetap bertanya, cadangan tidak kena sebelum pilihan', async () => {
  let fbHits = 0;
  const slow = await mockServer(async (req, res) => {
    await readBody(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: 'mikir…' } }] }) + '\n\n');
    const iv = setInterval(() => {
      try { res.write('data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: '…' } }] }) + '\n\n'); } catch {}
    }, 40);
    res.on('close', () => clearInterval(iv));
  });
  const good = await mockServer(async (req, res) => {
    await readBody(req); fbHits++;
    sseText(res, 'dari cadangan');
  });
  try {
    const { runTurn } = require('../lib/agent');
    const events = [];
    let specSeen = null;
    await assert.rejects(
      runTurn(twoCfg(slow.base, good.base), [{ role: 'user', content: 'halo' }], {
        cwd: tmp('keya-tahap1-proj-'), gate: gateYolo(), renderer: mockRenderer(events),
        home: tmp('keya-tahap1-home-'),
        askFirstTokenTimeout: async (spec) => {
          specSeen = spec;
          return { selected: [spec.options[2].label], other: null }; // Batalkan
        },
      }),
      (e) => e.code === 'KEYA_FIRST_TOKEN_TIMEOUT');
    assert.ok(specSeen, 'pilihan lanjut/ganti/batal tetap ditampilkan');
    assert.strictEqual(fbHits, 0, 'failover token-pertama ditahan sampai pilihan user');
  } finally { slow.srv.close(); good.srv.close(); }
});
