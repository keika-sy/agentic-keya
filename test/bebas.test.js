'use strict';
// Mode bebas/kompatibilitas provider (v0.46.0): provider berprompt
// bawaan dibiarkan bekerja — system Keya satu baris netral, tanpa
// injeksi instruksi/skill/rules/todo/ringkasan/pengingat, hanya tool
// inti. Mode normal tidak berubah.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const BIN = path.join(__dirname, '..', 'bin', 'keya.js');
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const outSink = () => ({ write: () => {}, isTTY: false, columns: 80 });
const gateYolo = () => ({ mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' });

function writeFile(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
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
const cfgFor = (base, extra = {}) => ({
  provider: 'satu', baseURL: base, apiKey: 'kunci-uji', model: 'model-utama',
  providers: { satu: { baseURL: base, apiKey: 'kunci-uji', model: 'model-utama' } },
  providerConfigured: true, ...extra,
});

test('bebas: system satu baris netral, tool inti saja; normal utuh', () => {
  const { systemPrompt } = require('../lib/agent');
  const { BEBAS_SYSTEM, BEBAS_TOOLS } = require('../lib/bebas');
  const { toolDefsFor } = require('../lib/tools');
  const proj = tmp('keya-bebas-proj-');
  writeFile(proj, 'AGENTS.md', 'INSTRUKSI-PROJECT-RAHASIA');
  assert.strictEqual(systemPrompt(proj, null, { bebas: true }), BEBAS_SYSTEM);
  const normal = systemPrompt(proj, null, {});
  assert.match(normal, /Kamu Agentic Keya/);
  assert.ok(normal.length > BEBAS_SYSTEM.length * 5, 'normal jauh lebih panjang');
  const bebasTools = toolDefsFor({ bebas: true }).map(t => t.function.name);
  assert.deepStrictEqual(bebasTools, BEBAS_TOOLS);
  const normalTools = toolDefsFor({}).map(t => t.function.name);
  for (const n of ['todo', 'spawn_agent', 'ask_user', 'load_skill', 'web_search']) {
    assert.ok(normalTools.includes(n), `normal tetap punya ${n}`);
    assert.ok(!bebasTools.includes(n), `bebas tanpa ${n}`);
  }
});

test('bebas: buildSystemPrompt nol injeksi walau project penuh konteks', () => {
  const { buildSystemPrompt } = require('../lib/cli-project');
  const { BEBAS_SYSTEM } = require('../lib/bebas');
  const proj = tmp('keya-bebas-proj-');
  writeFile(proj, 'AGENTS.md', 'INSTRUKSI-PROJECT-RAHASIA');
  writeFile(proj, '.keya/rules/selalu.md', '---\nname: selalu\n---\nRULE-RAHASIA');
  writeFile(proj, '.keya/skills/contoh/SKILL.md', '---\nname: contoh\ndescription: SKILL-RAHASIA\n---\nisi skill');
  const ctx = {};
  const bebas = buildSystemPrompt(proj, { bebas: true, webSearch: true }, ctx);
  assert.strictEqual(bebas, BEBAS_SYSTEM);
  assert.strictEqual(ctx.systemParts.bebas, true);
  assert.ok(ctx.systemParts.normalChars > bebas.length, 'ukuran normal dihitung untuk /context');
  const normal = buildSystemPrompt(proj, { webSearch: true }, {});
  assert.match(normal, /Kamu Agentic Keya/);
});

test('bebas: payload mock — satu system netral, tanpa pengingat swarm, tool result bersih', async () => {
  const { runTurn } = require('../lib/agent');
  const { BEBAS_SYSTEM, BEBAS_TOOLS } = require('../lib/bebas');
  const proj = tmp('keya-bebas-proj-');
  const home = tmp('keya-bebas-home-');
  writeFile(proj, 'a.txt', 'isi a');
  writeFile(proj, '.keya/rules/a.md', '---\nname: a\npaths: ["a.txt"]\n---\nRULE-RAHASIA');
  const bodies = [];
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    bodies.push(body);
    const hasTool = (body.messages || []).some(m => m.role === 'tool');
    if (!hasTool) {
      return sse(res, [{ choices: [{ delta: { tool_calls: [{
        index: 0, id: 'call_1',
        function: { name: 'read_file', arguments: JSON.stringify({ path: 'a.txt' }) },
      }] } }] }, textEv('')]);
    }
    return sse(res, [textEv('selesai')]);
  }));
  try {
    const messages = [
      { role: 'system', content: BEBAS_SYSTEM },
      { role: 'user', content: '1. baca a.txt\n2. laporkan\n3. selesai' },
    ];
    await runTurn(cfgFor(base, { bebas: true, swarm: { enabled: true, maxAgents: 5 } }), messages, {
      cwd: proj, home, gate: gateYolo(), out: outSink(),
    });
    assert.strictEqual(bodies.length, 2);
    for (const body of bodies) {
      const systems = body.messages.filter(m => m.role === 'system');
      assert.strictEqual(systems.length, 1, 'tepat satu pesan system');
      assert.strictEqual(systems[0].content, BEBAS_SYSTEM);
      assert.deepStrictEqual(body.tools.map(t => t.function.name), BEBAS_TOOLS);
      assert.doesNotMatch(JSON.stringify(body.messages), /MODE SWARM|RULE-RAHASIA|Agentic Keya/);
    }
    const toolMsg = bodies[1].messages.find(m => m.role === 'tool');
    assert.match(toolMsg.content, /isi a/);
  } finally { srv.close(); }
});

test('bebas: /bebas tersimpan per provider, header berpenanda, /context membandingkan', () => {
  const home = tmp('keya-bebas-home-');
  const proj = tmp('keya-bebas-proj-');
  writeFile(proj, 'AGENTS.md', 'instruksi project yang cukup panjang '.repeat(20));
  writeFile(home, '.keya/config.json', JSON.stringify({
    activeProvider: 'satu',
    providers: {
      satu: { baseURL: 'https://api.example.com/v1', apiKey: 'kunci-uji', model: 'model-utama' },
      dua: { baseURL: 'https://api.example.com/v1', apiKey: 'kunci-uji', model: 'model-lain' },
    },
  }, null, 2));
  const run = (input) => {
    const r = spawnSync('node', [BIN], {
      cwd: proj, input, encoding: 'utf8', timeout: 30000,
      env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm', KEYA_BEBAS: '', KEYA_MODEL: '', KEYA_PROVIDER: '' },
    });
    return stripAnsi(r.stdout + r.stderr);
  };
  const out = run('/bebas on\n/bebas\n/context\n/exit\n');
  assert.match(out, /\[bebas\] aktif untuk provider satu/);
  assert.match(out, /bebas/, 'penanda header/status tampil');
  assert.match(out, /Mode bebas aktif: system prompt Keya satu baris netral/);
  assert.match(out, /Bandingkan mode normal: system \+ injeksi ~[\d.]+ tokens/);
  const store = JSON.parse(fs.readFileSync(path.join(home, '.keya/config.json'), 'utf8'));
  assert.strictEqual(store.providers.satu.bebas, true, 'tersimpan di provider aktif');
  assert.strictEqual(store.providers.dua.bebas, undefined, 'provider lain tidak ikut');
  const out2 = run('/bebas\n/bebas off\n/exit\n');
  assert.match(out2, /\[bebas\] aktif untuk provider satu/, 'start berikut tetap bebas dari config');
  assert.match(out2, /\[bebas\] mati untuk provider satu/);
  const store2 = JSON.parse(fs.readFileSync(path.join(home, '.keya/config.json'), 'utf8'));
  assert.strictEqual(store2.providers.satu.bebas, undefined, 'off menghapus penanda');
});
