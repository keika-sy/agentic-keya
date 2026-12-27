'use strict';
const { str: strOrEmpty } = require('./compat');
// Render markdown penuh (v0.16.0) — parser tulis sendiri, zero deps.
// Streaming-safe: render per baris lengkap, baris parsial dibuffer antar
// chunk, state blok kode berpagar + tabel lintas chunk. Inkremental:
// tiap baris dirender sekali, tidak ada render ulang seluruh jawaban.
//
// Dipakai: mode simpel berkotak/gutter (lib/agent.js LinearRenderer),
// panel chat dashboard (lib/tui.js), riwayat /resume (bin/keya.js).
// Pipa/non-TTY TIDAK lewat sini — RawStream meneruskan markdown mentah
// apa adanya (benar untuk script/pipe ke file). KEYA_MARKDOWN=0 kembali
// ke highlight ringan lama (class Markdown di lib/ui.js).
const ui = require('./ui');
const { strip, visLen, wrapStyled, assistantLabel, LABEL_W, hardWrapStyled } = ui;
const highlightLib = require('./highlight');
const { sanitizeTerminalText } = require('./frontmatter');

// --- Gaya (tema aktif dari lib/ui.js) ---
// opts.color: true = paksa ANSI, false = tanpa warna (struktur tetap:
// bullet/pagar/tabel sejajar), undefined = ikuti ui.enabled (TTY+NO_COLOR).
function makeSty(colorOpt) {
  const on = colorOpt != null ? !!colorOpt : ui.enabled;
  const nest = (code, s) => {
    if (!on || !code) return String(s);
    // Reset di dalam (gaya bersarang) diikuti re-apply kode luar supaya
    // sisa teks sesudah gaya dalam tidak kehilangan gaya luarnya.
    return `\x1b[${code}m` + String(s).replace(/\x1b\[0m/g, `\x1b[0m\x1b[${code}m`) + '\x1b[0m';
  };
  const role = (r, bold) => (s) => {
    if (!on) return String(s);
    const base = ui.PALETTES[ui.getTheme()][r];
    return nest(bold ? '1' + (base ? ';' + base : '') : base, s);
  };
  return {
    on,
    bold: (s) => nest('1', s),
    dim: (s) => nest('2', s),
    boldDim: (s) => nest('1;2', s),
    italic: (s) => nest('3', s),
    strike: (s) => nest('9', s),
    accent: role('accent'),
    boldAccent: role('accent', true),
    link: (s) => {
      if (!on) return String(s);
      const base = ui.PALETTES[ui.getTheme()].accent;
      return nest('4' + (base ? ';' + base : ''), s);
    },
  };
}

// --- Inline: **bold** *italic* ***keduanya*** ~~coret~~ `kode`
// [teks](url) ![alt](url) <https://…> dan escape \* dsb. Penanda tidak
// berpasangan tampil apa adanya. _italic_/__bold__ hanya di batas kata
// supaya snake_case (bot_profile_menu) tidak termakan.
const INLINE_MAX_DEPTH = 12;   // rekursi bersarang dibatasi (temuan 35)
const INLINE_LINK_MAX = 600;   // jendela cari ] tautan (anti kuadratik)
const INLINE_MARK_MAX = 8000;  // jarak maks penanda buka->tutup
function parseInline(s, sty, depth = 0) {
  if (depth > INLINE_MAX_DEPTH) return s; // terlalu dalam: tampil apa adanya
  let out = '';
  let i = 0;
  const n = s.length;
  // Cari penanda tutup dalam jendela terbatas; isi tidak boleh
  // diawali/diakhiri spasi ("2 * 3 * 4" bukan italic).
  const findClose = (marker, from) => {
    const close = s.indexOf(marker, from);
    if (close < 0 || close - from > INLINE_MARK_MAX) return -1;
    const inner = s.slice(from, close);
    if (!inner || /^\s/.test(inner) || /\s$/.test(inner)) return -1;
    return close;
  };
  // Cache posisi ']' dan '>' berikutnya: baris penuh '[' tanpa
  // penutup tidak memindai ulang sampai akhir di tiap karakter.
  let nextRB = -2, nextGT = -2;
  while (i < n) {
    const ch = s[i];
    // Escape: \* \_ \` \[ \] \\ \# \> \| \~ \. \- \+ \( \) \{ \} \!
    if (ch === '\\' && i + 1 < n && '\\`*_{}[]()#+-.!|~>'.includes(s[i + 1])) {
      out += s[i + 1]; i += 2; continue;
    }
    // Kode inline: run backtick pembuka = run penutup yang sama panjang.
    if (ch === '`') {
      let run = 1;
      while (i + run < n && s[i + run] === '`') run++;
      const marker = '`'.repeat(run);
      const close = s.indexOf(marker, i + run);
      if (close > i + run && close - i <= INLINE_MARK_MAX * 4) {
        let code = s.slice(i + run, close);
        if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
        out += sty.accent(code.replace(/\n/g, ' '));
        i = close + run; continue;
      }
      out += marker; i += run; continue;
    }
    // Gambar / tautan: [teks](url "judul"). Jendela cari terbatas
    // supaya baris penuh '[' tanpa ']' tidak kuadratik.
    if (ch === '[' || (ch === '!' && s[i + 1] === '[')) {
      if (nextRB < i) nextRB = s.indexOf(']', i);
      if (nextRB < 0 || nextRB - i > INLINE_LINK_MAX) { out += ch; i++; continue; }
      const win = s.slice(i, i + INLINE_LINK_MAX);
      const m = win.match(/^(!?)\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/);
      if (m) {
        const label = parseInline(m[2], sty, depth + 1);
        out += sty.link(label);
        if (m[3] && m[3] !== strip(label)) out += sty.dim(` (${m[3]})`);
        i += m[0].length; continue;
      }
      out += ch; i++; continue;
    }
    // Autolink <https://…>
    if (ch === '<') {
      if (nextGT < i) nextGT = s.indexOf('>', i);
      if (nextGT < 0 || nextGT - i > 2100) { out += ch; i++; continue; }
      const win = s.slice(i, i + 2100);
      const m = win.match(/^<(https?:\/\/[^>\s]+)>/);
      if (m) { out += sty.link(m[1]); i += m[0].length; continue; }
      out += ch; i++; continue;
    }
    // ***bold+italic*** lalu **bold** lalu ~~coret~~ lalu *italic*.
    if (ch === '*' && s.startsWith('***', i)) {
      const close = findClose('***', i + 3);
      if (close > 0) { out += sty.bold(sty.italic(parseInline(s.slice(i + 3, close), sty, depth + 1))); i = close + 3; continue; }
    }
    if (ch === '*' && s.startsWith('**', i)) {
      const close = findClose('**', i + 2);
      if (close > 0) { out += sty.bold(parseInline(s.slice(i + 2, close), sty, depth + 1)); i = close + 2; continue; }
      out += '**'; i += 2; continue;
    }
    if (ch === '~' && s.startsWith('~~', i)) {
      const close = findClose('~~', i + 2);
      if (close > 0) { out += sty.strike(parseInline(s.slice(i + 2, close), sty, depth + 1)); i = close + 2; continue; }
      out += '~~'; i += 2; continue;
    }
    if (ch === '*') {
      const close = findClose('*', i + 1);
      if (close > 0 && !s.slice(i + 1, close).includes('*')) {
        out += sty.italic(parseInline(s.slice(i + 1, close), sty, depth + 1)); i = close + 1; continue;
      }
      out += ch; i++; continue;
    }
    // __bold__ / _italic_: wajib batas kata di kedua sisi supaya
    // snake_case tidak termakan.
    if (ch === '_' && (i === 0 || !/[\w]/.test(s[i - 1]))) {
      if (s.startsWith('__', i)) {
        const close = findClose('__', i + 2);
        if (close > 0 && !/[\w]/.test(s[close + 2] || '')) {
          out += sty.bold(parseInline(s.slice(i + 2, close), sty, depth + 1)); i = close + 2; continue;
        }
      } else {
        const close = findClose('_', i + 1);
        if (close > 0 && !s.slice(i + 1, close).includes('_') && !/[\w]/.test(s[close + 1] || '')) {
          out += sty.italic(parseInline(s.slice(i + 1, close), sty, depth + 1)); i = close + 1; continue;
        }
      }
    }
    out += ch; i++;
  }
  return out;
}
function renderInline(text, opts = {}) {
  // Jawaban model = teks pihak ketiga: escape terminal (CSI/OSC,
  // termasuk OSC52 clipboard) dibuang sebelum styling kita sendiri
  // ditambahkan (v0.30.1).
  return parseInline(sanitizeTerminalText(text), makeSty(opts.color));
}

// Highlight kode blok berpagar (v0.20.0): mesin tokenizer lib/highlight.js
// dengan state lintas baris per blok (komentar blok/template/triple yang
// membentang baris tetap benar saat streaming). Bahasa dari label fence;
// bahasa asing/tanpa label = polos. opts.syntax=false / KEYA_SYNTAX=0 =
// polos. Warna mati (sty.off) = polos persis.

// Potong string ber-ANSI ke lebar visual maks (char terakhir '…' bila
// terpotong, ANSI ditutup rapi).
function clipStyled(s, w) { return ui.clipStyled(s, w); }

// Wrap keras + geometri fence tinggal di lib/ui.js (dipakai bersama
// renderer lama markdown-off supaya border blok code konsisten).

// --- Tabel pipa ---
// Pisah baris tabel jadi sel: \| = pipa literal, pipa di dalam `kode`
// tidak memisah. Pipa pembuka/penutup opsional dibuang.
function splitRow(line) {
  let s = String(line).trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '', inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) { cells.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}
// Baris pemisah |---|---| / |:--|--:|:-:| -> array align, atau null.
function parseSeparator(line) {
  const s = String(line).trim();
  if (!s.includes('-') || !s.includes('|')) return null;
  const cells = splitRow(s);
  if (!cells.length || !cells.every(c => /^:?-{1,}:?$/.test(c))) return null;
  return cells.map(c => (c.startsWith(':') && c.endsWith(':') ? 'c' : c.endsWith(':') ? 'r' : 'l'));
}
function isTableRow(line) {
  const s = String(line).trim();
  return s.includes('|') && splitRow(s).length >= 2;
}

// Render tabel ke lebar `width`. Kolom disejajarkan; header tebal + garis
// bawah header. Terlalu lebar: kolom terbesar menyusut dulu (sel dipotong
// '…'); tetap tidak muat (kolom terlalu banyak/sempit) -> mode tumpuk
// per baris "Header: nilai" yang terbaca di 70 kolom.
const TABLE_MAX_ROWS = 200; // baris tabel dirender maks (sisanya dicatat jujur)
const TABLE_MAX_COLS = 16;  // lebih dari ini: mode tumpuk
function renderTable(header, aligns, rows, width, sty, hiddenRows = 0) {
  const n = header.length;
  const hidden = hiddenRows + Math.max(0, rows.length - TABLE_MAX_ROWS);
  rows = rows.slice(0, TABLE_MAX_ROWS);
  const norm = (cells) => {
    const c = cells.slice(0, n);
    while (c.length < n) c.push('');
    return c.map(x => parseInline(x, sty));
  };
  const head = norm(header);
  const body = rows.map(norm);
  const colW = head.map((h) => Math.max(3, visLen(h)));
  for (const r of body) for (let i = 0; i < n; i++) colW[i] = Math.max(colW[i], visLen(r[i]));
  let totalW = colW.reduce((a, b) => a + b, 0) + 3 * (n - 1);
  // Susutkan kolom terlebar secara batch (bukan satu-satu: tabel
  // lebar ekstrem tidak jadi loop kuadratik).
  while (totalW > width) {
    let max = 0;
    for (const w of colW) if (w > max) max = w;
    if (max <= 6) break;
    const excess = totalW - width;
    let shrunk = 0;
    for (let i = 0; i < n && shrunk < excess; i++) {
      if (colW[i] === max) { colW[i]--; shrunk++; }
    }
    totalW -= shrunk;
    if (!shrunk) break;
  }
  // Layar sempit 40-50 kolom (temuan 48): tabel yang selnya harus
  // dipotong elipsis kehilangan isi — mode tumpuk membungkus utuh.
  const wouldTruncate = head.some((h, i) => visLen(h) > colW[i]) ||
    body.some(r => r.some((c, i) => visLen(c) > colW[i]));
  if (totalW > width || n > TABLE_MAX_COLS || (width < 60 && wouldTruncate)) {
    // Mode tumpuk: satu blok per baris data.
    const out = [];
    body.forEach((r, ri) => {
      if (ri > 0) out.push('');
      r.forEach((cell, ci) => {
        const label = sty.bold(strip(head[ci]) || `kolom ${ci + 1}`) + ': ';
        // Label panjang di layar sempit: label baris sendiri, nilai
        // menjorok 2 — bukan nilai terjepit sisa kolom (temuan 48).
        if (visLen(label) > Math.floor(width / 2)) {
          out.push(...wrapStyled(label.trimEnd(), width));
          for (const w of wrapStyled(cell, Math.max(8, width - 2))) out.push('  ' + w);
          return;
        }
        const avail = Math.max(8, width - visLen(label));
        const wrapped = wrapStyled(cell, avail);
        wrapped.forEach((w, wi) => out.push((wi === 0 ? label : ' '.repeat(visLen(label))) + w));
      });
    });
    if (!body.length) out.push(head.map(h => strip(h)).join(' · '));
    if (hidden > 0) out.push(sty.dim(`… ${hidden} baris tabel lain dipotong (batas ${TABLE_MAX_ROWS} baris tampil) …`));
    return out;
  }
  const padCell = (cell, i) => {
    const clipped = clipStyled(cell, colW[i]);
    const pad = colW[i] - visLen(clipped);
    if (aligns[i] === 'r') return ' '.repeat(pad) + clipped;
    if (aligns[i] === 'c') { const l = Math.floor(pad / 2); return ' '.repeat(l) + clipped + ' '.repeat(pad - l); }
    return clipped + ' '.repeat(pad);
  };
  const sep = sty.dim(' │ ');
  const out = [head.map((h, i) => padCell(sty.bold(h), i)).join(sep)];
  out.push(colW.map(w => sty.dim('─'.repeat(w))).join(sty.dim('─┼─')));
  for (const r of body) out.push(r.map((c, i) => padCell(c, i)).join(sep));
  if (hidden > 0) out.push(sty.dim(`… ${hidden} baris tabel lain dipotong (batas ${TABLE_MAX_ROWS} baris tampil) …`));
  return out;
}

// --- Renderer streaming ---
// opts: { width: number|()=>number, color, gutter }
// gutter=true: baris isi pertama diawali label "keya ❯ ", lanjutan
// indent 7 (mode lama tanpa kotak); lebar wrap = width (sudah dikurangi
// gutter oleh pemanggil).
class MarkdownStream {
  constructor(opts = {}) {
    this.widthOpt = opts.width;
    this.sty = makeSty(opts.color);
    this.gutter = !!opts.gutter;
    this.syntax = opts.syntax != null ? !!opts.syntax : highlightLib.syntaxEnvEnabled();
    this.buf = '';
    this.inFence = false;
    this.fenceLang = '';
    this.fenceHl = null;
    this.pendingHeader = null; // { raw, cells } kandidat header tabel
    this.table = null;         // { header, aligns, rows }
    this.listHang = null;      // indent lanjutan item daftar terakhir
    this._labeled = false;
    this._started = false;
    this._blankRun = 0;
  }
  width() {
    const w = typeof this.widthOpt === 'function' ? this.widthOpt() : this.widthOpt;
    return Math.max(20, Math.floor(w) || 80);
  }
  push(chunk) {
    // Pecah sekali per chunk (bukan slice berulang: chunk besar
    // banyak baris tidak kuadratik).
    const parts = (this.buf + String(chunk)).split('\n');
    this.buf = parts.pop();
    const lines = [];
    for (const part of parts) lines.push(...this._line(part));
    return this._emit(lines, false);
  }
  flush() {
    const lines = [];
    if (this.buf) { lines.push(...this._line(this.buf)); this.buf = ''; }
    lines.push(...this._flushTable());
    if (this.inFence) { this.inFence = false; this.fenceHl = null; lines.push(this._fenceBottom()); }
    // Blank di ekor jawaban tidak perlu tampil.
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return this._emit(lines, true);
  }
  _emit(lines, final) {
    if (!lines.length) return '';
    const out = lines.map(l => {
      if (!this.gutter || l === '') return l;
      if (!this._labeled) { this._labeled = true; return assistantLabel() + l; }
      return ' '.repeat(LABEL_W) + l;
    });
    return out.join('\n') + (final ? '' : '\n');
  }
  _blank() {
    if (!this._started || this._blankRun >= 1) return [];
    this._blankRun++;
    return [''];
  }
  _content(lines) {
    if (lines.length) { this._started = true; this._blankRun = 0; }
    return lines;
  }
  // Wrap teks ter-inline dengan prefix baris pertama + indent gantung.
  _wrap(text, firstPrefix = '', hangPrefix = null) {
    const hang = hangPrefix != null ? hangPrefix : firstPrefix;
    const avail = Math.max(8, this.width() - visLen(hang));
    return wrapStyled(text, avail).map((l, i) => (i === 0 ? firstPrefix : hang) + l);
  }
  _fenceTop(lang) {
    return ui.fenceTop(lang, this.width(), this.sty.dim);
  }
  _fenceBottom() {
    return ui.fenceBottom(this.width(), this.sty.dim);
  }
  _codeLines(line) {
    const rendered = this.fenceHl ? this.fenceHl.line(line) : line;
    return ui.fenceCodeLines(rendered, this.width(), this.sty.dim);
  }
  _flushTable() {
    if (this.pendingHeader) {
      const { raw } = this.pendingHeader;
      this.pendingHeader = null;
      return this._content(this._wrap(parseInline(raw.trim(), this.sty)));
    }
    if (!this.table) return [];
    const { header, aligns, rows, hidden } = this.table;
    this.table = null;
    return this._content(renderTable(header, aligns, rows, this.width(), this.sty, hidden || 0));
  }
  _line(rawLine) {
    const line = sanitizeTerminalText(String(rawLine).replace(/\t/g, '  ').replace(/\r$/, '')); // ESC/OSC model tidak lolos (v0.30.1)
    if (this.inFence) {
      if (/^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) { this.inFence = false; this.fenceHl = null; return this._content([this._fenceBottom()]); }
      return this._content(this._codeLines(line));
    }
    if (this.table) {
      if (line.trim() && isTableRow(line)) {
        if (this.table.rows.length < TABLE_MAX_ROWS) this.table.rows.push(splitRow(line));
        else this.table.hidden = (this.table.hidden || 0) + 1;
        return [];
      }
      return [...this._flushTable(), ...this._line(line)];
    }
    if (this.pendingHeader) {
      const sep = parseSeparator(line);
      if (sep && sep.length === this.pendingHeader.cells.length) {
        this.table = { header: this.pendingHeader.cells, aligns: sep, rows: [], hidden: 0 };
        this.pendingHeader = null;
        return [];
      }
      const held = this._flushTable();
      return [...held, ...this._line(line)];
    }
    return this._block(line);
  }
  _block(line) {
    const t = line.trimEnd();
    if (!t.trim()) return this._blank();
    let m;
    // Blok kode berpagar.
    if ((m = t.match(/^\s{0,3}(`{3,}|~{3,})\s*([^\s`~]*)\s*$/))) {
      this.inFence = true;
      this.fenceLang = m[2] || '';
      this.fenceHl = highlightLib.createHighlighter(this.fenceLang, {
        theme: ui.getTheme(), color: this.sty.on, enabled: this.syntax,
      });
      this.listHang = null;
      return this._content([this._fenceTop(this.fenceLang)]);
    }
    // Heading ATX.
    if ((m = t.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/))) {
      this.listHang = null;
      const inner = parseInline(m[2], this.sty);
      const styled = m[1].length <= 2 ? this.sty.boldAccent(inner)
        : m[1].length === 3 ? this.sty.bold(inner)
        : this.sty.boldDim(inner);
      return this._content(this._wrap(styled));
    }
    // Garis pemisah --- / *** / ___ (sebelum daftar: "- - -" adalah hr).
    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(t)) {
      this.listHang = null;
      return this._content([this.sty.dim('─'.repeat(this.width()))]);
    }
    // Kutipan > (bersarang >> = dua garis).
    if ((m = t.match(/^\s*((?:>\s?)+)(.*)$/))) {
      this.listHang = null;
      const depth = Math.min(this.width() < 60 ? 3 : 8, (m[1].match(/>/g) || []).length); // kedalaman kutipan dibatasi, lebih ketat di layar sempit (48)
      const prefix = this.sty.dim('│ '.repeat(depth));
      return this._content(this._wrap(parseInline(m[2], this.sty), prefix, prefix));
    }
    // Daftar: bullet / nomor / checkbox, bersarang per 2 spasi indent.
    if ((m = t.match(/^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/))) {
      const level = Math.min(6, Math.floor(m[1].length / 2));
      let marker = /^\d/.test(m[2]) ? m[2].replace(/\)$/, '.') : '•';
      let rest = m[3];
      const cb = rest.match(/^\[([ xX])\]\s+(.*)$/);
      if (cb && marker === '•') { marker = cb[1].toLowerCase() === 'x' ? '☑' : '☐'; rest = cb[2]; }
      const indent = '  '.repeat(level);
      const first = indent + this.sty.accent(marker) + ' ';
      const hang = ' '.repeat(visLen(indent) + visLen(marker) + 1);
      this.listHang = hang;
      return this._content(this._wrap(parseInline(rest, this.sty), first, hang));
    }
    // Kandidat header tabel: ditahan satu baris menunggu baris pemisah.
    if (isTableRow(t)) {
      this.pendingHeader = { raw: t, cells: splitRow(t) };
      this.listHang = null;
      return [];
    }
    // Baris lanjutan item daftar (indent >= 2 sesudah item).
    if (this.listHang && /^\s{2,}\S/.test(line)) {
      return this._content(this._wrap(parseInline(t.trim(), this.sty), this.listHang, this.listHang));
    }
    this.listHang = null;
    // Paragraf biasa. HTML mentah tampil sebagai teks apa adanya.
    return this._content(this._wrap(parseInline(t.trim(), this.sty)));
  }
}

// Render teks markdown utuh -> array baris (dashboard / riwayat /resume).
function renderMarkdown(text, opts = {}) {
  const md = new MarkdownStream({ width: opts.width, color: opts.color, gutter: false, syntax: opts.syntax });
  const tail = md.push(strOrEmpty(text) + '\n');
  const flushed = md.flush();
  const out = tail + (flushed ? flushed + '\n' : '');
  const lines = out.split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

// Pipa/non-TTY: markdown mentah apa adanya (hanya bingkai label gutter
// yang dipertahankan, sama seperti perilaku pipa lama).
class RawStream {
  constructor(opts = {}) { this.gutter = !!opts.gutter; this.buf = ''; this._labeled = false; }
  _emit(lines, final) {
    if (!lines.length) return '';
    const out = lines.map(l => {
      if (!this.gutter || l === '') return l;
      if (!this._labeled) { this._labeled = true; return assistantLabel() + l; }
      return ' '.repeat(LABEL_W) + l;
    });
    return out.join('\n') + (final ? '' : '\n');
  }
  push(chunk) {
    const parts = (this.buf + String(chunk)).split('\n');
    this.buf = parts.pop();
    const lines = parts.map(part => sanitizeTerminalText(part.replace(/\r$/, '')));
    return this._emit(lines, false);
  }
  flush() {
    if (!this.buf) return '';
    const l = sanitizeTerminalText(this.buf.replace(/\r$/, ''));
    this.buf = '';
    return this._emit([l], true);
  }
}

module.exports = { MarkdownStream, RawStream, renderMarkdown, renderInline, splitRow, parseSeparator, renderTable, clipStyled, hardWrapStyled, makeSty };
