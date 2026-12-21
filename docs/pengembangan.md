# Pengembangan

Cara menjalankan test dan konvensi project. Kembali ke [README](../README.md).
Jalur kontribusi ringkasnya ada di [CONTRIBUTING.md](../CONTRIBUTING.md).

## Test

```sh
npm test
npm run lint
npm run test:coverage   # opsional, Node modern saja (zero-deps)
```

Suite `node:test` bawaan Node — tanpa framework tambahan.
`test:coverage` memakai `--experimental-test-coverage` bawaan
Node modern (tidak tersedia di Node 13, bukan gerbang CI). Cakupannya
antara lain guard path & symlink, undo/revert + konflik, config, diff,
`@file`, hardening (abort, timeout, regex katastrofik, batas ukuran file),
kotak & tree, wizard/menu provider, markdown, animasi menulis, dan
konsistensi dokumentasi (versi, kunci config, contoh command, klaim
Node di `install.sh` dijaga terhadap kode). Test memakai folder temp
dan mock provider lokal; tidak menyentuh `~/.keya` asli dan tidak
butuh jaringan.

Node 13 tidak punya `node:test`, jadi suite yang sama dijalankan
lewat runner khusus yang mengarahkan `node:test` ke shim pengumpul
dan menjalankan tiap file test di proses anak sendiri:

```sh
/path/ke/node13/bin/node scripts/test-node13.js            # semua
/path/ke/node13/bin/node scripts/test-node13.js consistency  # filter nama file
```

CI menjalankan keduanya: suite modern di Node 18/20/22 dan suite
penuh di Node 13 lewat runner itu. Perubahan yang hanya hijau di
Node modern belum selesai.

`npm run lint` adalah lint ringan zero-dependencies
(`scripts/lint.js`): `node --check` untuk semua file di `bin/`,
`lib/`, `scripts/`, `test/`, plus aturan sederhana yang memang
dijaga repo ini (`'use strict';` di awal file, newline akhir file,
tanpa tab, tanpa spasi menggantung, tanpa pernyataan debug).
Bukan formatter — gaya kode mengikuti file di sekitarnya.

## Dukungan Node 13

Syarat Node ≥ 13 dijaga shim `lib/compat.js` (fetch,
AbortController, UUID, `rmSync` bila bawaan tidak ada) dan runner
test di atas. Kriteria kapan dukungan ini boleh diakhiri (sunset)
tertulis di [docs/roadmap.md](roadmap.md#kriteria-sunset-node-13):
selama masih ada pengguna nyata, shim masih cukup, dan CI Node 13
hijau tanpa pengecualian. Menaikkan syarat Node adalah perubahan
breaking dan harus menyentuh `engines`, `install.sh`, README, dan
CHANGELOG dalam rilis yang sama.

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
