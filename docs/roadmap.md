# Roadmap & status

Kembali ke [README](../README.md).

## Status

Agentic Keya dipakai harian di Termux dan Linux, versi 0.29.4, suite
test 441 hijau. Fitur di [docs/fitur.md](fitur.md) adalah yang sudah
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

## Berikutnya

Belum ada janji fitur berikutnya. Perubahan berikutnya dicatat di
[CHANGELOG](../CHANGELOG.md) saat benar-benar rilis.
