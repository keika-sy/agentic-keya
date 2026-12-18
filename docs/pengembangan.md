# Pengembangan

Cara menjalankan test dan konvensi project. Kembali ke [README](../README.md).

## Pengembangan & test

```sh
npm test
```

Suite `node:test` bawaan Node — tanpa framework tambahan. Cakupannya
antara lain guard path & symlink, undo/revert + konflik, config, diff,
`@file`, hardening (abort, timeout, regex katastrofik, batas ukuran file),
kotak & tree, wizard/menu provider, markdown, dan animasi menulis.
Test memakai folder temp dan mock provider lokal; tidak menyentuh
`~/.keya` asli dan tidak butuh jaringan.


