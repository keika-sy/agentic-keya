'use strict';
const { str: strOrEmpty } = require('./compat');
// TUI dashboard full-screen: alternate screen + raw mode, ANSI manual, zero deps.
// Panel: MONITORING (kiri) | EKSEKUSI (kanan) / CHAT (bawah) / input (dasar).
// Terminal sempit (<60 kolom): panel ditumpuk vertikal.
//
// Aturan renderer (v0.3.1 — fix panel jebol):
// - SEMUA lines frame dibangun lewat frameLine()/padTo(): lebar visual PERSIS
//   selebar panel, di-clip ANSI-aware, tidak pernah lebih.
// - Teks mentah (chat, argumen, hasil tool) di-sanitize saat masuk state:
//   tab -> 2 spasi (tab dihitung 1 oleh vlen tapi diekspansi terminal s/d 8
//   kolom — itu penyebab frame v0.3.0 bergeser/tertumpuk), kontrol lain dibuang.
// - Autowrap terminal DIMATIKAN selama TUI (ESC[?7l), dinyalakan lagi di stop().
// - Tidak ada write ke stdout di mode TUI selain dari renderer ini.
const ui = require('./ui');
const { C, strip, gradient, animEnabled, PEN_FRAMES } = ui;
const { renderMarkdown, MarkdownStream, renderTable, makeSty } = require('./markdown');
const { treeDiffData, expandDiffDataList, mergeExpandDiff, hiddenDiffMarker } = require('./agent');
const askLib = require('./ask');
const { sanitizeTerminalText } = require('./frontmatter');
const { createFilterState, filterLines, filterKey, notifyHighlight } = require('./prompt');
const { StringDecoder } = require('string_decoder');
const copy = require('./copy');
const briefLib = require('./brief');
const providerStatus = require('./provider-status');
const { swarmSegment } = require('./swarm');
const comboLib = require('./combo');
const { clusters, clipPlain } = require('./width');
const { PasteBurst, ENTER_HOLD_MS, PASTE_MAX_CHARS, PASTE_TIMEOUT_MS } = require('./multiline');

const ESC = '\x1b';
const RESET = '\x1b[0m';
// Lebar visual sebenarnya (CJK/emoji = 2) — frame panel tidak jebol.
const vlen = (s) => ui.visLen(s);

// Buang karakter yang lebar tampilnya tidak bisa dihitung pasti.
function sanitize(s) {
  // Escape utuh (CSI/OSC termasuk OSC52) dibuang, bukan hanya ESC-nya,
  // supaya payload-nya pun tidak tampil/memalsukan panel (v0.30.1).
  return sanitizeTerminalText(s).replace(/\t/g, '  ').replace(/\r/g, '');
}

// Clip ANSI-aware: lebar visual hasil <= w; kalau dipotong, char terakhir '…'.
function clip(s, w) {
  s = String(s);
  if (w <= 0) return '';
  if (vlen(s) <= w) return s;
  let out = '', vis = 0, hasAnsi = false;
  for (const it of ui.ansiChars(s)) {
    if (it.codes) hasAnsi = true;
    if (it.ch && vis + (it.w || 0) > w - 1) break;
    out += it.codes + it.ch; vis += it.w || 0;
  }
  return out + '…' + (hasAnsi ? RESET : '');
}

// Clip + padding: lebar visual hasil PERSIS w.
function padTo(s, w) {
  const t = clip(s, w);
  return t + ' '.repeat(Math.max(0, w - vlen(t)));
}

// Potong tengah: "awalan/nama-model-…akhiran" — awal+akhir tetap terbaca.
function clipMiddle(s, w) { return briefLib.clipMiddle(s, w); }

function shortModel(model, avail) {
  const s = String(model || '-');
  if (vlen(s) <= avail) return s;
  const short = s.split('/').pop();
  if (vlen(short) <= avail) return short;
  return clipMiddle(short, avail);
}

function shortPath(p, avail) {
  let s = String(p || '');
  const home = require('os').homedir();
  if (home && s === home) s = '~';
  else if (home && s.startsWith(home + '/')) s = '~' + s.slice(home.length);
  if (vlen(s) <= avail) return s;
  if (avail < 5) return clipMiddle(s, avail);
  // Ekor selebar avail-1 kolom visual (cluster utuh).
  let tail = '', tw = 0;
  const cs = clusters(s);
  for (let i = cs.length - 1; i >= 0 && tw + cs[i].width <= avail - 1; i--) { tail = cs[i].text + tail; tw += cs[i].width; }
  return '…' + tail;
}

// Header dashboard selebar innerW (v0.50.0 temuan 11): ruang
// status provider + mode/yolo + swarm DICADANGKAN dulu — yang
// menyusut elipsis adalah nama model/provider, lalu merek/versi,
// terakhir label status/mode dipendekkan. Dulu head dibangun utuh
// lalu di-clip ekornya: di 40 kolom mode/swarm hilang, nama
// panjang menghilangkan status+mode seluruhnya, bertentangan
// dengan klaim komentarnya sendiri.
function dashboardHeader({ version, provider, model, mode, swarm, providerStatus, providerConfigured, combo } = {}, innerW) {
  const w = Math.max(10, innerW || 80);
  const noProvider = providerConfigured === false;
  const swarmSeg = swarmSegment(swarm);
  const modeVal = String(mode || '-');
  const yolo = modeVal === 'yolo';
  const statusFull = noProvider ? null : ui.statusSegment({ providerStatus });
  const state = ui.statusState({ providerStatus });
  const dot = ui.providerDot({ providerStatus });
  const shortLabel = { ok: 'ok', slow: 'slow', down: 'failed', unknown: 'belum' }[state];
  // Varian ekor keselamatan, paling lengkap dulu. Skor menentukan
  // pilihan: label status penuh > peringatan yolo utuh > nama.
  const tails = [];
  const addTail = (score, segs) => {
    const text = segs.filter(Boolean).join(' · ');
    if (text && !tails.some(t => t.text === text)) tails.push({ score, text });
  };
  addTail(50, [statusFull, copy.modeShort(modeVal), swarmSeg, yolo ? '⚠ tanpa izin' : null]);
  addTail(46, [statusFull, copy.modeShort(modeVal), swarmSeg, yolo ? '⚠' : null]);
  addTail(42, [noProvider ? null : `${dot} ${shortLabel}`, copy.modeShort(modeVal), swarmSeg, yolo ? '⚠' : null]);
  addTail(38, [noProvider ? null : `${dot} ${shortLabel}`, yolo ? 'yolo ⚠' : modeVal, swarmSeg]);
  addTail(24, [noProvider ? null : dot, yolo ? 'yolo ⚠' : modeVal, swarmSeg]);
  addTail(10, [yolo ? 'yolo ⚠' : modeVal, swarmSeg]);
  const brandFull = `${gradient('Agentic Keya')} v${version}`;
  const brandShort = `${gradient('Keya')} v${version}`;
  // Combo active (v0.62.0): model anggota + segmen combo/strategi
  // menggantikan provider, elipsis yang sama menjaga 40 kolom.
  const comboSeg = noProvider ? null : ui.comboLabel({ combo });
  const nameModel = noProvider ? 'belum ada provider' : sanitize((combo && combo.model) || model || '-');
  const nameProvider = noProvider ? null : (comboSeg || sanitize(provider || '-'));
  // Opsi sisi kiri untuk sisa ruang `room`: [skor, teks].
  const leftOptions = (room) => {
    const opts = [];
    const namesFull = [nameModel, nameProvider].filter(Boolean).join(' · ');
    const clippedNames = (budget) => {
      if (budget < 4) return null;
      if (!nameProvider || budget < 13) {
        return clipPlain(nameModel, budget, { ellipsis: true });
      }
      const modelBudget = Math.max(5, Math.floor((budget - 3) * 0.6));
      const provBudget = budget - 3 - modelBudget;
      return clipPlain(nameModel, modelBudget, { ellipsis: true }) + ' · ' +
        clipPlain(nameProvider, provBudget, { ellipsis: true });
    };
    if (vlen(brandFull) + 3 + vlen(namesFull) <= room) {
      opts.push([36, brandFull + ' ─ ' + namesFull, ' · ']);
    }
    const namesBudget = room - vlen(brandFull) - 3;
    if (namesBudget >= 12) {
      opts.push([26, brandFull + ' ─ ' + clippedNames(namesBudget), ' · ']);
    }
    if (room >= 8) opts.push([20, clippedNames(room), ' · ']);
    const shortBudget = room - vlen(brandShort) - 3;
    if (shortBudget >= 8) {
      opts.push([16, brandShort + ' ─ ' + clippedNames(shortBudget), ' · ']);
    }
    if (vlen(brandShort) <= room) opts.push([6, brandShort, ' ─ ']);
    if (room >= 4) opts.push([12, clippedNames(room), ' · ']);
    opts.push([0, '', '']);
    return opts;
  };
  let best = null;
  for (const tail of tails) {
    // ' spasi kiri + ekor + spasi kanan' di dalam border.
    const room = w - 2 - vlen(tail.text) - 3;
    if (room < 0) continue;
    for (const [leftScore, left, sep] of leftOptions(room)) {
      if (tail.score > 42 && leftScore < 12) continue; // status penuh tidak menelan nama
      const head = ' ' + (left ? left + sep : '') + tail.text + ' ';
      if (vlen(head) > w) continue;
      const score = tail.score * 100 + leftScore;
      if (!best || score > best.score) best = { score, head };
    }
  }
  if (best) return best.head;
  // Lebar ekstrem: mode/yolo tidak pernah hilang.
  return clip(' ' + (yolo ? 'yolo ⚠' : modeVal) + (swarmSeg ? ' · ' + swarmSeg : '') + ' ', w);
}

// Overview argumen tool untuk panel eksekusi: implementasi tunggal
// lib/brief.js (maks 48 kolom, potong tengah, hitungan karakter
// write_file ditampilkan di panel).
function briefArgs(name, args) {
  return briefLib.briefArgs(name, args, { max: 48, middle: true, writeCount: true });
}

function wrapText(text, w) {
  if (w < 4) w = 4;
  const out = [];
  for (const rawLine of sanitize(strip(text)).split('\n')) {
    let line = rawLine;
    if (!line) { out.push(''); continue; }
    while (vlen(line) > w) {
      // Putus di spasi terakhir yang muat selebar w kolom visual,
      // atau potong paksa pada batas cluster.
      const cs = clusters(line);
      let cutIdx = -1, acc = 0, forced = 0;
      for (let i = 0; i < cs.length; i++) {
        if (acc + cs[i].width > w) break;
        acc += cs[i].width; forced = i + 1;
        if (cs[i].text === ' ' && i > 0) cutIdx = i;
      }
      if (cutIdx <= 0) {
        const head = cs.slice(0, Math.max(1, forced)).map(c => c.text).join('');
        out.push(head);
        line = line.slice(head.length).replace(/^ /, '');
      } else {
        const head = cs.slice(0, cutIdx).map(c => c.text).join('');
        out.push(head);
        line = line.slice(head.length).replace(/^ /, '');
      }
    }
    out.push(line);
  }
  return out;
}

class Tui {
  // opts: { version, cfg, cwd, getMode: () => string, onLine: async (line) => 'exit'|void, onCtrlC: () => bool }
  constructor(opts) {
    this.o = opts;
    this.cfg = opts.cfg;
    this.cwd = opts.cwd;
    this.status = 'idle';
    this.chat = [];        // {role:'user'|'assistant'|'system', text}
    this.exec = [];        // {name, args, status:'run'|'ok'|'err'|'perm', result, summary}
    this.filesChanged = [];
    this.toolCount = 0;
    this.session = { prompt: 0, completion: 0, total: 0 };
    this.lastUsage = null;
    this.input = '';
    this.cursor = 0;       // posisi kursor di dalam input (index char)
    this.history = [];
    this.histIdx = -1;
    this.histDraft = '';
    this.scroll = 0;       // 0 = auto-scroll bawah; >0 = geser ke atas sekian lines
    this.perm = null;      // {summary, resolve}
    this.choice = null;    // {state, resolve, onAbort, signal} ask_user active (v0.22.0)
    this.picker = null;    // {state, resolve} picker filter model/provider active (v0.24.7)
    this.textInput = null; // {label, hint, value, resolve} isian argumen command (v0.60.0)
    // Diff penuh giliran terakhir untuk /expand (v0.23.0): store dibagi
    // ctx session dari pemanggil, pending commit di akhir giliran.
    this.diffStore = opts.diffStore || { lastDiffs: [] };
    this._pendingDiffs = [];
    this.lineQueue = [];
    this._paste = false;    // di dalam bracketed paste ESC[200~..ESC[201~ (v0.24.0)
    // Bracketed paste dashboard dibatasi (v0.51.0 temuan 16): cap +
    // timeout + Ctrl+C tetap membatalkan — dulu tanpa penanda akhir
    // TUI terkunci menelan semua input selamanya.
    this._pasteMaxChars = opts.pasteMaxChars || PASTE_MAX_CHARS;
    this._pasteTimeoutMs = opts.pasteTimeoutMs || PASTE_TIMEOUT_MS;
    this._pasteChars = 0;
    this._pasteCapNoted = false;
    this._pasteTimer = null;
    this._burst = new PasteBurst(); // tempelan tanpa penanda (v0.45.0)
    this._heldEnter = false;
    this._heldEnterCount = 0;
    this._heldSuspect = null; // {key, picker} char aksi choice + Enter satu chunk
    this._lastCharAt = 0;
    this._burstChars = 0;
    this._burstLastAt = 0;
    this._heldTimer = null;
    this._pending = '';     // sisa chunk: escape sequence terpotong
    this._decoder = new StringDecoder('utf8'); // UTF-8 terpotong antar chunk (32)
    this._lastWasCR = false;
    this.processing = false;
    this.stopped = false;
    this._open = null;     // entri assistant yang sedang terbuka di giliran ini
    this._drawQueued = false;
    this._forceClear = true;
    this._lastW = 0;
    this._lastH = 0;
    this._onData = (d) => this.handleData(d);
    this._onResize = () => { this._forceClear = true; this.draw(); };
    this._onSigint = () => this.handleCtrlC();
  }

  // ---------- lifecycle ----------
  start() {
    const out = process.stdout;
    out.write(ESC + '[?1049h' + ESC + '[?7l' + ESC + '[2J' + ESC + '[?25l' + ESC + '[?2004h');
    if (process.stdin.isTTY && process.stdin.setRawMode) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', this._onData);
    process.on('SIGWINCH', this._onResize);
    process.on('SIGINT', this._onSigint);
    this.clock = setInterval(() => { this._tickPhase(); this.draw(); }, 1000);
    if (this.clock.unref) this.clock.unref();
    this.draw();
  }
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this._pasteTimer) { clearTimeout(this._pasteTimer); this._pasteTimer = null; }
    this._paste = false;
    this._clearHeldEnter();
    if (this.clock) clearInterval(this.clock);
    if (this._animTimer) { clearInterval(this._animTimer); this._animTimer = null; }
    process.stdin.off('data', this._onData);
    process.off('SIGWINCH', this._onResize);
    process.off('SIGINT', this._onSigint);
    try { if (process.stdin.isTTY && process.stdin.setRawMode) process.stdin.setRawMode(false); } catch {}
    process.stdout.write(ESC + '[?2004l' + ESC + '[?25h' + ESC + '[?7h' + ESC + '[?1049l');
  }

  // ---------- state dari agent (renderer interface) ----------
  _commitDiffs() {
    if (this._pendingDiffs.length) {
      this.diffStore.lastDiffs = this._pendingDiffs;
      this._pendingDiffs = [];
    }
  }
  setStatus(s) {
    if (s === 'idle') { this._commitDiffs(); this._phaseKind = null; this._reqT0 = 0; }
    if (s === 'thinking') {
      this._turnT0 = Date.now(); this._reqT0 = 0; this._waitMs = 0;
      this._phaseKind = null; this._phaseNote = '';
    }
    this.status = s;
    this.draw();
  }
  _isWaitKind(kind) { return kind === 'contacting' || kind === 'waiting'; }
  _closeWaitSegment() {
    if (this._isWaitKind(this._phaseKind) && this._phaseT0) {
      this._waitMs = (this._waitMs || 0) + Math.max(0, Date.now() - this._phaseT0);
    }
  }
  // Fase provider jujur (v0.41.0) sama seperti mode simpel, dihaluskan
  // v0.42.0: request <3s tampil tenang "thinking", lewat itu baru
  // "waiting provider"; timer = timer giliran yang stabil.
  providerPhase(kind, info = {}) {
    if (!['contacting', 'waiting', 'answering'].includes(kind)) return;
    const note = info.attempt ? `retry ${info.attempt}/${info.maxRetries || '?'}`
      : info.failover ? 'fallback provider'
      : info.reasoning ? 'model thinking'
      : info.composingTool ? 'composing tool'
      : info.subagent ? 'subagent working' : '';
    if (this._isWaitKind(kind) && !this._reqT0) this._reqT0 = Date.now();
    if ('firstTokenLimitMs' in info) {
      this._phaseLimitMs = info.firstTokenLimitMs > 0 ? info.firstTokenLimitMs : null;
    }
    if (kind !== this._phaseKind) {
      this._closeWaitSegment();
      this._phaseKind = kind; this._phaseT0 = Date.now(); this._phaseNote = note;
      if (kind === 'answering') this._reqT0 = 0;
    } else if (note) this._phaseNote = note;
    this._tickPhase();
    this.draw();
  }
  // Retry provider: satu lines status diperbarui, tanpa entri chat baru.
  retryNote(info = {}) {
    this._phaseNote = `retry ${info.attempt}/${info.maxRetries}`;
    this.status = `provider gangguan sementara${info.status ? ' (HTTP ' + info.status + ')' : ' (jaringan)'} — retry ${info.attempt}/${info.maxRetries}`;
    this.draw();
  }
  _tickPhase() {
    if (!this._phaseKind) return;
    let base;
    if (this._phaseKind === 'answering') base = 'answering';
    else {
      const urgent = (this._phaseNote || '').startsWith('retry') ||
        this._phaseNote === 'fallback provider';
      const reqMs = this._reqT0 ? Date.now() - this._reqT0 : 0;
      if (reqMs < 3000 && !urgent) base = 'thinking';
      else {
        const note = this._phaseNote === 'composing tool' ? '' : this._phaseNote;
        base = 'waiting provider' + (note ? ' (' + note + ')' : '');
      }
    }
    // Limits token pertama (v0.43.0): saat waiting provider, timer
    // = lama request ini + suffix batasnya, jujur terhadap batas.
    const showLimit = this._phaseLimitMs && this._isWaitKind(this._phaseKind) &&
      base.startsWith('waiting provider');
    const el = copy.fmtDurationMs(showLimit && this._reqT0
      ? Date.now() - this._reqT0
      : (this._turnT0 ? Date.now() - this._turnT0 : 0));
    const suffix = showLimit
      ? ` (batas ${this._phaseLimitMs >= 1000 ? Math.round(this._phaseLimitMs / 1000) + 's' : this._phaseLimitMs + ' ms'})`
      : '';
    const waitMs = (this._waitMs || 0) + (this._isWaitKind(this._phaseKind) && this._phaseT0
      ? Math.max(0, Date.now() - this._phaseT0) : 0);
    const hint = this._isWaitKind(this._phaseKind) && waitMs > 15000
      ? ' · provider slow · Ctrl+C · /models' : '';
    this.status = `${base} ${el}${suffix}${hint}`;
  }
  addChat(role, text) {
    if (role !== 'assistant') this._open = null; // giliran/msgs baru menutup segmen assistant lama
    this.chat.push({ role, text: sanitize(text) });
    this.scroll = 0;
    this.draw();
  }
  // Dipanggil agent tiap iterasi tool-loop. TIDAK membuat entri chat —
  // entri "keya:" baru lahir saat delta teks pertama beneran tiba (text()).
  beginResponse() {
    this._closeWaitSegment();
    this._phaseKind = null; this._phaseNote = ''; this._phaseLimitMs = null; this._reqT0 = 0;
    this.providerPhase('contacting', {});
  }
  text(delta) {
    if (!this._open) {
      this._open = { role: 'assistant', text: '' };
      this.chat.push(this._open);
      this.scroll = 0;
    }
    // Fase answering hanya dari teks bermakna (temuan 45).
    if (String(delta).trim() && this._phaseKind !== 'answering') this.providerPhase('answering', {});
    this._open.text += sanitize(delta);
    this.draw();
  }
  endResponse() { this.draw(); }
  // Fallback sama seperti renderer linear: content kosong + reasoning ada ->
  // reasoning tampil sebagai jawaban berlabel, masuk entri chat assistant.
  reasoningFallback(text) {
    this.text('(reasoning) ' + String(text).trim());
  }
  toolStart(name, args) {
    this._closeWaitSegment();
    this._phaseKind = null; this._reqT0 = 0;
    const writing = name === 'write_file' || name === 'edit_file';
    const file = writing && args && args.path ? String(args.path) : null;
    // v0.17.0: indikator writing di panel EKSEKUSI + status MONITORING.
    this.status = writing ? `${name === 'edit_file' ? 'editing' : 'writing'} ${file || 'file'}` : 'running tool';
    this.toolCount++;
    const src = name === 'write_file' ? args && args.content : name === 'edit_file' ? args && args.new_string : null;
    this.exec.push({
      name, args: briefArgs(name, args), status: 'run', result: '', summary: '',
      writing: file, writeTotal: typeof src === 'string' && src ? src.split('\n').length : 0, t0: Date.now(),
    });
    this._syncAnimTimer();
    this.draw();
  }
  // Timer redraw hanya selama ada tool berjalan + animasi active;
  // stopped sendiri begitu tidak ada lagi yang berjalan.
  _syncAnimTimer() {
    const anyRun = this.exec.some(e => e.status === 'run');
    if (anyRun && animEnabled() && !this.stopped) {
      if (!this._animTimer) {
        this._animFrame = 0;
        this._animTimer = setInterval(() => { this._animFrame++; this.draw(); this._syncAnimTimer(); }, 200);
        if (this._animTimer.unref) this._animTimer.unref();
      }
    } else if (this._animTimer) { clearInterval(this._animTimer); this._animTimer = null; }
  }
  // Tool paralel/lane mulai live (temuan 17): entri EKSEKUSI lahir
  // saat eksekusi mulai, bukan sesudah batch done.
  toolStartLive(name, args, opts = {}) {
    this.toolStart(name, args);
    const e = this.exec[this.exec.length - 1];
    if (e) e.live = true;
    this.status = opts.phase || 'running tool';
    this.draw();
  }
  toolResult(name, result, isErr, args, meta = {}) {
    const e = [...this.exec].reverse().find(x => x.name === name && (x.status === 'run' || x.status === 'perm' || x.status === 'ask'));
    if (e) {
      e.status = isErr ? 'err' : 'ok';
      e.durMs = meta && Number.isFinite(meta.durationMs)
        ? Math.max(0, meta.durationMs)
        : (e.t0 ? Date.now() - e.t0 : null);
      e.result = sanitize(String(result).split('\n')[0]).slice(0, 200);
      // Mini-diff isi lines berubah (v0.21.0): hanya write/edit sukses,
      // toggle config treeDiff/treeDiffLines sama seperti mode simpel.
      e.diff = (!isErr && (!this.cfg || this.cfg.treeDiff !== false))
        ? treeDiffData(name, args || {}, meta, this.cfg ? this.cfg.treeDiffLines : undefined)
        : null;
    }
    if (!isErr && ['write_file', 'edit_file', 'multi_edit'].includes(name)) {
      for (const full of expandDiffDataList(name, args || {}, meta)) {
        const prev = this._pendingDiffs.find(d => d.path === full.path);
        if (prev) mergeExpandDiff(prev, full);
        else this._pendingDiffs.push(full);
      }
    }
    if (!isErr && ['write_file', 'edit_file', 'multi_edit'].includes(name)) {
      const paths = name === 'multi_edit'
        ? (Array.isArray(meta.multiEdits) ? meta.multiEdits.map(e => e.path) : [])
        : (args && args.path ? [args.path] : []);
      for (const p of paths) if (!this.filesChanged.includes(p)) this.filesChanged.push(p);
    }
    this._phaseKind = null; this.status = 'idle';
    this._syncAnimTimer();
    this.draw();
  }
  // Dipanggil agent SETIAP respons provider done (termasuk tool-only):
  // akumulasi token session + terakhir secara real-time.
  usageDelta(u) {
    if (u && (u.total_tokens || u.prompt_tokens || u.completion_tokens)) {
      this.lastUsage = u;
      this.session.prompt += u.prompt_tokens || 0;
      this.session.completion += u.completion_tokens || 0;
      this.session.total += u.total_tokens || 0;
    }
    this.draw();
  }
  // Akhir giliran: tutup segmen assistant + status idle. Akumulasi ada di usageDelta.
  usage() {
    this._commitDiffs();
    this._open = null;
    this.status = 'idle';
    this.draw();
  }

  // ---------- permission ----------
  waitPermission(summary, signal = null, opts = {}) {
    this.status = 'waiting izin';
    const e = [...this.exec].reverse().find(x => x.status === 'run');
    if (e) { e.status = 'perm'; e.summary = sanitize(summary); }
    this.draw();
    return new Promise(resolve => {
      // Abort (Ctrl+C) menyelesaikan penantian sebagai 'n' dan
      // membersihkan perm — tidak menggantung/menelan input berikut.
      const onAbort = () => this._resolvePerm('n');
      if (signal) {
        if (signal.aborted) { resolve('n'); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.perm = {
        summary: sanitize(summary), resolve, signal, onAbort,
        autoCategory: opts.autoCategory || null, attempts: 0, notice: '',
      };
      // Audit S6: antrean TIDAK PERNAH dikonsumsi sebagai jawaban izin.
      // Baris yang diketik user SEBELUM prompt izin tampil adalah prompt
      // untuk giliran berikutnya — menelannya di sini akan menolak tool
      // (terbaca "n") sekaligus menghilangkan prompt user. Jawaban hanya
      // diterima dari submit() yang terjadi SELAMA this.perm active
      // (submit memeriksa this.perm lebih dulu).
    });
  }
  _resolvePerm(ans) {
    if (!this.perm) return;
    const { resolve, signal, onAbort, autoCategory } = this.perm;
    this.perm = null;
    const e = [...this.exec].reverse().find(x => x.status === 'perm');
    if (e) { e.status = 'run'; e.result = copy.permissionResultText(ans, { autoCategory }); }
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    this.status = 'running tool';
    resolve(ans);
    this.draw();
  }

  // ---------- pertanyaan pilihan ask_user (v0.22.0) ----------
  // Pertanyaan tampil di panel EKSEKUSI (di bawah entri tool ask_user),
  // tombol panah/spasi/Enter/Esc sama seperti mode simpel (state machine
  // lib/ask.js). Selama active, semua tombol dimiliki pertanyaan ini —
  // termasuk Ctrl+C yang membatalkan pertanyaan saja, bukan giliran.
  waitChoice(spec, signal) {
    this.status = 'waiting jawaban';
    // Selama pertanyaan pilihan, bracketed paste mati: tombol milik
    // pertanyaan, tempelan tidak boleh menyusup sebagai Enter beruntun.
    if (!this.stopped) process.stdout.write(ESC + '[?2004l');
    const e = [...this.exec].reverse().find(x => x.name === 'ask_user' && x.status === 'run');
    if (e) e.status = 'ask';
    this.draw();
    return new Promise(resolve => {
      const choice = { state: askLib.createChoiceState(spec), resolve, signal, onAbort: null };
      if (signal) {
        if (signal.aborted) { if (!this.stopped) process.stdout.write(ESC + '[?2004h'); resolve({ cancelled: true }); return; }
        choice.onAbort = () => this._resolveChoice({ cancelled: true });
        signal.addEventListener('abort', choice.onAbort, { once: true });
      }
      this.choice = choice;
      this.draw();
    });
  }
  _resolveChoice(outcome) {
    if (!this.choice) return;
    const { resolve, signal, onAbort } = this.choice;
    this.choice = null;
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    if (!this.stopped) process.stdout.write(ESC + '[?2004h');
    this._phaseKind = null; this.status = 'idle';
    resolve(outcome);
    this.draw();
  }
  // Satu tombol mentah dari handleData -> key state machine ask.js.
  _choiceKey(key) {
    if (!this.choice) return;
    askLib.choiceKey(this.choice.state, key);
    if (this.choice.state.done) this._resolveChoice(this.choice.state.done);
    else this.draw();
  }

  // ---------- picker filter model/provider (v0.24.7) ----------
  // List panjang tampil berjendela di panel EKSEKUSI dengan filter
  // ketik yang sama seperti mode simpel; selama active semua tombol
  // dimiliki picker, jadi angka/filter tidak bocor jadi msgs chat.
  waitFilterPicker(opts) {
    this.status = 'waiting pilihan';
    if (!this.stopped) process.stdout.write(ESC + '[?2004l');
    return new Promise(resolve => {
      this.picker = { state: createFilterState({ pageSize: 10, ...opts }), resolve };
      notifyHighlight(this.picker.state);
      this.draw();
    });
  }
  _resolvePicker(outcome) {
    if (!this.picker) return;
    const { resolve } = this.picker;
    this.picker = null;
    if (!this.stopped) process.stdout.write(ESC + '[?2004h');
    this.status = 'idle';
    resolve(outcome);
    this.draw();
  }
  _pickerKey(key) {
    if (!this.picker) return;
    filterKey(this.picker.state, key);
    if (this.picker.state.done) this._resolvePicker(this.picker.state.done);
    else this.draw();
  }

  // ---------- isian satu lines argumen command (v0.60.0) ----------
  // Panel EKSEKUSI yang sama dengan picker: label + nilai + hint,
  // Enter kirim (boleh kosong), Esc/Ctrl+C cancel. Selama active
  // semua tombol milik isian ini, input chat tidak disentuh.
  waitTextInput({ label, hint = '' } = {}) {
    this.status = 'waiting argumen';
    if (!this.stopped) process.stdout.write(ESC + '[?2004l');
    return new Promise(resolve => {
      this.textInput = {
        label: sanitize(String(label || 'Argumen')),
        hint: sanitize(String(hint || '')),
        value: '', resolve,
      };
      this.draw();
    });
  }
  _resolveTextInput(outcome) {
    if (!this.textInput) return;
    const { resolve } = this.textInput;
    this.textInput = null;
    if (!this.stopped) process.stdout.write(ESC + '[?2004h');
    this.status = 'idle';
    resolve(outcome);
    this.draw();
  }
  _textKey(key) {
    if (!this.textInput) return;
    const t = this.textInput;
    if (key.type === 'enter') { this._resolveTextInput({ value: t.value }); return; }
    if (key.type === 'esc' || key.type === 'ctrlc') { this._resolveTextInput({ cancelled: true }); return; }
    if (key.type === 'char') t.value += key.ch;
    else if (key.type === 'backspace') t.value = [...t.value].slice(0, -1).join('');
    else if (key.type === 'clearline') t.value = '';
    else if (key.type === 'delword') t.value = t.value.replace(/\S+\s*$/, '');
    else return;
    this.draw();
  }

  // ---------- input ----------
  handleCtrlC() {
    if (this.o.onCtrlC) { this.o.onCtrlC(); return; }
    this.stop(); process.exit(0);
  }
  _insertInput(text) {
    this.input = this.input.slice(0, this.cursor) + text + this.input.slice(this.cursor);
    this.cursor += text.length;
  }
  _armHeldEnter() {
    if (this._heldTimer) clearTimeout(this._heldTimer);
    this._heldTimer = setTimeout(() => {
      this._heldTimer = null;
      if (!this._heldEnter) return;
      this._heldEnter = false;
      const suspect = this._heldSuspect;
      this._heldSuspect = null;
      const n = this._heldEnterCount || 1;
      this._heldEnterCount = 0;
      if (suspect) {
        if (suspect.picker) this._pickerKey(suspect.key);
        else this._choiceKey(suspect.key);
        for (let i = 0; i < n; i++) {
          if (suspect.picker) this._pickerKey({ type: 'enter' });
          else this._choiceKey({ type: 'enter' });
        }
        return;
      }
      for (let i = 0; i < n; i++) {
        if (this.choice) this._choiceKey({ type: 'enter' });
        else if (this.picker) this._pickerKey({ type: 'enter' });
        else if (this.textInput) this._textKey({ type: 'enter' });
        else this.submit();
      }
    }, ENTER_HOLD_MS);
  }
  _clearHeldEnter() {
    this._heldEnter = false;
    this._heldEnterCount = 0;
    this._heldSuspect = null;
    if (this._heldTimer) { clearTimeout(this._heldTimer); this._heldTimer = null; }
  }
  _startPaste() {
    this._paste = true;
    this._pasteChars = 0;
    this._pasteCapNoted = false;
    if (this._pasteTimer) clearTimeout(this._pasteTimer);
    this._pasteTimer = setTimeout(() => {
      this._pasteTimer = null;
      if (!this._paste) return;
      this._paste = false;
      this._pending = '';
      this._insertInput('\n[tempelan tidak tertutup: dipotong sesudah batas waktu]');
      this.draw();
    }, this._pasteTimeoutMs);
  }
  _endPaste() {
    this._paste = false;
    if (this._pasteTimer) { clearTimeout(this._pasteTimer); this._pasteTimer = null; }
  }
  // Sisipkan isi bracketed paste dengan cap jujur (temuan 16).
  _insertPaste(text) {
    if (!text) return;
    const allowed = this._pasteMaxChars - this._pasteChars;
    if (allowed <= 0) {
      if (!this._pasteCapNoted) {
        this._pasteCapNoted = true;
        this._insertInput(`\n[tempelan terpotong: batas ${this._pasteMaxChars} karakter]`);
      }
      return;
    }
    if (text.length > allowed) {
      this._insertInput(text.slice(0, allowed));
      this._pasteChars += allowed;
      if (!this._pasteCapNoted) {
        this._pasteCapNoted = true;
        this._insertInput(`\n[tempelan terpotong: batas ${this._pasteMaxChars} karakter]`);
      }
      return;
    }
    this._pasteChars += text.length;
    this._insertInput(text);
  }
  handleData(data) {
    let s = this._pending + (Buffer.isBuffer(data) ? this._decoder.write(data) : String(data));
    this._pending = '';
    if (this._heldEnter && !this._paste) {
      if (s.startsWith('\n')) {
        s = s.slice(1); // pasangan CRLF Enter yang sama
        if (!s) { this._armHeldEnter(); return; }
      }
      if (s === '\r' || s === '\r\n') {
        this._heldEnterCount++; // Enter ganda manusia: tahan keduanya
        this._armHeldEnter();
        return;
      }
      const heldCount = this._heldEnterCount || 1;
      const suspect = this._heldSuspect;
      this._clearHeldEnter();
      if (/^[^\x00-\x1f\x7f]/.test(s) || s[0] === '\r' || s[0] === '\t') {
        // Baris lanjutan: tempelan per-lines terbukti (temuan 14).
        // Di choice/picker Enter+suspect dibuang; di chat/izin jadi
        // newline input (tidak mengirim/answering).
        this._burst.force();
        if (!this.choice && !this.picker && !this.textInput) this._insertInput('\n'.repeat(heldCount));
      } else if (suspect) {
        if (suspect.picker) this._pickerKey(suspect.key);
        else this._choiceKey(suspect.key);
        for (let i = 0; i < heldCount; i++) {
          if (suspect.picker) this._pickerKey({ type: 'enter' });
          else this._choiceKey({ type: 'enter' });
        }
      } else {
        for (let i = 0; i < heldCount; i++) {
          if (this.choice) this._choiceKey({ type: 'enter' });
          else if (this.picker) this._pickerKey({ type: 'enter' });
          else if (this.textInput) this._textKey({ type: 'enter' });
          else this.submit();
        }
      }
    }
    const burstActive = !this._paste && !s.includes(ESC + '[200~') && this._burst.note(s);
    const internalNewline = /(^|[^\x1b])\r(\n)?[^\r\n]/.test(s);
    const strongPaste = !this._paste && !s.includes(ESC + '[200~') && (internalNewline
      || s.length > 300
      || /[^\x00-\x1f\x7f]\x1b(\[[0-9;?]*[mKJ]|\])/.test(s)
      || /[^\x00-\x1f\x7f][\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/.test(s));
    if (burstActive || strongPaste) {
      const now = Date.now();
      if (now - this._burstLastAt > 1000) this._burstChars = 0;
      this._burstLastAt = now;
      if (this._burstChars + s.length > this._pasteMaxChars) {
        s = s.slice(0, Math.max(0, this._burstMaxChars - this._burstChars));
      }
      this._burstChars += s.length;
    }
    // Char aksi choice + Enter satu chunk persis = suspect tempelan
    // per-lines ("1\r" memilih sendiri): tahan, sunyi diteruskan.
    if (!this._paste && !burstActive && this.choice) {
      const suspect = /^([0-9jk ])\r\n?$/.exec(s);
      if (suspect) {
        this._heldSuspect = { key: { type: 'char', ch: suspect[1] }, picker: false };
        this._heldEnter = true;
        this._heldEnterCount = 1;
        this._armHeldEnter();
        return;
      }
    }
    let chunkChars = 0;
    // Tahan ekor chunk yang mungkin escape sequence terpotong (termasuk
    // penanda paste), supaya tidak salah dibaca sebagai tombol lepas.
    const holdM = s.match(this._paste ? /\x1b(\[[0-9;?]*)?$/ : /\x1b\[[0-9;?]*$/);
    if (holdM) { this._pending = holdM[0]; s = s.slice(0, s.length - holdM[0].length); }
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      // Bracketed paste (v0.24.0): isi tempelan masuk apa adanya ke
      // input — newline jadi lines baru, BUKAN kirim. Hanya penanda
      // akhir ESC[201~ yang mengakhiri; Enter sesudahnya yang mengirim.
      if (this._paste) {
        if (s.startsWith(ESC + '[201~', i)) { this._endPaste(); i += 6; this.draw(); continue; }
        if (ch === '\x03') {
          // Ctrl+C di dalam bracketed paste tetap membatalkan
          // (temuan 16): paste ditutup, sinyal diteruskan.
          this._endPaste();
          i++;
          this.handleCtrlC();
          continue;
        }
        if (ch === ESC) {
          const restP = s.slice(i);
          const m = restP.match(/^\x1b\[[0-9;?]*[A-Za-z~]/);
          if (m) { i += m[0].length; continue; } // ANSI di tempelan: buang
          if (/^\x1b(\[[0-9;?]*)?$/.test(restP)) { this._pending = restP; i = s.length; break; }
          // Esc lepas (bukan CSI): jalan quit paste, diproses
          // sebagai Esc biasa di iterasi berikut.
          this._endPaste();
          continue;
        }
        if (ch === '\r' || ch === '\n') {
          if (!(ch === '\n' && this._lastWasCR)) this._insertPaste('\n');
          this._lastWasCR = ch === '\r';
          i++; continue;
        }
        this._lastWasCR = false;
        if (ch === '\t') { this._insertPaste('  '); i++; continue; }
        if (ch >= ' ') this._insertPaste(ch);
        i++; continue;
      }
      if (ch === '\n' && this._lastWasCR) { this._lastWasCR = false; i++; continue; } // pasangan \r\n Enter
      if (ch !== '\r') this._lastWasCR = false;
      // Choice questions / picker filter active: SEMUA tombol miliknya
      // (panah/type to filter/Enter/Esc), input chat tidak disentuh.
      if (this.choice || this.picker || this.textInput) {
        const sendKey = this.picker ? (k) => this._pickerKey(k)
          : this.textInput ? (k) => this._textKey(k) : (k) => this._choiceKey(k);
        if (strongPaste && ch < ' ' && ch !== '\r' && ch !== '\n') { i++; continue; } // kontrol tempelan
        if (ch === '\x03') { sendKey({ type: 'ctrlc' }); i++; continue; }
        if (ch === ESC) {
          const rest = s.slice(i);
          const m = rest.match(/^\x1b\[([0-9;]*)([~ABCDEFH])/) || rest.match(/^\x1b(O)([ABCDEFH])/);
          if (m) {
            const code = m[2] || m[3];
            const param = m[1] || '';
            const map = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end' };
            if (map[code]) sendKey({ type: map[code] });
            else if (code === '~' && param === '5') sendKey({ type: 'pageup' });
            else if (code === '~' && param === '6') sendKey({ type: 'pagedown' });
            else if (code === '~' && param === '3') sendKey({ type: 'delete' });
            i += m[0].length;
            continue;
          }
          sendKey({ type: 'esc' }); // Esc sendirian / Alt+key = cancel
          i += rest.length >= 2 && rest[1] !== '[' && rest[1] !== 'O' ? 2 : 1;
          continue;
        }
        if (ch === '\r' || ch === '\n') {
          if (burstActive) { i++; continue; } // newline tempelan tidak memilih
          // Enter menempel karakter: tahan (tempelan per-lines
          // ketahuan dari lines lanjutan, temuan 14).
          const nearChar = (this.picker || this.textInput)
            ? chunkChars > 0 || (this._lastCharAt && Date.now() - this._lastCharAt < ENTER_HOLD_MS)
            : chunkChars > 0;
          const atEnd = i === s.length - 1 || (i === s.length - 2 && s[i + 1] === '\n');
          if (atEnd && nearChar) {
            this._heldEnter = true;
            this._heldEnterCount = 1;
            this._armHeldEnter();
            i++; continue;
          }
          sendKey({ type: 'enter' });
          i++; continue;
        }
        if (ch === '\x7f' || ch === '\b') { sendKey({ type: 'backspace' }); i++; continue; }
        if (ch === '\x01') { sendKey({ type: 'home' }); i++; continue; }
        if (ch === '\x05') { sendKey({ type: 'end' }); i++; continue; }
        if (ch === '\x15') { sendKey({ type: 'clearline' }); i++; continue; }
        if (ch === '\x04') { sendKey({ type: 'ctrl-d' }); i++; continue; }
        if (ch === '\x17') { sendKey({ type: 'delword' }); i++; continue; }
        if (ch >= ' ') {
          chunkChars++;
          this._lastCharAt = Date.now();
          // Isi tempelan di choice tidak bergerak/memilih; filter
          // picker tetap menerima karakter sebagai filter.
          if (burstActive && this.choice) { i++; continue; }
          sendKey({ type: 'char', ch }); i++; continue;
        }
        i++; continue;
      }
      if (strongPaste && ch < ' ' && ch !== '\r' && ch !== '\n' && ch !== '\t') { i++; continue; }
      if (ch === '\x03') { this.handleCtrlC(); i++; continue; }        // Ctrl+C
      if (ch === '\x0c') { this._forceClear = true; this.draw(); i++; continue; } // Ctrl+L
      if (ch === '\x04') { i++; continue; }                             // Ctrl+D abaikan
      if (ch === ESC) {
        const rest = s.slice(i);
        if (rest.startsWith(ESC + '[200~')) { this._startPaste(); i += 6; continue; } // bracketed paste mulai
        if (rest[1] === '\r' || rest[1] === '\n') { this._insertInput('\n'); i += 2; this.draw(); continue; } // Alt+Enter
        const m = rest.match(/^\x1b\[([0-9;]*)([~ABCDEFH])/) || rest.match(/^\x1b(O)([ABCDEFH])/);
        if (m) {
          const code = m[2] || m[3];
          const param = m[1] || '';
          if (code === '~' && param === '5') this.scroll = Math.min(this.scroll + 5, 10000);   // PgUp
          else if (code === '~' && param === '6') this.scroll = Math.max(0, this.scroll - 5); // PgDn
          else if (code === '~' && param === '3') this.delAtCursor();                          // Delete
          else if (code === 'A') { if (param === '1;2') this.scroll = Math.min(this.scroll + 3, 10000); else this.histUp(); }
          else if (code === 'B') { if (param === '1;2') this.scroll = Math.max(0, this.scroll - 3); else this.histDown(); }
          else if (code === 'C') this.cursor = Math.min(this.input.length, this.cursor + 1);
          else if (code === 'D') this.cursor = Math.max(0, this.cursor - 1);
          else if (code === 'H') this.cursor = 0;
          else if (code === 'F') this.cursor = this.input.length;
          i += m[0].length;
          this.draw();
          continue;
        }
        if (this.perm && (rest.length === 1 || rest[1] === '\r' || rest[1] === '\n')) {
          // Esc = tolak jelas (temuan 14), bukan tombol yang diabaikan.
          this.addChat('system', 'Izin denied (Esc).');
          this._resolvePerm('n');
          i += rest.length >= 2 ? 2 : 1;
          this.draw();
          continue;
        }
        if (rest.length >= 2 && rest[1] !== '[' && rest[1] !== 'O') { i += 2; continue; } // alt+key: abaikan
        i++; continue;
      }
      if (ch === '\r') {
        this._lastWasCR = true;
        const standalone = (s === '\r' || s === '\r\n');
        if (burstActive && !standalone) { this._insertInput('\n'); i++; this.draw(); continue; } // newline tempelan
        // Enter mandiri sesudah burst/IME ditahan lalu terkirim
        // (temuan 15); di prompt izin Enter menempel karakter juga
        // ditahan (tempelan per-lines "y\r", temuan 14).
        const nearChar = chunkChars > 0 ||
          (this._lastCharAt && Date.now() - this._lastCharAt < ENTER_HOLD_MS);
        const atEnd = i === s.length - 1 || (i === s.length - 2 && s[i + 1] === '\n');
        if (atEnd && (burstActive && standalone
            || this._burst.recentChars() >= 4
            || (this.perm && nearChar))) {
          this._heldEnter = true;
          this._heldEnterCount = 1;
          this._armHeldEnter(); i++; continue;
        }
        this.submit(); i++; continue;
      } // Enter = kirim
      if (ch === '\n') { this._insertInput('\n'); i++; this.draw(); continue; } // Ctrl+J = lines baru
      if (ch === '\x7f' || ch === '\b') {
        if (this.cursor > 0) { this.input = this.input.slice(0, this.cursor - 1) + this.input.slice(this.cursor); this.cursor--; }
        i++; this.draw(); continue;
      }
      if (ch === '\x01') { this.cursor = 0; i++; this.draw(); continue; }  // Ctrl+A
      if (ch === '\x05') { this.cursor = this.input.length; i++; this.draw(); continue; } // Ctrl+E
      if (ch === '\x15') { this.input = ''; this.cursor = 0; i++; this.draw(); continue; } // Ctrl+U
      if (ch === '\t') { // tab di input = 2 spasi, jangan sampai lolos ke frame
        this.input = this.input.slice(0, this.cursor) + '  ' + this.input.slice(this.cursor);
        this.cursor += 2;
        i++; this.draw(); continue;
      }
      if (ch >= ' ') {
        chunkChars++;
        this._lastCharAt = Date.now();
        this.input = this.input.slice(0, this.cursor) + ch + this.input.slice(this.cursor);
        this.cursor++;
        i++; this.draw(); continue;
      }
      i++;
    }
  }
  delAtCursor() {
    if (this.cursor < this.input.length) this.input = this.input.slice(0, this.cursor) + this.input.slice(this.cursor + 1);
  }
  histUp() {
    if (!this.history.length) return;
    if (this.histIdx === -1) { this.histDraft = this.input; this.histIdx = this.history.length; }
    if (this.histIdx > 0) this.histIdx--;
    this.input = this.history[this.histIdx] || '';
    this.cursor = this.input.length;
  }
  histDown() {
    if (this.histIdx === -1) return;
    this.histIdx++;
    if (this.histIdx >= this.history.length) { this.histIdx = -1; this.input = this.histDraft; }
    else this.input = this.history[this.histIdx] || '';
    this.cursor = this.input.length;
  }
  submit() {
    const line = this.input;
    this.input = ''; this.cursor = 0; this.histIdx = -1;
    if (this.perm) {
      const ans = copy.parsePermissionAnswer(line.split('\n')[0], { allowAuto: !!this.perm.autoCategory });
      if (ans) { this._resolvePerm(ans); this.draw(); return; }
      this.perm.attempts++;
      if (this.perm.attempts >= copy.PERMISSION_MAX_ATTEMPTS) {
        this.addChat('system', 'Jawaban izin tidak dikenal sesudah ' + copy.PERMISSION_MAX_ATTEMPTS + ' percobaan — dianggap denied.');
        this._resolvePerm('n');
      } else {
        this.perm.notice = copy.permissionRetryText({
          allowAuto: !!this.perm.autoCategory,
          attemptsLeft: copy.PERMISSION_MAX_ATTEMPTS - this.perm.attempts,
        });
      }
      this.draw(); return;
    }
    const t = line.trim();
    if (!t) { this.draw(); return; }
    this.history.push(t);
    this.lineQueue.push(t);
    this.pump();
    this.draw();
  }
  async pump() {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.lineQueue.length) {
        const line = this.lineQueue.shift();
        const res = await this.o.onLine(line);
        if (res === 'exit') { this.stop(); if (this.o.onExit) this.o.onExit(); return; }
      }
    } catch (e) {
      // Ctrl+C/Esc menu bukan error (temuan 46).
      if (e && (e.name === 'CancelError' || e.name === 'AbortError')) this.addChat('system', '[dibatalkan]');
      else this.addChat('system', '✗ ' + e.message);
    } finally {
      this.processing = false;
      this.draw();
    }
  }

  // ---------- render ----------
  draw() {
    if (this.stopped) return;
    if (this._drawQueued) return;
    this._drawQueued = true;
    setImmediate(() => { this._drawQueued = false; this._drawNow(); });
  }
  _drawNow() {
    if (this.stopped) return;
    const out = process.stdout;
    const W = Math.max(20, out.columns || 80);
    const H = Math.max(10, out.rows || 24);
    const narrow = W < 60;
    const innerW = W - 2; // lebar di antara border kiri/kanan
    // Satu-satunya jalan teks masuk frame: lebar visual PERSIS innerW.
    const frameLine = (inner) => '│' + padTo(inner, innerW) + '│';

    const promptLabel = this.textInput
      ? 'argumen: ketik · Enter jalankan · Esc cancel '
      : this.picker
      ? 'filter: ketik · ↑↓/j/k · PgUp/PgDn · Enter select · Esc cancel '
      : this.choice
        ? (this.choice.state.spec.multi ? 'centang: ↑↓/j/k · spasi · angka · Enter kirim · Esc cancel ' : 'select: ↑↓/j/k · angka · Enter · Esc cancel ')
        : this.perm ? copy.permissionPromptText({ width: innerW, allowAuto: !!this.perm.autoCategory }) : 'You ❯ ';
    const inputText = promptLabel + (this.choice || this.picker || this.textInput ? '' : sanitize(this.input));
    // Input multi-lines (v0.24.0): lines visual dihitung dari wrap nyata
    // (newline asli ikut), tampil maks 3 lines terakhir.
    const inputLines = Math.min(3, Math.max(1, wrapText(inputText, innerW).length));
    const chatH = Math.max(4, Math.floor(H * 0.40));
    const topH = Math.max(3, H - 1 - chatH - inputLines - 3); // header+2 divider+border bawah
    const lines = [];

    // header — selalu digambar penuh; ruang status/mode/yolo/swarm
    // dicadangkan, nama model/provider yang menyusut (temuan 11).
    const mode = this.o.getMode ? this.o.getMode() : '-';
    const head = dashboardHeader({
      version: this.o.version, provider: this.cfg.provider,
      model: this.cfg.model, mode, swarm: this.cfg.swarm,
      providerStatus: providerStatus.getStatus(providerStatus.keyFor(this.cfg)),
      providerConfigured: this.cfg.providerConfigured,
      combo: comboLib.comboInfo(this.cfg),
    }, innerW);
    lines.push(C.cyan('╭') + padTo(head, innerW) + C.cyan('╮')); // sudut melengkung, seragam kotak mode simpel

    // panel atas
    if (narrow) {
      const mon = this.monitoringLines(innerW - 1).slice(0, 6); // s/d mode+swarm: keselamatan tidak boleh hilang di sempit
      const exeAll = this.execLines(innerW - 1);
      const tail = exeAll.slice(1).slice(-Math.max(0, topH - mon.length - 1));
      const body = [...mon, C.dim('─'.repeat(innerW - 1)), exeAll[0], ...tail];
      for (let r = 0; r < topH; r++) lines.push(frameLine(body[r] || ''));
    } else {
      const monW = Math.max(16, Math.floor(innerW * 0.32));
      const execW = innerW - monW - 1; // 1 = pemisah '│'
      const monAll = this.monitoringLines(monW - 1);
      const mon = monAll.slice(0, topH);
      const exeAll = this.execLines(execW - 1);
      const exe = [exeAll[0], ...exeAll.slice(1).slice(-Math.max(0, topH - 1))];
      for (let r = 0; r < topH; r++) {
        lines.push('│' + padTo(' ' + (mon[r] || ''), monW) + '│' + padTo(' ' + (exe[r] || ''), execW) + '│');
      }
    }
    lines.push('├' + '─'.repeat(innerW) + '┤');

    // chat — judul CHAT dipaku (pinned), isi di bawahnya yang scroll
    const chatLinesAll = this.chatLines(innerW - 1);
    const contentH = chatH - 1;
    const maxScroll = Math.max(0, chatLinesAll.length - contentH);
    if (this.scroll > maxScroll) this.scroll = maxScroll;
    const start = chatLinesAll.length - contentH - this.scroll;
    lines.push(frameLine(' ' + C.bold('CHAT')));
    for (let r = 0; r < contentH; r++) lines.push(frameLine(' ' + (chatLinesAll[start + r] || '')));
    lines.push('├' + '─'.repeat(innerW) + '┤');

    // input (tampilkan ekor kalau lebih dari inputLines lines visual)
    const wrapped = wrapText(inputText, innerW).slice(-inputLines);
    while (wrapped.length < inputLines) wrapped.push('');
    for (const l of wrapped) lines.push(frameLine(l));
    lines.push('╰' + '─'.repeat(innerW) + '╯');

    // tulis frame: total lines dipaksa = H
    const clear = this._forceClear || this._lastW !== W || this._lastH !== H;
    this._forceClear = false; this._lastW = W; this._lastH = H;
    let frame = (clear ? ESC + '[2J' : '') + ESC + '[?25l' + ESC + '[H';
    frame += lines.slice(0, H).map(l => l + ESC + '[K').join('\r\n');
    frame += ESC + '[K';
    const curRow = H - inputLines; // lines input terakhir (1-based; border bawah = H)
    const lastPlain = strip(wrapped[wrapped.length - 1] || '');
    const curCol = Math.min(W - 1, vlen(lastPlain) + 2);
    frame += `${ESC}[${curRow};${curCol}H` + ESC + '[?25h';
    // Frame identik tidak ditulis ulang (timer jam 1s saat idle
    // tidak membakar baterai menggambar ulang layar yang sama).
    if (!clear && frame === this._lastFrame) return;
    this._lastFrame = frame;
    out.write(frame);
  }
  monitoringLines(w) {
    // w = lebar isi panel (tanpa spasi awalan). Semua nilai dipendekkan pintar.
    const jam = new Date().toTimeString().slice(0, 8);
    const mode = this.o.getMode ? this.o.getMode() : '-';
    const s = this.session, l = this.lastUsage;
    // Status provider dicadangkan ruangnya: nama provider yang
    // menyusut, label status tidak terpotong ekor panel (temuan 11).
    const statusSeg = ui.statusSegment({
      providerStatus: providerStatus.getStatus(providerStatus.keyFor(this.cfg)),
    });
    const providerLine = this.cfg.providerConfigured === false
      ? 'provider: belum ada — keya provider add'
      : 'provider: ' + clipMiddle(sanitize(this.cfg.provider || '-'),
          Math.max(4, w - 11 - vlen(statusSeg))) + ' ' + statusSeg;
    const modeLine = mode === 'yolo'
      ? C.boldYellow(vlen('mode: yolo ⚠ tanpa izin, shell penuh') <= w
          ? 'mode: yolo ⚠ tanpa izin, shell penuh' : 'mode: yolo ⚠ tanpa izin')
      : clip(`mode: ${mode} (${copy.MODE_GLOSS[mode] || ''})`, w);
    const swarmLine = swarmSegment(this.cfg.swarm)
      ? (vlen(`swarm: active, maks ${this.cfg.swarm.maxAgents} lane paralel (/swarm)`) <= w
          ? `swarm: active, maks ${this.cfg.swarm.maxAgents} lane paralel (/swarm)`
          : `swarm: active ≤${this.cfg.swarm.maxAgents} lane (/swarm)`)
      : null;
    const lines = [
      C.bold('MONITORING'),
      `status: ${this.status}`,
      providerLine,
      `model: ${this.cfg.providerConfigured === false ? '-' : shortModel(this.cfg.model, Math.max(6, w - 7))}`,
      modeLine,
      ...(swarmLine ? [swarmLine] : []),
      `cwd: ${shortPath(this.cwd, Math.max(6, w - 5))}`,
      `jam: ${jam}`,
      (() => { const f = `tokens session: ${copy.fmtInt(s.total)} (masuk ${copy.fmtInt(s.prompt)} · quit ${copy.fmtInt(s.completion)})`; return f.length <= w ? f : `tokens session: ${copy.fmtInt(s.total)}`; })(),
      `tokens terakhir: ${l ? l.total_tokens === null || l.total_tokens === undefined ? '?' : copy.fmtInt(l.total_tokens) : '-'}`,
      `tool jalan: ${copy.fmtInt(this.toolCount)}`,
      C.bold('file berubah:'),
      ...(this.filesChanged.length ? this.filesChanged.slice(-8).map(f => clip(' - ' + sanitize(strip(f)), w)) : [' (belum ada)']),
    ];
    return lines;
  }
  execLines(availW = 200) {
    if (this.textInput) {
      const w = Math.max(10, availW - 2);
      const t = this.textInput;
      const lines = [C.bold('EKSEKUSI'), C.boldCyan(clip(t.label + ':', w))];
      // Nilai panjang: ekor + kursor yang terlihat, awal elipsis.
      let shown = t.value;
      if (vlen(shown) > w - 3) shown = '…' + [...shown].slice(-(w - 4)).join('');
      lines.push(clip('  ' + shown + '▌', availW));
      if (t.hint) for (const l of ui.wrapStyled(t.hint, w)) lines.push(C.dim(clip('  ' + l, availW)));
      lines.push(C.dim(clip('  Enter jalankan · Esc cancel', availW)));
      return lines;
    }
    if (this.picker) {
      return [C.bold('EKSEKUSI'), ...filterLines(this.picker.state, Math.max(10, availW - 2)).map(l => clip('  ' + l, availW))];
    }
    const lines = [C.bold('EKSEKUSI')];
    if (!this.exec.length) lines.push(C.dim('(belum ada tool berjalan)'));
    for (const e of this.exec.slice(-30)) {
      const icon = e.status === 'ok' ? C.green('✓') : e.status === 'err' ? C.red('✗') : e.status === 'perm' ? C.boldYellow('⚠') : e.status === 'ask' ? C.boldYellow('?') : '…';
      if (e.status === 'run' && e.writing && animEnabled()) {
        // Frame writing: pena bergantian + penghitung lines naik ke total.
        const f = this._animFrame || 0;
        const elapsed = Date.now() - (e.t0 || Date.now());
        const total = e.writeTotal || 0;
        const shown = total ? Math.min(total, Math.max(1, Math.ceil(total * (1 - Math.exp(-elapsed / 500))))) : 0;
        const verb = e.name === 'edit_file' ? 'editing' : 'writing';
        const counter = total ? ` +${copy.fmtInt(shown)}/${copy.fmtInt(total)} lines` : '';
        const label = clip(`${verb} ${e.writing}`, Math.max(4, availW - 2 - counter.length));
        lines.push(`${C.yellow(PEN_FRAMES[f % PEN_FRAMES.length])} ${gradient(label, f)}${total ? C.dim(counter) : ''}`);
      } else {
        // Baris tool dibatasi lebar panel (v0.23.0): argumen yang
        // dipotong, ikon status + kata status selalu utuh dan tidak
        // bertabrakan: failed tidak pernah berlabel done (v0.31.1).
        const durText = (e.status === 'ok' || e.status === 'err') && e.durMs != null
          ? ' ' + copy.fmtDurationMs(e.durMs) : '';
        const statusWord = e.status === 'ok' ? ' done' + durText
          : e.status === 'err' ? ' failed' + durText
          : e.status === 'run' ? ' berjalan…'
          : e.status === 'perm' ? ' waiting izin'
          : e.status === 'ask' ? ' waiting jawaban' : '';
        const tail = `${icon}${statusWord}`;
        const head = `⚙ ${copy.toolHumanName(e.name)}`;
        const argsAvail = Math.max(0, availW - head.length - vlen(tail) - 2);
        const args = e.args && argsAvail > 3 ? ' ' + C.dim(clipMiddle(e.args, argsAvail)) : '';
        lines.push(`${C.boldYellow(head)}${args} ${tail}`);
      }
      if (e.status === 'perm' && e.summary) {
        const sl = e.summary.split('\n');
        lines.push(clip(C.boldYellow('  ⚠ ' + sl[0]), availW));
        // Pisahkan diff dari lines cakupan (— ...) dan peringatan:
        // diff ditampilkan maks 10 lines, sisanya dihitung jujur +
        // petunjuk /expand sama seperti mode simpel (temuan 15).
        const rest = sl.slice(1);
        const scope = rest.filter(l => l.startsWith('—'));
        const warnLines = rest.filter(l => l.startsWith('⚠'));
        const body = rest.filter(l => !l.startsWith('—') && !l.startsWith('⚠'));
        const diffIdx = body.findIndex(l => /^(?:[-+ ]\d+ \| |@@|--- |\+\+\+ |[-+] )/.test(l));
        const before = diffIdx >= 0 ? body.slice(0, diffIdx) : body;
        const diffPart = diffIdx >= 0 ? body.slice(diffIdx) : [];
        const warnings = [...before, ...warnLines];
        for (const w of warnings.slice(0, 10)) lines.push(clip(C.dim('  ' + w), availW));
        const shownDiff = diffPart.slice(0, 10);
        const hiddenDiff = diffPart.length - shownDiff.length;
        const pathMatch = sl[0].match(/^(?:write_file|edit_file): (\S+)/);
        const diffLines = ui.diffStackLines(shownDiff, Math.max(4, availW - 2), {
          path: pathMatch && pathMatch[1],
          syntax: !this.cfg || this.cfg.syntaxHighlight !== false,
          pad: false,
        });
        for (const dl of diffLines) lines.push('  ' + dl);
        if (hiddenDiff > 0) {
          const marker = `… ${copy.fmtInt(hiddenDiff)} lines diff tersembunyi — belum terlihat di sini; bila disetujui dan dijalankan, diff penuh bisa dilihat sesudah giliran dengan /expand. Tolak bila kamu perlu meninjau isi lengkapnya dulu.`;
          for (const wl of wrapText(marker, Math.max(10, availW - 2))) lines.push(C.dim('  ' + wl));
        } else if (warnings.length > 10) {
          const marker = `… ${copy.fmtInt(warnings.length - 10)} lines ringkasan tersembunyi — tolak bila perlu melihat isinya dulu.`;
          for (const wl of wrapText(marker, Math.max(10, availW - 2))) lines.push(C.dim('  ' + wl));
        }
        for (const sc of scope) {
          for (const wl of wrapText(sc, Math.max(10, availW - 2))) lines.push(C.dim('  ' + wl));
        }
        if (this.perm && this.perm.notice) lines.push(C.boldYellow(clip('  ' + this.perm.notice, availW)));
        lines.push(C.boldYellow(clip('  → ' + copy.permissionPromptText({
          width: Math.max(20, availW - 2),
          allowAuto: !!(this.perm && this.perm.autoCategory),
        }), availW)));
      } else if (e.status === 'ask' && this.choice) {
        // Blok pertanyaan pilihan (radio/centang) di panel eksekusi.
        for (const cl of askLib.choiceLines(this.choice.state, Math.max(10, availW - 2))) {
          lines.push('  ' + cl); // teks spec sudah disanitize di validateAskUser
        }
      } else if (e.result) lines.push(C.dim(clip('  → ' + e.result, availW)));
      // Mini-diff isi lines berubah di bawah hasil write/edit (v0.21.0):
      // hanya simbol −/+ berwarna (v0.21.1), lines panjang dipotong elipsis
      // selebar panel, penanda sisa jujur.
      if (e.status === 'ok' && e.diff) {
        const raw = e.diff.hidden > 0
          ? [...e.diff.lines, hiddenDiffMarker(e.diff.hidden, Math.max(4, availW - 2))]
          : e.diff.lines;
        const mini = ui.miniDiffLines(raw, Math.max(4, availW - 2), {
          path: e.diff.path,
          syntax: !this.cfg || this.cfg.syntaxHighlight !== false,
          pad: false,
        });
        for (const dl of mini) lines.push('  ' + dl);
      }
    }
    // Jaring pengaman: tidak ada lines panel melebihi lebar panel.
    return lines.map(l => clip(l, availW));
  }
  chatLines(w) {
    const lines = [];
    for (const m of this.chat) {
      if (!m.text || !m.text.trim()) continue; // tidak ada label kosong, titik
      const label = m.role === 'user' ? C.boldCyan('You: ') : m.role === 'assistant' ? C.green('keya: ') : C.boldYellow('sistem: ');
      const prefix = m.role === 'user' ? 'You: ' : m.role === 'assistant' ? 'keya: ' : 'sistem: ';
      let wrapped;
      if (m.role === 'assistant' && (!this.cfg || this.cfg.markdown !== false)) {
        // Render markdown INKREMENTAL (temuan 49): dulu entri yang
        // sedang streaming dirender ulang UTUH tiap delta (kuadratik
        // terhadap panjang jawaban). Sekarang MarkdownStream per
        // entri hanya diberi lines lengkap baru; ekor parsial
        // dirender terpisah. Lebar/tema berubah = bangun ulang sekali.
        const avail = Math.max(20, w - prefix.length);
        const syntax = !this.cfg || this.cfg.syntaxHighlight !== false;
        const syntaxKey = syntax + ':' + ui.getTheme();
        let inc = m._mdInc;
        if (!inc || inc.width !== avail || inc.syntaxKey !== syntaxKey ||
            inc.fed > m.text.length) { // entri chat append-only
          inc = m._mdInc = {
            width: avail, syntaxKey, fed: 0, lines: [],
            stream: new MarkdownStream({ width: avail, syntax }),
          };
        }
        const fresh = m.text.slice(inc.fed);
        const lastNl = fresh.lastIndexOf('\n');
        if (lastNl >= 0) {
          const chunk = fresh.slice(0, lastNl + 1);
          const rendered = inc.stream.push(chunk);
          if (rendered) inc.lines.push(...rendered.replace(/\n$/, '').split('\n'));
          inc.fed += chunk.length;
        }
        wrapped = [...inc.lines];
        const tail = m.text.slice(inc.fed);
        if (inc.stream.table) {
          const t = inc.stream.table;
          wrapped.push(...renderTable(t.header, t.aligns, t.rows, avail, makeSty(undefined), t.hidden || 0));
          if (tail.trim()) wrapped.push(...wrapText(tail, avail));
        } else if (inc.stream.pendingHeader) {
          wrapped.push(...wrapText(inc.stream.pendingHeader.raw, avail));
          if (tail.trim()) wrapped.push(...wrapText(tail, avail));
        } else if (tail) {
          if (inc.stream.inFence) wrapped.push(...wrapText(tail, avail));
          else wrapped.push(...renderMarkdown(tail, { width: avail, syntax }));
        }
        if (!wrapped.length) wrapped = [''];
      } else {
        wrapped = wrapText(m.text, w - prefix.length);
      }
      wrapped.forEach((wl, idx) => {
        lines.push((idx === 0 ? label : ' '.repeat(prefix.length)) + wl);
      });
    }
    return lines;
  }
}

module.exports = { Tui, clip, padTo, clipMiddle, shortModel, shortPath, briefArgs, wrapText, sanitize, vlen, dashboardHeader };
