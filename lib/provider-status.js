'use strict';
// Status kesehatan provider untuk ikon titik di header (v0.35.0).
//
// Sumber kebenaran = hasil request NYATA terakhir (chat, daftar
// model, probe antre offline) — bukan polling. Probe ringan hanya
// saat startup / ganti provider (satu GET /models, timeout pendek,
// body tidak dibaca, didedupe + di-throttle per provider) supaya
// header tidak hijau palsu sebelum request pertama, tanpa membebani
// jaringan/baterai HP. Matikan probe: "providerProbe": false di
// config atau KEYA_PROVIDER_PROBE=0 — titik lalu jujur "belum
// diketahui" sampai request nyata pertama.
//
// Keadaan: ok (hijau, sehat) · slow (kuning, lambat/terdegradasi:
// respons lambat, 429, atau berhasil sesudah retry) · down (merah,
// gagal: jaringan putus / HTTP error permanen / 5xx sesudah retry) ·
// unknown (titik redup, belum diketahui — belum ada bukti, atau
// bukti terakhir sudah basi > 30 menit). Ctrl+C user bukan bukti
// provider mati, jadi abort tidak mengubah status.
const { AbortController, fetch } = require('./compat');

const SLOW_MS = 4000; // respons pertama lebih lambat dari ini = kuning
const PROBE_SLOW_MS = 2500; // GET /models seharusnya jauh lebih cepat
const PROBE_TIMEOUT_MS = 5000;
const PROBE_THROTTLE_MS = 60000; // probe ulang provider sama maks 1/menit
const STALE_MS = 30 * 60 * 1000; // bukti lebih tua dari ini = basi

const LABELS = {
  ok: 'sehat',
  slow: 'lambat',
  down: 'gagal',
  unknown: 'belum diketahui',
};

const entries = new Map(); // kunci -> {state, latencyMs, httpStatus, reason, source, at}
const listeners = new Set();
const inflight = new Map(); // kunci -> Promise probe berjalan
const lastProbeAt = new Map();

function keyFor(cfg) {
  if (!cfg) return null;
  return String(cfg.provider || cfg.name || cfg.baseURL || '') || null;
}
function notify(key, entry) {
  for (const cb of [...listeners]) {
    try { cb(key, entry); } catch {}
  }
}
function onChange(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
function record(key, patch) {
  if (!key) return null;
  const entry = {
    state: 'unknown', latencyMs: null, httpStatus: null,
    reason: null, source: null, at: Date.now(), ...patch,
  };
  entries.set(key, entry);
  notify(key, entry);
  return entry;
}
// Sukses nyata. latencyMs = waktu sampai respons pertama (header),
// bukan total streaming — jawaban panjang bukan provider lambat.
function recordSuccess(key, { latencyMs = null, source = 'request', slowMs = SLOW_MS, degraded = null } = {}) {
  const slow = degraded || (latencyMs != null && latencyMs > slowMs);
  return record(key, {
    state: slow ? 'slow' : 'ok',
    latencyMs,
    source,
    reason: degraded || (slow ? 'respons lambat' : null),
  });
}
// Hasil HTTP apa adanya: 2xx sehat/lambat, 429 hidup tapi
// terdegradasi (kuning), 408 lambat, sisanya gagal (merah) —
// termasuk 401/403/404: provider terjangkau tapi request ditolak,
// titik hijau akan berbohong.
function recordHttp(key, status, { latencyMs = null, source = 'request', slowMs = SLOW_MS } = {}) {
  const s = Number(status) || 0;
  if (s >= 200 && s < 300) return recordSuccess(key, { latencyMs, source, slowMs });
  if (s === 429) {
    return record(key, { state: 'slow', latencyMs, httpStatus: s, source, reason: 'dibatasi provider (HTTP 429)' });
  }
  if (s === 408) {
    return record(key, { state: 'slow', latencyMs, httpStatus: s, source, reason: 'provider lambat menjawab (HTTP 408)' });
  }
  return record(key, { state: 'down', latencyMs, httpStatus: s || null, source, reason: s ? `HTTP ${s}` : 'respons tidak dikenal' });
}
function recordFailure(key, err, { source = 'request', latencyMs = null } = {}) {
  if (!key) return null;
  if (err && err.name === 'AbortError') return entries.get(key) || null; // Ctrl+C user
  if (err && typeof err.status === 'number') {
    return recordHttp(key, err.status, { latencyMs, source });
  }
  return record(key, {
    state: 'down', latencyMs, source,
    reason: (err && err.code) || 'jaringan gagal',
  });
}
// Status untuk ditampilkan: belum ada bukti / bukti basi = unknown
// jujur, lengkap dengan keterangan supaya header bisa menjelaskannya.
function getStatus(key, now = Date.now()) {
  const e = key ? entries.get(key) : null;
  if (!e) return { state: 'unknown', label: LABELS.unknown, latencyMs: null, httpStatus: null, reason: null, source: null, at: null, stale: false };
  if (now - e.at > STALE_MS) {
    return { ...e, state: 'unknown', label: LABELS.unknown, stale: true, reason: 'bukti terakhir sudah basi' };
  }
  return { ...e, label: LABELS[e.state] || LABELS.unknown, stale: false };
}
function probeEnabled(cfg) {
  if (process.env.KEYA_PROVIDER_PROBE === '0') return false;
  if (process.env.KEYA_PROVIDER_PROBE === '1') return true;
  return !cfg || cfg.providerProbe !== false;
}
// Satu probe hemat GET /models. Tidak pernah melempar; return status
// sesudah probe (atau status lama bila probe dilewati: mati di
// config/env, belum ada provider, throttle, atau probe sama masih
// berjalan — yang berjalan itu yang ditunggu, bukan request kedua).
function probeProvider(cfg, { fetchImpl = null, timeoutMs = PROBE_TIMEOUT_MS, force = false, now = Date.now() } = {}) {
  const key = keyFor(cfg);
  const base = String((cfg && cfg.baseURL) || '').replace(/\/+$/, '');
  if (!key || !base || (cfg && cfg.providerConfigured === false) || !probeEnabled(cfg)) {
    return Promise.resolve(getStatus(key));
  }
  if (inflight.has(key)) return inflight.get(key);
  if (!force && lastProbeAt.has(key) && now - lastProbeAt.get(key) < PROBE_THROTTLE_MS) {
    return Promise.resolve(getStatus(key));
  }
  lastProbeAt.set(key, now);
  const doFetch = fetchImpl || fetch;
  const started = Date.now();
  const p = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    if (timer.unref) timer.unref();
    try {
      const res = await doFetch(base + '/models', {
        method: 'GET', signal: ctrl.signal,
        headers: cfg.apiKey ? { Authorization: 'Bearer ' + cfg.apiKey } : {},
      });
      const latencyMs = Date.now() - started;
      if (res && res.body && typeof res.body.cancel === 'function') {
        try { await res.body.cancel(); } catch {}
      }
      recordHttp(key, res && res.status, { latencyMs, source: 'probe', slowMs: PROBE_SLOW_MS });
    } catch (e) {
      // Timeout probe = provider tidak menjawab: bukti gagal, bukan
      // abort user (probe tidak punya signal user).
      record(key, {
        state: 'down', latencyMs: Date.now() - started, source: 'probe',
        reason: e && e.name === 'AbortError' ? 'probe tidak dijawab' : ((e && e.code) || 'jaringan gagal'),
      });
    } finally {
      clearTimeout(timer);
      inflight.delete(key);
    }
    return getStatus(key);
  })();
  inflight.set(key, p);
  return p;
}
function reset() {
  entries.clear();
  inflight.clear();
  lastProbeAt.clear();
}

module.exports = {
  LABELS, SLOW_MS, PROBE_SLOW_MS, PROBE_TIMEOUT_MS, PROBE_THROTTLE_MS, STALE_MS,
  keyFor, onChange, recordSuccess, recordHttp, recordFailure,
  getStatus, probeEnabled, probeProvider, reset,
};
