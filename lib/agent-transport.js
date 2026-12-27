'use strict';
// Transport provider (dipisah dari lib/agent.js, v0.32.0): fetch
// provider, streaming SSE chat (think-strip, batas ukuran, retry),
// dan daftar model. Antarmuka: streamChat(cfg,messages,opts),
// fetchModels/listModels/parseModelsResponse, ThinkStripper,
// stripThinkBlocks, parseRetryAfterMs, isTransientProviderError,
// isContextFullError. Tidak tahu apa-apa soal renderer/gate.
const { str: strOrEmpty, AbortController, fetch, readTextCapped } = require('./compat');
const { toolDefsFor } = require('./tools');
const copy = require('./copy');
const { redactUrl, redactUrlsInText } = require('./redact');
const { providerParamsFor, gzipRequestFor } = require('./config');
const zlib = require('zlib');
const { providerCandidates, isFailoverEligible, failoverReason } = require('./resilience');
const comboLib = require('./combo');
const providerStatus = require('./provider-status');

// Body request + header kompresi (temuan 37): gzip hanya opt-in
// per provider (gzipRequestFor) dan hanya body >=16 KB — di bawah
// itu overhead kompresi tidak sepadan. Return { body, headers }.
const GZIP_MIN_BYTES = 16 * 1024;
function encodeRequestBody(cfg, jsonText) {
  const text = String(jsonText);
  if (!gzipRequestFor(cfg) || Buffer.byteLength(text, 'utf8') < GZIP_MIN_BYTES) {
    return { body: text, headers: {} };
  }
  return { body: zlib.gzipSync(Buffer.from(text, 'utf8'), { level: 6 }),
    headers: { 'Content-Encoding': 'gzip' } };
}

// Redirect provider (temuan 44): 307/308 bawaan fetch mengirim
// ulang BODY (prompt + tool) ke host tujuan — lintas origin itu
// membocorkan isi request ke pihak yang tidak dipilih user.
// Sekarang manual: hanya same-origin yang diikuti (maks 5 hop,
// 307/308 body sama; GET 301/302/303 diikuti); lintas origin atau
// POST 301/302/303 ditolak jujur dengan alamat tujuan teredaksi —
// user memasang alamat tujuan langsung di config bila memang sah.
async function fetchSameOriginRedirects(url, opts) {
  let current = url;
  for (let hop = 0; ; hop++) {
    const res = await fetch(current, { ...opts, redirect: 'manual' });
    const location = res.headers && typeof res.headers.get === 'function'
      ? res.headers.get('location') : null;
    if (![301, 302, 303, 307, 308].includes(res.status) || !location) return res;
    let next;
    try { next = new URL(location, current); } catch { return res; }
    const method = String((opts && opts.method) || 'GET').toUpperCase();
    const crossOrigin = next.origin !== new URL(current).origin;
    const dropsBody = [301, 302, 303].includes(res.status) && method !== 'GET' && method !== 'HEAD';
    if (crossOrigin || dropsBody || hop >= 5) {
      try { if (res.body && res.body.cancel) await res.body.cancel(); } catch {}
      const err = new Error(crossOrigin
        ? `Provider membalas redirect HTTP ${res.status} ke origin lain (${redactUrl(next.href)}) — ditolak: body request dan kunci API tidak diteruskan ke host yang tidak kamu pilih. Bila alamat itu sah, pasang langsung sebagai alamat API provider.`
        : dropsBody
          ? `Provider membalas redirect HTTP ${res.status} untuk request ${method} (${redactUrl(next.href)}) — ditolak karena redirect itu membuang body request. Pasang alamat tujuan langsung sebagai alamat API provider.`
          : 'Provider redirect berputar lebih dari 5 kali — periksa alamat API provider aktif.');
      err.status = res.status;
      err.redirectRefused = true;
      throw err;
    }
    try { if (res.body && res.body.cancel) await res.body.cancel(); } catch {}
    current = next.href;
  }
}
async function fetchProvider(cfg, path, opts) {
  try { return await fetchSameOriginRedirects(cfg.baseURL + path, opts); }
  catch (e) {
    if (e.name === 'AbortError' || e.redirectRefused) throw e;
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

// Teks dari content delta/message provider (v0.51.0, audit tahap 4a
// temuan 13): sebagian provider mengirim content sebagai ARRAY part
// ({type:'text',text}, {type:'output_text',text}, string polos) —
// dulu String(array) tampil "[object Object]" ke user dan riwayat.
// Part non-teks (gambar/refusal tanpa teks) diabaikan, bukan ditebak.
function contentTextOf(value) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  let out = '';
  for (const part of value) {
    if (typeof part === 'string') out += part;
    else if (part && typeof part === 'object' && typeof part.text === 'string' &&
        (part.type === 'text' || part.type === 'output_text' || part.type === undefined)) {
      out += part.text;
    }
  }
  return out;
}

// Batas streaming (temuan 60): provider rusak/jahat tidak boleh
// menumbuhkan buffer tanpa batas di HP. Baris SSE tanpa newline,
// konten/reasoning, dan argumen tool semuanya dicap; melewati cap =
// error jujur, bukan OOM. Timeout absolut membatasi total satu
// respons streaming walau data terus menetes (timeout diam saja bisa
// ditahan selamanya oleh tetesan berkala).
const STREAM_LINE_MAX = 1024 * 1024;        // satu baris SSE maks 1 MB
const STREAM_CONTENT_MAX = 4 * 1024 * 1024; // konten + reasoning maks 4 MB
const STREAM_ARGS_MAX = 4 * 1024 * 1024;    // argumen satu tool call maks 4 MB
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
const RETRY_AFTER_MAX_MS = 120000; // batas wajar tunggu Retry-After
function isTransientProviderError(e) {
  if (!e || e.name === 'AbortError') return false;
  // Kuota habis (temuan 45): retry ke provider yang sama membabi
  // buta — kuota tidak pulih dalam hitungan detik backoff. Failover
  // ke cadangan tetap boleh (kuota cadangan bisa beda).
  if (e.quotaExhausted) return false;
  if (e.name === 'IdleTimeoutError' || e.name === 'StreamTimeoutError' ||
      e.name === 'StreamTooLargeError' || e.name === 'FirstTokenTimeoutError') return false;
  if (typeof e.status === 'number') {
    return e.status === 408 || e.status === 425 || e.status === 429 || e.status >= 500;
  }
  return !!e.transient;
}
function isContextFullError(e) {
  if (!e) return false;
  const text = String(e.message || '') + ' ' + String(e.providerDetail || '');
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

// Failover provider (v0.33.0): sesudah retry transien provider yang
// sedang melayani habis, request yang sama dicoba ke provider
// cadangan berikutnya (urutan config fallbackProviders, model +
// kunci milik cadangan itu). Hanya gangguan transien (408/425/429/
// 5xx/jaringan) dan hanya sebelum teks apa pun tampil — error
// permanen (401/403/400) berhenti jujur, teks yang sudah streaming
// tidak digandakan. cfg pemanggil tidak diubah: provider aktif
// config tetap pilihan user, hasil menyebut servedBy yang melayani.
//
// Combo models (v0.62.0): combo aktif menggantikan rantai
// kandidat dengan anggotanya (lintas provider, model per anggota);
// fallbackProviders tidak ditambahkan di belakang combo — combo
// adalah pilihan eksplisit yang lebih baru, disebut di /combo +
// docs. Strategi fallback: anggota pertama gagal transien /
// melewati batas token pertama / modelnya 404 (hilang di server)
// -> anggota berikut, tanpa mengulang tool yang sudah selesai
// (failover di batas request, sama seperti v0.33). Rotasi:
// mulai dari anggota giliran ini (cfg.comboTurn dari runTurn),
// gagal transien lanjut ke anggota berikut melingkar. Vote:
// lihat streamChatVote. Batas token pertama dengan combo TIDAK
// ditahan untuk prompt interaktif selama masih ada anggota
// berikut — pindah otomatis memang tujuan combo; anggota
// terakhir yang lambat tetap memicu prompt/error seperti biasa.
function comboChain(cfg) {
  const combo = comboLib.activeComboOf(cfg);
  if (!combo) return null;
  const turn = cfg.comboTurn && cfg.comboTurn.name === combo.name ? cfg.comboTurn : null;
  const startIndex = turn && Number.isInteger(turn.startIndex) ? turn.startIndex : 0;
  const candidates = comboLib.comboCandidates(cfg, combo, {
    startIndex, wrap: combo.strategy === 'rotasi',
  });
  return { combo, candidates };
}
function comboNoUsableError(cfg, combo) {
  const problems = comboLib.comboProblems(cfg, combo.name);
  const err = new Error(
    `Combo "${combo.name}" aktif tapi tidak punya anggota yang bisa dipakai — request tidak dikirim ke mana pun. ` +
    (problems.length ? problems.join('; ') + '. ' : '') +
    'Perbaiki lewat /combo, atau matikan dengan /combo pakai off.');
  err.code = 'KEYA_COMBO_NO_MEMBER';
  return err;
}

async function streamChat(cfg, messages, opts = {}) {
  const chain = comboChain(cfg);
  if (chain && !chain.candidates.length) throw comboNoUsableError(cfg, chain.combo);
  if (chain && chain.combo.strategy === 'vote' && opts.allowVote &&
      chain.candidates.length > 1) {
    return streamChatVote(cfg, chain, messages, opts);
  }
  // noFailoverOnFirstTokenTimeout (v0.48.0, audit tahap 1 temuan 3):
  // mode interaktif menahan failover HANYA untuk batas token pertama
  // (user yang memilih lanjut/ganti/batal) — error transien lain
  // (429/5xx/jaringan) tetap failover ke cadangan seperti pipa.
  // Dulu noFailover mematikan failover semua error di interaktif.
  const candidates = chain ? chain.candidates : providerCandidates(cfg);
  let emitted = false;
  const onText = opts.onText
    ? (t) => { if (String(t).trim()) emitted = true; opts.onText(t); }
    : undefined;
  let lastError = null;
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    try {
      const res = await streamChatWithRetries(cand, messages, { ...opts, onText });
      res.servedBy = { provider: cand.provider || null, model: cand.model };
      res.servedCfg = cand;
      if (chain) res.combo = { name: chain.combo.name, strategy: chain.combo.strategy };
      return res;
    } catch (e) {
      lastError = e;
      const next = candidates[i + 1];
      // Model anggota combo hilang di server (404) = pindah anggota
      // berikut; di luar combo 404 tetap permanen seperti dulu.
      const comboModelGone = !!chain && e && e.status === 404;
      if (!next || emitted || (opts.signal && opts.signal.aborted) ||
          !(isFailoverEligible(e) || comboModelGone)) throw e;
      if (!chain && opts.noFailoverOnFirstTokenTimeout && e &&
          e.code === 'KEYA_FIRST_TOKEN_TIMEOUT') throw e;
      if (typeof opts.onPhase === 'function') {
        try { opts.onPhase('menghubungi', { failover: true }); } catch {}
      }
      if (typeof opts.onFailover === 'function') {
        try {
          opts.onFailover({
            from: cand.provider || '-', to: next.provider || '-',
            fromModel: cand.model, toModel: next.model,
            status: e.status || null,
            reason: comboModelGone && !isFailoverEligible(e)
              ? 'model tidak ditemukan (HTTP 404)' : failoverReason(e),
            combo: chain ? chain.combo.name : null,
            strategy: chain ? chain.combo.strategy : null,
          });
        } catch {}
      }
    }
  }
  throw lastError;
}

// Vote (v0.62.0), hanya bila layak + aman: anggota pertama
// ditanya DENGAN tool seperti biasa, teksnya ditahan (belum
// tampil). Bila ia meminta tool, atau jawabannya kosong/panjang,
// vote tidak jalan — teks ditampilkan apa adanya dan giliran
// berjalan normal. Hanya jawaban teks singkat tanpa tool yang
// divote: anggota lain (maks VOTE_MAX_MEMBERS total) ditanya
// TANPA tool secara paralel, suara mayoritas deterministik
// menang, tool dari jawaban vote tidak pernah dijalankan
// (toolCalls anggota lain dibuang). Biaya berlipat disebut lewat
// onVote SEBELUM request tambahan dikirim; beforeVoteExtra
// (penjaga budget pemanggil) boleh membatalkan vote tambahan.
// Semua jawaban + usage per anggota dikembalikan di res.vote
// supaya akuntansi token per model jujur.
async function streamChatVote(cfg, chain, messages, opts) {
  const { combo, candidates } = chain;
  const voters = candidates.slice(0, comboLib.VOTE_MAX_MEMBERS);
  let buffered = '';
  let first;
  try {
    first = await streamChat(
      { ...cfg, comboTurn: { name: combo.name, startIndex: 0 } },
      messages,
      {
        ...opts,
        allowVote: false,
        onText: (t) => { buffered += t; },
      });
  } catch (e) {
    // Teks parsial yang sudah tiba tetap ditampilkan sebelum
    // error, sama seperti streaming biasa.
    if (buffered && opts.onText) opts.onText(buffered);
    throw e;
  }
  const firstContent = first.content || '';
  const eligible = !(first.toolCalls && first.toolCalls.length) &&
    firstContent.trim() && firstContent.length <= comboLib.VOTE_MAX_CHARS &&
    !(opts.signal && opts.signal.aborted);
  if (!eligible) {
    if (buffered && opts.onText) opts.onText(buffered);
    return first;
  }
  // Anggota lain selain yang benar-benar menjawab pertama.
  const servedKey = first.servedBy
    ? first.servedBy.provider + '\n' + first.servedBy.model : null;
  const others = voters.filter(c => (c.provider + '\n' + c.model) !== servedKey);
  if (!others.length) {
    if (buffered && opts.onText) opts.onText(buffered);
    return first;
  }
  if (typeof opts.beforeVoteExtra === 'function') {
    let allowed = false;
    try { allowed = !!(await opts.beforeVoteExtra(others.length)); } catch { allowed = false; }
    if (!allowed) {
      if (typeof opts.onVote === 'function') {
        try {
          opts.onVote({ combo: combo.name, phase: 'skipped-budget', members: voters.length });
        } catch {}
      }
      if (buffered && opts.onText) opts.onText(buffered);
      return first;
    }
  }
  if (typeof opts.onVote === 'function') {
    try {
      opts.onVote({
        combo: combo.name, phase: 'asking',
        members: others.length + 1, extra: others.length,
      });
    } catch {}
  }
  const settled = await Promise.all(others.map(async (cand) => {
    try {
      const res = await streamChatWithRetries(cand, messages, {
        ...opts, onText: undefined, toolDefs: [],
      });
      return { cfg: cand, content: res.content || '', usage: res.usage || null, error: null };
    } catch (e) {
      if (e && e.name === 'AbortError' && opts.signal && opts.signal.aborted) throw e;
      return { cfg: cand, content: '', usage: null, error: e };
    }
  }));
  const answers = [{
    cfg: first.servedCfg, content: firstContent, usage: first.usage || null, error: null,
  }, ...settled];
  const usableAnswers = answers.filter(a => !a.error && a.content.trim());
  const verdict = comboLib.voteWinner(usableAnswers.length ? usableAnswers : answers.slice(0, 1));
  const winner = (usableAnswers.length ? usableAnswers : answers)[verdict.winnerIndex] || answers[0];
  const failed = settled.filter(a => a.error);
  if (typeof opts.onVote === 'function') {
    try {
      opts.onVote({
        combo: combo.name, phase: 'done',
        members: answers.length, answered: usableAnswers.length,
        failed: failed.map(a => `${a.cfg.provider}/${a.cfg.model}`),
        winner: { provider: winner.cfg.provider, model: winner.cfg.model },
        votes: verdict.votes, total: verdict.total, majority: verdict.majority,
      });
    } catch {}
  }
  if (opts.onText) opts.onText(winner.content);
  return {
    ...first,
    content: winner.content,
    toolCalls: [],
    usage: winner.usage,
    servedBy: { provider: winner.cfg.provider || null, model: winner.cfg.model },
    servedCfg: winner.cfg,
    combo: { name: combo.name, strategy: 'vote' },
    vote: {
      name: combo.name,
      members: answers.map(a => ({
        provider: a.cfg.provider, model: a.cfg.model,
        usage: a.usage, error: a.error ? a.error.message : null,
        cfg: a.cfg,
      })),
      winner: { provider: winner.cfg.provider, model: winner.cfg.model },
      votes: verdict.votes, total: verdict.total, majority: verdict.majority,
    },
  };
}

async function streamChatWithRetries(cfg, messages, opts = {}) {
  const maxRetriesRaw = opts.retryMax != null ? Number(opts.retryMax)
    : cfg.retryMax != null ? Number(cfg.retryMax)
    : parseInt(process.env.KEYA_RETRY_MAX, 10);
  const maxRetries = Number.isFinite(maxRetriesRaw)
    ? Math.max(0, Math.min(5, Math.floor(maxRetriesRaw))) : 3;
  const baseRaw = cfg.retryBaseMs != null ? Number(cfg.retryBaseMs)
    : parseInt(process.env.KEYA_RETRY_BASE_MS, 10);
  const baseMs = Number.isFinite(baseRaw) && baseRaw >= 0 ? baseRaw : 500;
  let emitted = false;
  // Spasi pertama tidak mengunci retry/failover (temuan 45): hanya
  // teks bermakna (non-spasi) yang berarti output sudah tampil.
  const onText = opts.onText
    ? (t) => { if (String(t).trim()) emitted = true; opts.onText(t); }
    : undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await streamChatOnce(cfg, messages, { ...opts, onText, phaseInfo: attempt > 0 ? { attempt: attempt + 1, maxRetries } : opts.phaseInfo });
      // Berhasil sesudah retry = hidup tapi terdegradasi (kuning).
      if (attempt > 0) {
        providerStatus.recordSuccess(providerStatus.keyFor(cfg), {
          source: 'request', degraded: 'berhasil sesudah retry',
        });
      }
      return res;
    } catch (e) {
      // Retry-After dihormati jujur (temuan 45): di atas batas wajar
      // tidak di-retry lebih cepat dari yang provider minta —
      // berhenti dan laporkan, bukan memotong tunggu diam-diam.
      const retryAfterTooLong = e.retryAfterMs != null && e.retryAfterMs > RETRY_AFTER_MAX_MS;
      const canRetry = attempt < maxRetries && !emitted && !retryAfterTooLong &&
        !(opts.signal && opts.signal.aborted) && isTransientProviderError(e);
      if (!canRetry) {
        // Bukti terakhir untuk titik status header (Ctrl+C diabaikan
        // di recordFailure — bukan bukti provider mati).
        providerStatus.recordFailure(providerStatus.keyFor(cfg), e, { source: 'request' });
        throw e;
      }
      const backoff = baseMs * Math.pow(2, attempt) +
        (baseMs > 0 ? Math.floor(Math.random() * Math.min(250, baseMs)) : 0);
      const delayMs = e.retryAfterMs != null
        ? Math.min(RETRY_AFTER_MAX_MS, e.retryAfterMs)
        : Math.min(30000, backoff);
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

// Batas token bermakna pertama (v0.43.0): model reasoning bisa
// mengirim chunk reasoning/keepalive terus-menerus sehingga timeout
// diam tidak pernah kena dan user menunggu tanpa kepastian (kasus
// HP: 2,5 menit tanpa teks/tool). Batas ini dihitung sejak request
// terkirim dan HANYA token bermakna (teks tampil / delta tool-call)
// yang menghentikannya — reasoning/kosong tidak mereset. Bawaan
// 60 detik, env KEYA_FIRST_TOKEN_TIMEOUT_MS (0 = mati), opsi
// eksplisit menang (perpanjangan pilihan user + tes mock).
const FIRST_TOKEN_DEFAULT_MS = 60000;
function firstTokenTimeoutMs(cfg, opts = {}) {
  const raw = opts.firstTokenTimeoutMs != null ? Number(opts.firstTokenTimeoutMs)
    : cfg && cfg.firstTokenTimeoutMs != null ? Number(cfg.firstTokenTimeoutMs)
    : process.env.KEYA_FIRST_TOKEN_TIMEOUT_MS != null &&
      process.env.KEYA_FIRST_TOKEN_TIMEOUT_MS !== ''
      ? Number(process.env.KEYA_FIRST_TOKEN_TIMEOUT_MS) : NaN;
  if (!Number.isFinite(raw) || raw < 0) return FIRST_TOKEN_DEFAULT_MS;
  return Math.floor(raw); // 0 = mati
}

async function streamChatOnce(cfg, messages, { signal, onText, toolDefs, onPhase, phaseInfo, firstTokenTimeoutMs: firstTokenOpt } = {}) {
  // Fase jujur untuk indikator (v0.41.0): menghubungi = request
  // terkirim belum ada byte; menunggu = header/data tiba tapi belum
  // ada teks jawaban tampil (reasoning tersaring tetap menunggu).
  const phase = (kind, info) => {
    if (typeof onPhase === 'function') { try { onPhase(kind, info || {}); } catch {} }
  };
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
  let firstTokenTimedOut = false;
  let idleTimer = null;
  const firstTokenMs = firstTokenTimeoutMs(cfg, { firstTokenTimeoutMs: firstTokenOpt });
  let firstTokenTimer = null;
  const meaningfulToken = () => {
    if (firstTokenTimer) { clearTimeout(firstTokenTimer); firstTokenTimer = null; }
  };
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
  const startedAt = Date.now();
  try {
    armIdle(); // jaga juga fase menunggu respons pertama
    if (firstTokenMs > 0) {
      firstTokenTimer = setTimeout(() => { firstTokenTimedOut = true; ctrl.abort(); }, firstTokenMs);
    }
    phase('menghubungi', { ...(phaseInfo || {}), firstTokenLimitMs: firstTokenMs || null });
    const defs = toolDefs || toolDefsFor(cfg);
    const encoded = encodeRequestBody(cfg, JSON.stringify({
      model: cfg.model, messages, tools: defs.length ? defs : undefined, stream: true,
      stream_options: { include_usage: true },
      // Parameter per provider dari config (temperature/maxTokens/
      // topP) — kosong = tidak dikirim, bawaan provider berlaku.
      ...providerParamsFor(cfg),
    }));
    const res = await fetchProvider(cfg, '/chat/completions', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...encoded.headers, ...(cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {}) },
      body: encoded.body,
    });
    // Respons pertama tiba: bukti kesehatan provider untuk titik
    // status header (latensi header, bukan total streaming).
    if (res.ok) phase('menunggu', { firstTokenLimitMs: firstTokenMs || null });
    providerStatus.recordHttp(providerStatus.keyFor(cfg), res.status, {
      latencyMs: Date.now() - startedAt, source: 'request',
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
      err.providerDetail = redactUrlsInText(errText.slice(0, 1000)); // debug saja, tidak ke layar utama
      err.retryAfterMs = parseRetryAfterMs(
        res.headers && typeof res.headers.get === 'function'
          ? res.headers.get('retry-after') : null);
      if (res.status === 429 && copy.providerErrorKind(errText) === 'kuota') {
        err.quotaExhausted = true;
      }
      if (err.retryAfterMs != null && err.retryAfterMs > RETRY_AFTER_MAX_MS) {
        err.message += ` Provider meminta tunggu ${copy.fmtDurationMs(err.retryAfterMs)} (Retry-After) — tidak di-retry lebih cepat dari itu; coba lagi sesudahnya atau ganti model/provider lewat /models.`;
      }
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
    let finishReason = null; // finish_reason provider (temuan 13: length = terpotong)
    let phaseReasoning = false, phaseTool = false;
    let nonSseText = ''; // respons bukan SSE dikumpulkan terbatas (temuan 33)
    const applyDelta = (delta) => {
      if (!delta || typeof delta !== 'object') return;
      const contentText = contentTextOf(delta.content);
      if (contentText) {
        contentBytes += contentText.length;
        if (contentBytes > STREAM_CONTENT_MAX) throw streamTooLarge('konten jawaban', STREAM_CONTENT_MAX);
        const clean = stripper ? stripper.push(contentText) : contentText;
        if (clean) {
          content += clean;
          // Teks tampil non-spasi = token bermakna pertama; chunk
          // spasi/reasoning tersaring tidak menghentikan batas.
          if (clean.trim()) meaningfulToken();
          if (onText) onText(clean);
        }
        else if (!phaseReasoning) { phaseReasoning = true; phase('menunggu', { reasoning: true, firstTokenLimitMs: firstTokenMs || null }); }
      }
      // Model gateway/reasoning (GLM dll) sering cuma ngirim reasoning_content.
      // Diakumulasi terpisah; TIDAK ditampilkan live (lihat fallback di runTurn).
      const rc = contentTextOf(delta.reasoning_content) || contentTextOf(delta.reasoning);
      if (rc) {
        contentBytes += rc.length;
        if (contentBytes > STREAM_CONTENT_MAX) throw streamTooLarge('konten+reasoning jawaban', STREAM_CONTENT_MAX);
        reasoning += rc;
        if (!phaseReasoning) { phaseReasoning = true; phase('menunggu', { reasoning: true, firstTokenLimitMs: firstTokenMs || null }); }
      }
      // tool_calls bukan array (objek/string dari provider rusak):
      // diabaikan jujur, bukan error mentah "not iterable" (temuan 13).
      const toolCallList = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
      for (const tc of toolCallList) {
        if (!tc || typeof tc !== 'object' || Array.isArray(tc)) continue;
        const fn = tc.function && typeof tc.function === 'object' && !Array.isArray(tc.function)
          ? tc.function : null;
        const fnName = fn && typeof fn.name === 'string' ? fn.name : '';
        const tcId = typeof tc.id === 'string' ? tc.id
          : (typeof tc.id === 'number' ? String(tc.id) : '');
        // Delta tool-call berisi (id/nama/argumen) = token bermakna;
        // objek kosong keepalive tidak dihitung.
        if (tcId || fnName || (fn && fn.arguments != null && fn.arguments !== '')) {
          meaningfulToken();
        }
        if (!phaseTool) { phaseTool = true; phase('menunggu', { composingTool: true, firstTokenLimitMs: firstTokenMs || null }); }
        let slot;
        if (tc.index != null) {
          const key = String(tc.index);
          slot = toolCalls.get(key);
          if (!slot) { slot = { id: '', name: '', arguments: '' }; toolCalls.set(key, slot); }
        } else {
          const startsNew = !!tcId || !!(fnName && anonSlot && anonSlot.name && anonSlot.arguments &&
            (fnName === anonSlot.name ||
             (!fnName.startsWith(anonSlot.name) && !anonSlot.name.startsWith(fnName))));
          if (!anonSlot || startsNew) {
            anonSlot = { id: '', name: '', arguments: '' };
            toolCalls.set('anon' + (anonSeq++), anonSlot);
          }
          slot = anonSlot;
        }
        if (tcId) slot.id = tcId;
        if (fnName) {
          // Nama bisa datang terpotong ("ba"+"sh"), utuh berulang, atau
          // KUMULATIF ("ba" lalu "bash" — temuan 13: dulu jadi
          // "babash"). Kumulatif = nama baru diawali nama terkumpul:
          // ganti, jangan tempel. Nama terkumpul yang sudah lebih
          // panjang dari kiriman ulang juga dipertahankan.
          if (!slot.name) slot.name = fnName;
          else if (fnName === slot.name) { /* utuh berulang */ }
          else if (fnName.startsWith(slot.name)) slot.name = fnName;
          else if (!slot.name.startsWith(fnName)) slot.name += fnName;
        }
        if (fn && fn.arguments != null && fn.arguments !== '') {
          // Argumen non-string (objek dari provider non-standar)
          // diserialkan, bukan "[object Object]".
          const argText = typeof fn.arguments === 'string'
            ? fn.arguments : JSON.stringify(fn.arguments);
          const add = argText.length;
          if (slot.arguments.length + add > STREAM_ARGS_MAX) throw streamTooLarge('argumen satu tool call', STREAM_ARGS_MAX);
          argsBytes += add;
          if (argsBytes > STREAM_ARGS_TOTAL_MAX) throw streamTooLarge('total argumen tool', STREAM_ARGS_TOTAL_MAX);
          slot.arguments += argText;
        }
      }
    };
    // Event SSE multi-baris (temuan 13): satu event boleh dipecah ke
    // beberapa baris data: yang digabung '\n' dan ditutup baris
    // kosong — dulu tiap baris di-parse sendiri dan event-nya dibuang
    // diam-diam. Baris data: yang sudah JSON utuh diproses SEGERA
    // (provider tanpa baris kosong penutup tetap live); yang belum
    // utuh ditahan dan digabung baris data: berikutnya.
    let pendingData = null;
    const processChunk = (chunk) => {
      if (!chunk || typeof chunk !== 'object') return;
      if (chunk.usage) usage = chunk.usage;
      const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
      if (choice && typeof choice.finish_reason === 'string' && choice.finish_reason) {
        finishReason = choice.finish_reason;
      }
      applyDelta(choice && (choice.delta || choice.message));
    };
    const flushPendingData = () => {
      if (pendingData === null) return;
      const data = pendingData;
      pendingData = null;
      if (data.trim() === '[DONE]') return;
      let chunk; try { chunk = JSON.parse(data); } catch { return; }
      processChunk(chunk);
    };
    const processLine = (rawLine) => {
      const line = rawLine.replace(/\r$/, '');
      if (!line.trim()) { flushPendingData(); return; } // penutup event
      if (line.startsWith(':')) return; // komentar/keepalive SSE
      if (/^(event|id|retry):/.test(line)) return; // field SSE lain
      if (!line.startsWith('data:')) {
        flushPendingData();
        if (nonSseText.length < 65536) nonSseText += line.trim() + '\n';
        return;
      }
      sawData = true;
      const data = line.slice(5).replace(/^ /, '');
      if (pendingData !== null) {
        pendingData += '\n' + data;
        if (pendingData.length > STREAM_LINE_MAX) throw streamTooLarge('satu event SSE multi-baris', STREAM_LINE_MAX);
        let chunk = null;
        try { chunk = JSON.parse(pendingData); } catch { return; } // tunggu baris berikut/penutup
        pendingData = null;
        processChunk(chunk);
        return;
      }
      if (data.trim() === '[DONE]') return;
      let chunk;
      try { chunk = JSON.parse(data); }
      catch { pendingData = data; return; } // mungkin potongan pertama event multi-baris
      processChunk(chunk);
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
    flushPendingData(); // event multi-baris tanpa penutup di EOF
    if (!sawData) {
      // Respons non-SSE (temuan 33): provider/gateway yang mengabaikan
      // stream:true dan membalas JSON utuh tetap dipakai; selain itu
      // error jelas, bukan "membalas kosong" yang membingungkan.
      let parsed = null;
      try { parsed = JSON.parse(nonSseText.trim()); } catch {}
      const choice = parsed && Array.isArray(parsed.choices) ? parsed.choices[0] : null;
      const message = choice && (choice.message || choice.delta);
      if (message) {
        if (parsed.usage) usage = parsed.usage;
        if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
          finishReason = choice.finish_reason;
        }
        applyDelta(message);
      } else {
        const ctype = (res.headers && typeof res.headers.get === 'function' &&
          res.headers.get('content-type')) || 'tidak diketahui';
        const rawSnippet = nonSseText.trim().replace(/\s+/g, ' ');
        const snippet = rawSnippet.startsWith('{') || rawSnippet.startsWith('[') ? '' : rawSnippet.slice(0, 200);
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
    return {
      content, reasoning, strippedThink: stripper ? stripper.stripped : '',
      toolCalls: calls, usage,
      finishReason, truncated: finishReason === 'length',
    };
  } catch (e) {
    if (firstTokenTimedOut) {
      const secs = Math.round(firstTokenMs / 1000);
      const err = new Error(
        `Provider belum mengirim teks/tool pertama dalam ${copy.fmtInt(secs)} detik (model ${cfg.model}) — ` +
        'request dihentikan supaya tidak menunggu tanpa kepastian. ' +
        'Coba lagi, ganti model lewat /models, atau atur batasnya lewat KEYA_FIRST_TOKEN_TIMEOUT_MS (0 = mati).');
      err.name = 'FirstTokenTimeoutError';
      err.code = 'KEYA_FIRST_TOKEN_TIMEOUT';
      err.firstTokenTimeoutMs = firstTokenMs;
      err.waitedMs = Date.now() - startedAt;
      throw err;
    }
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
    // Putus jaringan di tengah stream (temuan 45): error mentah
    // socket/fetch ditandai transient supaya retry/failover/antre
    // offline mengenalinya — asal belum ada teks bermakna tampil
    // (penjaga emitted di lapisan retry yang memutuskan).
    // Node 13: socket putus di tengah stream muncul sebagai
    // AbortError dari fetch shim walau user tidak membatalkan —
    // bedakan lewat signal user yang belum aborted.
    if (e && (e.name !== 'AbortError' || !(signal && signal.aborted)) &&
        typeof e.status !== 'number' &&
        (!e.code || e.code === 'ABORT_ERR') && !e.transient) {
      const why = (e.cause && (e.cause.code || e.cause.message)) || e.message;
      const err = new Error(copy.providerNetworkText(redactUrl(cfg.baseURL), redactUrlsInText(why)));
      err.transient = true;
      err.causeCode = (e.cause && e.cause.code) || e.code || null;
      throw err;
    }
    throw e;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    if (firstTokenTimer) clearTimeout(firstTokenTimer);
    clearTimeout(absTimer);
    if (signal) signal.removeEventListener('abort', onUserAbort);
  }
}

// Parse respons GET /models (OpenAI-compatible): { data: [{id}, ...] }.
// Item string polos juga diterima. Helper murni — dipakai unit test.
function parseModelsResponse(j) {
  const arr = (j && Array.isArray(j.data)) ? j.data : [];
  return arr.map(m => (typeof m === 'string' ? m : m && m.id)).filter(Boolean);
}

// Deteksi context window dari respons /models (v0.49.0, audit tahap
// 2 temuan 6): sebagian provider menyertakan context_length /
// max_model_len / context_window per model. Hanya nilai angka
// masuk akal yang diambil; tidak ada field = tidak diketahui
// (tidak dikarang). Return { modelId: window }.
function parseModelsContextWindows(j) {
  const arr = (j && Array.isArray(j.data)) ? j.data : [];
  const out = {};
  for (const m of arr) {
    if (!m || typeof m !== 'object' || !m.id) continue;
    const raw = m.context_length != null ? m.context_length
      : m.contextLength != null ? m.contextLength
      : m.max_model_len != null ? m.max_model_len
      : m.context_window != null ? m.context_window
      : (m.top_provider && m.top_provider.context_length != null)
        ? m.top_provider.context_length : null;
    const n = Math.floor(Number(raw));
    if (Number.isFinite(n) && n >= 1024) out[String(m.id)] = n;
  }
  return out;
}

// Ambil daftar model dari provider: GET {baseURL}/models, timeout 15 detik.
// provider: { baseURL, apiKey }. Error dilempar dengan pesan jelas (HTTP /
// timeout / jaringan) — pemanggil yang memutuskan fallback (ketik manual).
async function fetchModels(provider, { timeoutMs = 15000, signal = null, withMeta = false } = {}) {
  const base = String((provider && provider.baseURL) || '').replace(/\/+$/, '');
  if (!base) throw new Error('Alamat API (baseURL) provider kosong — tambahkan/perbaiki provider lewat keya provider.');
  const statusKey = provider && (provider.provider || provider.name) ? providerStatus.keyFor(provider) : null;
  const startedAt = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onOuterAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  try {
    const res = await fetchSameOriginRedirects(base + '/models', {
      signal: ctrl.signal,
      headers: provider.apiKey ? { Authorization: 'Bearer ' + provider.apiKey } : {},
    });
    if (statusKey) {
      providerStatus.recordHttp(statusKey, res.status, {
        latencyMs: Date.now() - startedAt, source: 'models', slowMs: providerStatus.PROBE_SLOW_MS,
      });
    }
    if (!res.ok) {
      let detail = '';
      try { detail = (await readTextCapped(res, 4096)).text.slice(0, 300); } catch {}
      const err = new Error(copy.providerErrorText(res.status, redactUrlsInText(detail), { model: provider.model }));
      err.status = res.status;
      err.providerDetail = redactUrlsInText(detail);
      throw err;
    }
    // Body dibaca DI DALAM jangkauan timer (audit S1): dulu clearTimeout
    // jalan begitu header tiba, jadi body yang menggantung = hang selamanya.
    let j;
    try {
      const capped = await readTextCapped(res, 2 * 1024 * 1024);
      if (capped.truncated) throw new Error('respons daftar model melebihi 2,0 MB — ditolak');
      j = JSON.parse(capped.text);
    }
    catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw new Error(`Respons daftar model dari ${redactUrl(base)} bukan JSON valid — alamat API ini mungkin bukan endpoint OpenAI-compatible. Periksa alamat API provider aktif.`);
    }
    return withMeta ? { models: parseModelsResponse(j), contextWindows: parseModelsContextWindows(j) } : parseModelsResponse(j);
  } catch (e) {
    if (statusKey && !(signal && signal.aborted)) {
      // Timeout daftar model = provider tidak menjawab (merah);
      // HTTP error sudah dicatat recordHttp di atas.
      if (!e.status) providerStatus.recordFailure(statusKey, e, { source: 'models', latencyMs: Date.now() - startedAt });
    }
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

module.exports = { fetchProvider, fetchSameOriginRedirects, RETRY_AFTER_MAX_MS, encodeRequestBody, GZIP_MIN_BYTES, streamChat, parseRetryAfterMs, isTransientProviderError, isContextFullError, ThinkStripper, stripThinkBlocks, contentTextOf, parseModelsResponse, parseModelsContextWindows, fetchModels, listModels, firstTokenTimeoutMs, FIRST_TOKEN_DEFAULT_MS };
