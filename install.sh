#!/data/data/com.termux/files/usr/bin/sh
# Agentic Keya — installer Termux
set -e
cd "$(dirname "$0")"

if [ -n "$PREFIX" ] && [ -d "$PREFIX" ] && command -v pkg >/dev/null 2>&1; then
  echo "[keya] Termux terdeteksi: $PREFIX"
  command -v node >/dev/null 2>&1 || pkg install -y nodejs
  node --version
  echo "[keya] Install global via npm..."
  npm install -g .
  echo "[keya] Selesai. Jalankan: keya"
else
  echo "Bukan Termux (atau pkg tidak ada). Install manual:"
  echo "  1. Pastikan Node.js >= 18:  node --version"
  echo "  2. Di folder ini:           npm install -g ."
  echo "     atau tanpa install:      node bin/keya.js"
fi
