'use strict';
// v0.61.0 — picker 6–10: /mcp (aksi kontekstual login/logout/
// detail), /fallback (tambah/hapus/naik-turun urutan), /rewind +
// checkpoint (titik rollback, konfirmasi waktu+cakupan), /todo
// (tandai selesai/buka, Ctrl+D hapus), /jobs + /queue (detail,
// Ctrl+D batalkan). Komponen filter bersama gelombang 1; pipa
// tetap teks lama.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-pick610-home-'));
process.env.HOME = tmpHome;
delete process.env.KEYA_FALLBACK_PROVIDERS;
delete process.env.KEYA_TRUST_PROJECT;

const test = require('node:test');
const assert = require('node:assert');

const ui = require('../lib/ui');
const todoLib = require('../lib/todo');
const checkpointLib = require('../lib/checkpoint');
const resilience = require('../lib/resilience');
const { JobManager } = require('../lib/jobs');
const { createFilterState, filterLines } = require('../lib/prompt');
const {
  chooseMcpInteractive, chooseFallbackInteractive, chooseRewindInteractive,
  chooseTodoInteractive, chooseJobsInteractive, chooseQueueInteractive,
} = require('../lib/cli-picker');
const { processSlash } = require('../lib/cli-slash');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
function ctxFor(cwd, extra = {}) {
  return {
    cfg: { provider: 'satu', model: 'm', fallbackProviders: [] },
    gate: { mode: 'ask', interactive: false, ask: null },
    cwd, picker: null, isTTY: false,
    messages: [{ role: 'system', content: 'x' }],
    snapshots: [], checkpointMarks: [],
    getMessages() { return this.messages; },
    setMessages(m) { this.messages = m; },
    ...extra,
  };
}
const itemByLabel = (opts, label) => opts.items.find(i => i.label === label);
// Lebar HP 40 kolom: tidak ada baris overflow, hint Enter + aksi
// Ctrl+D (bila ada) + Esc selalu terlihat.
function assertPicker40(opts) {
  const lines = filterLines(createFilterState(opts), 40).map(l => ui.strip(l));
  for (const l of lines) assert.ok(ui.visLen(l) <= 40, 'baris muat 40 kolom: ' + l);
  const hint = lines[lines.length - 1];
  assert.match(hint, /Enter /, 'hint Enter terlihat: ' + hint);
  assert.match(hint, /Esc batal/, 'hint Esc terlihat: ' + hint);
  if (opts.deleteAction) {
    assert.match(hint, /Ctrl\+D /, 'hint Ctrl+D terlihat: ' + hint);
  }
  return lines;
}

test('picker mcp: login/logout kontekstual + konfirmasi Batal, belum dipercaya tanpa login', async () => {
  const proj = tmp('keya-pick610-proj-');
  const status = [
    {
      name: 'alpha', source: 'global', transport: 'http', url: 'https://api.example.com/mcp',
      command: null, args: [], timeout: 30, trusted: true, path: '/x/mcp.json',
      state: 'jalan', error: null, tools: ['alpha_cari'],
      oauth: { state: 'valid', expiresAt: null, scope: 'baca' },
    },
    {
      name: 'beta', source: 'global', transport: 'http', url: 'https://beta.example.com/mcp',
      command: null, args: [], timeout: 30, trusted: true, path: '/x/mcp.json',
      state: 'belum-start', error: null, tools: [], oauth: { state: 'none' },
    },
    {
      name: 'gamma', source: 'project', transport: 'stdio', url: null,
      command: 'node', args: ['server.js'], timeout: 30, trusted: false, path: '/x/.keya/mcp.json',
      state: 'belum-dipercaya', error: null, tools: [], oauth: null,
    },
  ];
  let ensured = 0;
  let discoveryOnly = 0;
  const mgr = {
    async ensure() { ensured++; },
    discoveryOnly() { discoveryOnly++; },
    status: () => status,
    discovery: () => ({ servers: status, problems: [], overridden: [] }),
  };
  const ctx = ctxFor(proj, { mcp: mgr });

  // beta belum login -> Enter aksi -> Login OAuth di sorotan awal.
  let step = 0;
  const login = await chooseMcpInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) {
      assertPicker40(opts);
      assert.match(itemByLabel(opts, 'alpha').hint, /jalan · 1 tool/);
      assert.match(itemByLabel(opts, 'beta').hint, /OAuth belum login/);
      assert.match(itemByLabel(opts, 'gamma').hint, /belum dipercaya — tidak di-start/);
      return { value: itemByLabel(opts, 'beta').value, summarized: true };
    }
    assert.strictEqual(opts.items[opts.initial].value, 'login', 'aksi kontekstual = login');
    assert.match(opts.notice, /OAuth: belum login/);
    return { value: 'login', summarized: true };
  });
  assert.strictEqual(login.runSlash, '/mcp login beta');
  assert.ok(ensured >= 1 && discoveryOnly === 0, 'ensure jalan, discoveryOnly tidak');

  // alpha sudah login -> logout wajib konfirmasi berbawaan Batal;
  // batal = token tidak dicabut, kembali ke daftar.
  step = 0;
  const logoutCancel = await chooseMcpInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) return { value: itemByLabel(opts, 'alpha').value, summarized: true };
    if (step === 2) {
      assert.strictEqual(opts.items[opts.initial].value, 'logout', 'aksi kontekstual = logout');
      return { value: 'logout', summarized: true };
    }
    if (step === 3) {
      assert.match(opts.title, /Logout OAuth alpha\?/);
      assert.strictEqual(opts.items[opts.initial].label, 'Batal', 'konfirmasi berbawaan Batal');
      assert.match(opts.notice, /Token dihapus/);
      return { value: 'n', summarized: true };
    }
    assert.match(opts.notice, /Logout dibatalkan — token tidak dicabut/);
    return { cancelled: true, summarized: true };
  });
  assert.match(logoutCancel.output, /dibatalkan/);
  assert.strictEqual(logoutCancel.runSlash, undefined);

  // Konfirmasi Ya -> slash logout persis seperti diketik.
  step = 0;
  const logout = await chooseMcpInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) return { value: itemByLabel(opts, 'alpha').value, summarized: true };
    if (step === 2) return { value: 'logout', summarized: true };
    return { value: 'y', summarized: true };
  });
  assert.strictEqual(logout.runSlash, '/mcp logout alpha');

  // gamma belum dipercaya: tidak ada aksi login, detail menjelaskan.
  step = 0;
  const gamma = await chooseMcpInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) return { value: itemByLabel(opts, 'gamma').value, summarized: true };
    if (step === 2) {
      assert.ok(!opts.items.some(i => i.value === 'login'), 'belum dipercaya tidak ditawari login');
      assert.match(opts.notice, /tidak di-start.*\/trust mcp\/gamma/);
      return { value: 'detail', summarized: true };
    }
    if (step === 3) {
      assert.match(opts.title, /Detail MCP gamma/);
      return { value: 'back', summarized: true };
    }
    return { cancelled: true, summarized: true };
  });
  assert.match(gamma.output, /dibatalkan/);

  // Mode plan: discovery saja, login ditolak jujur.
  const planCtx = ctxFor(proj, { mcp: mgr, gate: { mode: 'plan', interactive: false, ask: null } });
  step = 0;
  const plan = await chooseMcpInteractive(planCtx, async (opts) => {
    step++;
    if (step === 1) return { value: itemByLabel(opts, 'beta').value, summarized: true };
    if (step === 2) return { value: 'login', summarized: true };
    assert.match(opts.notice, /ditolak: mode plan/);
    return { cancelled: true, summarized: true };
  });
  assert.match(plan.output, /dibatalkan/);
  assert.ok(discoveryOnly >= 1, 'mode plan hanya discovery, server tidak di-start');
});

test('picker fallback: aktif ditandai, tambah/naik-turun/hapus tersimpan config', async () => {
  const proj = tmp('keya-pick610-proj-');
  const configFile = path.join(tmpHome, '.keya', 'config.json');
  write(configFile, JSON.stringify({
    activeProvider: 'satu',
    providers: {
      satu: { baseURL: 'https://satu.example.com/v1', apiKey: 'x', model: 'm1' },
      dua: { baseURL: 'https://dua.example.com/v1', apiKey: 'x', model: 'm2' },
      tiga: { baseURL: 'https://tiga.example.com/v1', apiKey: 'x', model: 'm3' },
    },
    fallbackProviders: ['dua'],
  }));
  const ctx = ctxFor(proj);
  ctx.cfg.fallbackProviders = ['dua'];
  const saved = () => JSON.parse(fs.readFileSync(configFile, 'utf8')).fallbackProviders;

  let step = 0;
  const out = await chooseFallbackInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) {
      assertPicker40(opts);
      const aktif = itemByLabel(opts, 'satu');
      assert.strictEqual(aktif.active, true, 'provider aktif ditandai');
      assert.ok(itemByLabel(opts, '1. dua'), 'urutan sekarang tampil');
      return { value: itemByLabel(opts, 'tiga').value, summarized: true }; // tambah
    }
    if (step === 2) {
      assert.match(opts.notice, /tiga ditambah sebagai cadangan ke-2/);
      assert.deepStrictEqual(saved(), ['dua', 'tiga'], 'tersimpan config');
      return { value: itemByLabel(opts, '2. tiga').value, summarized: true };
    }
    if (step === 3) {
      assert.strictEqual(opts.items[opts.initial].value, 'back', 'submenu berbawaan Kembali');
      return { value: 'naik', summarized: true };
    }
    if (step === 4) {
      assert.match(opts.notice, /urutan cadangan: tiga → dua/);
      assert.deepStrictEqual(saved(), ['tiga', 'dua']);
      return { value: itemByLabel(opts, '1. tiga').value, action: 'delete' }; // Ctrl+D
    }
    if (step === 5) {
      assert.match(opts.notice, /tiga dihapus dari cadangan/);
      assert.deepStrictEqual(saved(), ['dua']);
      return { value: itemByLabel(opts, 'satu').value, action: 'delete' }; // aktif tidak bisa
    }
    assert.match(opts.notice, /provider aktif — tidak dihapus/);
    return { cancelled: true, summarized: true };
  });
  assert.match(out.output, /cadangan berurutan: dua/);
  assert.deepStrictEqual(ctx.cfg.fallbackProviders, ['dua']);

  // Batal bersih tanpa perubahan.
  const before = fs.readFileSync(configFile, 'utf8');
  const batal = await chooseFallbackInteractive(ctx, async () => ({ cancelled: true, summarized: true }));
  assert.match(batal.output, /dibatalkan — urutan tidak berubah/);
  assert.strictEqual(fs.readFileSync(configFile, 'utf8'), before, 'config tidak ditulis saat batal');
});

test('picker rewind: konfirmasi waktu+cakupan, batal aman, mundur+rollback file', async () => {
  const proj = tmp('keya-pick610-proj-');
  write(path.join(proj, 'a.txt'), 'lama\n');
  const { manifest } = checkpointLib.snapshotPaths(proj, ['a.txt'], { name: 'titik-aman' });
  assert.ok(manifest && manifest.id);
  write(path.join(proj, 'a.txt'), 'baru\n');
  const messages = [
    { role: 'system', content: 'x' },
    { role: 'user', content: 'pertama' },
    { role: 'assistant', content: 'jawab satu' },
    { role: 'user', content: 'kedua' },
    { role: 'assistant', content: 'jawab dua' },
  ];
  const ctx = ctxFor(proj, {
    messages: JSON.parse(JSON.stringify(messages)),
    checkpointMarks: [{ turn: 1, id: manifest.id }],
  });

  // Batal di konfirmasi cakupan: percakapan + file utuh.
  let step = 0;
  const batal = await chooseRewindInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) {
      assertPicker40(opts);
      assert.ok(itemByLabel(opts, 'giliran 1'), 'titik snapshot tampil');
      assert.ok(itemByLabel(opts, 'titik-aman'), 'titik checkpoint tampil');
      return { value: itemByLabel(opts, 'giliran 1').value, summarized: true };
    }
    if (step === 2) {
      assert.strictEqual(opts.items[opts.initial].label, 'Batal', 'konfirmasi berbawaan Batal');
      assert.match(opts.notice, /Titik: giliran 1 · waktu tidak tercatat/);
      assert.match(opts.notice, /Cakupan: mundur 1 giliran percakapan \(giliran 2 → 1\)/);
      assert.match(opts.notice, /Checkpoint file bersesuaian/);
      return { value: 'n', summarized: true };
    }
    assert.match(opts.notice, /Rewind dibatalkan — percakapan dan file tidak diubah/);
    return { cancelled: true, summarized: true };
  });
  assert.match(batal.output, /dibatalkan — tidak ada yang diubah/);
  assert.strictEqual(ctx.messages.length, messages.length, 'percakapan utuh sesudah batal');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'baru\n', 'file utuh sesudah batal');

  // Mundur + rollback file sesudah konfirmasi cakupan.
  step = 0;
  const ok = await chooseRewindInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) return { value: itemByLabel(opts, 'giliran 1').value, summarized: true };
    assert.ok(opts.items.some(i => i.value === 'files'), 'opsi rollback file ada');
    return { value: 'files', summarized: true };
  });
  assert.match(ok.output, /\[rewind\] mundur 1 giliran \(giliran 2 → 1\)/);
  assert.match(ok.output, /snapshot pengaman/);
  assert.strictEqual(ctx.messages.filter(m => m.role === 'user').length, 1, 'percakapan mundur ke giliran 1');
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'lama\n', 'file ter-rollback');

  // Titik checkpoint saja: rollback file, percakapan tidak berubah.
  write(path.join(proj, 'a.txt'), 'baru lagi\n');
  const beforeMsgs = ctx.messages.length;
  step = 0;
  const cp = await chooseRewindInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) return { value: itemByLabel(opts, 'titik-aman').value, summarized: true };
    assert.strictEqual(opts.items[opts.initial].label, 'Batal');
    assert.match(opts.notice, /Cakupan: file saja \(1 file tercatat\) — percakapan tidak dimundurkan/);
    return { value: 'y', summarized: true };
  });
  assert.match(cp.output, /\[rollback /);
  assert.strictEqual(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'lama\n');
  assert.strictEqual(ctx.messages.length, beforeMsgs, 'percakapan tidak berubah');

  // Tanpa titik apa pun: pesan jujur.
  const kosong = await chooseRewindInteractive(ctxFor(tmp('keya-pick610-proj-')),
    async () => { throw new Error('picker tidak boleh dibuka'); });
  assert.match(kosong.output, /belum ada titik rollback/);
});

test('picker todo: Enter tandai/buka, Ctrl+D hapus konfirmasi, refresh di tempat', async () => {
  const proj = tmp('keya-pick610-proj-');
  todoLib.addTodo('tugas satu', { cwd: proj });
  todoLib.addTodo('tugas dua', { cwd: proj });
  todoLib.setTodoStatus(2, 'done', { cwd: proj });
  const ctx = ctxFor(proj);
  assert.ok(!ctx.todoRevealed, 'sesi baru belum menampilkan todo lama');

  let step = 0;
  const out = await chooseTodoInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) {
      assertPicker40(opts);
      assert.match(opts.title, /Todo \(1\/2 selesai\)/);
      return { value: opts.items.find(i => i.label.includes('tugas satu')).value, summarized: true };
    }
    if (step === 2) {
      assert.match(opts.notice, /selesai: tugas satu/);
      assert.match(opts.title, /Todo \(2\/2 selesai\)/, 'refresh di tempat');
      return { value: opts.items.find(i => i.label.includes('tugas satu')).value, summarized: true };
    }
    if (step === 3) {
      assert.match(opts.notice, /dibuka lagi: tugas satu/);
      return { value: opts.items.find(i => i.label.includes('tugas dua')).value, action: 'delete' };
    }
    if (step === 4) {
      assert.strictEqual(opts.items[opts.initial].label, 'Batal', 'konfirmasi berbawaan Batal');
      assert.match(opts.notice, /tugas dua/);
      return { value: 'n', summarized: true }; // batal hapus
    }
    if (step === 5) {
      assert.match(opts.notice, /Hapus todo dibatalkan/);
      assert.ok(opts.items.some(i => i.label.includes('tugas dua')), 'todo tetap ada sesudah batal');
      return { value: opts.items.find(i => i.label.includes('tugas dua')).value, action: 'delete' };
    }
    if (step === 6) return { value: 'y', summarized: true };
    assert.match(opts.notice, /dihapus: tugas dua/);
    assert.ok(!opts.items.some(i => i.label.includes('tugas dua')), 'daftar refresh sesudah hapus');
    return { cancelled: true, summarized: true };
  });
  assert.match(out.output, /dihapus: tugas dua/);
  assert.strictEqual(ctx.todoRevealed, true, 'membuka /todo mengungkap daftar sesi ini');
  const disk = todoLib.loadTodos({ cwd: proj }).items;
  assert.deepStrictEqual(disk.map(t => [t.text, t.status]), [['tugas satu', 'pending']]);

  const kosong = await chooseTodoInteractive(ctxFor(tmp('keya-pick610-proj-')),
    async () => { throw new Error('picker tidak boleh dibuka'); });
  assert.match(kosong.output, /daftar tugas kosong/);
});

test('picker jobs: detail, selesai tidak bisa dibatalkan, Ctrl+D hentikan konfirmasi', async () => {
  const proj = tmp('keya-pick610-proj-');
  const jobs = new JobManager();
  const doneJob = jobs.start('true', proj);
  for (let i = 0; i < 100 && jobs.get(doneJob.id).status === 'jalan'; i++) {
    await new Promise(r => setTimeout(r, 20));
  }
  assert.strictEqual(jobs.get(doneJob.id).status, 'selesai');
  const runJob = jobs.start('sleep 30', proj);
  const ctx = ctxFor(proj, { jobs });

  let step = 0;
  const out = await chooseJobsInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) {
      assertPicker40(opts);
      const selesai = opts.items.find(i => i.value.id === doneJob.id);
      assert.match(selesai.hint, /sudah selesai/);
      return { value: selesai.value, action: 'delete' }; // Ctrl+D job selesai
    }
    if (step === 2) {
      assert.match(opts.notice, /sudah selesai — tidak bisa dibatalkan/);
      return { value: opts.items.find(i => i.value.id === runJob.id).value, summarized: true };
    }
    if (step === 3) {
      assert.match(opts.title, new RegExp('Job #' + runJob.id));
      assert.match(opts.notice, /sleep 30/);
      return { value: 'stop', summarized: true };
    }
    if (step === 4) {
      assert.strictEqual(opts.items[opts.initial].label, 'Batal', 'konfirmasi berbawaan Batal');
      return { value: 'n', summarized: true }; // batal hentikan
    }
    if (step === 5) {
      assert.match(opts.notice, /Hentikan job dibatalkan — job tetap jalan/);
      assert.strictEqual(jobs.get(runJob.id).status, 'jalan');
      return { value: opts.items.find(i => i.value.id === runJob.id).value, action: 'delete' };
    }
    if (step === 6) return { value: 'y', summarized: true };
    assert.match(opts.notice, /dihentikan \(proses terkonfirmasi mati\)/);
    return { cancelled: true, summarized: true };
  });
  assert.match(out.output, /dihentikan/);
  assert.strictEqual(jobs.get(runJob.id).status, 'dihentikan');
});

test('picker queue: detail, Ctrl+D batalkan konfirmasi, giliran terputus', async () => {
  const proj = tmp('keya-pick610-proj-');
  const queueFile = path.join(tmp('keya-pick610-queue-'), 'queue.json');
  // Id semua-angka disengaja: removeQueued tidak boleh menafsirnya
  // sebagai nomor urut (regresi CI Node 18 v0.61.0).
  resilience.saveQueue(queueFile, [
    { id: '12345678', text: 'prompt pertama', cwd: proj, queuedAt: new Date().toISOString() },
    { id: 'abcdef01', text: 'prompt kedua', cwd: proj, queuedAt: new Date().toISOString() },
  ]);
  let resumePending = true;
  let changed = 0;
  const ctx = ctxFor(proj, {
    queueControl: {
      file: queueFile,
      get resumePending() { return resumePending; },
      onChanged: () => { changed++; },
      cancelResume: () => { resumePending = false; },
    },
  });

  let step = 0;
  const out = await chooseQueueInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) {
      assertPicker40(opts);
      assert.ok(opts.items.some(i => i.label.includes('giliran terputus')));
      return { value: opts.items.find(i => i.label.includes('prompt pertama')).value, action: 'delete' };
    }
    if (step === 2) {
      assert.strictEqual(opts.items[opts.initial].label, 'Batal', 'konfirmasi berbawaan Batal');
      return { value: 'n', summarized: true };
    }
    if (step === 3) {
      assert.match(opts.notice, /Pembatalan dibatalkan — prompt tetap antre/);
      return { value: opts.items.find(i => i.label.includes('prompt pertama')).value, summarized: true };
    }
    if (step === 4) {
      assert.match(opts.notice, /prompt pertama/, 'detail menampilkan isi prompt');
      return { value: 'cancel', summarized: true };
    }
    if (step === 5) return { value: 'y', summarized: true };
    if (step === 6) {
      assert.match(opts.notice, /1 prompt antre dibatalkan/);
      assert.ok(!opts.items.some(i => i.label.includes('prompt pertama')), 'refresh di tempat');
      return { value: opts.items.find(i => i.label.includes('giliran terputus')).value, action: 'delete' };
    }
    if (step === 7) {
      assert.match(opts.title, /Batalkan lanjut otomatis/);
      return { value: 'y', summarized: true };
    }
    assert.match(opts.notice, /lanjut otomatis giliran terputus dibatalkan/);
    return { cancelled: true, summarized: true };
  });
  assert.match(out.output, /dibatalkan/);
  assert.strictEqual(resumePending, false);
  assert.ok(changed >= 2, 'onChanged dipanggil');
  assert.deepStrictEqual(
    resilience.loadQueue(queueFile).items.map(i => i.text), ['prompt kedua']);

  const kosong = await chooseQueueInteractive(
    ctxFor(proj, { queueControl: { file: path.join(tmp('keya-pick610-queue-'), 'q.json') } }),
    async () => { throw new Error('picker tidak boleh dibuka'); });
  assert.match(kosong.output, /antre kosong/);
});

test('pipa: /mcp /fallback /rewind /todo /jobs /queue tetap teks lama tanpa ANSI', async () => {
  const proj = tmp('keya-pick610-proj-');

  const mcp = await processSlash('/mcp', ctxFor(proj));
  assert.match(mcp.output, /belum ada server MCP/);
  const mcpLogin = await processSlash('/mcp login', ctxFor(proj));
  assert.match(mcpLogin.output, /Pakai: \/mcp login <nama-server>/);

  const fbCtx = ctxFor(proj);
  fbCtx.cfg.fallbackProviders = ['dua'];
  fbCtx.cfg.providers = {
    satu: { baseURL: 'https://satu.example.com/v1', model: 'm1' },
    dua: { baseURL: 'https://dua.example.com/v1', model: 'm2' },
  };
  const fb = await processSlash('/fallback', fbCtx);
  assert.match(fb.output, /provider aktif: satu · cadangan berurutan: dua/);

  const rwCtx = ctxFor(proj, {
    messages: [
      { role: 'system', content: 'x' },
      { role: 'user', content: 'halo' },
      { role: 'assistant', content: 'hai' },
    ],
  });
  const rw = await processSlash('/rewind', rwCtx);
  assert.match(rw.output, /\[rewind\] mundur 1 giliran/);

  todoLib.addTodo('tugas pipa', { cwd: proj });
  const todo = await processSlash('/todo', ctxFor(proj));
  assert.match(todo.output, /tugas pipa/);
  const todoAdd = await processSlash('/todo tambah tugas argumen', ctxFor(proj));
  assert.match(todoAdd.output, /tugas argumen/);

  const jobs = await processSlash('/jobs', ctxFor(proj, { jobs: new JobManager() }));
  assert.match(jobs.output, /belum ada tugas background/);

  const queueFile = path.join(tmp('keya-pick610-queue-'), 'queue.json');
  resilience.enqueuePrompt(queueFile, { text: 'antre pipa', cwd: proj });
  const queue = await processSlash('/queue', ctxFor(proj, { queueControl: { file: queueFile } }));
  assert.match(queue.output, /antre pipa/);
  const queueCancel = await processSlash('/queue batal 1', ctxFor(proj, { queueControl: { file: queueFile } }));
  assert.match(queueCancel.output, /1 prompt antre dibatalkan/);

  for (const out of [mcp.output, fb.output, rw.output, todo.output, jobs.output, queue.output]) {
    assert.ok(!out.includes('\x1b['), 'pipa tanpa ANSI: ' + JSON.stringify(out.slice(0, 80)));
  }
});
