'use strict';
// Input multi-baris REPL (v0.24.0): bracketed paste (DECSET 2004) +
// Alt+Enter + Ctrl+J, tanpa mengganti readline.
//
// Cara kerja: stdin mentah melewati transformer ini dulu sebelum masuk
// readline (lewat PassThrough). Newline di dalam tempelan dan newline
// manual diubah jadi placeholder satu glyph '⏎' (tab tempelan jadi
// '␉'), jadi readline tetap melihat SATU baris logis — riwayat ↑/↓,
// Tab-completer, antrean saat giliran berjalan, dan prompt izin semua
// tetap jalan seperti semula. Saat baris terkirim, restore() mengembalikan
// placeholder jadi newline/tab asli, jadi pesan sampai ke model utuh.
//
// Tempelan besar (>4 baris atau >300 char) tidak diecho penuh ke prompt
// (layar HP banjir): yang masuk baris input hanya token ringkasan
// '[tempelan N baris #id]', isi aslinya disimpan di map sesi dan
// diekspansi restore() saat terkirim. Token yang diedit user sampai
// berubah tidak diekspansi (terkirim apa adanya) — degradasi jujur,
// bukan isi hilang diam-diam di tengah jalan... kecuali user sendiri
// yang menghapusnya dari baris input.
//
// Backslash di akhir baris + Enter SENGAJA tidak jadi newline: backslash
// sah di path/regex/kode yang ditempel, menebaknya berisiko mengubah isi
// pesan. Alt+Enter / Ctrl+J / tempelan sudah menutup kebutuhan itu.

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const NL = '⏎';   // placeholder newline di baris input readline
const TAB = '␉';  // placeholder tab dari tempelan (tab asli = completer)
const PASTE_INLINE_MAX_LINES = 4;
const PASTE_INLINE_MAX_CHARS = 300;
// Batas tempelan (audit fase 3b): paste tanpa penanda akhir tidak boleh
// menelan input selamanya — Ctrl+C/Esc lepas di dalamnya selalu jadi
// jalan keluar (paste dibuang, sinyal diteruskan ke readline), isi
// dibatasi PASTE_MAX_CHARS (kelebihan dibuang + penanda terpotong jujur
// di isi yang terkirim), dan paste yang tidak tertutup melewati
// PASTE_TIMEOUT_MS ditutup sendiri dengan penanda.
const PASTE_MAX_CHARS = 1024 * 1024;
const PASTE_TIMEOUT_MS = 30000;
// Tempelan TANPA bracketed paste (v0.45.0, bug HP 26 Des): terminal
// yang tidak mendukung DECSET 2004 (mis. sebagian terminal Android)
// mengirim isi tempelan sebagai ketikan mentah dan newline-nya sebagai
// '\r' — persis Enter. Akibatnya baris/kata pertama terkirim sebagai
// chat dan sisanya menyusul berurutan. Heuristik burst: chunk yang
// memuat newline internal, chunk besar, atau >=16 karakter tiba dalam
// jendela 100 ms diperlakukan tempelan — Enter di dalam jendela sunyi
// 150 ms sesudahnya jadi baris baru, bukan kirim. Enter yang tiba
// tepat sesudah ketikan cepat (>=4 karakter dalam jendela) ditahan
// 100 ms: bila teks lanjutan tiba, Enter itu ternyata newline
// tempelan kata-per-kata; bila sunyi, Enter diteruskan apa adanya
// (ketikan manusia hanya terlambat 100 ms, tidak berubah makna).
const BURST_WINDOW_MS = 100;
const BURST_MIN_CHARS = 16;
const BURST_QUIET_MS = 150;
const ENTER_HOLD_MS = 100;
const ENTER_HOLD_MIN_CHARS = 4;

class PasteBurst {
  constructor(now = Date.now) {
    this._now = now;
    this.burstUntil = 0;
    this.windowStart = 0;
    this.windowChars = 0;
    this.windowChunks = 0;
  }
  // Catat satu chunk mentah; true = chunk ini bagian tempelan/burst.
  note(text) {
    const t = this._now();
    const stripped = String(text)
      .replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, '')
      .replace(/\x1bO./g, '');
    const chars = stripped.replace(/[\r\n\x00-\x1f\x7f]/g, '').length;
    // Komposisi multi-baris manual (Ctrl+J/Alt+Enter dalam chunk):
    // bukan tempelan, Enter berikutnya tetap kirim tanpa ditahan.
    const manual = /(^|[^\r])\n/.test(stripped) || stripped.includes('\x1b\r');
    if (t - this.windowStart > BURST_WINDOW_MS) {
      this.windowStart = t;
      this.windowChars = 0;
      this.windowChunks = 0;
    }
    this.windowChars = manual ? 0 : this.windowChars + chars;
    this.windowChunks = manual ? 0 : this.windowChunks + 1;
    // Hanya '\r' internal (newline tempelan gaya terminal tanpa
    // bracketed paste); '\n' = Ctrl+J manual dan ESC+'\r' = Alt+Enter
    // sudah baris baru dengan sendirinya, tidak perlu burst. Satu chunk
    // besar saja BUKAN burst: kalimat IME/skrip + Enter dalam satu
    // chunk tetap kirim; burst laju butuh >=2 chunk cepat beruntun.
    const internalNewline = /(^|[^\x1b])\r(\n)?[^\r\n]/.test(stripped);
    const burst = t < this.burstUntil || internalNewline
      || (this.windowChars >= BURST_MIN_CHARS && this.windowChunks >= 2);
    if (burst) this.burstUntil = t + BURST_QUIET_MS;
    return burst;
  }
  // Karakter yang tiba dalam jendela rate terakhir (0 bila sudah basi).
  recentChars() {
    return this._now() - this.windowStart > BURST_WINDOW_MS ? 0 : this.windowChars;
  }
  force() { this.burstUntil = this._now() + BURST_QUIET_MS; }
  active() { return this._now() < this.burstUntil; }
  reset() { this.burstUntil = 0; this.windowStart = 0; this.windowChars = 0; this.windowChunks = 0; }
}

// Bersihkan isi tempelan: newline dinormalkan (\r\n/\r -> \n), escape
// sequence ANSI dari salinan terminal dibuang, kontrol lain dibuang
// (tab dipertahankan, jadi placeholder saat masuk baris input).
function cleanPaste(s) {
  return String(s)
    .replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, '')
    .replace(/\x1b./g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

class InputTransformer {
  // onFlush: dipanggil dengan output tertahan (Esc sendirian yang
  // akhirnya diputuskan bukan awal sequence) untuk diteruskan.
  constructor({ onFlush = null, pasteMaxChars = PASTE_MAX_CHARS, pasteTimeoutMs = PASTE_TIMEOUT_MS, now = Date.now, enterHoldMs = ENTER_HOLD_MS } = {}) {
    this.onFlush = onFlush;
    this.burst = new PasteBurst(now);
    this.enterHoldMs = enterHoldMs;
    this._heldEnter = false;
    this._heldEnterCount = 0;
    this._heldTimer = null;
    this.pasteMaxChars = pasteMaxChars;
    this.pasteTimeoutMs = pasteTimeoutMs;
    this.enabled = true;    // false selama menu raw-mode lain pegang stdin
    this.multiline = true;  // false selama prompt izin/tanya-lanjut
    this.inPaste = false;
    this.pasteBuf = '';
    this.pasteDropped = 0;  // karakter tempelan dibuang karena batas ukuran
    this.pasteTimedOut = false;
    this._pasteTimer = null;
    this.pending = '';      // sisa chunk: escape sequence belum lengkap
    this.lastWasCR = false; // \n tepat sesudah \r = pasangan Enter, telan
    this.pastes = new Map(); // token ringkasan -> isi tempelan asli
    this.pasteSeq = 0;
    this._timer = null;
    // Cap tempelan mentah lintas chunk (v0.51.0 temuan 15): burst
    // per-baris yang totalnya melewati pasteMaxChars dipotong jujur,
    // tidak menumbuhkan baris input tanpa batas.
    this._burstChars = 0;
    this._burstLastAt = 0;
    this._burstCapNoted = false;
  }

  // Hasilkan output untuk satu chunk stdin (string). Boleh ''.
  feed(chunk) {
    // Indeks berjalan, bukan slice per karakter: chunk besar (tempel
    // tanpa bracketed paste / kiriman PTY) tidak lagi menyalin sisa
    // string tiap karakter — biaya linear di semua mesin JS, dan
    // sliced-string tidak menahan seluruh chunk di memori.
    let raw = String(chunk);
    let prefix = '';
    if (this._heldEnter) {
      // Enter tertahan (lihat ENTER_HOLD_MS): teks lanjutan yang tiba
      // cepat membuktikan Enter itu newline tempelan, bukan kirim.
      if (raw.startsWith('\n')) {
        raw = raw.slice(1); // pasangan CRLF dari Enter yang sama
        if (!raw) { this._armHeldEnter(); return ''; }
      }
      if (raw === '\r' || raw === '\r\n') {
        // Enter mandiri berikutnya: bisa Enter ganda manusia (dua
        // prompt berurutan) — tahan keduanya, jangan jadikan newline
        // sebelum ada teks lanjutan yang membuktikan tempelan.
        this._heldEnterCount++;
        this._armHeldEnter();
        return '';
      }
      const heldCount = this._heldEnterCount || 1;
      this._clearHeldEnter();
      if (/^[^\x00-\x1f\x7f]/.test(raw) || raw[0] === '\r' || raw[0] === '\t') {
        prefix = (this.multiline ? NL : ' ').repeat(heldCount);
        this.burst.force();
      } else {
        prefix = '\r'.repeat(heldCount); // kontrol/Esc/Ctrl+C: Enter manusia diteruskan dulu
      }
    }
    let s = this.pending + raw;
    this.pending = '';
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    // Burst tempelan tanpa penanda: bracketed paste tidak ikut heuristik
    // (penandanya sudah pasti, Enter sesudahnya tetap kirim).
    const burstActive = !this.inPaste && !s.includes(PASTE_START) && this.burst.note(s);
    // Sinyal tempelan KUAT dalam chunk ini (temuan 15): newline
    // internal, chunk besar, atau teks yang menempel dengan kontrol/
    // ANSI. Di chunk seperti itu kontrol (\x03, Ctrl+U, ANSI, OSC)
    // adalah isi tempelan, bukan tombol manusia — dibuang, tidak
    // diteruskan ke readline. Tombol kontrol manusia tiba sebagai
    // chunk sendiri dan tetap bekerja persis seperti dulu.
    const internalNewline = /(^|[^\x1b])\r(\n)?[^\r\n]/.test(s);
    const strongPaste = !this.inPaste && !s.includes(PASTE_START) && (internalNewline
      || s.length > PASTE_INLINE_MAX_CHARS
      || /[^\x00-\x1f\x7f]\x1b(\[[0-9;?]*[mKJ]|\])/.test(s)
      || /[^\x00-\x1f\x7f][\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/.test(s)
      || (burstActive && /[^\x00-\x1f\x7f]/.test(s) &&
          /[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/.test(s)));
    // Cap total tempelan mentah lintas chunk (temuan 15): dulu
    // tempelan mentah 2 MB (atau per-baris tanpa henti) melewati cap
    // 1 MB bracketed paste begitu saja.
    let capNote = '';
    if (burstActive || strongPaste) {
      const now = Date.now();
      if (now - this._burstLastAt > 1000) { // tempelan terpisah: anggaran segar
        this._burstChars = 0;
        this._burstCapNoted = false;
      }
      this._burstLastAt = now;
      if (this._burstChars + s.length > this.pasteMaxChars) {
        const allowed = Math.max(0, this.pasteMaxChars - this._burstChars);
        const dropped = s.length - allowed;
        s = s.slice(0, allowed);
        if (!this._burstCapNoted) {
          this._burstCapNoted = true;
          capNote = `[tempelan terpotong: batas ${this.pasteMaxChars} karakter, ${dropped} karakter chunk ini dibuang]`;
        }
      }
      this._burstChars += s.length;
    }
    if (this.enabled && this.multiline && !s.includes('\x1b')) {
      // Tempelan besar tanpa penanda diringkas token seperti bracketed
      // paste, layar HP tidak banjir placeholder. Chunk besar satu
      // baris yang diakhiri Enter tidak ditokenkan: itu kiriman
      // eksplisit (IME/skrip), bukan tempelan menggantung — kecuali
      // melewati cap tempelan, yang selalu ditokenkan + ditandai.
      const lines = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').length;
      if (lines > PASTE_INLINE_MAX_LINES
        || (s.length > PASTE_INLINE_MAX_CHARS && !/[\r\n]$/.test(s))
        || s.length >= this.pasteMaxChars) {
        return prefix + this._emitPaste(s) + (capNote ? NL + capNote : '');
      }
    }
    let out = prefix;
    let i = 0;
    while (i < s.length) {
      if (this.inPaste) {
        const r = this._feedPaste(s.slice(i));
        out += r.out;
        if (r.rest === null) { i = s.length; break; }
        i = s.length - r.rest.length;
        continue;
      }
      const c = s[i];
      if (c === '\x1b') {
        const rest = s.slice(i);
        if (rest.startsWith(PASTE_START)) {
          i += PASTE_START.length;
          this._startPaste();
          continue;
        }
        if (rest.startsWith(PASTE_END)) { i += PASTE_END.length; continue; } // penanda akhir nyasar
        if (strongPaste) {
          // ANSI/OSC/Alt di isi tempelan mentah: buang utuh (temuan
          // 15), jangan diteruskan jadi tombol/escape readline.
          const osc = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/.exec(rest);
          const csi = /^\x1b\[[0-9;?]*[A-Za-z~]/.exec(rest);
          if (osc) { i += osc[0].length; continue; }
          if (csi) { i += csi[0].length; continue; }
          if (/^\x1b(\[[0-9;?]*|\][^\x07\x1b]*)?$/.test(rest)) {
            this.pending = rest; i = s.length; break; // sequence terpotong chunk
          }
          i += Math.min(2, rest.length); // ESC+char lain di tempelan
          continue;
        }
        if (rest.length === 1) { this.pending = rest; i = s.length; break; } // Esc / awal sequence terpotong
        const c2 = rest[1];
        if (!this.multiline && c2 !== '[' && c2 !== 'O' && c2 !== '\r' && c2 !== '\n') {
          // Mode pertanyaan izin (temuan 14): Esc = tolak jelas.
          out += '\x15n\r';
          this.lastWasCR = true;
          i += 2;
          continue;
        }
        if (c2 === '\r' || c2 === '\n') { // Alt+Enter (mode izin: tetap menjawab)
          out += this.multiline ? NL : '\r';
          this.lastWasCR = false;
          i += 2;
          continue;
        }
        if (c2 === '[') {
          const m = /^\x1b\[[0-9;?]*[A-Za-z~]/.exec(rest);
          if (!m) {
            if (/^\x1b\[[0-9;?]*$/.test(rest)) { this.pending = rest; i = s.length; break; } // belum lengkap
            out += '\x1b'; i += 1; this.lastWasCR = false; continue;
          }
          out += m[0]; // panah/Home/End/dll: teruskan apa adanya
          this.lastWasCR = false;
          i += m[0].length;
          continue;
        }
        if (c2 === 'O') {
          if (rest.length < 3) { this.pending = rest; i = s.length; break; }
          out += rest.slice(0, 3);
          this.lastWasCR = false;
          i += 3;
          continue;
        }
        // Alt+key lain: teruskan pasangan apa adanya (binding readline).
        out += rest.slice(0, 2);
        this.lastWasCR = false;
        i += 2;
        continue;
      }
      i += 1;
      if (c === '\r') {
        this.lastWasCR = true;
        // Enter MANDIRI (chunk-nya hanya Enter) sesudah burst/IME
        // (temuan 15): dulu langsung jadi newline dan Enter manusia
        // tertelan. Sekarang ditahan seperti Enter kata-per-kata:
        // teks lanjutan cepat = newline tempelan, sunyi = kirim.
        const standaloneEnter = (s === '\r' || s === '\r\n') && !prefix;
        if (burstActive && !standaloneEnter) { out += this.multiline ? NL : ' '; continue; } // newline tempelan
        if (i === s.length && this.enabled && this.onFlush
          && (standaloneEnter && burstActive
            || this.burst.recentChars() >= (this.multiline ? ENTER_HOLD_MIN_CHARS : 1))) {
          // Mungkin newline tempelan kata-per-kata / per-baris
          // (temuan 14: "y\r" per baris tidak boleh menjawab izin
          // sebelum baris berikutnya membuktikan itu tempelan):
          // tahan sebentar, sunyi = Enter diteruskan apa adanya.
          this._heldEnter = true;
          this._heldEnterCount = 1;
          this._armHeldEnter();
          continue;
        }
        out += '\r';
        continue;
      }
      if (c === '\n') {
        if (this.lastWasCR) { this.lastWasCR = false; continue; } // pasangan \r\n Enter
        if (burstActive && !this.multiline) { out += ' '; continue; }
        out += this.multiline ? NL : '\n'; // Ctrl+J = newline manual
        continue;
      }
      this.lastWasCR = false;
      if (c === '\t' && (strongPaste || burstActive)) {
        out += this.multiline ? TAB : ' '; // tab tempelan bukan completer
        continue;
      }
      if (c < ' ' || c === '\x7f') {
        // Kontrol di chunk tempelan dibuang (temuan 15); kontrol
        // manusia sebagai chunk sendiri tetap diteruskan ke readline.
        if (strongPaste || (burstActive && s.length > 1)) continue;
        out += c;
        continue;
      }
      out += c;
    }
    if (capNote) out += (out && !out.endsWith(NL) ? NL : '') + capNote;
    if (this.pending && !this.inPaste) {
      // Esc/sequence menggantung: beri chunk lanjutan kesempatan tiba,
      // sesudah itu teruskan apa adanya (tombol Esc beneran).
      this._timer = setTimeout(() => {
        this._timer = null;
        const p = this.pending;
        this.pending = '';
        if (!p || !this.onFlush) return;
        // Esc tunggal menggantung di mode pertanyaan = tolak (di atas).
        if (!this.multiline && p === '\x1b') this.onFlush(this.enabled ? '\x15n\r' : '');
        else this.onFlush(this.enabled ? p : '');
      }, 30);
    }
    return this.enabled ? out : '';
  }

  _armHeldEnter() {
    if (this._heldTimer) clearTimeout(this._heldTimer);
    this._heldTimer = setTimeout(() => {
      this._heldTimer = null;
      if (!this._heldEnter) return;
      this._heldEnter = false;
      const n = this._heldEnterCount || 1;
      this._heldEnterCount = 0;
      if (this.onFlush) this.onFlush(this.enabled ? '\r'.repeat(n) : '');
    }, this.enterHoldMs);
  }
  _clearHeldEnter() {
    this._heldEnter = false;
    this._heldEnterCount = 0;
    if (this._heldTimer) { clearTimeout(this._heldTimer); this._heldTimer = null; }
  }

  _startPaste() {
    this.inPaste = true;
    this.pasteBuf = '';
    this.pasteDropped = 0;
    this.pasteTimedOut = false;
    this.lastWasCR = false;
    if (this._pasteTimer) clearTimeout(this._pasteTimer);
    // Penanda akhir tidak pernah tiba (terminal/PTY macet di tengah
    // paste): tutup sendiri, isi yang sudah terkumpul diteruskan dengan
    // penanda jujur lewat onFlush — input berikutnya tidak tertelan.
    this._pasteTimer = setTimeout(() => {
      this._pasteTimer = null;
      if (!this.inPaste) return;
      this.inPaste = false;
      this.pending = '';
      this.pasteTimedOut = true;
      const out = this._emitPaste();
      if (out && this.onFlush) this.onFlush(this.enabled ? out : '');
    }, this.pasteTimeoutMs);
  }

  _endPaste() {
    this.inPaste = false;
    this.lastWasCR = false;
    if (this._pasteTimer) { clearTimeout(this._pasteTimer); this._pasteTimer = null; }
  }

  // Tampung isi tempelan sampai batas ukuran; kelebihannya dibuang dan
  // dihitung supaya _emitPaste bisa menandai terpotong secara jujur
  // (memori tidak tumbuh tanpa batas, isi tidak hilang diam-diam).
  _appendPaste(body) {
    if (!body) return;
    const allowed = this.pasteMaxChars - this.pasteBuf.length;
    if (body.length <= allowed) { this.pasteBuf += body; return; }
    if (allowed > 0) this.pasteBuf += body.slice(0, allowed);
    this.pasteDropped += body.length - Math.max(0, allowed);
  }

  // Proses chunk saat di dalam paste. Penanda akhir menutup normal;
  // Ctrl+C dan Esc lepas (bukan awal CSI, mis. ANSI di tempelan) selalu
  // jalan keluar: paste dibuang dan sinyalnya diteruskan ke readline
  // (Ctrl+C = SIGINT REPL, Esc = Esc biasa), sisa chunk diproses normal.
  // Return { out, rest }: rest null = chunk habis, masih di dalam paste.
  _feedPaste(s) {
    let out = '';
    while (s.length) {
      const m = /(\x1b\[201~|\x03|\x1b(?![\[]))/.exec(s);
      if (!m) {
        // Simpan ekor yang mungkin awal penanda akhir/CSI terpotong chunk.
        const hold = Math.max(partialSuffix(s, PASTE_END), partialCsiSuffix(s));
        this._appendPaste(s.slice(0, s.length - hold));
        this.pending = hold ? s.slice(s.length - hold) : '';
        return { out, rest: null };
      }
      this._appendPaste(s.slice(0, m.index));
      if (m[1] === PASTE_END) {
        this._endPaste();
        out += this._emitPaste();
        return { out, rest: s.slice(m.index + PASTE_END.length) };
      }
      if (m[1] === '\x03') {
        this._endPaste();
        this.pasteBuf = '';
        this.pasteDropped = 0;
        return { out: out + '\x03', rest: s.slice(m.index + 1) };
      }
      // Esc lepas di ekor chunk: bisa tombol Esc, bisa penanda akhir yang
      // terpotong — beri chunk lanjutan kesempatan, sesudah itu Esc keluar.
      if (m.index === s.length - 1) {
        this.pending = '\x1b';
        this._timer = setTimeout(() => {
          this._timer = null;
          if (this.inPaste && this.pending === '\x1b') {
            this.pending = '';
            this._endPaste();
            this.pasteBuf = '';
            this.pasteDropped = 0;
            if (this.onFlush) this.onFlush(this.enabled ? '\x1b' : '');
          }
        }, 30);
        return { out, rest: null };
      }
      this._endPaste();
      this.pasteBuf = '';
      this.pasteDropped = 0;
      return { out: out + '\x1b', rest: s.slice(m.index + 1) };
    }
    return { out, rest: null };
  }

  _emitPaste(rawOverride) {
    // Cap berlaku juga tempelan MENTAH tanpa penanda (temuan 15):
    // dulu rawOverride lolos utuh berapa pun ukurannya.
    const rawFull = rawOverride !== undefined ? rawOverride : this.pasteBuf;
    const raw = rawFull.length > this.pasteMaxChars
      ? rawFull.slice(0, this.pasteMaxChars) : rawFull;
    const dropped = (rawOverride !== undefined ? 0 : this.pasteDropped) +
      (rawFull.length - raw.length);
    const timedOut = rawOverride !== undefined ? false : this.pasteTimedOut;
    this.pasteBuf = '';
    this.pasteDropped = 0;
    this.pasteTimedOut = false;
    if (!this.enabled) return ''; // tempelan saat menu lain aktif: buang
    let content = cleanPaste(raw);
    if (!this.multiline) {
      // Prompt izin satu baris: tempelan masuk sebagai satu baris
      // (newline jadi spasi), tidak menjawab sendiri berkali-kali.
      const one = content.replace(/[\n\t]+/g, ' ');
      return dropped > 0
        ? one + ` [tempelan terpotong: ${dropped} karakter dibuang, batas ${this.pasteMaxChars}]`
        : one;
    }
    const notes = [];
    if (dropped > 0) notes.push(`[tempelan terpotong: ${dropped} karakter dibuang, batas ${this.pasteMaxChars}]`);
    if (timedOut && (content || dropped > 0)) notes.push('[tempelan tidak tertutup: dipotong sesudah batas waktu]');
    if (notes.length) content = content ? content + '\n' + notes.join('\n') : notes.join('\n');
    if (!content) return '';
    const lines = content.replace(/\n+$/, '').split('\n').length;
    if (lines <= PASTE_INLINE_MAX_LINES && content.length <= PASTE_INLINE_MAX_CHARS) {
      return content.replace(/\n/g, NL).replace(/\t/g, TAB);
    }
    const token = `[tempelan ${lines} baris #${++this.pasteSeq}]`;
    this.pastes.set(token, content);
    // Token yang tidak pernah terkirim (dihapus dari baris input)
    // tidak menumpuk selamanya: simpan maks 20 token terakhir.
    while (this.pastes.size > 20) this.pastes.delete(this.pastes.keys().next().value);
    return token;
  }

  // Baris terkirim dari readline -> teks asli user: token tempelan besar
  // diekspansi, placeholder kembali jadi newline/tab.
  restore(line) {
    // Token tempelan SEKALI PAKAI (temuan 31): sesudah terkirim token
    // dihapus dari map — mengetik ulang token yang sama di pesan
    // berikut tidak mengekspansi isi lama lagi. Ekspansi satu lintasan:
    // isi tempelan yang kebetulan memuat teks token lain / placeholder
    // ⏎/␉ TIDAK diekspansi ulang (literal tetap literal).
    const s = String(line);
    const unplaceholder = (t) => t.split(NL).join('\n').split(TAB).join('\t');
    if (!this.pastes.size) return unplaceholder(s);
    const tokens = [...this.pastes.keys()].filter(t => s.includes(t));
    if (!tokens.length) return unplaceholder(s);
    const re = new RegExp(tokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
    let out = '';
    let last = 0;
    for (const m of s.matchAll(re)) {
      out += unplaceholder(s.slice(last, m.index));
      out += this.pastes.get(m[0]);
      this.pastes.delete(m[0]); // sekali kirim, habis
      last = m.index + m[0].length;
    }
    out += unplaceholder(s.slice(last));
    return out;
  }

  // Reset keadaan parser (menu lain mengambil alih stdin): tempelan yang
  // sedang berjalan dibatalkan, pending dibuang. Token tersimpan tetap
  // (baris input yang belum terkirim masih bisa memuatnya).
  reset() {
    this._clearHeldEnter();
    this.burst.reset();
    this._burstChars = 0;
    this._burstLastAt = 0;
    this._burstCapNoted = false;
    this.inPaste = false;
    this.pasteBuf = '';
    this.pasteDropped = 0;
    this.pasteTimedOut = false;
    this.pending = '';
    this.lastWasCR = false;
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (this._pasteTimer) { clearTimeout(this._pasteTimer); this._pasteTimer = null; }
  }
}

// Panjang suffix terpanjang dari s yang merupakan prefix dari marker
// (penanda akhir tempelan yang terpotong di batas chunk).
function partialSuffix(s, marker) {
  const max = Math.min(s.length, marker.length - 1);
  for (let n = max; n > 0; n--) {
    if (marker.startsWith(s.slice(s.length - n))) return n;
  }
  return 0;
}
// Suffix berupa CSI belum lengkap (mis. awal ANSI di tempelan).
function partialCsiSuffix(s) {
  const m = /\x1b\[[0-9;?]*$/.exec(s);
  return m ? m[0].length : 0;
}

module.exports = {
  InputTransformer, PasteBurst, cleanPaste, NL, TAB,
  PASTE_START, PASTE_END, PASTE_INLINE_MAX_LINES, PASTE_INLINE_MAX_CHARS,
  PASTE_MAX_CHARS, PASTE_TIMEOUT_MS,
  BURST_WINDOW_MS, BURST_MIN_CHARS, BURST_QUIET_MS, ENTER_HOLD_MS,
};
