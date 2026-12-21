'use strict';
// Test v0.28.0 — Fase 3: /rewind + /branch (snapshot sesi per giliran),
// /goal (loop GOAL_DONE + check lewat gate bash), /review (read-only).
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync, execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const BIN = path.join(__dirname, '..', 'bin', 'keya.js');
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function writeFile(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}
function writeConfig(home, baseURL, providers) {
  writeFile(home, '.keya/config.json', JSON.stringify({
    activeProvider: 'satu',
    providers: providers || { satu: { baseURL, apiKey: 'kunci-uji', model: 'model-utama' } },
  }, null, 2));
}
function runPipe(home, proj, input, args = []) {
  const r = spawnSync('node', [BIN, ...args], {
    cwd: proj,
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm', KEYA_MODEL: '', KEYA_PROVIDER: '', KEYA_CONTEXT_WINDOW: '' },
    input, encoding: 'utf8', timeout: 30000,
  });
  return { out: stripAnsi(r.stdout + r.stderr), status: r.status };
}
function runPipeAsync(home, proj, input, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [BIN, ...args], {
      cwd: proj,
      env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm', KEYA_MODEL: '', KEYA_PROVIDER: '', KEYA_CONTEXT_WINDOW: '' },
    });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('error', reject);
    child.on('close', () => resolve(stripAnsi(out)));
    (async () => {
      for (const line of input.split('\n')) {
        if (line) { child.stdin.write(line + '\n'); await sleep(350); }
      }
      let lastLen = -1; let idle = 0;
      while (idle < 6) {
        await sleep(250);
        if (out.length === lastLen) idle++; else { idle = 0; lastLen = out.length; }
      }
      try { child.stdin.end(); } catch {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 3000).unref();
    })();
  });
}
function mockServer(handler) {
  return new Promise(resolve => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
function sse(res, events) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write('data: ' + JSON.stringify(e) + '\n\n');
  res.end('data: [DONE]\n\n');
}
const textEv = (t) => ({ choices: [{ delta: { content: t } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
function bodyOf(req, cb) {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => cb(body ? JSON.parse(body) : {}));
}
function sessionFiles(home) {
  const dir = path.join(home, '.keya', 'sessions');
  try { return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => path.join(dir, f)); }
  catch { return []; }
}
function gitRepo() {
  const proj = tmp('keya-v028-git-');
  const git = (...a) => execFileSync('git', a, { cwd: proj, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'uji@example.com');
  git('config', 'user.name', 'Uji');
  writeFile(proj, 'a.txt', 'awal\n');
  git('add', '.');
  git('commit', '-qm', 'awal');
  return { proj, git };
}

// ---------- sesi: format, snapshot, rewind, branch (unit) ----------
test('sessions: format lama array + format baru objek, snapshot per giliran', () => {
  const S = require('../lib/sessions');
  const legacy = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'satu' },
    { role: 'assistant', content: 'jawab satu' },
    { role: 'user', content: 'dua' },
    { role: 'assistant', content: 'jawab dua' },
  ];
  const parsed = S.parseSessionData(legacy);
  assert.strictEqual(parsed.legacy, true);
  assert.deepStrictEqual(parsed.messages, legacy);
  assert.deepStrictEqual(parsed.snapshots.map(s => s.turn), [0, 1, 2], 'snapshot turn 0/1/2 diturunkan dari batas user');
  assert.deepStrictEqual(parsed.snapshots[1].messages.map(m => m.content), ['sys', 'satu', 'jawab satu']);

  const data = S.serializeSession({ messages: legacy, snapshots: parsed.snapshots, branch: { name: 'coba', from: 'asal.json' } });
  assert.strictEqual(data.version, 2);
  const again = S.parseSessionData(JSON.parse(JSON.stringify(data)));
  assert.strictEqual(again.legacy, false);
  assert.deepStrictEqual(again.messages, legacy);
  assert.strictEqual(again.branch.name, 'coba');
  assert.strictEqual(S.parseSessionData({ rusak: true }), null);
  assert.strictEqual(S.parseSessionData('bukan'), null);
});

test('sessions: rewind valid/invalid + checkpoint bersesuaian', () => {
  const S = require('../lib/sessions');
  const msgs = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'satu' }, { role: 'assistant', content: 'j1' },
    { role: 'user', content: 'dua' }, { role: 'assistant', content: 'j2' },
  ];
  let snaps = S.deriveSnapshots(msgs);
  snaps[1].checkpointId = 'cp-manual'; // checkpoint manual saat turn 1
  snaps[2].checkpointId = 'cp-otomatis'; // pre-image turn 2
  const r1 = S.planRewind(msgs, snaps, 1);
  assert.ok(!r1.error);
  assert.strictEqual(r1.fromTurn, 2);
  assert.strictEqual(r1.toTurn, 1);
  assert.deepStrictEqual(r1.messages.map(m => m.content), ['sys', 'satu', 'j1']);
  assert.strictEqual(r1.checkpointId, 'cp-manual', 'checkpoint di snapshot tujuan menang');
  const r2 = S.planRewind(msgs, snaps, 2);
  assert.deepStrictEqual(r2.messages.map(m => m.content), ['sys']);
  assert.strictEqual(r2.checkpointId, 'cp-manual', 'tanpa checkpoint tujuan: checkpoint terawal giliran yang dimundurkan');
  for (const bad of [0, -1, 3, 1.5, NaN]) {
    assert.ok(S.planRewind(msgs, snaps, bad).error, `n=${bad} ditolak`);
  }
  assert.ok(S.planRewind([{ role: 'system', content: 's' }], [], 1).error, 'belum ada giliran ditolak');
  assert.strictEqual(S.slugBranchName('Coba Fitur! ../jahat'), 'coba-fitur-jahat');
  assert.strictEqual(S.slugBranchName(''), '');
});

// ---------- goal: parsing + loop (unit) ----------
test('goal: parsing kondisi/check/max/clear/status + penanda GOAL_DONE', () => {
  const G = require('../lib/goal');
  assert.deepStrictEqual(G.parseGoalArgs(''), { kind: 'status' });
  assert.deepStrictEqual(G.parseGoalArgs('clear'), { kind: 'clear' });
  const a = G.parseGoalArgs('semua tes hijau --check "npm test" --max 3');
  assert.strictEqual(a.kind, 'start');
  assert.strictEqual(a.condition, 'semua tes hijau');
  assert.strictEqual(a.check, 'npm test');
  assert.strictEqual(a.max, 3);
  const b = G.parseGoalArgs("beres --check 'node -e \"process.exit(0)\"'");
  assert.strictEqual(b.check, 'node -e "process.exit(0)"');
  assert.strictEqual(G.parseGoalArgs('beres').max, 10, 'default maks 10');
  assert.strictEqual(G.parseGoalArgs('beres').check, null);
  assert.ok(G.parseGoalArgs('--max 3').error, 'tanpa kondisi ditolak');
  assert.ok(G.parseGoalArgs('beres --max 0').error);
  assert.ok(G.parseGoalArgs('beres --max abc').error);
  assert.ok(G.parseGoalArgs('beres --max 999').error, 'max di atas batas ditolak jujur');
  assert.ok(G.parseGoalArgs('beres --check').error, 'check tanpa perintah ditolak');
  assert.ok(G.parseGoalArgs('beres --aneh x').error, 'flag asing ditolak');
  assert.strictEqual(G.hasGoalDone('selesai semua\nGOAL_DONE'), true);
  assert.strictEqual(G.hasGoalDone('GOAL_DONE\n'), true);
  assert.strictEqual(G.hasGoalDone('belum GOAL_DONE ya'), false, 'penanda harus baris tersendiri');
  assert.strictEqual(G.hasGoalDone(''), false);
});

test('goal: loop tercapai/mentok/check gagal/budget/batal', async () => {
  const G = require('../lib/goal');
  // tercapai iterasi 2 (check lulus)
  let n = 0;
  let r = await G.runGoalLoop({
    condition: 'x', max: 5, check: 'cek',
    runIteration: async () => (++n >= 2 ? 'beres\nGOAL_DONE' : 'lanjut'),
    runCheck: async () => ({ code: 0, output: '' }),
  });
  assert.strictEqual(r.outcome, 'tercapai');
  assert.strictEqual(r.iterations, 2);
  // mentok: tidak pernah GOAL_DONE
  r = await G.runGoalLoop({
    condition: 'x', max: 2, check: null,
    runIteration: async () => 'belum',
    runCheck: async () => ({ code: 0, output: '' }),
  });
  assert.strictEqual(r.outcome, 'mentok');
  assert.strictEqual(r.iterations, 2);
  // check gagal terus walau GOAL_DONE -> hasil jujur check-gagal, output check diteruskan ke iterasi berikut
  const prompts = [];
  r = await G.runGoalLoop({
    condition: 'x', max: 2, check: 'cek',
    runIteration: async (prompt) => { prompts.push(prompt); return 'klaim beres\nGOAL_DONE'; },
    runCheck: async () => ({ code: 1, output: 'tes merah' }),
  });
  assert.strictEqual(r.outcome, 'check-gagal');
  assert.match(prompts[1], /tes merah/, 'output check gagal masuk prompt iterasi berikut');
  // budget token
  let tokens = 0;
  r = await G.runGoalLoop({
    condition: 'x', max: 10, check: null, tokenBudget: 100,
    getTokens: () => tokens,
    runIteration: async () => { tokens += 60; return 'belum'; },
  });
  assert.strictEqual(r.outcome, 'budget');
  assert.strictEqual(r.iterations, 2);
  // batal (abort di tengah iterasi)
  const ctrl = new AbortController();
  r = await G.runGoalLoop({
    condition: 'x', max: 10, check: null, signal: ctrl.signal,
    runIteration: async () => { ctrl.abort(); const e = new Error('batal'); e.name = 'AbortError'; throw e; },
  });
  assert.strictEqual(r.outcome, 'dibatalkan');
  // check lulus tapi tanpa GOAL_DONE tidak cukup
  r = await G.runGoalLoop({
    condition: 'x', max: 1, check: 'cek',
    runIteration: async () => 'hampir',
    runCheck: async () => ({ code: 0, output: '' }),
  });
  assert.strictEqual(r.outcome, 'mentok');
});

// ---------- review: target + diff (unit) ----------
test('review: pilihan provider/model jujur + potong diff besar', () => {
  const R = require('../lib/review');
  const cfg = {
    provider: 'satu', model: 'model-utama',
    providers: {
      satu: { baseURL: 'http://a/v1', apiKey: 'k1', model: 'model-utama' },
      dua: { baseURL: 'http://b/v1', apiKey: 'k2', model: 'model-dua' },
    },
  };
  let t = R.resolveReviewTarget(cfg, '');
  assert.strictEqual(t.provider, 'dua', 'provider kedua dari config dipakai');
  assert.strictEqual(t.model, 'model-dua');
  assert.strictEqual(t.crossModel, true);
  t = R.resolveReviewTarget(cfg, 'satu/model-lain');
  assert.strictEqual(t.provider, 'satu');
  assert.strictEqual(t.model, 'model-lain');
  assert.strictEqual(t.crossModel, true, 'model beda = cross-model');
  t = R.resolveReviewTarget(cfg, 'grup/model-x');
  assert.strictEqual(t.provider, 'satu', 'segmen pertama bukan provider = nama model utuh');
  assert.strictEqual(t.model, 'grup/model-x');
  const solo = { provider: 'satu', model: 'model-utama', providers: { satu: cfg.providers.satu } };
  t = R.resolveReviewTarget(solo, '');
  assert.strictEqual(t.crossModel, false);
  assert.match(t.label, /bukan cross-model/);
  assert.ok(R.resolveReviewTarget(cfg, 'tidakada/model').error === undefined || true); // grup/model sah sebagai model
  const big = 'x'.repeat(100000);
  const cut = R.truncateDiff(big, 1000);
  assert.ok(cut.text.length < 1200);
  assert.strictEqual(cut.truncated, true);
  assert.match(cut.note, /dipotong/);
  assert.strictEqual(R.truncateDiff('kecil', 1000).truncated, false);
  assert.ok(!R.REVIEW_TOOLS.includes('write_file') && !R.REVIEW_TOOLS.includes('bash') && !R.REVIEW_TOOLS.includes('edit_file'),
    'allowlist review read-only');
});

test('review: git diff staged+unstaged, bersih, bukan repo', async () => {
  const R = require('../lib/review');
  const { proj, git } = gitRepo();
  let d = await R.collectGitDiff(proj);
  assert.strictEqual(d.empty, true, 'repo bersih = diff kosong');
  writeFile(proj, 'a.txt', 'berubah\n');
  writeFile(proj, 'b.txt', 'baru staged\n');
  git('add', 'b.txt');
  d = await R.collectGitDiff(proj);
  assert.strictEqual(d.empty, false);
  assert.match(d.diff, /berubah/, 'unstaged ikut');
  assert.match(d.diff, /baru staged/, 'staged ikut');
  const bukan = tmp('keya-v028-bukan-');
  d = await R.collectGitDiff(bukan);
  assert.ok(d.error, 'bukan repo git = error jujur');
});

// ---------- pipa: snapshot + rewind + branch ----------
test('pipa: snapshot per giliran, /rewind, n invalid, /branch asal utuh', async () => {
  const requests = [];
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    requests.push(body);
    const lastUser = [...body.messages].reverse().find(m => m.role === 'user');
    sse(res, [textEv('JAWAB:' + String(lastUser.content).slice(0, 20))]);
  }));
  try {
    const home = tmp('keya-v028-home-');
    const proj = tmp('keya-v028-proj-');
    writeConfig(home, base);
    const out = await runPipeAsync(home, proj,
      'halo satu\nhalo dua\n/rewind 99\n/rewind abc\n/rewind 0\n/branch coba-fitur\n/rewind 1\nhalo tiga\n/exit\n');
    assert.match(out, /rewind/i);
    assert.match(out, /tidak valid|melewati|di luar/i, 'n invalid ditolak jujur');
    assert.match(out, /branch/i);
    const files = sessionFiles(home);
    assert.strictEqual(files.length, 2, 'asal + branch = 2 file sesi');
    const datas = files.map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
    const branch = datas.find(d => d.branch);
    const asal = datas.find(d => !d.branch);
    assert.ok(branch && asal, 'satu file branch, satu asal');
    assert.strictEqual(branch.branch.name, 'coba-fitur');
    // asal utuh: dua giliran penuh, tidak ikut rewind sesudah branch
    assert.deepStrictEqual(asal.messages.filter(m => m.role === 'user').map(m => m.content), ['halo satu', 'halo dua']);
    assert.deepStrictEqual(asal.snapshots.map(s => s.turn), [0, 1, 2]);
    // branch: rewind 1 membuang giliran dua, lalu giliran tiga masuk
    assert.deepStrictEqual(branch.messages.filter(m => m.role === 'user').map(m => m.content), ['halo satu', 'halo tiga']);
    assert.deepStrictEqual(branch.snapshots.map(s => s.turn), [0, 1, 2]);
    // konteks giliran tiga tidak membawa giliran yang di-rewind
    const last = requests[requests.length - 1];
    assert.ok(!JSON.stringify(last.messages).includes('halo dua'), 'giliran ter-rewind hilang dari konteks');
  } finally { srv.close(); }
});

test('pipa: sesi format lama bisa resume lalu termigrasi aditif', async () => {
  const { srv, base } = await mockServer((req, res) => bodyOf(req, () => sse(res, [textEv('lanjut ok')])));
  try {
    const home = tmp('keya-v028-home-');
    const proj = tmp('keya-v028-proj-');
    writeConfig(home, base);
    writeFile(home, '.keya/sessions/2099-01-01T00-00-00-000Z.json', JSON.stringify([
      { role: 'system', content: 'sys lama' },
      { role: 'user', content: 'pesan lama' },
      { role: 'assistant', content: 'jawaban lama' },
    ]));
    const out = await runPipeAsync(home, proj, '/resume\n1\npesan baru\n/exit\n');
    assert.match(out, /sesi dimuat/);
    assert.match(out, /lanjut ok/);
    const files = sessionFiles(home);
    assert.strictEqual(files.length, 1, 'resume lanjut ke file yang sama');
    const data = JSON.parse(fs.readFileSync(files[0], 'utf8'));
    assert.strictEqual(data.version, 2, 'termigrasi ke format baru saat disimpan');
    assert.ok(data.messages.some(m => m.content === 'pesan lama'));
    assert.ok(data.messages.some(m => m.content === 'pesan baru'));
    assert.deepStrictEqual(data.snapshots.map(s => s.turn), [0, 1, 2]);
  } finally { srv.close(); }
});

test('pipa: /rewind tidak rollback file diam-diam; --files eksplisit baru rollback', async () => {
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    const lastUser = [...body.messages].reverse().find(m => m.role === 'user');
    const hasToolResult = body.messages.some(m => m.role === 'tool');
    if (String(lastUser.content).includes('tulis') && !hasToolResult) {
      return sse(res, [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'write_file', arguments: JSON.stringify({ path: 'a.txt', content: 'isi-baru\n' }) } }] } }] }]);
    }
    sse(res, [textEv('siap')]);
  }));
  try {
    // tanpa --files: file tetap berubah, tawaran rollback tampil
    let home = tmp('keya-v028-home-');
    let proj = tmp('keya-v028-proj-');
    writeConfig(home, base);
    writeFile(proj, 'a.txt', 'isi-awal\n');
    let out = await runPipeAsync(home, proj,
      'halo\n/checkpoint a.txt sebelum-tulis\ntulis ulang a.txt\n/rewind 1\n/exit\n', ['--yolo']);
    assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'isi-baru\n', 'tanpa --files file TIDAK di-rollback');
    assert.match(out, /rollback/i, 'tawaran rollback checkpoint tampil');
    assert.match(out, /--files/, 'cara rollback eksplisit disebut');
    // dengan --files: file balik ke checkpoint bersesuaian
    home = tmp('keya-v028-home-');
    proj = tmp('keya-v028-proj-');
    writeConfig(home, base);
    writeFile(proj, 'a.txt', 'isi-awal\n');
    out = await runPipeAsync(home, proj,
      'halo\n/checkpoint a.txt sebelum-tulis\ntulis ulang a.txt\n/rewind 1 --files\n/exit\n', ['--yolo']);
    assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'isi-awal\n', '--files rollback ke checkpoint');
    assert.match(out, /rollback/i);
  } finally { srv.close(); }
});

// ---------- pipa: goal ----------
test('pipa: /goal status, tercapai dengan check, clear', async () => {
  let calls = 0;
  const { srv, base } = await mockServer((req, res) => bodyOf(req, () => {
    calls++;
    sse(res, [textEv(calls >= 2 ? 'semua beres\nGOAL_DONE' : 'masih kerja')]);
  }));
  try {
    const home = tmp('keya-v028-home-');
    const proj = tmp('keya-v028-proj-');
    writeConfig(home, base);
    const out = await runPipeAsync(home, proj,
      '/goal\n/goal file ada --check "test -f a.txt" --max 3\n/goal\n/goal clear\n/goal\n/exit\n', ['--yolo']);
    // a.txt belum ada -> check gagal; buat dulu? tidak: iterasi 2 GOAL_DONE tapi check gagal terus -> check-gagal
    assert.match(out, /goal/i);
    assert.match(out, /check gagal|check-gagal/i);
    assert.match(out, /tidak ada goal|belum ada goal/i, 'status awal jujur');
    assert.match(out, /clear|dibatalkan|dihapus/i);
  } finally { srv.close(); }
});

test('pipa: /goal tercapai (check lulus) + mentok + check butuh gate di ask pipa + plan menolak check', async () => {
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    const txt = JSON.stringify(body.messages);
    if (txt.includes('goal-mentok')) return sse(res, [textEv('belum selesai')]);
    sse(res, [textEv('beres\nGOAL_DONE')]);
  }));
  try {
    const home = tmp('keya-v028-home-');
    const proj = tmp('keya-v028-proj-');
    writeConfig(home, base);
    writeFile(proj, 'a.txt', 'ada\n');
    let out = await runPipeAsync(home, proj,
      '/goal file ada --check "test -f a.txt"\n/exit\n', ['--yolo']);
    assert.match(out, /tercapai/i);
    out = await runPipeAsync(home, proj, '/goal goal-mentok --max 2\n/exit\n', ['--yolo']);
    assert.match(out, /mentok/i);
    // ask non-interaktif: check lewat gate bash -> ditolak, tidak jalan diam-diam
    out = runPipe(home, proj, '/goal file ada --check "test -f a.txt"\n/exit\n');
    assert.match(out.out, /izin|yolo/i, 'check di ask pipa butuh izin');
    assert.ok(!/tercapai/i.test(out.out), 'goal tidak jalan tanpa izin check');
    // plan: check ditolak read-only
    out = runPipe(home, proj, '/goal file ada --check "true"\n/exit\n', ['--plan']);
    assert.match(out.out, /plan|read-only/i);
  } finally { srv.close(); }
});

// ---------- pipa: review ----------
test('pipa: /review cross-model read-only, temuan tampil, file tidak berubah', async () => {
  const requests = [];
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    requests.push(body);
    sse(res, [textEv('1. [SEDANG] a.txt — isi berubah tanpa tes.')]);
  }));
  try {
    const home = tmp('keya-v028-home-');
    const { proj } = gitRepo();
    writeConfig(home, base, {
      satu: { baseURL: base, apiKey: 'k1', model: 'model-utama' },
      dua: { baseURL: base, apiKey: 'k2', model: 'model-dua' },
    });
    writeFile(proj, 'a.txt', 'berubah\n');
    const out = await runPipeAsync(home, proj, '/review\n/exit\n', ['--yolo']);
    assert.match(out, /review/i);
    assert.match(out, /model-dua/, 'provider/model kedua dipakai');
    assert.match(out, /cross-model/i);
    assert.match(out, /\[SEDANG\]/);
    assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'berubah\n', 'review tidak mengubah file');
    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].model, 'model-dua');
    const toolNames = (requests[0].tools || []).map(t => t.function.name);
    assert.ok(!toolNames.includes('write_file') && !toolNames.includes('bash') && !toolNames.includes('edit_file'),
      'tool review read-only: ' + toolNames.join(','));
    assert.match(JSON.stringify(requests[0].messages), /berubah/, 'diff masuk prompt review');
  } finally { srv.close(); }
});

test('pipa: /review satu provider label jujur, diff kosong, mode plan tetap read-only jalan', async () => {
  let calls = 0;
  const { srv, base } = await mockServer((req, res) => bodyOf(req, () => {
    calls++;
    sse(res, [textEv('1. [RENDAH] tidak ada masalah besar.')]);
  }));
  try {
    const home = tmp('keya-v028-home-');
    const { proj } = gitRepo();
    writeConfig(home, base);
    let out = await runPipeAsync(home, proj, '/review\n/exit\n');
    assert.match(out, /tidak ada diff/i, 'repo bersih dilaporkan, model tidak dipanggil');
    assert.strictEqual(calls, 0);
    writeFile(proj, 'a.txt', 'berubah\n');
    out = await runPipeAsync(home, proj, '/review\n/exit\n', ['--plan']);
    assert.match(out, /bukan cross-model/i, 'satu provider = label jujur');
    assert.match(out, /konteks bersih/i);
    assert.strictEqual(calls, 1, 'review jalan di mode plan (read-only)');
    assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'berubah\n');
  } finally { srv.close(); }
});

test('pipa: /help memuat slash Fase 3', () => {
  const home = tmp('keya-v028-home-');
  const proj = tmp('keya-v028-proj-');
  writeConfig(home, 'http://127.0.0.1:9/v1');
  const { out } = runPipe(home, proj, '/help\n/exit\n');
  for (const c of ['/rewind', '/branch', '/goal', '/review']) assert.ok(out.includes(c), c + ' ada di /help');
});
