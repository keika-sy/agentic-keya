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
class Spinner {
  constructor(text = 'menunggu provider…', out = process.stderr) {
    this.out = out; this.text = text; this.timer = null; this.i = 0; this.t0 = 0;
    this.active = animEnabled() && !!out.isTTY;
  }
  start() {
    if (!this.active || this.timer) return;
    this.t0 = Date.now();
    this.timer = setInterval(() => {
      // Fase teks: polos dulu, setelah 3 detik tampilkan penghitung detik.
      const el = (Date.now() - this.t0) / 1000;
      const label = el >= 3 ? `${this.text} ${Math.floor(el)}s` : this.text;
      this.out.write(`\r\x1b[K${C.cyan(FRAMES[this.i++ % FRAMES.length])} ${C.dim(label)}`);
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
  constructor() { this.buf = ''; this.inFence = false; this._labeled = false; }
  _gutter() {
    if (!this._labeled) { this._labeled = true; return assistantLabel(); }
    return ' '.repeat(LABEL_W);
  }
  renderLine(line) {
    const t = line.replace(/\t/g, '  ').trimEnd(); // sanitize tab (jangan lolos ke terminal)
    if (t === '' && !this.inFence) return '';
    if (this.inFence) {
      if (/^```/.test(t.trim())) { this.inFence = false; return null; }
      if (t === '') return '';
      return ' '.repeat(LABEL_W) + highlightCode(t);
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

module.exports = { C, enabled, strip, termWidth, box, banner, panel, Spinner, Markdown, shortCwd, homeTilde, userLabel, assistantLabel, LABEL_W, setTheme, getTheme, THEMES, PALETTES, promptStr, highlightCode, gradient, animEnabled, playStartup, LOGO, FRAMES };
