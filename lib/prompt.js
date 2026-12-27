'use strict';
// Komponen prompt interaktif zero-deps (v0.13.0): selectList (panah ↑↓/j/k),
// filterSelect (ketik untuk filter live), textInput (edit satu baris, mask
// untuk apiKey). Raw mode stdin + ANSI manual, TANPA library prompt.
//
// Satu PromptSession memiliki listener stdin + antrean tombol: tombol yang
// tiba beruntun (paste / kiriman PTY terskrip) tidak hilang di antara
// langkah wizard — sisa tombol tetap antre untuk prompt berikutnya.
// Render ulang in-place (naik + bersihkan ke bawah layar), tanpa spam
// scrollback; saat selesai prompt diciutkan jadi satu baris ringkasan.
//
// Batal: Esc -> CancelError{ctrlC:false}, Ctrl+C -> CancelError{ctrlC:true}.
// Terminal selalu dipulihkan (raw mode dikembalikan, kursor ditampilkan)
// baik saat selesai, batal, maupun error.
const ui = require('./ui');
const { StringDecoder } = require('string_decoder');
const { C } = ui;
const askLib = require('./ask');
const copy = require('./copy');
const { PasteBurst, ENTER_HOLD_MS } = require('./multiline');
const { clipPlain } = require('./width');
const { sanitizeTerminalText } = require('./frontmatter');

class CancelError extends Error {
  constructor(ctrlC) {
    super(ctrlC ? 'dibatalkan (Ctrl+C)' : 'dibatalkan (Esc)');
    this.name = 'CancelError';
    this.ctrlC = !!ctrlC;
  }
}

// Apakah wizard interaktif boleh jalan: stdin+stdout TTY, raw mode ada,
// TERM bukan dumb. NO_COLOR tetap interaktif (tanpa warna/kotak).
function interactiveEnabled(input = process.stdin, output = process.stdout, env = process.env) {
  return !!(input && input.isTTY && typeof input.setRawMode === 'function'
    && output && output.isTTY && env.TERM !== 'dumb');
}

// Potong string ber-ANSI ke lebar visual maks (tanpa wrap): karakter visual
// dihitung via ui.visLen; kode SGR dipertahankan, reset ditutup bila perlu.
// Terpotong = ditandai elipsis '…' (v0.50.0 temuan 10: dulu nama picker
// terpotong kasar tanpa tanda, seolah nama memang berakhir di situ).
function truncVis(s, width) {
  const str = String(s);
  if (width < 1) return '';
  if (ui.visLen(str) <= width) return str;
  let out = '', vis = 0;
  for (const it of ui.ansiChars(str)) {
    if (it.ch && vis + (it.w || 0) > width - 1) break;
    out += it.codes + it.ch; vis += it.w || 0;
  }
  out += '…';
  if (out.includes('\x1b[')) out += '\x1b[0m';
  return out;
}

// Bracketed paste di menu/wizard (audit fase 3b): tempelan DIBUANG utuh —
// isinya tidak boleh menjawab menu/field berikutnya (mis. paste "y\n"
// memilih sendiri, atau sisa paste sesudah field apiKey masuk ke field
// sesudahnya). Paste tanpa penanda akhir tidak menggantung selamanya:
// Ctrl+C/Esc lepas di dalamnya = keluar paste + tombol itu diteruskan,
// dan ada batas ukuran + durasi sesudah itu mode paste ditutup sendiri.
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const PASTE_MAX_CHARS = 1024 * 1024;
const PASTE_TIMEOUT_MS = 10000;

// Panjang suffix terpanjang dari s yang merupakan prefix dari marker
// (penanda paste yang terpotong di batas chunk).
function partialSuffix(s, marker) {
  const max = Math.min(s.length, marker.length - 1);
  for (let n = max; n > 0; n--) {
    if (marker.startsWith(s.slice(s.length - n))) return n;
  }
  return 0;
}
// Suffix berupa CSI belum lengkap (mis. "\x1b[31" dari ANSI di tempelan).
function partialCsiSuffix(s) {
  const m = /\x1b\[[0-9;?]*$/.exec(s);
  return m ? m[0].length : 0;
}

// Label/hint/grup adalah teks tampilan dari config/provider:
// disanitasi (escape tidak memalsukan picker), value utuh.
const normItem = (it) => (it && typeof it === 'object')
  ? {
      label: sanitizeTerminalText(String(it.label)), value: it.value !== undefined ? it.value : it.label,
      hint: it.hint ? sanitizeTerminalText(String(it.hint)) : '', active: !!it.active,
      group: it.group ? sanitizeTerminalText(String(it.group)) : '', search: it.search ? String(it.search) : '',
      summaryLabel: it.summaryLabel ? sanitizeTerminalText(String(it.summaryLabel)) : '',
    }
  : { label: sanitizeTerminalText(String(it)), value: it, hint: '', active: false, group: '', search: '', summaryLabel: '' };

// Satu baris item picker selebar `width` (v0.50.0 temuan 10):
// penanda '• aktif' jadi KOLOM TETAP di kiri (selalu terlihat,
// nama panjang tidak lagi menenggelamkannya), nama/hint yang
// tidak muat dipotong elipsis, bukan terpotong kasar.
function pickerItemLine(it, selected, width, anyActive) {
  const w = Math.max(10, width || 80);
  const cursor = selected ? C.boldCyan('❯ ') : '  ';
  const markW = ui.visLen(copy.ACTIVE_MARK) + 1;
  const markCol = !anyActive ? ''
    : it.active ? C.green(copy.ACTIVE_MARK) + ' ' : ' '.repeat(markW);
  const avail = Math.max(4, w - 2 - (anyActive ? markW : 0));
  const hint = it.hint && it.hint !== 'aktif' ? it.hint : '';
  let text;
  if (hint && ui.visLen(it.label) + 2 + ui.visLen(hint) <= avail) {
    text = it.label + '  ' + C.dim(hint);
  } else if (hint && avail >= 16) {
    const labelBudget = Math.max(6, Math.floor(avail * 0.6));
    const hintBudget = avail - labelBudget - 2;
    text = hintBudget >= 4
      ? clipPlain(it.label, labelBudget, { ellipsis: true }) + '  ' +
        C.dim(clipPlain(hint, hintBudget, { ellipsis: true }))
      : clipPlain(it.label, avail, { ellipsis: true });
  } else {
    text = clipPlain(it.label, avail, { ellipsis: true });
  }
  return cursor + markCol + (selected ? C.bold(text) : text);
}

// Baris hint picker: segmen dipilih per PRIORITAS supaya Enter/Esc
// selalu terlihat di 40–50 kolom (dulu hint utuh dipotong ekornya,
// Enter/Esc justru yang hilang). Urutan tampil kanonis sama
// seperti konstanta copy; lebar penuh = hint utuh persis.
const PICKER_SEGMENTS = {
  select: [
    ['↑↓/j/k pilih', 80], ['PgUp/PgDn halaman', 50],
    ['Home/End awal/akhir', 40], ['Enter pilih', 100],
    ['Esc batal', 95], ['Ctrl+C keluar', 30],
  ],
  filter: [
    ['ketik filter', 70], ['↑↓/j/k pilih', 80], ['PgUp/PgDn halaman', 50],
    ['Home/End awal/akhir', 40], ['Ctrl+U hapus filter', 60],
    ['Enter pilih', 100], ['Esc batal', 95], ['Ctrl+C keluar', 30],
  ],
};
function pickerHintLine(width, kind, posText = '', enterLabel = 'pilih') {
  const w = Math.max(10, width || 80);
  const segs = (PICKER_SEGMENTS[kind] || PICKER_SEGMENTS.select)
    .map(([t, prio]) => [t === 'Enter pilih' ? 'Enter ' + enterLabel : t, prio]);
  const build = (chosen, withPos) =>
    [withPos && posText ? posText : '', ...segs.filter(([t]) => chosen.has(t)).map(([t]) => t)]
      .filter(Boolean).join(' · ');
  for (const withPos of [true, false]) {
    const chosen = new Set();
    for (const [text] of [...segs].sort((a, b) => b[1] - a[1])) {
      chosen.add(text);
      if (ui.visLen(build(chosen, withPos)) > w) chosen.delete(text);
    }
    if (chosen.has('Enter ' + enterLabel) && chosen.has('Esc batal')) {
      return C.dim(build(chosen, withPos));
    }
  }
  return C.dim(clipPlain('Enter ' + enterLabel + ' · Esc batal', w, { ellipsis: true }));
}

// State picker filter bersama mode simpel + dashboard (v0.24.7): daftar
// panjang tampil berjendela, ketik menyaring (angka ikut jadi filter,
// bukan pilihan/chat), panah bergerak, Enter memilih, Esc/Ctrl+C batal.
function createFilterState({ title, items, pageSize = 12, allowManual = true, manualLabel = 'pakai sebagai nama manual', initial = 0, notice = '', deleteAction = false, deleteLabel = 'hapus', enterLabel = 'pilih', onHighlight = null } = {}) {
  const list = (items || []).map(normItem);
  let idx = Number.isInteger(initial) ? initial : list.findIndex(it => it.value === initial || it.label === initial);
  if (idx < 0) idx = 0;
  return {
    title: String(title || 'Pilih'), list, pageSize: Math.max(1, pageSize || 12),
    allowManual: allowManual !== false, manualLabel, notice: notice ? String(notice) : '', deleteAction: !!deleteAction,
    deleteLabel: deleteLabel || 'hapus', enterLabel: enterLabel || 'pilih',
    onHighlight: typeof onHighlight === 'function' ? onHighlight : null,
    filter: '', idx: Math.min(idx, Math.max(0, list.length - 1)), top: 0, done: null,
  };
}
function filterMatches(state) {
  const f = state.filter.toLowerCase();
  // Filter ikut membaca kelompok + teks cari tambahan: di picker model
  // lintas provider, mengetik nama provider menampilkan modelnya.
  return f
    ? state.list.filter(it => `${it.group} ${it.label} ${it.search}`.toLowerCase().includes(f))
    : state.list;
}
function filterLines(state, width = 80) {
  const w = Math.max(10, width || 80);
  const ms = filterMatches(state);
  if (state.idx >= ms.length) state.idx = Math.max(0, ms.length - 1);
  if (state.idx < state.top) state.top = state.idx;
  if (state.idx >= state.top + state.pageSize) state.top = state.idx - state.pageSize + 1;
  const lines = [];
  for (const part of sanitizeTerminalText(state.title).split('\n')) {
    for (const l of ui.wrapStyled(part, w)) lines.push(C.boldCyan(l));
  }
  if (state.notice) {
    // Notice boleh multi-baris (detail picker v0.60.0): tiap baris
    // di-wrap sendiri supaya hitungan baris redraw tetap akurat.
    for (const part of sanitizeTerminalText(state.notice).split('\n')) {
      for (const l of ui.wrapStyled(part, w)) lines.push(C.yellow(l));
    }
  }
  // Filter panjang: ekor + kursor yang terlihat, awal jadi elipsis.
  const filterAvail = Math.max(4, w - 3);
  let filterShown = state.filter;
  if (ui.visLen(filterShown) > filterAvail) {
    let tail = '', tw = 0;
    const chars = [...filterShown];
    for (let i = chars.length - 1; i >= 0 && tw + ui.visLen(chars[i]) <= filterAvail - 1; i--) {
      tail = chars[i] + tail; tw += ui.visLen(chars[i]);
    }
    filterShown = '…' + tail;
  }
  lines.push(`${C.boldCyan('❯')} ${filterShown}▌`);
  if (!ms.length) {
    const empty = state.allowManual && state.filter
      ? `(tidak ada yang cocok — Enter: ${state.manualLabel} "${state.filter}")`
      : '(tidak ada yang cocok)';
    for (const l of ui.wrapStyled(empty, w)) lines.push(C.dim(l));
  } else {
    const anyActive = state.list.some(it => it.active);
    let lastGroup = null;
    ms.slice(state.top, state.top + state.pageSize).forEach((it, i) => {
      const real = state.top + i;
      if (it.group && it.group !== lastGroup) {
        lines.push(C.bold(clipPlain(it.group, w, { ellipsis: true })));
        lastGroup = it.group;
      }
      lines.push(pickerItemLine(it, real === state.idx, w, anyActive));
    });
  }
  const pos = ms.length ? `${state.idx + 1}/${ms.length}` : '0/0';
  const total = ms.length !== state.list.length ? ` dari ${state.list.length}` : '';
  if (state.deleteAction) {
    // Hint aksi hapus/cabut per prioritas: Enter + Ctrl+D + Esc
    // selalu terlihat di 40 kolom, posisi yang mengalah duluan.
    const segs = [
      [`posisi ${pos}${total}`, 40],
      [`Enter ${state.enterLabel}`, 100],
      [`Ctrl+D ${state.deleteLabel}`, 90],
      ['Esc batal', 95],
    ];
    const chosen = new Set();
    for (const [text] of [...segs].sort((a, b) => b[1] - a[1])) {
      chosen.add(text);
      if (ui.visLen(segs.filter(([t]) => chosen.has(t)).map(([t]) => t).join(' · ')) > w) {
        chosen.delete(text);
      }
    }
    lines.push(C.dim(segs.filter(([t]) => chosen.has(t)).map(([t]) => t).join(' · ')));
  } else {
    lines.push(pickerHintLine(w, 'filter', `posisi ${pos}${total}`, state.enterLabel));
  }
  return lines;
}
// Beri tahu pemanggil item yang sedang disorot (pratinjau tema
// v0.60.0): dipanggil saat picker dibuka dan tiap sorotan berubah.
// Callback yang melempar tidak boleh meruntuhkan picker.
function notifyHighlight(state) {
  if (!state || !state.onHighlight) return;
  const ms = filterMatches(state);
  const it = ms.length ? ms[Math.min(state.idx, ms.length - 1)] : null;
  try { state.onHighlight(it ? it.value : null, it); } catch {}
}
function filterKey(state, key) {
  if (state.done || !key) return state;
  if (key.type === 'ctrlc' || key.type === 'esc') { state.done = { cancelled: true, ctrlC: key.type === 'ctrlc' }; return state; }
  const ms = filterMatches(state);
  if (key.type === 'up') state.idx = ms.length ? (state.idx - 1 + ms.length) % ms.length : 0;
  else if (key.type === 'down') state.idx = ms.length ? (state.idx + 1) % ms.length : 0;
  else if (key.type === 'pageup') state.idx = Math.max(0, state.idx - state.pageSize);
  else if (key.type === 'pagedown') state.idx = Math.min(Math.max(0, ms.length - 1), state.idx + state.pageSize);
  else if (key.type === 'home') state.idx = 0;
  else if (key.type === 'end') state.idx = Math.max(0, ms.length - 1);
  else if (key.type === 'backspace') { state.filter = [...state.filter].slice(0, -1).join(''); state.idx = 0; state.top = 0; }
  else if (key.type === 'clearline') { state.filter = ''; state.idx = 0; state.top = 0; }
  else if (state.deleteAction && (key.type === 'delete' || key.type === 'ctrl-d')) {
    if (ms.length) { const it = ms[state.idx]; state.done = { value: it.value, label: it.summaryLabel || it.label, manual: false, action: 'delete' }; }
  }
  // j/k navigasi saat filter kosong (rasa selectList); sesudah filter
  // terisi j/k kembali jadi karakter filter. Filter yang diawali j/k
  // tetap bisa dicari lewat potongan sesudahnya (filter = substring).
  else if (key.type === 'char' && !state.filter && key.ch === 'j') state.idx = ms.length ? (state.idx + 1) % ms.length : 0;
  else if (key.type === 'char' && !state.filter && key.ch === 'k') state.idx = ms.length ? (state.idx - 1 + ms.length) % ms.length : 0;
  else if (key.type === 'char') { state.filter += key.ch; state.idx = 0; state.top = 0; }
  else if (key.type === 'enter') {
    if (ms.length) {
      const it = ms[state.idx];
      state.done = { value: it.value, label: it.summaryLabel || it.label, manual: false };
    } else if (state.allowManual && state.filter.trim()) {
      const v = state.filter.trim();
      state.done = { value: v, label: v, manual: true };
    }
  }
  if (!state.done) notifyHighlight(state);
  return state;
}

class PromptSession {
  // frame: { label, width } -> tiap prompt dibungkus kotak v0.12.0 berlabel;
  // null -> baris polos. Lebar konten mengikuti output.columns saat render.
  constructor({ input = process.stdin, output = process.stdout, frame = null, pasteMaxChars = PASTE_MAX_CHARS, pasteTimeoutMs = PASTE_TIMEOUT_MS, enterHoldMs = ENTER_HOLD_MS } = {}) {
    this.input = input;
    this.output = output;
    this.frame = frame;
    this.pasteMaxChars = pasteMaxChars;
    this.pasteTimeoutMs = pasteTimeoutMs;
    this.enterHoldMs = enterHoldMs;
    // Tempelan per-baris tanpa penanda (v0.51.0 temuan 14): Enter
    // yang menempel sesudah karakter ditahan ENTER_HOLD_MS — baris
    // lanjutan yang tiba cepat membuktikan tempelan (Enter jadi
    // pemisah/dibuang), sunyi = Enter manusia diteruskan apa adanya.
    this._heldEnterCount = 0;
    this._heldTimer = null;
    this._heldSuspectKey = null; // char aksi choice/select + Enter satu chunk
    this._lastCharAt = 0;
    this._activeKind = null; // 'select'|'filter'|'text'|'choice'|'wait'
    this._burstChars = 0;
    this._burstLastAt = 0;
    this.keys = [];       // antrean tombol terparse yang belum dikonsumsi
    this.waiter = null;   // resolver prompt yang sedang menunggu tombol
    this.pending = '';    // sisa escape sequence belum lengkap antar chunk
    this.escTimer = null;
    this.inPaste = false; // di dalam bracketed paste: semua isi dibuang
    this.burst = new PasteBurst(); // tempelan tanpa penanda (v0.45.0)
    this.pasteDiscarded = 0;
    this.pasteTimer = null;
    this.lastWasCR = false; // \n tepat sesudah \r = pasangan CRLF, satu Enter
    this.decoder = new StringDecoder('utf8'); // UTF-8 terpotong antar chunk tidak jadi � (temuan 32)
    this.prevLines = 0;   // baris render terakhir (untuk redraw in-place)
    this._resizeRedraw = null; // closure gambar ulang komponen aktif
    this._promptOpen = false;
    this._onResize = () => {
      // Resize terminal (putar HP, keyboard buka-tutup): frame picker
      // lama basi/ghost sampai tombol berikutnya. Gambar ulang segera;
      // layar dibersihkan dulu karena reflow terminal mengubah jumlah
      // baris visual frame lama (prevLines tidak lagi akurat).
      if (!this._promptOpen || !this._resizeRedraw) return;
      this.settleCursor();
      this.output.write('\x1b[2J\x1b[H');
      this.prevLines = 0;
      this._resizeRedraw();
    };
    this.started = false;
    this.wasRaw = false;
    this.onData = (d) => this.feed(d);
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.wasRaw = !!this.input.isRaw;
    if (typeof this.input.setRawMode === 'function') {
      try { this.input.setRawMode(true); } catch {}
    }
    this.input.on('data', this.onData);
    if (typeof process.on === 'function') process.on('SIGWINCH', this._onResize);
    if (this.input.resume) this.input.resume();
  }

  // Pulihkan terminal: lepas listener, raw mode kembali seperti semula,
  // kursor tampil, stdin di-pause supaya proses bisa keluar.
  close() {
    if (!this.started) return;
    this.started = false;
    if (this.escTimer) { clearTimeout(this.escTimer); this.escTimer = null; }
    if (this.pasteTimer) { clearTimeout(this.pasteTimer); this.pasteTimer = null; }
    if (this._heldTimer) { clearTimeout(this._heldTimer); this._heldTimer = null; }
    this._heldEnterCount = 0;
    this._heldSuspectKey = null;
    this.inPaste = false;
    this.pasteDiscarded = 0;
    this.input.off('data', this.onData);
    if (typeof process.off === 'function') process.off('SIGWINCH', this._onResize);
    this._promptOpen = false;
    this._resizeRedraw = null;
    if (typeof this.input.setRawMode === 'function') {
      try { this.input.setRawMode(this.wasRaw); } catch {}
    }
    this.output.write('\x1b[?25h');
    if (this.input.pause) { try { this.input.pause(); } catch {} }
  }

  // --- parsing tombol -----------------------------------------------------
  _startPaste() {
    this.inPaste = true;
    this.pasteDiscarded = 0;
    this.lastWasCR = false;
    if (this.pasteTimer) clearTimeout(this.pasteTimer);
    // Penanda akhir tidak pernah tiba: tutup mode paste sendiri supaya
    // menu tidak menelan semua ketikan berikutnya selamanya.
    this.pasteTimer = setTimeout(() => {
      this.pasteTimer = null;
      if (this.inPaste) { this.inPaste = false; this.pasteDiscarded = 0; this.pending = ''; }
    }, this.pasteTimeoutMs);
  }

  _endPaste() {
    this.inPaste = false;
    this.pasteDiscarded = 0;
    this.lastWasCR = false;
    if (this.pasteTimer) { clearTimeout(this.pasteTimer); this.pasteTimer = null; }
  }

  // Buang isi paste sejumlah body. Return null bila masih dalam batas;
  // bila batas ukuran terlampaui, mode paste ditutup dan sisa body
  // dikembalikan untuk diproses sebagai input biasa (tidak menggantung).
  _discardPaste(body) {
    if (!body) return null;
    const allowed = this.pasteMaxChars - this.pasteDiscarded;
    if (body.length <= allowed) { this.pasteDiscarded += body.length; return null; }
    this._endPaste();
    return body.slice(Math.max(0, allowed));
  }

  // Proses chunk saat di dalam paste: semua dibuang sampai penanda akhir.
  // Ctrl+C dan Esc lepas (bukan awal CSI, mis. ANSI di tempelan) adalah
  // jalan keluar: paste ditutup dan tombol itu diteruskan ke menu.
  // Return sisa string untuk diproses normal, atau null bila habis.
  _feedPaste(s) {
    while (s.length) {
      const m = /(\x1b\[201~|\x03|\x1b(?![\[]))/.exec(s);
      if (!m) {
        const hold = Math.max(partialSuffix(s, PASTE_END), partialCsiSuffix(s));
        const over = this._discardPaste(s.slice(0, s.length - hold));
        if (over !== null) return over + s.slice(s.length - hold);
        if (hold) this.pending = s.slice(s.length - hold);
        return null;
      }
      const over = this._discardPaste(s.slice(0, m.index));
      if (over !== null) return over + s.slice(m.index);
      if (m[1] === PASTE_END) { this._endPaste(); return s.slice(m.index + PASTE_END.length); }
      if (m[1] === '\x03') {
        this._endPaste();
        this.pushKey({ type: 'ctrlc' });
        return s.slice(m.index + 1);
      }
      // Esc lepas di ekor chunk: bisa tombol Esc, bisa penanda akhir yang
      // terpotong — beri chunk lanjutan kesempatan, sesudah itu Esc.
      if (m.index === s.length - 1) {
        this.pending = '\x1b';
        this.escTimer = setTimeout(() => {
          this.escTimer = null;
          if (this.inPaste && this.pending === '\x1b') {
            this.pending = '';
            this._endPaste();
            this.pushKey({ type: 'esc' });
          }
        }, 30);
        return null;
      }
      this._endPaste();
      this.pushKey({ type: 'esc' });
      return s.slice(m.index + 1);
    }
    return null;
  }

  // Enter tertahan kedaluwarsa sunyi: itu Enter manusia.
  _armHeldEnter() {
    if (this._heldTimer) clearTimeout(this._heldTimer);
    this._heldTimer = setTimeout(() => {
      this._heldTimer = null;
      const suspect = this._heldSuspectKey;
      this._heldSuspectKey = null;
      if (suspect) this.pushKey(suspect);
      const n = this._heldEnterCount;
      this._heldEnterCount = 0;
      for (let i = 0; i < n; i++) this.pushKey({ type: 'enter' });
    }, this.enterHoldMs);
  }
  _clearHeld() {
    if (this._heldTimer) { clearTimeout(this._heldTimer); this._heldTimer = null; }
    this._heldEnterCount = 0;
    this._heldSuspectKey = null;
  }
  // Enter yang terbukti newline tempelan: field/filter jadi pemisah
  // spasi; select/choice/wait DIBUANG (spasi di choice = memilih!).
  _pasteEnterKeys(n) {
    if (this._activeKind === 'text' || this._activeKind === 'filter') {
      for (let i = 0; i < n; i++) this.pushKey({ type: 'char', ch: ' ' });
    }
  }

  feed(d) {
    let s = this.pending + (Buffer.isBuffer(d) ? this.decoder.write(d) : String(d));
    this.pending = '';
    if (this._heldEnterCount > 0 && !this.inPaste) {
      let rest = s;
      if (rest.startsWith('\n')) rest = rest.slice(1); // pasangan CRLF Enter tertahan
      if (rest === '\r' || rest === '\r\n') {
        this._heldEnterCount++; // Enter ganda manusia: tahan keduanya
        this._armHeldEnter();
        return;
      }
      if (rest === '') { this._armHeldEnter(); return; }
      const n = this._heldEnterCount;
      const suspect = this._heldSuspectKey;
      this._clearHeld();
      if (/^[^\x00-\x1f\x7f]/.test(rest) || rest[0] === '\r' || rest[0] === '\t') {
        // Baris lanjutan tiba: tempelan per-baris terbukti. Char aksi
        // suspect (angka/spasi choice) ikut dibuang, Enter jadi
        // pemisah/dibuang, sisa chunk diproses sebagai tempelan.
        this.burst.force();
        this._pasteEnterKeys(n);
        s = rest;
      } else {
        // Kontrol/Esc/Ctrl+C: Enter manusia diteruskan dulu.
        if (suspect) this.pushKey(suspect);
        for (let i = 0; i < n; i++) this.pushKey({ type: 'enter' });
        s = rest;
      }
    }
    // Tempelan tanpa bracketed paste: newline di dalam burst tidak
    // jadi Enter (tidak memilih/menjawab sendiri); karakternya tetap
    // masuk filter/field sebagai satu baris.
    // Hanya newline internal yang memicu di menu: tempel satu baris
    // panjang (mis. kunci API) + Enter tetap submit field seperti biasa.
    const internalNewline = /(^|[^\x1b])\r(\n)?[^\r\n]/.test(s);
    if (internalNewline && !this.inPaste) this.burst.force();
    let burstActive = !this.inPaste && this.burst.active();
    // Chunk tempelan kuat (temuan 15): teks menempel kontrol/ANSI —
    // kontrolnya isi tempelan, bukan tombol manusia.
    const strongPaste = !this.inPaste && (internalNewline
      || s.length > 300
      || /[^\x00-\x1f\x7f]\x1b(\[[0-9;?]*[mKJ]|\])/.test(s)
      || /[^\x00-\x1f\x7f][\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/.test(s));
    if (burstActive || strongPaste) {
      const now = Date.now();
      if (now - this._burstLastAt > 1000) this._burstChars = 0;
      this._burstLastAt = now;
      if (this._burstChars + s.length > this.pasteMaxChars) {
        s = s.slice(0, Math.max(0, this.pasteMaxChars - this._burstChars));
      }
      this._burstChars += s.length;
    }
    // Char aksi choice/select (angka/spasi/j/k) + Enter dalam SATU
    // chunk persis = suspect tempelan per-baris ("1\r" memilih
    // sendiri, temuan 14): tahan keduanya; sunyi = diteruskan,
    // baris lanjutan = dibuang di resolusi held di atas.
    if (!this.inPaste && !burstActive &&
        (this._activeKind === 'choice' || this._activeKind === 'select')) {
      const suspect = /^([0-9jk ])\r\n?$/.exec(s);
      if (suspect) {
        this._heldSuspectKey = { type: 'char', ch: suspect[1] };
        this._heldEnterCount = 1;
        this._armHeldEnter();
        return;
      }
    }
    if (this.escTimer) { clearTimeout(this.escTimer); this.escTimer = null; }
    let chunkChars = 0; // karakter tercetak sebelum Enter di chunk ini
    while (s.length) {
      if (this.inPaste) {
        const rest = this._feedPaste(s);
        if (rest === null) return;
        s = rest;
        continue;
      }
      const c = s[0];
      if (c === '\x1b') {
        this.lastWasCR = false;
        if (s.startsWith(PASTE_START)) {
          s = s.slice(PASTE_START.length);
          this._startPaste();
          continue;
        }
        const rest = s.slice(1);
        if (strongPaste) {
          // ANSI/OSC/Esc di isi tempelan mentah dibuang utuh, bukan
          // jadi panah/Esc menu (temuan 15).
          const osc = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(s);
          const csi = /^\x1b\[[0-9;?]*[A-Za-z~]/.exec(s);
          if (osc) { s = s.slice(osc[0].length); continue; }
          if (csi) { s = s.slice(csi[0].length); continue; }
          if (/^\x1b(\[[0-9;?]*|\][^\x07\x1b]*)?$/.test(s)) { this.pending = s; return; }
          s = s.slice(Math.min(2, s.length));
          continue;
        }
        if (!rest) { // Esc sendirian atau awal sequence yang terpotong chunk
          this.pending = s;
          // Beri kesempatan chunk lanjutan tiba; bila tidak, ini tombol Esc.
          this.escTimer = setTimeout(() => {
            this.escTimer = null;
            if (this.pending === '\x1b') { this.pending = ''; this.pushKey({ type: 'esc' }); }
          }, 30);
          return;
        }
        const m = /^\[([0-9;]*)([A-Za-z~])/.exec(rest) || /^O([A-Za-z])/.exec(rest);
        if (m) {
          s = s.slice(1 + m[0].length);
          const code = m[2] || m[1];
          const map = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end' };
          if (map[code]) { this.pushKey({ type: map[code] }); continue; }
          if (code === '~') {
            const n = parseInt(m[1], 10);
            if (n === 1 || n === 7) { this.pushKey({ type: 'home' }); continue; }
            if (n === 4 || n === 8) { this.pushKey({ type: 'end' }); continue; }
            if (n === 3) { this.pushKey({ type: 'delete' }); continue; }
            if (n === 5) { this.pushKey({ type: 'pageup' }); continue; }
            if (n === 6) { this.pushKey({ type: 'pagedown' }); continue; }
          }
          continue; // sequence lain (F1, penanda akhir paste nyasar, ...) diabaikan
        }
        if (rest === '[' || rest === 'O' || /^\[[0-9;]*$/.test(rest)) {
          this.pending = s; // sequence belum lengkap, tunggu chunk berikut
          // Prefix penanda paste jangan dibuang 30ms (chunk lanjutan bisa
          // lambat dan isinya bocor jadi tombol); sequence lain seperti dulu.
          const wait = PASTE_START.startsWith(s) ? this.pasteTimeoutMs : 30;
          this.escTimer = setTimeout(() => { this.escTimer = null; this.pending = ''; }, wait);
          return;
        }
        // Esc diikuti karakter biasa (Alt+key): perlakukan sebagai Esc.
        s = s.slice(1);
        this.pushKey({ type: 'esc' });
        continue;
      }
      const fullCh = c >= ' ' ? String.fromCodePoint(s.codePointAt(0)) : c;
      s = s.slice(fullCh.length);
      if (c === '\r' || (c === '\n' && !this.lastWasCR)) {
        this.lastWasCR = c === '\r';
        if (burstActive) { this._pasteEnterKeys(1); continue; }
        // Enter di ujung chunk yang menempel karakter (atau tepat
        // sesudah karakter): tahan — tempelan per-baris ketahuan
        // dari baris lanjutan, Enter manusia terkirim sesudah sunyi
        // (temuan 14). Enter mandiri tanpa karakter dekat = langsung.
        // Field teks tidak ditahan: ketik-lanjut wizard (nama ->
        // baseURL -> kunci) adalah alur sah; yang dilindungi dari
        // tempelan per-baris adalah picker/choice/wait (temuan 14).
        // Filter juga menahan Enter sesudah chunk karakter terpisah;
        // select/choice hanya Enter yang menempel di chunk yang sama
        // (suspect di atas menutup "1\r"), supaya Enter sesudah panah
        // + teks berikutnya (Lainnya) tidak tertelan.
        const nearChar = this._activeKind === 'text' ? false
          : this._activeKind === 'filter'
            ? chunkChars > 0 || (this._lastCharAt && Date.now() - this._lastCharAt < this.enterHoldMs)
            : chunkChars > 0;
        if ((!s.length || s === '\n') && nearChar) {
          this._heldEnterCount = 1;
          this._armHeldEnter();
          continue;
        }
        this.pushKey({ type: 'enter' });
      }
      else if (c === '\n') this.lastWasCR = false; // pasangan CRLF
      else if (strongPaste && c < ' ') {
        // Kontrol tertanam tempelan (/Ctrl+U/backspace/tab):
        // dibuang; tab jadi pemisah di field/filter (temuan 15).
        this.lastWasCR = false;
        if (c === '\t') this._pasteEnterKeys(1);
      }
      else if (c === '\x03') { this.lastWasCR = false; this.pushKey({ type: 'ctrlc' }); }
      else if (c === '\x7f' || c === '\b') { this.lastWasCR = false; this.pushKey({ type: 'backspace' }); }
      else if (c === '\x01') { this.lastWasCR = false; this.pushKey({ type: 'home' }); }       // Ctrl+A
      else if (c === '\x05') { this.lastWasCR = false; this.pushKey({ type: 'end' }); }        // Ctrl+E
      else if (c === '\x15') { this.lastWasCR = false; this.pushKey({ type: 'clearline' }); }  // Ctrl+U
      else if (c === '\x04') { this.lastWasCR = false; this.pushKey({ type: 'ctrl-d' }); }     // Ctrl+D (hapus di picker sesi)
      else if (c === '\x17') { this.lastWasCR = false; this.pushKey({ type: 'delword' }); }    // Ctrl+W
      else if (c === '\t') { this.lastWasCR = false; this.pushKey({ type: 'tab' }); }
      else if (c >= ' ') {
        this.lastWasCR = false;
        chunkChars++;
        this._lastCharAt = Date.now();
        // Isi tempelan di select/choice/wait tidak boleh bergerak/
        // memilih: char burst dibuang (field/filter tetap menerima).
        if (burstActive && this._activeKind !== 'text' && this._activeKind !== 'filter') continue;
        this.pushKey({ type: 'char', ch: fullCh });
      }
      // kontrol lain diabaikan
    }
  }

  pushKey(k) {
    if (this.waiter) { const w = this.waiter; this.waiter = null; w(k); }
    else this.keys.push(k);
  }

  nextKey() {
    if (this.keys.length) return Promise.resolve(this.keys.shift());
    return new Promise(res => { this.waiter = res; });
  }

  // --- render ---------------------------------------------------------------
  contentWidth() {
    const cols = this.output.columns || ui.cliWidth() || 80;
    if (this.frame) {
      // frame.prefix/suffix (v0.22.0): kotak tanya nested di dalam kotak
      // keya — prefix border luar "│ " + suffix " │" ikut memakan lebar.
      const extra = ui.visLen(this.frame.prefix || '') + ui.visLen(this.frame.suffix || '');
      return Math.max(10, Math.min(this.frame.width, cols - extra) - 4);
    }
    return Math.max(10, cols - 1);
  }

  // Gambar blok baris konten (sudah final, tanpa border) secara in-place.
  // framed: border atas berlabel + tiap baris dibordir + border bawah.
  // frame.prefix/suffix membungkus tiap baris blok (nested di kotak luar);
  // frame.borderColor/labelColor mewarnai border (kotak tanya kuning).
  draw(lines, { cursorCol = null } = {}) {
    const w = this.contentWidth();
    let block;
    if (this.frame) {
      const width = w + 4;
      const border = this.frame.borderColor || C.dim;
      const boxOpts = { borderColor: border, labelColor: this.frame.labelColor };
      block = [ui.boxTop(this.frame.label, width, boxOpts)];
      for (const l of lines) {
        const t = truncVis(l, w);
        block.push(border('│') + ' ' + t + ' '.repeat(Math.max(0, w - ui.visLen(t))) + ' ' + border('│'));
      }
      block.push(ui.boxBottom(width, boxOpts));
      const prefix = this.frame.prefix || '';
      const suffix = this.frame.suffix || '';
      if (prefix || suffix) block = block.map(l => prefix + l + suffix);
    } else {
      block = lines.map(l => truncVis(l, w));
    }
    let out = '';
    if (this.prevLines > 0) out += `\x1b[${this.prevLines - 1}A\r\x1b[J`;
    out += block.join('\n');
    this.output.write(out);
    this.prevLines = block.length;
    if (cursorCol !== null) {
      // Posisikan kursor di baris konten pertama (textInput satu baris,
      // atau baris filter): naik dari baris terakhir blok ke baris itu.
      const contentRow = this.frame ? 1 : 0; // indeks baris konten pertama
      const up = block.length - 1 - contentRow;
      let seq = '\r';
      if (up > 0) seq += `\x1b[${up}A`;
      const col = (this.frame ? ui.visLen(this.frame.prefix || '') + 2 : 0) + cursorCol;
      if (col > 0) seq += `\x1b[${col}C`;
      this.output.write(seq + '\x1b[?25h');
      this.cursorUp = up; // redraw berikutnya harus turun dulu ke baris akhir
    } else {
      this.output.write('\x1b[?25l');
      this.cursorUp = 0;
    }
  }

  // Sebelum redraw/finish: bila kursor sedang diparkir di tengah blok
  // (textInput), turunkan ke baris terakhir blok dulu.
  settleCursor() {
    if (this.cursorUp) {
      this.output.write(`\x1b[${this.cursorUp}B\r`);
      this.cursorUp = 0;
    }
  }

  redraw(lines, opts) { this.settleCursor(); this.draw(lines, opts); }

  // Akhiri prompt: ciutkan jadi baris ringkasan (tetap berkotak bila frame),
  // kursor ke baris baru sesudahnya, siap prompt berikutnya.
  finish(summaryLine) {
    this._promptOpen = false;
    this._resizeRedraw = null;
    this.settleCursor();
    this.draw([summaryLine]);
    this.output.write('\n');
    this.prevLines = 0;
  }

  // Hapus blok prompt dari layar tanpa meninggalkan ringkasan (v0.22.0):
  // kotak tanya ask_user menyusut jadi baris ringkasan tree, bukan baris
  // prompt sendiri — jadi bloknya dibersihkan total sesudah dijawab.
  clear() {
    this._promptOpen = false;
    this._resizeRedraw = null;
    this.settleCursor();
    if (this.prevLines > 0) {
      this.output.write(`\x1b[${this.prevLines - 1}A\r\x1b[J`);
      this.prevLines = 0;
    }
    this.output.write('\x1b[?25h');
  }

  // Pertanyaan pilihan ask_user (v0.22.0): radio satu pilihan / centang
  // multi + "Lainnya…" isi bebas. Logika tombol di lib/ask.js (dipakai
  // dashboard juga). Return outcome {selected, other} | {cancelled:true};
  // blok TIDAK diciutkan di sini — pemanggil memilih clear()/finish().
  async choiceList(spec) {
    this._activeKind = 'choice';
    this.start();
    const state = askLib.createChoiceState(spec);
    const render = () => askLib.choiceLines(state, this.contentWidth());
    this._promptOpen = true;
    this._resizeRedraw = () => this.redraw(render());
    this.redraw(render());
    while (!state.done) {
      const k = await this.nextKey();
      askLib.choiceKey(state, k);
      if (!state.done) this.redraw(render());
    }
    return state.done;
  }

  // --- komponen -------------------------------------------------------------
  // Daftar pilihan panah. items: string | {label, value, hint}.
  // Return value terpilih; Esc/Ctrl+C melempar CancelError.
  async selectList({ title, items, initial = 0, pageSize = 12, hint = copy.PICKER_HINT }) {
    const list = (items || []).map(normItem);
    if (!list.length) throw new Error(`daftar pilihan "${title}" kosong — tidak ada yang bisa dipilih`);
    this._activeKind = 'select';
    this.start();
    let idx = Math.min(Math.max(0, initial), Math.max(0, list.length - 1));
    let top = 0;
    const render = () => {
      if (idx < top) top = idx;
      if (idx >= top + pageSize) top = idx - pageSize + 1;
      const w = this.contentWidth();
      const lines = ui.wrapStyled(sanitizeTerminalText(String(title)), w)
        .map(l => C.boldCyan(l));
      const anyActive = list.some(it => it.active);
      list.slice(top, top + pageSize).forEach((it, i) => {
        lines.push(pickerItemLine(it, top + i === idx, w, anyActive));
      });
      const pos = list.length > pageSize ? `posisi ${idx + 1}/${list.length}` : '';
      if (hint === copy.PICKER_HINT) lines.push(pickerHintLine(w, 'select', pos));
      else {
        for (const l of ui.wrapStyled((pos ? pos + ' · ' : '') + hint, w)) lines.push(C.dim(l));
      }
      return lines;
    };
    this._promptOpen = true;
    this._resizeRedraw = () => this.redraw(render());
    this.redraw(render());
    for (;;) {
      const k = await this.nextKey();
      if (k.type === 'ctrlc' || k.type === 'esc') {
        this.finish(C.dim(`${title}: (batal)`));
        throw new CancelError(k.type === 'ctrlc');
      }
      if (k.type === 'up' || (k.type === 'char' && k.ch === 'k')) idx = (idx - 1 + list.length) % list.length;
      else if (k.type === 'down' || (k.type === 'char' && k.ch === 'j')) idx = (idx + 1) % list.length;
      else if (k.type === 'pageup') idx = Math.max(0, idx - pageSize);
      else if (k.type === 'pagedown') idx = Math.min(list.length - 1, idx + pageSize);
      else if (k.type === 'home') idx = 0;
      else if (k.type === 'end') idx = list.length - 1;
      else if (k.type === 'enter') {
        const it = list[idx];
        this.finish(`${C.boldCyan(title + ':')} ${it.label}`);
        return it.value;
      } else continue;
      this.redraw(render());
    }
  }

  // Daftar + filter ketik live. Enter pada hasil kosong (filter terisi)
  // menerima teks filter sebagai nilai manual (allowManual).
  async filterSelect(opts) {
    this._activeKind = 'filter';
    this.start();
    const state = createFilterState(opts);
    notifyHighlight(state);
    this._promptOpen = true;
    this._resizeRedraw = () => this.redraw(filterLines(state, this.contentWidth()));
    this.redraw(filterLines(state, this.contentWidth()));
    while (!state.done) {
      const k = await this.nextKey();
      filterKey(state, k);
      if (!state.done) this.redraw(filterLines(state, this.contentWidth()));
    }
    if (state.done.cancelled) {
      this.finish(C.dim(`${state.title}: (batal)`));
      throw new CancelError(state.done.ctrlC);
    }
    this.finish(`${C.boldCyan(state.title + ':')} ${state.done.action === 'delete' ? state.deleteLabel + ' ' : ''}${state.done.label}${state.done.manual ? ' ' + C.dim('(manual)') : ''}`);
    return opts.deleteAction ? state.done : state.done.value;
  }

  // Jeda baca output panjang: tampilkan petunjuk redup, tunggu Enter/Esc.
  // Esc di sini = kembali (bukan batal); Ctrl+C tetap CancelError.
  async waitEnter(label = 'Enter/Esc untuk kembali · Ctrl+C keluar') {
    this._activeKind = 'wait';
    this.start();
    this._promptOpen = true;
    const renderWait = () => ui.wrapStyled(sanitizeTerminalText(label), this.contentWidth())
      .map(l => C.dim(l));
    this._resizeRedraw = () => this.redraw(renderWait());
    this.redraw(renderWait());
    for (;;) {
      const k = await this.nextKey();
      if (k.type === 'ctrlc') {
        this.finish(C.dim('(batal)'));
        throw new CancelError(true);
      }
      if (k.type === 'enter' || k.type === 'esc') {
        this.finish(C.dim(label));
        return;
      }
    }
  }

  // Edit satu baris: ketik, backspace/delete, ←/→, Home/End, Ctrl+U/W.
  // mask=true: tampil • per karakter (apiKey tidak pernah tampil asli).
  // validate(value) -> string error | null; error tampil, prompt lanjut.
  async textInput({ label, initial = '', mask = false, validate = null, hint = null }) {
    this._activeKind = 'text';
    this.start();
    let val = String(initial || '');
    let cur = val.length;
    let error = null;
    const render = () => {
      const shown = mask ? '•'.repeat(val.length) : val;
      const prefix = `${C.boldCyan(label + ':')} `;
      const w = this.contentWidth();
      const avail = Math.max(4, w - ui.visLen(prefix));
      // Jendela geser horizontal supaya kursor selalu terlihat.
      let start = 0;
      if (cur >= avail) start = cur - avail + 1;
      const view = shown.slice(start, start + avail);
      const lines = [prefix + view];
      if (error) {
        for (const l of ui.wrapStyled('✗ ' + sanitizeTerminalText(error), w)) lines.push(C.red(l));
      } else if (hint) {
        for (const l of ui.wrapStyled(sanitizeTerminalText(hint), w)) lines.push(C.dim(l));
      }
      const footer = ['Enter simpan', 'Esc batal', 'Ctrl+C keluar']
        .reduce((acc, seg) => {
          const next = acc ? acc + ' · ' + seg : seg;
          return ui.visLen(next) <= w ? next : acc;
        }, '');
      lines.push(C.dim(footer));
      return { lines, cursorCol: ui.visLen(prefix) + (cur - start) };
    };
    const drawNow = () => { const r = render(); this.redraw(r.lines, { cursorCol: r.cursorCol }); };
    this._promptOpen = true;
    this._resizeRedraw = drawNow;
    drawNow();
    for (;;) {
      const k = await this.nextKey();
      if (k.type === 'ctrlc' || k.type === 'esc') {
        this.finish(C.dim(`${label}: (batal)`));
        throw new CancelError(k.type === 'ctrlc');
      }
      if (k.type === 'enter') {
        const v = val;
        if (validate) {
          const err = validate(v);
          if (err) { error = err; drawNow(); continue; }
        }
        this.finish(`${C.boldCyan(label + ':')} ${mask ? (v ? '*** (terisi)' : C.dim('(kosong)')) : v}`);
        return v;
      }
      error = null;
      if (k.type === 'char') { val = val.slice(0, cur) + k.ch + val.slice(cur); cur += k.ch.length; }
      else if (k.type === 'backspace') { if (cur > 0) { val = val.slice(0, cur - 1) + val.slice(cur); cur--; } }
      else if (k.type === 'delete') { val = val.slice(0, cur) + val.slice(cur + 1); }
      else if (k.type === 'left') cur = Math.max(0, cur - 1);
      else if (k.type === 'right') cur = Math.min(val.length, cur + 1);
      else if (k.type === 'home') cur = 0;
      else if (k.type === 'end') cur = val.length;
      else if (k.type === 'clearline') { val = ''; cur = 0; }
      else if (k.type === 'delword') {
        const before = val.slice(0, cur).replace(/\S+\s*$/, '');
        val = before + val.slice(cur); cur = before.length;
      } else continue;
      drawNow();
    }
  }
}

module.exports = { PromptSession, CancelError, interactiveEnabled, truncVis, createFilterState, filterMatches, filterLines, filterKey, notifyHighlight, PASTE_START, PASTE_END, PASTE_MAX_CHARS, PASTE_TIMEOUT_MS };
