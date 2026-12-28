'use strict';
// Pemberitahuan versi baru (v0.32.1): cek registry npm maks sekali
// sehari, di latar, tidak pernah menghalangi/menggagalkan session.
// Matikan dengan updateCheck:false di config atau KEYA_UPDATE_CHECK=0.
// Cache ~/.keya/update-check.json {checkedAt, latest}; jaringan failed
// = diam (bukan peringatan), hasil cache basi tetap dipakai untuk
// pemberitahuan. Hanya versi lebih baru yang diberitahukan, satu lines.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fetch, AbortController, readTextCapped } = require('./compat');

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const REGISTRY_URL = 'https://registry.npmjs.org/agentic-keya/latest';

function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}

function cachePath(home) {
  return path.join(home || os.homedir(), '.keya', 'update-check.json');
}
function readCache(home) {
  try {
    const j = JSON.parse(fs.readFileSync(cachePath(home), 'utf8'));
    if (j && typeof j.checkedAt === 'number' && typeof j.latest === 'string') return j;
  } catch {}
  return null;
}
function writeCache(home, latest, now) {
  try {
    const file = cachePath(home);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify({ checkedAt: now, latest }) + '\n', { mode: 0o600 });
  } catch {}
}

// Return teks pemberitahuan satu lines, atau null (sudah terbaru /
// dimatikan / jaringan failed tanpa cache). fetchImpl + now bisa
// disuntik test; timeout keras 3 detik supaya tidak menggantung.
async function checkForUpdate({ current, enabled = true, home, fetchImpl, now = Date.now(), timeoutMs = 3000 } = {}) {
  if (!enabled || !current) return null;
  const cache = readCache(home);
  let latest = cache ? cache.latest : null;
  const fresh = cache && now - cache.checkedAt < CHECK_INTERVAL_MS;
  if (!fresh) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      if (timer.unref) timer.unref();
      try {
        const res = await (fetchImpl || fetch)(REGISTRY_URL, {
          headers: { Accept: 'application/json' },
          signal: ctrl.signal,
        });
        if (res && res.ok) {
          const capped = await readTextCapped(res, 64 * 1024);
          const j = capped.truncated ? null : JSON.parse(capped.text);
          if (j && typeof j.version === 'string' && /^\d+\.\d+\.\d+$/.test(j.version)) {
            latest = j.version;
            writeCache(home, latest, now);
          }
        }
      } finally { clearTimeout(timer); }
    } catch { /* offline/failed: diam, pakai cache bila ada */ }
  }
  if (latest && compareVersions(current, latest) < 0) {
    return `Versi baru Agentic Keya ${latest} tersedia (kamu ${current}) — update: npm install -g agentic-keya@latest · matikan pemberitahuan: updateCheck:false di config`;
  }
  return null;
}

module.exports = { checkForUpdate, compareVersions, CHECK_INTERVAL_MS, REGISTRY_URL };
