'use strict';
// Satu sumber daftar tema (v0.32.0): nama + palet peran UI + gradasi.
// Sebelumnya daftar nama diduplikasi di lib/config.js (THEME_NAMES)
// dan lib/ui.js (THEMES) — menambah tema di satu tempat membuat
// tempat lain menolak/mengabaikannya diam-diam. Palet syntax
// highlighting per tema tetap di lib/highlight.js (kebutuhan beda),
// tapi kuncinya wajib subset nama di sini.
const THEME_NAMES = ['default', 'matrix', 'mono', 'sunset'];
// role: accent (prompt/header/inline code), warn (izin/tool), ok,
// error, string, keyword, number
const PALETTES = {
  default: { accent: '36', warn: '33', ok: '32', error: '31', string: '33', keyword: '1;36', number: '35' },
  matrix: { accent: '32', warn: '32', ok: '32', error: '1;32', string: '32', keyword: '1;32', number: '32' },
  mono: { accent: '', warn: '', ok: '', error: '', string: '', keyword: '1', number: '' },
  sunset: { accent: '38;5;208', warn: '38;5;214', ok: '38;5;214', error: '38;5;203', string: '38;5;220', keyword: '1;38;5;208', number: '38;5;209' },
};
// Gradasi per-karakter mengikuti tema (kode 256-warna). mono = null
// (bold saja, tanpa warna).
const GRADIENTS = {
  default: [51, 45, 39, 33, 27, 63, 99, 135], // cyan -> biru -> ungu
  matrix: [154, 118, 82, 46, 40, 34, 28], // hijau muda -> hijau tua
  sunset: [226, 220, 214, 208, 202, 196], // kuning -> oranye -> merah
  mono: null,
};
module.exports = { THEME_NAMES, PALETTES, GRADIENTS };
