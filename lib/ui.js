'use strict';
const os = require('os');
// UI terminal: ANSI manual, zero deps. Warna/spinner mati kalau NO_COLOR / non-TTY.
// Tema (v0.5.0): palet warna bisa diganti runtime via setTheme().
// C adalah objek stabil (di-require sekali oleh modul lain) — semua fungsinya
// membaca palet AKTIF saat dipanggil, jadi ganti tema langsung berlaku.
const enabled = !process.env.NO_COLOR && !!process.stdout.isTTY;
const wrap = (code) => (s) => enabled ? `\x1b[${code}m${s}\x1b[0m` : String(s);

const THEMES = ['default', 'matrix', 'mono', 'sunset'];
// role: accent (prompt/header/inline code), warn (izin/tool), ok, error, string, keyword, number
const PALETTES = {
  default: { accent: '36', warn: '33', ok: '32', error: '31', string: '33', keyword: '1;36', number: '35' },
  matrix: { accent: '32', warn: '32', ok: '32', error: '1;32', string: '32', keyword: '1;32', number: '32' },
  mono: { accent: '', warn: '', ok: '', error: '', string: '', keyword: '1', number: '' },
  sunset: { accent: '38;5;208', warn: '38;5;214', ok: '38;5;214', error: '38;5;203', string: '38;5;220', keyword: '1;38;5;208', number: '38;5;209' },
};
let themeName = 'default';
function setTheme(name) {
  if (PALETTES[name]) themeName = name;
  return themeName;
}
function getTheme() { return themeName; }

function col(role) {
  return (s) => {
    if (!enabled) return String(s);
    const code = PALETTES[themeName][role];
    return code ? `\x1b[${code}m${s}\x1b[0m` : String(s);
  };
}
function boldCol(role) {
  return (s) => {
    if (!enabled) return String(s);
    const code = PALETTES[themeName][role];
    return `\x1b[1${code ? ';' + code : ''}m${s}\x1b[0m`;
  };
}
const C = {
  bold: wrap(1), dim: wrap(2),
  red: col('error'), green: col('ok'), yellow: col('warn'), cyan: col('accent'),
  boldCyan: boldCol('accent'), boldYellow: boldCol('warn'),
  string: col('string'), keyword: col('keyword'), number: col('number'),
};
const strip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');

// --- Animasi & gradasi (v0.7.0) ---
// Animasi HANYA jalan bila: warna aktif (enabled = TTY + bukan NO_COLOR),
// TERM bukan dumb, dan KEYA_NO_ANIM != 1. Di luar itu semua statis persis
// seperti v0.6.0 (gradasi diam pun mati bila NO_COLOR/non-TTY).
function animEnabled() {
  return enabled && process.env.TERM !== 'dumb' && process.env.KEYA_NO_ANIM !== '1';
}

// Gradasi per-karakter mengikuti tema (kode 256-warna). phase menggeser
// pita warna (dipakai sapuan animasi startup). mono = bold saja, tanpa warna.
const GRADIENTS = {
  default: [51, 45, 39, 33, 27, 63, 99, 135], // cyan -> biru -> ungu
  matrix: [154, 118, 82, 46, 40, 34, 28], // hijau muda -> hijau tua
  sunset: [226, 220, 214, 208, 202, 196], // kuning -> oranye -> merah
  mono: null,
};
function gradient(text, phase = 0) {
  const s = String(text);
  if (!enabled) return s;
  const stops = GRADIENTS[themeName];
  if (!stops) return C.bold(s);
  const chars = [...s];
  const n = chars.length;
  let out = '';
  chars.forEach((ch, i) => {
    if (ch === ' ') { out += ' '; return; }
    const pos = n <= 1 ? 0 : (i / (n - 1)) * (stops.length - 1);
    const idx = (((Math.round(pos) + phase) % stops.length) + stops.length) % stops.length;
    out += `\x1b[38;5;${stops[idx]}m${ch}`;
  });
  return out + '\x1b[0m';
}

// Logo ASCII mini "KEYA" (figlet buatan sendiri): 4 baris, lebar 15 kolom.
const LOGO = [
  '█▄▀ █▀▀ ▀▄▀ ▄▀█',
  '█▀▄ ██▄  █  █▀█',
  '▀ ▀ ▀▀▀  ▀  ▀ ▀',
  '━━━━━━━━━━━━━━━',
];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Animasi startup: logo muncul baris-per-baris, tiap baris disapu gradasi
// bergerak (5 frame x 32ms per baris, total ~650ms). Tombol apa pun =
// lewati (sisa baris langsung tampil statis; ketikan di-unshift balik agar
// diterima REPL sesudahnya). Ctrl+C = keluar bersih (raw mode direstore).
// Return false bila animasi tidak berlaku (non-anim / terminal < 40 kolom).
async function playStartup(out = process.stdout) {
  if (!animEnabled()) return false;
  if ((out.columns || 60) < 40) return false;
  const stdin = process.stdin;
  const canKey = !!(stdin.isTTY && stdin.setRawMode);
  let skipped = false, exitReq = false, buffered = null;
  const onData = (d) => {
    if (String(d).includes('\x03')) exitReq = true;
    skipped = true;
    if (!buffered) buffered = d;
  };
  if (canKey) {
    try { stdin.setRawMode(true); } catch {}
    stdin.on('data', onData);
    stdin.resume();
  }
  try {
    for (const line of LOGO) {
      if (skipped) { out.write(gradient(line) + '\n'); continue; }
      for (let ph = 0; ph < 5 && !skipped; ph++) {
        out.write('\r' + gradient(line, ph));
        await sleep(32);
      }
      out.write('\r' + gradient(line) + '\n');
    }
  } finally {
    if (canKey) {
      stdin.off('data', onData);
      try { stdin.setRawMode(false); } catch {}
      if (buffered && !exitReq) { try { stdin.unshift(buffered); } catch {} }
      try { stdin.pause(); } catch {}
    }
  }
  if (exitReq) { out.write('\n'); process.exit(130); }
  return true;
}

function promptStr() { return enabled ? userLabel() : 'You> '; }

function termWidth(cap = 80) {
  return Math.max(40, Math.min(cap, process.stdout.columns || 60));
}

function box(lines, { color = null, width = termWidth() } = {}) {
  const inner = width - 4;
  const trunc = (s) => strip(s).length > inner ? strip(s).slice(0, inner - 1) + '…' : s;
  const pad = (s) => { const t = trunc(s); return t + ' '.repeat(inner - strip(t).length); };
  const top = '╭─' + '─'.repeat(width - 3) + '╮';
  const bot = '╰─' + '─'.repeat(width - 3) + '╯';
  const body = lines.map(l => '│ ' + pad(l) + ' │');
  const all = [top, ...body, bot];
  return color ? all.map(l => color(l)).join('\n') : all.join('\n');
}

// $HOME dipendekkan jadi "~": home persis = "~", subfolder = "~/project".
function homeTilde(p) {
  const s = String(p || '');
  const home = os.homedir();
  if (!home) return s;
  if (s === home) return '~';
  if (s.startsWith(home + '/')) return '~' + s.slice(home.length);
  return s;
}

// cwd: "~" untuk home; path lain dipendekkan dari kiri: "…/home/user/project"
function shortCwd(cwd, avail = 44) {
  const s = homeTilde(cwd);
  if (s.length <= avail) return s;
  return '…' + s.slice(s.length - (avail - 1));
}

// Header startup simpel: tanpa box. Baris "sesi dimuat" hanya bila resumed > 0.
function banner({ version, provider, model, mode, cwd, resumed = 0 }) {
  const lines = [
    gradient('Agentic Keya') + C.bold(` v${version}`),
    C.dim(`${provider || '-'} · ${model || '-'} · mode=${mode} · ${shortCwd(cwd)}`),
  ];
  // Peringatan mencolok: yolo = shell penuh tanpa gate izin.
  if (mode === 'yolo') lines.push(C.boldYellow('⚠ mode=yolo — shell penuh, tanpa izin'));
  lines.push(C.dim('/help · Ctrl+C batal/keluar'));
  if (resumed > 0) lines.push(C.dim(`sesi dimuat: ${resumed} pesan`));
  lines.push('');
  return lines.join('\n');
}

function panel(title, body) {
  const lines = [title, ...String(body).split('\n').slice(0, 8)];
  return box(lines, { color: enabled ? C.yellow : null });
}

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
// Pena menulis (v0.17.0): dua glyph lebar-1 yang bergantian — aman di
// font HP (✏ bisa dirender emoji lebar-2, sengaja tidak dipakai).
const PEN_FRAMES = ['✎', '✐'];
class Spinner {
  constructor(text = 'menunggu provider…', out = process.stderr) {
    this.out = out; this.text = text; this.timer = null; this.i = 0; this.t0 = 0;
    this.active = animEnabled() && !!out.isTTY;
  }
  start() {
    if (!this.active || this.timer) return;
    this.t0 = Date.now();
    this.timer = setInterval(() => {
      // v0.17.0: label disapu gradasi bergerak + titik beranimasi;
      // penghitung detik muncul setelah 3 detik.
      const el = (Date.now() - this.t0) / 1000;
      const frame = this.i++;
      const base = this.text.replace(/…$/, '');
      const dots = '.'.repeat(1 + (frame % 3));
      const label = el >= 3 ? `${base}${dots} ${Math.floor(el)}s` : `${base}${dots}`;
      this.out.write(`\r\x1b[K${C.cyan(FRAMES[frame % FRAMES.length])} ${gradient(label, frame)}`);
    }, 80);
  }
  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; this.out.write('\r\x1b[K'); }
  }
}

function formatInline(s) {
  if (!enabled) return s;
  return s.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map(part => {
    if (part.startsWith('`') && part.endsWith('`')) return C.cyan(part);
    if (part.startsWith('**') && part.endsWith('**')) return C.bold(part.slice(2, -2));
    return part;
  }).join('');
}

// Label giliran chat mode simpel (koreksi Keika): user = "You ❯ ",
// assistant = "keya ❯ " (bold, warna aksen tema). Lebar label = 7 kolom;
// baris lanjutan jawaban assistant di-indent 7 spasi sejajar kolom teks.
const LABEL_W = 7;
function userLabel() { return enabled ? C.boldCyan('You ❯ ') : 'You ❯ '; }
function assistantLabel() { return enabled ? C.boldCyan('keya ❯ ') : 'keya ❯ '; }

const KEYWORDS = /\b(const|let|var|function|return|if|else|for|while|import|from|export|class|new|await|async|def|print|echo|local)\b/;
// Highlight ringan satu baris kode (di dalam fence): komentar dim, string
// warna "string" tema, keyword bold/aksen tema, angka warna "number" tema.
const CODE_RE = /(\/\/.*$|#.*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(const|let|var|function|return|if|else|for|while|import|from|export|class|new|await|async|def|print|echo|local)\b|(\b\d+(?:\.\d+)?\b)/g;
function highlightCode(line) {
  if (!enabled) return '  ' + line;
  let out = '', last = 0, m;
  CODE_RE.lastIndex = 0;
  while ((m = CODE_RE.exec(line))) {
    out += line.slice(last, m.index);
    if (m[1]) out += C.dim(m[0]);
    else if (m[2]) out += C.string(m[0]);
    else if (m[3]) out += C.keyword(m[0]);
    else if (m[4]) out += C.number(m[0]);
    last = m.index + m[0].length;
  }
  out += line.slice(last);
  return '  ' + out;
}

// Render markdown ringan per baris penuh; buffer potongan stream sampai newline.
// Satu instance = satu segmen jawaban assistant: baris isi pertama diawali
// label "keya ❯ ", baris lanjutan indent 7 spasi (sejajar kolom teks).
// Blok kode: tetap indent highlightCode (2 spasi) relatif terhadap kolom teks.
// Baris kosong = kosong bersih, tidak menghabiskan label.
class Markdown {
  // opts.gutter=false: tanpa label "keya ❯ "/indent 7 — dipakai tampilan
  // kotak (v0.12.0), label giliran pindah ke border atas kotak.
  constructor(opts = {}) { this.buf = ''; this.inFence = false; this._labeled = false; this.gutter = opts.gutter !== false; }
  _gutter() {
    if (!this.gutter) return '';
    if (!this._labeled) { this._labeled = true; return assistantLabel(); }
    return ' '.repeat(LABEL_W);
  }
  renderLine(line) {
    const t = line.replace(/\t/g, '  ').trimEnd(); // sanitize tab (jangan lolos ke terminal)
    if (t === '' && !this.inFence) return '';
    if (this.inFence) {
      if (/^```/.test(t.trim())) { this.inFence = false; return null; }
      if (t === '') return '';
      return (this.gutter ? ' '.repeat(LABEL_W) : '') + highlightCode(t);
    }
    if (/^```/.test(t.trim())) {
      this.inFence = true;
      const lang = t.trim().slice(3).trim();
      return this._gutter() + C.dim('  ' + (lang || 'code'));
    }
    const h = t.match(/^(#{1,3})\s+(.*)$/);
    if (h) return this._gutter() + C.bold(formatInline(h[2]));
    return this._gutter() + formatInline(t);
  }
  push(chunk) {
    this.buf += chunk;
    let out = '';
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const r = this.renderLine(this.buf.slice(0, idx));
      if (r !== null) out += r + '\n';
      this.buf = this.buf.slice(idx + 1);
    }
    return out;
  }
  flush() {
    if (!this.buf) return '';
    const r = this.renderLine(this.buf);
    this.buf = '';
    return r === null ? '' : r;
  }
}

// --- Tampilan kotak per giliran (v0.12.0) ---
// Kotak border membulat full-width (maks 100 kolom) dengan label di border
// atas. Aktif hanya di TTY berwarna, lebar >= 40, TERM bukan dumb, dan
// KEYA_NO_BOX != 1. Pipa/non-TTY/NO_COLOR/terminal sempit = tampilan lama
// persis (You ❯ / keya ❯), nol karakter kotak.
function boxEnabled(out = process.stdout, env = process.env) {
  if (!out || !out.isTTY) return false;
  if (env.KEYA_NO_BOX === '1' || env.NO_COLOR || env.TERM === 'dumb') return false;
  return (out.columns || 80) >= 40;
}
function boxWidth(out = process.stdout) {
  return Math.max(20, Math.min(100, out.columns || 80));
}
// Lebar visual: ANSI dibuang, hitung code point (⚙/✓/❯ = 1 kolom di sini,
// konsisten dengan hitungan lama di seluruh UI).
function visLen(s) { return [...strip(s)].length; }

// Pecah string ber-ANSI jadi item per karakter visual: { ch, codes } —
// codes = kode SGR yang mendahului karakter itu. Kode di ekor menempel ke
// item terakhir (atau jadi item kosong bila string cuma berisi kode).
function ansiChars(s) {
  const items = [];
  const re = /\x1b\[[0-9;]*m/g;
  let last = 0, pending = '', m;
  const pushText = (t) => { for (const ch of t) { items.push({ ch, codes: pending }); pending = ''; } };
  while ((m = re.exec(s))) { pushText(s.slice(last, m.index)); pending += m[0]; last = m.index + m[0].length; }
  pushText(s.slice(last));
  if (pending) {
    if (items.length) items[items.length - 1].codes += pending;
    else items.push({ ch: '', codes: pending });
  }
  return items;
}

// Wrap satu baris (boleh ber-ANSI) ke lebar visual `width`: sadar kata,
// kata lebih panjang dari lebar dipotong paksa, indent awal dipertahankan
// di baris lanjutan. Baris yang sudah muat dikembalikan apa adanya.
function wrapStyled(line, width) {
  const s = String(line);
  if (width < 4 || visLen(s) <= width) return [s];
  const items = ansiChars(s);
  // Indent awal (spasi polos di depan) jadi indent semua baris hasil wrap.
  let indent = 0;
  while (indent < items.length && items[indent].ch === ' ') indent++;
  const indentStr = ' '.repeat(Math.min(indent, Math.max(0, width - 8)));
  const avail = Math.max(4, width - indentStr.length);
  // Kata = rentetan non-spasi; spasi antar kata jadi satu pemisah.
  const words = [];
  let cur = [];
  for (const it of items.slice(indent)) {
    if (it.ch === ' ') { if (cur.length) { words.push(cur); cur = []; } }
    else cur.push(it);
  }
  if (cur.length) words.push(cur);
  if (!words.length) return [s];
  const lines = [];
  let lineItems = [], lineLen = 0;
  const flush = () => {
    if (!lineItems.length) return;
    let out = indentStr, active = '';
    for (const it of lineItems) { out += it.codes + it.ch; if (it.codes) active = /\x1b\[0m$/.test(it.codes) ? '' : it.codes; }
    if (active) out += '\x1b[0m';
    lines.push(out);
    lineItems = []; lineLen = 0;
  };
  for (let word of words) {
    // Kata raksasa: potong paksa per avail kolom — utamakan putus sesudah
    // pemisah alami (- / _ .) di paruh akhir jendela supaya token panjang
    // (perintah/path) tidak terbelah di tengah suku kata secara janggal.
    while (word.length > avail) {
      if (lineItems.length) flush();
      let cut = avail;
      for (let i = avail - 1; i >= Math.floor(avail * 0.5); i--) {
        if ('-/_'.includes(word[i].ch) || (word[i].ch === '.' && i > 0)) { cut = i + 1; break; }
      }
      lineItems = word.slice(0, cut); lineLen = cut; flush();
      word = word.slice(cut);
    }
    const need = lineItems.length ? lineLen + 1 + word.length : word.length;
    if (need > avail && lineItems.length) flush();
    if (lineItems.length) { lineItems.push({ ch: ' ', codes: '' }); lineLen += 1; }
    lineItems.push(...word); lineLen += word.length;
  }
  flush();
  return lines.length ? lines : [s];
}

// Border atas berlabel: ╭─ label ─────╮ (label dipotong bila kepanjangan).
// opts: { labelColor, borderColor } fungsi pewarna (default: label aksen
// bold tema, border dim).
function boxTop(label, width, opts = {}) {
  const border = opts.borderColor || C.dim;
  const lab = opts.labelColor || C.boldCyan;
  let text = String(label || '');
  const maxLab = Math.max(1, width - 6);
  if (visLen(text) > maxLab) text = [...strip(text)].slice(0, maxLab - 1).join('') + '…';
  const dashes = Math.max(0, width - 5 - visLen(text));
  return border('╭─ ') + lab(text) + border(' ' + '─'.repeat(dashes) + '╮');
}
function boxBottom(width, opts = {}) {
  const border = opts.borderColor || C.dim;
  return border('╰' + '─'.repeat(Math.max(0, width - 2)) + '╯');
}
// Satu baris isi -> baris kotak "│ isi<spasi> │" (wrap dulu bila perlu,
// hasil bisa >1 baris). Lebar visual hasil selalu tepat `width`.
function boxContentLines(line, width, opts = {}) {
  const border = opts.borderColor || C.dim;
  const inner = Math.max(4, width - 4);
  return wrapStyled(line, inner).map(part => {
    const pad = Math.max(0, inner - visLen(part));
    return border('│') + ' ' + part + ' '.repeat(pad) + ' ' + border('│');
  });
}
// Kotak statis utuh dari teks multi-baris (pesan user, output slash,
// pertanyaan izin, riwayat /resume).
function renderBox(label, text, width, opts = {}) {
  const out = [boxTop(label, width, opts)];
  for (const l of String(text ?? '').split('\n')) out.push(...boxContentLines(l, width, opts));
  out.push(boxBottom(width, opts));
  return out.join('\n');
}
// --- Diff berdampingan (v0.15.0) ---
// Mode: 'side' = dua kolom (kiri baris lama merah berawalan −, kanan baris
// baru hijau berawalan +, dipasangkan per blok perubahan, pemisah "│" di
// tengah); 'stack' = bertumpuk seperti lama tapi wrap lanjutan sejajar
// sesudah awalan. Default auto: side bila lebar terminal >= 100 kolom
// (opts.termWidth, default lebar kotak), stack di bawahnya (HP).
// Env KEYA_DIFF=side|stack memaksa; opts.diffMode meng-override (test).
function diffModeFor(width, opts = {}, env = process.env) {
  const forced = String(opts.diffMode || env.KEYA_DIFF || '').toLowerCase();
  if (forced === 'side' || forced === 'stack') return forced;
  const termW = opts.termWidth != null ? opts.termWidth : width;
  return termW >= 100 ? 'side' : 'stack';
}
// Pasangkan baris diff polos ('- x' / '+ x' / '  x' / '… x') jadi baris
// dua kolom selebar visual `inner`. Konteks tampil di kedua kolom (redup);
// blok - lalu + dipasangkan seindeks, sisa diberi kolom kosong penyeimbang.
// Tiap sel wrap sendiri (lanjutan sejajar sesudah awalan) tanpa merusak
// kolom sebelah. Return baris-baris ber-ANSI selebar tepat `inner`.
function diffSideLines(lines, inner) {
  const sep = ' │ ';
  const colW = Math.max(10, Math.floor((inner - sep.length) / 2));
  const cell = (prefix, text, color) => {
    if (text == null) return [' '.repeat(colW)];
    const wrapped = wrapStyled(text, Math.max(4, colW - 2));
    return wrapped.map((w, i) => {
      const s = (i === 0 ? prefix : '  ') + w;
      const padded = s + ' '.repeat(Math.max(0, colW - visLen(s)));
      return color ? color(padded) : padded;
    });
  };
  const emit = (out, left, right) => {
    const L = cell(left && left.p, left && left.s, left && left.c);
    const R = cell(right && right.p, right && right.s, right && right.c);
    const n = Math.max(L.length, R.length);
    for (let i = 0; i < n; i++) out.push((L[i] || ' '.repeat(colW)) + C.dim(sep) + (R[i] || ' '.repeat(colW)));
  };
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.startsWith('- ') || l.startsWith('+ ')) {
      const dels = [], adds = [];
      while (i < lines.length && lines[i].startsWith('- ')) dels.push(lines[i++].slice(2));
      while (i < lines.length && lines[i].startsWith('+ ')) adds.push(lines[i++].slice(2));
      const n = Math.max(dels.length, adds.length);
      for (let k = 0; k < n; k++) {
        emit(out,
          k < dels.length ? { p: '− ', s: dels[k], c: C.red } : null,
          k < adds.length ? { p: '+ ', s: adds[k], c: C.green } : null);
      }
    } else if (l.startsWith('  ')) {
      const s = l.slice(2);
      emit(out, { p: '  ', s, c: C.dim }, { p: '  ', s, c: C.dim });
      i++;
    } else {
      // Penanda potong / peringatan: satu baris penuh redup.
      for (const w of wrapStyled(l, inner)) out.push(C.dim(w) + ' '.repeat(Math.max(0, inner - visLen(w))));
      i++;
    }
  }
  return out;
}
// Baris diff bertumpuk dengan wrap lanjutan sejajar sesudah awalan +/−
// (dulu baris lanjutan rata tepi kiri, warna/indent berantakan di HP).
function diffStackLines(lines, inner) {
  const out = [];
  for (const l of lines) {
    const isDiff = l.startsWith('- ') || l.startsWith('+ ') || l.startsWith('  ');
    if (!isDiff) { out.push(...wrapStyled(l, inner).map(w => C.dim(w))); continue; }
    const prefix = l.slice(0, 2);
    const color = prefix === '- ' ? C.red : prefix === '+ ' ? C.green : C.dim;
    const wrapped = wrapStyled(l.slice(2), Math.max(4, inner - 2));
    wrapped.forEach((w, i) => out.push(color((i === 0 ? prefix : '  ') + w)));
  }
  return out;
}

// Kotak pertanyaan izin: label "? keya bertanya", isi ringkasan tool +
// diff preview dari summarize() (termasuk peringatan terpotong R11).
// opts.open: border bawah TIDAK dicetak — baris prompt izin menyusul di
// dalam kotak yang sama, lalu ditutup permissionResultLine + boxBottom
// sesudah user menjawab (v0.13.1: prompt tidak lagi bocor keluar kotak).
// opts.termWidth/diffMode: mode diff berdampingan vs bertumpuk (v0.15.0).
function permissionBox(summary, width, opts = {}) {
  const lines = String(summary).split('\n');
  const first = lines[0].replace(/^(\w+): /, '$1 — ');
  const inner = Math.max(4, width - 4);
  const body = [C.boldYellow('⚠ izin: ' + first)];
  const rest = lines.slice(1);
  const looksDiff = rest.some(l => l.startsWith('- ') || l.startsWith('+ '));
  if (looksDiff) {
    body.push(...(diffModeFor(width, opts) === 'side' ? diffSideLines(rest, inner) : diffStackLines(rest, inner)));
  } else {
    for (const l of rest) body.push(C.dim(l));
  }
  const out = [boxTop('? keya bertanya', width, { borderColor: C.yellow, labelColor: C.boldYellow })];
  for (const l of body) out.push(...boxContentLines(l, width, { borderColor: C.yellow }));
  if (!opts.open) out.push(boxBottom(width, { borderColor: C.yellow }));
  return out.join('\n');
}
// Baris prompt izin DI DALAM kotak izin (dipakai sebagai prompt
// rl.question): border luar (bila nested di kotak keya) + border kotak
// izin + label bersih. Terminal sempit memakai label pendek supaya
// prompt + jawaban tetap satu baris fisik.
function permissionPrompt(width, nested) {
  const label = width >= 52 ? 'Izinkan? [y] ya · [n] tidak · [a] auto › ' : 'Izinkan? [y]/[n]/[a] › ';
  return (nested ? C.dim('│') + ' ' : '') + C.yellow('│') + ' ' + C.boldYellow(label);
}
// Baris ringkasan jawaban izin yang menggantikan baris prompt sesudah
// dijawab: satu baris isi kotak izin selebar `width`, border utuh.
function permissionResultLine(ans, width) {
  const text = ans === 'a' ? C.green('✓ auto — izin berikutnya otomatis')
    : ans === 'y' ? C.green('✓ diizinkan')
    : C.red('✗ ditolak');
  return boxContentLines(text, width, { borderColor: C.yellow })[0];
}
// Garis pemisah antar giliran: ── label ── dengan label di tengah.
function turnSeparator(label, width) {
  let text = ' ' + String(label) + ' ';
  if (visLen(text) > width) text = ' ' + [...strip(label)].slice(0, Math.max(1, width - 5)).join('') + '… ';
  const total = Math.max(0, width - visLen(text));
  const left = Math.floor(total / 2);
  return C.dim('─'.repeat(left)) + C.dim(text) + C.dim('─'.repeat(total - left));
}

// --- Status bar nempel bawah layar (v0.8.0) ---
// Scroll region (DECSTBM): baris 1..(rows-1) = area scroll biasa, baris
// terakhir khusus status bar. Semua output normal hidup di area scroll;
// bar digambar ulang via save/restore cursor (DEC \x1b7 / \x1b8) tanpa
// mengganggu posisi kursor chat. Aktif hanya bila: stdout TTY, TERM bukan
// dumb, KEYA_NO_BAR != 1, dan tinggi terminal >= 6 baris. Non-TTY/pipa
// tidak pernah mengaktifkan ini (perilaku lama persis).
function barEnabled(out = process.stdout) {
  return !!out.isTTY && process.env.TERM !== 'dumb' && process.env.KEYA_NO_BAR !== '1' && (out.rows || 24) >= 6;
}

// --- Kompatibilitas Termux (v0.8.1) ---
// Di terminal keluarga Termux (termasuk fork seperti ZeroTermux), scroll
// region DECSTBM + resize dari buka-tutup keyboard mengosongkan area chat
// yang terlihat — sticky bar v0.8.0 bikin layar tampak kosong walau sesi
// hidup. Karena itu di lingkungan Termux-like sticky TIDAK PERNAH dipakai;
// gantinya "status line" biasa yang ikut mengalir (lihat LineStatus).
function isTermuxLike(env = process.env) {
  if (env.TERMUX_VERSION) return true;
  if (env.PREFIX && String(env.PREFIX).includes('com.termux')) return true;
  if (env.TERM_PROGRAM && String(env.TERM_PROGRAM).toLowerCase().includes('termux')) return true;
  return false;
}

// Mode tampilan status: 'sticky' | 'line' | 'off'.
// - KEYA_NO_BAR=1 -> 'off' (mengalahkan segalanya; footer lama tampil).
// - Non-TTY / TERM=dumb -> 'off'.
// - KEYA_BAR=sticky|line memaksa mode itu (diagnosis / preferensi manual).
// - Termux-like -> 'line'. TTY lain -> 'sticky' (butuh tinggi >= 6 baris).
function barMode(out = process.stdout, env = process.env) {
  if (env.KEYA_NO_BAR === '1') return 'off';
  if (!out.isTTY || env.TERM === 'dumb') return 'off';
  const forced = String(env.KEYA_BAR || '').toLowerCase();
  if (forced === 'sticky') return (out.rows || 24) >= 6 ? 'sticky' : 'off';
  if (forced === 'line') return 'line';
  if (isTermuxLike(env)) return 'line';
  return (out.rows || 24) >= 6 ? 'sticky' : 'off';
}
function fmtId(n) {
  if (n == null || isNaN(n)) return '?';
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

class StatusBar {
  constructor(out = process.stdout) {
    this.out = out;
    this.mode = 'sticky';
    this.active = false;
    this.info = { provider: '-', model: '-', mode: '-', messages: 0, total: 0, phase: null };
    this.onResize = null; // callback opsional (mis. refresh prompt readline)
    this._onResize = null;
  }
  get rows() { return this.out.rows || 24; }
  get cols() { return this.out.columns || 80; }
  start(info = {}) {
    if (this.active || !barEnabled(this.out)) return false;
    Object.assign(this.info, info);
    this.active = true;
    this._onResize = () => {
      if (!this.active) return;
      // Audit R10: terminal menyusut ke < 6 baris di tengah sesi membuat
      // region 1..rows-1 degenerat. Bar menonaktifkan diri dengan rapi
      // (stop() mereset region + membersihkan baris bar) dan TIDAK gambar
      // lagi — tetap nonaktif sampai keya dijalankan ulang, walau tinggi
      // terminal pulih lagi (listener SIGWINCH dilepas oleh stop()).
      if (this.rows < 6) { this.stop(); return; }
      this._setRegion();
      // Callback (refresh prompt readline) jalan SEBELUM draw terakhir:
      // refresh readline bisa memancarkan \x1b[0J yang menghapus baris bar,
      // jadi bar selalu digambar ulang paling akhir.
      if (this.onResize) { try { this.onResize(); } catch {} }
      this.draw();
    };
    process.on('SIGWINCH', this._onResize);
    this._setRegion();
    // DECSTBM meng-home kursor ke (1,1); parkir di dasar area scroll supaya
    // output berikutnya mengalir dari bawah dan tidak menimpa isi atas.
    this.out.write(`\x1b[${this.rows - 1};1H`);
    this.draw();
    return true;
  }
  _setRegion() { this.out.write(`\x1b[1;${this.rows - 1}r`); }
  update(patch = {}) { Object.assign(this.info, patch); this.draw(); }
  setPhase(phase) { this.info.phase = phase || null; this.draw(); }
  // Return { text, leftLen }: text tepat selebar terminal, leftLen = panjang
  // bagian kiri (provider · model) yang benar-benar tampil di text.
  _plainLine() {
    const w = this.cols;
    const { provider, model, mode, messages, total, phase } = this.info;
    // v0.12.0: format "keya · <model> · <fase/timer>" saat sibuk; info
    // provider/mode/sesi/token tetap tampil saat idle.
    const left = `keya · ${model}`;
    const right = phase || `${provider} · mode=${mode} · sesi ${messages} pesan · total ${fmtId(total)} tokens`;
    if (right.length >= w) return { text: right.slice(0, w), leftLen: 0 };
    if (left.length + 1 + right.length > w) {
      const avail = w - right.length - 1;
      const visLeft = avail > 1 ? left.slice(0, avail - 1) + '…' : '';
      return { text: visLeft + ' ' + right, leftLen: visLeft.length };
    }
    return { text: left + ' '.repeat(w - left.length - right.length) + right, leftLen: left.length };
  }
  _styledLine({ text, leftLen }) {
    if (!enabled) return text; // NO_COLOR: tanpa kode warna sama sekali
    const left = text.slice(0, leftLen);
    const rest = text.slice(leftLen);
    if (themeName === 'mono') return `\x1b[1m${left}\x1b[22m\x1b[2m${rest}\x1b[0m`;
    // Latar redup 236 + provider/model bold terang, sisanya abu terang.
    return `\x1b[48;5;236m\x1b[1m\x1b[38;5;255m${left}\x1b[22m\x1b[38;5;250m${rest}\x1b[0m`;
  }
  draw() {
    if (!this.active || this.rows < 6) return; // R10: jangan gambar di terminal degenerat
    this.out.write(`\x1b7\x1b[${this.rows};1H${this._styledLine(this._plainLine())}\x1b8`);
  }
  stop() {
    if (!this.active) return;
    this.active = false;
    if (this._onResize) { try { process.off('SIGWINCH', this._onResize); } catch {} this._onResize = null; }
    const r = this.rows;
    // Bersihkan baris status, reset scroll region, kursor ke baris terakhir
    // (tepat di bawah area chat) — terminal pulih, transkrip tetap.
    this.out.write(`\x1b[${r};1H\x1b[2K\x1b[r\x1b[${r};1H`);
  }
}

// --- Status line mengalir (v0.8.1, mode Termux-like) ---
// Interface sama dengan StatusBar (info/update/setPhase/draw/stop) supaya
// renderer tidak perlu tahu mode aktif — bedanya: TIDAK ADA DECSTBM, tidak
// ada parkir kursor, tidak ada gambar ulang. update()/setPhase() hanya
// menyimpan state; baris status benar-benar dicetak hanya lewat print()
// (dipanggil pemanggil sesudah header startup, dan oleh renderer di akhir
// giliran lewat usage()). draw() sengaja no-op: showPrompt() di REPL
// memanggilnya sesudah tiap prompt dan itu tidak boleh mencetak apa pun.
class LineStatus {
  constructor(out = process.stdout) {
    this.out = out;
    this.mode = 'line';
    this.active = false;
    this.info = { provider: '-', model: '-', mode: '-', messages: 0, total: 0, phase: null };
  }
  start(info = {}) { Object.assign(this.info, info); this.active = true; return true; }
  update(patch = {}) { Object.assign(this.info, patch); }
  setPhase(phase) { this.info.phase = phase || null; }
  draw() {}
  text() {
    const { provider, model, mode, messages, total } = this.info;
    // Padat supaya muat di lebar HP: semua info tetap ada.
    const s = `keya · ${model} · ${provider} · mode=${mode} · sesi ${messages} · total ${fmtId(total)} tok`;
    const w = this.out.columns || 80;
    return s.length > w ? s.slice(0, Math.max(1, w - 1)) + '…' : s;
  }
  print() { if (this.active) this.out.write(C.dim(this.text()) + '\n'); }
  stop() { this.active = false; }
}

module.exports = { C, enabled, strip, termWidth, box, banner, panel, Spinner, Markdown, shortCwd, homeTilde, userLabel, assistantLabel, LABEL_W, setTheme, getTheme, THEMES, PALETTES, promptStr, highlightCode, gradient, animEnabled, playStartup, LOGO, FRAMES, PEN_FRAMES, StatusBar, barEnabled, fmtId, isTermuxLike, barMode, LineStatus, boxEnabled, boxWidth, visLen, wrapStyled, ansiChars, boxTop, boxBottom, boxContentLines, renderBox, permissionBox, permissionPrompt, permissionResultLine, turnSeparator, diffModeFor, diffSideLines, diffStackLines };
