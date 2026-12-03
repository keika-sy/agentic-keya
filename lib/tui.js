'use strict';
// TUI dashboard full-screen: alternate screen + raw mode, ANSI manual, zero deps.
// Panel: MONITORING (kiri) | EKSEKUSI (kanan) / CHAT (bawah) / input (dasar).
// Terminal sempit (<60 kolom): panel ditumpuk vertikal.
const { C, strip } = require('./ui');

const ESC = '\x1b';
const vlen = (s) => strip(s).length;
function trunc(s, w) {
  s = String(s);
  if (vlen(s) <= w) return s;
  // potong berdasarkan teks polos (ANSI jarang di tengah kata di pemakaian kita)
  const plain = strip(s);
  return plain.slice(0, Math.max(0, w - 1)) + '…';
}
function pad(s, w) {
  const t = trunc(s, w);
  return t + ' '.repeat(Math.max(0, w - vlen(t)));
}
function wrapText(text, w) {
  if (w < 4) w = 4;
  const out = [];
  for (const rawLine of String(text).split('\n')) {
    let line = rawLine;
    if (!line) { out.push(''); continue; }
    while (vlen(line) > w) {
      let cut = -1;
      const plain = strip(line);
      for (let i = Math.min(w, plain.length - 1); i > 0; i--) if (plain[i] === ' ') { cut = i; break; }
      if (cut <= 0) cut = w;
      out.push(plain.slice(0, cut));
      line = plain.slice(cut).replace(/^ /, '');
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
    this.scroll = 0;       // 0 = auto-scroll bawah; >0 = geser ke atas sekian baris
    this.perm = null;      // {summary, resolve}
    this.lineQueue = [];
    this.processing = false;
    this.stopped = false;
    this._drawQueued = false;
    this._onData = (d) => this.handleData(d);
    this._onResize = () => this.draw();
    this._onSigint = () => this.handleCtrlC();
  }

  // ---------- lifecycle ----------
  start() {
    const out = process.stdout;
    out.write(ESC + '[?1049h' + ESC + '[?25l');
    if (process.stdin.isTTY && process.stdin.setRawMode) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', this._onData);
    process.on('SIGWINCH', this._onResize);
    process.on('SIGINT', this._onSigint);
    this.clock = setInterval(() => this.draw(), 1000);
    if (this.clock.unref) this.clock.unref();
    this.draw();
  }
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.clock) clearInterval(this.clock);
    process.stdin.off('data', this._onData);
    process.off('SIGWINCH', this._onResize);
    process.off('SIGINT', this._onSigint);
    try { if (process.stdin.isTTY && process.stdin.setRawMode) process.stdin.setRawMode(false); } catch {}
    process.stdout.write(ESC + '[?25h' + ESC + '[?1049l');
  }

  // ---------- state dari agent (renderer interface) ----------
  setStatus(s) { this.status = s; this.draw(); }
  addChat(role, text) { this.chat.push({ role, text: String(text) }); this.scroll = 0; this.draw(); }
  beginResponse() {
    this.status = 'berpikir';
    this.chat.push({ role: 'assistant', text: '' });
    this.scroll = 0;
    this.draw();
  }
  text(delta) {
    let last = this.chat[this.chat.length - 1];
    if (!last || last.role !== 'assistant') { this.beginResponse(); last = this.chat[this.chat.length - 1]; }
    if (this.status === 'berpikir') this.status = 'menjawab';
    last.text += delta;
    this.draw();
  }
  endResponse() { this.draw(); }
  toolStart(name, args) {
    this.status = 'menjalankan tool';
    this.toolCount++;
    this.exec.push({ name, args: JSON.stringify(args).slice(0, 120), status: 'run', result: '', summary: '' });
    this.draw();
  }
  toolResult(name, result, isErr, args) {
    const e = [...this.exec].reverse().find(x => x.name === name && (x.status === 'run' || x.status === 'perm'));
    if (e) { e.status = isErr ? 'err' : 'ok'; e.result = String(result).split('\n')[0].slice(0, 160); }
    if (!isErr && (name === 'write_file' || name === 'edit_file') && args && args.path) {
      if (!this.filesChanged.includes(args.path)) this.filesChanged.push(args.path);
    }
    this.status = 'berpikir';
    this.draw();
  }
  usage(u) {
    if (u) {
      this.lastUsage = u;
      this.session.prompt += u.prompt_tokens || 0;
      this.session.completion += u.completion_tokens || 0;
      this.session.total += u.total_tokens || 0;
    }
    this.status = 'idle';
    this.draw();
  }

  // ---------- permission ----------
  waitPermission(summary) {
    this.status = 'menunggu izin';
    const e = [...this.exec].reverse().find(x => x.status === 'run');
    if (e) { e.status = 'perm'; e.summary = summary; }
    this.draw();
    return new Promise(resolve => {
      this.perm = { summary, resolve };
      // Baris yang terlanjur dikirim user saat sibuk dipakai sebagai jawaban.
      if (this.lineQueue.length) {
        const ans = this.lineQueue.shift();
        this._resolvePerm(ans);
      }
    });
  }
  _resolvePerm(ans) {
    if (!this.perm) return;
    const { resolve } = this.perm;
    this.perm = null;
    this.status = 'menjalankan tool';
    resolve(ans);
    this.draw();
  }

  // ---------- input ----------
  handleCtrlC() {
    if (this.o.onCtrlC) { this.o.onCtrlC(); return; }
    this.stop(); process.exit(0);
  }
  handleData(data) {
    const s = data.toString('utf8');
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\x03') { this.handleCtrlC(); i++; continue; }        // Ctrl+C
      if (ch === '\x0c') { this.draw(); i++; continue; }                 // Ctrl+L
      if (ch === '\x04') { i++; continue; }                             // Ctrl+D abaikan
      if (ch === ESC) {
        const rest = s.slice(i);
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
        if (rest.length >= 2 && rest[1] !== '[' && rest[1] !== 'O') { i += 2; continue; } // alt+key: abaikan
        i++; continue;
      }
      if (ch === '\r' || ch === '\n') { this.submit(); i++; continue; }
      if (ch === '\x7f' || ch === '\b') {
        if (this.cursor > 0) { this.input = this.input.slice(0, this.cursor - 1) + this.input.slice(this.cursor); this.cursor--; }
        i++; this.draw(); continue;
      }
      if (ch === '\x01') { this.cursor = 0; i++; this.draw(); continue; }  // Ctrl+A
      if (ch === '\x05') { this.cursor = this.input.length; i++; this.draw(); continue; } // Ctrl+E
      if (ch === '\x15') { this.input = ''; this.cursor = 0; i++; this.draw(); continue; } // Ctrl+U
      if (ch >= ' ') {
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
    if (this.perm) { this._resolvePerm(line.trim()); this.draw(); return; }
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
      this.addChat('system', 'Error: ' + e.message);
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
    const promptLabel = this.perm ? 'izin? [y/n/a] ' : 'keya ❯ ';
    const inputText = promptLabel + this.input;
    const inputLines = Math.min(3, Math.max(1, Math.ceil(Math.max(1, vlen(inputText)) / (W - 2))));
    const headerH = 1;
    const chatH = Math.max(4, Math.floor(H * 0.40));
    const topH = Math.max(3, H - headerH - chatH - inputLines - 3); // 3 = 2 divider + bottom border
    const lines = [];

    // header
    const mode = this.o.getMode ? this.o.getMode() : '-';
    const head = ` Agentic Keya v${this.o.version} ─ ${this.cfg.provider || '-'} · ${this.cfg.model} · mode=${mode} `;
    lines.push(C.boldCyan('┌' + pad(head, W - 2).slice(0, W - 2) + '┐'));

    // panel atas
    const monLines = this.monitoringLines();
    let execLines = this.execLines();
    if (narrow) {
      const m3 = monLines.slice(0, 3);
      for (let r = 0; r < topH; r++) {
        let txt;
        if (r < m3.length) txt = m3[r];
        else if (r === m3.length) txt = C.dim('─'.repeat(W - 2));
        else txt = execLines[r - m3.length - 1] || '';
        lines.push('│' + pad(' ' + txt, W - 2) + '│');
      }
    } else {
      const monW = Math.max(18, Math.floor((W - 3) * 0.30));
      const execW = W - 3 - monW;
      const mon = monLines.map(l => pad(trunc(l, monW - 1), monW - 1));
      const exe = execLines.map(l => pad(trunc(l, execW - 1), execW - 1));
      for (let r = 0; r < topH; r++) {
        lines.push('│ ' + (mon[r] || ' '.repeat(monW - 1)) + '│ ' + (exe[r] || ' '.repeat(execW - 1)) + '│');
      }
    }
    lines.push('├' + '─'.repeat(W - 2) + '┤');

    // chat
    const chatLinesAll = this.chatLines(W - 4);
    const maxScroll = Math.max(0, chatLinesAll.length - chatH);
    if (this.scroll > maxScroll) this.scroll = maxScroll;
    const start = chatLinesAll.length - chatH - this.scroll;
    for (let r = 0; r < chatH; r++) {
      const l = chatLinesAll[start + r] || '';
      lines.push('│ ' + pad(l, W - 3) + '│');
    }
    lines.push('├' + '─'.repeat(W - 2) + '┤');

    // input (wrap sederhana, tampilkan ekor kalau > 3 baris visual)
    const wrapped = wrapText(inputText, W - 2).slice(-inputLines);
    while (wrapped.length < inputLines) wrapped.push('');
    for (const l of wrapped) lines.push('│' + pad(l, W - 2) + '│');
    lines.push('└' + '─'.repeat(W - 2) + '┘');

    // tulis frame
    let frame = ESC + '[?25l' + ESC + '[H';
    frame += lines.slice(0, H).map(l => l + ESC + '[K').join('\r\n');
    frame += ESC + '[K';
    // posisi kursor di akhir input
    const curRow = headerH + topH + 2 + chatH + inputLines; // 1-based baris input terakhir
    const lastInputPlain = strip(wrapped[wrapped.length - 1] || '');
    const curCol = Math.min(W - 1, lastInputPlain.length + 2);
    frame += `${ESC}[${Math.min(H, curRow)};${curCol}H` + ESC + '[?25h';
    out.write(frame);
  }
  monitoringLines() {
    const jam = new Date().toTimeString().slice(0, 8);
    const mode = this.o.getMode ? this.o.getMode() : '-';
    const s = this.session, l = this.lastUsage;
    const lines = [
      C.bold('MONITORING'),
      `status: ${this.status}`,
      `provider: ${this.cfg.provider || '-'}`,
      `model: ${this.cfg.model}`,
      `mode: ${mode}`,
      `cwd: ${this.cwd}`,
      `jam: ${jam}`,
      `tokens sesi: ${s.total} (p=${s.prompt} c=${s.completion})`,
      `tokens terakhir: ${l ? l.total_tokens ?? '?' : '-'}`,
      `tools jalan: ${this.toolCount}`,
      C.bold('file berubah:'),
      ...(this.filesChanged.length ? this.filesChanged.slice(-8).map(f => ' - ' + f) : [' (belum ada)']),
    ];
    return lines;
  }
  execLines() {
    const lines = [C.bold('EKSEKUSI')];
    if (!this.exec.length) lines.push(C.dim('(belum ada tool call)'));
    for (const e of this.exec.slice(-30)) {
      const icon = e.status === 'ok' ? C.green('✓') : e.status === 'err' ? C.red('✗') : e.status === 'perm' ? C.boldYellow('⚠ izin?') : '…';
      lines.push(`${C.boldYellow('⚙ ' + e.name)} ${C.dim(e.args)} ${icon}${e.status === 'run' ? ' berjalan…' : e.status === 'perm' ? '' : ' selesai'}`);
      if (e.status === 'perm' && e.summary) {
        for (const sl of String(e.summary).split('\n').slice(0, 4)) lines.push(C.boldYellow('  ⚠ ' + sl));
        lines.push(C.boldYellow('  → jawab y / n / a di input bawah'));
      } else if (e.result) lines.push(C.dim('  → ' + e.result));
    }
    return lines;
  }
  chatLines(w) {
    const lines = [C.bold('CHAT')];
    if (this.chat.length <= 1) { /* judul saja */ }
    for (const m of this.chat) {
      const label = m.role === 'user' ? C.boldCyan('kamu: ') : m.role === 'assistant' ? C.green('keya: ') : C.boldYellow('sistem: ');
      const prefix = m.role === 'user' ? 'kamu: ' : m.role === 'assistant' ? 'keya: ' : 'sistem: ';
      const wrapped = wrapText(m.text || '', w - prefix.length);
      wrapped.forEach((wl, idx) => {
        lines.push((idx === 0 ? label : ' '.repeat(prefix.length)) + wl);
      });
      if (!wrapped.length) lines.push(label);
    }
    return lines;
  }
}

module.exports = { Tui };
