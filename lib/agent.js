'use strict';
const fs = require('fs');
const path = require('path');
const { TOOL_DEFS, WRITE_TOOLS, execTool, summarize, runBash, guardPath } = require('./tools');
const { pushUndo } = require('./undo');
const { C, Spinner, Markdown, assistantLabel, LABEL_W, animEnabled, FRAMES } = require('./ui');
const DIM = '\x1b[2m', BOLD = '\x1b[1m', RESET = '\x1b[0m', CYAN = '\x1b[36m';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function systemPrompt(cwd) {
  let extra = '';
  for (const f of ['AGENTS.md', 'KEYA.md']) {
    try { extra += `\n\n--- ${f} ---\n` + fs.readFileSync(path.join(cwd, f), 'utf8'); } catch {}
  }
  return [
    'Kamu Agentic Keya, coding agent di terminal. Kerja di direktori project saat ini.',
    'Aturan: baca file dulu sebelum edit; edit minimal dan tepat sasaran; jangan mengarang isi file;',
    'pakai tools untuk semua aksi file/shell; setelah mengubah kode, verifikasi pakai bash (mis. node --check, test).',
    'Jawab ringkas dalam Bahasa Indonesia kecuali kode/istilah teknis. Kalau tugas selesai, rangkum perubahan + hasil verifikasi.',
    extra,
  ].join('\n');
}

// gate: { mode: 'ask'|'yolo'|'plan', interactive: bool, ask: async (summary) => 'y'|'n'|'a', auto: bool }
async function checkPermission(gate, name, args, cwd) {
  if (!WRITE_TOOLS.has(name)) return true;
  if (gate.mode === 'plan') return `Ditolak: mode PLAN read-only, tool ${name} tidak diizinkan.`;
  if (gate.mode === 'yolo' || gate.auto) return true;
  if (!gate.interactive) return `Ditolak: ${name} butuh izin. Di mode non-interaktif jalankan dengan --yolo.`;
  const ans = await gate.ask(summarize(name, args, cwd));
  if (ans === 'a') { gate.auto = true; return true; }
  if (ans === 'y') return true;
  return 'Ditolak oleh user.';
}

async function fetchProvider(cfg, path, opts) {
  try { return await fetch(cfg.baseURL + path, opts); }
  catch (e) {
    if (e.name === 'AbortError') throw e;
    const why = (e.cause && (e.cause.code || e.cause.message)) || e.message;
    throw new Error(`Tidak bisa menghubungi provider di ${cfg.baseURL} (${why}). Cek baseURL di ~/.keya/config.json — 127.0.0.1 berarti perangkat ini sendiri; dari HP pakai alamat publik provider, mis. https://9router.keikanasygor.biz.id/v1 plus apiKey.`);
  }
}

async function streamChat(cfg, messages, { signal, onText } = {}) {
  // Timeout diam (inactivity): provider stall = tidak ada chunk data sama sekali.
  // Default 60 dtk, override KEYA_IDLE_TIMEOUT_MS (dipakai test mock).
  const parsedIdle = parseInt(process.env.KEYA_IDLE_TIMEOUT_MS, 10);
  const idleMs = parsedIdle > 0 ? parsedIdle : 60000;
  const ctrl = new AbortController();
  let timedOut = false;
  let idleTimer = null;
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { timedOut = true; ctrl.abort(); }, idleMs);
  };
  const onUserAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onUserAbort, { once: true });
  }
  try {
    armIdle(); // jaga juga fase menunggu respons pertama
    const res = await fetchProvider(cfg, '/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {}) },
      body: JSON.stringify({
        model: cfg.model, messages, tools: TOOL_DEFS, stream: true,
        stream_options: { include_usage: true },
      }),
    });
    if (!res.ok) throw new Error(`Provider HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '', content = '', reasoning = '', usage = null;
    const toolCalls = {}; // index -> {id, name, arguments}
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      armIdle(); // ada data masuk -> reset timer diam
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        let chunk; try { chunk = JSON.parse(data); } catch { continue; }
        if (chunk.usage) usage = chunk.usage;
        const delta = chunk.choices && chunk.choices[0] && chunk.choices[0].delta;
        if (!delta) continue;
        if (delta.content) { content += delta.content; if (onText) onText(delta.content); }
        // Model gateway/reasoning (GLM dll) sering cuma ngirim reasoning_content.
        // Diakumulasi terpisah; TIDAK ditampilkan live (lihat fallback di runTurn).
        const rc = delta.reasoning_content || delta.reasoning;
        if (rc) reasoning += rc;
        for (const tc of delta.tool_calls || []) {
          const slot = toolCalls[tc.index] || (toolCalls[tc.index] = { id: '', name: '', arguments: '' });
          if (tc.id) slot.id = tc.id;
          if (tc.function && tc.function.name) slot.name += tc.function.name;
          if (tc.function && tc.function.arguments) slot.arguments += tc.function.arguments;
        }
      }
    }
    const calls = Object.values(toolCalls).filter(c => c.name);
    return { content, reasoning, toolCalls: calls, usage };
  } catch (e) {
    if (timedOut) {
      // Dibedakan dari Ctrl+C user (AbortError polos): ini error provider.
      const secs = Math.round(idleMs / 1000);
      const err = new Error(`Provider tidak mengirim data selama ${secs} detik (model ${cfg.model}) — upstream kemungkinan stall, coba lagi atau ganti /model.`);
      err.name = 'IdleTimeoutError';
      err.code = 'KEYA_IDLE_TIMEOUT';
      throw err;
    }
    throw e;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    if (signal) signal.removeEventListener('abort', onUserAbort);
  }
}

// Angka format id-ID: 39616 -> "39.616"
function fmtNum(n) {
  if (n == null || isNaN(n)) return '?';
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// Ringkasan argumen tool satu baris, maks ~44 char (field penting saja).
// Tidak pernah "{}" kosong: list_dir tanpa path -> ".", tool tanpa argumen
// bermakna -> '' (pemanggil tidak menampilkan kurung sama sekali).
function briefArgs(name, args) {
  args = args || {};
  let v;
  if (name === 'bash') v = args.command || '';
  else if (name === 'list_dir') v = args.path ? String(args.path) : '.';
  else if (args.path) v = String(args.path);
  else if (args.pattern) v = String(args.pattern);
  else {
    const keys = Object.keys(args).filter(k => args[k] !== '' && args[k] != null);
    v = keys.length ? JSON.stringify(args) : '';
  }
  v = String(v).replace(/\s+/g, ' ').trim();
  if (v === '{}') v = '';
  return v.length > 44 ? v.slice(0, 43) + '…' : v;
}

// Renderer linear (mode simpel — DEFAULT v0.4.0; juga pipe / run).
// Renderer TUI (lib/tui.js) mengimplementasikan interface yang sama.
class LinearRenderer {
  // bar: StatusBar (sticky) / LineStatus (Termux) dari lib/ui.js, atau null.
  // Bila bar aktif (mode simpel TTY), footer per-giliran 2-baris TIDAK
  // dicetak — sticky menampilkan info di bar nempel (+ fase kerja di kanan
  // bar); line mencetak satu baris status ringkas di akhir giliran.
  constructor(out, bar = null) {
    this.out = out;
    this.bar = bar;
    this.sessionStats = null; // diisi pemanggil: { total } token sesi
    this.getMessageCount = null; // diisi pemanggil: () => jumlah pesan non-system
  }
  _barPhase(phase) { if (this.bar && this.bar.active) this.bar.setPhase(phase); }
  _barSync() {
    if (!this.bar || !this.bar.active) return;
    const patch = {};
    if (this.sessionStats) patch.total = this.sessionStats.total;
    if (this.getMessageCount) { try { patch.messages = this.getMessageCount(); } catch {} }
    this.bar.update(patch);
  }
  setStatus(s) {
    if (s === 'berpikir') this._barPhase('…berpikir');
    else if (s === 'idle') this._barPhase(null);
  }
  beginResponse() { this._stopToolAnim(); this.md = new Markdown(); this.spinner = new Spinner('berpikir…'); this.printed = false; this.spinner.start(); }
  text(t) {
    if (!this.printed) { this.spinner.stop(); this.printed = true; }
    const rendered = this.md.push(t);
    if (rendered) this.out.write(rendered);
  }
  endResponse() {
    this._stopToolAnim();
    this.spinner.stop();
    const tail = this.md.flush();
    if (tail) { this.out.write(tail); this.printed = true; }
    if (this.printed) this.out.write('\n');
  }
  // Fallback: content kosong tapi reasoning ada -> reasoning jadi jawaban,
  // diberi label jelas. Dipanggil sebelum endResponse().
  reasoningFallback(text) {
    this.spinner.stop();
    const lines = String(text).trim().split('\n');
    lines.forEach((l, i) => {
      const g = i === 0 ? assistantLabel() : ' '.repeat(LABEL_W);
      this.out.write(g + (i === 0 ? C.dim('(reasoning) ') : '') + l + '\n');
    });
    this.printed = true;
  }
  // Tool berjalan dianimasikan IN-PLACE (v0.7.0): satu baris aktif berputar
  // + timer, difinalkan di baris yang sama ("⚙ nama ... ✓ 1.2s"). Bila tool
  // butuh izin (willAsk), baris ditahan dulu — prompt izin yang mengumumkan
  // tool-nya; animasi baru jalan lewat toolExec() setelah izin diberikan,
  // jadi baris izin tidak pernah tertimpa. Tanpa animasi (pipe/NO_COLOR/
  // KEYA_NO_ANIM): statis persis v0.6.0.
  toolStart(name, args, opts = {}) {
    this._stopToolAnim();
    this._barPhase(opts.willAsk ? '…menunggu izin' : '…tool');
    const b = briefArgs(name, args);
    this._toolLine = `${C.yellow('⚙')} ${C.bold(name)}${b ? ' ' + C.dim(b) : ''}`;
    this._toolAnim = false;
    this._toolDeferred = false;
    if (!animEnabled()) { this.out.write(this._toolLine + '\n'); return; }
    if (opts.willAsk) { this._toolDeferred = true; return; }
    this._startToolAnim();
  }
  toolExec() {
    this._barPhase('…tool');
    // Hanya untuk jalur willAsk (animasi memang belum mulai). Bila animasi
    // sudah jalan dari toolStart, JANGAN start lagi — interval ganda akan
    // meng-orphan interval pertama (tidak pernah berhenti).
    if (!this._toolDeferred) return;
    this._toolDeferred = false;
    if (!this._toolLine || !animEnabled()) return;
    this._startToolAnim();
  }
  _startToolAnim() {
    this._stopToolAnim();
    this._toolT0 = Date.now();
    this._toolFrame = 0;
    this._toolAnim = true;
    const tick = () => {
      const el = ((Date.now() - this._toolT0) / 1000).toFixed(1);
      this.out.write(`\r\x1b[K${this._toolLine} ${C.cyan(FRAMES[this._toolFrame++ % FRAMES.length])} ${C.dim(el + 's')}`);
    };
    tick();
    this._toolTimer = setInterval(tick, 90);
  }
  _stopToolAnim() {
    if (this._toolTimer) { clearInterval(this._toolTimer); this._toolTimer = null; }
  }
  toolResult(name, result, isErr) {
    const wasAnim = this._toolAnim;
    this._stopToolAnim();
    this._toolAnim = false;
    const firstLine = String(result).split('\n')[0].slice(0, 100);
    if (wasAnim) {
      const el = ((Date.now() - this._toolT0) / 1000).toFixed(1);
      this.out.write(`\r\x1b[K${this._toolLine} ${isErr ? C.red('✗') : C.green('✓')} ${C.dim(el + 's')}\n`);
    } else if (this._toolDeferred) {
      // Izin ditolak: tool tidak sempat jalan — umumkan barisnya statis.
      this.out.write(this._toolLine + '\n');
      this._toolDeferred = false;
    }
    this.out.write(isErr ? C.red('  → ' + firstLine) + '\n' : C.dim('  → ' + firstLine) + '\n');
    // Pemulihan: gambar ulang status bar setelah tool selesai (bila output
    // tool sempat mengacaukan baris terakhir), fase balik ke berpikir.
    if (this.bar && this.bar.active) { this.bar.setPhase('…berpikir'); this.bar.draw(); }
  }
  usageDelta(u) {
    if (u) this._lastUsage = u;
    this._barSync(); // usage masuk per respons -> bar ikut ter-update live
  }
  async usage(u, cfg, extra = {}) {
    // Mode bar aktif (sticky / line): footer per-giliran 2-baris dihapus.
    // Sticky: semua info pindah ke status bar nempel. Line (Termux):
    // satu baris status ringkas dicetak di sini, di akhir giliran.
    if (this.bar && this.bar.active) {
      this.bar.update({
        provider: cfg.provider || '-',
        model: cfg.model || '-',
        messages: extra.messageCount != null ? extra.messageCount : this.bar.info.messages,
        total: extra.sessionTotal != null ? extra.sessionTotal : this.bar.info.total,
        phase: null,
      });
      if (this.bar.mode === 'line' && typeof this.bar.print === 'function') this.bar.print();
      return;
    }
    const x = (u && u.total_tokens != null) ? u : this._lastUsage || u || {};
    const w = Math.max(10, Math.min(72, process.stdout.columns || 72));
    // Pemisah giliran: garis digambar cepat kiri->kanan (~150ms) bila animasi
    // aktif; statis (persis v0.6.0) bila tidak. Tanpa \r — tidak ada sampah frame.
    const rule = '─'.repeat(w);
    if (animEnabled()) {
      const per = Math.max(1, Math.ceil(w / 6));
      for (let i = 0; i < w; i += per) { this.out.write(C.dim(rule.slice(i, i + per))); await sleep(25); }
      this.out.write('\n');
    } else this.out.write(C.dim(rule) + '\n');
    let line = `${cfg.provider || '-'} · ${cfg.model} · ${fmtNum(x.total_tokens)} tokens`;
    if (extra.messageCount != null) {
      const sesi = `sesi: ${extra.messageCount} pesan · total ${fmtNum(extra.sessionTotal || 0)} tokens`;
      if ((line + ' · ' + sesi).length <= w) line += ' · ' + sesi;
      else { this.out.write(C.dim(line) + '\n'); line = sesi; }
    }
    this.out.write(C.dim(line) + '\n');
  }
}

// Satu giliran agent: loop chat -> tool -> chat sampai tidak ada tool call lagi.
async function runTurn(cfg, messages, { cwd, gate, signal, out = process.stdout, renderer, sessionStats } = {}) {
  const r = renderer || new LinearRenderer(out);
  const stats = sessionStats || { total: 0 }; // total token sesi (lintas giliran bila objek dibagi pemanggil)
  let lastUsage = null;
  r.setStatus('berpikir');
  try {
    for (let iter = 0; iter < 25; iter++) {
      r.beginResponse();
      let res;
      try {
        res = await streamChat(cfg, messages, { signal, onText: t => r.text(t) });
      } catch (e) { try { r.endResponse(); } catch {} throw e; }
      let { content, toolCalls, usage } = res;
      if (usage) { lastUsage = usage; stats.total += usage.total_tokens || 0; if (r.usageDelta) r.usageDelta(usage); } // tiap respons, termasuk tool-only
      // Fallback reasoning: content kosong + tidak ada tool call + reasoning ada isi
      // -> reasoning ditampilkan sebagai jawaban (dan masuk history). Kalau content
      // ada, reasoning dibuang (tidak ditampilkan, tidak masuk history).
      if (!content && !toolCalls.length && res.reasoning && res.reasoning.trim()) {
        content = res.reasoning;
        if (r.reasoningFallback) r.reasoningFallback(content);
      }
      r.endResponse();
      // Guard respons kosong total: jangan berakhir diam, jangan simpan
      // pesan assistant kosong ke history.
      if (!content && !toolCalls.length) {
        const err = new Error(`Provider membalas kosong untuk model ${cfg.model} — model/upstream kemungkinan mati, coba /model lain.`);
        err.name = 'EmptyResponseError';
        err.code = 'KEYA_EMPTY_RESPONSE';
        throw err;
      }
      const msg = { role: 'assistant', content: content || null };
      if (toolCalls.length) {
        msg.tool_calls = toolCalls.map(c => ({ id: c.id || 'call_' + c.name, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } }));
      }
      messages.push(msg);
      if (!toolCalls.length) break;
      for (const call of toolCalls) {
        let args = {};
        try { args = JSON.parse(call.arguments || '{}'); } catch {}
        // willAsk: tool ini akan memicu prompt izin -> renderer menahan
        // animasi tool sampai izin diputuskan (lihat LinearRenderer.toolStart).
        const willAsk = WRITE_TOOLS.has(call.name) && gate.mode === 'ask' && !!gate.interactive && !gate.auto;
        r.toolStart(call.name, args, { willAsk });
        let result;
        const perm = await checkPermission(gate, call.name, args, cwd);
        if (perm !== true) result = perm;
        else {
          if (r.toolExec) r.toolExec();
          // Snapshot isi lama untuk /undo (hanya write/edit; bash tidak di-undo).
          let oldContent;
          if (call.name === 'write_file' || call.name === 'edit_file') {
            try { oldContent = fs.readFileSync(guardPath(cwd, args.path), 'utf8'); } catch { oldContent = null; }
          }
          try { result = await execTool(call.name, args, { cwd }); }
          catch (e) { result = 'Error: ' + e.message; }
          if (!/^(Error|Ditolak)/.test(String(result)) && oldContent !== undefined) {
            // Hash isi SETELAH penulisan dicatat untuk cek konflik /undo.
            let newContent = null;
            try { newContent = fs.readFileSync(guardPath(cwd, args.path), 'utf8'); } catch {}
            try { pushUndo(cwd, args.path, oldContent, newContent); } catch {}
          }
        }
        const isErr = /^(Error|Ditolak)/.test(String(result));
        r.toolResult(call.name, result, isErr, args);
        messages.push({ role: 'tool', tool_call_id: call.id || 'call_' + call.name, content: String(result) });
      }
    }
  } catch (e) { r.setStatus('idle'); throw e; }
  await r.usage(lastUsage || {}, cfg, { messageCount: messages.filter(m => m.role !== 'system').length, sessionTotal: stats.total });
  return messages;
}

// Parse respons GET /models (OpenAI-compatible): { data: [{id}, ...] }.
// Item string polos juga diterima. Helper murni — dipakai unit test.
function parseModelsResponse(j) {
  const arr = (j && Array.isArray(j.data)) ? j.data : [];
  return arr.map(m => (typeof m === 'string' ? m : m && m.id)).filter(Boolean);
}

// Ambil daftar model dari provider: GET {baseURL}/models, timeout 15 detik.
// provider: { baseURL, apiKey }. Error dilempar dengan pesan jelas (HTTP /
// timeout / jaringan) — pemanggil yang memutuskan fallback (ketik manual).
async function fetchModels(provider, { timeoutMs = 15000 } = {}) {
  const base = String((provider && provider.baseURL) || '').replace(/\/+$/, '');
  if (!base) throw new Error('baseURL provider kosong');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(base + '/models', {
      signal: ctrl.signal,
      headers: provider.apiKey ? { Authorization: 'Bearer ' + provider.apiKey } : {},
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`Timeout ${Math.round(timeoutMs / 1000)} detik mengambil daftar model dari ${base}`);
    const why = (e.cause && (e.cause.code || e.cause.message)) || e.message;
    throw new Error(`Tidak bisa menghubungi ${base} (${why})`);
  } finally { clearTimeout(timer); }
  if (!res.ok) throw new Error(`Provider HTTP ${res.status} saat mengambil /models dari ${base}`);
  return parseModelsResponse(await res.json());
}

async function listModels(cfg) {
  return fetchModels(cfg);
}

// --- /compact (v0.9.0) ---
// Bagi riwayat jadi { system, head, tail }: tail = maksimal 2 giliran
// terakhir UTUH (dipotong di batas pesan user supaya rantai tool tidak
// yatim), head = sisanya yang akan diringkas. Return null bila riwayat
// masih pendek (<= 2 giliran) — tidak ada yang layak diringkas.
function splitForCompact(messages) {
  const system = messages.filter(m => m.role === 'system');
  const rest = messages.filter(m => m.role !== 'system');
  const userIdx = [];
  rest.forEach((m, i) => { if (m.role === 'user') userIdx.push(i); });
  if (userIdx.length <= 2) return null;
  const cut = userIdx[userIdx.length - 2];
  if (cut <= 0) return null;
  return { system, head: rest.slice(0, cut), tail: rest.slice(cut) };
}

// Susun riwayat baru hasil compact: system + pesan ringkasan + ack singkat
// + tail utuh. Helper murni.
function buildCompacted(messages, summary) {
  const split = splitForCompact(messages);
  if (!split) return messages;
  return [
    ...split.system,
    { role: 'user', content: '[Ringkasan sesi sebelumnya — dibuat oleh /compact]\n' + String(summary).trim() },
    { role: 'assistant', content: 'Siap, saya lanjutkan berdasarkan ringkasan itu.' },
    ...split.tail,
  ];
}

// Estimasi kasar ukuran riwayat: jumlah pesan non-system + token (~char/4).
function historyStats(messages) {
  let chars = 0, count = 0;
  for (const m of messages) {
    if (m.role === 'system') continue;
    count++;
    if (typeof m.content === 'string') chars += m.content.length;
  }
  return { count, tokens: Math.ceil(chars / 4) };
}

const COMPACT_PROMPT = [
  'Ringkas percakapan antara user dan coding agent berikut ini dalam Bahasa Indonesia.',
  'Pertahankan: tujuan tugas, fakta penting, path file yang dibuat/diubah beserta isinya secara garis besar, keputusan yang sudah diambil, error penting, dan hal yang belum selesai.',
  'Buang: basa-basi, output tool yang panjang (cukup sebut hasilnya), dan pengulangan.',
  'Tulis sebagai catatan padat beberapa paragraf / poin. Jangan menambah informasi baru.',
].join(' ');

// Minta model aktif meringkas head riwayat (non-streaming). Return teks
// ringkasan; error dilempar (pemanggil membatalkan compact tanpa mengubah
// riwayat).
async function summarizeHistory(cfg, head) {
  const lines = [];
  for (const m of head) {
    if (m.role === 'user') lines.push('USER: ' + String(m.content || ''));
    else if (m.role === 'assistant') {
      let s = 'KEYA: ' + String(m.content || '');
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        s += ' [memanggil tool: ' + m.tool_calls.map(c => (c.function && c.function.name) || '?').join(', ') + ']';
      }
      lines.push(s);
    } else if (m.role === 'tool') lines.push('HASIL TOOL: ' + String(m.content || '').slice(0, 500));
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  let res;
  try {
    res = await fetchProvider(cfg, '/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {}) },
      body: JSON.stringify({
        model: cfg.model,
        stream: false,
        messages: [{ role: 'user', content: COMPACT_PROMPT + '\n\n--- TRANSKRIP ---\n' + lines.join('\n') }],
      }),
    });
  } finally { clearTimeout(timer); }
  if (!res.ok) throw new Error(`Provider HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  const content = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  return typeof content === 'string' ? content : '';
}

module.exports = { systemPrompt, runTurn, listModels, fetchModels, parseModelsResponse, splitForCompact, buildCompacted, historyStats, summarizeHistory, runBash, briefArgs, LinearRenderer, DIM, BOLD, RESET, CYAN };
