'use strict';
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
const { strip, visLen, wrapStyled, assistantLabel, LABEL_W } = ui;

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
    string: role('string'),
    keyword: role('keyword'),
    number: role('number'),
  };
}

// --- Inline: **bold** *italic* ***keduanya*** ~~coret~~ `kode`
// [teks](url) ![alt](url) <https://…> dan escape \* dsb. Penanda tidak
// berpasangan tampil apa adanya. _italic_/__bold__ hanya di batas kata
// supaya snake_case (bot_profile_menu) tidak termakan.
function parseInline(s, sty) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    let m;
    // Escape: \* \_ \` \[ \] \\ \# \> \| \~ \. \- \+ \( \) \{ \} \!
    if (rest[0] === '\\' && rest.length > 1 && '\\`*_{}[]()#+-.!|~>'.includes(rest[1])) {
      out += rest[1]; i += 2; continue;
    }
    // Kode inline: run backtick pembuka = run penutup yang sama panjang.
    if (rest[0] === '`') {
      const run = rest.match(/^`+/)[0];
      const close = s.indexOf(run, i + run.length);
      if (close > i + run.length) {
        let code = s.slice(i + run.length, close);
        if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
        out += sty.accent(code.replace(/\n/g, ' '));
        i = close + run.length; continue;
      }
      out += run; i += run.length; continue;
    }
    // Gambar / tautan: [teks](url "judul") — teks digarisbawahi warna
    // aksen, URL redup dalam kurung bila beda dari teksnya. Tanpa OSC8
    // (dukungan Termux tidak pasti; teks+URL selalu terbaca).
    if ((m = rest.match(/^(!?)\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/))) {
      const label = parseInline(m[2], sty);
      out += sty.link(label);
      if (m[3] && m[3] !== strip(label)) out += sty.dim(` (${m[3]})`);
      i += m[0].length; continue;
    }
    // Autolink <https://…>
    if ((m = rest.match(/^<(https?:\/\/[^>\s]+)>/))) {
      out += sty.link(m[1]); i += m[0].length; continue;
    }
    // ***bold+italic*** lalu **bold** lalu ~~coret~~ lalu *italic*.
    // Isi tidak boleh diawali/diakhiri spasi ("2 * 3 * 4" bukan italic).
    if ((m = rest.match(/^\*\*\*(\S(?:.*?\S)?)\*\*\*/))) { out += sty.bold(sty.italic(parseInline(m[1], sty))); i += m[0].length; continue; }
    if ((m = rest.match(/^\*\*(\S(?:.*?\S)?)\*\*/))) { out += sty.bold(parseInline(m[1], sty)); i += m[0].length; continue; }
    if ((m = rest.match(/^~~(\S(?:.*?\S)?)~~/))) { out += sty.strike(parseInline(m[1], sty)); i += m[0].length; continue; }
    if ((m = rest.match(/^\*(\S(?:[^*]*?\S)?)\*/))) { out += sty.italic(parseInline(m[1], sty)); i += m[0].length; continue; }
    // __bold__ / _italic_: wajib batas kata di kedua sisi.
    if (rest[0] === '_' && (i === 0 || !/[\w]/.test(s[i - 1]))) {
      if ((m = rest.match(/^__(\S(?:.*?\S)?)__(?![\w])/))) { out += sty.bold(parseInline(m[1], sty)); i += m[0].length; continue; }
      if ((m = rest.match(/^_(\S(?:[^_]*?\S)?)_(?![\w])/))) { out += sty.italic(parseInline(m[1], sty)); i += m[0].length; continue; }
    }
    out += s[i]; i++;
  }
  return out;
}
function renderInline(text, opts = {}) {
  return parseInline(String(text ?? ''), makeSty(opts.color));
}

// Highlight kode satu baris (regex sama seperti highlightCode lama di
// lib/ui.js, tapi gaya mengikuti sty renderer ini — termasuk color paksa).
const CODE_RE = /(\/\/.*$|#.*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(const|let|var|function|return|if|else|for|while|import|from|export|class|new|await|async|def|print|echo|local)\b|(\b\d+(?:\.\d+)?\b)/g;
function highlight(line, sty) {
  if (!sty.on) return line;
  let out = '', last = 0, m;
  CODE_RE.lastIndex = 0;
  while ((m = CODE_RE.exec(line))) {
    out += line.slice(last, m.index);
    if (m[1]) out += sty.dim(m[0]);
    else if (m[2]) out += sty.string(m[0]);
    else if (m[3]) out += sty.keyword(m[0]);
    else if (m[4]) out += sty.number(m[0]);
    last = m.index + m[0].length;
  }
  return out + line.slice(last);
}

// Potong string ber-ANSI ke lebar visual maks (char terakhir '…' bila
// terpotong, ANSI ditutup rapi).
function clipStyled(s, w) {
  s = String(s);
  if (w <= 0) return '';
  if (visLen(s) <= w) return s;
  let out = '', vis = 0, i = 0, hasAnsi = false;
  while (i < s.length && vis < w - 1) {
    if (s[i] === '\x1b') {
      const m = s.slice(i).match(/^\x1b\[[0-9;]*m/);
      if (m) { out += m[0]; hasAnsi = true; i += m[0].length; continue; }
      i++; continue;
    }
    const ch = String.fromCodePoint(s.codePointAt(i));
    out += ch; vis++; i += ch.length;
  }
  return out + '…' + (hasAnsi ? '\x1b[0m' : '');
}

// Wrap keras per karakter visual (spasi internal dipertahankan — untuk
// baris kode, yang indent/spasi gandanya bermakna). ANSI sadar: kode
// yang aktif di titik potong ditutup di akhir baris dan dibuka lagi di
// baris berikutnya supaya warna tidak bocor/hilang.
function hardWrapStyled(s, width) {
  s = String(s);
  if (width < 4 || visLen(s) <= width) return [s];
  const items = ui.ansiChars(s);
  const lines = [];
  let cur = [], active = '';
  const flush = () => {
    let out = '';
    for (const it of cur) { out += it.codes + it.ch; if (it.codes) active = /\x1b\[0m$/.test(it.codes) ? '' : it.codes; }
    if (active) out += '\x1b[0m';
    lines.push(out);
    cur = active ? [{ ch: '', codes: active }] : [];
    active = '';
  };
  let len = 0;
  for (const it of items) {
    if (it.ch && len >= width) { flush(); len = 0; }
    cur.push(it);
    if (it.ch) len++;
  }
  if (cur.some(it => it.ch)) flush();
  return lines.length ? lines : [''];
}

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
function renderTable(header, aligns, rows, width, sty) {
  const n = header.length;
  const norm = (cells) => {
    const c = cells.slice(0, n);
    while (c.length < n) c.push('');
    return c.map(x => parseInline(x, sty));
  };
  const head = norm(header);
  const body = rows.map(norm);
  const colW = head.map((h, i) => Math.max(3, visLen(h), ...body.map(r => visLen(r[i]))));
  const total = () => colW.reduce((a, b) => a + b, 0) + 3 * (n - 1);
  while (total() > width) {
    const max = Math.max(...colW);
    if (max <= 6) break;
    colW[colW.indexOf(max)]--;
  }
  if (total() > width) {
    // Mode tumpuk: satu blok per baris data.
    const out = [];
    body.forEach((r, ri) => {
      if (ri > 0) out.push('');
      r.forEach((cell, ci) => {
        const label = sty.bold(strip(head[ci]) || `kolom ${ci + 1}`) + ': ';
        const avail = Math.max(8, width - visLen(label));
        const wrapped = wrapStyled(cell, avail);
        wrapped.forEach((w, wi) => out.push((wi === 0 ? label : ' '.repeat(visLen(label))) + w));
      });
    });
    if (!body.length) out.push(head.map(h => strip(h)).join(' · '));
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
    this.buf = '';
    this.inFence = false;
    this.fenceLang = '';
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
    this.buf += String(chunk);
    const lines = [];
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      lines.push(...this._line(this.buf.slice(0, idx)));
      this.buf = this.buf.slice(idx + 1);
    }
    return this._emit(lines, false);
  }
  flush() {
    const lines = [];
    if (this.buf) { lines.push(...this._line(this.buf)); this.buf = ''; }
    lines.push(...this._flushTable());
    if (this.inFence) { this.inFence = false; lines.push(this._fenceBottom()); }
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
    const label = '┌─ ' + (lang || 'code') + ' ';
    const fill = Math.max(0, this.width() - visLen(label));
    return this.sty.dim(label + '─'.repeat(fill));
  }
  _fenceBottom() {
    return this.sty.dim('└' + '─'.repeat(Math.max(0, this.width() - 1)));
  }
  _codeLines(line) {
    const avail = Math.max(8, this.width() - 2);
    return hardWrapStyled(highlight(line, this.sty), avail)
      .map(l => this.sty.dim('│') + ' ' + l);
  }
  _flushTable() {
    if (this.pendingHeader) {
      const { raw } = this.pendingHeader;
      this.pendingHeader = null;
      return this._content(this._wrap(parseInline(raw.trim(), this.sty)));
    }
    if (!this.table) return [];
    const { header, aligns, rows } = this.table;
    this.table = null;
    return this._content(renderTable(header, aligns, rows, this.width(), this.sty));
  }
  _line(rawLine) {
    const line = String(rawLine).replace(/\t/g, '  ').replace(/\r$/, '');
    if (this.inFence) {
      if (/^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) { this.inFence = false; return this._content([this._fenceBottom()]); }
      return this._content(this._codeLines(line));
    }
    if (this.table) {
      if (line.trim() && isTableRow(line)) { this.table.rows.push(splitRow(line)); return []; }
      return [...this._flushTable(), ...this._line(line)];
    }
    if (this.pendingHeader) {
      const sep = parseSeparator(line);
      if (sep && sep.length === this.pendingHeader.cells.length) {
        this.table = { header: this.pendingHeader.cells, aligns: sep, rows: [] };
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
      const depth = (m[1].match(/>/g) || []).length;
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
  const md = new MarkdownStream({ width: opts.width, color: opts.color, gutter: false });
  const tail = md.push(String(text ?? '') + '\n');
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
    this.buf += String(chunk);
    const lines = [];
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      lines.push(this.buf.slice(0, idx).replace(/\r$/, ''));
      this.buf = this.buf.slice(idx + 1);
    }
    return this._emit(lines, false);
  }
  flush() {
    if (!this.buf) return '';
    const l = this.buf.replace(/\r$/, '');
    this.buf = '';
    return this._emit([l], true);
  }
}

module.exports = { MarkdownStream, RawStream, renderMarkdown, renderInline, splitRow, parseSeparator, renderTable, clipStyled, hardWrapStyled, makeSty };
