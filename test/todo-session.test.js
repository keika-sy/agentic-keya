'use strict';
// v0.57.0 — todo lama tidak muncul di session baru: tidak tampil saat
// startup, tidak disuntikkan ke konteks model. Hanya /todo atau
// /resume yang openingnya; /clear menutup lagi. Todo baru session ini
// tetap persisten tanpa menimpa sisa lama.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function seed(home, proj) {
  const todo = require('../lib/todo');
  todo.addTodo('tugas lama belum done', { cwd: proj, home });
  todo.addTodo('tugas lama lain', { cwd: proj, home });
}

function slashCtx(home, proj) {
  return {
    cfg: {}, gate: { mode: 'ask', interactive: false }, cwd: proj, home,
    messages: [{ role: 'system', content: 'x' }, { role: 'user', content: 'halo' }],
    getMessages() { return this.messages; },
    setMessages(m) { this.messages = m; },
    isTTY: false,
  };
}

test('todo session baru: system prompt bersih, /todo opening + sebut /todo bersih, /clear menutup lagi', async () => {
  const home = tmp('keya-todo57-home-');
  const proj = tmp('keya-todo57-proj-');
  seed(home, proj);
  const { buildSystemPrompt } = require('../lib/cli-project');
  const { processSlash } = require('../lib/cli-slash');

  // Sesi baru (ctx segar, belum opening /todo): nol todo lama.
  const ctx = slashCtx(home, proj);
  assert.ok(!buildSystemPrompt(proj, {}, ctx).includes('tugas lama'),
    'session baru tidak menyuntikkan todo lama');
  assert.ok(!buildSystemPrompt(proj, {}, null).includes('tugas lama'),
    'prompt awal tanpa ctx juga bersih');

  // /todo menampilkan daftar + jalan bersih, dan opening konteks.
  const r = await processSlash('/todo', ctx);
  assert.match(r.output, /tugas lama belum done/);
  assert.match(r.output, /\/todo bersih/);
  assert.match(r.output, /\/todo delete semua/);
  assert.ok(buildSystemPrompt(proj, {}, ctx).includes('tugas lama belum done'),
    'sesudah /todo model melihat daftarnya');

  // /clear = session baru lagi: tertutup kembali.
  const c = await processSlash('/clear', ctx);
  assert.match(c.output, /session dibersihkan/);
  assert.ok(!ctx.messages[0].content.includes('tugas lama'),
    '/clear tidak membawa todo lama');
  assert.ok(!buildSystemPrompt(proj, {}, ctx).includes('tugas lama'));
});

test('todo resume: melanjutkan session lama opening todo lagi', async () => {
  const home = tmp('keya-todo57-home-');
  const proj = tmp('keya-todo57-proj-');
  seed(home, proj);
  const { buildSystemPrompt } = require('../lib/cli-project');
  const { doResumeSession } = require('../lib/cli-session');
  const file = path.join(proj, 'session.json');
  fs.writeFileSync(file, JSON.stringify({
    messages: [
      { role: 'system', content: 'prompt lama' },
      { role: 'user', content: 'lanjutkan' },
      { role: 'assistant', content: 'siap' },
    ],
  }));
  const ctx = slashCtx(home, proj);
  assert.ok(!buildSystemPrompt(proj, {}, ctx).includes('tugas lama'));
  const out = doResumeSession(ctx, { path: file, file: 'session.json', date: 'kemarin' });
  assert.match(out, /session dimuat/);
  assert.ok(buildSystemPrompt(proj, {}, ctx).includes('tugas lama belum done'),
    'resume membawa todo session itu');
});

test('todo baru session ini persisten tanpa menimpa/menampilkan sisa lama', async () => {
  const home = tmp('keya-todo57-home-');
  const proj = tmp('keya-todo57-proj-');
  seed(home, proj);
  const todo = require('../lib/todo');
  const { execTool } = require('../lib/tools');
  const state = todo.createTodosState({ cwd: proj, home });
  const out = await execTool('todo', {
    items: [{ text: 'tugas session ini', status: 'in_progress' }],
  }, { cwd: proj, todosState: state });
  assert.match(out, /tugas session ini/);
  assert.ok(!out.includes('tugas lama'), 'hasil tool tidak menampilkan sisa lama ke model');
  // Di disk keduanya ada: yang baru persisten, yang lama tidak hilang.
  const disk = todo.loadTodos({ cwd: proj, home }).items.map(t => t.text);
  assert.ok(disk.includes('tugas session ini'), 'todo baru tersimpan');
  assert.ok(disk.includes('tugas lama belum done'), 'todo lama tetap tersimpan');
  // Update session ini (done) tidak menghidupkan/mengdelete yang lama.
  await execTool('todo', {
    items: [{ text: 'tugas session ini', status: 'done' }],
  }, { cwd: proj, todosState: state });
  const disk2 = todo.loadTodos({ cwd: proj, home }).items;
  assert.strictEqual(disk2.find(t => t.text === 'tugas session ini').status, 'done');
  assert.ok(disk2.some(t => t.text === 'tugas lama lain'));
});

test('todo startup: tidak ada ringkasan todo di jalur start REPL/dashboard/run', () => {
  for (const f of ['lib/cli-repl.js', 'lib/cli-dashboard.js', 'lib/cli-run.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.ok(!src.includes('todoSummary'), f + ' tidak menampilkan ringkasan todo saat startup');
  }
});
