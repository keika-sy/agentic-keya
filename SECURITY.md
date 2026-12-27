# Keamanan

## Melaporkan kerentanan

Laporkan lewat GitHub Security Advisories (tab **Security** →
**Report a vulnerability**) di repo ini, atau buka issue bila
detailnya tidak sensitif. Jangan sertakan kunci API, token, atau
isi config pribadimu di laporan — cukup langkah reproduksi dengan
data contoh.

Versi yang didukung perbaikan keamanan: rilis terbaru di branch
`main`. Paket npm bisa tertinggal dari `main`; catatan jujurnya ada
di README.

## Model kepercayaan

- **Item prompt project** (`.keya/commands|rules|agents|skills`,
  `AGENTS.md`/`KEYA.md`): bawaan aktif, bisa dimatikan per item
  lewat `/trust`; mode ketat (`/trust ketat` atau
  `KEYA_TRUST_PROJECT=0`) mewajibkan izin sekali per sidik isi
  (hash) sebelum aktif. Isi berubah = izin lagi.
- **Item eksekusi project** (`.keya/hooks.json`, server MCP di
  `.keya/mcp.json`): kode pihak ketiga yang benar-benar dijalankan
  atau dihubungi. Selalu wajib izin eksplisit sekali per sidik isi,
  di mode bawaan maupun ketat, dan tidak pernah jalan/di-start
  tanpa terminal interaktif. `/trust` menampilkan perintah hook
  dan command/URL MCP sebelum kamu menyetujui; nilai env/header
  tidak ditampilkan.
- **Gate izin tool**: tulis/edit/bash/install_skill/todo butuh izin
  di mode `ask`, ditolak di mode `plan`. File rahasia (`.env`,
  kunci privat, kredensial) butuh izin rahasia terpisah.
- **Kredensial**: config `~/.keya/config.json` mode `0600` di
  direktori `0700`; kunci API tidak pernah ditampilkan utuh,
  tidak diteruskan ke origin lain saat redirect, dan tidak masuk
  environment hook/server MCP. Token OAuth MCP tersimpan `0600`
  di `~/.keya/mcp-oauth.json`.
- **Jaringan**: `web_fetch`/`web_search` menolak alamat
  privat/lokal (anti-SSRF, termasuk hasil DNS dan redirect).
  Endpoint OAuth MCP wajib https (http hanya loopback) dan
  menolak IP privat literal.

## Di luar cakupan

- Provider/model yang kamu konfigurasi menerima prompt dan hasil
  tool yang kamu kirim — pilih provider yang kamu percaya.
- Perintah bash yang kamu izinkan (atau mode `yolo`) berjalan
  dengan hak user-mu; itu fungsi produknya, bukan kerentanan.
- Skill/agent/hook yang kamu pasang sendiri dari sumber yang kamu
  pilih adalah kode pihak ketiga atas keputusanmu.
