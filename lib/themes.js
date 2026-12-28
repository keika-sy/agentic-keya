'use strict';
// Satu sumber daftar tema (v0.32.0, diperluas v0.35.0): nama + palet
// peran UI + gradasi. Sebelumnya daftar nama diduplikasi di
// lib/config.js (THEME_NAMES) dan lib/ui.js (THEMES) — menambah tema
// di satu tempat membuat tempat lain menolak/mengabaikannya diam-diam.
// Palet syntax highlighting per tema tetap di lib/highlight.js
// (kebutuhan beda), tapi kuncinya wajib subset nama di sini.
//
// Urutan picker: bawaan dulu, lalu color theme v0.35.0 (mint, ungu,
// oranye, merah-muda), tema lama (matrix/mono/sunset) tetap valid
// supaya config lama tidak berubah arti. Semua aksen terang di atas
// latar gelap (256-warna); peran semantik (ok/warn/error) tetap
// hijau/kuning/merah di semua color theme supaya status tidak tertukar
// dengan aksen — diff pun tetap hanya simbol +/− yang berwarna.
const THEME_NAMES = ['default', 'mint', 'ungu', 'oranye', 'merah-muda', 'matrix', 'mono', 'sunset'];
// Label picker + keterangan satu frasa (picker /theme, /help).
const THEME_LABELS = {
  default: 'bawaan — cyan ke ungu',
  mint: 'mint — hijau mint terang',
  ungu: 'ungu — ungu terang',
  oranye: 'oranye — oranye terang',
  'merah-muda': 'merah muda — pink terang',
  matrix: 'matrix — hijau terminal',
  mono: 'mono — tanpa warna, tebal saja',
  sunset: 'sunset — kuning ke merah',
};
// Nama ramah yang diterima /theme + KEYA_THEME + config, dipetakan ke
// nama kanonis yang tersimpan.
const THEME_ALIASES = {
  bawaan: 'default',
  pink: 'merah-muda',
  'merahmuda': 'merah-muda',
  purple: 'ungu',
  orange: 'oranye',
};
function normalizeThemeName(name) {
  const n = String(name || '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (THEME_NAMES.includes(n)) return n;
  return THEME_ALIASES[n] || THEME_ALIASES[n.replace(/-/g, '')] || null;
}
// role: accent (prompt/header/inline code), warn (izin/tool), ok,
// error, string, keyword, number
const PALETTES = {
  default: { accent: '36', warn: '33', ok: '32', error: '31', string: '33', keyword: '1;36', number: '35' },
  mint: { accent: '38;5;86', warn: '38;5;220', ok: '38;5;48', error: '38;5;203', string: '38;5;159', keyword: '1;38;5;86', number: '38;5;216' },
  ungu: { accent: '38;5;141', warn: '38;5;220', ok: '38;5;114', error: '38;5;203', string: '38;5;189', keyword: '1;38;5;141', number: '38;5;216' },
  oranye: { accent: '38;5;208', warn: '38;5;214', ok: '38;5;114', error: '38;5;203', string: '38;5;222', keyword: '1;38;5;208', number: '38;5;209' },
  'merah-muda': { accent: '38;5;211', warn: '38;5;220', ok: '38;5;114', error: '38;5;196', string: '38;5;225', keyword: '1;38;5;211', number: '38;5;216' },
  matrix: { accent: '32', warn: '32', ok: '32', error: '1;32', string: '32', keyword: '1;32', number: '32' },
  mono: { accent: '', warn: '', ok: '', error: '', string: '', keyword: '1', number: '' },
  sunset: { accent: '38;5;208', warn: '38;5;214', ok: '38;5;214', error: '38;5;203', string: '38;5;220', keyword: '1;38;5;208', number: '38;5;209' },
};
// Gradasi per-karakter mengikuti tema (kode 256-warna). mono = null
// (bold saja, tanpa warna).
const GRADIENTS = {
  default: [51, 45, 39, 33, 27, 63, 99, 135], // cyan -> biru -> ungu
  mint: [159, 123, 87, 86, 48, 42], // mint pucat -> mint pekat
  ungu: [189, 183, 177, 141, 135, 99], // ungu pucat -> ungu pekat
  oranye: [229, 222, 215, 208, 202], // krem -> oranye -> oranye merah
  'merah-muda': [225, 218, 211, 205, 198], // pink pucat -> pink pekat
  matrix: [154, 118, 82, 46, 40, 34, 28], // hijau muda -> hijau tua
  sunset: [226, 220, 214, 208, 202, 196], // kuning -> oranye -> merah
  mono: null,
};
module.exports = { THEME_NAMES, THEME_LABELS, THEME_ALIASES, normalizeThemeName, PALETTES, GRADIENTS };
