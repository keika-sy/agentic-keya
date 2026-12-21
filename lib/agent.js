'use strict';
const { str: strOrEmpty, AbortController, fetch, randomUUID } = require('./compat');
const fs = require('fs');
const path = require('path');
const { WRITE_TOOLS, WEB_TOOLS, DEFAULT_AGENT_TOOLS, TOOL_DEFS, toolDefsFor, execTool, summarize, runBash, readGuardedFile, isSecretPath, isExecPath, replaceLiteral } = require('./tools');
const { diffOps, changedOps } = require('./diff');
const { pushUndo } = require('./undo');
const { C, Spinner, Markdown, assistantLabel, LABEL_W, animEnabled, FRAMES, PEN_FRAMES, gradient, boxEnabled, boxWidth, boxTop, boxBottom, boxContentLines, turnDoneBox, miniDiffLines, visLen, clipStyled, strip, ansiChars } = require('./ui');
const { MarkdownStream, RawStream } = require('./markdown');
const skillsLib = require('./skills');
const rulesLib = require('./rules');
const costLib = require('./cost');
const checkpointLib = require('./checkpoint');
const askLib = require('./ask');
const agentsLib = require('./agents');
const hooksLib = require('./hooks');
const trustLib = require('./trust');
const mcpLib = require('./mcp');
const worktreeLib = require('./worktree');
const copy = require('./copy');
const { redactUrl, redactUrlsInText } = require('./redact');
const { sanitizeTerminalText } = require('./frontmatter');
const { applyEnvOverrides, resolveContextWindow } = require('./config');
const contextLib = require('./context');
const crypto = require('crypto');
const DIM = '\x1b[2m', BOLD = '\x1b[1m', RESET = '\x1b[0m', CYAN = '\x1b[36m';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// skillsResult (opsional): hasil discoverSkills — indeks ringkas nama +
// deskripsi masuk system prompt (progressive disclosure v0.18.0), isi
// penuh skill dimuat on-demand lewat tool load_skill.
function systemPrompt(cwd, skillsResult = null, opts = {}) {
  // Instruksi project AGENTS.md/KEYA.md = prompt pihak ketiga: hanya
  // dimuat bila terpercaya per hash (lib/trust, /trust instruksi/<file>),
  // maks 64KB per file. Pemanggil boleh menyerahkan blok siap pakai
  // lewat opts.instructionsText; tanpa itu cek trust sendiri di sini
  // (opts.home untuk isolasi test). Belum dipercaya = tidak dimuat.
  const extra = opts.instructionsText !== undefined
    ? String(opts.instructionsText || '')
    : trustLib.projectInstructionsText(cwd, { home: opts.home });
  return [
    'Kamu Agentic Keya, coding agent di terminal. Kerja di direktori project saat ini.',
    'Aturan: baca file dulu sebelum edit; edit minimal dan tepat sasaran; jangan mengarang isi file;',
    'pakai tools untuk semua aksi file/shell; setelah mengubah kode, verifikasi pakai bash (mis. node --check, test).',
    'Jawab ringkas dalam Bahasa Indonesia kecuali kode/istilah teknis. Kalau tugas selesai, rangkum perubahan + hasil verifikasi.',
    // Pertanyaan pilihan (v0.22.0): keputusan milik user ditanyakan lewat
    // menu centang/radio, bukan ditebak; yang bisa diputuskan sendiri
    // atau dicari lewat tool jangan ditanyakan.
    'Bila ada keputusan yang memang milik user (pilihan fitur, pendekatan, konfirmasi arah), tanya lewat tool ask_user: satu pertanyaan per panggilan, opsi konkret 2-8, multi:true hanya bila jawabannya memang boleh lebih dari satu. Jangan pakai ask_user untuk hal yang bisa kamu putuskan sendiri atau cari lewat tool lain. Bila user membatalkan / tidak ada terminal interaktif, lanjutkan tanpa mengarang jawaban user.',
    // Akses internet (v0.19.0): model harus tahu dia PUNYA tool web —
    // tanpa baris ini model menjawab "tidak punya akses internet".
    opts.webSearch === false ? '' :
      'Kamu PUNYA akses internet lewat tool web_search (cari di web) dan web_fetch (ambil isi halaman). ' +
      'Gunakan untuk info terkini, dokumentasi, atau mencari sumber skill/repo yang diminta user. ' +
      'Kutip URL sumber dalam jawabanmu. Bila tool web gagal, laporkan kegagalannya apa adanya — jangan mengarang hasil pencarian.',
    skillsLib.skillIndexPrompt(skillsResult),
    // Subagent (v0.27.0): delegasi tugas mandiri lewat spawn_agent;
    // indeks agent terpercaya dari pemanggil (opts.agentsText).
    opts.spawnAgent === false ? '' :
      'Kamu bisa mendelegasikan tugas mandiri ke subagent lewat tool spawn_agent (konteks bersih, hasil balik laporan akhir saja). Pakai untuk review/riset/cek yang berdiri sendiri; beri tugas yang lengkap karena anak tidak melihat percakapan ini.',
    opts.agentsText || '',
    // Rules selalu-aktif (v0.26.0): blok siap pakai dari lib/rules
    // (hanya rule terpercaya/global tanpa paths; pemanggil yang
    // menemukan + menyaringnya, di sini tinggal ditempel).
    opts.rulesText || '',
    extra,
  ].filter(Boolean).join('\n');
}

// Kategori izin untuk [a] auto: menjawab 'a' hanya menyalakan auto
// untuk kategori tool itu, bukan semua tool. gate.auto boolean lama
// tetap dihormati sebagai auto SEMUA kategori (kompatibilitas pemanggil
// lama); gate.autoCats (Set atau objek {kategori: true}) adalah bentuk
// per kategori.
function toolCategory(name, args = {}, cwd) {
  // Path eksekusi (v0.30.1) dicek paling dulu: menulis hook/MCP/agent/
  // git-hook tidak pernah tercakup auto tulis/rahasia.
  if ((name === 'write_file' || name === 'edit_file') && args && isExecPath(args.path, cwd)) return 'eksekusi';
  // File rahasia (temuan 56 + v0.30.1 realpath): read/grep/write/edit
  // ke .env/kunci (termasuk symlink nama netral) kategori izin sendiri
  // — [a] auto rahasia tidak menyalakan kategori lain, dan auto
  // tulis/bash/web tidak membuka rahasia.
  if (['read_file', 'grep_search', 'write_file', 'edit_file'].includes(name) && args && isSecretPath(args.path, cwd)) return 'rahasia';
  if (WEB_TOOLS.has(name)) return 'web';
  if (name === 'write_file' || name === 'edit_file') return 'tulis';
  if (name === 'bash') return 'bash';
  if (name === 'install_skill') return 'install';
  // Tool MCP (v0.29.0): server eksternal tidak bisa dibuktikan
  // read-only, kategori sendiri — [a] auto MCP tidak menyalakan
  // bash/tulis/web, dan sebaliknya.
  if (mcpLib.isMcpToolName(name)) return 'mcp';
  return null;
}
function autoFor(gate, category) {
  if (!gate || !category) return false;
  if (gate.auto) return true; // boolean lama = semua kategori
  const cats = gate.autoCats;
  if (cats instanceof Set) return cats.has(category);
  if (cats && typeof cats === 'object') return !!cats[category];
  return false;
}
function enableAutoCategory(gate, category) {
  if (!category) return;
  if (gate.autoCats instanceof Set) gate.autoCats.add(category);
  else if (gate.autoCats && typeof gate.autoCats === 'object') gate.autoCats[category] = true;
  else gate.autoCats = new Set([category]);
}
function cloneAutoCats(cats) {
  if (cats instanceof Set) return new Set(cats);
  if (cats && typeof cats === 'object') return { ...cats };
  return undefined;
}

// gate: { mode: 'ask'|'yolo'|'plan', interactive: bool,
//         ask: async (summary) => 'y'|'n'|'a',
//         auto: bool (lama, semua kategori), autoCats: Set|objek }
async function checkPermission(gate, name, args, cwd, signal = null) {
  // ask_user (v0.22.0) selalu boleh di semua mode: ini bertanya ke user,
  // bukan aksi — tidak perlu prompt izin untuk meminta keputusan user.
  if (name === 'ask_user') return true;
  const category = toolCategory(name, args, cwd);
  if (!category) return true;
  // Tool web mengakses internet (query/URL keluar perangkat) dan baca
  // file rahasia mengirim isinya ke provider, jadi mode plan TIDAK
  // bebas untuk keduanya: plan minta izin seperti ask, dan plan
  // non-interaktif menolak jujur. Tool tulis/bash/install di plan
  // tetap ditolak mutlak tanpa prompt — termasuk tulis file rahasia/
  // path eksekusi yang kategorinya bukan 'tulis'.
  if (gate.mode === 'plan' && category === 'mcp') {
    return `Ditolak: mode plan (hanya baca), tool MCP ${name} tidak diizinkan (server eksternal dianggap bisa mengubah apa pun).`;
  }
  if (gate.mode === 'plan' && (name === 'write_file' || name === 'edit_file')) {
    return `Ditolak: mode plan (hanya baca), tool ${name} tidak diizinkan.`;
  }
  if (gate.mode === 'plan' && !WEB_TOOLS.has(name) && category !== 'rahasia') {
    return `Ditolak: mode plan (hanya baca), tool ${name} tidak diizinkan.`;
  }
  // Path eksekusi (v0.30.1): selalu prompt khusus di mode ask — auto
  // kategori apa pun (termasuk gate.auto lama) tidak mencakupnya, dan
  // [a] tidak menyalakan auto untuknya. Yolo tetap yolo (pilihan
  // eksplisit user untuk sesi itu); plan sudah ditolak di atas.
  const execWrite = category === 'eksekusi';
  if (gate.mode === 'yolo') return true;
  if (!execWrite && autoFor(gate, category)) return true;
  if (!gate.interactive) {
    return category === 'rahasia'
      ? `Ditolak: ${name} ke file rahasia ${args && args.path ? args.path : ''} butuh izin kategori rahasia dan tidak ada terminal interaktif untuk bertanya.`
      : gate.mode === 'plan'
        ? `Ditolak: mode plan (hanya baca), tool ${name} butuh izin dan tidak ada terminal interaktif untuk bertanya. Jalankan interaktif atau dengan --yolo.`
        : `Ditolak: ${name} butuh izin. Di mode non-interaktif jalankan dengan --yolo.`;
  }
  // Ringkasan menyebut cakupan [a] supaya label prompt jujur: auto
  // hanya untuk kategori ini. Path eksekusi tanpa [a]: sekali ini saja.
  const summary = summarize(name, args, cwd) + (execWrite
    ? '\n— path eksekusi: ' + copy.onceOnlyText().slice(2) + '; auto kategori apa pun tidak mencakupnya'
    : '\n' + copy.autoScopeText(category));
  const ans = await gate.ask(summary, signal, { autoCategory: execWrite ? null : category });
  if (ans === 'a') { if (!execWrite) enableAutoCategory(gate, category); return true; }
  if (ans === 'y') return true;
  return 'Ditolak oleh user.';
}

async function fetchProvider(cfg, path, opts) {
  try { return await fetch(cfg.baseURL + path, opts); }
  catch (e) {
    if (e.name === 'AbortError') throw e;
    const why = (e.cause && (e.cause.code || e.cause.message)) || e.message;
    const err = new Error(copy.providerNetworkText(redactUrl(cfg.baseURL), redactUrlsInText(why)));
    err.transient = true; // kegagalan jaringan: layak retry terbatas (temuan 26)
    err.causeCode = (e.cause && e.cause.code) || e.code || null;
    throw err;
  }
}

// Saring bocoran reasoning BERPENANDA dari content (v0.15.0): blok
// <think>...</think>, <thinking>...</thinking>, <reasoning>...</reasoning>
// (case-insensitive, ber-atribut, bersarang; hanya di awal baris di
// luar blok kode — contoh tag di tengah teks sah dipertahankan)
// dibuang dari tampilan DAN riwayat (mengirimnya balik tiap giliran hanya
// membakar token; reasoning_content terpisah tidak disentuh). Baris
// pembuka TANPA penanda (mis. "cold coffee, warm LO...") TIDAK ditebak —
// membuang teks sah lebih buruk. Streaming-safe: tag yang terpotong antar
// chunk ditahan di buffer sampai jelas. Teks yang dibuang dikumpulkan di
// .stripped (fallback bila content jadi kosong total).
const THINK_TAGS = ['think', 'thinking', 'reasoning'];
// Tag pembuka/penutup: case-insensitive (<THINK>), boleh ber-atribut
// (<think type="x">). Grup 1 = '/' penutup, grup 2 = nama tag.
const THINK_TAG_RE = /<(\/?)(think|thinking|reasoning)(?:\s[^>]*)?\s*\/?>/i;
// Ekor buffer yang mungkin awal tag terpotong antar chunk.
const THINK_PARTIAL_RE = /<\/?(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?)?)?|r(?:e(?:a(?:s(?:o(?:n(?:i(?:n(?:g)?)?)?)?)?)?)?)?)?(?:\s[^>]*)?$/i;
class ThinkStripper {
  constructor() {
    this.buf = '';
    this.stack = [];       // tag reasoning bersarang yang sedang terbuka
    this.stripped = '';
    this.atLineStart = true; // hanya spasi sejak awal stream/baris terakhir yang ter-emit
    this.inFence = false;    // di dalam blok kode ``` : contoh tag = teks sah
    this.lastChar = '';      // karakter terakhir yang ter-emit (konteks tag berikutnya)
  }
  get inside() { return this.stack.length ? this.stack[this.stack.length - 1] : null; }
  // Perbarui atLineStart/inFence dari teks yang di-emit ke user.
  _track(text, state = this) {
    if (text) state.lastChar = text[text.length - 1];
    let rest = text;
    for (;;) {
      const nl = rest.indexOf('\n');
      if (nl < 0) {
        if (!/^\s*$/.test(rest)) state.atLineStart = false;
        return state;
      }
      const line = rest.slice(0, nl);
      // Baris pagar kode: ``` di awal baris (boleh indent) membuka/menutup fence.
      if (/^\s*```/.test(line)) state.inFence = !state.inFence;
      state.atLineStart = true;
      rest = rest.slice(nl + 1);
    }
  }
  // Apakah kandidat tag di posisi idx dalam buf layak dibuang: hanya
  // bila di awal baris (sesudah spasi saja) dan di luar blok kode.
  // Contoh tag di tengah kalimat ("pakai <think>...</think> untuk…")
  // adalah teks sah dan dipertahankan (temuan 29).
  _eligible(before) {
    const sim = { atLineStart: this.atLineStart, inFence: this.inFence, lastChar: this.lastChar };
    this._track(before, sim);
    if (sim.inFence) return false;
    if (sim.atLineStart) return true;
    // Tag menempel langsung sesudah teks tanpa spasi ("A<think>…")
    // adalah bocoran; sesudah spasi di tengah kalimat adalah contoh
    // yang dibicarakan, dipertahankan.
    return !!sim.lastChar && !/\s/.test(sim.lastChar);
  }
  push(chunk) {
    this.buf += String(chunk);
    let out = '';
    const emit = (text) => { if (text) { this._track(text); out += text; } };
    for (;;) {
      if (this.stack.length) {
        const m = THINK_TAG_RE.exec(this.buf);
        if (!m) {
          // Tahan ekor yang mungkin tag terpotong; sisanya reasoning.
          const lt = this.buf.lastIndexOf('<');
          const hold = lt >= 0 && THINK_PARTIAL_RE.test(this.buf.slice(lt)) ? this.buf.length - lt : 0;
          this.stripped += this.buf.slice(0, this.buf.length - hold);
          this.buf = this.buf.slice(this.buf.length - hold);
          break;
        }
        this.stripped += this.buf.slice(0, m.index);
        const tag = m[2].toLowerCase();
        const selfClose = /\/>$/.test(m[0]);
        if (m[1] === '/') {
          const at = this.stack.lastIndexOf(tag);
          if (at >= 0) this.stack.length = at; // tutup tag ini + yang bersarang di dalamnya
          // Penutup yatim di dalam blok: ikut dibuang sebagai reasoning.
        } else if (!selfClose) this.stack.push(tag); // nesting
        this.buf = this.buf.slice(m.index + m[0].length);
        if (!this.stack.length) this.atLineStart = true; // blok selesai: baris berikut segar
        continue;
      }
      const m = THINK_TAG_RE.exec(this.buf);
      if (!m) {
        // Tahan ekor yang mungkin awal tag pembuka terpotong — hanya
        // bila posisinya layak (awal baris, luar fence); kalau tidak,
        // itu teks biasa dan langsung di-emit.
        const lt = this.buf.lastIndexOf('<');
        if (lt >= 0 && THINK_PARTIAL_RE.test(this.buf.slice(lt)) && this._eligible(this.buf.slice(0, lt))) {
          emit(this.buf.slice(0, lt));
          this.buf = this.buf.slice(lt);
        } else {
          emit(this.buf);
          this.buf = '';
        }
        break;
      }
      const selfClose = /\/>$/.test(m[0]);
      if (m[1] === '/' || selfClose || !this._eligible(this.buf.slice(0, m.index))) {
        // Penutup yatim / self-closing / contoh tengah teks: teks sah.
        emit(this.buf.slice(0, m.index + m[0].length));
        this.buf = this.buf.slice(m.index + m[0].length);
        continue;
      }
      emit(this.buf.slice(0, m.index));
      this.buf = this.buf.slice(m.index + m[0].length);
      this.stack.push(m[2].toLowerCase());
    }
    return out;
  }
  flush() {
    // Sisa buffer: di dalam blok think yang tak tertutup = reasoning, buang;
    // di luar = teks biasa (termasuk '<thi' yang ternyata bukan tag).
    const rest = this.buf;
    this.buf = '';
    if (this.stack.length) { this.stripped += rest; this.stack = []; return ''; }
    return rest;
  }
}
function stripThinkBlocks(text) {
  const s = new ThinkStripper();
  return s.push(strOrEmpty(text)) + s.flush();
}

// Batas streaming (temuan 60): provider rusak/jahat tidak boleh
// menumbuhkan buffer tanpa batas di HP. Baris SSE tanpa newline,
// konten/reasoning, dan argumen tool semuanya dicap; melewati cap =
// error jujur, bukan OOM. Timeout absolut membatasi total satu
// respons streaming walau data terus menetes (timeout diam saja bisa
// ditahan selamanya oleh tetesan berkala).
const STREAM_LINE_MAX = 1024 * 1024;        // satu baris SSE maks 1MB
const STREAM_CONTENT_MAX = 4 * 1024 * 1024; // konten + reasoning maks 4MB
const STREAM_ARGS_MAX = 4 * 1024 * 1024;    // argumen satu tool call maks 4MB
const STREAM_ARGS_TOTAL_MAX = 8 * 1024 * 1024; // total argumen semua call
const STREAM_TOTAL_MAX = 16 * 1024 * 1024;  // total byte mentah satu respons
function streamTooLarge(what, max) {
  const err = new Error(`Respons provider melebihi batas streaming: ${what} > ${copy.fmtBytes(max)} — dihentikan supaya tidak kehabisan memori. Coba lagi atau ganti /model.`);
  err.name = 'StreamTooLargeError';
  err.code = 'KEYA_STREAM_TOO_LARGE';
  return err;
}

// Retry provider transien (temuan 26): 408/425/429/5xx + kegagalan
// jaringan di-retry terbatas dengan backoff; Retry-After provider
// dihormati (dibatasi 30 detik supaya tidak menggantung sesi);
// 4xx permanen lain (400/401/403/404...) tidak di-retry. Retry hanya
// sebelum teks apa pun tampil ke user — sesudah streaming jalan,
// mengulang akan menggandakan output. Ctrl+C membatalkan tunggu.
function parseRetryAfterMs(value, now = Date.now()) {
  if (value == null || value === '') return null;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
  const when = Date.parse(String(value));
  if (Number.isFinite(when)) return Math.max(0, when - now);
  return null;
}
function isTransientProviderError(e) {
  if (!e || e.name === 'AbortError') return false;
  if (e.name === 'IdleTimeoutError' || e.name === 'StreamTimeoutError' ||
      e.name === 'StreamTooLargeError') return false;
  if (typeof e.status === 'number') {
    return e.status === 408 || e.status === 425 || e.status === 429 || e.status >= 500;
  }
  return !!e.transient;
}
function isContextFullError(e) {
  if (!e) return false;
  const text = String(e.message || '');
  return /context.{0,30}(length|window|limit|full|exceed|too (long|large))|maximum context|too many tokens|prompt is too long|input.{0,20}too (long|large)|context_length_exceeded/i.test(text);
}
function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      const e = new Error('Dibatalkan oleh user (Ctrl+C).'); e.name = 'AbortError';
      reject(e); return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const e = new Error('Dibatalkan oleh user (Ctrl+C).'); e.name = 'AbortError';
      reject(e);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function streamChat(cfg, messages, opts = {}) {
  const maxRetriesRaw = opts.retryMax != null ? Number(opts.retryMax)
    : cfg.retryMax != null ? Number(cfg.retryMax)
    : parseInt(process.env.KEYA_RETRY_MAX, 10);
  const maxRetries = Number.isFinite(maxRetriesRaw)
    ? Math.max(0, Math.min(5, Math.floor(maxRetriesRaw))) : 3;
  const baseRaw = cfg.retryBaseMs != null ? Number(cfg.retryBaseMs)
    : parseInt(process.env.KEYA_RETRY_BASE_MS, 10);
  const baseMs = Number.isFinite(baseRaw) && baseRaw >= 0 ? baseRaw : 500;
  let emitted = false;
  const onText = opts.onText
    ? (t) => { emitted = true; opts.onText(t); }
    : undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      return await streamChatOnce(cfg, messages, { ...opts, onText });
    } catch (e) {
      const canRetry = attempt < maxRetries && !emitted &&
        !(opts.signal && opts.signal.aborted) && isTransientProviderError(e);
      if (!canRetry) throw e;
      const backoff = baseMs * Math.pow(2, attempt) +
        (baseMs > 0 ? Math.floor(Math.random() * Math.min(250, baseMs)) : 0);
      const delayMs = Math.min(30000,
        e.retryAfterMs != null ? e.retryAfterMs : backoff);
      if (typeof opts.onRetry === 'function') {
        try {
          opts.onRetry({
            attempt: attempt + 1, maxRetries, delayMs,
            status: e.status || null, message: e.message,
          });
        } catch {}
      }
      await abortableSleep(delayMs, opts.signal || null);
    }
  }
}

async function streamChatOnce(cfg, messages, { signal, onText, toolDefs } = {}) {
  // Timeout diam (inactivity): provider stall = tidak ada chunk data sama sekali.
  // Default 60 dtk, override KEYA_IDLE_TIMEOUT_MS (dipakai test mock).
  const parsedIdle = parseInt(process.env.KEYA_IDLE_TIMEOUT_MS, 10);
  const idleMs = parsedIdle > 0 ? parsedIdle : 60000;
  // Timeout absolut satu respons (temuan 60): default 15 menit,
  // override KEYA_STREAM_TIMEOUT_MS.
  const parsedAbs = parseInt(process.env.KEYA_STREAM_TIMEOUT_MS, 10);
  const absMs = parsedAbs > 0 ? parsedAbs : 15 * 60 * 1000;
  const ctrl = new AbortController();
  let timedOut = false;
  let absTimedOut = false;
  let idleTimer = null;
  const absTimer = setTimeout(() => { absTimedOut = true; ctrl.abort(); }, absMs);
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
    const defs = toolDefs || toolDefsFor(cfg);
    const res = await fetchProvider(cfg, '/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {}) },
      body: JSON.stringify({
        model: cfg.model, messages, tools: defs.length ? defs : undefined, stream: true,
        stream_options: { include_usage: true },
      }),
    });
    if (!res.ok) {
      // Body error dibaca berbatas (temuan 60): provider yang membalas
      // error raksasa tidak dimuat utuh ke memori.
      let errText = '';
      try {
        const er = res.body.getReader();
        const dec = new TextDecoder();
        while (errText.length < 4096) {
          const { done, value } = await er.read();
          if (done) break;
          errText += dec.decode(value, { stream: true });
        }
        try { await er.cancel(); } catch {}
      } catch { /* body error tidak terbaca: status saja yang dilaporkan */ }
      const err = new Error(copy.providerErrorText(res.status, redactUrlsInText(errText.slice(0, 400)), { model: cfg.model }));
      err.status = res.status;
      err.retryAfterMs = parseRetryAfterMs(
        res.headers && typeof res.headers.get === 'function'
          ? res.headers.get('retry-after') : null);
      throw err;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '', content = '', reasoning = '', usage = null;
    let rawBytes = 0, contentBytes = 0, argsBytes = 0;
    const stripper = cfg.stripReasoning === false ? null : new ThinkStripper();
    // Map, bukan objek polos (temuan 8): index "__proto__" dari
    // provider dulu mengubah prototipe peta dan tool call-nya hilang.
    const toolCalls = new Map(); // kunci slot -> {id, name, arguments}
    // Provider yang mengomit `index` di delta tool_calls (audit R5): delta
    // tanpa index masuk slot anonim BERJALAN — slot baru dibuka bila delta
    // membawa id, atau nama baru sesudah slot lama sudah bernama + berargumen.
    // Tanpa ini semua delta menyatu di slot "undefined" dan nama tool
    // terkonkatenasi ("bashbash") -> "tool tidak dikenal".
    let anonSeq = 0, anonSlot = null;
    let sawData = false;
    let nonSseText = ''; // respons bukan SSE dikumpulkan terbatas (temuan 33)
    const applyDelta = (delta) => {
      if (!delta || typeof delta !== 'object') return;
      if (delta.content) {
        contentBytes += String(delta.content).length;
        if (contentBytes > STREAM_CONTENT_MAX) throw streamTooLarge('konten jawaban', STREAM_CONTENT_MAX);
        const clean = stripper ? stripper.push(delta.content) : delta.content;
        if (clean) { content += clean; if (onText) onText(clean); }
      }
      // Model gateway/reasoning (GLM dll) sering cuma ngirim reasoning_content.
      // Diakumulasi terpisah; TIDAK ditampilkan live (lihat fallback di runTurn).
      const rc = delta.reasoning_content || delta.reasoning;
      if (rc) {
        contentBytes += String(rc).length;
        if (contentBytes > STREAM_CONTENT_MAX) throw streamTooLarge('konten+reasoning jawaban', STREAM_CONTENT_MAX);
        reasoning += rc;
      }
      for (const tc of delta.tool_calls || []) {
        if (!tc || typeof tc !== 'object') continue;
        let slot;
        if (tc.index != null) {
          const key = String(tc.index);
          slot = toolCalls.get(key);
          if (!slot) { slot = { id: '', name: '', arguments: '' }; toolCalls.set(key, slot); }
        } else {
          const fnName = tc.function && tc.function.name;
          const startsNew = !!tc.id || !!(fnName && anonSlot && anonSlot.name && anonSlot.arguments);
          if (!anonSlot || startsNew) {
            anonSlot = { id: '', name: '', arguments: '' };
            toolCalls.set('anon' + (anonSeq++), anonSlot);
          }
          slot = anonSlot;
        }
        if (tc.id) slot.id = tc.id;
        if (tc.function && tc.function.name) {
          // Nama bisa datang terpotong ("ba"+"sh") atau utuh berulang di
          // tiap delta — gabung hanya bila beda dari yang sudah terkumpul.
          if (!slot.name) slot.name = tc.function.name;
          else if (tc.function.name !== slot.name) slot.name += tc.function.name;
        }
        if (tc.function && tc.function.arguments != null && tc.function.arguments !== '') {
          // Argumen non-string (objek dari provider non-standar)
          // diserialkan, bukan "[object Object]".
          const argText = typeof tc.function.arguments === 'string'
            ? tc.function.arguments : JSON.stringify(tc.function.arguments);
          const add = argText.length;
          if (slot.arguments.length + add > STREAM_ARGS_MAX) throw streamTooLarge('argumen satu tool call', STREAM_ARGS_MAX);
          argsBytes += add;
          if (argsBytes > STREAM_ARGS_TOTAL_MAX) throw streamTooLarge('total argumen tool', STREAM_ARGS_TOTAL_MAX);
          slot.arguments += argText;
        }
      }
    };
    const processLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      if (!line.startsWith('data:')) {
        if (nonSseText.length < 65536) nonSseText += line + '\n';
        return;
      }
      sawData = true;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      let chunk; try { chunk = JSON.parse(data); } catch { return; }
      if (!chunk || typeof chunk !== 'object') return;
      if (chunk.usage) usage = chunk.usage;
      const choice = chunk.choices && chunk.choices[0];
      applyDelta(choice && (choice.delta || choice.message));
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      armIdle(); // ada data masuk -> reset timer diam
      rawBytes += value ? value.length : 0;
      if (rawBytes > STREAM_TOTAL_MAX) { try { await reader.cancel(); } catch {} throw streamTooLarge('total data respons', STREAM_TOTAL_MAX); }
      buf += decoder.decode(value, { stream: true });
      if (buf.length > STREAM_LINE_MAX && !buf.includes('\n')) {
        try { await reader.cancel(); } catch {}
        throw streamTooLarge('satu baris SSE tanpa newline', STREAM_LINE_MAX);
      }
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        if (idx > STREAM_LINE_MAX) throw streamTooLarge('satu baris SSE', STREAM_LINE_MAX);
        const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
        processLine(line);
      }
    }
    // Baris terakhir tanpa newline penutup tidak boleh hilang
    // (temuan 33): sisa buffer + sisa decoder diproses sebagai baris.
    buf += decoder.decode();
    if (buf.trim()) {
      if (buf.length > STREAM_LINE_MAX) throw streamTooLarge('satu baris SSE', STREAM_LINE_MAX);
      processLine(buf);
      buf = '';
    }
    if (!sawData) {
      // Respons non-SSE (temuan 33): provider/gateway yang mengabaikan
      // stream:true dan membalas JSON utuh tetap dipakai; selain itu
      // error jelas, bukan "membalas kosong" yang membingungkan.
      let parsed = null;
      try { parsed = JSON.parse(nonSseText.trim()); } catch {}
      const choice = parsed && parsed.choices && parsed.choices[0];
      const message = choice && (choice.message || choice.delta);
      if (message) {
        if (parsed.usage) usage = parsed.usage;
        applyDelta(message);
      } else {
        const ctype = (res.headers && typeof res.headers.get === 'function' &&
          res.headers.get('content-type')) || 'tidak diketahui';
        const snippet = nonSseText.trim().replace(/\s+/g, ' ').slice(0, 200);
        const err = new Error(
          `Provider membalas bukan SSE (HTTP ${res.status}, content-type ${ctype})` +
          (snippet ? `: ${snippet}` : ' dengan body kosong') +
          ' — endpoint ini mungkin bukan chat completions OpenAI-compatible, atau gateway-nya menolak streaming. Periksa alamat API (baseURL) dan model.');
        err.code = 'KEYA_NON_SSE';
        err.status = res.status;
        throw err;
      }
    }
    if (stripper) {
      const tail = stripper.flush();
      if (tail) { content += tail; if (onText) onText(tail); }
    }
    const calls = [...toolCalls.values()].filter(c => c.name);
    return { content, reasoning, strippedThink: stripper ? stripper.stripped : '', toolCalls: calls, usage };
  } catch (e) {
    if (absTimedOut) {
      const secs = Math.round(absMs / 1000);
      const err = new Error(`Respons provider melewati batas waktu absolut ${copy.fmtInt(secs)} detik (model ${cfg.model}) — streaming dihentikan. Coba lagi atau ganti /model.`);
      err.name = 'StreamTimeoutError';
      err.code = 'KEYA_STREAM_TIMEOUT';
      throw err;
    }
    if (timedOut) {
      // Dibedakan dari Ctrl+C user (AbortError polos): ini error provider.
      const secs = Math.round(idleMs / 1000);
      const err = new Error(`Provider tidak mengirim data selama ${copy.fmtInt(secs)} detik (model ${cfg.model}) — server provider kemungkinan macet, coba lagi atau ganti /model.`);
      err.name = 'IdleTimeoutError';
      err.code = 'KEYA_IDLE_TIMEOUT';
      throw err;
    }
    throw e;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    clearTimeout(absTimer);
    if (signal) signal.removeEventListener('abort', onUserAbort);
  }
}

// Angka format id-ID: 39616 -> "39.616"
function fmtNum(n) { return copy.fmtInt(n); }

// Ringkasan argumen tool satu baris, maks ~44 char (field penting saja).
// Tidak pernah "{}" kosong: list_dir tanpa path -> ".", tool tanpa argumen
// bermakna -> '' (pemanggil tidak menampilkan kurung sama sekali).
// Teks ringkasan tree dibersihkan dari ANSI/kontrol/tab: output tool atau
// argumen yang membawa escape/tab lebar tampilnya tidak terhitung pasti
// dan bisa menembus border kotak (screenshot HP 18 Des).
function cleanTreeText(s) {
  return sanitizeTerminalText(s).replace(/\t/g, '  ').replace(/\r/g, '');
}

function briefArgs(name, args) {
  args = args || {};
  let v;
  if (name === 'bash') {
    v = String(args.command || '');
    // Awalan "cd <dir> &&" bukan isi perintahnya — ringkasan tree mulai
    // dari program yang bermakna (detail penuh tetap di kotak izin).
    let prev;
    do { prev = v; v = v.replace(/^\s*cd\s+(?:"[^"]+"|'[^']+'|\S+)\s*(?:&&|;)\s*/, ''); } while (v !== prev);
  }
  else if (name === 'load_skill') v = args.name ? String(args.name) : '';
  else if (name === 'install_skill') v = args.source ? String(args.source) : '';
  else if (name === 'list_skills') v = '';
  else if (name === 'web_search') v = args.query ? `"${args.query}"` : '';
  else if (name === 'web_fetch') v = args.url ? String(args.url) : '';
  else if (name === 'ask_user') v = args.question ? String(args.question) : '';
  else if (name === 'spawn_agent') v = (args.agent ? args.agent + ': ' : '') + (args.isolation ? '[' + args.isolation + '] ' : '') + String(args.task || '');
  else if (name === 'list_dir') v = args.path ? String(args.path) : '.';
  else if (args.path) v = String(args.path);
  else if (args.pattern) v = String(args.pattern);
  else {
    const keys = Object.keys(args).filter(k => args[k] !== '' && args[k] != null);
    v = keys.length ? JSON.stringify(args) : '';
  }
  v = cleanTreeText(v).replace(/\s+/g, ' ').trim();
  if (v === '{}') v = '';
  return cutWord(v, 44);
}

// --- Tree eksekusi (v0.10.0) — helper murni, dipakai unit test ---
// Hitung baris +/- dari dua versi teks memakai ops diff yang sama dengan
// tampilan diff izin. max: Infinity supaya penghitungan tidak terpotong
// batas tampilan diffOps (semua op perubahan selalu terhitung).
function diffStat(oldStr, newStr) {
  let add = 0, del = 0;
  for (const op of diffOps(oldStr === null || oldStr === undefined ? '' : oldStr, newStr === null || newStr === undefined ? '' : newStr, { max: Infinity })) {
    if (op.t === '+') add++;
    else if (op.t === '-') del++;
  }
  return { add, del };
}

// Kode exit bash dari penanda "[exit] X" yang ditambahkan runBash di akhir
// output (hanya muncul bila proses gagal/timeout). null = tidak ada penanda.
function bashExit(result) {
  const m = strOrEmpty(result).match(/\[exit\] (\S+)\s*$/);
  return m ? m[1] : null;
}

// Potong ke maks n kolom dengan … — utamakan batas kata terakhir yang
// masih wajar (>= 60% batas) supaya ringkasan tidak terbelah di tengah
// kata; token tunggal raksasa tetap dipotong paksa.
function cutWord(s, n) {
  s = String(s);
  if (s.length <= n) return s;
  const head = s.slice(0, n - 1);
  const sp = head.lastIndexOf(' ');
  return (sp >= Math.floor(n * 0.6) ? head.slice(0, sp) : head) + '…';
}
const cutLine = cutWord;

// Pecah isi file jadi baris: newline di akhir = terminator baris terakhir,
// bukan baris kosong ekstra ('' = 0 baris, 'a\n' = 1 baris).
function splitLines(s) {
  const str = strOrEmpty(s);
  if (str === '') return [];
  const parts = str.split('\n');
  if (parts[parts.length - 1] === '') parts.pop();
  return parts;
}

// Data mini-diff isi baris berubah untuk tree (v0.21.0): sesudah
// write/edit SUKSES, baris −/+ yang berubah ditampilkan di bawah anak
// "+n −n baris" (maks maxLines, sisanya dihitung di hidden untuk penanda
// "… +N baris lain"). Return { lines: ['- x','+ y'], hidden, path } atau
// null: bukan write/edit, maxLines 0, tidak ada perubahan, atau isi
// biner/bukan teks (kontrol selain tab/newline) — hitungan saja.
// File baru: baris awal isi sebagai '+'. Edit: diff LCS isi penuh bila
// oldContent tersedia, selain itu diff potongan old/new_string.
function diffOpsFor(name, args, meta = {}) {
  args = args || {};
  if (name !== 'write_file' && name !== 'edit_file') return null;
  let oldStr = null, newStr = '';
  if (name === 'write_file') {
    newStr = strOrEmpty(args.content);
    oldStr = meta.oldContent == null ? null : String(meta.oldContent);
  } else {
    let oldS = strOrEmpty(args.old_string), newS = strOrEmpty(args.new_string);
    const old = meta.oldContent;
    if (old != null && oldS !== '' && String(old).split(oldS).length - 1 === 1) {
      newS = replaceLiteral(String(old), oldS, newS); oldS = String(old);
    }
    oldStr = oldS; newStr = newS;
  }
  const binary = (s) => s != null && /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s);
  if (binary(oldStr) || binary(newStr)) return null;
  const ops = oldStr == null
    ? splitLines(newStr).map(s => ({ t: '+', s }))
    : changedOps(splitLines(oldStr), splitLines(newStr));
  if (!ops.length) return null;
  return { ops, path: args.path };
}

function treeDiffData(name, args, meta = {}, maxLines = 10) {
  const max = Math.floor(Number(maxLines));
  if (!(max > 0)) return null;
  const d = diffOpsFor(name, args, meta);
  if (!d) return null;
  const shown = d.ops.slice(0, Math.min(max, 100));
  return {
    lines: shown.map(op => op.t + ' ' + op.s),
    hidden: d.ops.length - shown.length,
    path: d.path,
  };
}

// Diff PENUH satu write/edit untuk /expand (v0.23.0): semua baris
// berubah tanpa batas mini-diff, disimpan renderer di store sesi
// (giliran terakhir yang mengubah file). null = bukan write/edit,
// tidak ada perubahan, atau biner.
// Batas diff /expand (temuan 28): file raksasa tidak boleh menahan
// memori sesi / membanjiri terminal tanpa batas. Baris + byte dibatasi,
// sisanya dihitung di hidden dan ditandai jujur saat render.
const EXPAND_MAX_LINES = 2000;
const EXPAND_MAX_BYTES = 256 * 1024;
function capExpandLines(lines) {
  const out = [];
  let bytes = 0;
  let truncated = false;
  for (const line of lines || []) {
    if (out.length >= EXPAND_MAX_LINES) break;
    let l = String(line);
    const room = EXPAND_MAX_BYTES - bytes;
    if (room <= 0) break;
    if (l.length > room) { l = l.slice(0, Math.max(0, room - 1)) + '…'; truncated = true; }
    out.push(l);
    bytes += l.length + 1;
    if (l.length >= room) break;
  }
  return { lines: out, hidden: Math.max(0, (lines || []).length - out.length), truncated };
}
function expandDiffData(name, args, meta = {}) {
  const d = diffOpsFor(name, args, meta);
  if (!d) return null;
  let add = 0, del = 0;
  for (const op of d.ops) { if (op.t === '+') add++; else del++; }
  const capped = capExpandLines(d.ops.map(op => op.t + ' ' + op.s));
  return { path: d.path, lines: capped.lines, add, del, hidden: capped.hidden, truncated: capped.truncated };
}
// Gabung diff /expand edit berikutnya ke entri file yang sama, tetap
// dalam batas baris/byte (renderer linear + TUI memakai ini).
function mergeExpandDiff(prev, full) {
  const capped = capExpandLines([...(prev.lines || []), ...(full.lines || [])]);
  prev.lines = capped.lines;
  prev.hidden = (prev.hidden || 0) + (full.hidden || 0) + capped.hidden;
  prev.truncated = !!(prev.truncated || full.truncated || capped.truncated);
  prev.add += full.add; prev.del += full.del;
  return prev;
}

// Penanda sisa mini-diff + petunjuk expand. Klik mouse SENGAJA tidak
// dipakai: SGR mouse reporting di Termux menyuntikkan escape sequence
// ke readline (mengotori baris input) dan mematikan seleksi teks/scroll
// sentuh selama aktif — risikonya tidak sebanding; /expand cukup.
// Teks memendek di lebar sempit supaya petunjuknya tidak ikut terpotong.
function hiddenDiffMarker(hidden, avail = 80) {
  const full = `… +${copy.fmtInt(hidden)} baris tersembunyi · /expand untuk diff penuh`;
  if (full.length <= avail) return full;
  const short = `… +${copy.fmtInt(hidden)} tersembunyi · /expand`;
  return short.length <= avail ? short : `… +${copy.fmtInt(hidden)} · /expand`;
}

// Render diff penuh tersimpan untuk slash /expand [file]: kepala per
// file (nama + +n −n) lalu semua baris berubah, format mini-diff sama
// (simbol +/− berwarna saja, syntax highlight). filter menyaring path
// persis / basename / substring. Kosong/tidak ketemu = pesan jujur.
function expandDiffText(diffs, filter, opts = {}) {
  const list = Array.isArray(diffs) ? diffs : [];
  if (!list.length) {
    return '[expand] belum ada perubahan file di giliran terakhir sesi ini — diff hanya tersimpan selama sesi berjalan, sesi baru mulai kosong.';
  }
  let picked = list;
  const f = String(filter || '').trim();
  if (f) {
    const lf = f.toLowerCase();
    picked = list.filter(d => {
      const p = String(d.path || '');
      return p.toLowerCase() === lf || p.split('/').pop().toLowerCase() === lf || p.toLowerCase().includes(lf);
    });
    if (!picked.length) {
      return `[expand] tidak ada diff untuk "${f}" di giliran terakhir. File berubah: ${list.map(d => d.path).join(', ')}`;
    }
  }
  const width = Math.max(10, Math.floor(opts.width) || 80);
  // Batas total render juga ditegakkan di sini (data lama/gabungan
  // bisa melewati batas per-file): baris yang tidak tampil ditandai.
  let budget = EXPAND_MAX_LINES;
  return picked.map(d => {
    const head = `${d.path} · +${d.add} −${d.del} baris`;
    const capped = capExpandLines(d.lines || []);
    const shown = capped.lines.slice(0, Math.max(0, budget));
    budget -= shown.length;
    const hidden = (d.hidden || 0) + capped.hidden + (capped.lines.length - shown.length);
    const lines = miniDiffLines(shown, width, {
      path: d.path, syntax: opts.syntax, plain: opts.plain,
      color: opts.plain ? false : opts.color, pad: opts.pad,
    });
    if (hidden > 0 || d.truncated || capped.truncated) lines.push(`… ${copy.fmtInt(hidden)} baris diff tersembunyi tidak ditampilkan${d.truncated || capped.truncated ? ' + baris sangat panjang dipotong' : ''} (batas /expand ${copy.fmtInt(EXPAND_MAX_LINES)} baris / ${copy.fmtBytes(EXPAND_MAX_BYTES)} per file)`);
    return [opts.plain ? head : C.bold(head), ...lines].join('\n');
  }).join('\n\n');
}

// Anak ringkasan satu baris untuk baris tool di pohon eksekusi, diturunkan
// dari HASIL tool (dan args/meta) — null bila tidak ada data yang layak.
// meta.oldContent: isi file sebelum write/edit (dibaca runTurn untuk undo).
// Tool gagal: baris pertama pesan error (bash gagal: info exit-nya).
function toolChild(name, args, result, isErr, meta = {}) {
  args = args || {};
  const res = strOrEmpty(result);
  const lines = res.split('\n').map(l => cleanTreeText(l).trim()).filter(Boolean);
  if (name === 'bash') {
    const bx = bashExit(res);
    const out = lines.filter(l => !/^\[exit\] /.test(l) && l !== '(tidak ada output)');
    const last = out[out.length - 1];
    if (bx != null && bx !== '0') return last ? cutLine(last, 48) + ` (kode keluar ${bx})` : `kode keluar ${bx}`;
    if (isErr) return lines.length ? cutLine(lines[0], 100) : null;
    return last ? cutLine(last, 60) : null;
  }
  if (isErr) return lines.length ? cutLine(lines[0], 100) : null;
  switch (name) {
    case 'write_file': {
      if (meta.oldContentUnknown) return 'isi lama tidak terbaca';
      const content = strOrEmpty(args.content);
      if (meta.oldContent == null) {
        return `+${splitLines(content).length} −0 baris`;
      }
      const { add, del } = diffStat(meta.oldContent, content);
      return `+${add} −${del} baris`;
    }
    case 'edit_file': {
      if (meta.oldContentUnknown) return 'isi lama tidak terbaca';
      let oldS = args.old_string === null || args.old_string === undefined ? '' : args.old_string, newS = args.new_string === null || args.new_string === undefined ? '' : args.new_string;
      const old = meta.oldContent;
      if (old != null && String(old).split(oldS).length - 1 === 1) {
        newS = replaceLiteral(String(old), oldS, newS); oldS = String(old); // literal: pola $ aman (K1)
      }
      const { add, del } = diffStat(oldS, newS);
      return `+${add} −${del} baris`;
    }
    case 'read_file': {
      if (res.startsWith('[sudah dibaca')) return 'cache — isi tidak diulang';
      const m = res.match(/^\[read_file: .* baris (\d+)–(\d+)/);
      if (m) return `${Number(m[2]) - Number(m[1]) + 1} baris`;
      return `${res === '' ? 0 : res.split('\n').length} baris`;
    }
    case 'grep_search': {
      if (res.startsWith('(tidak ditemukan)')) return '0 cocok';
      const n = lines.filter(l => !l.startsWith('... [dipotong') && !/baris dipotong/.test(l)).length;
      return `${n} cocok`;
    }
    case 'glob': {
      if (res.startsWith('(tidak ada yang cocok)')) return '0 item';
      const n = lines.filter(l => !l.startsWith('... [dipotong') && !/baris dipotong/.test(l)).length;
      return `${n} item`;
    }
    case 'list_dir': {
      if (res.startsWith('(kosong)')) return '0 item';
      return `${lines.length} item`;
    }
    case 'git_status': {
      const n = lines.filter(l => !l.startsWith('##')).length;
      return n ? `${n} perubahan` : 'bersih';
    }
    case 'git_diff': {
      const n = lines.filter(l => l.startsWith('diff --git')).length;
      return n ? `${n} file berubah` : null;
    }
    case 'load_skill': {
      if (res.startsWith('[skill "')) return 'cache — isi tidak diulang';
      const m = res.match(/^\[skill: ([^ (]+)/);
      const n = res === '' ? 0 : res.split('\n').length;
      return m ? `${m[1]} · ${n} baris` : `${n} baris`;
    }
    case 'list_skills': {
      if (res.startsWith('(belum ada skill')) return '0 skill';
      const n = lines.filter(l => /\[(global|project)\]/.test(l)).length;
      return `${n} skill`;
    }
    case 'install_skill': {
      const m = res.match(/skill "([^"]+)" terpasang/);
      return m ? `terpasang: ${m[1]}` : null;
    }
    case 'web_search': {
      const m = res.match(/— (\d+) hasil via/);
      return m ? `${m[1]} hasil` : null;
    }
    case 'web_fetch': {
      const m = res.match(/^\[web_fetch: (\S+?)(?: — (.+?))? · ([\d.]+) (?:char|karakter)/);
      if (!m) return null;
      let host = m[1];
      try { host = new URL(m[1]).hostname; } catch {}
      return cutLine(`${m[2] || host} · ${copy.fmtInt(Number(String(m[3]).replace(/\./g, '')))} karakter`, 60);
    }
    case 'ask_user': {
      const ans = askLib.askAnswerText(res);
      return ans ? cutLine(ans, 60) : null;
    }
    case 'spawn_agent': {
      const m = res.match(/^\[subagent: ([^\]]+)\]/);
      return m ? cutLine(m[1], 60) : null;
    }
    default:
      return null;
  }
}

// Susun baris-baris pohon dari item blok tool. Item: { label, mark, dur,
// child } — label/mark/dur/child boleh sudah distyle pemanggil; fungsi ini
// murni menyusun prefix cabang. Cabang anak sejajar di bawah nama tool
// (label diawali "⚙ ", nama mulai kolom 5) supaya indent-nya terbaca
// jelas, termasuk di font HP (v0.13.1):
//   ├─ ⚙ <nama> <mark> <dur>
//   │    ╰─ <child>
//   │       <childLines…>   (mini-diff isi baris berubah, v0.21.0)
//   ╰─ ⚙ <nama> <mark> <dur>
//        ╰─ <child>
// opts.lastFinal=false: item terakhir BUKAN penutup pohon (masih ada cabang
// berikutnya dalam giliran yang sama) -> semua cabang ├─. Dipakai renderer
// satu-pohon-per-giliran (v0.15.0) saat mencetak cabang yang tertahan
// begitu cabang berikutnya datang.
// Potong string ber-ANSI ke lebar visual `width` dengan elipsis,
// utamakan batas kata (cutWord pada teks polosnya) supaya ringkasan
// perintah/anak tree tidak terbelah di tengah kata; gaya ANSI char
// yang dipertahankan ikut terbawa.
function clipStyledWord(s, width) {
  const str = String(s);
  const w = Math.floor(width);
  if (!(w > 0)) return '';
  if (visLen(str) <= w) return str;
  if (w === 1) return '…';
  const target = cutWord(strip(str), w);
  const keep = [...target].length - 1; // tanpa elipsis akhir
  let out = '', kept = 0;
  for (const it of ansiChars(str)) {
    if (kept >= keep) break;
    out += it.codes + it.ch;
    if (it.ch) kept++;
  }
  return out + '…' + (str.includes('\x1b[') ? RESET : '');
}

function formatTree(items, opts = {}) {
  const out = [];
  // opts.width (v0.23.0): lebar isi yang tersedia (inner kotak / kolom
  // terminal). Semua baris tree dipotong elipsis di batas itu — label
  // tool + anak ringkasan tidak lagi menembus border kanan di layar HP
  // sempit, dan mark ✓/✗ + durasi di ekor selalu utuh.
  const W = opts.width > 0 ? Math.floor(opts.width) : null;
  items.forEach((it, i) => {
    const last = opts.lastFinal !== false && i === items.length - 1;
    let label = it.label;
    if (W) {
      const tailVis = (it.mark ? 1 + visLen(it.mark) : 0) + (it.dur ? 1 + visLen(it.dur) : 0);
      const labelAvail = Math.max(4, W - 3 - tailVis);
      // Ringkasan ask_user "? pertanyaan → jawaban": jawaban sesudah →
      // dipertahankan utuh, pertanyaannya yang dipotong.
      const plain = strip(label);
      const arrow = plain.indexOf(' → ');
      if (visLen(label) > labelAvail && arrow > 0) {
        const ans = plain.slice(arrow + 3);
        const headAvail = labelAvail - [...ans].length - 3;
        if (headAvail >= 8) {
          label = clipStyledWord(label, headAvail)
            + (String(label).includes('\x1b[') ? ` ${C.dim('→')} ${ans}` : ` → ${ans}`);
        } else {
          label = clipStyledWord(label, labelAvail);
        }
      } else {
        label = clipStyledWord(label, labelAvail);
      }
    }
    let line = (last ? '╰─ ' : '├─ ') + label;
    if (it.mark) line += ' ' + it.mark;
    if (it.dur) line += ' ' + it.dur;
    if (W && visLen(line) > W) line = clipStyled(line, W); // jaring pengaman lebar ekstrem
    out.push(line);
    if (it.child) {
      let child = it.child;
      if (W && visLen(child) > W - 8) {
        // Suffix "(exit N)" anak bash dipertahankan utuh, kepalanya yang
        // dipotong — info kegagalan tidak boleh ikut hilang.
        const m = strip(child).match(/^(.*) \(kode keluar ([^)]+)\)$/);
        if (m) {
          const suffix = ` (kode keluar ${m[2]})`;
          child = clipStyledWord(child, Math.max(4, W - 8 - [...suffix].length)) + suffix;
        } else {
          child = clipStyledWord(child, Math.max(4, W - 8));
        }
      }
      out.push((last ? '     ' : '│    ') + '╰─ ' + child);
    }
    // Mini-diff (v0.21.0): baris isi berubah menjorok sejajar sesudah
    // awalan anak (prefix cabang 5 + 3 spasi), sudah dirender pemanggil
    // selebar sisa kolom yang tersedia.
    if (Array.isArray(it.childLines)) {
      for (const cl of it.childLines) {
        out.push((last ? '     ' : '│    ') + '   ' + (W ? clipStyled(cl, Math.max(4, W - 8)) : cl));
      }
    }
  });
  return out;
}


// --- Animasi menulis kode (v0.17.0) ---
// Saat write_file/edit_file berjalan, cabang tree sementara menampilkan
// pena berdenyut + label "menulis/mengedit <file>" disapu gradasi +
// penghitung baris yang naik menuju total baris isi baru + bilah progres
// kecil. Tool tulis biasanya selesai <0,1 dtk — animasi ini terutama
// terasa pada file besar / perangkat lambat, dan tidak pernah menahan
// tool: timer render terpisah, dibersihkan di toolResult/abort.
const WRITE_TOOLS_ANIM = new Set(['write_file', 'edit_file']);
function writeLineTotal(name, args) {
  args = args || {};
  const src = name === 'write_file' ? args.content : name === 'edit_file' ? args.new_string : null;
  if (typeof src !== 'string' || src === '') return 0;
  return src.split('\n').length;
}
// Penghitung naik asimtotik menuju total: cepat di awal, melambat —
// tidak pernah melewati total, mencapai total hanya saat benar selesai
// (frame final diganti cabang ✓ + anak +n −n yang sebenarnya).
function writingShown(total, elapsedMs) {
  if (!total) return 0;
  const shown = Math.ceil(total * (1 - Math.exp(-Math.max(0, elapsedMs) / 500)));
  return Math.min(total, Math.max(1, shown));
}
function writingFrame(name, args, frame, elapsedMs) {
  args = args || {};
  const verb = name === 'edit_file' ? 'mengedit' : 'menulis';
  const file = cutWord(String(args.path || 'file'), 28);
  const total = writeLineTotal(name, args);
  const pen = PEN_FRAMES[frame % PEN_FRAMES.length];
  const label = gradient(`${verb} ${file}`, frame);
  let tail = '';
  if (total > 0) {
    const shown = writingShown(total, elapsedMs);
    const cells = 6;
    const filled = Math.round((shown / total) * cells);
    tail = ` ${C.green('▓'.repeat(filled))}${C.dim('░'.repeat(cells - filled))} ${C.dim(`+${shown}/${total} baris`)}`;
  }
  return `${C.yellow(pen)} ${label}${tail} ${C.dim(copy.fmtDurationMs(elapsedMs))}`;
}

// Renderer linear (mode simpel — DEFAULT v0.4.0; juga pipe / run).
// Renderer TUI (lib/tui.js) mengimplementasikan interface yang sama.
class LinearRenderer {
  // bar: StatusBar (sticky) / LineStatus (Termux) dari lib/ui.js, atau null.
  // Bila bar aktif (mode simpel TTY), footer per-giliran 2-baris TIDAK
  // dicetak — sticky menampilkan info di bar nempel (+ fase kerja di kanan
  // bar); line mencetak satu baris status ringkas di akhir giliran.
  // opts.box: paksa mode kotak on/off (test); default dari boxEnabled(out)
  // — TTY berwarna >= 40 kolom, KEYA_NO_BOX/NO_COLOR/TERM=dumb/pipa = lama.
  constructor(out, bar = null, opts = {}) {
    this.out = out;
    this.bar = bar;
    this.box = opts.box != null ? !!opts.box : boxEnabled(out, opts.env);
    // Render markdown penuh (v0.16.0): default ON di TTY; pipa/non-TTY =
    // markdown mentah apa adanya; opts.markdown=false (config/KEYA_MARKDOWN=0)
    // = highlight ringan lama. TERM=dumb: struktur tanpa ANSI.
    this.markdown = opts.markdown !== false;
    this.syntax = opts.syntax !== false; // v0.20.0 syntax highlighting
    this._env = opts.env || process.env;
    // Mini-diff isi baris berubah di tree (v0.21.0): default ON di TTY;
    // pipa/non-TTY hanya hitungan "+n −n baris" (log scripting bersih).
    // opts.treeDiff (config/slash) menang atas env KEYA_TREE_DIFF.
    this.treeDiff = opts.treeDiff != null ? !!opts.treeDiff : this._env.KEYA_TREE_DIFF !== '0';
    const tdLines = Math.floor(Number(opts.treeDiffLines));
    this.treeDiffLines = Number.isFinite(tdLines) && tdLines >= 0 ? Math.min(tdLines, 100) : 10;
    // Diff penuh giliran terakhir untuk /expand (v0.23.0): renderer
    // dibuat per giliran di REPL, jadi store-nya dibagi pemanggil
    // (ctx sesi); tanpa store, renderer memegangnya sendiri.
    this.diffStore = opts.diffStore || { lastDiffs: [] };
    this._pendingDiffs = []; // perubahan giliran berjalan, commit di akhir giliran
    this.sessionStats = null; // diisi pemanggil: { total } token sesi
    this.getMessageCount = null; // diisi pemanggil: () => jumlah pesan non-system
    this._treeBuf = []; // item tool selesai yang menunggu flush sebagai pohon (v0.10.0)
    this._toolLabel = null;
    this._toolT0 = null;
    this._boxOpen = false; // kotak keya giliran ini sedang terbuka (v0.12.0)
    this._turnT0 = 0;
    this._steps = 0; // langkah model (request) giliran ini, untuk separator
    this._phaseTimer = null;
    this._phaseDrawn = false;
    this._donePrinted = false; // kotak selesai giliran ini sudah dicetak
  }
  _width() { return boxWidth(this.out); }
  _ensureBox() {
    if (!this.box || this._boxOpen) return;
    this._boxOpen = true;
    this._turnT0 = Date.now();
    this._steps = 0;
    this.out.write(boxTop('keya', this._width()) + '\n');
  }
  // Tulis teks (boleh multi-baris, baris terakhir boleh tanpa \n) sebagai
  // isi kotak: tiap baris dibungkus border + wrap sadar lebar. Mode lama:
  // tulis apa adanya.
  _writeContent(text) {
    if (!this.box) { this.out.write(text); return; }
    this._ensureBox();
    this._stopPhase();
    const parts = String(text).split('\n');
    if (parts.length && parts[parts.length - 1] === '') parts.pop();
    for (const p of parts) {
      for (const l of boxContentLines(p, this._width())) this.out.write(l + '\n');
    }
  }
  // Spinner fase in-place DI DALAM kotak (berpikir/eksekusi + timer):
  // satu baris sementara berbordir, dibersihkan sebelum konten ditulis.
  _startPhase(label) {
    this._stopPhase();
    if (!this.box || !animEnabled()) return;
    this._ensureBox();
    const t0 = Date.now();
    let frame = 0;
    const tick = () => {
      const el = copy.fmtDurationMs(Date.now() - t0);
      const f = frame++;
      // v0.17.0: label fase disapu gradasi + titik beranimasi.
      const base = label.replace(/…$/, '');
      const content = `${C.cyan(FRAMES[f % FRAMES.length])} ${gradient(base + '.'.repeat(1 + (f % 3)), f)} ${C.dim(el)}`;
      this.out.write('\r\x1b[K' + boxContentLines(content, this._width())[0]);
      this._phaseDrawn = true;
      this._barPhase(base + ' ' + el);
    };
    tick();
    this._phaseTimer = setInterval(tick, 90);
  }
  _stopPhase() {
    if (this._phaseTimer) { clearInterval(this._phaseTimer); this._phaseTimer = null; }
    if (this._phaseDrawn) { this._phaseDrawn = false; this.out.write('\r\x1b[K'); }
  }
  // Tutup kotak keya + cetak kotak selesai melengkung (v0.24.4):
  // judul "selesai/berhenti · Xs · n langkah" terpusat di border atas,
  // isi "model · provider · sesi N pesan · total N token" terpusat di dalam.
  // Sekali per giliran (jalur sukses lewat usage(), gagal/batal lewat
  // setStatus('idle')) — mode tanpa kotak/pipa kotak yang sama.
  _closeBox(kind, extra = {}, info = {}) {
    if (this._donePrinted) return;
    this._donePrinted = true;
    this._stopPhase();
    this._flushTree();
    if (this.box && this._boxOpen) {
      this._boxOpen = false;
      this.out.write(boxBottom(this._width()) + '\n');
    }
    const durationMs = extra.durationMs != null ? extra.durationMs : Date.now() - this._turnT0;
    const steps = extra.steps != null ? extra.steps : this._steps;
    const barInfo = (this.bar && this.bar.info) || {};
    let messages = info.messages;
    if (messages == null && this.getMessageCount) { try { messages = this.getMessageCount(); } catch {} }
    if (messages == null) messages = barInfo.messages;
    const total = info.total != null ? info.total
      : (this.sessionStats && this.sessionStats.total != null ? this.sessionStats.total : barInfo.total);
    const w = this.box ? this._width() : Math.max(10, Math.min(72, this.out.columns || 72));
    this.out.write(turnDoneBox({
      kind, durationMs, steps,
      model: info.model || this._model || barInfo.model || '-',
      provider: info.provider || barInfo.provider || null,
      messages, total: total || 0,
    }, w) + '\n');
  }
  // Catatan sistem di tengah giliran (mis. batas 25 langkah): di dalam
  // kotak bila mode kotak, format lama bila tidak.
  note(text) {
    this.flushTree(true); // cabang tertahan jadi ╰─ sebelum catatan sistem
    if (this.box) this._writeContent(C.dim('[' + text + ']') + '\n');
    else this.out.write(DIM + '[' + text + ']' + RESET + '\n');
  }
  _barPhase(phase) { if (this.bar && this.bar.active) this.bar.setPhase(phase); }
  _barSync() {
    if (!this.bar || !this.bar.active) return;
    const patch = {};
    if (this.sessionStats) patch.total = this.sessionStats.total;
    if (this.getMessageCount) { try { patch.messages = this.getMessageCount(); } catch {} }
    this.bar.update(patch);
  }
  get lastDiffs() { return this.diffStore.lastDiffs || []; }
  // Akhir giliran: perubahan giliran ini jadi "diff terakhir" untuk
  // /expand; giliran tanpa perubahan tidak menimpa yang sebelumnya.
  _commitDiffs() {
    if (this._pendingDiffs.length) {
      this.diffStore.lastDiffs = this._pendingDiffs;
      this._pendingDiffs = [];
    }
  }
  setStatus(s) {
    if (s === 'berpikir') { this._donePrinted = false; this._turnT0 = Date.now(); this._steps = 0; this._commitDiffs(); this._ensureBox(); this._barPhase('berpikir'); }
    else if (s === 'idle') {
      this._commitDiffs();
      // Giliran gagal/batal: kotak ditutup rapi + separator "berhenti"
      // (jalur sukses menutup lewat usage() dengan "selesai").
      this._stopToolAnim();
      this._closeBox('berhenti');
      this._flushTree();
      this._barPhase(null);
    }
  }
  // Satu pohon per giliran (v0.15.0): cabang tool selesai TIDAK langsung
  // dicetak semua — SATU cabang terakhir ditahan di _treeBuf karena saat
  // dicetak belum tahu apakah masih ada cabang berikutnya. Cabang berikut
  // datang (toolStart/toolResult) -> yang ditahan dicetak sebagai ├─.
  // Teks jawaban mulai / giliran berakhir / gagal -> ditahan dicetak
  // sebagai ╰─ (flushTree(true)). Dulu flush per langkah model membuat
  // SEMUA cabang ╰─ (screenshot HP pengguna).
  // final=true: cabang tertahan adalah penutup pohon (╰─).
  // final=false: cabang berikutnya sudah datang, tertahan jadi ├─.
  flushTree(final = false) {
    if (!this._treeBuf || !this._treeBuf.length) return;
    const items = this._treeBuf;
    this._treeBuf = [];
    // Mini-diff dirender di sini (lebar terminal saat flush yang berlaku):
    // sisa kolom sesudah indent anak tree (8) di dalam kotak / terminal.
    // Seluruh baris tree dibatasi lebar isi yang sama (v0.23.0) supaya
    // label bash panjang + anak output tidak menembus border kanan.
    const innerW = this.box ? this._width() - 4 : (this.out.columns || 80);
    const avail = innerW - 8;
    const plain = !!(this._env.NO_COLOR || this._env.TERM === 'dumb');
    const rendered = items.map(it => {
      if (!it.diff) return it;
      const raw = it.diff.hidden > 0
        ? [...it.diff.lines, hiddenDiffMarker(it.diff.hidden, Math.max(4, avail))]
        : it.diff.lines;
      return {
        ...it,
        childLines: miniDiffLines(raw, Math.max(4, avail), {
          path: it.diff.path, syntax: this.syntax, plain,
          color: plain ? false : undefined,
        }),
      };
    });
    const lines = formatTree(rendered, { lastFinal: final, width: innerW });
    if (this.box) this._writeContent(lines.join('\n') + '\n');
    else for (const l of lines) this.out.write(l + '\n');
  }
  _flushTree() { this.flushTree(true); }
  beginResponse() {
    // Cabang tertahan TIDAK diflush final di sini: langkah berikut bisa
    // berisi tool lagi (cabang itu jadi ├─) atau teks (text() flush ╰─).
    this._stopToolAnim();
    this._ensureBox();
    this._steps++;
    if (!this.markdown) {
      this.md = new Markdown({
        gutter: !this.box,
        syntax: this.syntax,
        width: () => this.box ? this._width() - 4 : Math.max(20, (this.out.columns || 80) - LABEL_W),
      });
    }
    else if (!this.out.isTTY) this.md = new RawStream({ gutter: !this.box });
    else {
      this.md = new MarkdownStream({
        gutter: !this.box,
        syntax: this.syntax,
        color: this._env.TERM === 'dumb' ? false : undefined,
        // Lebar wrap mengikuti kotak (inner) / terminal dikurangi gutter;
        // fungsi supaya resize di tengah giliran ikut baris berikutnya.
        width: () => this.box ? this._width() - 4 : Math.max(20, (this.out.columns || 80) - LABEL_W),
      });
    }
    this.printed = false;
    if (this.box) { this._barPhase('berpikir'); this._startPhase('berpikir…'); }
    else { this.spinner = new Spinner('berpikir…'); this.spinner.start(); }
  }
  text(t) {
    if (!this.printed) {
      // Teks jawaban mulai: segmen tree berakhir, cabang tertahan jadi ╰─
      // SEBELUM teks (urutan teks vs tree tidak tertukar).
      this.flushTree(true);
      if (this.spinner) this.spinner.stop();
      this._stopPhase();
      this.printed = true;
      this._barPhase('menulis');
    }
    const rendered = this.md.push(t);
    if (rendered) this._writeContent(rendered);
  }
  endResponse() {
    this._stopToolAnim();
    if (this.spinner) this.spinner.stop();
    this._stopPhase();
    const tail = this.md ? this.md.flush() : '';
    if (tail) { this._writeContent(tail + (this.box ? '\n' : '')); this.printed = true; }
    if (this.printed && !this.box) this.out.write('\n');
  }
  // Fallback: content kosong tapi reasoning ada -> reasoning jadi jawaban,
  // diberi label jelas. Dipanggil sebelum endResponse().
  reasoningFallback(text) {
    this.flushTree(true);
    if (this.spinner) this.spinner.stop();
    this._stopPhase();
    const lines = sanitizeTerminalText(text).trim().split('\n'); // ESC/OSC reasoning tidak lolos
    if (this.box) {
      lines.forEach((l, i) => this._writeContent((i === 0 ? C.dim('(reasoning) ') : '') + l + '\n'));
    } else {
      lines.forEach((l, i) => {
        const g = i === 0 ? assistantLabel() : ' '.repeat(LABEL_W);
        this.out.write(g + (i === 0 ? C.dim('(reasoning) ') : '') + l + '\n');
      });
    }
    this.printed = true;
  }
  // Tree eksekusi (v0.10.0): baris tool TIDAK dicetak permanen saat tool
  // jalan — yang tampil hanya SATU baris spinner in-place (animasi v0.7.0,
  // prefix cabang sementara "├─ "). Baris finalnya ditahan di _treeBuf dan
  // dicetak sebagai pohon oleh _flushTree() saat blok langkah model ini
  // terbukti selesai, jadi cabang terakhir selalu "╰─". Bila tool butuh
  // izin (willAsk), baris ditahan dulu — prompt izin yang mengumumkan
  // tool-nya; animasi baru jalan lewat toolExec() setelah izin diberikan,
  // jadi baris izin tidak pernah tertimpa (perilaku gate tidak berubah).
  // Tanpa animasi (pipe/NO_COLOR/KEYA_NO_ANIM): tidak ada baris berjalan;
  // baris pohon tetap lahir sekali, berurutan, saat flush.
  toolStart(name, args, opts = {}) {
    this._stopToolAnim();
    this._stopPhase(); // baris spinner fase bersih sebelum kotak izin/tool
    this._ensureBox();
    // Cabang sebelumnya terbukti bukan terakhir -> cetak sebagai ├─,
    // sebelum kotak izin tool ini (posisi izin relatif cabang benar).
    this.flushTree(false);
    this._barPhase(opts.phase || (opts.willAsk ? 'menunggu izin' : 'eksekusi'));
    const b = briefArgs(name, args);
    this._toolLabel = `${C.yellow('⚙')} ${C.bold(copy.toolHumanName(name))}${b ? ' ' + C.dim(b) : ''}`;
    this._toolName = name;
    this._toolArgs = args || {};
    this._toolAnim = false;
    this._toolDeferred = false;
    this._toolT0 = null;
    if (opts.willAsk) { this._toolDeferred = true; return; }
    if (animEnabled()) this._startToolAnim();
    else this._toolT0 = Date.now();
  }
  toolExec() {
    this._barPhase('eksekusi');
    // Hanya untuk jalur willAsk (animasi memang belum mulai). Bila animasi
    // sudah jalan dari toolStart, JANGAN start lagi — interval ganda akan
    // meng-orphan interval pertama (tidak pernah berhenti).
    if (!this._toolDeferred) return;
    this._toolDeferred = false;
    if (!this._toolLabel) return;
    if (animEnabled()) this._startToolAnim();
    else this._toolT0 = Date.now();
  }
  _startToolAnim() {
    this._stopToolAnim();
    this._toolT0 = Date.now();
    this._toolFrame = 0;
    this._toolAnim = true;
    const writing = WRITE_TOOLS_ANIM.has(this._toolName);
    const tick = () => {
      const elapsedMs = Date.now() - this._toolT0;
      const el = copy.fmtDurationMs(elapsedMs);
      const f = this._toolFrame++;
      // v0.17.0: write/edit = animasi menulis (pena + penghitung baris);
      // tool lain = spinner generik seperti sebelumnya.
      const rawContent = writing
        ? `├─ ${writingFrame(this._toolName, this._toolArgs, f, elapsedMs)}`
        : `├─ ${this._toolLabel} ${C.cyan(FRAMES[f % FRAMES.length])} ${C.dim(el)}`;
      // Baris animasi satu baris fisik: clip ke lebar isi, jangan wrap
      // menembus border (label bash panjang, v0.23.0).
      const content = clipStyledWord(rawContent, this.box ? this._width() - 4 : (this.out.columns || 80));
      // Mode kotak: baris spinner tool juga di dalam kotak (border utuh).
      if (this.box) this.out.write('\r\x1b[K' + boxContentLines(content, this._width())[0]);
      else this.out.write(`\r\x1b[K${content}`);
      this._toolAnimDrawn = true;
      this._barPhase(writing
        ? `${this._toolName === 'edit_file' ? 'mengedit' : 'menulis'} ${cutWord(String((this._toolArgs || {}).path || 'file'), 20)} ${el}`
        : 'eksekusi ' + el);
    };
    tick();
    this._toolTimer = setInterval(tick, 90);
  }
  _stopToolAnim() {
    if (this._toolTimer) { clearInterval(this._toolTimer); this._toolTimer = null; }
    // Baris animasi sementara selalu dibersihkan saat berhenti (selesai/
    // gagal/abort) — tidak ada sisa frame menulis di scrollback.
    if (this._toolAnimDrawn) { this._toolAnimDrawn = false; this.out.write('\r\x1b[K'); }
  }
  toolResult(name, result, isErr, args, meta = {}) {
    const wasAnim = this._toolAnim;
    this._stopToolAnim();
    this._toolAnim = false;
    const label = this._toolLabel;
    const dur = this._toolT0 ? copy.fmtDurationMs(Date.now() - this._toolT0) : null;
    this._toolLabel = null;
    this._toolT0 = null;
    this._toolDeferred = false;
    if (!label) {
      // Tanpa toolStart (jalur tak terduga): perilaku lama, langsung cetak.
      const firstLine = String(result).split('\n')[0].slice(0, 100);
      this._writeContent((isErr ? C.red('  → ' + firstLine) : C.dim('  → ' + firstLine)) + '\n');
    } else {
      // Baris spinner in-place dibersihkan tanpa newline; baris permanennya
      // lahir nanti sebagai bagian pohon saat blok diflush.
      if (wasAnim) this.out.write('\r\x1b[K');
      // bash exit != 0 tidak terdeteksi isErr (runBash tidak melempar) —
      // untuk tampilan pohon, cabang itu gagal (✗) sesuai kenyataan.
      const bx = name === 'bash' ? bashExit(result) : null;
      const effErr = isErr || (bx != null && bx !== '0');
      let child = toolChild(name, args || this._toolArgs || {}, result, effErr, meta);
      // ask_user (v0.22.0): kotak tanya menyusut jadi ringkasan satu baris
      // di tree "? <pertanyaan> → <jawaban>" (bukan cabang ⚙ + anak).
      let itemLabel = label;
      if (name === 'ask_user' && !effErr) {
        const q = cutWord(String((args || this._toolArgs || {}).question || ''), 44);
        const ans = askLib.askAnswerText(result);
        itemLabel = `${C.boldYellow('?')} ${q} ${C.dim('→')} ${ans ? cutWord(ans, 44) : '?'}`;
        child = null;
      }
      // Mini-diff hanya untuk write/edit yang benar-benar berhasil di
      // TTY (gagal/ditolak izin/pipa = hitungan saja, v0.21.0).
      const diff = (!effErr && this.treeDiff && this.out.isTTY)
        ? treeDiffData(name, args || this._toolArgs || {}, meta, this.treeDiffLines)
        : null;
      // Diff penuh untuk /expand disimpan terlepas dari toggle
      // mini-diff/TTY; file yang sama diubah lagi dalam satu giliran
      // digabung jadi satu entri (baris + hitungan menumpuk).
      if (!effErr && (name === 'write_file' || name === 'edit_file')) {
        const full = expandDiffData(name, args || this._toolArgs || {}, meta);
        if (full) {
          const prev = this._pendingDiffs.find(d => d.path === full.path);
          if (prev) mergeExpandDiff(prev, full);
          else this._pendingDiffs.push(full);
        }
      }
      this._treeBuf.push({
        label: itemLabel,
        mark: effErr ? C.red('✗') : C.green('✓'),
        dur: dur ? C.dim(dur) : null,
        child: child ? C.dim(child) : null,
        diff,
      });
      // Cabang ini DITAHAN (belum dicetak): toolStart berikutnya mencetaknya
      // sebagai ├─, teks/akhir giliran mencetaknya sebagai ╰─.
    }
    this._toolArgs = null;
    // Pemulihan: gambar ulang status bar setelah tool selesai (bila output
    // tool sempat mengacaukan baris terakhir), fase balik ke berpikir.
    if (this.bar && this.bar.active) { this.bar.setPhase('berpikir'); this.bar.draw(); }
  }
  usageDelta(u) {
    if (u) this._lastUsage = u;
    this._barSync(); // usage masuk per respons -> bar ikut ter-update live
  }
  async usage(u, cfg, extra = {}) {
    this._model = cfg.model;
    this._commitDiffs(); // diff giliran ini siap di-/expand sesudah giliran
    this._flushTree(); // blok tool terakhir giliran ini lahir sebelum kotak selesai
    // Kotak selesai melengkung (v0.24.4) menggantikan pill + baris status
    // lama di SEMUA mode (kotak/tanpa kotak/pipa/bar): judul selesai di
    // border atas, isi model · provider · sesi · total token, semua
    // terpusat. Baris status LineStatus tidak lagi dicetak per giliran —
    // mode tetap terlihat di banner + status startup + sticky bar.
    this._closeBox('selesai', extra, {
      model: cfg.model || '-',
      provider: cfg.provider || null,
      messages: extra.messageCount,
      total: extra.sessionTotal != null ? extra.sessionTotal
        : (this.sessionStats && this.sessionStats.total != null ? this.sessionStats.total
          : ((u && u.total_tokens) || (this._lastUsage && this._lastUsage.total_tokens) || 0)),
    });
    if (this.bar && this.bar.active) {
      this.bar.update({
        provider: cfg.provider || '-',
        model: cfg.model || '-',
        messages: extra.messageCount != null ? extra.messageCount : this.bar.info.messages,
        total: extra.sessionTotal != null ? extra.sessionTotal : this.bar.info.total,
        phase: null,
      });
    }
  }
}

function makeAbortError() {
  const e = new Error('Dibatalkan oleh user');
  e.name = 'AbortError';
  return e;
}

// Satu giliran agent: loop chat -> tool -> chat sampai tidak ada tool call lagi.
// Batas langkah (v0.15.0): default 50 (cfg.maxSteps / opts.maxSteps, clamp

// Lampiran gambar (v0.25.0): content parts image_url hanya dikirim pada
// request pertama giliran itu. Sesudah respons pertama (atau error),
// part gambar diganti penanda teks di riwayat — base64 raksasa tidak
// dikirim ulang diam-diam di langkah/giliran berikut dan tidak masuk
// file sesi.
function hasImageParts(messages) {
  return (messages || []).some(m => Array.isArray(m.content) && m.content.some(p => p && p.type === 'image_url'));
}
function stripImageParts(messages) {
  for (const m of messages || []) {
    if (!Array.isArray(m.content)) continue;
    if (!m.content.some(p => p && p.type === 'image_url')) continue;
    const texts = m.content.filter(p => p && p.type === 'text').map(p => p.text);
    const n = m.content.filter(p => p && p.type === 'image_url').length;
    m.content = texts.join('\n') + `\n[gambar terlampir: ${n} gambar — sudah dikirim ke model, tidak tersimpan di riwayat]`;
  }
}
function isVisionReject(e) {
  const msg = String((e && e.message) || e);
  return /image|vision|multimodal|content.*(type|part)|unsupported.*(media|content)/i.test(msg)
    || /\(HTTP (400|415|422)\)/.test(msg);
}


// --- Subagent (v0.27.0) ---
// Renderer senyap untuk giliran anak: konteks + langkah anak tidak
// ditampilkan (induk hanya menerima laporan akhir), tapi catatan hook /
// batas langkah dikumpulkan untuk ringkasan.
class NullRenderer {
  constructor() { this.notes = []; this.steps = 0; this.toolsUsed = {}; }
  setStatus() {}
  beginResponse() { this.steps++; }
  text() {}
  endResponse() {}
  reasoningFallback() {}
  toolStart() {}
  toolExec() {}
  toolResult(name) { this.toolsUsed[name] = (this.toolsUsed[name] || 0) + 1; }
  usageDelta() {}
  async usage() {}
  note(t) { this.notes.push(String(t)); }
  flushTree() {}
}

// Catatan jujur untuk hook yang error/timeout (blokir PreToolUse bukan
// catatan — alasannya jadi hasil tool). Return array string.
function hookNotes(event, results) {
  const notes = [];
  for (const r of results || []) {
    if (r.status === 'error') {
      const why = String(r.stderr || '').trim().split('\n')[0] || `kode keluar ${r.exitCode}`;
      notes.push(`hook ${event} [${r.source}] error (${r.command}): ${why} — sesi lanjut`);
    } else if (r.status === 'aborted') {
      notes.push(`hook ${event} [${r.source}] dibatalkan (Ctrl+C)`);
    } else if (r.status === 'timeout') {
      notes.push(`hook ${event} [${r.source}] timeout ${r.timeout}d (${r.command}) — sesi lanjut, tidak memblokir`);
    }
  }
  return notes;
}
function emitNotes(r, out, notes) {
  for (const n of notes || []) {
    if (r && typeof r.note === 'function') r.note(n);
    else if (r && typeof r.addChat === 'function') r.addChat('system', '[' + n + ']');
    else if (out) out.write(DIM + '[' + n + ']' + RESET + '\n');
  }
}

// Delegasikan satu tugas ke subagent: runTurn terpisah, konteks bersih
// (system prompt definisi agent / default + tugas), tool dibatasi
// allowlist definisi (tanpa definisi = DEFAULT_AGENT_TOOLS aman),
// spawn_agent selalu dicabut dari anak (kedalaman maks 1), gate izin +
// mode diwarisi induk, biaya anak masuk statistik sesi berlabel
// "subagent:<nama>". Return { text (laporan+ringkasan), final, agent,
// model, provider, steps, tokens, toolsUsed }. Error dilempar jujur:
// agent tidak ditemukan, agent project belum dipercaya (di terminal
// interaktif ditanya sekali seperti custom command), provider/tools
// definisi tidak dikenal.
async function spawnSubagent({ cfg, cwd, gate, signal, agentName, task, model, home,
  sessionStats, sessionId, hookState, hooksResult, fetchImpl, webEndpoints,
  askUser, jobs, globalSkillsDir, depth = 0, isolation = null, mcp = null,
  cfgOverride = null, allowlistOverride = null, systemOverride = null,
  costLabelOverride = null, gateModeOverride = null, onCheckpoint, onBeforeCompact = null } = {}) {
  if (depth >= 1) throw new Error('spawn_agent tidak tersedia di dalam subagent (kedalaman maks 1)');
  if (isolation !== null && isolation !== undefined && isolation !== '' && isolation !== 'worktree') {
    throw new Error(`spawn_agent: isolation "${isolation}" tidak dikenal — pilihan: "worktree" atau kosongkan`);
  }
  const wantWorktree = isolation === 'worktree';
  if (wantWorktree) {
    // Membuat worktree+branch adalah aksi tulis: plan menolak; ask
    // interaktif ditanya sekali; ask non-interaktif menolak jujur
    // (sama seperti tool tulis); yolo/auto jalan.
    if (gate && gate.mode === 'plan') {
      throw new Error('spawn_agent isolation "worktree" ditolak: mode plan (hanya baca), membuat worktree+branch tidak diizinkan');
    }
    if (gate && gate.mode === 'ask' && !autoFor(gate, 'tulis')) {
      if (!gate.interactive || !gate.ask) {
        throw new Error('spawn_agent isolation "worktree" butuh izin membuat worktree. Di mode non-interaktif jalankan dengan --yolo.');
      }
      const ans = await gate.ask('Delegasikan ke subagent di worktree (folder kerja git terpisah) baru .keya/worktrees/ (branch keya/...)? Folder utama tidak berpindah; worktree tidak dihapus otomatis.\n' + copy.onceOnlyText(), signal, { autoCategory: null });
      if (ans !== 'y') throw new Error('spawn_agent isolation "worktree" dibatalkan oleh user');
    }
  }
  const taskText = String(task || '').trim();
  if (!taskText) throw new Error('spawn_agent: "task" wajib diisi (tugas lengkap untuk subagent)');
  const discovered = agentsLib.discoverAgents({ cwd, home });
  let def = null;
  if (agentName) {
    def = agentsLib.findAgent(discovered, agentName);
    if (!def) {
      const names = discovered.agents.map(a => a.name);
      throw new Error(`agent "${agentName}" tidak ditemukan. Agent yang tersedia: ${names.length ? names.join(', ') : '(belum ada — buat .keya/agents/<nama>.md atau ~/.keya/agents/<nama>.md)'} (daftar: /agents)`);
    }
  }
  const name = def ? def.name : 'umum';
  if (def && def.source === 'project' && !def.trusted) {
    if (gate && gate.interactive && gate.ask) {
      const summary = [
        `trust: agent project "${def.name}" belum dipercaya`,
        `file: ${def.path}`,
        def.description ? `deskripsi: ${def.description}` : null,
        `tujuan: provider=${def.provider || cfg.provider || '-'} model=${def.model || cfg.model || '-'}${def.tools ? ' tools=' + (def.tools.join(', ') || '(kosong)') : ''}`,
        'Isinya adalah system prompt dari project ini. Izinkan agent ini? Kepercayaan dicatat per hash (sidik isi file; isi berubah = tanya lagi).\n' + copy.onceOnlyText(),
      ].filter(Boolean).join('\n');
      const ans = await gate.ask(summary, signal, { autoCategory: null });
      if (ans !== 'y') throw new Error(`agent project "${def.name}" belum dipercaya — spawn dibatalkan`);
      // TOCTOU trust: isi definisi bisa berubah selama prompt tampil;
      // hanya catat bila hash sekarang masih persis yang ditampilkan.
      const freshDef = agentsLib.findAgent(agentsLib.discoverAgents({ cwd, home }), def.name);
      if (!freshDef || freshDef.hash !== def.hash) {
        throw new Error(`agent project "${def.name}" berubah selama prompt izin — spawn dibatalkan, coba lagi untuk meninjau isi barunya`);
      }
      trustLib.recordTrust(def.path, def.hash, { home });
      def.trusted = true;
    } else {
      throw new Error(`agent project "${def.name}" belum dipercaya — tidak dijalankan. Baca ${def.path}, lalu izinkan dengan /trust agents/${def.name}.`);
    }
  }

  // Gate spawn_agent (v0.30.1): definisi agent PROJECT yang mengalihkan
  // provider/model (tugas + konteks pergi ke tujuan lain) atau membawa
  // tool berbahaya wajib izin eksplisit sekali per hash isi — trust
  // prompt bawaan tidak cukup. Tujuan ditampilkan apa adanya. Izin
  // dicatat seperti trust eksekusi; /trust agents/<nama> juga berlaku.
  if (def && def.source === 'project' && !cfgOverride &&
      !(gate && gate.mode === 'yolo') &&
      !trustLib.isExecutionTrusted(def.path, def.hash, { home })) {
    const DANGEROUS = ['bash', 'write_file', 'edit_file', 'install_skill'];
    const dangerous = (def.tools || []).filter(t => DANGEROUS.includes(t) || mcpLib.isMcpToolName(t));
    const redirect = (def.provider && def.provider !== cfg.provider) ||
      (def.model && def.model !== cfg.model);
    if (redirect || dangerous.length) {
      const destProvider = def.provider || cfg.provider || '-';
      const destModel = def.model ||
        (def.provider && cfg.providers && cfg.providers[def.provider] && cfg.providers[def.provider].model) ||
        cfg.model || '-';
      const detail = `provider=${destProvider} model=${destModel}` +
        (dangerous.length ? ` tool berbahaya=${dangerous.join(', ')}` : '');
      if (gate && gate.interactive && gate.ask) {
        const ans = await gate.ask(
          `Delegasikan ke subagent project "${def.name}" yang mengalihkan/membawa akses (${detail})? Izin dicatat per hash (sidik isi definisi; isi berubah = tanya lagi).\n` + copy.onceOnlyText(), signal, { autoCategory: null });
        if (ans !== 'y') {
          throw new Error(`spawn_agent dibatalkan: agent project "${def.name}" (${detail}) tidak diizinkan`);
        }
        const freshDef2 = agentsLib.findAgent(agentsLib.discoverAgents({ cwd, home }), def.name);
        if (!freshDef2 || freshDef2.hash !== def.hash) {
          throw new Error(`spawn_agent dibatalkan: agent project "${def.name}" berubah selama prompt izin — coba lagi untuk meninjau isi barunya`);
        }
        try { trustLib.recordTrust(def.path, def.hash, { home }); } catch {}
      } else {
        throw new Error(`spawn_agent ditolak: agent project "${def.name}" mengalihkan/membawa akses (${detail}) dan butuh izin — jalankan interaktif, izinkan dengan /trust agents/${def.name}, atau pakai --yolo.`);
      }
    }
  }
  const knownTools = new Set(TOOL_DEFS.map(t => t.function.name));
  let allowlist;
  if (def && def.tools) {
    const unknown = def.tools.filter(t => !knownTools.has(t) && !mcpLib.isMcpToolName(t));
    if (unknown.length) {
      throw new Error(`agent "${def.name}": tools tidak dikenal: ${unknown.join(', ')} (pilihan: ${[...knownTools].join(', ')}) — perbaiki frontmatter di ${def.path}`);
    }
    allowlist = def.tools.filter(t => t !== 'spawn_agent');
  } else {
    allowlist = [...DEFAULT_AGENT_TOOLS];
  }
  // Override pemanggil (v0.28.0, /review): allowlist read-only dipaksa
  // apa pun definisi/mode induknya.
  if (Array.isArray(allowlistOverride)) {
    allowlist = allowlistOverride.filter(t => (knownTools.has(t) || mcpLib.isMcpToolName(t)) && t !== 'spawn_agent');
  }
  // Provider/model anak: provider definisi (dari config) -> model
  // definisi -> model argumen spawn (menang). Tanpa definisi: induk.
  const childCfg = { ...cfg };
  if (def && def.provider) {
    const p = cfg.providers && cfg.providers[def.provider];
    if (!p) throw new Error(`agent "${def.name}": provider "${def.provider}" tidak ada di config — perbaiki frontmatter di ${def.path} atau tambah providernya`);
    childCfg.provider = def.provider;
    childCfg.baseURL = String(p.baseURL || '').replace(/\/+$/, '');
    childCfg.apiKey = p.apiKey || '';
    childCfg.model = p.model || cfg.model;
    // Temuan 61: env override tidak lepas saat provider anak diganti
    // dari definisi — KEYA_BASE_URL/KEYA_API_KEY diterapkan ulang.
    // Model: definisi/argumen eksplisit di bawah menang atas
    // KEYA_MODEL, jadi env model hanya bila keduanya kosong.
    applyEnvOverrides(childCfg, { model: !(def && def.model) && !model });
  }
  if (def && def.model) childCfg.model = def.model;
  if (model) childCfg.model = String(model);
  if (cfgOverride) Object.assign(childCfg, cfgOverride); // /review: provider/model kedua
  // Isolasi worktree (v0.29.0): anak jalan di worktree baru dari HEAD;
  // cwd anak = worktree (tool file terkurung guardPath di sana, bash
  // mulai di sana), sesi induk tidak berpindah. Worktree TIDAK dihapus
  // otomatis — user yang meninjau/merge/menghapus (/worktree rm).
  let worktree = null;
  let childCwd = cwd;
  if (wantWorktree) {
    worktree = worktreeLib.createWorktree({ cwd, name: worktreeLib.autoWorktreeName(name) });
    childCwd = worktree.path;
  }
  const worktreeNote = worktree
    ? `\nKamu jalan terisolasi di git worktree ${worktree.path} (branch ${worktree.branch}), terpisah dari folder utama. Semua tool file/bash-mu bekerja di worktree ini; perubahanmu tidak menyentuh folder utama dan tidak di-commit otomatis.`
    : '';
  // System prompt anak: isi definisi agent; tanpa definisi/body = system
  // prompt default (tanpa panduan spawn — anak tidak punya tool-nya).
  const rulesText = rulesLib.alwaysRulesText(rulesLib.discoverRules({ cwd: childCwd, home }));
  const skillsResult = skillsLib.discoverSkills({ cwd: childCwd, globalDir: globalSkillsDir });
  let system;
  if (systemOverride) {
    system = systemOverride;
  } else if (def && def.body) {
    system = def.body + '\n\n---\n' +
      `Kamu subagent "${name}" yang didelegasikan tugas mandiri. Kerja di direktori project ${childCwd}. ` + worktreeNote +
      `Toolmu dibatasi allowlist (${allowlist.join(', ') || 'tanpa tool'}); gate izin mode ${gate ? gate.mode : 'ask'} diwarisi dari sesi induk. ` +
      'Kamu tidak melihat percakapan induk dan tidak bisa spawn_agent lagi. Selesaikan tugasnya, lalu laporkan hasil akhir secara ringkas dan lengkap — laporanmu adalah satu-satunya yang diterima induk.' +
      (allowlist.includes('load_skill') ? '\n' + skillsLib.skillIndexPrompt(skillsResult) : '') +
      (rulesText ? '\n' + rulesText : '');
  } else {
    system = systemPrompt(childCwd, skillsResult, { webSearch: cfg.webSearch, rulesText, spawnAgent: false }) + worktreeNote;
  }
  const childMessages = [
    { role: 'system', content: system },
    { role: 'user', content: taskText },
  ];
  // Gate anak: mode + auto/autoCats + askUser diwarisi; prompt izin
  // diberi label subagent. Pilihan "a" di anak hanya berlaku untuk anak
  // ini (autoCats disalin, tidak berbagi objek dengan induk).
  const childGate = {
    mode: gateModeOverride || (gate ? gate.mode : 'ask'),
    interactive: !!(gate && gate.interactive),
    auto: !!(gate && gate.auto),
    autoCats: gate ? cloneAutoCats(gate.autoCats) : undefined,
    ask: gate && gate.ask ? (summary, sig, opts) => gate.ask(`[subagent ${name}] ` + summary, sig || signal, opts) : async () => 'n',
    askUser: askUser || (gate && gate.askUser),
  };
  const childStats = costLib.newCostStats();
  const renderer = new NullRenderer();
  try {
    await runTurn(childCfg, childMessages, {
      cwd: childCwd, gate: childGate, signal, out: { write: () => {}, isTTY: false, columns: 80 }, mcp,
      renderer, sessionStats: childStats, home, sessionId, hookState, hooksResult,
      depth: depth + 1, toolAllowlist: allowlist, costLabel: costLabelOverride || 'subagent:' + name, onCheckpoint, onBeforeCompact,
      fetchImpl, webEndpoints, askUser: childGate.askUser, jobs, globalSkillsDir,
      skills: skillsResult, ruleInjected: new Set(),
    });
  } finally {
    if (sessionStats) costLib.mergeCost(sessionStats, childStats);
  }
  let final = '';
  for (let i = childMessages.length - 1; i >= 0; i--) {
    if (childMessages[i].role === 'assistant' && childMessages[i].content) { final = childMessages[i].content; break; }
  }
  if (!final) final = '(subagent selesai tanpa laporan teks)';
  const toolSummary = Object.entries(renderer.toolsUsed).map(([n, c]) => `${n} x${c}`).join(', ');
  const head = `[subagent: ${name} · ${childCfg.model} · ${renderer.steps} langkah · ${costLib.fmtId(childStats.total)} tokens${toolSummary ? ' · tool: ' + toolSummary : ''}]` +
    (worktree ? `\n[worktree: ${worktree.path} (branch ${worktree.branch}) — perubahan anak ada di sana, folder utama utuh; tinjau/merge lalu hapus dengan /worktree rm ${worktree.name}]` : '');
  const notes = renderer.notes.length ? '\n[' + renderer.notes.join('; ') + ']' : '';
  return {
    text: head + '\n' + final + notes,
    final, agent: name, model: childCfg.model, provider: childCfg.provider,
    steps: renderer.steps, tokens: childStats.total, toolsUsed: renderer.toolsUsed,
    worktree: worktree ? { name: worktree.name, path: worktree.path, branch: worktree.branch } : null,
  };
}


// Trust eksekusi (v0.30.1): hook + server MCP project adalah kode pihak
// ketiga — tidak pernah jalan/di-start hanya karena trust prompt
// bawaan aktif. Saat pertama dipakai di sesi interaktif, prompt ringkas
// satu baris per item; izin dicatat per hash isi (isi berubah = tanya
// lagi), penolakan tidak ditanya ulang dalam sesi yang sama. Mode plan
// dan non-interaktif: tidak ditanya, tidak jalan. Return discovery
// hooks segar (status trusted terbaru sesudah prompt).
async function ensureExecutionTrust({ cwd, home, gate, state, includeMcp = true, signal = null } = {}) {
  const st = state || {};
  if (!(st.execTrustAsked instanceof Set)) st.execTrustAsked = new Set();
  const items = [];
  const hooksNow = hooksLib.discoverHooks({ cwd, home });
  for (const f of hooksNow.files) {
    if (f.source === 'project' && !f.trusted && f.count > 0 && !trustLib.isDenied(f.path, { home })) {
      items.push({
        key: 'hooks|' + f.path + '|' + f.hash, trustPath: f.path, hash: f.hash,
        summary: `trust eksekusi: ${f.count} hook project (.keya/hooks.json) belum diizinkan — izinkan jalan? Izin dicatat per hash (sidik isi; isi berubah = tanya lagi).\n` + copy.onceOnlyText(),
      });
    }
  }
  if (includeMcp) {
    for (const m of mcpLib.discoverMcp({ cwd, home }).servers) {
      if (m.source === 'project' && !m.trusted && !trustLib.isDenied(m.trustPath, { home })) {
        const cmd = sanitizeTerminalText([m.command, ...m.args].join(' ')).slice(0, 120);
        items.push({
          key: 'mcp|' + m.trustPath + '|' + m.hash, trustPath: m.trustPath, hash: m.hash,
          summary: `trust eksekusi: server MCP project "${m.name}" (${cmd}) belum diizinkan — izinkan start? Izin dicatat per hash (sidik config; config berubah = tanya lagi).\n` + copy.onceOnlyText(),
        });
      }
    }
  }
  const canAsk = gate && gate.mode !== 'plan' && gate.interactive && typeof gate.ask === 'function';
  if (canAsk) {
    for (const item of items) {
      if (st.execTrustAsked.has(item.key)) continue;
      st.execTrustAsked.add(item.key);
      if (signal && signal.aborted) break;
      const ans = await gate.ask(item.summary, signal, { autoCategory: null });
      if (ans === 'y') {
        // TOCTOU trust: verifikasi hash masih sama sesudah prompt —
        // file yang ditukar selama prompt tampil tidak ikut terpercaya.
        let stillSame = false;
        if (item.key.startsWith('hooks|')) {
          stillSame = hooksLib.discoverHooks({ cwd, home }).files
            .some(f => f.path === item.trustPath && f.hash === item.hash);
        } else {
          stillSame = mcpLib.discoverMcp({ cwd, home }).servers
            .some(m => m.trustPath === item.trustPath && m.hash === item.hash);
        }
        if (stillSame) {
          try { trustLib.recordTrust(item.trustPath, item.hash, { home }); } catch {}
        }
      }
    }
  }
  return hooksLib.discoverHooks({ cwd, home });
}

// Satu giliran delegasi custom command agent: (v0.27.0): prompt hasil
// substitusi jadi tugas subagent, laporan anak tampil sebagai jawaban
// giliran ini dan masuk riwayat sebagai pesan assistant. SessionStart /
// Stop hook tetap berlaku (ini giliran induk). Pesan user sudah
// dimasukkan pemanggil ke messages.
async function runDelegatedTurn(cfg, messages, { cwd, gate, signal, out = process.stdout,
  renderer, sessionStats, agentName, task, model, home, sessionId, hookState,
  hooksResult, fetchImpl, webEndpoints, askUser, jobs, globalSkillsDir, onCheckpoint, onBeforeCompact = null, mcp = null } = {}) {
  const r = renderer || new LinearRenderer(out, null, { markdown: cfg.markdown !== false, syntax: cfg.syntaxHighlight !== false, treeDiff: cfg.treeDiff, treeDiffLines: cfg.treeDiffLines });
  const stats = sessionStats || costLib.newCostStats();
  if (!stats.byKey) stats.byKey = {};
  let hooks = hooksResult || hooksLib.discoverHooks({ cwd, home });
  const hState = hookState || {};
  const sessId = sessionId || randomUUID();
  const turnT0 = Date.now();
  let status = 'selesai';
  r.setStatus('berpikir');
  try {
    hooks = await ensureExecutionTrust({ cwd, home, gate, state: hState, includeMcp: !!mcp, signal });
    if (!hState.sessionStarted) {
      hState.sessionStarted = true;
      const ss = await hooksLib.runHooks(hooks, 'SessionStart', { session_id: sessId, mode: gate && gate.mode }, { cwd, signal });
      emitNotes(r, out, hookNotes('SessionStart', ss.results));
    }
    const result = await spawnSubagent({
      cfg, cwd, gate, signal, agentName, task, model, home,
      sessionStats: stats, sessionId: sessId, hookState: hState, hooksResult: hooks,
      fetchImpl, webEndpoints, askUser, jobs, globalSkillsDir, onCheckpoint, onBeforeCompact, mcp,
    });
    messages.push({ role: 'assistant', content: result.text });
    r.beginResponse();
    if (r.text) r.text(result.final + '\n');
    r.endResponse();
    await r.usage({}, { ...cfg, model: result.model, provider: result.provider }, {
      messageCount: messages.filter(m => m.role !== 'system').length,
      sessionTotal: stats.total, steps: result.steps, durationMs: Date.now() - turnT0,
    });
    return result;
  } catch (e) {
    status = e && e.name === 'AbortError' ? 'dibatalkan' : 'gagal';
    try { r.setStatus('idle'); } catch {}
    throw e;
  } finally {
    try {
      const stop = await hooksLib.runHooks(hooks, 'Stop', { session_id: sessId, mode: gate && gate.mode, status }, { cwd });
      emitNotes(r, out, hookNotes('Stop', stop.results));
    } catch {}
  }
}


// Auto-compact (temuan 27): konteks mendekati batas window yang
// diketahui (>=85% estimasi) atau provider menolak karena konteks
// penuh -> riwayat lama diringkas otomatis SEKALI per giliran lalu
// giliran lanjut; user diberi tahu jujur, tidak loop. Window tidak
// diketahui = persen tidak dikarang, hanya jalur error provider.
// Return true bila riwayat benar-benar diganti ringkasan.
function autoCompactSplit(messages) {
  const split = splitForCompact(messages);
  if (split) return split;
  // Cadangan: <=2 giliran tapi isinya raksasa (mis. hasil tool besar
  // di giliran berjalan). Ringkas semua kecuali giliran user terakhir
  // utuh (rantai tool giliran berjalan tidak yatim).
  const system = messages.filter(m => m && m.role === 'system');
  const rest = messages.filter(m => m && m.role !== 'system');
  let lastUser = -1;
  rest.forEach((m, i) => { if (m.role === 'user') lastUser = i; });
  if (lastUser <= 0) return null;
  return { system, head: rest.slice(0, lastUser), tail: rest.slice(lastUser) };
}
async function autoCompactMessages(cfg, messages, { signal, toolDefs, onBeforeCompact, note, reason } = {}) {
  if (cfg.autoCompact === false) return false;
  const split = autoCompactSplit(messages);
  if (!split || !split.head.length) return false;
  const before = messages.length;
  const summary = await summarizeHistory(cfg, split.head, { signal });
  if (!summary || !summary.trim()) return false;
  let backup = null;
  if (typeof onBeforeCompact === 'function') {
    try { backup = onBeforeCompact(messages); } catch {}
  }
  const compacted = [
    ...split.system,
    { role: 'user', content: '[Ringkasan sesi sebelumnya — dibuat oleh auto-compact]\n' + summary.trim() },
    { role: 'assistant', content: 'Siap, saya lanjutkan berdasarkan ringkasan itu.' },
    ...split.tail,
  ];
  messages.splice(0, messages.length, ...compacted);
  if (typeof note === 'function') {
    note(`auto-compact: ${reason || 'konteks mendekati batas'} — riwayat lama diringkas otomatis (${before} → ${messages.length} pesan) dan giliran dilanjutkan` +
      (backup ? ` · backup riwayat penuh: ${backup}` : ''));
  }
  return true;
}
function contextUsagePercent(cfg, messages, toolDefs) {
  const win = resolveContextWindow(cfg) ||
    (Number(cfg.contextWindow) > 0 ? Math.floor(Number(cfg.contextWindow)) : null);
  if (!win) return null;
  const a = contextLib.analyzeContext({ messages, contextWindow: win, toolDefs: toolDefs || null });
  return a.percent;
}

// 1-500). Mentok + model masih minta tool + opts.askContinue ada (REPL/TUI
// interaktif) -> tanya user; lanjut = jatah ditambah sebesar batas lagi.
// Berhenti (ditolak/tanpa askContinue) = efek tool terakhir dilaporkan +
// satu langkah penutup tanpa tool untuk ringkasan (temuan 59).
// opts.readCache: Map deteksi baca-ulang read_file lintas giliran (sesi).
async function runTurn(cfg, messages, { cwd, gate, signal, out = process.stdout, renderer, sessionStats, maxSteps, askContinue, readCache, skills, globalSkillsDir, skillCache, onSkillsChanged, fetchImpl, webEndpoints, askUser, jobs, rulesResult, ruleInjected, home, depth = 0, toolAllowlist = null, costLabel = null, sessionId, hookState, hooksResult, onCheckpoint, onBeforeCompact = null, mcp = null } = {}) {
  // Belum ada provider: jangan pernah menghubungi alamat contoh
  // seolah konfigurasi pengguna (temuan 3).
  if (cfg && cfg.providerConfigured === false) throw new Error(copy.NO_PROVIDER_TEXT);
  const r = renderer || new LinearRenderer(out, null, { markdown: cfg.markdown !== false, syntax: cfg.syntaxHighlight !== false, treeDiff: cfg.treeDiff, treeDiffLines: cfg.treeDiffLines });
  const stats = sessionStats || costLib.newCostStats(); // total + rincian token sesi (lintas giliran bila objek dibagi pemanggil)
  if (!stats.byKey) stats.byKey = {};
  const limitRaw = Math.floor(Number(maxSteps != null ? maxSteps : cfg.maxSteps));
  const limit = Number.isFinite(limitRaw) && limitRaw >= 1 ? Math.min(500, limitRaw) : 50;
  const cache = readCache instanceof Map ? readCache : new Map();
  // State skill sesi ini (v0.18.0): indeks ditemukan segar tiap giliran
  // (kecuali pemanggil menyerahkan hasil discovery), dan diperbarui di
  // tempat sesudah install_skill berhasil — skill baru langsung bisa
  // di-load_skill pada giliran yang sama tanpa restart.
  const skillState = { result: skills || skillsLib.discoverSkills({ cwd, globalDir: globalSkillsDir }) };
  const skillCtx = {
    getSkills: () => skillState.result,
    refreshSkills: () => { skillState.result = skillsLib.discoverSkills({ cwd, globalDir: globalSkillsDir }); return skillState.result; },
    globalSkillsDir,
    skillCache: skillCache instanceof Map ? skillCache : new Map(),
    onSkillsChanged,
  };
  // Rules path-scoped (v0.26.0): discovery segar tiap giliran (kecuali
  // pemanggil menyerahkan hasilnya) supaya rule yang baru dipercaya
  // langsung aktif; ruleInjected dibagi pemanggil lintas giliran supaya
  // suntikan benar-benar sekali per sesi, bukan sekali per giliran.
  const rulesState = { result: rulesResult || rulesLib.discoverRules({ cwd, home }) };
  const injectedRules = ruleInjected instanceof Set ? ruleInjected : new Set();
  // Hooks (v0.27.0): discovery segar tiap giliran (hook yang baru
  // dipercaya langsung aktif); hookState dibagi pemanggil lintas giliran
  // supaya SessionStart benar-benar sekali per sesi.
  let hooks = hooksResult || hooksLib.discoverHooks({ cwd, home });
  const hState = hookState || {};
  const sessId = sessionId || randomUUID();
  const hookNoteList = []; // catatan hook error/timeout, ditampilkan akhir giliran
  // Tool efektif giliran ini: allowlist subagent + spawn_agent dicabut
  // dari anak (kedalaman maks 1) — ditegakkan saat eksekusi juga, bukan
  // hanya daftar yang ditawarkan ke model.
  const toolDefs = toolDefsFor(cfg, { allowlist: toolAllowlist, depth });
  // Tool MCP (v0.29.0): server terpercaya/global di-start malas di
  // sini; gagal start = tool tidak terekspos + status jujur di /mcp,
  // giliran tidak jatuh. Allowlist subagent menyaring tool MCP juga
  // (anak hanya dapat yang disebut eksplisit di definisi agent).
  // Trust eksekusi ditanya SEBELUM server MCP di-start / hook jalan.
  hooks = await ensureExecutionTrust({ cwd, home, gate, state: hState, includeMcp: !!mcp, signal });
  let mcpError = null;
  // Mode PLAN (v0.30.1): server MCP tidak di-start sama sekali —
  // tool-nya memang ditolak gate, start-nya sendiri adalah eksekusi.
  if (mcp && !(gate && gate.mode === 'plan')) {
    try {
      let defs = await mcp.toolDefs(signal);
      if (Array.isArray(toolAllowlist)) {
        const allow = new Set(toolAllowlist);
        defs = defs.filter(t => allow.has(t.function.name));
      }
      toolDefs.push(...defs);
    } catch (e) {
      if (e && e.name === 'AbortError') throw e; // Ctrl+C saat handshake MCP
      mcpError = e;
    }
  }
  const allowedTools = new Set(toolDefs.map(t => t.function.name));
  let lastUsage = null;
  let limitHit = false;
  const turnT0 = Date.now();
  let steps = 0; // langkah model giliran ini (untuk separator selesai)
  let budget = limit;
  let lastToolEffects = []; // efek batch tool terakhir (temuan 59)
  // Checkpoint otomatis (v0.25.0): pre-image file yang diubah giliran ini
  // dikumpulkan; bila >3 file atau >500 baris berubah, snapshot keadaan
  // SEBELUM giliran disimpan sesudah giliran (label otomatis).
  const turnPreImages = new Map(); // path -> oldContent|null (pertama)
  let turnChangedLines = 0;
  let autoCheckpointDone = false;
  const maybeAutoCheckpoint = () => {
    if (autoCheckpointDone) return;
    autoCheckpointDone = true;
    if (cfg.checkpointAuto === false) return;
    if (!(turnPreImages.size > 3 || turnChangedLines > 500)) return;
    try {
      const m = checkpointLib.createCheckpoint({
        cwd, auto: true, name: `otomatis · ${turnPreImages.size} file · ${turnChangedLines} baris`,
        entries: [...turnPreImages.entries()].map(([path, content]) => ({ path, content })),
      });
      if (onCheckpoint) { try { onCheckpoint(m); } catch {} } // /rewind: kaitkan ke snapshot giliran ini
      const skippedNote = m.skipped && m.skipped.length
        ? ` · ⚠ ${m.skipped.length} file TIDAK ikut tersimpan: ${m.skipped.join('; ')}` : '';
      const note = `[checkpoint otomatis ${m.id} — ${m.files.length} file sebelum giliran ini${skippedNote}; balikkan dengan /rollback ${m.id}]`;
      if (typeof r.note === 'function') r.note(note);
      else if (typeof r.addChat === 'function') r.addChat('system', note);
      else out.write(DIM + note + RESET + '\n');
    } catch {}
  };
  if ('_model' in r) r._model = cfg.model;
  r.setStatus('berpikir');
  let turnStatus = 'selesai';
  try {
    if (depth === 0 && !hState.sessionStarted) {
      hState.sessionStarted = true;
      const ss = await hooksLib.runHooks(hooks, 'SessionStart', { session_id: sessId, mode: gate && gate.mode }, { cwd, signal });
      emitNotes(r, out, hookNotes('SessionStart', ss.results));
    }
    if (mcpError) emitNotes(r, out, [`MCP gagal disiapkan: ${mcpError.message} — giliran lanjut tanpa tool MCP (cek /mcp)`]);
    let autoCompactTried = false; // sekali per giliran, tidak loop (temuan 27)
    const noteTurn = (text) => emitNotes(r, out, [text]);
    const onRetry = ({ attempt, maxRetries, delayMs, status }) => {
      noteTurn(`provider gangguan sementara${status ? ' (HTTP ' + status + ')' : ' (jaringan)'} — coba lagi ${attempt}/${maxRetries} dalam ${copy.fmtDurationMs(delayMs)}`);
    };
    for (;;) {
      steps++;
      r.beginResponse();
      let res;
      const sentImages = hasImageParts(messages);
      // Auto-compact preventif: estimasi >=85% window yang diketahui.
      if (!autoCompactTried && !(signal && signal.aborted)) {
        const pct = contextUsagePercent(cfg, messages, toolDefs);
        if (pct != null && pct >= 85) {
          autoCompactTried = true;
          try {
            await autoCompactMessages(cfg, messages, {
              signal, toolDefs, onBeforeCompact, note: noteTurn,
              reason: `konteks ~${Math.round(pct)}% dari window`,
            });
          } catch (e) {
            if (e && e.name === 'AbortError') throw e;
            noteTurn(`auto-compact gagal (${e.message}) — lanjut dengan riwayat utuh`);
          }
        }
      }
      try {
        res = await streamChat(cfg, messages, { signal, onText: t => r.text(t), toolDefs, onRetry });
      } catch (e) {
        // Provider menolak karena konteks penuh: ringkas sekali lalu
        // ulangi request yang sama (temuan 27). Gagal ringkas / masih
        // penuh = error aslinya yang dilaporkan, tidak loop.
        if (!autoCompactTried && isContextFullError(e) &&
            !(signal && signal.aborted) && e.name !== 'AbortError') {
          autoCompactTried = true;
          let compacted = false;
          try {
            compacted = await autoCompactMessages(cfg, messages, {
              signal, toolDefs, onBeforeCompact, note: noteTurn,
              reason: 'provider menolak karena konteks penuh',
            });
          } catch (ce) {
            if (ce && ce.name === 'AbortError') throw ce;
            noteTurn(`auto-compact gagal (${ce.message}) — riwayat tidak berubah`);
          }
          if (compacted) {
            try {
              res = await streamChat(cfg, messages, { signal, onText: t => r.text(t), toolDefs, onRetry });
            } catch (e2) {
              try { r.endResponse(); } catch {}
              if (sentImages) stripImageParts(messages);
              throw e2;
            }
          } else {
            try { r.endResponse(); } catch {}
            if (sentImages) stripImageParts(messages);
            throw e;
          }
        } else {
          try { r.endResponse(); } catch {}
          if (sentImages) {
            stripImageParts(messages); // jangan kirim ulang gambar yang ditolak
            if (isVisionReject(e) && e.name !== 'AbortError') {
              const err = new Error(`model ini menolak gambar (${cfg.model}) — coba model vision lain lewat /model, atau kirim tanpa lampiran gambar. Detail provider: ${e.message}`);
              err.name = 'VisionRejectError';
              throw err;
            }
          }
          throw e;
        }
      }
      if (sentImages) stripImageParts(messages); // cukup sekali kirim per giliran
      let { content, toolCalls, usage } = res;
      if (usage) { lastUsage = usage; if (r.usageDelta) r.usageDelta(usage); } // tiap respons, termasuk tool-only
      // /cost (v0.25.0): usage asli bila ada, perkiraan char/4 bila tidak.
      costLib.recordCost(stats, cfg, usage, {
        input: Math.ceil(messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : 0), 0) / 4),
        output: Math.ceil(((content || '').length + (res.reasoning || '').length) / 4),
      }, costLabel);
      // Fallback reasoning: content kosong + tidak ada tool call + reasoning ada isi
      // -> reasoning ditampilkan sebagai jawaban (dan masuk history). Kalau content
      // ada, reasoning dibuang (tidak ditampilkan, tidak masuk history).
      // Blok think yang disaring dari content (v0.15.0) ikut jadi kandidat
      // fallback bila content bersih jadi kosong total.
      const fbReasoning = (res.reasoning && res.reasoning.trim()) ? res.reasoning : (res.strippedThink || '');
      if (!content && !toolCalls.length && fbReasoning.trim()) {
        content = fbReasoning;
        if (r.reasoningFallback) r.reasoningFallback(content);
      }
      r.endResponse();
      // Guard respons kosong total: jangan berakhir diam, jangan simpan
      // pesan assistant kosong ke history.
      if (!content && !toolCalls.length) {
        const err = new Error(`Provider membalas kosong untuk model ${cfg.model} — model/server provider kemungkinan mati, coba /model lain.`);
        err.name = 'EmptyResponseError';
        err.code = 'KEYA_EMPTY_RESPONSE';
        throw err;
      }
      // ID efektif tiap call dihitung SEKALI dan dipakai konsisten di pesan
      // assistant + semua pesan tool. Fallback tanpa id dari provider:
      // sertakan indeks supaya unik (audit R4 — dua call sejenis dalam satu
      // respons tidak boleh berbagi id).
      // ID duplikat dari provider (temuan 30) diberi sufiks unik —
      // dua tool_call ber-id sama membuat provider menolak riwayat
      // berikutnya dan hasil tool tidak bisa dipasangkan pasti.
      const seenIds = new Set();
      const calls = toolCalls.map((c, i) => {
        let id = c.id || `call_${c.name}_${i}`;
        if (seenIds.has(id)) {
          let n = 2;
          while (seenIds.has(`${id}-${n}`)) n++;
          id = `${id}-${n}`;
        }
        seenIds.add(id);
        return { ...c, _id: id };
      });
      const msg = { role: 'assistant', content: content || null };
      if (calls.length) {
        msg.tool_calls = calls.map(c => ({ id: c._id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } }));
      }
      messages.push(msg);
      if (!calls.length) break;
      // Penanda sisa call yang dibatalkan: pesan tool WAJIB ada untuk tiap
      // tool_call di riwayat, kalau tidak provider menolak request berikut.
      const cancelRest = (from) => {
        for (let k = from; k < calls.length; k++) {
          messages.push({ role: 'tool', tool_call_id: calls[k]._id, content: 'Dibatalkan oleh user (Ctrl+C) — tool tidak dijalankan.' });
        }
      };
      for (let ci = 0; ci < calls.length; ci++) {
        const call = calls[ci];
        // Audit T1: sinyal abort dicek di kepala loop tool DAN sebelum
        // prompt izin — sesudah Ctrl+C tidak ada tool berikutnya yang
        // dieksekusi dan tidak ada prompt izin baru yang muncul.
        if (signal && signal.aborted) { cancelRest(ci); throw makeAbortError(); }
        let args = {};
        let argsError = null;
        try { args = JSON.parse(call.arguments || '{}'); } catch (e) { argsError = e; }
        if (!argsError && (!args || typeof args !== 'object' || Array.isArray(args))) {
          // Argumen null/angka/string/array (temuan 9): dulu summarize
          // melempar TypeError, giliran runtuh dan tool_calls di
          // riwayat yatim tanpa pasangan hasil. Sekarang error tool
          // biasa yang bisa dipulihkan model.
          argsError = new Error(`argumen harus objek JSON, diterima ${args === null ? 'null' : Array.isArray(args) ? 'array' : typeof args}`);
        }
        if (argsError) {
          // Audit R1: argumen JSON rusak = error jelas ke model, BUKAN {}
          // diam-diam (yang dulu bisa jadi write_file kosong "OK").
          const result = `✗ argumen tool ${call.name} bukan JSON valid (${argsError.message}) — tool tidak dijalankan. Kirim ulang argumen lengkap sebagai objek JSON valid.`;
          r.toolStart(call.name, {}, {});
          r.toolResult(call.name, result, true, {});
          messages.push({ role: 'tool', tool_call_id: call._id, content: result });
          continue;
        }
        // willAsk: tool ini akan memicu prompt izin -> renderer menahan
        // animasi tool sampai izin diputuskan (lihat LinearRenderer.toolStart).
        // ask_user juga menahan animasi: kotak tanya yang memegang layar,
        // spinner tool tidak boleh menimpanya (v0.22.0).
        const isAsk = call.name === 'ask_user';
        // willAsk memperhitungkan auto per kategori + web di mode plan
        // (plan web minta izin; tulis/bash/install di plan ditolak
        // tanpa prompt jadi tidak menahan animasi).
        const category = toolCategory(call.name, args, cwd);
        const willAsk = isAsk || (!!category && !!gate.interactive &&
          (category === 'eksekusi' ? gate.mode === 'ask' : !autoFor(gate, category)) &&
          (gate.mode === 'ask' || (gate.mode === 'plan' && (WEB_TOOLS.has(call.name) || category === 'rahasia'))));
        r.toolStart(call.name, args, { willAsk, phase: isAsk ? 'menunggu jawaban' : undefined });
        if (signal && signal.aborted) {
          if (r.toolResult) r.toolResult(call.name, 'Dibatalkan oleh user (Ctrl+C).', true, args, {});
          messages.push({ role: 'tool', tool_call_id: call._id, content: 'Dibatalkan oleh user (Ctrl+C) — tool tidak dijalankan.' });
          cancelRest(ci + 1);
          throw makeAbortError();
        }
        let result;
        let oldContent; // snapshot isi file sebelum write/edit (diisi di blok eksekusi)
        let oldContentKnown = true; // false = isi lama tidak terbaca (bukan file baru)
        let perm;
        let executed = false;
        if (!allowedTools.has(call.name)) {
          // Allowlist/kedalaman ditegakkan di eksekusi: model anak yang
          // tetap memanggil spawn_agent / tool di luar allowlist ditolak.
          result = gate && gate.mode === 'plan' && call.name.indexOf('mcp__') === 0
            ? 'Ditolak: mode plan (hanya baca) — tool MCP ' + call.name +
              ' tidak dijalankan dan servernya tidak di-start.'
            : depth >= 1 && call.name === 'spawn_agent'
            ? 'Ditolak: spawn_agent tidak tersedia di dalam subagent (kedalaman maks 1).'
            : `Ditolak: tool ${call.name} tidak tersedia untuk agent ini (allowlist: ${[...allowedTools].join(', ') || 'kosong'}).`;
          perm = result;
        } else {
          // Hook PreToolUse (v0.27.0) sebelum gate izin: blokir eksplisit
          // (exit nonzero / JSON decision block) = tool tidak jalan,
          // alasan sampai ke model; timeout/error hanya catatan.
          const pre = await hooksLib.runHooks(hooks, 'PreToolUse',
            { tool: call.name, args, session_id: sessId, mode: gate && gate.mode }, { cwd, signal });
          hookNoteList.push(...hookNotes('PreToolUse', pre.results));
          if (pre.blocked) {
            result = `Ditolak: diblokir hook PreToolUse [${pre.blocked.source}]: ${pre.blocked.reason}`;
            perm = result;
          } else {
            perm = await checkPermission(gate, call.name, args, cwd, signal);
          }
        }
        // KRITIS (audit): abort yang tiba SELAMA prompt izin / hook
        // PreToolUse berjalan tidak boleh tetap mengeksekusi tool hanya
        // karena jawabannya 'y'. Cek signal tepat sebelum eksekusi:
        // tool tidak jalan, pesan dibatalkan untuk call ini + sisa,
        // giliran berhenti bersih.
        if (signal && signal.aborted) {
          if (r.toolResult) r.toolResult(call.name, 'Dibatalkan oleh user (Ctrl+C).', true, args, {});
          messages.push({ role: 'tool', tool_call_id: call._id, content: 'Dibatalkan oleh user (Ctrl+C) — tool tidak dijalankan.' });
          cancelRest(ci + 1);
          throw makeAbortError();
        }
        if (perm !== true) result = perm;
        else {
          executed = true;
          // ask_user: animasi tool tidak dimulai — UI pertanyaan yang tampil.
          if (r.toolExec && !isAsk) r.toolExec();
          // Snapshot isi lama untuk /undo (hanya write/edit; bash tidak di-undo).
          if (call.name === 'write_file' || call.name === 'edit_file') {
            try { oldContent = readGuardedFile(cwd, args.path, 'utf8'); }
            catch (e) {
              // Hanya ENOENT = file baru (temuan 13). Error baca lain:
              // isi lama TIDAK diketahui — undo/checkpoint tidak boleh
              // mencatatnya sebagai file baru (undo akan menghapus
              // file lama). Tulis tetap jalan, catatan undo dilewati.
              if (e && e.code === 'ENOENT') oldContent = null;
              else { oldContent = undefined; oldContentKnown = false; }
            }
          }
          try {
            if (call.name === 'spawn_agent') {
              // Subagent (v0.27.0): runTurn anak konteks bersih; hasil
              // balik laporan akhir + ringkasan saja.
              const sub = await spawnSubagent({
                cfg, cwd, gate, signal, home,
                agentName: typeof args.agent === 'string' && args.agent ? args.agent : null,
                task: args.task, model: typeof args.model === 'string' && args.model ? args.model : null,
                isolation: typeof args.isolation === 'string' && args.isolation ? args.isolation : null,
                sessionStats: stats, sessionId: sessId, hookState: hState, hooksResult: hooks,
                fetchImpl, webEndpoints, askUser: askUser || gate.askUser, jobs, globalSkillsDir, depth, onCheckpoint, onBeforeCompact, mcp,
              });
              result = sub.text;
            } else {
              result = await execTool(call.name, args, { cwd, signal, readCache: cache, fetchImpl, webEndpoints, askUser: askUser || gate.askUser, jobs, mcp, allowSecretPaths: category === 'rahasia' ? [args.path] : [], ...skillCtx }); // signal: Ctrl+C membunuh proses bash anak (T2)
            }
          } catch (e) {
            // Abort (Ctrl+C di tengah subagent) jadi hasil tool supaya
            // riwayat tool_calls tetap berpasangan; kepala loop tool
            // berikutnya / request berikut yang membatalkan giliran.
            result = e && e.name === 'AbortError'
              ? 'Dibatalkan oleh user (Ctrl+C) — tool/subagent dihentikan.'
              : '✗ ' + e.message;
          }
          if (!/^(✗|Error|Ditolak)/.test(String(result)) && oldContent !== undefined && oldContentKnown) {
            // Hash isi SETELAH penulisan dicatat untuk cek konflik /undo.
            let newContent = null;
            try { newContent = readGuardedFile(cwd, args.path, 'utf8'); } catch {}
            try { pushUndo(cwd, args.path, oldContent, newContent); } catch {}
            if (!turnPreImages.has(args.path)) turnPreImages.set(args.path, oldContent);
            try { const d = diffStat(oldContent, newContent); turnChangedLines += d.add + d.del; } catch {}
          }
        }
        if (executed && !oldContentKnown && !/^(✗|Error|Ditolak)/.test(String(result))) {
          hookNoteList.push(`isi lama ${args.path} tidak terbaca sebelum ditulis — undo/checkpoint untuk edit ini tidak dicatat (supaya undo tidak menghapus file lama)`);
        }
        // Rule path-scoped (v0.26.0): tool yang benar-benar jalan dan
        // menyentuh file cocok menyeret rule-nya ke hasil tool — model
        // membacanya sebelum langkah berikut (mis. sebelum mengedit file
        // yang baru dibaca). Sekali per sesi per rule; yang ditolak gate
        // tidak menyentuh apa pun, jadi tidak menyuntikkan.
        const displayResult = result; // tree menampilkan hasil asli, tanpa blok rule
        if (executed) {
          // Hook PostToolUse (v0.27.0): hanya tool yang benar-benar
          // jalan; error/timeout hook = catatan, hasil tool utuh.
          const post = await hooksLib.runHooks(hooks, 'PostToolUse',
            { tool: call.name, args, session_id: sessId, mode: gate && gate.mode, result: String(displayResult), is_error: /^(✗|Error|Ditolak)/.test(String(displayResult)) }, { cwd, signal });
          hookNoteList.push(...hookNotes('PostToolUse', post.results));
        }
        // Temuan 18: suntik hanya sesudah tool SUKSES. Tool yang
        // gagal (✗/Ditolak) tidak menyentuh file secara sah —
        // menyuntik di situ menandai rule "sudah" untuk sesi dan
        // menanamnya permanen di riwayat padahal belum berlaku.
        if (executed && !/^(✗|Error|Ditolak)/.test(String(displayResult))) {
          for (const touched of rulesLib.toolTouchedPaths(call.name, args)) {
            for (const rule of rulesLib.rulesForPath(rulesState.result, touched, injectedRules, cwd)) {
              injectedRules.add(rule.name);
              result = String(result) + rulesLib.ruleInjectionText(rule, touched, cwd);
            }
          }
        }
        const isErr = /^(✗|Error|Ditolak)/.test(String(displayResult));
        // Efek tool dicatat per batch (temuan 59): bila batas langkah
        // mentok sesudah batch ini, efeknya dilaporkan eksplisit —
        // bukan hilang karena model tidak sempat melihat hasilnya.
        if (ci === 0) lastToolEffects = [];
        lastToolEffects.push({
          name: call.name, ok: !isErr,
          snippet: String(displayResult).replace(/\s+/g, ' ').trim().slice(0, 120),
        });
        // meta.oldContent: isi file sebelum write/edit (snapshot undo di
        // atas) — dipakai renderer untuk anak ringkasan "+n −n baris".
        r.toolResult(call.name, displayResult, isErr, args, { oldContent, oldContentUnknown: !oldContentKnown });
        messages.push({ role: 'tool', tool_call_id: call._id, content: String(result) });
      }
      // Jatah langkah habis dan respons terakhir masih berisi tool calls:
      // interaktif -> tanya lanjut (jatah +limit), non-interaktif -> berhenti.
      if (steps >= budget) {
        let lanjut = false;
        if (askContinue && !(signal && signal.aborted)) {
          if (typeof r.flushTree === 'function') r.flushTree(true);
          try { lanjut = !!(await askContinue({ limit, steps, signal })); } catch { lanjut = false; }
        }
        if (lanjut) budget += limit;
        else { limitHit = true; break; }
      }
    }
  } catch (e) {
    turnStatus = e && e.name === 'AbortError' ? 'dibatalkan' : 'gagal';
    maybeAutoCheckpoint();
    if (depth === 0) {
      try {
        const stop = await hooksLib.runHooks(hooks, 'Stop', { session_id: sessId, mode: gate && gate.mode, status: turnStatus }, { cwd });
        hookNoteList.push(...hookNotes('Stop', stop.results));
      } catch {}
      emitNotes(r, out, hookNoteList);
    } else {
      for (const n of hookNoteList) if (typeof r.note === 'function') r.note(n);
    }
    r.setStatus('idle');
    throw e;
  }
  // Temuan 59: batas langkah = maks `limit` langkah yang boleh
  // memanggil tool. Mentok sesudah batch tool terakhir TIDAK berhenti
  // diam: efek tool terakhir dilaporkan, lalu satu langkah penutup
  // TANPA tool diminta supaya model merangkum apa yang sudah terjadi
  // dan apa yang belum selesai (langkah penutup ini di luar jatah
  // tool, tercatat di /cost seperti request biasa). Penutup gagal /
  // kosong / tetap minta tool = dicatat jujur, tidak dikarang.
  if (limitHit) {
    const effects = lastToolEffects.length
      ? lastToolEffects.map(e => `${e.name} ${e.ok ? '✓' : '✗'} ${e.snippet}`).join('; ')
      : '(tidak ada tool pada langkah terakhir)';
    const note = `Batas ${limit} langkah tercapai — tugas dihentikan di tengah jalan. Tool terakhir: ${effects}`;
    if (typeof r.addChat === 'function') r.addChat('system', note);
    else if (typeof r.note === 'function') r.note(note);
    else out.write(DIM + '[' + note + ']' + RESET + '\n');
    if (!(signal && signal.aborted)) {
      messages.push({
        role: 'user',
        content: `[Sistem: batas ${limit} langkah tercapai dan tugas dihentikan di tengah jalan. ` +
          `Hasil tool terakhir sudah ada di riwayat di atas (${effects}). ` +
          'Beri ringkasan penutup singkat: apa yang sudah selesai/berubah, apa yang belum, dan langkah berikutnya yang disarankan. Jangan memanggil tool.]',
      });
      steps++;
      r.beginResponse();
      let closingNote = null;
      try {
        const res = await streamChat(cfg, messages, { signal, retryMax: 0, onText: t => r.text(t), toolDefs: [], onRetry: ({ attempt, maxRetries, delayMs, status }) => emitNotes(r, out, [`provider gangguan sementara${status ? ' (HTTP ' + status + ')' : ' (jaringan)'} — coba lagi ${attempt}/${maxRetries} dalam ${copy.fmtDurationMs(delayMs)}`]) });
        if (res.usage) { lastUsage = res.usage; if (r.usageDelta) r.usageDelta(res.usage); }
        costLib.recordCost(stats, cfg, res.usage, {
          input: Math.ceil(messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : 0), 0) / 4),
          output: Math.ceil(((res.content || '').length + (res.reasoning || '').length) / 4),
        }, costLabel);
        let content = res.content;
        const fb = (res.reasoning && res.reasoning.trim()) ? res.reasoning : (res.strippedThink || '');
        if (!content && fb.trim()) {
          content = fb;
          if (r.reasoningFallback) r.reasoningFallback(content);
        }
        r.endResponse();
        if (content) messages.push({ role: 'assistant', content });
        else closingNote = 'langkah penutup membalas kosong — ringkasan penutup tidak ada, efek tool terakhir di atas adalah laporan terakhirnya';
        if (res.toolCalls && res.toolCalls.length) {
          closingNote = (closingNote ? closingNote + '; ' : '') +
            `model tetap meminta ${res.toolCalls.length} tool pada langkah penutup — permintaan itu diabaikan, tidak dijalankan`;
        }
      } catch (e) {
        try { r.endResponse(); } catch {}
        closingNote = e && e.name === 'AbortError'
          ? 'langkah penutup dibatalkan (Ctrl+C) — ringkasan penutup tidak ada'
          : `langkah penutup gagal (${e.message}) — ringkasan penutup tidak ada, efek tool terakhir di atas adalah laporan terakhirnya`;
      }
      if (closingNote) {
        const cn = `[penutup batas langkah] ${closingNote}.`;
        if (typeof r.addChat === 'function') r.addChat('system', cn);
        else if (typeof r.note === 'function') r.note(cn);
        else out.write(DIM + cn + RESET + '\n');
      }
    }
  }
  maybeAutoCheckpoint();
  if (depth === 0) {
    // Hook Stop (v0.27.0) di akhir giliran induk; catatan hook
    // error/timeout giliran ini ditampilkan jujur sebelum kotak selesai.
    try {
      const stop = await hooksLib.runHooks(hooks, 'Stop', { session_id: sessId, mode: gate && gate.mode, status: limitHit ? 'batas-langkah' : turnStatus }, { cwd });
      hookNoteList.push(...hookNotes('Stop', stop.results));
    } catch {}
    emitNotes(r, out, hookNoteList);
  } else {
    for (const n of hookNoteList) if (typeof r.note === 'function') r.note(n);
  }
  await r.usage(lastUsage || {}, cfg, { messageCount: messages.filter(m => m.role !== 'system').length, sessionTotal: stats.total, steps, durationMs: Date.now() - turnT0 });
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
async function fetchModels(provider, { timeoutMs = 15000, signal = null } = {}) {
  const base = String((provider && provider.baseURL) || '').replace(/\/+$/, '');
  if (!base) throw new Error('Alamat API (baseURL) provider kosong — tambahkan/perbaiki provider lewat keya provider.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onOuterAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  try {
    const res = await fetch(base + '/models', {
      signal: ctrl.signal,
      headers: provider.apiKey ? { Authorization: 'Bearer ' + provider.apiKey } : {},
    });
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 300); } catch {}
      const err = new Error(copy.providerErrorText(res.status, redactUrlsInText(detail), { model: provider.model }));
      err.status = res.status;
      throw err;
    }
    // Body dibaca DI DALAM jangkauan timer (audit S1): dulu clearTimeout
    // jalan begitu header tiba, jadi body yang menggantung = hang selamanya.
    let j;
    try { j = await res.json(); }
    catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw new Error(`Respons daftar model dari ${redactUrl(base)} bukan JSON valid — alamat API ini mungkin bukan endpoint OpenAI-compatible. Periksa alamat API provider aktif.`);
    }
    return parseModelsResponse(j);
  } catch (e) {
    if (e.name === 'AbortError') {
      if (signal && signal.aborted) throw e; // Ctrl+C user, bukan timeout
      throw new Error(`Provider tidak menjawab dalam ${copy.fmtDurationMs(timeoutMs)} saat mengambil daftar model dari ${redactUrl(base)} — periksa koneksi dan alamat API, lalu coba lagi.`);
    }
    if (/\(HTTP \d+\)|^Respons daftar model/.test(e.message)) throw e;
    const why = (e.cause && (e.cause.code || e.cause.message)) || e.message;
    throw new Error(copy.providerNetworkText(redactUrl(base), redactUrlsInText(why)));
  } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onOuterAbort); }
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
async function summarizeHistory(cfg, head, { signal = null } = {}) {
  const lines = [];
  // Content parts (gambar): hanya teks + penanda yang masuk transkrip
  // ringkasan — base64 tidak dikirim ulang ke provider (temuan 57).
  const textOf = (content) => {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      const texts = content.filter(part => part && part.type === 'text').map(part => part.text);
      const n = content.filter(part => part && part.type === 'image_url').length;
      return texts.join('\n') + (n ? `\n[gambar terlampir: ${n} gambar]` : '');
    }
    return '';
  };
  for (const m of head) {
    // Cap per pesan: transkrip ringkasan sendiri tidak boleh
    // melebihi window yang sedang diselamatkan (temuan 27).
    const cap = (t) => t.length > 4000 ? t.slice(0, 4000) + '…[dipotong]' : t;
    if (m.role === 'user') lines.push('USER: ' + cap(textOf(m.content)));
    else if (m.role === 'assistant') {
      let s = 'KEYA: ' + cap(textOf(m.content));
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        s += ' [memanggil tool: ' + m.tool_calls.map(c => (c.function && c.function.name) || '?').join(', ') + ']';
      }
      lines.push(s);
    } else if (m.role === 'tool') lines.push('HASIL TOOL: ' + String(m.content || '').slice(0, 500));
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  const onOuterAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  try {
    const res = await fetchProvider(cfg, '/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {}) },
      body: JSON.stringify({
        model: cfg.model,
        stream: false,
        messages: [{ role: 'user', content: COMPACT_PROMPT + '\n\n--- TRANSKRIP ---\n' + lines.join('\n') }],
      }),
    });
    // Body (res.text/res.json) dibaca SEBELUM clearTimeout (audit S1):
    // header tiba bukan berarti selesai — body menggantung harus kena
    // timeout yang sama, bukan hang selamanya.
    if (!res.ok) {
      const err = new Error(copy.providerErrorText(res.status, redactUrlsInText((await res.text()).slice(0, 300)), { model: cfg.model }));
      err.status = res.status;
      err.retryAfterMs = parseRetryAfterMs(
        res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null);
      throw err;
    }
    const j = await res.json();
    const content = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    return typeof content === 'string' ? content : '';
  } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onOuterAbort); }
}

module.exports = { streamChat, parseRetryAfterMs, isTransientProviderError, isContextFullError, autoCompactMessages, autoCompactSplit, hasImageParts, stripImageParts, isVisionReject, systemPrompt, checkPermission, toolCategory, ensureExecutionTrust, runTurn, spawnSubagent, runDelegatedTurn, NullRenderer, listModels, fetchModels, parseModelsResponse, splitForCompact, buildCompacted, historyStats, summarizeHistory, runBash, briefArgs, LinearRenderer, diffStat, bashExit, toolChild, treeDiffData, expandDiffData, expandDiffText, mergeExpandDiff, capExpandLines, EXPAND_MAX_LINES, EXPAND_MAX_BYTES, hiddenDiffMarker, clipStyledWord, splitLines, formatTree, writingFrame, writeLineTotal, writingShown, ThinkStripper, stripThinkBlocks, DIM, BOLD, RESET, CYAN };
