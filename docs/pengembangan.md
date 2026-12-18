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

Riwayat commit itu tampil publik, jadi tulis seperti pemilik project
yang menjelaskan ke dirinya minggu depan: apa yang berubah dan
kenapa, spesifik, Bahasa Indonesia santai tapi jelas. Panjangnya
bebas mengikuti besar perubahan — commit kecil ya pendek saja,
commit besar boleh beberapa kalimat. Tidak perlu menyebut nomor
versi dan jumlah suite di setiap commit; itu tempatnya changelog.

Yang dihindari: pola templated yang sama terus-menerus, daftar fitur
dipisah titik koma seperti katalog, kata sifat promosi ("modern",
"profesional", "lengkap"), dan frasa paralel generik yang bisa
ditempel ke project apa pun.

Kurang enak:

```text
v0.29.7 — README lima pola referensi modern: demo visual, daftar
isi, diagram, topics, back-to-top; suite 441
```

Lebih enak:

```text
README dapat demo terminal animasi, tombol kembali ke atas ikut

Demo-nya dari teks renderer asli biar yang dilihat orang sama
dengan yang jalan di HP.
```

Commit lama tidak ditulis ulang. Konvensi ini berlaku mulai sekarang.


