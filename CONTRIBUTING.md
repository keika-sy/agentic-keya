# Berkontribusi

Terima kasih sudah mau membantu. Project ini kecil dan dijaga tetap
ringan: zero dependencies, Node.js builtins saja, dan jalan di
Node.js ≥ 13 (Termux). Detail pengembangan ada di
[docs/pengembangan.md](docs/pengembangan.md); halaman ini ringkasan
jalur kontribusinya.

## Sebelum mulai

- Baca [README](README.md) dan dokumen topik yang relevan di `docs/`
  (fitur, keamanan, arsitektur) supaya perubahanmu sejalan dengan
  keputusan yang sudah diambil, termasuk yang sengaja tidak dibuat
  di [docs/roadmap.md](docs/roadmap.md).
- Untuk perubahan besar (fitur baru, ganti perilaku izin/trust,
  menaikkan syarat Node), buka issue dulu untuk dibahas. Perbaikan
  bug dan dokumentasi boleh langsung pull request.

## Menjalankan test dan lint

```sh
npm test        # suite node:test (Node modern)
npm run lint    # node --check semua file + aturan sederhana, zero-deps
```

Suite yang sama juga harus hijau di Node 13 lewat runner khusus
(`scripts/test-node13.js`, lihat docs/pengembangan.md) — CI
menjalankannya untuk setiap push dan pull request. Jangan memakai
API Node yang lebih baru dari 13 tanpa shim di `lib/compat.js`.

## Aturan main

- **Zero dependencies tetap.** Tidak ada paket npm baru, termasuk
  devDependency untuk test/lint.
- **Test untuk perilaku baru.** Perbaikan bug disertai test yang
  gagal sebelum perbaikan; klaim dokumentasi yang bisa basi
  (versi, kunci config, contoh command) dijaga test konsistensi.
- **Dokumentasi ikut berubah.** Fitur/perilaku yang berubah
  diperbarui di `docs/` pada perubahan yang sama, dan entri
  [CHANGELOG.md](CHANGELOG.md) ditulis untuk versi berikutnya.
- **Pesan commit** mengikuti conventional commits berbahasa
  Indonesia, contoh dan alasannya di docs/pengembangan.md.
- **Keamanan tidak dilonggarkan diam-diam.** Perubahan pada gate
  izin, trust project, penyaringan env, atau batas path harus
  disebut eksplisit di deskripsi pull request beserta alasannya.

## Melaporkan bug

Sebutkan versi (`keya --version`), versi Node (`node --version`),
platform (Termux/Linux), langkah reproduksi, dan keluaran persisnya.
Jangan tempel API key atau isi `~/.keya/config.json` — API key tidak
pernah dibutuhkan untuk laporan.
