#!/usr/bin/env sh
# Agentic Keya — installer Termux + Linux.
# Shebang env: di Linux /usr/bin/env ada; di Termux termux-exec
# menulis ulang /usr/bin/env ke $PREFIX/bin/env (mekanisme yang sama
# yang dipakai bin/keya.js). Syarat Node sama dengan engines di
# package.json: >= 13.
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  if [ -n "$PREFIX" ] && [ -d "$PREFIX" ] && command -v pkg >/dev/null 2>&1; then
    echo "[keya] Termux terdeteksi: $PREFIX — memasang nodejs..."
    pkg install -y nodejs
  else
    echo "Node.js belum terpasang. Pasang Node.js >= 13 dulu, lalu jalankan lagi ./install.sh" >&2
    exit 1
  fi
fi

NODE_MAJOR=$(node --version | sed 's/^v//' | cut -d. -f1)
case "$NODE_MAJOR" in
  ''|*[!0-9]*)
    echo "Versi Node.js tidak terbaca: $(node --version)" >&2
    exit 1
    ;;
esac
if [ "$NODE_MAJOR" -lt 13 ]; then
  echo "Node.js $(node --version) terlalu lama — Agentic Keya butuh Node.js >= 13." >&2
  exit 1
fi
echo "[keya] Node.js $(node --version) OK (>= 13). Install global via npm..."
npm install -g .
echo "[keya] Selesai. Jalankan: keya"
