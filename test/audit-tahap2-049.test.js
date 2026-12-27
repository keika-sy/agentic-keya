'use strict';
// v0.49.0 audit tahap 2 (temuan 4-8):
//  4. File sesi v3 delta/offset (bukan kuadratik), format lama
//     tetap terbaca, daftar sesi via sidecar meta.
//  5. Anggaran total injeksi system prompt + cap per sumber
//     (instruksi/rules/indeks agent+skill/skema MCP), catatan
//     jujur di /context bila terpotong.
//  6. Auto-compact 75%, boleh ulang maks 2x/giliran, notifikasi
//     mulai+hasil token, cap total transkrip, max_tokens,
//     deteksi window dari /models.
//  7. Estimasi token lengkap (skema tool), compact/retry/failover
//     tercatat di /cost, reservasi in-flight untuk budget.
//  8. Cap total lane per giliran = maxAgents + cap laporan lane.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const test = require('node:test');
const assert = require('node:assert');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
function mockServer(handler) {
  return new Promise(resolve => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
function readBody(req) {
  return new Promise(resolve => {
    let b = '';
    req.on('data', d => { b += d; });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}
function sseText(res, text) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\ndata: [DONE]\n\n');
}
class FakeRenderer {
  constructor() { this.texts = []; this.notes = []; this.tools = []; }
  setStatus() {} beginResponse() {} endResponse() {} reasoningFallback() {}
  text(t) { this.texts.push(t); }
  toolStart() {} toolExec() {}
  toolResult(name, result, isErr) { this.tools.push({ name, result, isErr }); }
  usageDelta() {} flushTree() {}
  note(t) { this.notes.push(String(t)); }
  async usage() {}
}
const GATE_YOLO = { mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' };
const mockCfg = (base, extra = {}) => ({
  baseURL: base, apiKey: '', model: 'mock', provider: 'mock', retryBaseMs: 1,
  providers: { mock: { baseURL: base, apiKey: '', model: 'mock' } }, ...extra,
});

// ---------- temuan 4: sesi delta ----------
test('tahap2-4: serialisasi v3 offset — ukuran ~riwayat, bukan kuadratik; rewind tetap benar', () => {
  const S = require('../lib/sessions');
  const msgs = [{ role: 'system', content: 'sys '.repeat(500) }];
  for (let i = 0; i < 56; i++) {
    msgs.push({ role: 'user', content: 'tugas ' + i + ' ' + 'x'.repeat(400) });
    msgs.push({ role: 'assistant', content: 'jawab ' + 'y'.repeat(800) });
    msgs.push({ role: 'tool', tool_call_id: 'c' + i, content: 'hasil ' + 'z'.repeat(1200) });
  }
  const data = S.serializeSession({ messages: msgs });
  assert.strictEqual(data.version, 3);
  assert.ok(data.snapshots.every(s => !('messages' in s) && Number.isInteger(s.end)),
    'snapshot hanya offset, tanpa salinan pesan');
  const size = JSON.stringify(data).length;
  const historySize = JSON.stringify(msgs).length;
  assert.ok(size < historySize * 1.2, `file ${size} ~ riwayat ${historySize} (dulu 4,9MB)`);
  const parsed = S.parseSessionData(JSON.parse(JSON.stringify(data)));
  assert.strictEqual(parsed.messages.length, msgs.length);
  const rw = S.planRewind(parsed.messages, parsed.snapshots, 1);
  assert.strictEqual(rw.fromTurn, 56);
  assert.strictEqual(rw.toTurn, 55);
  assert.strictEqual(rw.messages.length, msgs.length - 3);
});

test('tahap2-4: format lama v2 + array polos tetap terbaca (sesi lama tidak hilang)', () => {
  const S = require('../lib/sessions');
  const msgs = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'satu' },
    { role: 'assistant', content: 'jawab satu' },
    { role: 'user', content: 'dua' },
    { role: 'assistant', content: 'jawab dua' },
  ];
  const v2 = {
    version: 2, messages: msgs,
    snapshots: [
      { turn: 0, ts: 111, messages: msgs.slice(0, 1), checkpointId: 'cp0' },
      { turn: 1, ts: 222, messages: msgs.slice(0, 3) },
      { turn: 2, ts: 333, messages: msgs },
    ],
  };
  const parsed = S.parseSessionData(v2);
  assert.strictEqual(parsed.messages.length, 5);
  assert.deepStrictEqual(parsed.snapshots.map(s => s.turn), [0, 1, 2]);
  assert.strictEqual(parsed.snapshots[0].checkpointId, 'cp0', 'metadata checkpoint v2 dipertahankan');
  assert.deepStrictEqual(parsed.snapshots[1].messages.map(m => m.content), ['sys', 'satu', 'jawab satu']);
  const legacy = S.parseSessionData(msgs);
  assert.strictEqual(legacy.legacy, true);
  assert.strictEqual(legacy.messages.length, 5);
  // Migrasi: simpan lagi jadi v3.
  assert.strictEqual(S.serializeSession({ messages: legacy.messages }).version, 3);
});

// ---------- temuan 5: anggaran injeksi ----------
test('tahap2-5: anggaran total injeksi system prompt + laporan terpotong untuk /context', () => {
  const { systemPrompt } = require('../lib/agent');
  const report = {};
  const sp = systemPrompt(tmp('keya-t2-proj-'), null, {
    instructionsText: 'i'.repeat(60000),
    rulesText: 'r'.repeat(60000),
    agentsText: 'a'.repeat(60000),
    report,
  });
  assert.ok(sp.length < 27000, 'total prompt dibatasi anggaran: ' + sp.length);
  assert.ok(report.truncated.length >= 2, 'yang terpotong dilaporkan: ' + report.truncated);
  assert.match(sp, /dipotong: anggaran total injeksi/);
  const ctx = require('../lib/context');
  const analysis = ctx.analyzeContext({
    messages: [{ role: 'system', content: sp }],
    systemParts: { rules: report.blocks.rules, skills: '', truncated: report.truncated },
    toolDefs: [],
  });
  assert.match(ctx.formatContext(analysis, {}), /injeksi system prompt terpotong/);
});

test('tahap2-5: cap per sumber — rules total, indeks agent, indeks skill', () => {
  const rules = require('../lib/rules');
  const many = { rules: Array.from({ length: 20 }, (_, i) => ({
    name: 'rule-' + i, source: 'global', trusted: true, paths: [], body: 'x'.repeat(4000),
  })) };
  const text = rules.alwaysRulesText(many);
  assert.ok(text.length <= rules.MAX_RULES_TOTAL_CHARS + 300, 'rules total dicap: ' + text.length);
  assert.match(text, /tidak dimuat karena anggaran total rules|dipotong/);

  const agents = require('../lib/agents');
  const idx = agents.agentIndexPrompt({ agents: Array.from({ length: 80 }, (_, i) => ({
    name: 'agent-' + i, trusted: true, description: 'd'.repeat(1000), model: null,
  })) });
  assert.ok(idx.length < 50 * 200, 'indeks agent dicap: ' + idx.length);
  assert.match(idx, /30 agent lain tidak diindeks/);

  const skills = require('../lib/skills');
  const sidx = skills.skillIndexPrompt({ skills: Array.from({ length: 200 }, (_, i) => ({
    name: 'skill-' + i, trusted: true, description: 'd'.repeat(300),
  })) });
  assert.ok(sidx.length < 10000, 'indeks skill dicap: ' + sidx.length);
  assert.match(sidx, /tidak diindeks \(anggaran indeks/);
});

// ---------- temuan 6: auto-compact ----------
test('tahap2-6: ambang 75%, cap transkrip total, deteksi window /models', () => {
  const compact = require('../lib/agent-compact');
  assert.strictEqual(compact.AUTO_COMPACT_PERCENT, 75);
  assert.strictEqual(compact.AUTO_COMPACT_MAX_ATTEMPTS, 2);
  const lines = Array.from({ length: 200 }, (_, i) => 'USER: ' + 'x'.repeat(1000) + i);
  const capped = compact.capTranscript(lines);
  assert.ok(capped.length <= compact.COMPACT_TRANSCRIPT_MAX_CHARS, 'transkrip dicap total');
  assert.match(capped, /transkrip ringkasan dipotong/);

  const { parseModelsContextWindows } = require('../lib/agent-transport');
  const wins = parseModelsContextWindows({ data: [
    { id: 'a', context_length: 128000 },
    { id: 'b', max_model_len: 32768 },
    { id: 'c' },
    { id: 'd', context_length: 'bukan-angka' },
    { id: 'e', top_provider: { context_length: 200000 } },
  ] });
  assert.deepStrictEqual(wins, { a: 128000, b: 32768, e: 200000 });

  const { resolveContextWindow } = require('../lib/config');
  const old = process.env.KEYA_CONTEXT_WINDOW;
  delete process.env.KEYA_CONTEXT_WINDOW;
  try {
    assert.strictEqual(resolveContextWindow({ provider: 'p', model: 'm', providers: { p: {} }, detectedContextWindow: 64000 }), 64000,
      'window terdeteksi dipakai bila config kosong');
    assert.strictEqual(resolveContextWindow({ provider: 'p', model: 'm', providers: { p: { contextWindow: 1000 } }, detectedContextWindow: 64000 }), 1000,
      'config user menang atas deteksi');
  } finally {
    if (old !== undefined) process.env.KEYA_CONTEXT_WINDOW = old;
  }
});

test('tahap2-6+7: konteks penuh berulang -> compact boleh ulang maks 2x, notifikasi token, biaya compact tercatat', async () => {
  const seen = { chat: 0, compact: 0, maxTokens: null };
  const { srv, base } = await mockServer(async (req, res) => {
    const body = await readBody(req);
    const text = JSON.stringify(body.messages || []);
    if (/Ringkas percakapan/.test(text)) {
      seen.compact++;
      seen.maxTokens = body.max_tokens;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: 'ringkasan padat' } }],
        usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050 },
      }));
      return;
    }
    seen.chat++;
    if (seen.chat <= 2) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'maximum context length exceeded' } }));
      return;
    }
    sseText(res, 'lanjut beres');
  });
  try {
    const { runTurn } = require('../lib/agent');
    const cost = require('../lib/cost');
    const messages = [{ role: 'system', content: 'sistem' }];
    for (let i = 0; i < 4; i++) {
      messages.push({ role: 'user', content: 'tugas ' + i + ' ' + 'x'.repeat(400) });
      messages.push({ role: 'assistant', content: 'jawaban ' + i + ' ' + 'y'.repeat(400) });
    }
    messages.push({ role: 'user', content: 'tugas terakhir' });
    const r = new FakeRenderer();
    const stats = cost.newCostStats();
    await runTurn(mockCfg(base), messages, {
      cwd: tmp('keya-t2-proj-'), gate: GATE_YOLO, renderer: r,
      home: tmp('keya-t2-home-'), sessionStats: stats,
    });
    assert.strictEqual(seen.compact, 2, 'compact diulang sesudah masih penuh (dulu sekali lalu menyerah)');
    assert.strictEqual(seen.chat, 3);
    assert.strictEqual(seen.maxTokens, 2048, 'ringkasan dibatasi max_tokens');
    assert.ok(r.notes.some(n => /auto-compact: konteks ~[\d.]+ tokens .*meringkas/.test(n)),
      'pemberitahuan mulai: ' + r.notes.join(' | '));
    assert.ok(r.notes.some(n => /konteks dipadatkan ~[\d.]+ → ~[\d.]+ tokens/.test(n)),
      'pemberitahuan hasil token: ' + r.notes.join(' | '));
    const compactRow = Object.values(stats.byKey).find(row => row.label === 'compact');
    assert.ok(compactRow && compactRow.total === 2100, 'biaya compact tercatat di /cost: ' + JSON.stringify(stats.byKey));
    assert.strictEqual(messages[messages.length - 1].content, 'lanjut beres');
  } finally { srv.close(); }
});

// ---------- temuan 7: akuntansi ----------
test('tahap2-7: estimasi lengkap (skema tool+tool_calls+gambar) + reservasi in-flight', () => {
  const cost = require('../lib/cost');
  const messages = [
    { role: 'system', content: 's'.repeat(400) },
    { role: 'user', content: [{ type: 'text', text: 'halo' }, { type: 'image_url', image_url: { url: 'data:x' } }] },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.js"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 't'.repeat(400) },
  ];
  const toolDefs = [{ type: 'function', function: { name: 'x', description: 'd'.repeat(4000), parameters: { type: 'object', properties: {} } } }];
  const withTools = cost.estimateRequestInputTokens(messages, toolDefs);
  const withoutTools = cost.estimateRequestInputTokens(messages, []);
  assert.ok(withTools - withoutTools >= 1000, 'skema tool ikut dihitung');
  assert.ok(withoutTools >= 1000, 'gambar ~1000 token ikut dihitung');

  const stats = cost.newCostStats();
  const release1 = cost.reserveTokens(stats, 5000);
  const release2 = cost.reserveTokens(stats, 3000);
  assert.strictEqual(cost.effectiveTotal(stats), 8000, 'reservasi terlihat cek budget lane lain');
  release1(); release1();
  assert.strictEqual(cost.effectiveTotal(stats), 3000, 'release idempoten');
  release2();
  assert.strictEqual(cost.effectiveTotal(stats), 0);

  // Budget guard melihat reservasi: total 0 tapi reservasi penuh.
  const resilience = require('../lib/resilience');
  const guardStats = cost.newCostStats();
  cost.reserveTokens(guardStats, 10000);
  const guard = resilience.createBudgetGuard({ stats: guardStats, tokenBudget: 10000, note: () => {} });
  return assert.rejects(guard.check(), /Budget tokens sesi habis/);
});

test('tahap2-7: retry tercatat di /cost sebagai baris perkiraan terpisah', async () => {
  let chat = 0;
  const { srv, base } = await mockServer(async (req, res) => {
    await readBody(req);
    chat++;
    if (chat === 1) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'rate limited' } }));
      return;
    }
    sseText(res, 'beres sesudah retry');
  });
  try {
    const { runTurn } = require('../lib/agent');
    const cost = require('../lib/cost');
    const stats = cost.newCostStats();
    const messages = [
      { role: 'system', content: 'sistem' },
      { role: 'user', content: 'halo ' + 'x'.repeat(400) },
    ];
    await runTurn(mockCfg(base), messages, {
      cwd: tmp('keya-t2-proj-'), gate: GATE_YOLO, renderer: new FakeRenderer(),
      home: tmp('keya-t2-home-'), sessionStats: stats,
    });
    const retryRow = Object.values(stats.byKey).find(row => row.label === 'retry');
    assert.ok(retryRow && retryRow.input > 0 && retryRow.estimated === 1,
      'retry tercatat: ' + JSON.stringify(stats.byKey));
    assert.strictEqual(stats.reserved, 0, 'reservasi dilepas sesudah request selesai');
  } finally { srv.close(); }
});

// ---------- temuan 8: cap lane ----------
test('tahap2-8: cap laporan lane + state cap total per giliran', () => {
  const swarm = require('../lib/swarm');
  const big = 'x'.repeat(50000);
  const capped = swarm.capLaneReport(big);
  assert.ok(capped.length <= swarm.LANE_REPORT_MAX_CHARS, 'laporan lane dicap');
  assert.match(capped, /laporan lane dipotong/);
  assert.strictEqual(swarm.capLaneReport('pendek'), 'pendek');
  const turn = swarm.prepareSwarmTurn(
    { swarm: { enabled: true, maxAgents: 3 } },
    [{ role: 'user', content: 'audit menyeluruh, cek konsistensi, dan analisis semua file' }],
    0, () => {});
  assert.strictEqual(turn.state.laneCap, 3);
  assert.strictEqual(turn.state.lanesUsed, 0);
});

test('tahap2-8: batch spawn melebihi maxAgents — kelebihan ditolak jujur, tidak dijalankan', async () => {
  let childRuns = 0;
  const { srv, base } = await mockServer(async (req, res) => {
    const body = await readBody(req);
    const msgs = body.messages || [];
    const isCoordinator = msgs.some(m => m.role === 'system' && /MODE SWARM/.test(String(m.content || '')));
    const hasTool = msgs.some(m => m.role === 'tool');
    if (isCoordinator && !hasTool) {
      const calls = Array.from({ length: 5 }, (_, i) => ({
        index: i, id: 'c' + i,
        function: { name: 'spawn_agent', arguments: JSON.stringify({ lane: 'lane-' + i, task: 'Periksa bidang ' + i + ' dan laporkan.' }) },
      }));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: calls } }] }) + '\n\ndata: [DONE]\n\n');
      return;
    }
    if (isCoordinator && hasTool) { sseText(res, 'sintesis selesai'); return; }
    childRuns++;
    sseText(res, 'laporan lane selesai. Verification: test-verified');
  });
  try {
    const { runTurn } = require('../lib/agent');
    const messages = [
      { role: 'system', content: 'sistem' },
      { role: 'user', content: 'audit menyeluruh, cek konsistensi, cek microcopy, dan analisis performa seluruh repo' },
    ];
    const cfg = mockCfg(base, { swarm: { enabled: true, maxAgents: 2 } });
    await runTurn(cfg, messages, {
      cwd: tmp('keya-t2-proj-'), gate: GATE_YOLO, renderer: new FakeRenderer(),
      home: tmp('keya-t2-home-'),
    });
    assert.strictEqual(childRuns, 2, 'hanya maxAgents lane yang benar-benar jalan');
    const toolResults = messages.filter(m => m.role === 'tool').map(m => String(m.content));
    assert.strictEqual(toolResults.filter(t => /batas total lane per giliran/.test(t)).length, 3,
      '3 kelebihan ditolak jujur ke model: ' + toolResults.join(' || '));
    assert.strictEqual(messages[messages.length - 1].content, 'sintesis selesai');
  } finally { srv.close(); }
});
