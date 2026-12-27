'use strict';
// v0.62.0 — combo models: fallback (error transien / lambat token
// pertama / model hilang 404 pindah anggota), rotasi bergiliran
// antar giliran, vote mayoritas jawaban teks singkat tanpa tool
// + biaya disebut sebelum jalan + akuntansi per anggota, combo di
// /models, header 40 kolom, config lama aman, anggota hilang
// dilewati, slash pipa, picker /combo.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-combo-home-'));
process.env.HOME = tmpHome;
delete process.env.KEYA_MODEL;
delete process.env.KEYA_PROVIDER;
delete process.env.KEYA_FALLBACK_PROVIDERS;

const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');

const comboLib = require('../lib/combo');
const ui = require('../lib/ui');
const costLib = require('../lib/cost');
const { streamChat } = require('../lib/agent-transport');
const { runTurn } = require('../lib/agent');
const { processSlash } = require('../lib/cli-slash');
const { chooseModelInteractive, catalogEntries, comboPickerList, modelPickerText, resolvePicker } = require('../lib/cli-model');
const { chooseComboInteractive } = require('../lib/cli-picker');
const { createFilterState, filterLines } = require('../lib/prompt');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
function readBody(req) {
  return new Promise(resolve => {
    let b = '';
    req.on('data', d => { b += d; });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}
// Mock provider: perilaku per nama model. {status} error HTTP,
// {text} jawaban teks, {tool} tool call, {reasoningForever} hanya
// reasoning (batas token pertama), usage selalu dikirim.
function mockServer(behaviors, calls = []) {
  return new Promise(resolve => {
    const srv = http.createServer(async (req, res) => {
      const body = await readBody(req);
      calls.push({ model: body.model, tools: !!(body.tools && body.tools.length), auth: req.headers.authorization || null });
      const b = behaviors[body.model] || { text: 'jawaban ' + body.model };
      if (b.status) {
        res.writeHead(b.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: b.message || 'gangguan' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (b.reasoningForever) {
        res.write(sse({ choices: [{ delta: { reasoning_content: 'mikir…' } }] }));
        const iv = setInterval(() => {
          try { res.write(sse({ choices: [{ delta: { reasoning_content: 'mikir…' } }] })); } catch {}
        }, 40);
        res.on('close', () => clearInterval(iv));
        return;
      }
      const toolDone = (body.messages || []).some(m => m.role === 'tool');
      if (b.tool && !toolDone) {
        res.write(sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: b.tool, arguments: JSON.stringify(b.toolArgs || {}) } }] } }] }));
      }
      if (b.text) res.write(sse({ choices: [{ delta: { content: b.text } }] }));
      else if (b.tool && toolDone) res.write(sse({ choices: [{ delta: { content: 'selesai' } }] }));
      res.write(sse({
        choices: [{ delta: {}, finish_reason: b.tool ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      }));
      res.end('data: [DONE]\n\n');
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
function comboCfg(base, extra = {}) {
  return {
    provider: 'satu', model: 'model-a', baseURL: base, apiKey: 'kunci-satu',
    providers: {
      satu: { baseURL: base, apiKey: 'kunci-satu', model: 'model-a', models: ['model-a', 'model-b'] },
      dua: { baseURL: base, apiKey: 'kunci-dua', model: 'model-c', models: ['model-c', 'model-d'] },
    },
    combos: {
      hemat: {
        strategy: 'fallback',
        members: [
          { provider: 'satu', model: 'model-a' },
          { provider: 'dua', model: 'model-c' },
        ],
      },
    },
    activeCombo: 'hemat',
    _comboState: { nextIndex: 0, lastServed: null },
    retryBaseMs: 1, retryMax: 0,
    ...extra,
  };
}
function mockRenderer(events = []) {
  return {
    setStatus() {}, beginResponse() {}, providerPhase() {},
    text(t) { events.push('text:' + t); },
    endResponse() {}, reasoningFallback(t) { events.push('text:' + t); },
    toolStart(name) { events.push('toolStart:' + name); },
    toolExec() {}, toolResult(name) { events.push('toolResult:' + name); },
    usageDelta() {}, flushTree() {}, retryNote() {},
    note(t) { events.push('note:' + t); },
    async usage() {},
  };
}
const gate = () => ({ mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' });
async function turn(cfg, prompt, events, stats) {
  const cwd = tmp('keya-combo-proj-');
  const messages = [
    { role: 'system', content: 'uji' },
    { role: 'user', content: prompt },
  ];
  await runTurn(cfg, messages, {
    cwd, gate: gate(), renderer: mockRenderer(events),
    sessionStats: stats || costLib.newCostStats(),
    askFirstTokenTimeout: null,
  });
  return messages;
}

test('combo fallback: error transien anggota pertama -> anggota berikut, kunci per provider', async () => {
  const calls = [];
  const { srv, base } = await mockServer({
    'model-a': { status: 500 }, 'model-c': { text: 'dari anggota kedua' },
  }, calls);
  try {
    const failovers = [];
    const res = await streamChat(comboCfg(base), [{ role: 'user', content: 'x' }],
      { onFailover: (i) => failovers.push(i) });
    assert.strictEqual(res.content, 'dari anggota kedua');
    assert.deepStrictEqual(res.servedBy, { provider: 'dua', model: 'model-c' });
    assert.strictEqual(failovers.length, 1);
    assert.strictEqual(failovers[0].combo, 'hemat');
    assert.strictEqual(failovers[0].fromModel, 'model-a');
    // Kunci anggota tidak bocor ke provider lain.
    assert.strictEqual(calls[0].auth, 'Bearer kunci-satu');
    assert.strictEqual(calls[1].auth, 'Bearer kunci-dua');
  } finally { srv.close(); }
});

test('combo fallback: lambat token pertama -> anggota berikut walau interaktif menahan failover biasa', async () => {
  const { srv, base } = await mockServer({
    'model-a': { reasoningForever: true }, 'model-c': { text: 'cepat' },
  });
  try {
    const cfg = comboCfg(base, { firstTokenTimeoutMs: 200 });
    const res = await streamChat(cfg, [{ role: 'user', content: 'x' }],
      { noFailoverOnFirstTokenTimeout: true });
    assert.strictEqual(res.content, 'cepat');
    assert.strictEqual(res.servedBy.model, 'model-c');
  } finally { srv.close(); }
});

test('combo fallback: model hilang 404 -> anggota berikut; tanpa combo 404 tetap permanen', async () => {
  const { srv, base } = await mockServer({
    'model-a': { status: 404, message: 'model not found' },
    'model-c': { text: 'pengganti' },
  });
  try {
    const res = await streamChat(comboCfg(base), [{ role: 'user', content: 'x' }], {});
    assert.strictEqual(res.content, 'pengganti');
    const plain = comboCfg(base, { activeCombo: null });
    await assert.rejects(streamChat(plain, [{ role: 'user', content: 'x' }], {}),
      (e) => e.status === 404);
  } finally { srv.close(); }
});

test('combo: anggota provider terhapus/model hilang dilewati + dilaporkan; semua hilang error jujur', async () => {
  const { srv, base } = await mockServer({ 'model-c': { text: 'masih jalan' } });
  try {
    const cfg = comboCfg(base);
    cfg.combos.hemat.members = [
      { provider: 'sudah-hapus', model: 'model-z' },
      { provider: 'satu', model: 'model-hilang' },
      { provider: 'dua', model: 'model-c' },
    ];
    const problems = comboLib.comboProblems(cfg, 'hemat');
    assert.ok(problems.some(p => /sudah-hapus.*dilewati/.test(p)), problems.join(';'));
    assert.ok(problems.some(p => /model-hilang.*dilewati/.test(p)), problems.join(';'));
    const res = await streamChat(cfg, [{ role: 'user', content: 'x' }], {});
    assert.strictEqual(res.content, 'masih jalan');

    const dead = comboCfg(base);
    dead.combos.hemat.members = [{ provider: 'sudah-hapus', model: 'model-z' }];
    await assert.rejects(streamChat(dead, [{ role: 'user', content: 'x' }], {}),
      (e) => e.code === 'KEYA_COMBO_NO_MEMBER' && /tidak punya anggota/.test(e.message));
  } finally { srv.close(); }
});

test('combo rotasi: bergiliran antar giliran, mulai anggota pertama, giliran gagal tidak mengacaukan urutan', async () => {
  const calls = [];
  const { srv, base } = await mockServer({
    'model-a': { text: 'A' }, 'model-c': { status: 500 },
    'model-b': { text: 'B' },
  }, calls);
  try {
    const cfg = comboCfg(base);
    cfg.combos = {
      gilir: {
        strategy: 'rotasi',
        members: [
          { provider: 'satu', model: 'model-a' },
          { provider: 'dua', model: 'model-c' },
          { provider: 'satu', model: 'model-b' },
        ],
      },
    };
    cfg.activeCombo = 'gilir';
    const stats = costLib.newCostStats();
    // Giliran 1: model-a. Giliran 2: mulai model-c (gagal 500 ->
    // lanjut melingkar ke model-b di giliran yang sama).
    // Giliran 3: model-b. Giliran 4: kembali model-a.
    const answers = [];
    for (let i = 0; i < 4; i++) {
      const events = [];
      await turn(cfg, 'halo ' + i, events, stats);
      answers.push(events.filter(e => e.startsWith('text:')).join(''));
    }
    assert.deepStrictEqual(answers, ['text:A', 'text:B', 'text:B', 'text:A']);
    assert.deepStrictEqual(calls.map(c => c.model),
      ['model-a', 'model-c', 'model-b', 'model-b', 'model-a']);
    // Akuntansi per anggota tercatat terpisah.
    const rows = Object.values(stats.byKey).map(r => `${r.provider}/${r.model}`).sort();
    assert.deepStrictEqual(rows, ['dua/model-c', 'satu/model-a', 'satu/model-b']); // model-c: perkiraan failover
    assert.strictEqual(cfg._comboState.lastServed.model, 'model-a');
  } finally { srv.close(); }
});

test('combo vote: mayoritas menang, biaya disebut sebelum jalan, akuntansi per anggota, tool vote tidak jalan', async () => {
  const calls = [];
  const { srv, base } = await mockServer({
    'model-a': { text: 'jawaban sama' },
    'model-c': { text: 'jawaban sama', tool: 'bash', toolArgs: { command: 'echo TIDAK-BOLEH-JALAN' } },
    'model-b': { text: 'jawaban beda' },
  }, calls);
  try {
    const cfg = comboCfg(base);
    cfg.combos = {
      suara: {
        strategy: 'vote',
        members: [
          { provider: 'satu', model: 'model-a' },
          { provider: 'dua', model: 'model-c' },
          { provider: 'satu', model: 'model-b' },
        ],
      },
    };
    cfg.activeCombo = 'suara';
    const events = [];
    const stats = costLib.newCostStats();
    await turn(cfg, 'pertanyaan singkat', events, stats);
    const notes = events.filter(e => e.startsWith('note:')).join('\n');
    assert.match(notes, /vote: jawaban teks singkat — menanyakan ke 2 model lain juga \(total 3 model, biaya tokens kira-kira 3×/);
    assert.match(notes, /mayoritas 2\/3 suara: satu\/model-a/);
    assert.ok(events.includes('text:jawaban sama'));
    assert.ok(!events.some(e => e.startsWith('toolStart')), 'tool dari vote tidak dijalankan');
    // Anggota tambahan ditanya TANPA tool.
    const extraCalls = calls.slice(1);
    assert.strictEqual(extraCalls.length, 2);
    assert.ok(extraCalls.every(c => c.tools === false));
    // Tiga anggota tercatat per model (label combo-vote).
    const rows = Object.values(stats.byKey);
    assert.strictEqual(rows.length, 3);
    assert.ok(rows.every(r => r.label === 'combo-vote' && r.total === 110));
    assert.strictEqual(stats.total, 330);
  } finally { srv.close(); }
});

test('combo vote: giliran butuh tool tidak divote; budget habis vote tambahan tidak dikirim', async () => {
  const calls = [];
  const { srv, base } = await mockServer({
    'model-a': { tool: 'list_dir', toolArgs: { path: '.' } },
    'model-c': { text: 'tidak ditanya' },
  }, calls);
  try {
    const cfg = comboCfg(base);
    cfg.combos.hemat.strategy = 'vote';
    const events = [];
    const msgs = await turn(cfg, 'lihat folder', events, costLib.newCostStats());
    // Langkah tool tidak divote: anggota lain baru ditanya
    // sesudah jawaban teks akhir, bukan sebelum tool jalan.
    assert.ok(events.some(e => e === 'toolStart:list_dir'));
    assert.ok(msgs.some(m => m.role === 'tool'));
    assert.deepStrictEqual(calls.map(c => c.model), ['model-a', 'model-a', 'model-c']);
  } finally { srv.close(); }

  const calls2 = [];
  const second = await mockServer({
    'model-a': { text: 'sendiri saja' }, 'model-c': { text: 'lain' },
  }, calls2);
  try {
    const cfg = comboCfg(second.base, { tokenBudget: 1 });
    cfg.combos.hemat.strategy = 'vote';
    const stats = costLib.newCostStats();
    stats.total = 5000; // budget sudah habis sebelum giliran
    const events = [];
    // checkBudget di awal langkah akan menolak giliran; untuk
    // menguji penjaga vote, budget dibuat habis tepat sesudah
    // cek awal: total 0 tapi reservasi request membuat habis.
    stats.total = 0;
    cfg.tokenBudget = 10;
    await turn(cfg, 'halo', events, stats);
    assert.strictEqual(calls2.length, 1, 'vote tambahan tidak dikirim saat budget habis');
    assert.match(events.join('\n'), /budget tokens sesi habis — vote tambahan tidak dikirim/);
    assert.ok(events.includes('text:sendiri saja'));
  } finally { second.srv.close(); }
});

test('combo di /models: entri ditandai combo+strategi, memilihnya mengaktifkan + tersimpan', async () => {
  const home = path.join(tmpHome, '.keya');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: {
      satu: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'model-a', models: ['model-a'] },
      dua: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'model-c', models: ['model-c'] },
    },
    combos: {
      hemat: {
        strategy: 'rotasi',
        members: [
          { provider: 'satu', model: 'model-a' },
          { provider: 'dua', model: 'model-c' },
        ],
      },
    },
  }));
  const ctx = {
    cfg: {
      provider: 'satu', model: 'model-a', baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k',
      providers: {}, combos: {}, activeCombo: null, _comboState: { nextIndex: 0, lastServed: null },
    },
    cwd: tmp('keya-combo-proj-'), picker: null,
    getMessages: () => [], setMessages() {},
  };
  const combos = comboPickerList(ctx);
  assert.strictEqual(combos.length, 1);
  const entries = catalogEntries([{ name: 'satu', models: ['model-a'], cached: true, cachedCount: 1 }], combos);
  assert.deepStrictEqual(entries[0].combo, 'hemat');
  const { text } = modelPickerText(
    [{ name: 'satu', models: ['model-a'], cached: true, cachedCount: 1 }],
    'satu', 'model-a', 20, combos);
  assert.match(text, /combo hemat \[rotasi\]/);

  let seenItems = null;
  const result = await chooseModelInteractive(ctx, async (opts) => {
    seenItems = opts.items;
    const item = opts.items.find(i => i.value && i.value.combo === 'hemat');
    assert.ok(item, 'entri combo ada di picker');
    assert.match(item.label, /combo hemat \[rotasi\]/);
    return { value: item.value, summarized: true };
  });
  assert.match(result.output, /combo aktif: hemat \[rotasi\]/);
  assert.strictEqual(ctx.cfg.activeCombo, 'hemat');
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.strictEqual(saved.activeCombo, 'hemat');

  // Picker pipa: ketik nomor combo juga mengaktifkan.
  ctx.cfg.activeCombo = null;
  const pipe = modelPickerText(
    [{ name: 'satu', models: ['model-a'], cached: true, cachedCount: 1 }],
    'satu', 'model-a', 20, comboPickerList(ctx));
  ctx.picker = { type: 'model', items: pipe.entries, overrides: {} };
  const out = await resolvePicker(ctx, '1');
  assert.match(out, /combo aktif: hemat/);
  assert.strictEqual(ctx.cfg.activeCombo, 'hemat');
  assert.ok(seenItems.length >= 3);
});

test('header combo: combo + strategi + model aktif muat 40 kolom dengan elipsis', () => {
  const info = {
    provider: 'satu', model: 'model-a', mode: 'ask',
    combo: { name: 'hemat-cepat-sekali', strategy: 'rotasi', model: 'model-dengan-nama-sangat-panjang' },
    providerStatus: { state: 'ok' },
  };
  const line = ui.strip(ui.compactHeader(info, 40));
  assert.ok(ui.visLen(line) <= 40, line);
  assert.match(line, /combo hemat…/); // nama sangat panjang: elipsis jujur
  assert.match(line, /model-denga…/);
  const normal = ui.strip(ui.compactHeader({
    ...info, combo: { name: 'hemat', strategy: 'rotasi', model: 'model-c' },
  }, 40));
  assert.ok(ui.visLen(normal) <= 40, normal);
  assert.match(normal, /model-c · combo hemat·rotasi/);
  const bar = ui.fitStatusLine({ ...info, messages: 3, total: 100 }, 40);
  assert.ok(bar.length <= 40, bar);
  assert.match(bar, /combo/);
  const banner = ui.banner({
    version: '0.62.0', provider: 'satu', model: 'model-a', mode: 'ask',
    cwd: '/tmp', width: 40, combo: info.combo,
  });
  for (const l of banner.split('\n')) assert.ok(ui.visLen(ui.strip(l)) <= 40, l);
});

test('config lama aman + combo tersimpan terbaca; env model menang atas combo', () => {
  const home = tmp('keya-combo-cfg-');
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  const probe = 'const c=require(process.argv[1]).loadConfig();'
    + 'console.log(JSON.stringify({provider:c.provider,model:c.model,activeCombo:c.activeCombo,'
    + 'blocked:c.comboEnvBlocked,combos:Object.keys(c.combos||{})}));';
  const run = (env = {}) => spawnSync(process.execPath,
    ['-e', probe, path.join(__dirname, '..', 'lib', 'config.js')],
    { env: { ...process.env, HOME: home, KEYA_MODEL: '', KEYA_PROVIDER: '', ...env }, encoding: 'utf8' });
  // Config lama tanpa combos.
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: { satu: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'model-a' } },
  }));
  let r = run();
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()),
    { provider: 'satu', model: 'model-a', activeCombo: null, blocked: null, combos: [] });
  // Combo aktif: provider/model efektif anggota pertama yang bisa dipakai.
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: {
      satu: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'model-a', models: ['model-a'] },
      dua: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'model-c', models: ['model-c'] },
    },
    combos: {
      hemat: {
        strategy: 'fallback',
        members: [
          { provider: 'hilang', model: 'model-z' },
          { provider: 'dua', model: 'model-c' },
        ],
      },
      rusak: { strategy: 'aneh', members: 'bukan-array' },
    },
    activeCombo: 'hemat',
  }));
  r = run();
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout.trim()),
    { provider: 'dua', model: 'model-c', activeCombo: 'hemat', blocked: null, combos: ['hemat'] });
  // Env KEYA_MODEL menang: combo tidak dipakai, disebut blocked.
  r = run({ KEYA_MODEL: 'model-env' });
  const got = JSON.parse(r.stdout.trim());
  assert.strictEqual(got.model, 'model-env');
  assert.strictEqual(got.activeCombo, null);
  assert.strictEqual(got.blocked, 'hemat');
});

test('slash pipa /combo: buat/daftar/pakai/strategi/hapus + vote diperingatkan', async () => {
  const home = path.join(tmpHome, '.keya');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: {
      satu: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'model-a', models: ['model-a', 'model-b'] },
      dua: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'model-c', models: ['model-c'] },
    },
  }));
  const ctx = {
    cfg: {
      provider: 'satu', model: 'model-a', baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k',
      providers: {}, combos: {}, activeCombo: null, _comboState: { nextIndex: 0, lastServed: null },
    },
    gate: { mode: 'ask', interactive: false, ask: null },
    cwd: tmp('keya-combo-proj-'), picker: null, sessionStats: { total: 0 },
    getMessages: () => [{ role: 'system', content: 'x' }], setMessages() {},
  };
  let r = await processSlash('/combo buat suara vote satu/model-a,dua/model-c', ctx);
  assert.match(r.output, /combo "suara" \[vote\] dibuat/);
  assert.match(r.output, /biaya tokens kira-kira 2×/);
  r = await processSlash('/combo buat sendiri vote satu/model-a', ctx);
  assert.match(r.output, /minimal 2 anggota/);
  r = await processSlash('/combo daftar', ctx);
  assert.match(r.output, /suara \[vote\]/);
  assert.match(r.output, /1\. satu\/model-a/);
  r = await processSlash('/combo pakai suara', ctx);
  assert.match(r.output, /combo aktif: suara \[vote\]/);
  assert.match(r.output, /biaya tokens kira-kira 2×/);
  assert.strictEqual(ctx.cfg.activeCombo, 'suara');
  r = await processSlash('/combo strategi suara rotasi', ctx);
  assert.match(r.output, /strategi combo "suara": rotasi/);
  r = await processSlash('/combo pakai off', ctx);
  assert.match(r.output, /dimatikan/);
  assert.strictEqual(ctx.cfg.activeCombo, null);
  r = await processSlash('/combo hapus suara', ctx);
  assert.match(r.output, /combo "suara" dihapus/);
  r = await processSlash('/combo daftar', ctx);
  assert.match(r.output, /belum ada combo/);
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.deepStrictEqual(saved.combos, {});
  assert.strictEqual(saved.activeCombo, undefined);
});

test('picker /combo: buat (nama+strategi+anggota) lalu pakai, muat 40 kolom', async () => {
  const home = path.join(tmpHome, '.keya');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: {
      satu: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'model-a', models: ['model-a', 'model-b'] },
      dua: { baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'model-c', models: ['model-c'] },
    },
  }));
  const ctx = {
    cfg: {
      provider: 'satu', model: 'model-a', baseURL: 'http://127.0.0.1:9/v1', apiKey: 'k',
      providers: {}, combos: {}, activeCombo: null, _comboState: { nextIndex: 0, lastServed: null },
    },
    cwd: tmp('keya-combo-proj-'), picker: null,
    getMessages: () => [], setMessages() {},
  };
  const script = [
    (opts) => opts.items.find(i => i.value.role === 'create'),
    (opts) => opts.items.find(i => i.value === 'rotasi'),
    (opts) => opts.items.find(i => i.value.model === 'model-a'),
    (opts) => opts.items.find(i => i.value.model === 'model-c'),
    (opts) => opts.items.find(i => i.value.role === 'done'),
    (opts) => opts.items.find(i => i.value.name === 'gilir'),
    (opts) => opts.items.find(i => i.value === 'pakai'),
  ];
  let step = 0;
  const pick = async (opts) => {
    const lines = filterLines(createFilterState(opts), 40).map(l => ui.strip(l));
    for (const l of lines) assert.ok(ui.visLen(l) <= 40, 'muat 40: ' + l);
    const item = script[step++](opts);
    assert.ok(item, 'langkah picker ' + step + ': ' + opts.title);
    return { value: item.value, summarized: true };
  };
  const askText = async () => ({ value: 'gilir' });
  const result = await chooseComboInteractive(ctx, pick, askText);
  assert.match(result.output, /combo aktif: gilir \[rotasi\]/);
  assert.strictEqual(ctx.cfg.activeCombo, 'gilir');
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.strictEqual(saved.activeCombo, 'gilir');
  assert.deepStrictEqual(saved.combos.gilir.members, [
    { provider: 'satu', model: 'model-a' },
    { provider: 'dua', model: 'model-c' },
  ]);
});
