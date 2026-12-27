# Keamanan

Model izin dan batas keamanan Agentic Keya. Kembali ke [README](../README.md).

## Mode izin

| Mode | Perilaku |
|---|---|
| `ask` (bawaan REPL, tanya dulu) | `write_file` / `edit_file` / `bash` / web / baca file rahasia minta izin dulu: `[y] ya sekali ini · [n] tidak · [a] auto sesi ini` — `a` hanya auto untuk kategori tool itu (web/tulis/bash/install/todo/mcp/rahasia) — khusus bash, auto berarti shell penuh tanpa tanya (bisa membaca file rahasia, menulis di luar project, mengubah hook/config; kategori lain tetap ditanya tapi shell bisa menembusnya) sampai keya keluar, kategori lain tetap ditanya; konfirmasi sekali-jalan (trust, rollback, hapus) hanya `[y]/[n]` |
| `--plan` | Project tidak diubah: write/edit/bash/`todo` ditolak; web + baca file rahasia minta izin (non-interaktif ditolak) |
| `--yolo` | Tanpa izin, shell penuh: semua tool langsung jalan — termasuk baca file rahasia (`.env`/kunci terkirim ke provider tanpa ditanya) |
| `run` non-interaktif | Write/bash ditolak kecuali `--yolo` |

## Perlindungan per jalur

| Jalur | Perlindungan |
|---|---|
| Tool file (`read_file`/`write_file`/`edit_file`/`grep_search`/`@file`) | Terkunci folder project lewat `realpath` + validasi fd; file rahasia (`.env`, kunci, kredensial, `.keya/mcp.json`, `.git/config`, `.git-credentials`, `auth.json`, `*.ppk`/`*.ovpn`, `.docker/config.json`, `.kube/config`) minta izin kategori rahasia sendiri; `.env.example` dkk tetap bebas |
| `bash` / job background (`/bg`) / cek `/goal` | Gate izin sesuai mode (`plan` menolak, non-interaktif menolak tanpa `--yolo`); environment proses anak disaring dari pola rahasia (termasuk `PGPASSWORD`, `*_PAT`/`*_PASS`/`*_PWD`, URI database, proxy berkredensial; `PWD` dan proxy tanpa kredensial tetap diteruskan), pengecualian eksplisit `KEYA_ENV_ALLOW`/`envAllow`; di luar guard path — perintah yang kamu izinkan adalah shell penuh |
| Hook project (`.keya/hooks.json`) | Eksekusi pihak ketiga: wajib izin terpisah sekali per hash isi sebelum jalan, di mode bawaan maupun ketat; `plan` tidak menjalankannya; payload stdin teredaksi, environment tanpa kunci API |
| Server MCP project (`.keya/mcp.json`) | Eksekusi pihak ketiga: wajib izin terpisah sekali per hash entri sebelum di-start/dihubungi (stdio maupun streamable HTTP; header HTTP ikut di-hash, tokennya tidak disimpan), di mode bawaan maupun ketat; `plan` tidak men-start; environment allowlist dasar + `env` eksplisit config, tanpa kunci API provider; redirect HTTP ditolak supaya header tidak diteruskan ke host lain; OAuth (`"oauth": true` + `/mcp login`) hanya sesudah trust itu — discovery/PKCE/refresh/revokasi tidak mengirim request apa pun sebelum izin per hash, token tersimpan 0600 di `~/.keya/mcp-oauth.json` di luar repo, endpoint OAuth wajib https kecuali loopback dan menolak IP privat literal |
| Item prompt project (command/rule/agent/skill/instruksi) | Bawaan langsung aktif (bukan eksekusi); mode ketat (`/trust ketat`) mewajibkan izin per hash juga untuk item ini; yang dimatikan tidak aktif di mode mana pun |
| Subagent | Allowlist tool definisi (tanpa definisi = read-only), kedalaman maks 1, gate izin induk berlaku, mode `plan` diwarisi; definisi project ber-tool berbahaya (`bash`/`write_file`/`edit_file`/`multi_edit`/`install_skill`/`todo`/MCP) atau pengalih provider/model wajib izin spawn eksplisit per hash |
| Web (`web_search`/`web_fetch`) | Gate izin kategori web; anti-SSRF + redirect tervalidasi; query/URL terkirim ke mesin pencari/situs tujuan |
| Config (`~/.keya/config.json`) | Mode `0600`, direktori `0700`, tulis atomik di bawah lock; config rusak tidak pernah ditimpa; kunci API tidak pernah ditampilkan utuh |
| `/doctor` | Tidak mengubah file/config apa pun dan tidak men-start server MCP; tapi ia menghubungi provider (`GET /models`) dan menjalankan `git --version` — jadi bukan tanpa efek jaringan sama sekali |
| Redirect provider | Hanya same-origin yang diikuti (maks 5 hop); redirect lintas origin ditolak — body request (prompt) dan kunci API tidak diteruskan ke host yang tidak kamu pilih. Pasang alamat tujuan langsung di config bila sah |
| Failover provider (`fallbackProviders`) | Hanya gangguan transien (408/425/429/5xx/jaringan) sesudah retry habis; cadangan memakai baseURL/model/**kunci miliknya sendiri** — kunci provider utama (termasuk `KEYA_API_KEY` dari env) tidak pernah dikirim ke alamat cadangan; `activeProvider` config tidak ditimpa, pindah hanya sisa giliran dan selalu dengan catatan terlihat; percakapan yang sama terkirim ke provider cadangan (itu inti failover — atur hanya provider yang kamu percaya) |
| Antre offline (`~/.keya/queue.json`) | Isi prompt tersimpan lokal mode `0600` + tulis atomik, hanya dikirim ke provider saat prompt akhirnya jalan; prompt folder lain tidak dijalankan otomatis dari folder yang salah; probe `GET /models` berkala backoff (tanpa isi percakapan); batal kapan pun lewat `/queue batal` |

- **Batas project** — semua tool file dikunci ke direktori kerja saat ini;
  target diselesaikan lewat `realpath`, jadi symlink yang menunjuk keluar
  tetap ditolak. Validasi diulang pada file yang benar-benar terbuka
  (fd, sebelum isi dibaca atau file dipotong untuk ditulis), jadi
  symlink yang ditukar di tengah jalan pun tertangkap. Sisa jujur:
  tanpa `/proc` (di luar Linux/Termux) pembuatan file baru masih punya
  jendela race kecil pada folder induk, dan `bash`/MCP/hook yang sudah
  kamu izinkan memang di luar guard ini.
- **File rahasia project** — `.env` (selain `.env.example` dkk), kunci
  (`*.pem`/`*.key`/`id_ed25519`/`*.ppk` dkk), kredensial, `.git/config`
  (remote bertoken), `.git-credentials`, `auth.json`, `*.ovpn`,
  `.docker/config.json`, `.kube/config`, dan `.keya/mcp.json`
  tidak dibaca diam-diam: `read_file`/`grep_search` ke file itu minta
  izin kategori **rahasia** sendiri (mode `plan` ikut minta, pipa
  menolak, `--yolo` langsung jalan), grep umum melewatinya dengan
  catatan, lampiran `@.env` ditolak, dan diff git (`git_diff`,
  `/review`, measurement swarm) mengecualikan file rahasia dari
  diff-nya dengan catatan — isinya tidak terkirim diam-diam,
  termasuk rename rahasia ke nama netral. Isi yang kamu izinkan
  tetap terkirim ke provider — izin itu keputusanmu.
- **Preview sebelum setuju** — gate izin menampilkan diff perubahan
  (maks 200 baris, dengan peringatan jujur bila terpotong).
- **Config terproteksi** — `~/.keya/config.json` ditulis mode `0600`,
  direktorinya `0700`; kunci API tidak pernah ditampilkan utuh di mana pun.
  Config yang JSON-nya valid tapi bukan objek (atau `providers` rusak)
  ditolak dengan pesan jelas dan tidak pernah ditimpa; field tak dikenal
  (mis. dari versi lebih baru) dipertahankan saat simpan.
- **Trust project dua lapis** — command/rule/agent/skill di `.keya/`
  project plus `AGENTS.md`/`KEYA.md` adalah prompt pihak ketiga:
  secara bawaan **langsung aktif** (pilihan pemilik supaya awalan
  startup bersih), jadi instruksi repo asing ikut membentuk perilaku
  model — tetap jangan asal buka repo yang tidak kamu kenal. Hooks
  dan server MCP project adalah kode pihak ketiga yang benar-benar
  dijalankan: mereka **selalu wajib izin eksplisit sekali per hash
  isi** sebelum jalan/di-start, di mode bawaan maupun ketat; prompt
  ringkas satu baris muncul saat pertama dipakai, isi berubah =
  tanya lagi, pipa/non-interaktif tidak menjalankannya sama sekali.
  Pengelolaan keduanya ada di `/trust`: daftar + status, matikan per
  item/semua (`/trust matikan <jenis>/<nama>`), nyalakan lagi, atau
  mode ketat (`/trust ketat`, config `trustProject: false`, env
  `KEYA_TRUST_PROJECT=0`) yang mewajibkan izin per hash juga untuk
  item prompt. Catatan izin di `~/.keya/trust.json` (mode `0600`).
  Item yang dimatikan tidak aktif di mode mana pun. Symlink keluar
  folder selalu ditolak. Mode `plan` tidak mengubah project: hook
  tidak dieksekusi dan server MCP tidak di-start, apa pun isi
  command/rule/agent-nya, dan diwarisi subagent; web + baca file
  rahasia tetap minta izin dan `todo` ditolak (mutasi persisten).
- **Subagent terbatas** — tool anak dibatasi allowlist definisi (tanpa
  definisi = read-only), `spawn_agent` dicabut dari anak (kedalaman
  maks 1), gate izin induk berlaku untuk anak.
- **MCP diperlakukan berbahaya** — tool server eksternal lewat gate
  izin tool tulis dan ditolak di mode `plan` (servernya pun tidak
  di-start di plan); server project yang belum diizinkan per hash
  atau dimatikan tidak di-start;
  environment server hanya
  variabel dasar + `env` eksplisit config, tanpa kunci API provider.
- **Worktree terisolasi** — subagent `isolation: "worktree"` bekerja
  di `.keya/worktrees/<nama>` (branch `keya/<nama>`), folder utama
  tidak disentuh dan tidak berpindah; penghapusan worktree kotor
  butuh `--force`, branch hanya hilang dengan `--branch`.
  `.keya`/`worktrees` symlink keluar project ditolak (realpath
  check di buat/daftar/hapus).
- **Hooks tidak membocorkan rahasia** — payload stdin hook berisi args
  ringkas (nilai besar dipotong, field rahasia disembunyikan) dan
  environment hook tanpa kunci API.
- **Zero dependencies** — tidak ada kode pihak ketiga yang ikut jalan;
  permukaan serangannya Node.js, provider yang kamu pilih, dan jalur
  keluar yang kamu izinkan di bawah.
- **Data lokal** — config, sesi, dan riwayat tinggal di perangkatmu.
  Yang dikirim keluar: request ke provider yang kamu konfigurasi
  (prompt + konteks + hasil tool giliran itu). Pengecualian yang
  memang mengakses jaringan atas izinmu: `web_search`/`web_fetch`
  (query/URL ke mesin pencari/situs tujuan), `install_skill` dari URL
  git (clone repo sumber, host publik saja — anti-SSRF; `SKILL.md`
  symlink ditolak tanpa membaca target), server MCP yang kamu konfigurasi, serta
  perintah `bash`/hook yang kamu izinkan — isi yang mereka kirim
  adalah tanggung jawab perintah/server itu sendiri.

> Mode `--yolo` mematikan semua gate izin, dan tool `bash` adalah
> **akses shell penuh** — setara menjalankan perintah sendiri sebagai
> user kamu. Batas project hanya berlaku untuk tool file, bukan untuk
> `bash`, dan `/undo` tidak mencakup perintah `bash`. Pakai `--yolo`
> hanya di project dan prompt yang kamu percaya.


