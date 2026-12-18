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

## Pesan commit

Riwayat commit tampil publik, jadi pesannya mengikuti conventional
commits: `<type>: <deskripsi jelas>` atau `<type>(<scope>): ...`
bila scope membantu. Type yang dipakai: `feat`, `fix`, `docs`,
`refactor`, `test`, `chore`, `perf`, `style`. Deskripsi Bahasa
Indonesia, spesifik menyebut perubahan — bukan judul kasual, bukan
daftar fitur dipisah titik koma, tanpa nomor versi dan jumlah suite
(itu tempatnya changelog). Badan commit 2–5 kalimat alasan/dampak
bila perlu, panjangnya mengikuti besar perubahan.

Contoh:

```text
feat: dukungan Node.js 13 dengan shim fetch
feat(models): picker lintas provider
fix(trust): pemberitahuan awal diringkas satu baris
docs: README landing page dan dokumentasi terpisah
```

Yang dihindari: judul santai yang tidak menjelaskan isi
("Tombol kembali ke atas kebanyakan"), pola templated
"vX.Y.Z — daftar fitur; suite N", kata sifat promosi, dan frasa
generik yang bisa ditempel ke project apa pun.


