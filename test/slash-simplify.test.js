'use strict';
// v0.63.0 — penyederhanaan slash gelombang 1: /tampilan menggabung
// /header /markdown /syntax /treediff /full /notify; /skill→/skills,
// /job→/jobs, /checkpoints→/checkpoint daftar; /compact-advisor
// gabung /compact; /lanjut gabung /queue lanjut; /save dicabut.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-simplify-home-'));
process.env.HOME = tmpHome;
for (const k of ['KEYA_MARKDOWN', 'KEYA_SYNTAX', 'KEYA_TREE_DIFF', 'KEYA_NOTIFY']) delete process.env[k];

const test = require('node:test');
const assert = require('node:assert');
const { processSlash } = require('../lib/cli-slash');
const { BUILTIN_SLASH } = require('../lib/cli-help');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
function writeConfig(obj) {
  const dir = path.join(tmpHome, '.keya');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: { satu: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'model-a' } },
    ...obj,
  }));
}
function readConfig() {
  return JSON.parse(fs.readFileSync(path.join(tmpHome, '.keya', 'config.json'), 'utf8'));
}
function makeCtx(extra = {}) {
  let messages = extra.messages || [{ role: 'system', content: 'x' }];
  return {
    cfg: {
      provider: 'satu', model: 'model-a', baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k',
      providers: {}, markdown: true, syntaxHighlight: true, treeDiff: true,
      memoryLite: { summary: false, compactAdvisor: true },
      ...(extra.cfg || {}),
    },
    gate: { mode: 'ask', interactive: false, ask: null },
    cwd: extra.cwd || tmp('keya-simplify-proj-'),
    picker: null, sessionStats: { total: 0 }, isTTY: false,
    jobs: extra.jobs || null, lastDiffs: extra.lastDiffs || [], lastTree: [],
    getMessages: () => messages,
    setMessages: (m) => { messages = m; },
  };
}

test('gelombang 1: slash lama hilang dari BUILTIN, /tampilan masuk', () => {
  for (const gone of ['header', 'markdown', 'syntax', 'treediff', 'full', 'notify',
    'skill', 'job', 'checkpoints', 'compact-advisor', 'lanjut', 'save']) {
    assert.ok(!BUILTIN_SLASH.includes(gone), '/' + gone + ' dicabut');
  }
  assert.ok(BUILTIN_SLASH.includes('tampilan'));
  assert.strictEqual(BUILTIN_SLASH.length, 51);
});

test('/tampilan pipa: daftar status + cara ubah argumen', async () => {
  writeConfig({});
  const ctx = makeCtx();
  const r = await processSlash('/tampilan', ctx);
  assert.match(r.output, /markdown.*(aktif|on)/i);
  assert.match(r.output, /syntax/i);
  assert.match(r.output, /treediff/i);
  assert.match(r.output, /notify|notifikasi/i);
  assert.match(r.output, /header/i);
  assert.match(r.output, /\/tampilan markdown off/);
});

test('/tampilan <toggle> on|off menyimpan config yang sama seperti sebelumnya', async () => {
  writeConfig({});
  const ctx = makeCtx();
  let r = await processSlash('/tampilan markdown off', ctx);
  assert.strictEqual(ctx.cfg.markdown, false);
  assert.strictEqual(readConfig().markdown, false);
  assert.match(r.output, /markdown/);
  r = await processSlash('/tampilan syntax off', ctx);
  assert.strictEqual(ctx.cfg.syntaxHighlight, false);
  assert.strictEqual(readConfig().syntaxHighlight, false);
  r = await processSlash('/tampilan treediff off', ctx);
  assert.strictEqual(ctx.cfg.treeDiff, false);
  assert.strictEqual(readConfig().treeDiff, false);
  r = await processSlash('/tampilan notify off', ctx);
  assert.strictEqual(readConfig().notify, false);
  r = await processSlash('/tampilan notify on', ctx);
  assert.strictEqual(readConfig().notify, true);
  r = await processSlash('/tampilan markdown ngawur', ctx);
  assert.match(r.output, /Pakai: \/tampilan/);
  assert.strictEqual(ctx.cfg.markdown, false, 'argumen ngawur tidak mengubah');
});

test('/tampilan header + full: aksi lama tetap jalan', async () => {
  writeConfig({});
  const ctx = makeCtx();
  const h = await processSlash('/tampilan header', ctx);
  assert.strictEqual(h.compactHeaderOnly, true);
  assert.match(h.output, /model-a/);
  const f = await processSlash('/tampilan full', ctx);
  assert.match(f.output, /expand|diff/i);
});

test('slash lama tidak dikenal lagi', async () => {
  writeConfig({});
  const ctx = makeCtx();
  for (const old of ['/header', '/markdown off', '/syntax off', '/treediff off',
    '/full', '/notify off', '/skill', '/job 1', '/checkpoints',
    '/compact-advisor off', '/lanjut', '/save']) {
    const r = await processSlash(old, ctx);
    assert.match(r.output, /Slash tidak dikenal/, old);
  }
});

test('/skills <nama> memuat skill manual (pengganti /skill <nama>)', async () => {
  writeConfig({});
  const dir = path.join(tmpHome, '.keya', 'skills', 'contoh-skill');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'),
    '---\nname: contoh-skill\ndescription: skill contoh\n---\nIsi contoh.\n');
  const ctx = makeCtx();
  const r = await processSlash('/skills contoh-skill', ctx);
  assert.match(r.output, /contoh-skill/);
  assert.doesNotMatch(r.output, /tidak ditemukan|tidak dikenal/);
});

test('/jobs <id> dan /jobs stop <id> (pengganti /job)', async () => {
  writeConfig({});
  const job = { id: 7, status: 'jalan', command: 'sleep 1', output: 'halo' };
  const jobs = {
    list: () => [job],
    get: (id) => (String(id) === '7' ? job : null),
    stop: async () => ({ ...job, status: 'dihentikan' }),
  };
  const ctx = makeCtx({ jobs });
  let r = await processSlash('/jobs 7', ctx);
  assert.match(r.output, /#7|sleep 1/);
  r = await processSlash('/jobs stop 7', ctx);
  assert.match(r.output, /dihentikan/);
  r = await processSlash('/jobs 99', ctx);
  assert.match(r.output, /tidak ditemukan/);
});

test('/checkpoint daftar mengganti /checkpoints', async () => {
  writeConfig({});
  const ctx = makeCtx();
  const r = await processSlash('/checkpoint daftar', ctx);
  assert.match(r.output, /checkpoint/i);
  assert.doesNotMatch(r.output, /Slash tidak dikenal/);
  const hapus = await processSlash('/checkpoint hapus', ctx);
  assert.doesNotMatch(hapus.output, /\/checkpoints/);
});

test('/compact memuat saran advisor; /compact advisor on|off mengatur', async () => {
  writeConfig({});
  const ctx = makeCtx();
  let r = await processSlash('/compact', ctx);
  assert.match(r.output, /advisor|saran/i);
  r = await processSlash('/compact advisor off', ctx);
  assert.strictEqual(ctx.cfg.memoryLite.compactAdvisor, false);
  assert.strictEqual(readConfig().memoryLite.compactAdvisor, false);
  r = await processSlash('/compact advisor on', ctx);
  assert.strictEqual(ctx.cfg.memoryLite.compactAdvisor, true);
  assert.strictEqual(readConfig().memoryLite.compactAdvisor, true);
});

test('/queue lanjut mengganti /lanjut', async () => {
  writeConfig({});
  const pending = makeCtx({
    messages: [
      { role: 'system', content: 'x' },
      { role: 'user', content: 'kerjakan' },
    ],
  });
  let r = await processSlash('/queue lanjut', pending);
  assert.strictEqual(r.resumeTurn, true);
  const done = makeCtx({
    messages: [
      { role: 'system', content: 'x' },
      { role: 'user', content: 'hai' },
      { role: 'assistant', content: 'halo' },
    ],
  });
  r = await processSlash('/queue lanjut', done);
  assert.ok(!r.resumeTurn);
  assert.match(r.output, /tidak ada giliran terputus/);
  const list = await processSlash('/queue', pending);
  assert.doesNotMatch(list.output, /\/lanjut/);
});

test('picker /tampilan: Enter toggle menyimpan, Esc tutup', async () => {
  writeConfig({});
  const { chooseTampilanInteractive } = require('../lib/cli-picker');
  const ctx = makeCtx();
  const picks = [
    { value: { kind: 'tampilan', key: 'markdown' } },
    { cancelled: true },
  ];
  const seen = [];
  const pick = async (opts) => { seen.push(opts); return picks.shift(); };
  const r = await chooseTampilanInteractive(ctx, pick);
  assert.strictEqual(ctx.cfg.markdown, false);
  assert.strictEqual(readConfig().markdown, false);
  assert.match(r.output, /markdown/);
  const labels = seen[0].items.map(i => i.label).join(' ');
  for (const s of ['header', 'markdown', 'syntax', 'treediff', 'notify']) {
    assert.match(labels, new RegExp(s, 'i'), 'item picker ' + s);
  }
});
