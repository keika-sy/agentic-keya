# Roadmap & status

Kembali ke [README](../README.md).

## Status

Agentic Keya dipakai harian di Termux dan Linux, versi 0.33.0, suite
test 540 hijau. Fitur di [docs/fitur.md](fitur.md) adalah yang sudah
jalan dan teruji; yang belum terbukti di HP pengguna tidak diklaim
selesai.

## Keputusan yang disengaja

- Tidak ada preset provider bawaan. Endpoint, API key, dan model
  ditentukan pengguna sendiri lewat wizard.
- Zero dependencies dipertahankan: hanya Node.js builtins dan
  `fetch` bawaan, supaya install di HP tetap ringan.
- File project pihak ketiga dua lapis: item prompt (command, rule,
  agent, skill, instruksi) bawaan langsung aktif; hook/server MCP
  (eksekusi) wajib izin per hash. Mode ketat untuk semua item
  tersedia di `/trust ketat`.
- Klik mouse untuk membuka diff tidak dibuat: di Termux itu merusak
  seleksi teks dan scroll sentuh. Penggantinya `/expand`.
- Harga uang tidak ditampilkan di `/cost` karena tarif tiap
  model/provider tidak diketahui keya.

## Kriteria sunset Node 13

Dukungan Node.js ≥ 13 dipertahankan selama ketiganya benar:

1. Masih ada pengguna nyata di Node 13 (Termux lama yang tidak bisa
   naik versi), bukan sekadar "mungkin ada".
2. Shim di `lib/compat.js` dan runner `scripts/test-node13.js` masih
   cukup — tidak ada fitur inti yang terpaksa ditahan atau ditulis
   dua kali karenanya.
3. CI Node 13 masih hijau tanpa pengecualian khusus yang menutupi
   kegagalan sungguhan.

Sunset dipertimbangkan bila salah satunya gugur, misalnya binary
Node 13 resmi tidak lagi bisa diunduh CI, atau API yang dibutuhkan
fitur inti tidak punya shim yang jujur. Sunset adalah perubahan
breaking: syarat naik disebut di CHANGELOG dan README pada rilis
yang sama, `engines` di `package.json` dan cek `install.sh` ikut
naik, dan versi terakhir yang mendukung Node 13 disebut eksplisit
supaya pengguna lama tahu harus berhenti di mana. Detail teknisnya
di [docs/pengembangan.md](pengembangan.md).

## Berikutnya

Belum dibangun (jujur, bukan janji tanggal):

- MCP HTTP: OAuth dan stream GET server-initiated (notifikasi dari
  server di luar request) belum didukung; yang jalan adalah
  streamable HTTP request/response (JSON/SSE) + session id.
- Tool `todo` hidup per sesi/giliran, belum persisten antar sesi.
- `/sessions ekspor` mengekspor sesi aktif; ekspor sesi tersimpan
  tertentu dari picker belum ada.
- Parameter provider (`temperature`/`maxTokens`/`topP`) diatur manual
  di config; wizard/menu provider belum punya UI untuknya.
- Pemberitahuan versi baru hanya di REPL simpel, belum di dashboard
  dan mode `run`.

Perubahan berikutnya dicatat di [CHANGELOG](../CHANGELOG.md) saat
benar-benar rilis.
