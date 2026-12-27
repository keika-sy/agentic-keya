'use strict';
const { str: strOrEmpty } = require('./compat');
const { sanitizeTerminalText } = require('./frontmatter');
const os = require('os');
const highlightLib = require('./highlight');
const copy = require('./copy');
const { THEME_NAMES: THEMES, THEME_LABELS, normalizeThemeName, PALETTES, GRADIENTS } = require('./themes');
const { stringWidth, clusters, clipPlain } = require('./width');
const { swarmSegment } = require('./swarm');
// UI terminal: ANSI manual, zero deps. Warna/spinner mati kalau NO_COLOR / non-TTY.
// Tema (v0.5.0): palet warna bisa diganti runtime via setTheme().
// C adalah objek stabil (di-require sekali oleh modul lain) — semua fungsinya
// membaca palet AKTIF saat dipanggil, jadi ganti tema langsung berlaku.
const enabled = !('NO_COLOR' in process.env) && process.env.TERM !== 'dumb' && !!process.stdout.isTTY;
const wrap = (code) => (s) => enabled ? `\x1b[${code}m${s}\x1b[0m` : String(s);

let themeName = 'default';
function setTheme(name) {
  const n = normalizeThemeName(name);
  if (n && PALETTES[n]) themeName = n;
  return themeName;
}
function getTheme() { return themeName; }

// --- Ikon status provider (v0.35.0) ---
// Titik + label teks selalu berpasangan (warna bukan satu-satunya
// pembawa arti; NO_COLOR/pipa tetap terbaca): ● sehat hijau,
// ● lambat kuning, ● gagal merah, ○ belum diketahui redup.
// Warna titik semantik tetap di semua tema — aksen tema tidak boleh
// menyamar jadi status. info.providerStatus = hasil
// lib/provider-status.js getStatus() (atau string state saja).
const STATUS_DOT_CODES = { ok: '38;5;82', slow: '38;5;220', down: '38;5;203', unknown: '2' };
const STATUS_LABELS = { ok: 'sehat', slow: 'lambat', down: 'gagal', unknown: 'belum diketahui' };
function statusState(info) {
  const st = info && info.providerStatus;
  const state = typeof st === 'string' ? st : (st && st.state);
  return STATUS_LABELS[state] ? state : 'unknown';
}
function providerDot(info) {
  const state = statusState(info);
  const glyph = state === 'unknown' ? '○' : '●';
  if (!enabled) return glyph;
  return `\x1b[${STATUS_DOT_CODES[state]}m${glyph}\x1b[0m`;
}
// Segmen status utuh "● sehat"; short = titik saja (judul sempit,
// keterangan penuhnya ada di status bar/dashboard//banner lebar).
function statusSegment(info, { short = false } = {}) {
  const state = statusState(info);
  if (short) return providerDot(info);
  const label = (info && info.providerStatus && info.providerStatus.label) || STATUS_LABELS[state];
  return `${providerDot(info)} ${label}`;
}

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

// Gradasi per-karakter mengikuti tema (lib/themes.js); phase menggeser
// pita warna (dipakai sapuan animasi startup).
function gradient(text, phase = 0) {
  const s = String(text);
  if (!enabled) return s;
  const stops = GRADIENTS[themeName];
  if (!stops) return C.bold(s);
  const chars = clusters(s).map(c => c.text);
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

// Banner terpusat (v0.24.6): blok logo (logo + garis gradasi) digeser
// indent yang sama untuk semua barisnya — blok utuh terpusat terhadap
// lebar kotak giliran, bukan tiap baris dipusatkan sendiri-sendiri
// sampai bentuk logo rusak. Sempit: indent menyusut, logo tidak dipotong.
const LOGO_W = Math.max(...LOGO.map(l => stringWidth(l)));
function centerPad(width, contentW) {
  return ' '.repeat(Math.max(0, Math.floor((width - contentW) / 2)));
}
function bannerLogo(width) {
  const w = Math.max(10, width || boxWidth());
  const pad = centerPad(w, LOGO_W);
  return LOGO.map(line => pad + gradient(line));
}

// Animasi startup: logo muncul baris-per-baris, tiap baris disapu gradasi
// bergerak (3 frame x 20ms per baris, total ~240ms — temuan 49:
// dulu ~640ms menahan siap-input), di posisi tengah
// (v0.24.6). Tombol apa pun = lewati (sisa baris langsung tampil statis
// di posisi yang sama; ketikan di-unshift balik agar diterima REPL
// sesudahnya). Ctrl+C = keluar bersih (raw mode direstore).
// KEYA_NO_ANIM=1 di TTY berwarna: logo statis terpusat, tanpa animasi.
// Return false bila banner tidak berlaku (pipa/NO_COLOR/dumb/< 40 kolom).
async function playStartup(out = process.stdout) {
  if ((out.columns || 60) < 40) return false;
  if (!animEnabled()) {
    if (enabled && process.env.TERM !== 'dumb' && process.env.KEYA_NO_ANIM === '1') {
      out.write(bannerLogo(boxWidth(out)).join('\n') + '\n');
      return true;
    }
    return false;
  }
  const pad = centerPad(boxWidth(out), LOGO_W);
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
      if (skipped) { out.write(pad + gradient(line) + '\n'); continue; }
      for (let ph = 0; ph < 3 && !skipped; ph++) {
        out.write('\r' + pad + gradient(line, ph));
        await sleep(20);
      }
      out.write('\r' + pad + gradient(line) + '\n');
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

// Kotak header startup (v0.24.5): satu kotak melengkung, SEMUANYA
// terpusat — kotak terhadap lebar kotak giliran, judul
// "model · provider · ● status · mode · cwd" di border atas
// terpusat (titik status provider v0.35.0; model aksen tema),
// isi petunjuk tombol terpusat di dalam, konsisten kotak selesai
// v0.24.4. Menggantikan tiga baris lama yang dobel (provider/model/
// mode tampil dua kali + baris status "sesi 0 · total 0 tok"):
//        ╭──── model-x · prov · ○ belum diketahui · mode ask · ~ ────╮
//        │ /help · Alt+Enter baris baru · Ctrl+C batal/keluar │
//        ╰────────────────────────────────────────────╯
// Sempit: cwd hilang dulu, label status menyusut jadi titik saja,
// lalu provider/model elipsis; isi petunjuk wrap jadi baris-baris
// terpusat, tidak ada info tombol yang hilang.
// Model + provider berbagi ruang judul (temuan 36): provider tidak
// dibuang utuh hanya karena model panjang — keduanya dipotong
// elipsis sebanding. Return [model, provider] atau null bila ruang
// memang tidak cukup untuk dua nama terbaca.
function shareModelProvider(model, provider, availBoth) {
  const sep = 3; // ' · '
  if (!provider || availBoth < 11) return null;
  const room = availBoth - sep;
  let providerW = Math.max(4, Math.min(visLen(provider), Math.floor(room * 0.5)));
  let modelW = room - providerW;
  if (modelW < 4) { modelW = 4; providerW = room - modelW; }
  if (providerW < 4) return null;
  return [
    visLen(model) > modelW ? clipPlain(model, modelW, { ellipsis: true }) : model,
    visLen(provider) > providerW ? clipPlain(provider, providerW, { ellipsis: true }) : provider,
  ];
}
// Combo models (v0.62.0): header menampilkan combo + strategi
// sebagai segmen provider dan model anggota yang melayani/akan
// melayani sebagai model — elipsis berbagi ruang yang sama
// menjaga muat 40 kolom.
function comboLabel(info) {
  const c = info && info.combo;
  if (!c || !c.name) return null;
  const name = sanitizeTerminalText(String(c.name)).replace(/\s+/g, ' ');
  const strategy = sanitizeTerminalText(String(c.strategy || '')).replace(/\s+/g, ' ');
  return strategy ? `combo ${name}·${strategy}` : `combo ${name}`;
}
function headerModelProvider(info, noProvider) {
  const combo = !noProvider && info.combo && info.combo.name ? info.combo : null;
  const model = noProvider ? 'belum ada provider'
    : sanitizeTerminalText(String((combo && combo.model) || info.model || '-')).replace(/\s+/g, ' ');
  const provider = noProvider ? null
    : combo ? comboLabel(info)
    : (info.provider ? sanitizeTerminalText(String(info.provider)).replace(/\s+/g, ' ') : null);
  return [model, provider];
}
function headerBox(info = {}, width) {
  const w = Math.max(10, width || boxWidth());
  const innerMax = Math.max(4, w - 4);
  const noProvider = info.providerConfigured === false;
  let [model, provider] = headerModelProvider(info, noProvider);
  let modeSeg = copy.modeShort(info.mode || '-');
  let statusSeg = noProvider ? null : statusSegment(info);
  const swarmSeg = swarmSegment(info.swarm);
  const titleMax = Math.max(4, w - 6);
  const buildTitle = (cwdSeg) => [C.boldCyan(model), provider, statusSeg, modeSeg, swarmSeg, cwdSeg].filter(Boolean).join(' · ');
  // cwd dipertahankan di judul bila muat (dipendekkan elipsis kiri
  // seperlunya); tidak muat sama sekali = cwd yang hilang duluan.
  let cwdSeg = null;
  if (info.cwd) {
    const avail = titleMax - visLen(buildTitle(null)) - 3;
    if (avail >= 6) cwdSeg = shortCwd(info.cwd, avail);
    else if (avail >= 1 && visLen(shortCwd(info.cwd)) <= avail) cwdSeg = shortCwd(info.cwd);
  }
  let title = buildTitle(cwdSeg);
  if (visLen(title) > titleMax && statusSeg) {
    statusSeg = statusSegment(info, { short: true });
    title = buildTitle(null);
  }
  if (visLen(title) > titleMax) {
    modeSeg = modeSeg.replace(/^mode /, '');
    title = buildTitle(null);
  }
  if (visLen(title) > titleMax && provider) {
    // Model + provider berbagi ruang (temuan 36), bukan provider
    // dibuang: keduanya elipsis sebanding.
    const rest = [statusSeg, modeSeg, swarmSeg].filter(Boolean).join(' · ');
    const availBoth = titleMax - (rest ? visLen(rest) + 6 : 0);
    const shared = shareModelProvider(model, provider, availBoth);
    if (shared) { [model, provider] = shared; }
    else provider = null;
    title = buildTitle(null);
  }
  if (visLen(title) > titleMax) {
    const rest = [provider, statusSeg, modeSeg, swarmSeg].filter(Boolean).join(' · ');
    const room = titleMax - visLen(rest) - 4;
    model = room >= 1 ? clipPlain(model, room + 1, { ellipsis: true }) : '…';
    title = buildTitle(null);
  }
  if (visLen(title) > titleMax) title = clipPlain(strip(title), Math.max(1, titleMax), { ellipsis: true });
  const help = '/help · Alt+Enter baris baru · Ctrl+C batal/keluar';
  const bodyLines = [];
  if (noProvider) {
    bodyLines.push(...wrapStyled(copy.NO_PROVIDER_TEXT, innerMax));
    bodyLines.push(...wrapStyled(copy.PROVIDER_MODEL_GLOSS, innerMax));
  } else if (copy.MODE_GLOSS[info.mode]) {
    bodyLines.push(...wrapStyled(`${copy.MODE_GLOSS[info.mode] || ''} · /plan /build /yolo ganti mode`, innerMax));
  }
  bodyLines.push(...wrapStyled(help, innerMax));
  if (info.resumed > 0) bodyLines.push(...wrapStyled(`sesi dimuat: ${info.resumed} pesan`, innerMax));
  const bodyW = Math.max(...bodyLines.map(l => visLen(l)));
  const boxW = Math.min(w, Math.max(bodyW + 4, visLen(title) + 6));
  const pad = ' '.repeat(Math.floor((w - boxW) / 2));
  const dashTotal = boxW - 4 - visLen(title);
  const dashL = Math.floor(dashTotal / 2);
  const dashR = dashTotal - dashL;
  const top = pad + C.dim('╭' + '─'.repeat(dashL) + ' ') + title + C.dim(' ' + '─'.repeat(dashR) + '╮');
  const inner = boxW - 4;
  const mids = bodyLines.map(l => {
    const leftPad = Math.floor((inner - visLen(l)) / 2);
    const rightPad = inner - visLen(l) - leftPad;
    return pad + C.dim('│') + ' '.repeat(1 + leftPad) + C.dim(l) + ' '.repeat(rightPad + 1) + C.dim('│');
  });
  const bottom = pad + C.dim('╰' + '─'.repeat(boxW - 2) + '╯');
  return [top, ...mids, bottom].join('\n');
}

// Header ringkas sesudah banner (v0.35.0): banner besar hanya di
// awal sesi (atau /banner); header berikutnya — sesudah ganti
// provider/model/mode/tema, /clear, resize — cukup SATU baris tipis
// terpusat "model · provider · ● status · mode", model aksen tema,
// sisanya redup. Sempit: label status menyusut jadi titik, lalu
// provider/model elipsis; tidak pernah wrap jadi dua baris.
function compactHeader(info = {}, width) {
  const w = Math.max(10, width || boxWidth());
  const noProvider = info.providerConfigured === false;
  let [model, provider] = headerModelProvider(info, noProvider);
  let modeSeg = copy.modeShort(info.mode || '-');
  let statusSeg = noProvider ? null : statusSegment(info);
  const swarmSeg = swarmSegment(info.swarm);
  const build = () => [C.boldCyan(model), provider, statusSeg, modeSeg, swarmSeg].filter(Boolean).join(C.dim(' · '));
  let line = build();
  if (visLen(line) > w && statusSeg) { statusSeg = statusSegment(info, { short: true }); line = build(); }
  if (visLen(line) > w) { modeSeg = modeSeg.replace(/^mode /, ''); line = build(); }
  if (visLen(line) > w && provider) {
    const rest = [statusSeg, modeSeg, swarmSeg].filter(Boolean).join(' · ');
    const availBoth = w - (rest ? visLen(rest) + 6 : 0);
    const shared = shareModelProvider(model, provider, availBoth);
    if (shared) { [model, provider] = shared; }
    else provider = null;
    line = build();
  }
  if (visLen(line) > w) {
    const rest = [provider, statusSeg, modeSeg, swarmSeg].filter(Boolean).join(' · ');
    const room = w - visLen(rest) - 4;
    model = room >= 1 ? clipPlain(model, room + 1, { ellipsis: true }) : '…';
    line = build();
  }
  if (visLen(line) > w) line = clipPlain(strip(line), Math.max(1, w), { ellipsis: true });
  return centerPad(w, visLen(line)) + line;
}

// Header startup: logo (dicetak playStartup, terpusat v0.24.6) +
// baris versi terpusat sejajar blok logo + kotak header melengkung
// terpusat (v0.24.5). Baris status awal sesi-0 tidak lagi dicetak —
// info sesi/total ada di kotak selesai. Pipa/non-TTY (tanpa width
// eksplisit): baris versi polos nempel kiri seperti dulu, log bersih.
function banner({ version, provider, model, mode, cwd, resumed = 0, width, providerConfigured, providerStatus, swarm, combo }) {
  // Pipa/non-TTY tanpa lebar eksplisit (temuan 35): baris polos
  // terbaca, bukan kotak 76-78 kolom yang mengasumsikan terminal
  // lebar. Lebar ikut COLUMNS bila ada, selain itu 80 untuk wrap.
  if (!width && !process.stdout.isTTY) {
    const w = Math.max(24, Math.min(cliWidth() || 80, 100));
    const noProvider = providerConfigured === false;
    const [headModel, headProvider] = headerModelProvider({ provider, model, combo }, noProvider);
    const head = noProvider
      ? 'belum ada provider'
      : [headModel, headProvider, statusSegment({ providerStatus }), copy.modeShort(mode || '-'), swarmSegment(swarm)]
        .filter(Boolean).join(' · ');
    const lines = [`Agentic Keya v${version}`, ...wrapStyled(head, w)];
    if (cwd) lines.push(...wrapStyled(shortCwd(cwd, Math.max(10, w)), w));
    if (noProvider) {
      lines.push(...wrapStyled(copy.NO_PROVIDER_TEXT, w));
      lines.push(...wrapStyled(copy.PROVIDER_MODEL_GLOSS, w));
    } else if (copy.MODE_GLOSS[mode]) {
      lines.push(...wrapStyled(`${copy.MODE_GLOSS[mode]} · /plan /build /yolo ganti mode`, w));
    }
    lines.push(...wrapStyled('/help · Alt+Enter baris baru · Ctrl+C batal/keluar', w));
    if (resumed > 0) lines.push(`sesi dimuat: ${copy.fmtInt(resumed)} pesan`);
    if (mode === 'yolo') lines.push(...wrapStyled('⚠ mode yolo (tanpa izin, shell penuh) — semua aksi langsung jalan', w));
    lines.push('');
    return lines.join('\n');
  }
  const w = Math.max(10, width || boxWidth());
  const versionText = `Agentic Keya v${version}`;
  const versionPad = (width || process.stdout.isTTY) ? centerPad(w, visLen(versionText)) : '';
  const lines = [
    versionPad + gradient('Agentic Keya') + C.bold(` v${version}`),
    headerBox({ provider, model, mode, cwd, resumed, providerConfigured, providerStatus, swarm, combo }, w),
  ];
  // Peringatan mencolok: yolo = shell penuh tanpa gate izin.
  if (mode === 'yolo') {
    const warn = '⚠ mode yolo (tanpa izin, shell penuh) — semua aksi langsung jalan';
    for (const l of wrapStyled(warn, w)) {
      const pad = ' '.repeat(Math.max(0, Math.floor((w - visLen(l)) / 2)));
      lines.push(pad + C.boldYellow(l));
    }
  }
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
      const label = el >= 3 ? `${base}${dots} ${copy.fmtInt(Math.floor(el))} dtk` : `${base}${dots}`;
      this.out.write(`\r\x1b[K${C.cyan(FRAMES[frame % FRAMES.length])} ${gradient(label, frame)}`);
    }, 120);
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

// Label giliran chat mode simpel (koreksi pengguna): user = "You ❯ ",
// assistant = "keya ❯ " (bold, warna aksen tema). Lebar label = 7 kolom;
// baris lanjutan jawaban assistant di-indent 7 spasi sejajar kolom teks.
const LABEL_W = 7;
function userLabel() { return enabled ? C.boldCyan('You ❯ ') : 'You ❯ '; }
function assistantLabel() { return enabled ? C.boldCyan('keya ❯ ') : 'keya ❯ '; }

// Highlight satu baris kode di dalam fence (v0.20.0: mesin tokenizer
// lib/highlight.js). opts: { lang, hl (highlighter stateful per blok),
// syntax, color }. Tanpa bahasa dikenal / syntax mati / warna mati =
// polos dengan indent 2 spasi seperti dulu.
function syntaxOn(opts = {}) {
  const on = opts.syntax != null ? !!opts.syntax : highlightLib.syntaxEnvEnabled();
  const color = opts.color != null ? !!opts.color : enabled;
  return on && color;
}
function highlightCode(line, opts = {}) {
  if (!syntaxOn(opts)) return '  ' + line;
  const hl = opts.hl || highlightLib.createHighlighter(opts.lang, {
    theme: opts.theme || themeName, color: true, enabled: true,
  });
  return '  ' + hl.line(line);
}

// --- Geometri fence blok kode (v0.24.1) ---
// Fence selalu inset 1 kolom dari lebar konten yang tersedia. Di dalam
// kotak giliran itu berarti border fence berhenti sebelum padding kanan
// kotak luar (tidak lagi berupa garis ─ selebar isi yang mepet border),
// dan sudut kanan atas/isi/bawah sejajar sebagai satu kotak tertutup.
function fenceWidth(width) {
  return Math.max(8, Math.floor(Number(width) || 80) - 1);
}
// Wrap keras per karakter visual (spasi internal dipertahankan — untuk
// baris kode, yang indent/spasi gandanya bermakna). ANSI sadar: kode
// yang aktif di titik potong ditutup di akhir baris dan dibuka lagi di
// baris berikutnya. restWidth < width memberi ruang hanging indent.
function hardWrapStyled(s, width, restWidth = width) {
  s = String(s);
  const firstW = Math.max(4, Math.floor(width) || 4);
  const restW = Math.max(4, Math.floor(restWidth) || firstW);
  if (visLen(s) <= firstW) return [s];
  const items = ansiChars(s);
  const lines = [];
  let cur = [], active = '', len = 0, segment = 0;
  const flush = () => {
    let out = '';
    for (const it of cur) { out += it.codes + it.ch; if (it.codes) active = /\x1b\[0m$/.test(it.codes) ? '' : it.codes; }
    if (active) out += '\x1b[0m';
    lines.push(out);
    cur = active ? [{ ch: '', w: 0, codes: active }] : [];
    active = '';
    len = 0;
    segment++;
  };
  for (const it of items) {
    const limit = segment === 0 ? firstW : restW;
    if (it.ch && len > 0 && len + (it.w || 0) > limit) flush();
    cur.push(it);
    if (it.ch) len += it.w || 0;
  }
  if (cur.some(it => it.ch)) flush();
  return lines.length ? lines : [''];
}
function fenceTop(lang, width, dim = C.dim) {
  const w = fenceWidth(width);
  let name = String(lang || 'code');
  const maxName = Math.max(1, w - 7); // ┌─ + spasi + nama + spasi + ─ + ┐
  if (visLen(name) > maxName) name = clipPlain(strip(name), Math.max(1, maxName), { ellipsis: true });
  const label = '┌─ ' + name + ' ';
  const fill = Math.max(1, w - visLen(label) - 1);
  return dim(label + '─'.repeat(fill) + '┐');
}
function fenceBottom(width, dim = C.dim) {
  const w = fenceWidth(width);
  return dim('└' + '─'.repeat(Math.max(1, w - 2)) + '┘');
}
function fenceCodeLines(rendered, width, dim = C.dim) {
  const w = fenceWidth(width);
  const firstAvail = Math.max(4, w - 4); // │ + spasi + kode + spasi + │
  const restAvail = Math.max(4, w - 6);  // lanjutan hanging indent +2
  return hardWrapStyled(rendered, firstAvail, restAvail).map((seg, i) => {
    const prefix = dim('│') + (i === 0 ? ' ' : '   ');
    const pad = Math.max(0, w - visLen(prefix) - visLen(seg) - 2);
    return prefix + seg + ' '.repeat(pad + 1) + dim('│');
  });
}

// Render markdown ringan per baris penuh; buffer potongan stream sampai newline.
// Satu instance = satu segmen jawaban assistant: baris isi pertama diawali
// label "keya ❯ ", baris lanjutan indent 7 spasi (sejajar kolom teks).
// Blok kode: fence tertutup inset 1 kolom (geometri sama dengan render
// markdown penuh, v0.24.1) relatif terhadap kolom teks.
// Baris kosong = kosong bersih, tidak menghabiskan label.
class Markdown {
  // opts.gutter=false: tanpa label "keya ❯ "/indent 7 — dipakai tampilan
  // kotak (v0.12.0), label giliran pindah ke border atas kotak.
  // opts.width: lebar konten tersedia (angka/fungsi; di kotak = inner,
  // tanpa kotak = terminal - gutter) untuk geometri fence.
  constructor(opts = {}) {
    this.buf = ''; this.inFence = false; this._labeled = false;
    this.gutter = opts.gutter !== false;
    this.widthOpt = opts.width;
    this.syntax = opts.syntax != null ? !!opts.syntax : highlightLib.syntaxEnvEnabled();
    this.fenceHl = null;
  }
  width() {
    const w = typeof this.widthOpt === 'function' ? this.widthOpt() : this.widthOpt;
    return Math.max(20, Math.floor(w) || 80);
  }
  _gutter() {
    if (!this.gutter) return '';
    if (!this._labeled) { this._labeled = true; return assistantLabel(); }
    return ' '.repeat(LABEL_W);
  }
  _gutterLines(lines) {
    return lines.map((l, i) => {
      if (!this.gutter) return l;
      return (i === 0 ? this._gutter() : ' '.repeat(LABEL_W)) + l;
    }).join('\n');
  }
  renderLine(line) {
    const t = sanitizeTerminalText(line.replace(/\t/g, '  ')).trimEnd(); // tab + ESC/OSC model dibuang (v0.30.1)
    if (t === '' && !this.inFence) return '';
    if (this.inFence) {
      if (/^```/.test(t.trim())) {
        this.inFence = false; this.fenceHl = null;
        return this._gutterLines([fenceBottom(this.width())]);
      }
      const rendered = syntaxOn({ syntax: this.syntax }) && this.fenceHl ? this.fenceHl.line(t) : t;
      return this._gutterLines(fenceCodeLines(rendered, this.width()));
    }
    if (/^```/.test(t.trim())) {
      this.inFence = true;
      const lang = t.trim().slice(3).trim().split(/\s+/)[0];
      this.fenceHl = highlightLib.createHighlighter(lang, {
        theme: themeName, color: enabled, enabled: this.syntax,
      });
      return this._gutterLines([fenceTop(lang, this.width())]);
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
    const out = [];
    if (this.buf) {
      const r = this.renderLine(this.buf);
      this.buf = '';
      if (r !== null && r !== '') out.push(r);
    }
    if (this.inFence) {
      this.inFence = false; this.fenceHl = null;
      out.push(this._gutterLines([fenceBottom(this.width())]));
    }
    return out.join('\n');
  }
}

// --- Tampilan kotak per giliran (v0.12.0) ---
// Kotak border membulat full-width (maks 100 kolom) dengan label di border
// atas. Aktif hanya di TTY berwarna, lebar >= 40, TERM bukan dumb, dan
// KEYA_NO_BOX != 1. Pipa/non-TTY/NO_COLOR/terminal sempit = tampilan lama
// persis (You ❯ / keya ❯), nol karakter kotak.
function boxEnabled(out = process.stdout, env = process.env) {
  if (!out || !out.isTTY) return false;
  if (env.KEYA_NO_BOX === '1' || 'NO_COLOR' in env || env.TERM === 'dumb') return false;
  return (out.columns || 80) >= 40;
}
// Lebar terminal yang diketahui untuk output CLI di luar kotak
// (v0.50.0, audit tahap 3 temuan 9): kolom stdout, lalu stderr
// (error tetap terbungkus saat stdout dipipa), lalu COLUMNS.
// Tidak diketahui = 0 (pipa murni: frasa tidak dipecah).
function cliWidth() {
  const cols = process.stdout.columns || process.stderr.columns ||
    Number(process.env.COLUMNS);
  return Number.isFinite(cols) && cols > 0 ? Math.floor(cols) : 0;
}
// Sanitasi teks tampilan: urutan SGR (warna kita sendiri) dipertahankan,
// escape lain (CSI non-SGR/OSC/DCS/APC/PM dari nama/deskripsi/error
// tak tepercaya) dan karakter kontrol dibuang, tab jadi 2 spasi
// supaya lebar visual bisa dihitung pasti.
function sanitizeDisplayText(s) {
  // Warna mati (pipa/NO_COLOR/TERM=dumb): SGR tak tepercaya ikut
  // dibuang — tidak ada ANSI yang bocor ke pipa (temuan 35).
  if (!enabled) {
    return String(s)
      .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/g, '')
      .replace(/\x1b[P^_][^\x1b]*(\x1b\\)?/g, '')
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
      .replace(/\t/g, '  ')
      .replace(/\x1b/g, '')
      .replace(/[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f-\x9f]/g, '')
      .replace(/[\u202A-\u202E\u2066-\u2069\u200B\u200C\u200E\u200F\uFEFF\u2060\u00AD]/g, '');
  }
  return String(s)
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)?/g, '')
    .replace(/\x1b[P^_][^\x1b]*(\x1b\\)?/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, (m) => (m.endsWith('m') ? m : ''))
    .replace(/\t/g, '  ')
    .replace(/\x1b(?!\[[0-9;]*m)/g, '') // ESC yatim (bukan SGR kita)
    .replace(/[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f-\x9f]/g, '')
    .replace(/[\u202A-\u202E\u2066-\u2069\u200B\u200C\u200E\u200F\uFEFF\u2060\u00AD]/g, '');
}
// Wrap blok teks per lebar dengan hanging indent: baris lanjutan
// menjorok mengikuti indent baris asal (+2 untuk item daftar),
// supaya SEMUA output CLI (provider/doctor/skill/error/catatan di
// luar kotak giliran) rapi di HP 40–50 kolom, bukan hanya output
// slash di dalam REPL (v0.38.0; diperluas v0.50.0 temuan 9).
// Sanitasi selalu jalan; wrap hanya bila lebar diketahui.
function wrapBlock(text, width) {
  const clean = sanitizeDisplayText(text);
  const known = width || cliWidth();
  if (!known) return clean; // pipa tanpa lebar: jangan pecah frasa
  const w = Math.max(12, Math.min(known, 120));
  const out = [];
  for (const raw of clean.split('\n')) {
    if (visLen(raw) <= w) { out.push(raw); continue; }
    const indent = (raw.match(/^ */) || [''])[0];
    const hang = indent + (/^\s*(\d+\.|[-•○◐●✓✗⚠])\s/.test(raw) ? '  ' : '');
    const wrapped = wrapStyled(raw, w);
    out.push(wrapped[0]);
    for (const extra of wrapped.slice(1)) {
      const t = extra.trim();
      for (const l of wrapStyled(hang + t, w)) out.push(l);
    }
  }
  return out.join('\n');
}
function boxWidth(out = process.stdout) {
  // COLUMNS ikut dihormati saat stdout pipa (v0.50.0 temuan 9):
  // banner/kotak tidak lagi selebar 80 di terminal HP 40 kolom.
  return Math.max(20, Math.min(100, out.columns || cliWidth() || 80));
}
// Lebar visual: ANSI dibuang, lalu lebar terminal sebenarnya
// (lib/width.js): CJK/emoji = 2, combining/ZWJ/VS = 0 ekstra,
// simbol teks UI (⚙/✓/❯/⚠) = 1. Border kotak tidak jebol oleh
// teks CJK/emoji (temuan 34).
function visLen(s) { return stringWidth(strip(s)); }

// Pecah string ber-ANSI jadi item per karakter visual: { ch, codes } —
// codes = kode SGR yang mendahului karakter itu. Kode di ekor menempel ke
// item terakhir (atau jadi item kosong bila string cuma berisi kode).
function ansiChars(s) {
  const items = [];
  const re = /\x1b\[[0-9;]*m/g;
  let last = 0, pending = '', m;
  const pushText = (t) => { for (const c of clusters(t)) { items.push({ ch: c.text, w: c.width, codes: pending }); pending = ''; } };
  while ((m = re.exec(s))) { pushText(s.slice(last, m.index)); pending += m[0]; last = m.index + m[0].length; }
  pushText(s.slice(last));
  if (pending) {
    if (items.length) items[items.length - 1].codes += pending;
    else items.push({ ch: '', w: 0, codes: pending });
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
  // Kode SGR yang menempel di spasi pemisah (mis. reset sesudah kata
  // berwarna) jangan hilang: teruskan ke karakter kata berikut,
  // kalau tidak warna bocor ke kata sesudahnya.
  let pendingCodes = '';
  for (const it of items.slice(indent)) {
    if (it.ch === ' ') {
      if (it.codes) pendingCodes += it.codes;
      if (cur.length) { words.push(cur); cur = []; }
    } else {
      if (pendingCodes) { it.codes = pendingCodes + it.codes; pendingCodes = ''; }
      cur.push(it);
    }
  }
  if (pendingCodes && cur.length) cur[cur.length - 1].codes += pendingCodes;
  if (cur.length) words.push(cur);
  if (!words.length) return [s];
  // Pemisah mandiri (· — | /) tidak menggantung di awal/akhir baris
  // hasil wrap (temuan 36): frasa "kata · kata" jadi satu unit bila
  // muat; bila unitnya kepanjangan pemisahnya dibuang (jeda baris
  // menggantikannya), bukan ditinggal yatim di tepi baris.
  const wordText = (w) => w.map(it => it.ch).join('');
  const wordW = (w) => w.reduce((n, it) => n + (it.w || 0), 0);
  const units = [];
  for (let i = 0; i < words.length; i++) {
    const t = wordText(words[i]);
    if (['·', '—', '–', '|', '/'].includes(t) && units.length && i + 1 < words.length) {
      const prev = units[units.length - 1];
      const joined = [...prev, { ch: ' ', w: 1, codes: '' }, ...words[i],
        { ch: ' ', w: 1, codes: '' }, ...words[i + 1]];
      if (wordW(joined) <= avail) { units[units.length - 1] = joined; i++; }
      // kepanjangan: pemisah dibuang, kata berikutnya jalan sendiri
      continue;
    }
    if (['·', '—', '–', '|', '/'].includes(t) && units.length) continue; // pemisah ekor
    units.push(words[i]);
  }
  const lines = [];
  const lineGroups = [];
  let lineItems = [], lineLen = 0;
  const renderItems = (items2) => {
    let out = indentStr, active = '';
    for (const it of items2) { out += it.codes + it.ch; if (it.codes) active = /\x1b\[0m$/.test(it.codes) ? '' : it.codes; }
    if (active) out += '\x1b[0m';
    return out;
  };
  const flush = () => {
    if (!lineItems.length) return;
    lines.push(renderItems(lineItems));
    lineGroups.push(lineItems);
    lineItems = []; lineLen = 0;
  };
  for (const word of units) {
    let wordStart = 0; // offset potong: tanpa slice sisa kata (kuadratik)
    // Kata raksasa: potong paksa per avail kolom — utamakan putus sesudah
    // pemisah alami (- / _ .) di paruh akhir jendela supaya token panjang
    // (perintah/path) tidak terbelah di tengah suku kata secara janggal.
    // Lebar kata dihitung SEKALI lalu dikurangi per potongan —
    // kata raksasa (100rb char) tidak dihitung ulang tiap potong.
    let wordWidth = word.reduce((n, it) => n + (it.w || 0), 0);
    while (wordWidth > avail) {
      if (lineItems.length) flush();
      // Potong pada batas cluster selebar avail kolom visual;
      // utamakan sesudah pemisah alami di paruh akhir jendela.
      let cut = 0, cutW = 0, natural = -1, naturalW = 0;
      for (let i = wordStart; i < word.length; i++) {
        const iw = word[i].w || 0;
        if (cutW + iw > avail) break;
        cutW += iw; cut = i + 1 - wordStart;
        if (cutW >= Math.floor(avail * 0.5) &&
            ('-/_'.includes(word[i].ch) || (word[i].ch === '.' && i > 0))) {
          natural = cut; naturalW = cutW;
        }
      }
      if (cut === 0) cut = 1; // satu glyph lebih lebar dari avail: tetap maju
      if (natural > 0 && wordStart + natural < word.length) { cut = natural; cutW = naturalW; }
      lineItems = word.slice(wordStart, wordStart + cut); lineLen = cutW; flush();
      wordStart += cut;
      wordWidth -= cutW;
    }
    const ww = wordWidth;
    const need = lineItems.length ? lineLen + 1 + ww : ww;
    if (need > avail && lineItems.length) flush();
    if (lineItems.length) { lineItems.push({ ch: ' ', w: 1, codes: '' }); lineLen += 1; }
    for (let i = wordStart; i < word.length; i++) lineItems.push(word[i]);
    lineLen += ww;
  }
  flush();
  // Anti-yatim (temuan 36): baris terakhir satu kata pendek padahal
  // baris sebelumnya penuh — pindahkan satu kata turun supaya
  // baris terakhir tidak sendirian (bila tetap muat + baris
  // sebelumnya masih >= 2 kata).
  if (lineGroups.length >= 2) {
    const splitWords = (items2) => {
      const out = []; let cur2 = [];
      for (const it of items2) {
        if (it.ch === ' ') { if (cur2.length) { out.push(cur2); cur2 = []; } }
        else cur2.push(it);
      }
      if (cur2.length) out.push(cur2);
      return out;
    };
    const lastWords = splitWords(lineGroups[lineGroups.length - 1]);
    const prevWords = splitWords(lineGroups[lineGroups.length - 2]);
    if (lastWords.length === 1 && prevWords.length >= 3) {
      const moved = prevWords[prevWords.length - 1];
      // Kata sesudah pemisah mandiri: pemisahnya ikut hilang dari
      // ekor baris sebelumnya, bukan menggantung (temuan 36).
      const sepBefore = ['·', '—', '–', '|', '/'].includes(wordText(prevWords[prevWords.length - 2]));
      const keepPrev = sepBefore ? prevWords.length - 2 : prevWords.length - 1;
      const joinW = (ws) => ws.reduce((n, w) => n + wordW(w), 0) + ws.length - 1;
      if (keepPrev >= 2 && joinW([moved, ...lastWords]) <= avail) {
        const prevItems = prevWords.slice(0, keepPrev)
          .flatMap((w, i) => i ? [{ ch: ' ', w: 1, codes: '' }, ...w] : w);
        const lastItems = [moved, ...lastWords]
          .flatMap((w, i) => i ? [{ ch: ' ', w: 1, codes: '' }, ...w] : w);
        lines[lines.length - 2] = renderItems(prevItems);
        lines[lines.length - 1] = renderItems(lastItems);
      }
    }
  }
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
  if (visLen(text) > maxLab) text = clipPlain(strip(text), Math.max(1, maxLab), { ellipsis: true });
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
// Ringkasan tampil tempelan besar (v0.54.0, temuan 41): kotak "You"
// dulu me-render tempelan 1 MB utuh — layar banjir dan render lambat
// di HP. Teks besar ditampilkan kepala+ekor + penanda jujur jumlah
// baris/ukuran aslinya; isi yang dikirim ke model TIDAK berubah
// (ini murni tampilan). Teks kecil tampil apa adanya persis.
const COMPACT_TEXT_MAX_CHARS = 1200;
const COMPACT_TEXT_MAX_LINES = 24;
function compactLargeText(text, { maxChars = COMPACT_TEXT_MAX_CHARS, maxLines = COMPACT_TEXT_MAX_LINES } = {}) {
  const t = strOrEmpty(text);
  const lines = t.split('\n');
  if (t.length <= maxChars && lines.length <= maxLines) return t;
  const headLines = lines.slice(0, 12);
  const tailLines = lines.slice(-4);
  let head = headLines.join('\n');
  if (head.length > 800) head = head.slice(0, 800) + '…';
  let tail = tailLines.join('\n');
  if (tail.length > 300) tail = '…' + tail.slice(-300);
  const hiddenLines = Math.max(0, lines.length - headLines.length - tailLines.length);
  const marker = `… [tempelan besar diringkas untuk tampilan: total ${copy.fmtInt(lines.length)} baris · ${copy.fmtBytes(Buffer.byteLength(t, 'utf8'))}` +
    (hiddenLines ? ` · ${copy.fmtInt(hiddenLines)} baris tengah tidak ditampilkan` : '') +
    ' — isi lengkap tetap terkirim ke model] …';
  return [head, marker, tail].filter(Boolean).join('\n');
}
// Kotak statis utuh dari teks multi-baris (pesan user, output slash,
// pertanyaan izin, riwayat /resume).
function renderBox(label, text, width, opts = {}) {
  const out = [boxTop(label, width, opts)];
  for (const l of strOrEmpty(text).split('\n')) out.push(...boxContentLines(l, width, opts));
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
// Diff berwarna (v0.21.1, vonis HP pengguna): yang berwarna HANYA simbol
// awalan − (merah terang tebal) / + (hijau terang tebal). Tanpa latar
// baris penuh — latar hijau/merah selebar kotak terlalu jenuh dan
// menyisakan bercak hitam di indent/wrap. Isi kode syntax highlighting
// normal di atas latar terminal biasa; syntax mati = kode polos, simbol
// tetap berwarna. Baris konteks redup tanpa warna simbol. Tema mono:
// simbol tebal saja. Warna mati (NO_COLOR / TERM=dumb / pipa, atau
// opts.color=false) = teks polos persis lama ('- '/'+ '/'  ').
// Bahasa dari opts.lang (nama/alias) atau opts.path (ekstensi file).
// State tokenizer berjalan urut mengikuti baris diff apa adanya
// (komentar blok lintas baris tetap masuk akal, termasuk lewat konteks).
function diffColorOn(opts = {}) {
  if (opts.color != null) return !!opts.color;
  return enabled && process.env.TERM !== 'dumb';
}
function dimText(s) { return `\x1b[2m${s}\x1b[0m`; }
function diffPainter(lines, opts = {}) {
  if (!diffColorOn(opts)) return null;
  const theme = opts.theme || themeName;
  const mono = theme === 'mono';
  const lang = opts.lang || highlightLib.langFromPath(opts.path);
  const hl = syntaxOn({ ...opts, color: true })
    ? highlightLib.createHighlighter(lang, { theme, color: true, enabled: true })
    : null;
  // Pra-highlight semua baris kode berurutan; penanda potong dilewati.
  const painted = new Map();
  lines.forEach((l, idx) => {
    if (l.startsWith('- ') || l.startsWith('+ ') || l.startsWith('  ')) {
      const kind = l[0] === '-' ? 'del' : l[0] === '+' ? 'add' : 'ctx';
      const code = l.slice(2);
      let text;
      if (kind === 'ctx') {
        if (hl) hl.line(code); // state tokenizer tetap jalan lewat konteks
        text = code; // redup diterapkan per segmen wrap oleh renderer
      } else {
        text = hl ? hl.line(code) : code;
      }
      painted.set(idx, { kind, text, dim: kind === 'ctx' });
    }
  });
  return { painted, mono };
}
function diffPrefix(kind, mono) {
  if (kind === 'ctx') return '  ';
  const mark = kind === 'del' ? '−' : '+';
  if (mono) return `\x1b[1m${mark}\x1b[0m `;
  const fg = kind === 'del' ? '1;38;5;203' : '1;38;5;82';
  return `\x1b[${fg}m${mark}\x1b[0m `;
}
function padPlain(s, width) {
  const pad = Math.max(0, width - visLen(s));
  return pad ? s + ' '.repeat(pad) : s;
}

// Pasangkan baris diff polos ('- x' / '+ x' / '  x' / '… x') jadi baris
// dua kolom selebar visual `inner`. Konteks tampil di kedua kolom;
// blok - lalu + dipasangkan seindeks, sisa diberi kolom kosong penyeimbang.
// Tiap sel wrap sendiri (lanjutan menjorok sejajar isi kode sesudah
// simbol, hanging indent) tanpa merusak kolom sebelah. Return
// baris-baris ber-ANSI selebar tepat `inner`.
function diffSideLines(lines, inner, opts = {}) {
  const sep = ' │ ';
  const colW = Math.max(10, Math.floor((inner - sep.length) / 2));
  const painter = diffPainter(lines, opts);
  const cell = (entry, width = colW) => {
    if (!entry) return [' '.repeat(width)];
    const { prefix, text, dim } = entry;
    const wrapped = wrapStyled(text, Math.max(4, width - 2));
    return wrapped.map((w, i) => padPlain((i === 0 ? prefix : '  ') + (dim ? dimText(w) : w), width));
  };
  const entryFor = (idx) => {
    if (idx == null) return null;
    if (painter) {
      const p = painter.painted.get(idx);
      return { prefix: diffPrefix(p.kind, painter.mono), text: p.text, dim: p.dim };
    }
    // Polos (tanpa warna): glyph lama dipertahankan persis.
    const pfx = lines[idx].slice(0, 2);
    return { prefix: pfx === '- ' ? '− ' : pfx, text: lines[idx].slice(2) };
  };
  const emit = (out, left, right) => {
    const rightW = inner - sep.length - colW; // sisa ganjil ke kolom kanan
    const L = cell(left);
    const R = cell(right, rightW);
    const n = Math.max(L.length, R.length);
    for (let i = 0; i < n; i++) out.push((L[i] || ' '.repeat(colW)) + (painter ? dimText(sep) : sep) + (R[i] || ' '.repeat(rightW)));
  };
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.startsWith('- ') || l.startsWith('+ ')) {
      const dels = [], adds = [];
      while (i < lines.length && lines[i].startsWith('- ')) dels.push(i++);
      while (i < lines.length && lines[i].startsWith('+ ')) adds.push(i++);
      const n = Math.max(dels.length, adds.length);
      for (let k = 0; k < n; k++) {
        emit(out,
          entryFor(k < dels.length ? dels[k] : null),
          entryFor(k < adds.length ? adds[k] : null));
      }
    } else if (l.startsWith('  ')) {
      emit(out, entryFor(i), entryFor(i));
      i++;
    } else {
      // Penanda potong / peringatan: satu baris penuh redup.
      for (const w of wrapStyled(l, inner)) out.push(padPlain(painter ? dimText(w) : w, inner));
      i++;
    }
  }
  return out;
}
// Baris diff bertumpuk dengan wrap lanjutan menjorok sejajar isi kode
// sesudah simbol +/− (hanging indent, bukan rata kolom simbol).
function diffStackLines(lines, inner, opts = {}) {
  const painter = diffPainter(lines, opts);
  const out = [];
  lines.forEach((l, idx) => {
    const isDiff = l.startsWith('- ') || l.startsWith('+ ') || l.startsWith('  ');
    if (!isDiff) { out.push(...wrapStyled(l, inner).map(w => painter ? dimText(w) : w)); return; }
    const prefix = painter
      ? diffPrefix(painter.painted.get(idx).kind, painter.mono)
      : l.slice(0, 2);
    const p = painter ? painter.painted.get(idx) : null;
    const text = p ? p.text : l.slice(2);
    const wrapped = wrapStyled(text, Math.max(4, inner - 2));
    wrapped.forEach((w, i) => {
      const s = (i === 0 ? prefix : '  ') + (p && p.dim ? dimText(w) : w);
      // opts.pad=false (panel dashboard): padding panel yang mengurus sisa.
      out.push(opts.pad === false ? s : padPlain(s, inner));
    });
  });
  return out;
}

// --- Mini-diff isi baris berubah di tree (v0.21.0) ---
// Baris polos '- x' / '+ x' / penanda '… +N baris lain' -> baris tampil
// SATU baris fisik per baris berubah (tidak wrap): yang kepanjangan
// dipotong elipsis di lebar `inner` supaya border kotak utuh. Pewarnaan
// sama seperti diff izin (v0.21.1): hanya simbol −/+ berwarna, kode
// ter-highlight normal tanpa latar; syntax mati = kode polos. opts.plain
// (NO_COLOR/TERM=dumb): tanpa ANSI sama sekali, awalan −/+ tetap tampil.
// Isi file disanitize: tab -> 2 spasi, kontrol/ESC dibuang (isi file
// tidak boleh menyuntikkan ANSI ke terminal), \r dibuang.
function sanitizeCodeLine(s) {
  return String(s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '') // urutan ANSI utuh
    .replace(/\t/g, '  ').replace(/\r/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}
// Potong string ber-ANSI ke lebar visual `width`, char terakhir '…'
// (mewarisi gaya token terakhir), lalu reset.
function clipStyled(s, width) {
  const str = String(s);
  if (width < 1) return '';
  if (visLen(str) <= width) return str;
  const items = ansiChars(str);
  let out = '', vis = 0;
  for (const it of items) {
    if (vis + (it.w || 0) > width - 1) break;
    out += it.codes + it.ch; vis += it.w || 0;
  }
  return out + '…' + (str.includes('\x1b[') ? '\x1b[0m' : '');
}
function miniDiffLines(lines, inner, opts = {}) {
  const width = Math.max(4, inner);
  const clean = (lines || []).map(l => {
    const s = String(l);
    return (s.startsWith('- ') || s.startsWith('+ ')) ? s.slice(0, 2) + sanitizeCodeLine(s.slice(2)) : sanitizeCodeLine(s);
  });
  const painter = opts.plain ? null : diffPainter(clean, opts);
  return clean.map((l, idx) => {
    const isDiff = l.startsWith('- ') || l.startsWith('+ ');
    if (!isDiff) return clipStyled(painter ? dimText(l) : l, width); // penanda sisa
    if (!painter) {
      return clipStyled(l.startsWith('- ') ? '− ' + l.slice(2) : l, width);
    }
    const p = painter.painted.get(idx);
    const s = clipStyled(diffPrefix(p.kind, painter.mono) + p.text, width);
    // opts.pad=false (panel dashboard): padding panel yang mengurus sisa.
    return opts.pad === false ? s : padPlain(s, width);
  });
}

// Kotak pertanyaan izin: label "? keya bertanya", isi ringkasan tool +
// diff preview dari summarize() (termasuk peringatan terpotong R11).
// opts.open: border bawah TIDAK dicetak — baris prompt izin menyusul di
// dalam kotak yang sama, lalu ditutup permissionResultLine + boxBottom
// sesudah user menjawab (v0.13.1: prompt tidak lagi bocor keluar kotak).
// opts.termWidth/diffMode: mode diff berdampingan vs bertumpuk (v0.15.0).
function permissionBox(summary, width, opts = {}) {
  const lines = String(summary).split('\n');
  const first = lines[0].replace(/^([a-z_]+)(?=[: (])/, (m, name) =>
    copy.TOOL_HUMAN[name] ? `${copy.toolHumanName(name)} (${name})` : name)
    .replace(/^((?:[^:(]+\([^)]+\))|[^:]+): /, '$1 — ');
  const inner = Math.max(4, width - 4);
  const body = [C.boldYellow('⚠ izin: ' + first)];
  const rest = lines.slice(1);
  const looksDiff = rest.some(l => l.startsWith('- ') || l.startsWith('+ '));
  if (looksDiff) {
    // Bahasa diff dari ekstensi path di baris ringkasan write/edit
    // ("write_file — src/app.py (…)" / "edit_file — app.js").
    const pathMatch = first.match(/\((?:write_file|edit_file)\) — (\S+)/);
    const diffOpts = { ...opts, path: opts.path || (pathMatch && pathMatch[1]) };
    body.push(...(diffModeFor(width, opts) === 'side' ? diffSideLines(rest, inner, diffOpts) : diffStackLines(rest, inner, diffOpts)));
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
function permissionPrompt(width, nested, opts = {}) {
  const label = copy.permissionPromptText({ width, allowAuto: !!opts.autoCategory });
  return (nested ? C.dim('│') + ' ' : '') + C.yellow('│') + ' ' + C.boldYellow(label);
}
// Baris ringkasan jawaban izin yang menggantikan baris prompt sesudah
// dijawab: satu baris isi kotak izin selebar `width`, border utuh.
function permissionResultLine(ans, width, opts = {}) {
  const plain = copy.permissionResultText(ans, opts);
  const text = ans === 'n' ? C.red(plain) : C.green(plain);
  return boxContentLines(text, width, { borderColor: C.yellow })[0];
}
// Kotak selesai antar giliran (v0.24.4): SATU kotak melengkung,
// SEMUANYA terpusat — kotak terhadap lebar kotak giliran, judul
// "selesai · durasi · N langkah" di border atas terpusat, isi
// "model · provider · sesi N pesan · total N token" terpusat di dalam:
//        ╭──── selesai · 1,9 dtk · 1 langkah ────╮
//        │ model-x · prov · sesi 2 pesan · total 4.179 tokens │
//        ╰─────────────────────────────────────────────╯
// Lebar kotak = isi terpanjang + padding (bukan selebar terminal).
// Border redup, judul + isi polos terbaca. Sempit: total tokens
// hilang dulu; model + provider dipertahankan paling akhir.
function turnDoneBox(info = {}, width) {
  const w = Math.max(10, width || 10);
  const durText = info.durationMs != null ? copy.fmtDurationMs(info.durationMs)
    : copy.fmtSeconds(info.dur != null ? Number(String(info.dur).replace(',', '.')) : 0);
  // Rincian tunggu provider (v0.41.0) hanya bila dominan (>=5 dtk
  // dan >= separuh durasi): judul penuh bila muat, kalau sempit
  // pindah ke isi kotak supaya tidak terpotong elipsis di HP.
  const waitMs = Number(info.waitMs) || 0;
  const waitDominant = waitMs >= 5000 && info.durationMs != null &&
    waitMs >= Number(info.durationMs) / 2;
  const waitText = copy.fmtDurationMs(waitMs);
  let title = `${info.kind || 'selesai'} · ${durText} · ${copy.fmtInt(info.steps || 0)} langkah`;
  let waitSeg = null;
  if (waitDominant) {
    const full = `${info.kind || 'selesai'} · ${durText} (tunggu provider ${waitText}) · ${copy.fmtInt(info.steps || 0)} langkah`;
    if (visLen(full) <= w - 6) title = full;
    else waitSeg = `tunggu provider ${waitText}`;
  }
  let total = `total ${copy.fmtTokens(info.total || 0)}`;
  // Sisa budget sesi (v0.33.0) hanya bila budget diatur.
  let sisa = info.budgetRemaining != null ? `sisa budget ${copy.fmtTokens(info.budgetRemaining)}` : null;
  let sesi = info.messages != null ? `sesi ${copy.fmtInt(info.messages)} pesan` : null;
  let model = String(info.model || '-');
  let provider = info.provider ? String(info.provider) : null;
  const innerMax = Math.max(4, w - 4);
  const build = () => [waitSeg, model, provider, sesi, total, sisa].filter(Boolean).join(' · ');
  let body = build();
  // Sempit (temuan 43): model + provider dipertahankan paling akhir.
  // Urutan buang: total tokens, label sesi memendek, sesi, lalu
  // provider/model dielipsis seperlunya.
  if (visLen(body) > innerMax) { total = null; body = build(); }
  if (visLen(body) > innerMax && info.messages != null) { sesi = `sesi ${copy.fmtInt(info.messages)}`; body = build(); }
  if (visLen(body) > innerMax && sesi) { sesi = null; body = build(); }
  if (visLen(body) > innerMax && sisa) { sisa = null; body = build(); }
  if (visLen(body) > innerMax && waitSeg) { waitSeg = `tunggu ${waitText}`; body = build(); }
  if (visLen(body) > innerMax) {
    // Model dielipsis dulu supaya provider tetap utuh terlihat.
    const rest = provider || '';
    const room = innerMax - (rest ? visLen(rest) + 3 : 0) - 1;
    if (room >= 4) { model = clipPlain(model, room + 1, { ellipsis: true }); body = build(); }
  }
  if (visLen(body) > innerMax && provider) {
    const room = innerMax - visLen(model) - 4;
    provider = room >= 1 ? clipPlain(provider, room + 1, { ellipsis: true }) : null;
    body = build();
  }
  if (visLen(body) > innerMax) {
    const rest = provider || '';
    const room = innerMax - (rest ? visLen(rest) + 3 : 0) - 1;
    model = room >= 1 ? clipPlain(model, room + 1, { ellipsis: true }) : '…';
    body = build();
  }
  if (visLen(body) > innerMax) body = clipPlain(body, Math.max(1, innerMax), { ellipsis: true });
  if (visLen(title) > w - 6) title = clipPlain(title, Math.max(1, w - 6), { ellipsis: true });
  const boxW = Math.min(w, Math.max(visLen(body) + 4, visLen(title) + 6));
  const pad = ' '.repeat(Math.floor((w - boxW) / 2));
  const dashTotal = boxW - 4 - visLen(title);
  const dashL = Math.floor(dashTotal / 2);
  const dashR = dashTotal - dashL;
  const top = pad + C.dim('╭' + '─'.repeat(dashL) + ' ') + C.boldCyan(title) + C.dim(' ' + '─'.repeat(dashR) + '╮');
  const inner = boxW - 4;
  const leftPad = Math.floor((inner - visLen(body)) / 2);
  const rightPad = inner - visLen(body) - leftPad;
  const mid = pad + C.dim('│') + ' '.repeat(1 + leftPad) + body + ' '.repeat(rightPad + 1) + C.dim('│');
  const bottom = pad + C.dim('╰' + '─'.repeat(boxW - 2) + '╯');
  return [top, mid, bottom].join('\n');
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
function fmtId(n) { return copy.fmtInt(n); }
// Baris status sempit (temuan 43): model + provider dipertahankan
// sebelum total tokens. Urutan buang: total, sesi, goal, mode gloss;
// model/provider baru dielipsis bila tetap tidak muat.
function statusSegments(info) {
  const combo = info.providerConfigured === false ? null : comboLabel(info);
  return {
    head: `keya · ${(info.combo && info.combo.model) || info.model || '-'}`,
    provider: info.providerConfigured === false ? 'belum ada provider'
      : combo || String(info.provider || '-'),
    // Titik status provider (v0.35.0) polos di sini — pewarnaan
    // titik diurus renderer bar (teks bar harus polos untuk ukur).
    status: info.providerConfigured === false ? null
      : `${statusState(info) === 'unknown' ? '○' : '●'} ${STATUS_LABELS[statusState(info)]}`,
    mode: copy.modeShort(info.mode || '-'),
    swarm: swarmSegment(info.swarm),
    goal: info.goal ? 'goal ' + info.goal : null,
    sesi: `sesi ${copy.fmtInt(info.messages || 0)} pesan`,
    total: `total ${copy.fmtTokens(info.total || 0)}`,
    sisa: info.budgetRemaining != null ? `sisa budget ${copy.fmtTokens(info.budgetRemaining)}` : null,
  };
}
function fitStatusLine(info, width) {
  const seg = statusSegments(info);
  const w = Math.max(10, width);
  const build = (parts) => parts.filter(Boolean).join(' · ');
  // Urutan buang saat sempit: total, sesi memendek, goal, mode,
  // label status (titik tetap), sesi, sisa — model+provider+titik
  // dipertahankan paling akhir.
  const stages = [
    [seg.head, seg.provider, seg.status, seg.mode, seg.swarm, seg.goal, seg.sesi, seg.total, seg.sisa],
    [seg.head, seg.provider, seg.status, seg.mode, seg.swarm, seg.goal, seg.sesi, seg.sisa],
    [seg.head, seg.provider, seg.status, seg.mode, seg.swarm, seg.goal, `sesi ${copy.fmtInt(info.messages || 0)}`, seg.sisa],
    [seg.head, seg.provider, seg.status, seg.mode, seg.swarm, seg.sisa],
    [seg.head, seg.provider, seg.status, seg.mode, seg.swarm],
    [seg.head, seg.provider, seg.status ? seg.status.split(' ')[0] : null, seg.mode],
    [seg.head, seg.provider, seg.status ? seg.status.split(' ')[0] : null],
    [seg.head, seg.provider],
  ];
  for (const parts of stages) {
    const line = build(parts);
    if (line.length <= w) return line;
  }
  // Terakhir: model + provider/combo berbagi ruang elipsis —
  // segmen combo/provider tidak hilang utuh di 40 kolom.
  const model = String((info.combo && info.combo.model) || info.model || '-');
  const shared = shareModelProvider(model, seg.provider, w - 'keya · '.length);
  if (shared) return `keya · ${shared[0]} · ${shared[1]}`;
  const line = build(stages[stages.length - 1]);
  return line.slice(0, Math.max(1, w - 1)) + '…';
}

class StatusBar {
  constructor(out = process.stdout) {
    this.out = out;
    this.mode = 'sticky';
    this.active = false;
    this.info = { provider: '-', model: '-', mode: '-', messages: 0, total: 0, phase: null, goal: null };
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
    const { phase } = this.info;
    if (phase) {
      const left = `keya · ${this.info.model || '-'}`;
      if (left.length + 1 + phase.length <= w) {
        return { text: left + ' '.repeat(w - left.length - phase.length) + phase, leftLen: left.length };
      }
      const text = phase.length <= w ? phase : phase.slice(0, Math.max(1, w - 1)) + '…';
      return { text: text + ' '.repeat(Math.max(0, w - text.length)), leftLen: 0 };
    }
    const line = fitStatusLine(this.info, w);
    const head = `keya · ${this.info.model || '-'}`;
    return { text: line + ' '.repeat(Math.max(0, w - line.length)), leftLen: Math.min(head.length, line.length) };
  }
  _styledLine({ text, leftLen }) {
    if (!enabled) return text; // NO_COLOR: tanpa kode warna sama sekali
    const left = text.slice(0, leftLen);
    const rest = text.slice(leftLen);
    if (themeName === 'mono') return `\x1b[1m${left}\x1b[22m\x1b[2m${rest}\x1b[0m`;
    // Latar redup 236 + provider/model bold terang, sisanya abu
    // terang; titik status provider berwarna semantik di atasnya.
    const dotCode = STATUS_DOT_CODES[statusState(this.info)];
    const coloredRest = rest.replace(/[●○]/, (g) => `\x1b[${dotCode}m${g}\x1b[38;5;250m`);
    return `\x1b[48;5;236m\x1b[1m\x1b[38;5;255m${left}\x1b[22m\x1b[38;5;250m${coloredRest}\x1b[0m`;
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
// menyimpan state; print() mencetak baris status mengalir bila
// dipanggil eksplisit (sejak v0.24.5 tidak lagi dicetak sesudah header
// startup — info sesi/total ada di kotak selesai). draw() sengaja
// no-op: showPrompt() di REPL
// memanggilnya sesudah tiap prompt dan itu tidak boleh mencetak apa pun.
class LineStatus {
  constructor(out = process.stdout) {
    this.out = out;
    this.mode = 'line';
    this.active = false;
    this.info = { provider: '-', model: '-', mode: '-', messages: 0, total: 0, phase: null, goal: null };
  }
  start(info = {}) { Object.assign(this.info, info); this.active = true; return true; }
  update(patch = {}) { Object.assign(this.info, patch); }
  setPhase(phase) { this.info.phase = phase || null; }
  draw() {}
  text() {
    const { provider, model, mode, messages, total, goal } = this.info;
    // Padat supaya muat di lebar HP: semua info tetap ada.
    const w = Math.max(10, (this.out.columns || 80) - 2);
    return fitStatusLine({ provider, model, mode, messages, total, goal, budgetRemaining: this.info.budgetRemaining, providerConfigured: this.info.providerConfigured, providerStatus: this.info.providerStatus }, w);
  }
  print() { if (this.active) this.out.write('  ' + C.dim(this.text()) + '\n'); }
  stop() { this.active = false; }
}

const STARTUP_ANIM_MS = 3 * 20 * LOGO.length; // ~240ms maks
module.exports = { STARTUP_ANIM_MS, C, fitStatusLine, compactHeader, comboLabel, providerDot, statusSegment, statusState, STATUS_LABELS, THEME_LABELS, normalizeThemeName, enabled, strip, termWidth, box, banner, headerBox, panel, Spinner, Markdown, shortCwd, homeTilde, userLabel, assistantLabel, LABEL_W, setTheme, getTheme, THEMES, PALETTES, promptStr, highlightCode, syntaxOn, fenceWidth, hardWrapStyled, fenceTop, fenceBottom, fenceCodeLines, gradient, animEnabled, playStartup, bannerLogo, LOGO, FRAMES, PEN_FRAMES, StatusBar, barEnabled, fmtId, isTermuxLike, barMode, LineStatus, boxEnabled, boxWidth, visLen, wrapStyled, wrapBlock, cliWidth, sanitizeDisplayText, ansiChars, boxTop, boxBottom, boxContentLines, renderBox, compactLargeText, COMPACT_TEXT_MAX_CHARS, COMPACT_TEXT_MAX_LINES, permissionBox, permissionPrompt, permissionResultLine, turnDoneBox, diffModeFor, diffSideLines, diffStackLines, miniDiffLines, clipStyled };
