'use strict';
// Kompatibilitas Node 13 (HP lama yang Termux-nya tidak bisa naik dari
// v13) tanpa mengubah jalur Node modern: API bawaan selalu menang,
// shim di bawah hanya dipakai bila globalnya memang tidak ada.
// Zero-dependencies: http/https/crypto/fs/events bawaan saja.
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const zlib = require('zlib');

// String(x ?? '') versi Node 13.
function str(v) { return v === null || v === undefined ? '' : String(v); }

function abortError() {
  const e = new Error('The operation was aborted');
  e.name = 'AbortError';
  e.code = 'ABORT_ERR';
  return e;
}

class CompatAbortSignal extends EventEmitter {
  constructor() {
    super();
    this.aborted = false;
    this.reason = undefined;
    this.onabort = null;
  }
  addEventListener(type, listener, options) {
    if (type !== 'abort' || typeof listener !== 'function') return;
    if (options && options.once) this.once('abort', listener);
    else this.on('abort', listener);
  }
  removeEventListener(type, listener) {
    if (type === 'abort') this.removeListener('abort', listener);
  }
  throwIfAborted() { if (this.aborted) throw this.reason || abortError(); }
}

class CompatAbortController {
  constructor() { this.signal = new CompatAbortSignal(); }
  abort(reason) {
    if (this.signal.aborted) return;
    this.signal.aborted = true;
    this.signal.reason = reason || abortError();
    if (typeof this.signal.onabort === 'function') {
      try { this.signal.onabort(); } catch {}
    }
    this.signal.emit('abort');
  }
}

const AbortControllerImpl = typeof global.AbortController === 'function'
  ? global.AbortController : CompatAbortController;

// crypto.randomUUID baru ada di Node 14.17.
function randomUUID() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' +
    h.slice(16, 20) + '-' + h.slice(20);
}

// fs.rmSync baru ada di Node 14.14. Hanya bentuk yang dipakai Keya:
// rmSync(path, { recursive, force }). Native ditangkap saat load:
// runner test Node 13 menambal fs.rmSync dengan fungsi ini.
const nativeRmSync = typeof fs.rmSync === 'function' ? fs.rmSync : null;
function rmSync(target, options) {
  if (nativeRmSync) return nativeRmSync(target, options);
  const opts = options || {};
  let st;
  try { st = fs.lstatSync(target); }
  catch (e) {
    if (opts.force && e.code === 'ENOENT') return;
    throw e;
  }
  if (st.isDirectory() && !st.isSymbolicLink()) {
    if (!opts.recursive) {
      const e = new Error('Path is a directory: ' + target);
      e.code = 'ERR_FS_EISDIR';
      throw e;
    }
    for (const name of fs.readdirSync(target)) {
      rmSync(path.join(target, name), opts);
    }
    fs.rmdirSync(target);
  } else {
    fs.unlinkSync(target);
  }
}

// Buffer encoding 'base64url' baru ada di Node 14.18.
function base64UrlDecode(s) {
  let b64 = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  return Buffer.from(b64, 'base64').toString('utf8');
}

class CompatHeaders {
  constructor(raw) {
    this._map = {};
    for (const k of Object.keys(raw || {})) {
      const v = raw[k];
      this._map[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
    }
  }
  get(name) {
    const v = this._map[String(name).toLowerCase()];
    return v === undefined ? null : v;
  }
  has(name) { return Object.prototype.hasOwnProperty.call(this._map, String(name).toLowerCase()); }
}

// Body respons ala fetch: getReader() untuk streaming SSE/web,
// text()/json() untuk respons utuh, cancel() untuk redirect.
class CompatBody {
  constructor(stream, onAbort) {
    this._stream = stream;
    this._onAbort = onAbort || null;
    this._chunks = [];
    this._ended = false;
    this._error = null;
    this._waiters = [];
    this._cancelled = false;
    stream.on('data', (chunk) => {
      this._chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      this._wake();
    });
    stream.on('end', () => { this._ended = true; this._wake(); });
    stream.on('error', (e) => { this._error = e; this._ended = true; this._wake(); });
    // Abort di tengah streaming di Node lama muncul sebagai
    // 'aborted'/'close', bukan selalu 'error'.
    stream.on('aborted', () => {
      if (!this._ended) { this._error = abortError(); this._ended = true; this._wake(); }
    });
    stream.on('close', () => { this._ended = true; this._wake(); });
    // Jeda sampai dibaca supaya respons streaming tidak lari duluan.
    if (typeof stream.pause === 'function') stream.pause();
  }
  _wake() {
    const waiters = this._waiters.splice(0);
    for (const w of waiters) w();
  }
  _resume() { if (typeof this._stream.resume === 'function') this._stream.resume(); }
  getReader() {
    const body = this;
    return {
      async read() {
        for (;;) {
          if (body._chunks.length) {
            return { done: false, value: new Uint8Array(body._chunks.shift()) };
          }
          if (body._error) throw body._error;
          if (body._ended || body._cancelled) return { done: true, value: undefined };
          body._resume();
          await new Promise((resolve) => body._waiters.push(resolve));
        }
      },
      async cancel() { await body.cancel(); },
      releaseLock() {},
    };
  }
  async cancel() {
    this._cancelled = true;
    this._chunks.length = 0;
    if (typeof this._stream.destroy === 'function') this._stream.destroy();
    this._wake();
  }
  async text() {
    const reader = this.getReader();
    const parts = [];
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      parts.push(Buffer.from(r.value));
    }
    return Buffer.concat(parts).toString('utf8');
  }
  async json() { return JSON.parse(await this.text()); }
}

class CompatResponse {
  constructor(res, url) {
    this.status = res.statusCode;
    this.statusText = res.statusMessage || '';
    this.ok = this.status >= 200 && this.status < 300;
    this.headers = new CompatHeaders(res.headers);
    this.url = url;
    // Respons gzip (v0.54.0, temuan 37): compatFetch meminta
    // Accept-Encoding: gzip — di sini didekompresi streaming supaya
    // pemanggil melihat teks biasa seperti fetch modern.
    let stream = res;
    if (/\bgzip\b/i.test(String((res.headers && res.headers['content-encoding']) || ''))) {
      stream = zlib.createGunzip();
      res.on('error', (e) => stream.destroy(e));
      res.on('aborted', () => stream.destroy(abortError()));
      res.pipe(stream);
    }
    this.body = new CompatBody(stream);
  }
  text() { return this.body.text(); }
  json() { return this.body.json(); }
}

function normalizeHeaders(headers) {
  const out = {};
  if (!headers) return out;
  if (typeof headers.forEach === 'function' && !Array.isArray(headers)) {
    headers.forEach((v, k) => { out[k] = v; });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const pair of headers) if (pair && pair.length >= 2) out[pair[0]] = pair[1];
    return out;
  }
  for (const k of Object.keys(headers)) out[k] = headers[k];
  return out;
}

// fetch secukupnya untuk pemakaian Keya: GET/POST JSON, header,
// redirect manual/follow, signal abort, streaming body. Hanya
// dipasang bila global fetch tidak ada (Node < 18).
function compatFetch(url, options, redirectCount) {
  const opts = options || {};
  const hops = redirectCount || 0;
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(String(url)); }
    catch (e) { reject(e); return; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(new Error('fetch hanya mendukung http/https: ' + parsed.protocol));
      return;
    }
    const signal = opts.signal || null;
    if (signal && signal.aborted) { reject(abortError()); return; }
    const method = String(opts.method || 'GET').toUpperCase();
    const headers = normalizeHeaders(opts.headers);
    let body = opts.body;
    if (body !== undefined && body !== null && !Buffer.isBuffer(body) && typeof body !== 'string') {
      body = String(body);
    }
    const hasHeader = (name) => Object.keys(headers).some(k => k.toLowerCase() === name);
    if (body !== undefined && body !== null && !hasHeader('content-length')) {
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    if (!hasHeader('accept-encoding')) headers['Accept-Encoding'] = 'gzip'; // didekompresi di CompatResponse
    if (!hasHeader('connection')) headers.Connection = 'close';
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || undefined,
      path: parsed.pathname + parsed.search,
      method,
      headers,
      auth: parsed.username
        ? decodeURIComponent(parsed.username) + ':' + decodeURIComponent(parsed.password || '')
        : undefined,
    }, (res) => {
      const location = res.headers.location;
      const isRedirect = [301, 302, 303, 307, 308].indexOf(res.statusCode) !== -1 && location;
      if (isRedirect && opts.redirect !== 'manual') {
        res.resume();
        if (hops >= 20) { reject(new Error('terlalu banyak redirect')); return; }
        const next = new URL(location, parsed.href).href;
        const nextOpts = Object.assign({}, opts);
        if (res.statusCode === 303 || ((res.statusCode === 301 || res.statusCode === 302) && method === 'POST')) {
          nextOpts.method = 'GET';
          delete nextOpts.body;
        }
        // Authorization/Cookie tidak diteruskan lintas origin
        // (temuan 40): redirect ke host lain tidak boleh membawa
        // kredensial provider. Origin = protokol+host+port, jadi
        // downgrade https->http host sama pun distrip.
        const nextParsed = new URL(next);
        const originOf = (u) => u.protocol + '//' + u.host;
        if (originOf(nextParsed) !== originOf(parsed)) {
          const kept = {};
          for (const k of Object.keys(normalizeHeaders(opts.headers))) {
            if (/^(authorization|cookie)$/i.test(k)) continue;
            kept[k] = normalizeHeaders(opts.headers)[k];
          }
          nextOpts.headers = kept;
        }
        if (!nextOpts.body && nextOpts.headers) {
          const kept = {};
          for (const k of Object.keys(normalizeHeaders(nextOpts.headers))) {
            if (/^content-(length|type|encoding)$/i.test(k)) continue;
            kept[k] = normalizeHeaders(nextOpts.headers)[k];
          }
          nextOpts.headers = kept;
        }
        cleanup();
        resolve(compatFetch(next, nextOpts, hops + 1));
        return;
      }
      // Listener abort dipertahankan selama body mengalir: timeout
      // streaming harus bisa memutus respons yang sudah mulai.
      res.on('end', cleanup);
      res.on('aborted', cleanup);
      resolve(new CompatResponse(res, parsed.href));
    });
    let settled = false;
    const onAbort = () => {
      const wasSettled = settled;
      settled = true;
      req.destroy(abortError());
      if (!wasSettled) reject(abortError());
    };
    const cleanup = () => {
      settled = true;
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
    };
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('error', (e) => {
      const wasSettled = settled;
      cleanup();
      if (signal && signal.aborted) reject(abortError());
      else if (!wasSettled) reject(e);
    });
    if (body !== undefined && body !== null) req.write(body);
    req.end();
  });
}

const fetchImpl = typeof global.fetch === 'function' ? global.fetch : compatFetch;

// Install global yang hilang supaya kode lama (dan test yang membuat
// AbortController sendiri sesudah memuat lib) jalan di Node 13.
if (typeof global.AbortController !== 'function') global.AbortController = CompatAbortController;
if (typeof global.fetch !== 'function') global.fetch = compatFetch;

// Baca body respons BERBATAS saat mengalir (temuan 44): cap dicek
// per chunk dan reader dibatalkan begitu lewat — bukan res.text()
// utuh dulu baru dipotong (respons raksasa = memori HP habis).
// Return { text, truncated }. Mock tanpa reader jatuh ke text()
// lalu dipotong (hanya jalur tes).
async function readTextCapped(res, maxBytes) {
  const cap = Math.max(0, Math.floor(maxBytes) || 0);
  if (!res || !res.body || typeof res.body.getReader !== 'function') {
    const text = res && typeof res.text === 'function' ? await res.text()
      : res && typeof res.json === 'function' ? JSON.stringify(await res.json()) : '';
    const buf = Buffer.from(String(text), 'utf8');
    return { text: buf.slice(0, cap).toString('utf8'), truncated: buf.length > cap };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > cap) {
      truncated = true;
      const keep = Math.max(0, value.length - (bytes - cap));
      text += decoder.decode(value.slice(0, keep), { stream: true });
      try { await reader.cancel(); } catch {}
      break;
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return { text, truncated };
}

module.exports = {
  readTextCapped,
  str,
  AbortController: AbortControllerImpl,
  fetch: fetchImpl,
  compatFetch,
  randomUUID,
  rmSync,
  base64UrlDecode,
};
