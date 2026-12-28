'use strict';
// Test audit fase 3a — temuan 8 (picker pipa basi menelan chat),
// 9 (/checkpoint delete tanpa argumen mengdelete terakhir),
// 10 (rollback menimpa edit manual tanpa peringatan/pengaman),
// 11 (job abaikan SIGTERM jadi orphan).
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const BIN = path.join(__dirname, '..', 'bin', 'keya.js');
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function writeConfig(home, baseURL) {
  const dir = path.join(home, '.keya');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: { satu: { baseURL, apiKey: 'kunci-uji', model: 'grup/model-00' } },
  }, null, 2));
}
function runPipe(home, proj, input, args = []) {
  const r = spawnSync('node', [BIN, ...args], {
    cwd: proj,
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm', KEYA_MODEL: '', KEYA_PROVIDER: '' },
    input, encoding: 'utf8', timeout: 30000,
  });
  return stripAnsi(r.stdout + r.stderr);
}
function runPipeAsync(home, proj, input, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [BIN, ...args], {
      cwd: proj,
      env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm', KEYA_MODEL: '', KEYA_PROVIDER: '' },
    });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('error', reject);
    child.on('close', () => resolve(stripAnsi(out)));
    (async () => {
      for (const line of input.split('\n')) {
        if (line) { child.stdin.write(line + '\n'); await sleep(250); }
      }
      let lastLen = -1; let idle = 0;
      while (idle < 4) {
        await sleep(250);
        if (out.length === lastLen) idle++; else { idle = 0; lastLen = out.length; }
      }
      try { child.stdin.end(); } catch {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000).unref();
    })();
  });
}
function mockServer(handler) {
  return new Promise(resolve => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
function sseText(res, text) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n');
  res.end('data: [DONE]\n\n');
}
// Mock chat: catat semua msgs user yang benar-benar sampai ke model.
async function mockChat() {
  const users = [];
  const { srv, base } = await mockServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      try {
        for (const m of JSON.parse(body).messages || []) {
          if (m.role === 'user' && typeof m.content === 'string') users.push(m.content);
        }
      } catch {}
      sseText(res, 'jawaban model');
    });
  });
  return { srv, base, users };
}

// ---------- temuan 8: picker pipa basi ----------
test('audit3a-8: /theme lalu /theme mono — chat berikutnya tidak ditelan picker', async () => {
  const { srv, base, users } = await mockChat();
  try {
    const home = tmp('keya-a3a-home-');
    const proj = tmp('keya-a3a-proj-');
    writeConfig(home, base);
    const out = await runPipeAsync(home, proj, '/theme\n/theme mono\nhalo sesudah picker\n/exit\n');
    assert.match(out, /Select tema/);
    assert.match(out, /\[tema: mono\]/);
    assert.ok(users.some(u => u.includes('halo sesudah picker')),
      'chat sampai ke model, bukan ditelan picker: ' + JSON.stringify(users));
    assert.match(out, /jawaban model/);
  } finally { srv.close(); }
});

test('audit3a-8: slash lain melepas picker; 2x invalid masih bisa memilih', async () => {
  const { srv, base, users } = await mockChat();
  try {
    const home = tmp('keya-a3a-home-');
    const proj = tmp('keya-a3a-proj-');
    writeConfig(home, base);
    // /theme -> /cost (slash lain) -> chat lolos
    let out = await runPipeAsync(home, proj, '/theme\n/cost\nhalo slash lain\n/exit\n');
    assert.ok(users.some(u => u.includes('halo slash lain')), JSON.stringify(users));
    // 2x jawaban invalid lalu nomor valid tetap memilih tema matrix (6)
    out = await runPipeAsync(home, proj, '/theme\nbukan-tema\njuga-bukan\n6\n/exit\n');
    assert.match(out, /jawaban tidak valid 1\/3/);
    assert.match(out, /jawaban tidak valid 2\/3/);
    assert.match(out, /\[tema: matrix\]/);
  } finally { srv.close(); }
});

test('audit3a-8: 3x jawaban invalid melepas picker, chat berikutnya lolos', async () => {
  const { srv, base, users } = await mockChat();
  try {
    const home = tmp('keya-a3a-home-');
    const proj = tmp('keya-a3a-proj-');
    writeConfig(home, base);
    const out = await runPipeAsync(home, proj,
      '/theme\nngawur-satu\nngawur-dua\nngawur-tiga\nhalo bebas lagi\n/exit\n');
    assert.match(out, /picker dilepas setelah 3 jawaban tidak valid/);
    assert.ok(users.some(u => u.includes('halo bebas lagi')),
      'chat sesudah picker dilepas sampai ke model: ' + JSON.stringify(users));
    assert.ok(!users.some(u => u.includes('ngawur')), 'jawaban invalid tidak jadi chat');
  } finally { srv.close(); }
});

// ---------- temuan 9: /checkpoint delete wajib argumen ----------
test('audit3a-9: /checkpoint delete tanpa argumen tidak mengdelete; /rollback tanpa argumen tetap terakhir', () => {
  const home = tmp('keya-a3a-home-');
  const proj = tmp('keya-a3a-proj-');
  writeConfig(home, 'https://api.example.com/v1');
  fs.writeFileSync(path.join(proj, 'a.txt'), 'awal\n');
  let out = runPipe(home, proj, '/checkpoint a.txt titik-aman\n/checkpoint delete\n/checkpoint daftar\n/exit\n');
  assert.match(out, /Usage: \/checkpoint delete <nomor\|id> — argumen wajib, tanpa argumen tidak ada yang didelete/);
  assert.match(out, /titik-aman/, 'daftar singkat tampil dan checkpoint masih ada');
  const cpDir = path.join(home, '.keya', 'checkpoints');
  assert.strictEqual(fs.readdirSync(cpDir).length, 1, 'tidak ada checkpoint terdelete');

  // Dengan argumen tetap mengdelete.
  out = runPipe(home, proj, '/checkpoint delete 1\n/checkpoint daftar\n/exit\n');
  assert.match(out, /\[checkpoint [\w-]+ didelete —/);
  assert.match(out, /belum ada/);
  assert.strictEqual(fs.readdirSync(cpDir).length, 0);

  // /rollback tanpa argumen tetap checkpoint terakhir (desainnya).
  out = runPipe(home, proj, '/checkpoint a.txt lagi\n/exit\n');
  assert.match(out, /1 file tersimpan \(snapshot untuk \/rollback\) · lagi/);
  fs.writeFileSync(path.join(proj, 'a.txt'), 'berubah\n');
  out = runPipe(home, proj, '/rollback\n/exit\n', ['--yolo']);
  assert.match(out, /a\.txt dipulihkan/);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'awal\n');
});

test('audit3a-9: deleteCheckpoint lib menolak argumen kosong', () => {
  const home = tmp('keya-a3a-home-');
  const proj = tmp('keya-a3a-proj-');
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const cp = require('../lib/checkpoint');
    fs.writeFileSync(path.join(proj, 'a.txt'), 'awal\n');
    const { manifest } = cp.snapshotPaths(proj, ['a.txt'], { name: 'satu' });
    assert.strictEqual(cp.deleteCheckpoint(), null);
    assert.strictEqual(cp.deleteCheckpoint(''), null);
    assert.ok(cp.findCheckpoint(manifest.id), 'checkpoint tidak terdelete');
    assert.ok(cp.deleteCheckpoint(manifest.id), 'dengan id tetap terdelete');
  } finally { process.env.HOME = oldHome; }
});

// ---------- temuan 10: rollback + konflik + pengaman ----------
test('audit3a-10: plan menampilkan timpa/delete, pengaman berisi edit manual, rollback pengaman mengembalikan', () => {
  const home = tmp('keya-a3a-home-');
  const proj = tmp('keya-a3a-proj-');
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const cp = require('../lib/checkpoint');
    fs.writeFileSync(path.join(proj, 'a.txt'), 'isi checkpoint\n');
    const { manifest } = cp.snapshotPaths(proj, ['a.txt', 'baru.txt'], { name: 'sebelum' });

    // Edit manual + file baru sesudah checkpoint.
    fs.writeFileSync(path.join(proj, 'a.txt'), 'edit manual\n');
    fs.writeFileSync(path.join(proj, 'baru.txt'), 'file baru\n');

    const plan = cp.planRollback(proj, manifest.id);
    assert.strictEqual(plan.error, undefined);
    const planText = cp.formatRollbackPlan(plan).join('\n');
    assert.match(planText, /a\.txt — isi sekarang DITIMPA/);
    assert.match(planText, /baru\.txt — file baru sesudah checkpoint, akan DIHAPUS/);
    // Plan tidak mengubah apa pun.
    assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'edit manual\n');

    const r = cp.rollbackCheckpoint(proj, manifest.id);
    assert.strictEqual(r.error, undefined);
    assert.deepStrictEqual(r.changed.sort(), ['a.txt', 'baru.txt']);
    assert.deepStrictEqual(r.failed, []);
    assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'isi checkpoint\n');
    assert.ok(!fs.existsSync(path.join(proj, 'baru.txt')));

    // Snapshot pengaman ada, bernama rollback-<id>-<jam>, berisi edit manual.
    assert.ok(r.safety && r.safety.id, 'snapshot pengaman dibuat');
    assert.match(r.safety.name, new RegExp('^rollback-' + manifest.id + '-\\d{6}$'));
    const safetyManifest = cp.findCheckpoint(r.safety.id);
    assert.ok(safetyManifest, 'pengaman terdaftar di /checkpoint daftar');

    // Rollback ke pengaman mengembalikan edit manual + file baru.
    const r2 = cp.rollbackCheckpoint(proj, r.safety.id);
    assert.strictEqual(r2.error, undefined);
    assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'edit manual\n');
    assert.strictEqual(fs.readFileSync(path.join(proj, 'baru.txt'), 'utf8'), 'file baru\n');
  } finally { process.env.HOME = oldHome; }
});

test('audit3a-10: failed sebagian dilaporkan per file, pengaman tetap ada; tanpa perubahan tanpa pengaman', () => {
  const home = tmp('keya-a3a-home-');
  const proj = tmp('keya-a3a-proj-');
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const cp = require('../lib/checkpoint');
    fs.writeFileSync(path.join(proj, 'a.txt'), 'awal a\n');
    fs.writeFileSync(path.join(proj, 'b.txt'), 'awal b\n');
    const { manifest } = cp.snapshotPaths(proj, ['a.txt', 'b.txt'], { name: 'dua' });

    // Tanpa perubahan: tidak ada pengaman baru.
    const sebelum = cp.listCheckpoints().length;
    const r0 = cp.rollbackCheckpoint(proj, manifest.id);
    assert.deepStrictEqual(r0.changed, []);
    assert.strictEqual(r0.safety, null);
    assert.strictEqual(cp.listCheckpoints().length, sebelum);

    // a berubah, b sekarang direktori -> b failed, a tetap ter-rollback.
    fs.writeFileSync(path.join(proj, 'a.txt'), 'edit a\n');
    fs.unlinkSync(path.join(proj, 'b.txt'));
    fs.mkdirSync(path.join(proj, 'b.txt'));
    const r = cp.rollbackCheckpoint(proj, manifest.id);
    assert.deepStrictEqual(r.changed, ['a.txt']);
    assert.strictEqual(r.failed.length, 1);
    assert.strictEqual(r.failed[0].path, 'b.txt');
    assert.match(r.actions.join('\n'), /✗ b\.txt/);
    assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'awal a\n');
    assert.ok(r.safety && cp.findCheckpoint(r.safety.id), 'pengaman tetap ada sesudah failed sebagian');
  } finally { process.env.HOME = oldHome; }
});

test('audit3a-10: pengaman tidak bisa mencakup file raksasa -> rollback cancel sebelum mengubah', () => {
  const home = tmp('keya-a3a-home-');
  const proj = tmp('keya-a3a-proj-');
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const cp = require('../lib/checkpoint');
    fs.writeFileSync(path.join(proj, 'a.txt'), 'kecil\n');
    const { manifest } = cp.snapshotPaths(proj, ['a.txt'], { name: 'kecil' });
    fs.writeFileSync(path.join(proj, 'a.txt'), Buffer.alloc(10 * 1024 * 1024 + 1, 0x61));
    const r = cp.rollbackCheckpoint(proj, manifest.id);
    assert.match(r.error, /rollback dibatalkan sebelum mengubah apa pun/);
    assert.strictEqual(fs.statSync(path.join(proj, 'a.txt')).size, 10 * 1024 * 1024 + 1,
      'file tidak disentuh');
  } finally { process.env.HOME = oldHome; }
});

test('audit3a-10: pipa yolo menampilkan konflik + pengaman; plan denied tanpa pengaman', () => {
  const home = tmp('keya-a3a-home-');
  const proj = tmp('keya-a3a-proj-');
  writeConfig(home, 'https://api.example.com/v1');
  fs.writeFileSync(path.join(proj, 'a.txt'), 'isi checkpoint\n');
  fs.writeFileSync(path.join(proj, 'c.txt'), 'isi c\n');
  let out = runPipe(home, proj, '/checkpoint a.txt c.txt sebelum\n/exit\n');
  assert.match(out, /2 file tersimpan \(snapshot untuk \/rollback\) · sebelum/);

  fs.writeFileSync(path.join(proj, 'a.txt'), 'edit manual\n');
  fs.unlinkSync(path.join(proj, 'c.txt'));

  // Mode plan: denied, tidak berubah, tidak ada pengaman.
  const cpDir = path.join(home, '.keya', 'checkpoints');
  out = runPipe(home, proj, '/rollback\n/exit\n', ['--plan']);
  assert.match(out, /denied: mode plan \(project tidak diubah\)/);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'edit manual\n');
  assert.strictEqual(fs.readdirSync(cpDir).length, 1, 'plan tidak membuat pengaman');

  // Yolo: jalan, tapi daftar konflik + pengaman + cara cancel tampil.
  out = runPipe(home, proj, '/rollback\n/exit\n', ['--yolo']);
  assert.match(out, /a\.txt — isi sekarang DITIMPA/);
  assert.match(out, /c\.txt — sekarang hilang, akan dibuat ulang/);
  const m = out.match(/\[snapshot pengaman ([\w-]+) · rollback-[\w-]+\] keadaan sebelum rollback tersimpan — batalkan rollback ini dengan \/rollback ([\w-]+)/);
  assert.ok(m, 'lines pengaman + cara membatalkan tampil:\n' + out);
  assert.strictEqual(m[1], m[2]);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'isi checkpoint\n');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'c.txt'), 'utf8'), 'isi c\n');

  // Cancel lewat pengaman: edit manual kembali, c hilang lagi.
  out = runPipe(home, proj, `/rollback ${m[1]}\n/exit\n`, ['--yolo']);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'edit manual\n');
  assert.ok(!fs.existsSync(path.join(proj, 'c.txt')));
});

// ---------- temuan 11: job abaikan SIGTERM ----------
const STUBBORN = "trap '' TERM; sleep 30 & echo $! > anak.pid; echo $$ > induk.pid; while true; do sleep 1; done";

test('audit3a-11: stop job abaikan SIGTERM -> SIGKILL grup, diwait, status jujur', async () => {
  const { JobManager } = require('../lib/jobs');
  const proj = tmp('keya-a3a-jobs-');
  const jm = new JobManager({ termGraceMs: 300, killWaitMs: 3000 });
  const job = jm.start(STUBBORN, proj);
  await sleep(400);
  const induk = Number(fs.readFileSync(path.join(proj, 'induk.pid'), 'utf8'));
  const anak = Number(fs.readFileSync(path.join(proj, 'anak.pid'), 'utf8'));
  assert.ok(alive(induk) && alive(anak), 'induk+anak hidup sebelum stop');

  const t0 = Date.now();
  const p = jm.stop(job.id);
  await sleep(100);
  assert.strictEqual(jm.get(job.id).status, 'menghentikan',
    'selama grace status belum dihentikan (proses masih hidup)');
  const done = await p;
  assert.ok(Date.now() - t0 >= 300, 'waiting grace SIGTERM sebelum SIGKILL');
  assert.strictEqual(done.status, 'dihentikan');
  assert.strictEqual(done.signal, 'SIGKILL');
  assert.ok(!alive(induk), 'induk benar-benar mati');
  // Anak kena SIGKILL segrup; sesudah induk mati ia jadi zombie yang
  // di-reap init — di runner CI itu bisa telat, jadi poll sebentar.
  for (let i = 0; i < 50 && alive(anak); i++) await sleep(100);
  assert.ok(!alive(anak), 'anak segrup ikut mati, bukan orphan');
});

test('audit3a-11: killAll waiting semua job bandel mati', async () => {
  const { JobManager } = require('../lib/jobs');
  const proj = tmp('keya-a3a-jobs-');
  const jm = new JobManager({ termGraceMs: 300, killWaitMs: 3000 });
  const j1 = jm.start("trap '' TERM; while true; do sleep 1; done", proj);
  const j2 = jm.start("trap '' TERM; while true; do sleep 1; done", proj);
  await sleep(300);
  const pids = [j1.child.pid, j2.child.pid];
  const n = await jm.killAll();
  assert.strictEqual(n, 2, 'dua-duanya terkonfirmasi mati');
  for (const pid of pids) assert.ok(!alive(pid), `pid ${pid} mati`);
  assert.deepStrictEqual(jm.running(), []);
});

test('audit3a-11: pipa /jobs stop dan /exit waiting job bandel mati', async () => {
  const home = tmp('keya-a3a-home-');
  const proj = tmp('keya-a3a-proj-');
  writeConfig(home, 'https://api.example.com/v1');

  // /jobs stop: output hanya sesudah proses mati.
  // Pipa async: jeda antar lines memberi job waktu memasang trap +
  // writing pid sebelum stop dikirim.
  let out = await runPipeAsync(home, proj,
    `/bg ${STUBBORN}\n/jobs stop 1\n/jobs\n/exit\n`, ['--yolo']);
  assert.match(out, /\[jobs #1\] dihentikan \(proses terkonfirmasi mati\)/);
  assert.match(out, /#1 \[dihentikan\]/);
  const induk = Number(fs.readFileSync(path.join(proj, 'induk.pid'), 'utf8'));
  const anak = Number(fs.readFileSync(path.join(proj, 'anak.pid'), 'utf8'));
  assert.ok(!alive(induk) && !alive(anak), 'tidak ada orphan sesudah /jobs stop');

  // /exit dengan job bandel masih jalan: keya waiting (grace 1,5s)
  // lalu SIGKILL — proses anak mati sebelum keya benar-benar quit.
  const t0 = Date.now();
  out = await runPipeAsync(home, proj, `/bg ${STUBBORN}\n/exit\n`, ['--yolo']);
  const elapsed = Date.now() - t0;
  assert.match(out, /1 tugas background dihentikan saat keya quit/);
  assert.ok(elapsed >= 1400, `keya waiting grace SIGTERM (${elapsed}ms)`);
  const induk2 = Number(fs.readFileSync(path.join(proj, 'induk.pid'), 'utf8'));
  const anak2 = Number(fs.readFileSync(path.join(proj, 'anak.pid'), 'utf8'));
  assert.ok(!alive(induk2) && !alive(anak2), 'tidak ada orphan sesudah /exit');
});
