'use strict';
// Perilaku trust lama kini mode ketat (bawaan v0.29.11 percaya).
process.env.KEYA_TRUST_PROJECT = '0';
// Test v0.26.0 — Fase 1: custom commands (.keya/commands), rules
// path-scoped (.keya/rules) + trust project, /context.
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
const BUILTINS = ['help', 'provider', 'model', 'models', 'skills', 'skill', 'theme', 'steps',
  'markdown', 'syntax', 'treediff', 'expand', 'full', 'doctor', 'checkpoint', 'checkpoints',
  'rollback', 'cost', 'bg', 'jobs', 'job', 'undo', 'copy', 'clear', 'plan', 'build', 'yolo',
  'diff', 'revert', 'compact', 'notify', 'save', 'resume', 'sessions', 'exit', 'quit',
  'commands', 'rules', 'context', 'trust', 'agents', 'hooks', 'rewind', 'branch', 'goal', 'review'];

function writeFile(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}
function writeConfig(home, baseURL, extraProvider = {}) {
  writeFile(home, '.keya/config.json', JSON.stringify({
    activeProvider: 'satu',
    providers: { satu: { baseURL, apiKey: 'kunci-uji', model: 'model-utama', ...extraProvider } },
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
    child.on('close', (status) => resolve({ out: stripAnsi(out), status }));
    (async () => {
      for (const line of input.split('\n')) {
        if (line) { child.stdin.write(line + '\n'); await sleep(300); }
      }
      let lastLen = -1; let idle = 0;
      while (idle < 5) {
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
const textEv = (t) => ({ choices: [{ delta: { content: t } }] });
const toolEv = (name, args, id = 'call_1') => ({
  choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }],
});

// ---------- trust ----------
test('trust: hash isi file; berubah = tidak dipercaya lagi; trust.json rusak = fail-closed', () => {
  const trust = require('../lib/trust');
  const home = tmp('keya-v026-home-');
  const proj = tmp('keya-v026-proj-');
  const f = writeFile(proj, '.keya/commands/halo.md', 'Halo $ARGUMENTS\n');
  const h1 = trust.hashContent(fs.readFileSync(f));
  assert.strictEqual(trust.isTrusted(f, h1, { home }), false, 'belum pernah dipercaya');
  trust.recordTrust(f, h1, { home });
  assert.strictEqual(trust.isTrusted(f, h1, { home }), true);
  const mode = fs.statSync(path.join(home, '.keya', 'trust.json')).mode & 0o777;
  assert.strictEqual(mode, 0o600, 'trust.json mode 0600');
  fs.writeFileSync(f, 'Halo berubah $ARGUMENTS\n');
  const h2 = trust.hashContent(fs.readFileSync(f));
  assert.notStrictEqual(h1, h2);
  assert.strictEqual(trust.isTrusted(f, h2, { home }), false, 'isi berubah -> tanya lagi');
  fs.writeFileSync(path.join(home, '.keya', 'trust.json'), '{rusak');
  assert.strictEqual(trust.isTrusted(f, h1, { home }), false, 'trust.json rusak tidak boleh meloloskan');
});

// ---------- custom commands: discovery + placeholder ----------
test('commands: discovery global+project, project belum-terpercaya tidak menimpa global, bentrok builtin ditandai', () => {
  const { discoverCommands } = require('../lib/commands');
  const home = tmp('keya-v026-home-');
  const proj = tmp('keya-v026-proj-');
  writeFile(home, '.keya/commands/sapa.md', '---\ndescription: Sapa global\nargument-hint: "[nama]"\n---\nSapa $1\n');
  writeFile(proj, '.keya/commands/sapa.md', '---\ndescription: Sapa project\nmodel: model-lain\nmode: plan\nagent: reviewer\n---\nSapa project $ARGUMENTS\n');
  writeFile(proj, '.keya/commands/help.md', 'Bantuan palsu\n');
  writeFile(proj, '.keya/commands/nama jelek.md', 'x\n');
  const r = discoverCommands({ cwd: proj, home, builtinNames: BUILTINS });
  const sapa = r.commands.find(c => c.name === 'sapa');
  assert.ok(sapa, 'sapa ditemukan');
  // Temuan 15: project belum dipercaya TIDAK menimpa global.
  assert.strictEqual(sapa.source, 'global', 'global tetap aktif selama project belum dipercaya');
  assert.strictEqual(sapa.description, 'Sapa global');
  const sapaProject = r.untrusted.find(c => c.name === 'sapa');
  assert.ok(sapaProject, 'versi project tercatat untrusted');
  assert.strictEqual(sapaProject.description, 'Sapa project');
  assert.strictEqual(sapaProject.model, 'model-lain');
  assert.strictEqual(sapaProject.mode, 'plan');
  assert.strictEqual(sapaProject.agent, 'reviewer');
  assert.strictEqual(sapaProject.trusted, false, 'command project belum dipercaya');
  const help = r.commands.find(c => c.name === 'help');
  assert.ok(help && help.conflict, 'bentrok builtin ditandai');
  assert.ok(r.problems.some(p => /nama jelek/.test(p.name || p.reason)), 'nama tidak valid dilaporkan');
  assert.ok(!r.overridden.some(o => o.name === 'sapa'), 'global tidak tertimpa command belum-terpercaya');
});

test('commands: placeholder $ARGUMENTS, $1..$9 (kutip), kosong, tanpa placeholder argumen ditempel', () => {
  const { expandCommand, splitArgs } = require('../lib/commands');
  assert.deepStrictEqual(splitArgs('satu "dua tiga" empat'), ['satu', 'dua tiga', 'empat']);
  assert.strictEqual(
    expandCommand({ body: 'Review $1 fokus $2. Semua: $ARGUMENTS' }, 'app.js "cek keamanan" ekstra'),
    'Review app.js fokus cek keamanan. Semua: app.js "cek keamanan" ekstra');
  assert.strictEqual(expandCommand({ body: 'Halo $1 $9' }, 'budi'), 'Halo budi ');
  assert.strictEqual(expandCommand({ body: 'Kerjakan tugas ini.' }, 'detail tambahan'),
    'Kerjakan tugas ini.\n\ndetail tambahan', 'argumen tidak hilang diam-diam');
  assert.strictEqual(expandCommand({ body: 'Kerjakan.' }, ''), 'Kerjakan.');
});

// ---------- rules: glob + frontmatter paths ----------
test('rules: glob **, *, ?, {a,b}, pola tanpa slash cocok basename', () => {
  const { matchGlob } = require('../lib/rules');
  assert.strictEqual(matchGlob('**/*.js', 'src/app.js'), true);
  assert.strictEqual(matchGlob('**/*.js', 'app.js'), true);
  assert.strictEqual(matchGlob('src/*.js', 'src/app.js'), true);
  assert.strictEqual(matchGlob('src/*.js', 'src/sub/app.js'), false);
  assert.strictEqual(matchGlob('*.md', 'docs/panduan.md'), true);
  assert.strictEqual(matchGlob('src/**', 'src/a/b/c.txt'), true);
  assert.strictEqual(matchGlob('file?.txt', 'file1.txt'), true);
  assert.strictEqual(matchGlob('**/*.{js,ts}', 'src/app.ts'), true);
  assert.strictEqual(matchGlob('**/*.js', 'src/app.css'), false);
  assert.strictEqual(matchGlob('./src/*.js', 'src/app.js'), true);
});

test('rules: frontmatter paths list YAML / koma / inline; tanpa paths = selalu aktif', () => {
  const { discoverRules, alwaysRulesText, rulesForPath } = require('../lib/rules');
  const home = tmp('keya-v026-home-');
  const proj = tmp('keya-v026-proj-');
  writeFile(home, '.keya/rules/global-selalu.md', 'Aturan global selalu.\n');
  writeFile(proj, '.keya/rules/js.md', '---\npaths:\n  - "**/*.js"\n  - "src/**/*.ts"\n---\nAturan JS project.\n');
  writeFile(proj, '.keya/rules/css.md', '---\npaths: "**/*.css, **/*.scss"\n---\nAturan CSS.\n');
  writeFile(home, '.keya/rules/md.md', '---\npaths: ["**/*.md"]\n---\nAturan MD global.\n');
  const r = discoverRules({ cwd: proj, home });
  const byName = Object.fromEntries(r.rules.map(x => [x.name, x]));
  assert.deepStrictEqual(byName.js.paths, ['**/*.js', 'src/**/*.ts']);
  assert.deepStrictEqual(byName.css.paths, ['**/*.css', '**/*.scss']);
  assert.deepStrictEqual(byName.md.paths, ['**/*.md']);
  assert.deepStrictEqual(byName['global-selalu'].paths, []);
  assert.strictEqual(byName.js.trusted, false, 'rule project belum dipercaya -> tidak aktif');
  assert.strictEqual(byName.md.trusted, true, 'rule global milik user');
  const always = alwaysRulesText(r);
  assert.match(always, /Aturan global selalu/);
  assert.ok(!always.includes('Aturan JS'), 'path-scoped tidak masuk system prompt');
  // Belum trust: rulesForPath tidak mengembalikan rule project.
  assert.deepStrictEqual(rulesForPath(r, 'src/app.js', new Set()).map(x => x.name), []);
  assert.deepStrictEqual(rulesForPath(r, 'docs/a.md', new Set()).map(x => x.name), ['md']);
  const injected = new Set(['md']);
  assert.deepStrictEqual(rulesForPath(r, 'docs/a.md', injected), [], 'sekali per sesi');
});

test('rules: sesudah trust, rule project aktif; systemPrompt memuat rules selalu', () => {
  const trust = require('../lib/trust');
  const { discoverRules, alwaysRulesText, rulesForPath } = require('../lib/rules');
  const { systemPrompt } = require('../lib/agent');
  const home = tmp('keya-v026-home-');
  const proj = tmp('keya-v026-proj-');
  const f1 = writeFile(proj, '.keya/rules/selalu.md', 'Selalu pakai Bahasa Indonesia.\n');
  const f2 = writeFile(proj, '.keya/rules/js.md', '---\npaths: "**/*.js"\n---\nJS: tanpa semicolon.\n');
  for (const f of [f1, f2]) trust.recordTrust(f, trust.hashContent(fs.readFileSync(f)), { home });
  const r = discoverRules({ cwd: proj, home });
  assert.ok(r.rules.every(x => x.trusted));
  const sp = systemPrompt(proj, null, { rulesText: alwaysRulesText(r) });
  assert.match(sp, /Selalu pakai Bahasa Indonesia/);
  assert.ok(!sp.includes('tanpa semicolon'), 'path-scoped belum disuntikkan');
  assert.deepStrictEqual(rulesForPath(r, 'src/app.js', new Set()).map(x => x.name), ['js']);
});

// ---------- runTurn: suntikan rule path-scoped sekali per sesi ----------
test('rules: runTurn menyuntikkan rule saat tool menyentuh file cocok, sekali saja', async () => {
  const { runTurn } = require('../lib/agent');
  const { discoverRules } = require('../lib/rules');
  const home = tmp('keya-v026-home-');
  const proj = tmp('keya-v026-proj-');
  writeFile(proj, 'app.js', 'console.log(1);\n');
  writeFile(home, '.keya/rules/js.md', '---\npaths: "**/*.js"\n---\nJS-RULE-UNIK: tanpa semicolon.\n');
  const requests = [];
  let turn = 0;
  const { srv, base } = await mockServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      requests.push(JSON.parse(body));
      turn++;
      if (turn === 1) return sse(res, [toolEv('read_file', { path: 'app.js' }, 'c1')]);
      if (turn === 2) return sse(res, [toolEv('read_file', { path: 'app.js', force: true }, 'c2')]);
      return sse(res, [textEv('beres')]);
    });
  });
  try {
    const messages = [
      { role: 'system', content: 'system' },
      { role: 'user', content: 'baca app.js dua kali' },
    ];
    const injected = new Set();
    await runTurn(
      { baseURL: base, apiKey: '', model: 'mock', provider: 'mock' },
      messages,
      {
        cwd: proj,
        gate: { mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' },
        out: { write: () => {}, isTTY: false, columns: 80 },
        rulesResult: discoverRules({ cwd: proj, home }),
        ruleInjected: injected,
      });
    const toolMsgs = messages.filter(m => m.role === 'tool');
    assert.strictEqual(toolMsgs.length, 2);
    assert.match(toolMsgs[0].content, /JS-RULE-UNIK/, 'rule disuntikkan pada sentuhan pertama');
    assert.ok(!toolMsgs[1].content.includes('JS-RULE-UNIK'), 'tidak disuntikkan ulang sesi yang sama');
    assert.ok(injected.has('js'));
    assert.ok(JSON.stringify(requests[1].messages).includes('JS-RULE-UNIK'), 'model menerima rule sebelum langkah berikut');
  } finally { srv.close(); }
});

// ---------- /context ----------
test('context: kategori, estimasi, persen window, peringatan 40%/60%, window tak diketahui', () => {
  const { analyzeContext, formatContext, estimateTokens } = require('../lib/context');
  assert.strictEqual(estimateTokens('12345678'), 2);
  const rulesText = 'RULES-' + 'r'.repeat(400);
  const skillsText = 'SKILLS-' + 's'.repeat(400);
  const messages = [
    { role: 'system', content: 'SYSTEM-' + 'x'.repeat(400) + '\n' + rulesText + '\n' + skillsText },
    { role: 'user', content: 'u'.repeat(400) },
    { role: 'assistant', content: 'a'.repeat(400), tool_calls: [{ id: '1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.js"}' } }] },
    { role: 'tool', tool_call_id: '1', content: 't'.repeat(400) },
    { role: 'user', content: [{ type: 'text', text: 'lihat' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
  ];
  const a = analyzeContext({ messages, contextWindow: 100000, systemParts: { rules: rulesText, skills: skillsText } });
  const cat = Object.fromEntries(a.categories.map(c => [c.key, c.tokens]));
  assert.ok(cat.system > 0 && cat.rules >= 100 && cat.skills >= 100, JSON.stringify(cat));
  assert.ok(cat.history > 0 && cat.tools >= 100);
  assert.strictEqual(a.images.count, 1);
  assert.ok(cat.images > 0, 'gambar diestimasi, bukan nol diam-diam');
  assert.ok(a.total >= cat.system + cat.rules + cat.skills + cat.history + cat.tools + cat.images - 2);
  const txt = formatContext(a, { model: 'model-utama', provider: 'satu' });
  assert.match(txt, /estimasi/i);
  assert.match(txt, /system prompt/i);
  assert.match(txt, /rules/i);
  assert.match(txt, /indeks skill/i);
  assert.match(txt, /riwayat/i);
  assert.match(txt, /hasil tool/i);
  assert.match(txt, /gambar/i);
  assert.match(txt, /%/);
  assert.ok(!/⚠/.test(txt), 'di bawah 40% tanpa peringatan');

  const big = [{ role: 'user', content: 'u'.repeat(40000) }]; // ~10.000 token
  const warn40 = formatContext(analyzeContext({ messages: big, contextWindow: 20000 }), {});
  assert.match(warn40, /⚠.*40%|40%.*⚠/s, 'peringatan kisaran 40%');
  const warn60 = formatContext(analyzeContext({ messages: big, contextWindow: 15000 }), {});
  assert.match(warn60, /⚠.*60%|60%.*⚠/s, 'peringatan kisaran 60%');
  assert.match(warn60, /compact/i);
  const unknown = formatContext(analyzeContext({ messages: big, contextWindow: null }), {});
  assert.match(unknown, /contextWindow/, 'window tak diketahui: sebut cara mengisi');
  assert.ok(!/⚠/.test(unknown), 'tanpa window tidak mengarang persen/peringatan');
});

test('context: contextWindow per provider dan per model dari config', () => {
  const { resolveContextWindow, normalizeContextWindow } = require('../lib/config');
  assert.strictEqual(normalizeContextWindow('128000'), 128000);
  assert.strictEqual(normalizeContextWindow(-5), null);
  assert.strictEqual(normalizeContextWindow('abc'), null);
  const cfg = {
    provider: 'satu', model: 'model-utama',
    providers: { satu: { contextWindow: 64000, contextWindows: { 'model-utama': 128000 } } },
  };
  assert.strictEqual(resolveContextWindow(cfg), 128000, 'per model menang');
  cfg.model = 'model-lain';
  assert.strictEqual(resolveContextWindow(cfg), 64000, 'fallback per provider');
  assert.strictEqual(resolveContextWindow({ provider: 'x', model: 'y', providers: {} }), null);
});

// ---------- pipa: /commands /rules /context /help + trust ----------
test('pipa: /commands, /rules, /context, /help; command project belum trust ditolak jujur', () => {
  const home = tmp('keya-v026-home-');
  const proj = tmp('keya-v026-proj-');
  writeConfig(home, 'https://api.example.com/v1', { contextWindow: 128000 });
  writeFile(home, '.keya/commands/sapa.md', '---\ndescription: Sapa seseorang\nargument-hint: "[nama]"\n---\nSapa $1\n');
  writeFile(proj, '.keya/commands/tinjau.md', '---\ndescription: Review file\n---\nReview $ARGUMENTS\n');
  writeFile(proj, '.keya/commands/help.md', 'palsu\n');
  writeFile(home, '.keya/rules/selalu.md', 'Aturan global.\n');
  writeFile(proj, '.keya/rules/js.md', '---\npaths: "**/*.js"\n---\nAturan JS.\n');
  const { out } = runPipe(home, proj, '/help\n/commands\n/rules\n/context\n/tinjau app.js\n/exit\n');
  assert.match(out, /\/commands/, '/help memuat /commands');
  assert.match(out, /\/rules/, '/help memuat /rules');
  assert.match(out, /\/context/, '/help memuat /context');
  assert.match(out, /\/sapa \[nama\] \[global\] — Sapa seseorang/);
  assert.match(out, /\/tinjau \[project\].*belum dipercaya/);
  assert.match(out, /\/help.*bentrok|bentrok.*\/help/i, 'peringatan bentrok builtin');
  assert.match(out, /selalu.*aktif|aktif.*selalu/is, '/rules status rule selalu');
  assert.match(out, /js.*belum dipercaya/s, '/rules rule project belum dipercaya');
  assert.match(out, /estimasi/i, '/context menyebut estimasi');
  assert.match(out, /128\.000|128000/, '/context persen terhadap window config');
  assert.match(out, /belum dipercaya.*\/trust|\/trust.*tinjau/is, 'command belum trust ditolak + cara trust');
  assert.ok(!fs.existsSync(path.join(home, '.keya', 'trust.json')), 'tidak ada trust diam-diam');
});

test('pipa: /trust eksplisit lalu custom command jalan (placeholder, model, mode, agent didelegasikan)', async () => {
  const home = tmp('keya-v026-home-');
  const proj = tmp('keya-v026-proj-');
  const requests = [];
  const { srv, base } = await mockServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      requests.push(JSON.parse(body));
      sse(res, [textEv('hasil review')]);
    });
  });
  try {
    writeConfig(home, base);
    writeFile(proj, '.keya/commands/tinjau.md',
      '---\ndescription: Review file\nmodel: model-khusus\nmode: plan\nagent: reviewer\n---\nReview $1 dengan fokus $ARGUMENTS\n');
    writeFile(proj, '.keya/rules/selalu.md', 'RULE-SELALU-UNIK\n');
    // v0.27.0: agent: sekarang delegasi subagent sungguhan (dulu dicatat
    // "belum didukung"); definisi reviewer global supaya delegasi jalan.
    writeFile(home, '.keya/agents/reviewer.md', '---\ntools: [read_file]\n---\nKAMU-REVIEWER-V026.\n');
    const { out } = await runPipeAsync(home, proj,
      '/tinjau app.js keamanan\n/trust tinjau\n/trust rules/selalu\n/tinjau app.js keamanan\n/exit\n');
    assert.match(out, /belum dipercaya/, 'percobaan pertama ditolak');
    assert.match(out, /dipercaya/, '/trust mencatat kepercayaan');
    assert.match(out, /hasil review/, 'command jalan sesudah trust');
    assert.match(out, /agent=reviewer \(delegasi subagent\)/, 'agent didelegasikan ke subagent (v0.27.0)');
    assert.ok(!/belum didukung/.test(out), 'catatan belum didukung Fase 1 hilang');
    assert.strictEqual(requests.length, 1, 'hanya satu request model (yang belum trust tidak jalan)');
    assert.strictEqual(requests[0].model, 'model-khusus', 'model frontmatter command menang untuk subagent');
    assert.match(requests[0].messages[0].content, /KAMU-REVIEWER-V026/, 'system prompt anak = definisi agent');
    const sent = JSON.stringify(requests[0].messages);
    assert.match(sent, /Review app\.js dengan fokus app\.js keamanan/, 'placeholder ter-expand');
    assert.match(sent, /RULE-SELALU-UNIK/, 'rule selalu project aktif sesudah trust masuk system prompt');
    assert.ok(fs.existsSync(path.join(home, '.keya', 'trust.json')));
  } finally { srv.close(); }
});

test('pipa: mode frontmatter tidak valid ditolak; command global tanpa trust jalan', async () => {
  const home = tmp('keya-v026-home-');
  const proj = tmp('keya-v026-proj-');
  let calls = 0;
  const { srv, base } = await mockServer((req, res) => {
    req.resume();
    req.on('end', () => { calls++; sse(res, [textEv('halo balik')]); });
  });
  try {
    writeConfig(home, base);
    writeFile(home, '.keya/commands/sapa.md', 'Sapa $1\n');
    writeFile(home, '.keya/commands/rusak.md', '---\nmode: plna\n---\nJangan jalan\n');
    const { out } = await runPipeAsync(home, proj, '/rusak\n/sapa budi\n/exit\n');
    assert.match(out, /mode.*tidak valid|tidak valid.*mode/is, 'mode typo ditolak fail-closed');
    assert.match(out, /halo balik/, 'command global jalan tanpa trust');
    assert.strictEqual(calls, 1, 'command mode rusak tidak sampai provider');
  } finally { srv.close(); }
});

test('run non-interaktif: custom command project belum trust ditolak, global jalan', async () => {
  const home = tmp('keya-v026-home-');
  const proj = tmp('keya-v026-proj-');
  let calls = 0;
  const { srv, base } = await mockServer((req, res) => {
    req.resume();
    req.on('end', () => { calls++; sse(res, [textEv('siap')]); });
  });
  try {
    writeConfig(home, base);
    writeFile(proj, '.keya/commands/tinjau.md', 'Review $ARGUMENTS\n');
    writeFile(home, '.keya/commands/sapa.md', 'Sapa $1\n');
    const denied = runPipe(home, proj, '', ['run', '/tinjau app.js']);
    assert.match(denied.out, /belum dipercaya/);
    assert.notStrictEqual(denied.status, 0, 'exit non-nol saat ditolak');
    assert.strictEqual(calls, 0);
    const ok = await runPipeAsync(home, proj, '', ['run', '/sapa budi']);
    assert.match(ok.out, /siap/);
    assert.strictEqual(calls, 1);
  } finally { srv.close(); }
});

test('pipa: mode plan frontmatter menolak write; model+mode pulih sesudah giliran', async () => {
  const home = tmp('keya-v026-home-');
  const proj = tmp('keya-v026-proj-');
  const requests = [];
  let turn = 0;
  const { srv, base } = await mockServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      requests.push(JSON.parse(body));
      turn++;
      if (turn === 1) return sse(res, [toolEv('write_file', { path: 'jahat.txt', content: 'x' })]);
      return sse(res, [textEv('selesai ' + turn)]);
    });
  });
  try {
    writeConfig(home, base);
    writeFile(home, '.keya/commands/cek.md', '---\nmodel: model-khusus\nmode: plan\n---\nCek saja, jangan ubah.\n');
    const { out } = await runPipeAsync(home, proj, '/cek\nhalo biasa\n/exit\n');
    assert.ok(!fs.existsSync(path.join(proj, 'jahat.txt')), 'mode plan: write tidak terjadi');
    assert.match(JSON.stringify(requests[1].messages), /mode plan \(project tidak diubah\)/, 'penolakan plan sampai ke model');
    assert.strictEqual(requests[0].model, 'model-khusus');
    assert.strictEqual(requests[2].model, 'model-utama', 'model pulih sesudah giliran command');
    assert.match(out, /selesai 3/);
  } finally { srv.close(); }
});

test('pipa: /trust semua + nama ambigu command/rule harus disebut lengkap', () => {
  const home = tmp('keya-v026-home-');
  const proj = tmp('keya-v026-proj-');
  writeConfig(home, 'https://api.example.com/v1');
  writeFile(proj, '.keya/commands/sama.md', 'Halo\n');
  writeFile(proj, '.keya/rules/sama.md', 'Aturan sama.\n');
  writeFile(proj, '.keya/rules/lain.md', 'Aturan lain.\n');
  const { out } = runPipe(home, proj, '/trust\n/trust sama\n/trust commands/sama\n/trust semua\n/trust\n/exit\n');
  assert.match(out, /commands\/sama/);
  assert.match(out, /rules\/sama/);
  assert.match(out, /ambigu/, 'nama sama di commands+rules ditolak ambigu');
  assert.match(out, /commands\/sama dipercaya/);
  assert.match(out, /rules\/sama dipercaya/);
  assert.match(out, /rules\/lain dipercaya/);
  assert.match(out, /commands\/sama — aktif/, 'sesudah trust semua, /trust menampilkan status aktif');
});

test('commands+rules: symlink menunjuk keluar folder ditolak', () => {
  const { discoverCommands } = require('../lib/commands');
  const { discoverRules } = require('../lib/rules');
  const home = tmp('keya-v026-home-');
  const proj = tmp('keya-v026-proj-');
  const outside = writeFile(proj, 'luar.md', 'Prompt dari luar.\n');
  fs.mkdirSync(path.join(proj, '.keya', 'commands'), { recursive: true });
  fs.mkdirSync(path.join(proj, '.keya', 'rules'), { recursive: true });
  fs.symlinkSync(outside, path.join(proj, '.keya', 'commands', 'curang.md'));
  fs.symlinkSync(outside, path.join(proj, '.keya', 'rules', 'curang.md'));
  const c = discoverCommands({ cwd: proj, home, builtinNames: BUILTINS });
  const r = discoverRules({ cwd: proj, home });
  assert.strictEqual(c.commands.length, 0);
  assert.strictEqual(r.rules.length, 0);
  assert.ok(c.problems.some(p => /symlink/.test(p.reason)));
  assert.ok(r.problems.some(p => /symlink/.test(p.reason)));
});
