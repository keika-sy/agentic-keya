'use strict';
// Notifikasi Termux (v0.9.0): bunyi/getar sesudah giliran selesai lewat
// termux-notification + termux-vibrate (Termux:API), bila tersedia.
// Semua kegagalan DIABAIKAN TOTAL — notifikasi tidak boleh pernah
// mengganggu atau menggagalkan chat. Zero deps: cek PATH manual pakai fs.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { childEnv } = require('./env');

function findCmd(name, env = process.env) {
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const p = path.join(d, name);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
  }
  return null;
}

function hasTermuxNotify(env = process.env) {
  return !!findCmd('termux-notification', env);
}

// Resolusi status notifikasi: env KEYA_NOTIFY=0/1 menang atas segalanya;
// lalu config store.notify (boolean eksplisit dari /notify); terakhir
// default otomatis: ON hanya bila termux-notification terdeteksi di PATH.
function notifyEnabled(storeNotify, env = process.env) {
  if (env.KEYA_NOTIFY === '0') return false;
  if (env.KEYA_NOTIFY === '1') return true;
  if (typeof storeNotify === 'boolean') return storeNotify;
  return hasTermuxNotify(env);
}

// Kirim notifikasi (fire-and-forget). content dipotong ringkas.
function notify(title, content) {
  try {
    const bin = findCmd('termux-notification');
    if (bin) {
      try { execFile(bin, ['--title', String(title), '--content', String(content).slice(0, 120)], { env: childEnv() }, () => {}); } catch {}
    }
    const vib = findCmd('termux-vibrate');
    if (vib) {
      try { execFile(vib, ['-d', '120'], { env: childEnv() }, () => {}); } catch {}
    }
  } catch {}
}

module.exports = { findCmd, hasTermuxNotify, notifyEnabled, notify };
