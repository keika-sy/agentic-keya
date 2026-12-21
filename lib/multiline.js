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
  constructor({ onFlush = null, pasteMaxChars = PASTE_MAX_CHARS, pasteTimeoutMs = PASTE_TIMEOUT_MS } = {}) {
    this.onFlush = onFlush;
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
  }

  // Hasilkan output untuk satu chunk stdin (string). Boleh ''.
  feed(chunk) {
    // Indeks berjalan, bukan slice per karakter: chunk besar (tempel
    // tanpa bracketed paste / kiriman PTY) tidak lagi menyalin sisa
    // string tiap karakter — biaya linear di semua mesin JS, dan
    // sliced-string tidak menahan seluruh chunk di memori.
    const s = this.pending + String(chunk);
    this.pending = '';
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    let out = '';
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
        if (!p || !this.onFlush) return;
        // Esc tunggal menggantung di mode pertanyaan = tolak (di atas).
        if (!this.multiline && p === '\x1b') this.onFlush(this.enabled ? '\x15n\r' : '');
        else this.onFlush(this.enabled ? p : '');
      }, 30);
    }
    return this.enabled ? out : '';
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

  _emitPaste() {
    const raw = this.pasteBuf;
    const dropped = this.pasteDropped;
    const timedOut = this.pasteTimedOut;
    this.pasteBuf = '';
    this.pasteDropped = 0;
    this.pasteTimedOut = false;
    if (!this.enabled) return ''; // tempelan saat menu lain aktif: buang
    let content = cleanPaste(raw);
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
  InputTransformer, cleanPaste, NL, TAB,
  PASTE_START, PASTE_END, PASTE_INLINE_MAX_LINES, PASTE_INLINE_MAX_CHARS,
  PASTE_MAX_CHARS, PASTE_TIMEOUT_MS,
};
