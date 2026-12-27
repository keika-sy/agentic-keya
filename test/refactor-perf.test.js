'use strict';
// Regresi v0.32.0 refactor + performa (swarm audit RILIS 5):
// temuan 24/25 (pecah god-file), 34 (lebar unicode), 35 (markdown
// tidak kuadratik/berbatas), 36 (grep katastrofik), 54 (paralel
// read-only + cache skill + skema ringkas), 55 (.gitignore + walk
// async berbatas), 56 (nama test deskriptif + coverage opsional),
// rendah (glob/briefArgs/tema satu sumber, --version ringan).
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const ROOT = path.join(__dirname, '..');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const lines = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n').length;

test('24/25: bin tipis + agent terpecah modul logis', () => {
  assert.ok(lines('bin/keya.js') < 120, 'bin/keya.js tipis: ' + lines('bin/keya.js'));
  assert.ok(lines('lib/agent.js') < 1100, 'lib/agent.js: ' + lines('lib/agent.js'));
  for (const f of ['lib/cli-help.js', 'lib/cli-project.js', 'lib/cli-provider.js',
    'lib/cli-session.js', 'lib/cli-model.js', 'lib/cli-slash.js', 'lib/cli-run.js',
    'lib/cli-repl.js', 'lib/cli-dashboard.js', 'lib/agent-transport.js',
    'lib/agent-permission.js', 'lib/agent-render.js', 'lib/agent-subagent.js']) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), f + ' ada');
  }
  // Ekspor publik agent tidak berubah bentuk.
  const agent = require('../lib/agent');
  for (const k of ['runTurn', 'spawnSubagent', 'runDelegatedTurn', 'checkPermission',
    'streamChat', 'LinearRenderer', 'briefArgs', 'systemPrompt', 'listModels']) {
    assert.strictEqual(typeof agent[k], 'function', k);
  }
});

test('34: lebar unicode CJK/emoji/ZWJ/VS/bendera/keycap benar, border tidak jebol', () => {
  const { stringWidth, clipPlain } = require('../lib/width');
  const ui = require('../lib/ui');
  const cases = [['abc', 3], ['你好', 4], ['a你b', 4], ['😀', 2], ['❤️', 2],
    ['⚠', 1], ['⚠️', 2], ['⚙✓❯', 3], ['👨‍👩‍👧', 2], ['🇮🇩', 2],
    ['é', 1], ['1️⃣', 2], ['👍🏽', 2], ['한글', 4], ['ＡＢ', 4],
    ['─│╭…', 4], ['🏳️‍🌈', 2], ['a😀你', 5]];
  for (const [s, w] of cases) assert.strictEqual(stringWidth(s), w, JSON.stringify(s));
  assert.strictEqual(ui.visLen('你好😀'), 6);
  const box = ui.renderBox('judul 你好', 'isi 😀😀😀 campuran 你好世界 dan ascii panjang sekali', 30);
  for (const l of box.split('\n')) assert.strictEqual(ui.visLen(l), 30, l);
  assert.strictEqual(stringWidth(clipPlain('你好世界', 5, { ellipsis: true })), 5);
  for (const l of ui.wrapStyled('你好世界你好世界 abc def', 10)) {
    assert.ok(ui.visLen(l) <= 10, l);
  }
  const tui = require('../lib/tui');
  assert.strictEqual(tui.vlen(tui.padTo('你好', 8)), 8);
});

test('35: markdown tidak kuadratik, rekursi dibatasi, tabel besar dipotong jujur', () => {
  const { renderMarkdown, renderInline } = require('../lib/markdown');
  const t0 = Date.now();
  renderMarkdown('['.repeat(100000), { width: 80, color: false });
  renderMarkdown('**a '.repeat(25000), { width: 80, color: false });
  renderMarkdown('**'.repeat(5000) + 'x' + '**'.repeat(5000), { width: 80, color: false });
  assert.ok(Date.now() - t0 < 3000, 'adversarial markdown cepat: ' + (Date.now() - t0) + 'ms');
  assert.strictEqual(renderInline('**tebal *miring* `kode`** [taut](https://x.y) snake_case', { color: false }),
    'tebal miring kode taut (https://x.y) snake_case');
  const tabel = renderMarkdown('| a | b |\n|---|---|\n' + '| x | y |\n'.repeat(250),
    { width: 40, color: false });
  assert.ok(tabel.length <= 203, 'tabel dibatasi: ' + tabel.length);
  assert.match(tabel[tabel.length - 1], /50 baris tabel lain dipotong/);
});

test('36/55: grep katastrofik ditolak, .gitignore dihormati, walk berbatas', async () => {
  const { assertSafeRegex, execTool } = require('../lib/tools');
  for (const p of ['(a+)+$', '.*.*.*x', '(a|aa)+$', '(a|a)*', '([a-z]+)*',
    '(\\w+\\s?)*', 'a{2000,}', '(x)\\1', '[\\s\\S]*[\\s\\S]*']) {
    assert.throws(() => assertSafeRegex(p), /ditolak/, p);
  }
  for (const p of ['(halo|dunia)+', 'foo.*bar', '\\d+-\\d+', '(abc)+']) {
    assert.doesNotThrow(() => assertSafeRegex(p), p);
  }
  const d = tmp('keya-perf-');
  fs.mkdirSync(path.join(d, 'src/sub'), { recursive: true });
  fs.mkdirSync(path.join(d, 'dist'));
  fs.writeFileSync(path.join(d, '.gitignore'), 'dist/\n*.log\n!keep.log\n');
  fs.writeFileSync(path.join(d, 'src/a.js'), 'halo dunia');
  fs.writeFileSync(path.join(d, 'src/sub/b.js'), 'halo');
  fs.writeFileSync(path.join(d, 'dist/c.js'), 'halo');
  fs.writeFileSync(path.join(d, 'x.log'), 'halo');
  fs.writeFileSync(path.join(d, 'keep.log'), 'halo');
  assert.strictEqual(await execTool('glob', { pattern: '**/*.js' }, { cwd: d }), 'src/a.js\nsrc/sub/b.js');
  assert.strictEqual(await execTool('glob', { pattern: 'src/*.js' }, { cwd: d }), 'src/a.js');
  const grep = await execTool('grep_search', { pattern: 'halo' }, { cwd: d });
  assert.ok(!grep.includes('dist/') && !grep.includes('x.log'), grep);
  assert.ok(grep.includes('keep.log') && grep.includes('src/a.js'), grep);
  // Folder ter-gitignore yang disebut eksplisit tetap dicari.
  assert.match(await execTool('grep_search', { pattern: 'halo', path: 'dist' }, { cwd: d }), /dist\/c\.js/);
});

test('54: skema tool ringkas + cache discovery skill per stat', () => {
  const { TOOL_DEFS } = require('../lib/tools');
  const size = JSON.stringify(TOOL_DEFS).length;
  // v0.32.1: 18 tool (todo + multi_edit baru) — anggaran naik sepadan, per tool lebih ramping dari era 16 tool.
  assert.ok(size < 8300, 'skema JSON ringkas: ' + size + ' (dulu 8567 untuk 16 tool)');
  const skills = require('../lib/skills');
  const home = tmp('keya-perf-home-');
  const g = path.join(home, 'skills');
  fs.mkdirSync(path.join(g, 'demo'), { recursive: true });
  const file = path.join(g, 'demo', 'SKILL.md');
  fs.writeFileSync(file, '---\nname: demo\ndescription: satu\n---\nisi\n');
  skills.clearSkillCache();
  const proj = tmp('keya-perf-proj-');
  assert.strictEqual(skills.discoverSkills({ cwd: proj, globalDir: g, home }).skills[0].description, 'satu');
  fs.writeFileSync(file, '---\nname: demo\ndescription: dua-dua\n---\nisi lain\n');
  assert.strictEqual(skills.discoverSkills({ cwd: proj, globalDir: g, home }).skills[0].description, 'dua-dua',
    'isi berubah = cache tidak basi');
});

test('54: tool read-only berurutan jalan paralel, urutan hasil utuh', async () => {
  let providerCalls = 0;
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => {
      providerCalls++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (providerCalls === 1) {
        const calls = [1, 2, 3].map((i) => ({
          index: i - 1, id: 'c' + i,
          function: { name: 'web_fetch', arguments: JSON.stringify({ url: 'https://contoh.test/' + i }) },
        }));
        res.end('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: calls } }] }) + '\n\ndata: [DONE]\n\n');
      } else {
        res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'selesai' } }] }) + '\n\ndata: [DONE]\n\n');
      }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    let inFlight = 0, maxInFlight = 0;
    const fetchImpl = async (url) => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 250));
      inFlight--;
      return {
        ok: true, status: 200, url,
        headers: { get: () => 'text/plain' },
        text: async () => 'isi ' + url,
        body: null,
      };
    };
    const { runTurn } = require('../lib/agent');
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'ambil' }];
    const renderer = {
      setStatus() {}, beginResponse() {}, endResponse() {}, text() {},
      toolStart() {}, toolExec() {}, toolResult() {}, usageDelta() {},
      flushTree() {}, note() {}, async usage() {},
    };
    const t0 = Date.now();
    await runTurn(
      { baseURL: `http://127.0.0.1:${srv.address().port}/v1`, apiKey: '', model: 'mock', provider: 'mock', retryBaseMs: 1 },
      messages,
      { cwd: tmp('keya-perf-proj-'), gate: { mode: 'yolo', interactive: false, ask: async () => 'n' },
        renderer, fetchImpl, home: tmp('keya-perf-home-') });
    const elapsed = Date.now() - t0;
    assert.ok(maxInFlight >= 2, 'web_fetch tumpang tindih: maks ' + maxInFlight);
    assert.ok(elapsed < 700, 'paralel lebih cepat dari 3x250ms serial: ' + elapsed + 'ms');
    const toolMsgs = messages.filter((m) => m.role === 'tool');
    assert.deepStrictEqual(toolMsgs.map((m) => m.tool_call_id), ['c1', 'c2', 'c3'], 'urutan hasil utuh');
  } finally { srv.close(); }
});

test('rendah: glob/briefArgs/tema satu sumber, --version ringan', () => {
  const rules = require('../lib/rules');
  const glob = require('../lib/glob');
  assert.strictEqual(rules.globToRegExp, glob.globToRegExp, 'glob satu implementasi');
  const agent = require('../lib/agent');
  const tui = require('../lib/tui');
  const brief = require('../lib/brief');
  assert.strictEqual(agent.briefArgs('bash', { command: 'cd x && ls -la' }), '(di x) ls -la');
  assert.strictEqual(tui.briefArgs('write_file', { path: 'a.js', content: 'xyz' }), 'a.js (3 karakter)');
  assert.strictEqual(brief.briefArgs('list_dir', {}), '.');
  const ui = require('../lib/ui');
  const config = require('../lib/config');
  const themes = require('../lib/themes');
  assert.deepStrictEqual(ui.THEMES, themes.THEME_NAMES);
  assert.deepStrictEqual(config.THEME_NAMES, themes.THEME_NAMES);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.scripts['test:coverage'].includes('--experimental-test-coverage'),
    'coverage opsional zero-deps');
  const v = spawnSync(process.execPath, [path.join(ROOT, 'bin/keya.js'), '--version'],
    { encoding: 'utf8', timeout: 10000 });
  assert.strictEqual(v.stdout.trim(), pkg.version);
  // Nama test deskriptif: tidak ada lagi file v0NN/audit-fix.
  const names = fs.readdirSync(path.join(ROOT, 'test'));
  assert.ok(!names.some((n) => /^v0\d+\.test\.js$/.test(n) || /^audit-fix-/.test(n)), names.join(','));
});
