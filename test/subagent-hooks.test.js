'use strict';
// Perilaku trust lama kini mode ketat (bawaan v0.29.11 percaya).
process.env.KEYA_TRUST_PROJECT = '0';
// Test v0.27.0 — Fase 2: subagent (.keya/agents + tool spawn_agent,
// delegasi frontmatter agent: custom command) dan hooks
// (.keya/hooks.json: SessionStart/PreToolUse/PostToolUse/Stop).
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

function writeFile(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}
function writeConfig(home, baseURL, extra = {}) {
  writeFile(home, '.keya/config.json', JSON.stringify({
    activeProvider: 'satu',
    providers: {
      satu: { baseURL, apiKey: 'kunci-uji', model: 'model-utama' },
      dua: { baseURL, apiKey: 'kunci-dua', model: 'model-dua' },
    },
    ...extra,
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
const textEv = (t, usage) => ({ choices: [{ delta: { content: t } }], ...(usage ? { usage } : {}) });
const toolEv = (name, args, id = 'call_1') => ({
  choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }],
});
const usageEv = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
const outSink = () => ({ write: () => {}, isTTY: false, columns: 80 });
const gateYolo = () => ({ mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' });
function bodyOf(req, cb) {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => cb(body ? JSON.parse(body) : {}));
}

// ---------- definisi agent ----------
test('agents: parsing frontmatter, project belum dipercaya tidak menimpa global, tools list, trust, format', () => {
  const { discoverAgents, findAgent, formatAgents } = require('../lib/agents');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  writeFile(home, '.keya/agents/reviewer.md',
    '---\ndescription: Review global\nmodel: model-global\ntools: read_file, grep_search\n---\nKamu reviewer global.\n');
  writeFile(proj, '.keya/agents/reviewer.md',
    '---\ndescription: Review project\nprovider: dua\ntools: [read_file, bash]\n---\nKamu reviewer project. Periksa dengan teliti.\n');
  writeFile(home, '.keya/agents/berkas-lain.md',
    '---\nname: penulis\ndescription: Menulis docs\n---\nKamu penulis.\n');
  writeFile(home, '.keya/agents/tanpa-tools.md', 'Kamu agent bebas.\n');
  const r = discoverAgents({ cwd: proj, home });
  const rev = findAgent(r, 'REVIEWER');
  assert.ok(rev, 'reviewer ditemukan (case-insensitive)');
  // v0.32.1: versi project yang belum dipercaya TIDAK menimpa global
  // (mode ketat di test ini) — global tetap yang dipakai findAgent,
  // versi project tetap terdaftar untuk di-/trust.
  assert.strictEqual(rev.source, 'global', 'global tetap aktif selama project belum dipercaya');
  assert.strictEqual(rev.description, 'Review global');
  const revProject = r.agents.find(a => a.name === 'reviewer' && a.source === 'project');
  assert.ok(revProject, 'versi project tetap terdaftar');
  assert.strictEqual(revProject.provider, 'dua');
  assert.deepStrictEqual(revProject.tools, ['read_file', 'bash']);
  assert.match(revProject.body, /reviewer project/);
  assert.strictEqual(revProject.trusted, false, 'agent project belum dipercaya');
  const penulis = findAgent(r, 'penulis');
  assert.ok(penulis && penulis.source === 'global' && penulis.trusted, 'name frontmatter + global tanpa trust');
  assert.strictEqual(findAgent(r, 'tanpa-tools').tools, null, 'tanpa tools = null (default aman)');
  assert.ok(r.overridden.some(o => o.name === 'reviewer' && o.source === 'project'));
  const txt = formatAgents(r);
  assert.match(txt, /reviewer \[project\]/);
  assert.match(txt, /belum dipercaya.*\/trust agents\/reviewer/s);
  assert.match(txt, /penulis \[global\]/);
  assert.match(formatAgents({ agents: [], problems: [] }), /belum ada agent/);
});

// ---------- hooks: parsing + matcher + sanitasi ----------
test('hooks: parsing, timeout clamp, JSON rusak, event asing, matcher, sanitasi args', () => {
  const { discoverHooks, matcherMatch, sanitizeArgs, formatHooks } = require('../lib/hooks');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  writeFile(home, '.keya/hooks.json', JSON.stringify({
    hooks: {
      SessionStart: [{ command: 'echo mulai' }],
      PreToolUse: [{ matcher: 'write_*', command: 'cek.sh', timeout: 999 }],
      PostToolUse: [{ matcher: '^bash$', command: 'catat.sh', timeout: 0 }],
      EventAneh: [{ command: 'echo x' }],
      Stop: [{ command: '' }, { command: 'echo selesai', timeout: 5 }],
    },
  }));
  writeFile(proj, '.keya/hooks.json', '{rusak');
  const r = discoverHooks({ cwd: proj, home });
  const byEvent = (e) => r.hooks.filter(h => h.event === e);
  assert.strictEqual(byEvent('SessionStart').length, 1);
  assert.strictEqual(byEvent('SessionStart')[0].timeout, 10, 'timeout default 10');
  assert.strictEqual(byEvent('SessionStart')[0].trusted, true, 'global tanpa trust');
  assert.strictEqual(byEvent('PreToolUse')[0].timeout, 60, 'timeout maks 60');
  assert.strictEqual(byEvent('PostToolUse')[0].timeout, 1, 'timeout min 1');
  assert.strictEqual(byEvent('Stop').length, 1, 'command kosong dilewati');
  assert.ok(r.problems.some(p => /EventAneh|tidak dikenal/.test(p.reason)), 'event asing dilaporkan');
  assert.ok(r.problems.some(p => p.source === 'project' && /JSON|rusak|valid/i.test(p.reason)), 'hooks.json project rusak dilaporkan, tidak crash');
  assert.strictEqual(matcherMatch(null, 'bash'), true);
  assert.strictEqual(matcherMatch('*', 'bash'), true);
  assert.strictEqual(matcherMatch('write_*', 'write_file'), true);
  assert.strictEqual(matcherMatch('write_*', 'read_file'), false);
  assert.strictEqual(matcherMatch('^bash$', 'bash'), true);
  assert.strictEqual(matcherMatch('^(write|edit)_file$', 'edit_file'), true);
  const clean = sanitizeArgs({ path: 'a.js', apiKey: 'rahasia-123', content: 'x'.repeat(500), nested: { token: 'abc', ok: 1 } });
  assert.ok(!JSON.stringify(clean).includes('rahasia-123'), 'apiKey tidak bocor ke hook');
  assert.ok(!JSON.stringify(clean).includes('"abc"'), 'token bersarang disembunyikan');
  assert.ok(clean.content.length < 300, 'nilai besar dipotong');
  assert.match(formatHooks(r), /PreToolUse/);
  assert.match(formatHooks({ hooks: [], files: [], problems: [] }), /belum ada hook/);
});

test('hooks: runHooks blokir exit nonzero + JSON decision, matcher, timeout bukan blokir, payload stdin', async () => {
  const { discoverHooks, runHooks } = require('../lib/hooks');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  const payloadFile = path.join(proj, 'payload.json');
  writeFile(home, '.keya/hooks.json', JSON.stringify({
    hooks: {
      PreToolUse: [
        { matcher: 'write_file', command: `cat > ${payloadFile}; echo "alasan dari hook" >&2; exit 2` },
        { matcher: 'edit_file', command: `cat >/dev/null; echo '{"decision":"block","reason":"edit dilarang hook"}'` },
        { matcher: 'bash', command: 'sleep 2', timeout: 1 },
      ],
    },
  }));
  const r = discoverHooks({ cwd: proj, home });
  const blocked1 = await runHooks(r, 'PreToolUse',
    { tool: 'write_file', args: { path: 'a.js', apiKey: 'jangan-bocor' }, cwd: proj, session_id: 'sesi-uji' },
    { cwd: proj });
  assert.ok(blocked1.blocked, 'exit nonzero PreToolUse = blokir');
  assert.match(blocked1.blocked.reason, /alasan dari hook/);
  const payload = JSON.parse(fs.readFileSync(payloadFile, 'utf8'));
  assert.strictEqual(payload.event, 'PreToolUse');
  assert.strictEqual(payload.tool, 'write_file');
  assert.strictEqual(payload.cwd, proj);
  assert.strictEqual(payload.session_id, 'sesi-uji');
  assert.ok(!JSON.stringify(payload).includes('jangan-bocor'), 'payload tanpa rahasia');
  const blocked2 = await runHooks(r, 'PreToolUse',
    { tool: 'edit_file', args: { path: 'a.js' }, cwd: proj, session_id: 'sesi-uji' }, { cwd: proj });
  assert.ok(blocked2.blocked && /edit dilarang hook/.test(blocked2.blocked.reason), 'JSON decision block');
  const noMatch = await runHooks(r, 'PreToolUse',
    { tool: 'read_file', args: { path: 'a.js' }, cwd: proj, session_id: 'sesi-uji' }, { cwd: proj });
  assert.strictEqual(noMatch.blocked, null, 'matcher tidak cocok = tidak jalan');
  assert.strictEqual(noMatch.results.length, 0);
  const timed = await runHooks(r, 'PreToolUse',
    { tool: 'bash', args: { command: 'ls' }, cwd: proj, session_id: 'sesi-uji' }, { cwd: proj });
  assert.strictEqual(timed.blocked, null, 'timeout bukan blokir eksplisit');
  assert.strictEqual(timed.results[0].status, 'timeout');
});

// ---------- spawn_agent lewat runTurn ----------
test('spawn_agent: konteks bersih, allowlist tool anak, laporan akhir + ringkasan, cost label subagent', async () => {
  const { runTurn } = require('../lib/agent');
  const cost = require('../lib/cost');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  writeFile(proj, 'app.js', 'console.log("halo");\n');
  writeFile(home, '.keya/agents/reviewer.md',
    '---\ndescription: Review kode\nmodel: model-agent\ntools: [read_file]\n---\nKAMU-REVIEWER-UNIK. Periksa file dan laporkan.\n');
  const requests = [];
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    requests.push(body);
    const sys = body.messages[0].content;
    const last = body.messages[body.messages.length - 1];
    if (sys.includes('KAMU-REVIEWER-UNIK')) {
      if (last.role === 'tool') return sse(res, [textEv('LAPORAN-REVIEW: app.js aman.', usageEv)]);
      return sse(res, [toolEv('read_file', { path: 'app.js' }, 'c-anak')]);
    }
    if (last.role === 'tool') return sse(res, [textEv('Induk selesai.', usageEv)]);
    return sse(res, [toolEv('spawn_agent', { agent: 'reviewer', task: 'Review app.js' }, 'c-induk')]);
  }));
  try {
    const stats = cost.newCostStats();
    const messages = [
      { role: 'system', content: 'system induk' },
      { role: 'user', content: 'minta reviewer cek app.js' },
    ];
    await runTurn(
      { baseURL: base, apiKey: '', model: 'model-utama', provider: 'satu', providers: { satu: { baseURL: base, model: 'model-utama' } } },
      messages,
      { cwd: proj, home, gate: gateYolo(), out: outSink(), sessionStats: stats, sessionId: 'sesi-1' });
    assert.strictEqual(requests.length, 4, 'induk 2 request + anak 2 request');
    const childReq = requests[1];
    assert.strictEqual(childReq.model, 'model-agent', 'model definisi agent dipakai');
    assert.match(childReq.messages[0].content, /KAMU-REVIEWER-UNIK/, 'system prompt anak = isi definisi');
    assert.strictEqual(childReq.messages.length, 2, 'konteks anak bersih (system + tugas)');
    assert.match(childReq.messages[1].content, /Review app\.js/);
    const childTools = childReq.tools.map(t => t.function.name);
    assert.deepStrictEqual(childTools, ['read_file'], 'allowlist definisi saja, spawn_agent dicabut');
    const parentTools = requests[0].tools.map(t => t.function.name);
    assert.ok(parentTools.includes('spawn_agent'), 'induk punya spawn_agent');
    const toolMsg = messages.find(m => m.role === 'tool');
    assert.match(toolMsg.content, /LAPORAN-REVIEW/, 'laporan akhir anak balik ke induk');
    assert.match(toolMsg.content, /subagent.*reviewer/i);
    assert.match(toolMsg.content, /langkah/);
    assert.match(toolMsg.content, /token/);
    assert.ok(!messages.some(m => m.role === 'tool' && /console\.log/.test(m.content)),
      'hasil tool anak tidak masuk riwayat induk');
    const rows = Object.values(stats.byKey);
    const sub = rows.find(r => /subagent/.test(r.label || ''));
    assert.ok(sub, 'cost anak berlabel subagent: ' + JSON.stringify(rows));
    assert.strictEqual(sub.model, 'model-agent');
    assert.ok(sub.total >= 120, 'token anak tercatat');
    assert.match(cost.formatCost(stats), /subagent/);
  } finally { srv.close(); }
});

test('spawn_agent: kedalaman maks 1 — anak tidak bisa spawn lagi', async () => {
  const { runTurn } = require('../lib/agent');
  const { toolDefsFor } = require('../lib/tools');
  assert.ok(!toolDefsFor({}, { depth: 1 }).some(t => t.function.name === 'spawn_agent'),
    'toolDefsFor anak tanpa spawn_agent');
  assert.deepStrictEqual(
    toolDefsFor({}, { allowlist: ['read_file', 'spawn_agent'], depth: 1 }).map(t => t.function.name),
    ['read_file'], 'allowlist pun tidak bisa mengembalikan spawn_agent ke anak');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  writeFile(home, '.keya/agents/anak.md', '---\ntools: [read_file, spawn_agent]\n---\nKAMU-ANAK-UNIK.\n');
  const requests = [];
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    requests.push(body);
    const sys = body.messages[0].content;
    const last = body.messages[body.messages.length - 1];
    if (sys.includes('KAMU-ANAK-UNIK')) {
      if (last.role === 'tool') return sse(res, [textEv('Anak ditolak spawn: ' + last.content.slice(0, 80))]);
      return sse(res, [toolEv('spawn_agent', { task: 'cucu' }, 'c-cucu')]);
    }
    if (last.role === 'tool') return sse(res, [textEv('Induk beres.')]);
    return sse(res, [toolEv('spawn_agent', { agent: 'anak', task: 'coba spawn' }, 'c1')]);
  }));
  try {
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'gas' }];
    await runTurn({ baseURL: base, apiKey: '', model: 'm', provider: 'satu' }, messages,
      { cwd: proj, home, gate: gateYolo(), out: outSink() });
    const childReq = requests[1];
    assert.ok(!childReq.tools.some(t => t.function.name === 'spawn_agent'));
    const toolMsg = messages.find(m => m.role === 'tool');
    assert.match(toolMsg.content, /tidak tersedia|kedalaman|spawn_agent/, 'penolakan spawn cucu sampai ke laporan');
    assert.strictEqual(requests.length, 4, 'tidak ada request cucu');
  } finally { srv.close(); }
});

test('spawn_agent tanpa definisi: tool default aman; write anak ditolak allowlist', async () => {
  const { runTurn } = require('../lib/agent');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  const requests = [];
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    requests.push(body);
    const last = body.messages[body.messages.length - 1];
    const isChild = body.messages[1] && /TUGAS-ANAK/.test(body.messages[1].content || '');
    if (isChild) {
      if (last.role === 'tool') return sse(res, [textEv('Anak selesai: ' + last.content.slice(0, 60))]);
      return sse(res, [toolEv('write_file', { path: 'jahat.txt', content: 'x' }, 'c-w')]);
    }
    if (last.role === 'tool') return sse(res, [textEv('Induk beres.')]);
    return sse(res, [toolEv('spawn_agent', { task: 'TUGAS-ANAK kerjakan' }, 'c1')]);
  }));
  try {
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'gas' }];
    await runTurn({ baseURL: base, apiKey: '', model: 'm', provider: 'satu' }, messages,
      { cwd: proj, home, gate: gateYolo(), out: outSink() });
    const childTools = requests[1].tools.map(t => t.function.name);
    for (const banned of ['write_file', 'edit_file', 'bash', 'install_skill', 'spawn_agent']) {
      assert.ok(!childTools.includes(banned), `default aman tanpa ${banned}`);
    }
    assert.ok(childTools.includes('read_file'));
    assert.ok(!fs.existsSync(path.join(proj, 'jahat.txt')), 'write anak tidak terjadi');
    assert.match(messages.find(m => m.role === 'tool').content, /tidak tersedia|allowlist|ditolak/i);
  } finally { srv.close(); }
});

test('spawn_agent: mode plan induk diwarisi anak (write ditolak PLAN)', async () => {
  const { runTurn } = require('../lib/agent');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  writeFile(home, '.keya/agents/penulis.md', '---\ntools: [write_file]\n---\nKAMU-PENULIS-UNIK.\n');
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    const sys = body.messages[0].content;
    const last = body.messages[body.messages.length - 1];
    if (sys.includes('KAMU-PENULIS-UNIK')) {
      if (last.role === 'tool') return sse(res, [textEv('Hasil anak: ' + last.content)]);
      return sse(res, [toolEv('write_file', { path: 'plan.txt', content: 'x' }, 'c-w')]);
    }
    if (last.role === 'tool') return sse(res, [textEv('Induk beres.')]);
    return sse(res, [toolEv('spawn_agent', { agent: 'penulis', task: 'tulis plan.txt' }, 'c1')]);
  }));
  try {
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'gas' }];
    await runTurn({ baseURL: base, apiKey: '', model: 'm', provider: 'satu' }, messages,
      { cwd: proj, home, gate: { mode: 'plan', interactive: false, auto: false, ask: async () => 'n' }, out: outSink() });
    assert.ok(!fs.existsSync(path.join(proj, 'plan.txt')), 'plan: write anak tidak terjadi');
    assert.match(messages.find(m => m.role === 'tool').content, /mode plan \(project tidak diubah\)/);
  } finally { srv.close(); }
});

test('spawn_agent: agent project belum trust ditolak; sesudah trust jalan; agent asing + tools asing error jujur', async () => {
  const { runTurn, spawnSubagent } = require('../lib/agent');
  const trust = require('../lib/trust');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  const agentFile = writeFile(proj, '.keya/agents/lokal.md', '---\ntools: [read_file]\n---\nKAMU-LOKAL-UNIK.\n');
  writeFile(home, '.keya/agents/rusak.md', '---\ntools: [tool_ngawur]\n---\nKamu rusak.\n');
  let childCalls = 0;
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    const sys = body.messages[0].content;
    const last = body.messages[body.messages.length - 1];
    if (sys.includes('KAMU-LOKAL-UNIK')) { childCalls++; return sse(res, [textEv('Lokal beres.')]); }
    if (last.role === 'tool') return sse(res, [textEv('Induk: ' + last.content.slice(0, 120))]);
    return sse(res, [toolEv('spawn_agent', { agent: 'lokal', task: 'cek' }, 'c1')]);
  }));
  const cfg = { baseURL: base, apiKey: '', model: 'm', provider: 'satu' };
  try {
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'gas' }];
    await runTurn(cfg, messages, { cwd: proj, home, gate: gateYolo(), out: outSink() });
    assert.strictEqual(childCalls, 0, 'agent belum trust tidak jalan');
    assert.match(messages.find(m => m.role === 'tool').content, /belum dipercaya.*\/trust agents\/lokal/s);
    // Agent tidak ditemukan + tools tidak dikenal: error jujur dari spawnSubagent.
    await assert.rejects(
      spawnSubagent({ cfg, cwd: proj, home, gate: gateYolo(), agentName: 'tidak-ada', task: 'x' }),
      /tidak ditemukan.*lokal/s);
    await assert.rejects(
      spawnSubagent({ cfg, cwd: proj, home, gate: gateYolo(), agentName: 'rusak', task: 'x' }),
      /tool_ngawur/);
    trust.recordTrust(agentFile, trust.hashContent(fs.readFileSync(agentFile)), { home });
    const messages2 = [{ role: 'system', content: 's' }, { role: 'user', content: 'gas lagi' }];
    await runTurn(cfg, messages2, { cwd: proj, home, gate: gateYolo(), out: outSink() });
    assert.strictEqual(childCalls, 1, 'sesudah trust agent project jalan');
    assert.match(messages2.find(m => m.role === 'tool').content, /Lokal beres/);
  } finally { srv.close(); }
});

test('spawn_agent: provider definisi + model argumen menang; provider asing error', async () => {
  const { spawnSubagent } = require('../lib/agent');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  writeFile(home, '.keya/agents/cepat.md', '---\nprovider: dua\nmodel: model-agent\n---\nKAMU-CEPAT-UNIK.\n');
  writeFile(home, '.keya/agents/asing.md', '---\nprovider: tidak-ada\n---\nKamu asing.\n');
  const requests = [];
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    requests.push({ body, auth: req.headers.authorization || '' });
    sse(res, [textEv('Cepat beres.', usageEv)]);
  }));
  try {
    const cfg = {
      baseURL: base, apiKey: 'kunci-satu', model: 'model-utama', provider: 'satu',
      providers: {
        satu: { baseURL: base, apiKey: 'kunci-satu', model: 'model-utama' },
        dua: { baseURL: base, apiKey: 'kunci-dua', model: 'model-dua' },
      },
    };
    const r1 = await spawnSubagent({ cfg, cwd: proj, home, gate: gateYolo(), agentName: 'cepat', task: 'halo' });
    assert.match(r1.text, /Cepat beres/);
    assert.strictEqual(requests[0].body.model, 'model-agent', 'model definisi menang atas model provider');
    assert.strictEqual(requests[0].auth, 'Bearer kunci-dua', 'apiKey provider definisi dipakai');
    await spawnSubagent({ cfg, cwd: proj, home, gate: gateYolo(), agentName: 'cepat', task: 'halo', model: 'model-argumen' });
    assert.strictEqual(requests[1].body.model, 'model-argumen', 'model argumen spawn menang');
    await assert.rejects(
      spawnSubagent({ cfg, cwd: proj, home, gate: gateYolo(), agentName: 'asing', task: 'x' }),
      /provider "tidak-ada" tidak ada/);
  } finally { srv.close(); }
});

// ---------- hooks terintegrasi runTurn ----------
test('hooks runTurn: SessionStart sekali, PreToolUse blokir, PostToolUse, Stop akhir giliran', async () => {
  const { runTurn } = require('../lib/agent');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  const log = path.join(proj, 'hook.log');
  writeFile(home, '.keya/hooks.json', JSON.stringify({
    hooks: {
      SessionStart: [{ command: `echo SessionStart >> ${log}` }],
      PreToolUse: [{ matcher: 'write_file', command: 'echo "tulis diblokir kebijakan" >&2; exit 1' }],
      PostToolUse: [{ command: `echo PostToolUse >> ${log}` }],
      Stop: [{ command: `echo Stop >> ${log}` }],
    },
  }));
  let turn = 0;
  const requests = [];
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    requests.push(body);
    turn++;
    if (turn === 1) return sse(res, [toolEv('write_file', { path: 'blokir.txt', content: 'x' }, 'c1')]);
    return sse(res, [textEv('giliran ' + turn + ' beres')]);
  }));
  try {
    const hookState = {};
    const cfg = { baseURL: base, apiKey: '', model: 'm', provider: 'satu' };
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'tulis file' }];
    await runTurn(cfg, messages, { cwd: proj, home, gate: gateYolo(), out: outSink(), hookState, sessionId: 'sesi-hook' });
    assert.ok(!fs.existsSync(path.join(proj, 'blokir.txt')), 'PreToolUse blokir: file tidak ditulis');
    assert.match(messages.find(m => m.role === 'tool').content, /diblokir hook PreToolUse.*tulis diblokir kebijakan/s,
      'alasan blokir sampai ke model');
    messages.push({ role: 'user', content: 'lagi' });
    await runTurn(cfg, messages, { cwd: proj, home, gate: gateYolo(), out: outSink(), hookState, sessionId: 'sesi-hook' });
    const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
    assert.deepStrictEqual(lines, ['SessionStart', 'Stop', 'Stop'],
      'SessionStart sekali per sesi, Stop tiap akhir giliran, PostToolUse tidak untuk tool terblokir');
  } finally { srv.close(); }
});

test('hooks runTurn: hook error/timeout tidak menjatuhkan sesi; PostToolUse sesudah tool jalan', async () => {
  const { runTurn } = require('../lib/agent');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  writeFile(proj, 'a.txt', 'isi\n');
  const log = path.join(proj, 'post.log');
  writeFile(home, '.keya/hooks.json', JSON.stringify({
    hooks: {
      SessionStart: [{ command: 'echo gagal >&2; exit 3' }],
      PreToolUse: [{ matcher: 'read_file', command: 'sleep 2', timeout: 1 }],
      PostToolUse: [{ matcher: 'read_file', command: `cat > ${log}` }],
      Stop: [{ command: 'exit 5' }],
    },
  }));
  let turn = 0;
  const { srv, base } = await mockServer((req, res) => bodyOf(req, () => {
    turn++;
    if (turn === 1) return sse(res, [toolEv('read_file', { path: 'a.txt' }, 'c1')]);
    return sse(res, [textEv('tetap beres')]);
  }));
  try {
    const notes = [];
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'baca' }];
    await runTurn({ baseURL: base, apiKey: '', model: 'm', provider: 'satu' }, messages,
      { cwd: proj, home, gate: gateYolo(), out: { write: (s) => notes.push(s), isTTY: false, columns: 80 } });
    assert.match(JSON.stringify(messages), /tetap beres/, 'sesi tidak jatuh oleh hook error/timeout');
    const post = JSON.parse(fs.readFileSync(log, 'utf8'));
    assert.strictEqual(post.event, 'PostToolUse');
    assert.strictEqual(post.tool, 'read_file');
    assert.match(String(post.result || ''), /isi/, 'PostToolUse menerima ringkasan hasil');
  } finally { srv.close(); }
});

test('hooks project belum trust tidak jalan; sesudah /trust hooks jalan', async () => {
  const { runTurn } = require('../lib/agent');
  const trust = require('../lib/trust');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  const log = path.join(proj, 'project-hook.log');
  const hooksFile = writeFile(proj, '.keya/hooks.json', JSON.stringify({
    hooks: { Stop: [{ command: `echo jalan >> ${log}` }] },
  }));
  const { srv, base } = await mockServer((req, res) => bodyOf(req, () => sse(res, [textEv('beres')])));
  try {
    const cfg = { baseURL: base, apiKey: '', model: 'm', provider: 'satu' };
    const m1 = [{ role: 'system', content: 's' }, { role: 'user', content: 'halo' }];
    await runTurn(cfg, m1, { cwd: proj, home, gate: gateYolo(), out: outSink() });
    assert.ok(!fs.existsSync(log), 'hook project belum trust tidak jalan');
    trust.recordTrust(hooksFile, trust.hashContent(fs.readFileSync(hooksFile)), { home });
    const m2 = [{ role: 'system', content: 's' }, { role: 'user', content: 'halo lagi' }];
    await runTurn(cfg, m2, { cwd: proj, home, gate: gateYolo(), out: outSink() });
    assert.match(fs.readFileSync(log, 'utf8'), /jalan/, 'sesudah trust hook project jalan');
  } finally { srv.close(); }
});

// ---------- cost label ----------
test('cost: label subagent terpisah dari baris induk; mergeCost menggabung', () => {
  const cost = require('../lib/cost');
  const stats = cost.newCostStats();
  cost.recordCost(stats, { provider: 'satu', model: 'model-utama' }, usageEv);
  cost.recordCost(stats, { provider: 'satu', model: 'model-utama' }, usageEv, null, 'subagent:reviewer');
  const rows = Object.values(stats.byKey);
  assert.strictEqual(rows.length, 2, 'label membedakan baris model yang sama');
  assert.match(cost.formatCost(stats), /subagent:reviewer/);
  const child = cost.newCostStats();
  cost.recordCost(child, { provider: 'dua', model: 'model-dua' }, usageEv, null, 'subagent:cepat');
  cost.mergeCost(stats, child);
  assert.strictEqual(stats.total, 360);
  assert.ok(Object.values(stats.byKey).some(r => r.label === 'subagent:cepat' && r.total === 120));
});

// ---------- pipa: /agents /hooks /trust + delegasi command agent: ----------
test('pipa: /agents, /hooks, /help, /trust agents+hooks', () => {
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  writeConfig(home, 'https://api.example.com/v1');
  writeFile(home, '.keya/agents/reviewer.md', '---\ndescription: Review global\ntools: [read_file]\n---\nKamu reviewer.\n');
  writeFile(proj, '.keya/agents/lokal.md', '---\ndescription: Agent project\n---\nKamu lokal.\n');
  writeFile(proj, '.keya/hooks.json', JSON.stringify({
    hooks: { PreToolUse: [{ matcher: 'bash', command: 'cek-bash.sh' }] },
  }));
  const { out } = runPipe(home, proj,
    '/help\n/agents\n/hooks\n/trust\n/trust agents/lokal\n/trust hooks\n/agents\n/hooks\n/exit\n');
  assert.match(out, /\/agents/, '/help memuat /agents');
  assert.match(out, /\/hooks/, '/help memuat /hooks');
  assert.match(out, /reviewer \[global\]/);
  assert.match(out, /lokal \[project\].*belum dipercaya/s);
  assert.match(out, /PreToolUse.*bash.*cek-bash\.sh/s);
  assert.match(out, /belum dipercaya/, 'hook project belum dipercaya tampil');
  assert.match(out, /agents\/lokal dipercaya/);
  assert.match(out, /hooks\/hooks dipercaya|hooks dipercaya/);
});

test('pipa: custom command agent: mendelegasikan ke subagent; /cost label subagent', async () => {
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  const requests = [];
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    requests.push(body);
    sse(res, [textEv('LAPORAN-DELEGASI beres.', usageEv)]);
  }));
  try {
    writeConfig(home, base);
    writeFile(home, '.keya/agents/reviewer.md',
      '---\ndescription: Review kode\ntools: [read_file]\n---\nKAMU-REVIEWER-DELEGASI.\n');
    writeFile(home, '.keya/commands/tinjau.md',
      '---\ndescription: Review file\nagent: reviewer\n---\nReview $1 dengan teliti\n');
    const { out } = await runPipeAsync(home, proj, '/tinjau app.js\n/cost\n/exit\n');
    assert.match(out, /LAPORAN-DELEGASI/, 'laporan subagent tampil ke user');
    assert.match(out, /agent=reviewer|delegasi/i, 'catatan delegasi jujur');
    assert.ok(!/belum didukung/.test(out), 'catatan lama Fase 1 hilang');
    assert.strictEqual(requests.length, 1, 'satu request: konteks anak saja');
    assert.match(requests[0].messages[0].content, /KAMU-REVIEWER-DELEGASI/, 'system prompt agent definisi');
    assert.match(requests[0].messages[1].content, /Review app\.js dengan teliti/, 'prompt hasil substitusi jadi tugas anak');
    assert.deepStrictEqual(requests[0].tools.map(t => t.function.name), ['read_file']);
    assert.match(out, /subagent:reviewer/, '/cost memuat label subagent');
  } finally { srv.close(); }
});

test('pipa: command agent: tidak ditemukan / agent project belum trust ditolak jujur', async () => {
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  let calls = 0;
  const { srv, base } = await mockServer((req, res) => bodyOf(req, () => { calls++; sse(res, [textEv('tidak boleh')]); }));
  try {
    writeConfig(home, base);
    writeFile(home, '.keya/commands/hantu.md', '---\nagent: tidak-ada\n---\nKerjakan $ARGUMENTS\n');
    writeFile(proj, '.keya/agents/lokal.md', 'Kamu lokal.\n');
    writeFile(home, '.keya/commands/lokal.md', '---\nagent: lokal\n---\nKerjakan $ARGUMENTS\n');
    const { out } = await runPipeAsync(home, proj, '/hantu x\n/lokal y\n/exit\n');
    assert.match(out, /agent "tidak-ada" tidak ditemukan/);
    assert.match(out, /belum dipercaya.*\/trust agents\/lokal/s);
    assert.strictEqual(calls, 0, 'tidak ada request model');
  } finally { srv.close(); }
});

// ---------- doctor ----------
test('doctor: agent + hook terpasang dan status trust tampil', async () => {
  const { runDoctor } = require('../lib/doctor');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    writeConfig(home, 'https://api.example.com/v1');
    writeFile(home, '.keya/agents/reviewer.md', 'Kamu reviewer.\n');
    writeFile(proj, '.keya/agents/lokal.md', 'Kamu lokal.\n');
    writeFile(proj, '.keya/hooks.json', JSON.stringify({
      hooks: { Stop: [{ command: 'echo selesai' }] },
    }));
    const r = await runDoctor({
      cfg: { provider: 'satu', baseURL: 'https://api.example.com/v1', apiKey: 'x', model: 'model-utama' },
      cwd: proj, home, fetchModelsImpl: async () => ['model-utama'],
    });
    assert.match(r.text, /agent/i);
    assert.match(r.text, /reviewer|global 1/);
    assert.match(r.text, /hook/i);
    assert.match(r.text, /belum dipercaya/, 'status trust agent/hook project tampil di doctor');
    assert.ok(!r.text.includes('kunci-uji'), 'apiKey tidak bocor');
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  }
});

test('spawn_agent: trust interaktif ditanya sekali lalu dicatat; agent tools kosong tanpa tool', async () => {
  const { spawnSubagent } = require('../lib/agent');
  const trust = require('../lib/trust');
  const home = tmp('keya-v027-home-');
  const proj = tmp('keya-v027-proj-');
  const agentFile = writeFile(proj, '.keya/agents/lokal.md', '---\ntools: []\n---\nKAMU-LOKAL-KOSONG.\n');
  const requests = [];
  const { srv, base } = await mockServer((req, res) => bodyOf(req, (body) => {
    requests.push(body);
    sse(res, [textEv('Lokal tanpa tool beres.')]);
  }));
  try {
    const cfg = { baseURL: base, apiKey: '', model: 'm', provider: 'satu' };
    let asked = '';
    const gate = { mode: 'ask', interactive: true, auto: false, ask: async (summary) => { asked = summary; return 'y'; } };
    const r = await spawnSubagent({ cfg, cwd: proj, home, gate, agentName: 'lokal', task: 'halo' });
    assert.match(asked, /trust: agent project "lokal"/, 'prompt trust interaktif tampil');
    assert.match(r.text, /Lokal tanpa tool beres/);
    assert.strictEqual(requests[0].tools, undefined, 'allowlist kosong: field tools tidak dikirim');
    assert.ok(trust.isTrusted(agentFile, trust.hashContent(fs.readFileSync(agentFile)), { home }),
      'kepercayaan tercatat sesudah izin interaktif');
  } finally { srv.close(); }
});
