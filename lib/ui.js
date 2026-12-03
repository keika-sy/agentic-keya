'use strict';
// UI terminal: ANSI manual, zero deps. Warna/spinner mati kalau NO_COLOR / non-TTY.
const enabled = !process.env.NO_COLOR && !!process.stdout.isTTY;
const wrap = (code) => (s) => enabled ? `\x1b[${code}m${s}\x1b[0m` : String(s);
const C = {
  bold: wrap(1), dim: wrap(2), red: wrap(31), green: wrap(32),
  yellow: wrap(33), cyan: wrap(36), boldCyan: wrap('1;36'), boldYellow: wrap('1;33'),
};
const strip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');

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

function banner({ version, provider, model, mode, cwd }) {
  const w = termWidth();
  const title = `Agentic Keya v${version}`;
  const lines = [
    title,
    `provider : ${provider || '-'}`,
    `model    : ${model || '-'}`,
    `mode     : ${mode}`,
    `cwd      : ${cwd}`,
  ];
  const out = box(lines, { width: w });
  if (!enabled) return out;
  // Warnai baris judul saja (panjang tampil tidak berubah, ANSI tidak dihitung strip di box krn diwarnai per-baris utuh di luar)
  return out.split('\n').map((l, i) => i === 1 ? C.boldCyan(l) : C.dim(l)).join('\n');
}

function panel(title, body) {
  const lines = [title, ...String(body).split('\n').slice(0, 8)];
  return box(lines, { color: enabled ? C.yellow : null });
}

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
class Spinner {
  constructor(text = 'menunggu provider…', out = process.stderr) {
    this.out = out; this.text = text; this.timer = null; this.i = 0;
    this.active = enabled && !!out.isTTY;
  }
  start() {
    if (!this.active || this.timer) return;
    this.timer = setInterval(() => {
      this.out.write(`\r\x1b[K${C.cyan(FRAMES[this.i++ % FRAMES.length])} ${C.dim(this.text)}`);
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

// Render markdown ringan per baris penuh; buffer potongan stream sampai newline.
class Markdown {
  constructor() { this.buf = ''; this.inFence = false; }
  renderLine(line) {
    const t = line.trimEnd();
    if (this.inFence) {
      if (/^```/.test(t.trim())) { this.inFence = false; return C.dim('  └─'); }
      return C.dim('  │ ' + t);
    }
    if (/^```/.test(t.trim())) {
      this.inFence = true;
      const lang = t.trim().slice(3).trim();
      return C.dim('  ┌─ ' + (lang || 'code'));
    }
    const h = t.match(/^(#{1,3})\s+(.*)$/);
    if (h) return C.bold(formatInline(h[2]));
    return formatInline(t);
  }
  push(chunk) {
    this.buf += chunk;
    let out = '';
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      out += this.renderLine(this.buf.slice(0, idx)) + '\n';
      this.buf = this.buf.slice(idx + 1);
    }
    return out;
  }
  flush() {
    if (!this.buf) return '';
    const r = this.renderLine(this.buf);
    this.buf = '';
    return r;
  }
}

module.exports = { C, enabled, strip, termWidth, box, banner, panel, Spinner, Markdown };
