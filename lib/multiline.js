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
  constructor({ onFlush = null } = {}) {
    this.onFlush = onFlush;
    this.enabled = true;    // false selama menu raw-mode lain pegang stdin
    this.multiline = true;  // false selama prompt izin/tanya-lanjut
    this.inPaste = false;
    this.pasteBuf = '';
    this.pending = '';      // sisa chunk: escape sequence belum lengkap
    this.lastWasCR = false; // \n tepat sesudah \r = pasangan Enter, telan
    this.pastes = new Map(); // token ringkasan -> isi tempelan asli
    this.pasteSeq = 0;
    this._timer = null;
  }

  // Hasilkan output untuk satu chunk stdin (string). Boleh ''.
  feed(chunk) {
    let s = this.pending + String(chunk);
    this.pending = '';
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    let out = '';
    while (s.length) {
      if (this.inPaste) {
        const end = s.indexOf(PASTE_END);
        if (end < 0) {
          // Simpan ekor yang mungkin awal penanda akhir terpotong chunk.
          const keep = partialSuffix(s, PASTE_END);
          this.pasteBuf += s.slice(0, s.length - keep);
          this.pending = keep ? s.slice(s.length - keep) : '';
          s = '';
          break;
        }
        this.pasteBuf += s.slice(0, end);
        s = s.slice(end + PASTE_END.length);
        this.inPaste = false;
        out += this._emitPaste();
        continue;
      }
      const c = s[0];
      if (c === '\x1b') {
        if (s.startsWith(PASTE_START)) {
          s = s.slice(PASTE_START.length);
          this.inPaste = true;
          this.pasteBuf = '';
          this.lastWasCR = false;
          continue;
        }
        if (s.startsWith(PASTE_END)) { s = s.slice(PASTE_END.length); continue; } // penanda akhir nyasar
        if (s.length === 1) { this.pending = s; s = ''; break; } // Esc / awal sequence terpotong
        const c2 = s[1];
        if (c2 === '\r' || c2 === '\n') { // Alt+Enter
          out += this.multiline ? NL : '\r';
          this.lastWasCR = false;
          s = s.slice(2);
          continue;
        }
        if (c2 === '[') {
          const m = /^\x1b\[[0-9;?]*[A-Za-z~]/.exec(s);
          if (!m) {
            if (/^\x1b\[[0-9;?]*$/.test(s)) { this.pending = s; s = ''; break; } // belum lengkap
            out += '\x1b'; s = s.slice(1); this.lastWasCR = false; continue;
          }
          out += m[0]; // panah/Home/End/dll: teruskan apa adanya
          this.lastWasCR = false;
          s = s.slice(m[0].length);
          continue;
        }
        if (c2 === 'O') {
          if (s.length < 3) { this.pending = s; s = ''; break; }
          out += s.slice(0, 3);
          this.lastWasCR = false;
          s = s.slice(3);
          continue;
        }
        // Alt+key lain: teruskan pasangan apa adanya (binding readline).
        out += s.slice(0, 2);
        this.lastWasCR = false;
        s = s.slice(2);
        continue;
      }
      s = s.slice(1);
      if (c === '\r') { out += '\r'; this.lastWasCR = true; continue; }
      if (c === '\n') {
        if (this.lastWasCR) { this.lastWasCR = false; continue; } // pasangan \r\n Enter
        out += this.multiline ? NL : '\n'; // Ctrl+J = newline manual
        continue;
      }
      this.lastWasCR = false;
      out += c;
    }
    if (this.pending && !this.inPaste) {
      // Esc/sequence menggantung: beri chunk lanjutan kesempatan tiba,
      // sesudah itu teruskan apa adanya (tombol Esc beneran).
      this._timer = setTimeout(() => {
        this._timer = null;
        const p = this.pending;
        this.pending = '';
        if (p && this.onFlush) this.onFlush(this.enabled ? p : '');
      }, 30);
      if (this._timer.unref) this._timer.unref();
    }
    return this.enabled ? out : '';
  }

  _emitPaste() {
    const raw = this.pasteBuf;
    this.pasteBuf = '';
    if (!this.enabled) return ''; // tempelan saat menu lain aktif: buang
    const content = cleanPaste(raw);
    if (!content) return '';
    const lines = content.replace(/\n+$/, '').split('\n').length;
    if (lines <= PASTE_INLINE_MAX_LINES && content.length <= PASTE_INLINE_MAX_CHARS) {
      return content.replace(/\n/g, NL).replace(/\t/g, TAB);
    }
    const token = `[tempelan ${lines} baris #${++this.pasteSeq}]`;
    this.pastes.set(token, content);
    return token;
  }

  // Baris terkirim dari readline -> teks asli user: token tempelan besar
  // diekspansi, placeholder kembali jadi newline/tab.
  restore(line) {
    let s = String(line);
    for (const [token, content] of this.pastes) {
      if (s.includes(token)) s = s.split(token).join(content);
    }
    return s.split(NL).join('\n').split(TAB).join('\t');
  }

  // Reset keadaan parser (menu lain mengambil alih stdin): tempelan yang
  // sedang berjalan dibatalkan, pending dibuang. Token tersimpan tetap
  // (baris input yang belum terkirim masih bisa memuatnya).
  reset() {
    this.inPaste = false;
    this.pasteBuf = '';
    this.pending = '';
    this.lastWasCR = false;
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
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

module.exports = {
  InputTransformer, cleanPaste, NL, TAB,
  PASTE_START, PASTE_END, PASTE_INLINE_MAX_LINES, PASTE_INLINE_MAX_CHARS,
};
