'use strict';
// Test v0.25.0 — lima fitur pilihan user: /doctor, checkpoint/rollback,
// gambar ke model (@gambar.jpg), /cost, tugas background (/bg /jobs).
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

function writeConfig(home, baseURL) {
  const dir = path.join(home, '.keya');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: { satu: { baseURL, apiKey: 'kunci-uji-rahasia', model: 'grup/model-00' } },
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
// Async: wajib untuk test dengan mock server seproses (spawnSync
// memblokir event loop, server tidak bisa menjawab).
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
    // stdin ditahan terbuka: EOF langsung membuat REPL keluar sebelum
    // giliran async selesai. Tulis per baris, tunggu output hening,
    // baru tutup.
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
function sseText(res, text, usage) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n');
  if (usage) res.write('data: ' + JSON.stringify({ choices: [], usage }) + '\n\n');
  res.end('data: [DONE]\n\n');
}

// ---------- 1) /doctor ----------
test('doctor: config/provider/skills/node/git, apiKey tidak tercetak, offline = peringatan', async () => {
  const { runDoctor } = require('../lib/doctor');
  const home = tmp('keya-doctor-home-');
  const proj = tmp('keya-doctor-proj-');
  writeConfig(home, 'https://api.example.com/v1');
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const cfg = { provider: 'satu', baseURL: 'https://api.example.com/v1', apiKey: 'kunci-uji-rahasia', model: 'grup/model-00' };
    let r = await runDoctor({ cfg, cwd: proj, fetchModelsImpl: async () => ['grup/model-00', 'grup/model-01'] });
    assert.match(r.text, /✓ config terbaca/);
    assert.match(r.text, /✓ provider bisa dihubungi — 2 model/);
    assert.match(r.text, /✓ model aktif "grup\/model-00" ada/);
    assert.match(r.text, /✓ kunci API terisi/);
    assert.match(r.text, /folder skills terbaca/);
    assert.match(r.text, /Node \d+/);
    assert.ok(!r.text.includes('kunci-uji-rahasia'), 'apiKey tidak pernah dicetak');

    r = await runDoctor({ cfg, cwd: proj, fetchModelsImpl: async () => { throw new Error('Tidak bisa menghubungi'); } });
    assert.match(r.text, /⚠ provider tidak terhubungi/, 'offline = peringatan jujur, bukan ✗');
    assert.strictEqual(r.bad, 0);
  } finally { process.env.HOME = oldHome; }

  // CLI keya doctor (provider contoh tidak terhubungi = tetap exit 0, peringatan)
  const out = runPipe(home, proj, '', ['doctor']);
  assert.match(out, /config terbaca/);
  assert.ok(!out.includes('kunci-uji-rahasia'));
});

// ---------- 4) checkpoint ----------
test('checkpoint: snapshot, rollback pulihkan + hapus file baru, hapus, retensi', async () => {
  const home = tmp('keya-cp-home-');
  const proj = tmp('keya-cp-proj-');
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    const cp = require('../lib/checkpoint');
    fs.writeFileSync(path.join(proj, 'a.txt'), 'isi awal\n');
    const { manifest } = cp.snapshotPaths(proj, ['a.txt', 'baru.txt'], { name: 'sebelum edit' });
    assert.ok(manifest.id);
    assert.strictEqual(manifest.files.length, 2);
    assert.strictEqual(manifest.files[1].existed, false);

    fs.writeFileSync(path.join(proj, 'a.txt'), 'isi rusak\n');
    fs.writeFileSync(path.join(proj, 'baru.txt'), 'dibuat sesudah\n');
    const r = cp.rollbackCheckpoint(proj, manifest.id);
    assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'isi awal\n');
    assert.ok(!fs.existsSync(path.join(proj, 'baru.txt')), 'file dibuat sesudah checkpoint dihapus');
    assert.match(r.actions.join('\n'), /dihapus \(dibuat sesudah checkpoint\)/);

    // cwd lain ditolak
    const lain = tmp('keya-cp-lain-');
    assert.match(cp.rollbackCheckpoint(lain, manifest.id).error, /project lain/);

    // retensi maks 20
    for (let i = 0; i < 25; i++) cp.snapshotPaths(proj, ['a.txt'], { name: 'r' + i });
    assert.ok(cp.listCheckpoints().length <= 20, 'retensi 20');

    const m = cp.deleteCheckpoint(1);
    assert.ok(m && !cp.findCheckpoint(m.id), 'hapus checkpoint');
  } finally { process.env.HOME = oldHome; }
});

test('slash checkpoint/rollback lewat pipa (mode yolo tanpa konfirmasi)', () => {
  const home = tmp('keya-cp2-home-');
  const proj = tmp('keya-cp2-proj-');
  writeConfig(home, 'https://api.example.com/v1');
  fs.writeFileSync(path.join(proj, 'a.txt'), 'awal\n');
  let out = runPipe(home, proj, '/checkpoint a.txt titik-aman\n/checkpoint daftar\n/exit\n');
  assert.match(out, /\[checkpoint [\w-]+\] 1 file tersimpan \(snapshot untuk \/rollback\) · titik-aman/);
  assert.match(out, /titik-aman/);
  fs.writeFileSync(path.join(proj, 'a.txt'), 'berubah\n');
  out = runPipe(home, proj, '/rollback\n/exit\n', ['--yolo']);
  assert.match(out, /a\.txt dipulihkan/);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'awal\n');
});

// ---------- 6) gambar ----------
const PNG_1PX = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');

test('atfile gambar: valid jadi lampiran, palsu/raksasa ditolak jujur', () => {
  const { expandAtFiles, userContent } = require('../lib/atfile');
  const proj = tmp('keya-img-proj-');
  fs.writeFileSync(path.join(proj, 'layar.png'), PNG_1PX);
  fs.writeFileSync(path.join(proj, 'palsu.jpg'), 'bukan gambar');
  const r = expandAtFiles('lihat @layar.png dan @palsu.jpg ini', proj);
  assert.strictEqual(r.images.length, 1);
  assert.strictEqual(r.images[0].mime, 'image/png');
  assert.match(r.images[0].dataUri, /^data:image\/png;base64,/);
  assert.match(r.notes.join('\n'), /bukan gambar/);
  const content = userContent(r.text, r.images);
  assert.strictEqual(content[1].type, 'image_url');
});

test('gambar terkirim sebagai image_url, riwayat bersih base64, penolakan vision jujur', async () => {
  const requests = [];
  let mode = 'ok';
  const { srv, base } = await mockServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      requests.push(JSON.parse(body));
      if (mode === 'reject') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'image input not supported by this model' } }));
      }
      sseText(res, 'gambar terlihat', { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 });
    });
  });
  try {
    const home = tmp('keya-img-home-');
    const proj = tmp('keya-img2-proj-');
    writeConfig(home, base);
    fs.writeFileSync(path.join(proj, 'layar.png'), PNG_1PX);
    let out = await runPipeAsync(home, proj, 'apa ini @layar.png\nlanjut\n/exit\n');
    assert.match(out, /gambar terlihat/);
    const first = requests[0].messages.find(m => m.role === 'user');
    assert.ok(Array.isArray(first.content), 'content parts');
    assert.strictEqual(first.content[1].type, 'image_url');
    assert.match(first.content[1].image_url.url, /^data:image\/png;base64,/);
    const second = requests[1].messages.filter(m => m.role === 'user')[0];
    assert.strictEqual(typeof second.content, 'string', 'giliran berikut gambar tidak dikirim ulang');
    assert.match(second.content, /gambar terlampir/);
    // file sesi bebas base64
    const sessDir = path.join(home, '.keya', 'sessions');
    const sess = fs.readdirSync(sessDir).filter(f => f.endsWith('.json'))
      .map(f => fs.readFileSync(path.join(sessDir, f), 'utf8')).join('');
    assert.ok(!sess.includes('base64,'), 'base64 tidak masuk file sesi');

    mode = 'reject';
    out = await runPipeAsync(home, proj, 'lihat @layar.png\n/exit\n');
    assert.match(out, /model ini menolak gambar/);
  } finally { srv.close(); }
});

// ---------- 9) /cost ----------
test('cost: rincian per model+provider, perkiraan ditandai, tanpa harga', async () => {
  const cost = require('../lib/cost');
  const stats = cost.newCostStats();
  cost.recordCost(stats, { provider: 'satu', model: 'grup/model-00' }, { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 });
  cost.recordCost(stats, { provider: 'satu', model: 'grup/model-00' }, null, { input: 400, output: 100 });
  cost.recordCost(stats, { provider: 'dua', model: 'grup/model-07' }, { prompt_tokens: 500, completion_tokens: 50, total_tokens: 550 });
  const txt = cost.formatCost(stats);
  assert.match(txt, /grup\/model-00 · satu — 2× request · masuk 1\.400 · keluar 300 · total 1\.700 \(termasuk 1× perkiraan\)/);
  assert.match(txt, /TOTAL sesi: 2\.250 tokens/);
  assert.match(txt, /tanpa harga uang/);
});

test('/cost sesudah chat + persisten lewat resume', async () => {
  const { srv, base } = await mockServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => sseText(res, 'halo juga', { prompt_tokens: 1234, completion_tokens: 56, total_tokens: 1290 }));
  });
  try {
    const home = tmp('keya-cost-home-');
    const proj = tmp('keya-cost-proj-');
    writeConfig(home, base);
    let out = await runPipeAsync(home, proj, 'halo\n/cost\n/exit\n');
    assert.match(out, /grup\/model-00 · satu — 1× request · masuk 1\.234 · keluar 56 · total 1\.290/);
    out = await runPipeAsync(home, proj, '/resume\n1\n/cost\n/exit\n');
    assert.match(out, /total 1\.290/, 'rincian cost ikut sesi yang di-resume');
  } finally { srv.close(); }
});

// ---------- 10) background ----------
test('jobs: jalan, selesai, output, stop, killAll', async () => {
  const { JobManager, formatJobs, formatJob } = require('../lib/jobs');
  const proj = tmp('keya-jobs-proj-');
  const done = [];
  const jm = new JobManager({ onDone: j => done.push(j.id) });
  const j1 = jm.start('echo halo-bg; sleep 0.2; echo selesai-bg', proj);
  assert.strictEqual(j1.status, 'jalan');
  for (let i = 0; i < 50 && jm.get(j1.id).status === 'jalan'; i++) await sleep(100);
  assert.strictEqual(jm.get(j1.id).status, 'selesai');
  assert.match(formatJob(jm.get(j1.id)), /selesai-bg/);
  assert.deepStrictEqual(done, [j1.id]);

  const j2 = jm.start('sleep 30', proj);
  await jm.stop(j2.id); // tunggu benar-benar mati, bukan tebak waktu (CI lambat)
  assert.strictEqual(jm.get(j2.id).status, 'dihentikan');
  assert.match(formatJobs(jm), /#1 \[selesai\]/);

  const j3 = jm.start('sleep 30', proj);
  assert.strictEqual(await jm.killAll(), 1); // killAll async: menunggu proses mati (audit fase 3a)
});

test('/bg + /jobs + /jobs <id> lewat pipa mode yolo; plan ditolak', async () => {
  const home = tmp('keya-bg-home-');
  const proj = tmp('keya-bg-proj-');
  writeConfig(home, 'https://api.example.com/v1');
  const out = runPipe(home, proj, '/bg echo dari-bg\n/jobs\n/exit\n', ['--yolo']);
  assert.match(out, /\[bg #1\] jalan di background \(batas waktu 60 menit\): echo dari-bg/);
  assert.match(out, /#1 \[(jalan|selesai)\]/);

  const outPlan = runPipe(home, proj, '/bg echo x\n/exit\n', ['--plan']);
  assert.match(outPlan, /mode plan \(project tidak diubah\)/);
});

test('tool bash background:true lewat chat mock', async () => {
  let n = 0;
  const { srv, base } = await mockServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      n++;
      if (n === 1) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'bash', arguments: JSON.stringify({ command: 'sleep 0.1; echo bg-tool', background: true }) } }] } }] }) + '\n\n');
        res.end('data: [DONE]\n\n');
      } else sseText(res, 'sudah dimulai', { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 });
    });
  });
  try {
    const home = tmp('keya-bgtool-home-');
    const proj = tmp('keya-bgtool-proj-');
    writeConfig(home, base);
    const out = await runPipeAsync(home, proj, 'jalankan di background\n/jobs\n/exit\n', ['--yolo']);
    assert.match(out, /sudah dimulai/);
    assert.match(out, /#1 \[(jalan|selesai)\]/);
  } finally { srv.close(); }
});

// ---------- checkpoint otomatis ----------
test('checkpoint otomatis sesudah giliran mengubah >3 file', async () => {
  let n = 0;
  const { srv, base } = await mockServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      n++;
      if (n === 1) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const calls = [1, 2, 3, 4].map(i => ({
          index: i - 1, id: 'c' + i,
          function: { name: 'write_file', arguments: JSON.stringify({ path: `f${i}.txt`, content: 'isi ' + i + '\n' }) },
        }));
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: calls } }] }) + '\n\n');
        res.end('data: [DONE]\n\n');
      } else sseText(res, 'empat file dibuat', { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 });
    });
  });
  try {
    const home = tmp('keya-autocp-home-');
    const proj = tmp('keya-autocp-proj-');
    writeConfig(home, base);
    const out = await runPipeAsync(home, proj, 'buat empat file\n/checkpoint daftar\n/exit\n', ['--yolo']);
    assert.match(out, /checkpoint otomatis/);
    assert.match(out, /otomatis · 4 file/);
    // rollback checkpoint otomatis menghapus keempat file baru
    const out2 = runPipe(home, proj, '/rollback\n/exit\n', ['--yolo']);
    assert.match(out2, /dihapus \(dibuat sesudah checkpoint\)/);
    assert.ok(!fs.existsSync(path.join(proj, 'f1.txt')));
  } finally { srv.close(); }
});
