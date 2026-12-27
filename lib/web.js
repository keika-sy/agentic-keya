'use strict';
const { str: strOrEmpty, AbortController, fetch, base64UrlDecode } = require('./compat');
const dns = require('dns');
const net = require('net');
// Fitur Search internet (v0.19.0): tool web_search + web_fetch zero-deps,
// tanpa API key. web_search meng-query endpoint HTML pencarian publik lalu
// mem-parse hasilnya; web_fetch mengambil halaman dan mengekstrak teks
// terbaca. BATAS JUJUR: endpoint HTML publik bukan API resmi — format bisa
// berubah dan akses bisa diblokir/dibatasi sewaktu-waktu oleh penyedianya.
// Kegagalan dilaporkan apa adanya, hasil tidak pernah dikarang.
//
// Urutan endpoint search (yang terbukti membalas dari VM pengembangan:
// Bing; DuckDuckGo HTML/lite timeout dari sana — tetap dicoba sebagai
// fallback karena dari jaringan lain, mis. HP, bisa saja jalan):
//   1. Bing  https://www.bing.com/search?q=...
//   2. DuckDuckGo lite https://lite.duckduckgo.com/lite/?q=...
//   3. DuckDuckGo html https://html.duckduckgo.com/html/?q=...
const SEARCH_TIMEOUT_MS = 15000;
const FETCH_TIMEOUT_MS = 20000;
const MAX_REDIRECTS = 5;                   // redirect diikuti manual per hop
const FETCH_MAX_BYTES = 2 * 1024 * 1024;   // unduhan halaman maks 2MB
const FETCH_MAX_CHARS = 12000;             // teks ke model maks ~12k char
const SNIPPET_MAX = 300;
const USER_AGENT = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

const SEARCH_ENDPOINTS = [
  { name: 'Bing', url: q => 'https://www.bing.com/search?q=' + encodeURIComponent(q), parse: parseBingResults },
  { name: 'DuckDuckGo lite', url: q => 'https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(q), parse: parseDdgResults },
  { name: 'DuckDuckGo html', url: q => 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), parse: parseDdgResults },
];

// Decode entitas HTML umum + numerik (&#123; / &#x1F600;).
const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™',
  laquo: '«', raquo: '»', middot: '·', bull: '•', deg: '°',
};
function decodeEntities(s) {
  return strOrEmpty(s)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(parseInt(d, 10)))
    .replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (m, name) => (name in NAMED_ENTITIES ? NAMED_ENTITIES[name] : m));
}
function safeCodePoint(n) {
  try { return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; } catch { return ''; }
}

// Tag -> teks: <br> dan penutup blok jadi newline, tag lain dibuang,
// entitas didecode, whitespace dirapikan per baris.
function stripTags(html) {
  return decodeEntities(strOrEmpty(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ''));
}
function cleanText(s) {
  return strOrEmpty(s).replace(/[ \t\r\f\v]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function oneLine(s, max = SNIPPET_MAX) {
  const t = cleanText(stripTags(s)).replace(/\n+/g, ' ');
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
}

// URL hasil Bing dibungkus redirect /ck/a?...&u=a1<base64url-url-asli>&...
// Decode u= (awalan "a1" + base64url) menjadi URL asli; gagal -> URL apa adanya.
function decodeBingUrl(href) {
  const url = decodeEntities(href);
  const m = url.match(/[?&]u=a1([A-Za-z0-9_-]+)/);
  if (m && /bing\.com\/ck\/a/.test(url)) {
    try {
      const decoded = base64UrlDecode(m[1]);
      if (/^https?:\/\//.test(decoded)) return decoded;
    } catch {}
  }
  return url;
}

// Parse halaman hasil Bing: blok <li class="b_algo"> + <div class=
// "b_caption"> snippet. Dua varian layout terbukti di lapangan:
// desktop <h2><a href>judul</a></h2>, mobile <a href><div><h2>judul</h2></a>
// (anchor membungkus h2, judul tanpa anchor di dalamnya). Judul selalu dari
// teks <h2>; URL dari href pertama yang redirect /ck/a atau eksternal
// (lewati stylesheet /rp/ dan tautan internal Bing lain).
function parseBingResults(html) {
  const out = [];
  const blocks = strOrEmpty(html).split(/<li[^>]*class="b_algo"[^>]*>/i).slice(1);
  for (const block of blocks) {
    const h2 = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    if (!h2) continue;
    // Judul kadang menyertakan <cite>domain › path</cite> — buang.
    const title = oneLine(h2[1].replace(/<cite[\s\S]*?<\/cite>/gi, ' '), 200);
    let url = '';
    const hrefRe = /href="([^"]+)"/gi;
    let hm;
    while ((hm = hrefRe.exec(block)) !== null) {
      const candidate = decodeBingUrl(hm[1]);
      if (/^https?:\/\//.test(candidate) && !/bing\.com\/(ck\/a|rp\/|search)/.test(candidate)) { url = candidate; break; }
    }
    if (!title || !url) continue;
    const cap = block.match(/class="b_caption"[^>]*>([\s\S]*?)(?:<\/div>|<div class="b_attribution")/i);
    const snippet = cap ? oneLine(cap[1]) : '';
    out.push({ title, url, snippet });
  }
  return out;
}

// URL hasil DuckDuckGo dibungkus //duckduckgo.com/l/?uddg=<url-terencode>&...
function decodeDdgUrl(href) {
  const url = decodeEntities(href);
  const m = url.match(/[?&]uddg=([^&]+)/);
  if (m) {
    try {
      const decoded = decodeURIComponent(m[1]);
      if (/^https?:\/\//.test(decoded)) return decoded;
    } catch {}
  }
  return url.startsWith('//') ? 'https:' + url : url;
}

// Parse hasil DuckDuckGo (varian html: a.result__a + a.result__snippet;
// varian lite: a.result-link + td.result-snippet).
function parseDdgResults(html) {
  const src = strOrEmpty(html);
  const out = [];
  const snipRe = /class="[^"]*result(?:__snippet|-snippet)[^"]*"[^>]*>([\s\S]*?)<\/(?:a|td)>/gi;
  const snippets = [];
  let sm;
  while ((sm = snipRe.exec(src)) !== null) snippets.push(oneLine(sm[1]));
  // Anchor hasil: urutan atribut class/href tidak tetap antar varian.
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let lm;
  let i = 0;
  while ((lm = anchorRe.exec(src)) !== null) {
    const attrs = lm[1];
    if (!/class="[^"]*result(?:__a|-link)[^"]*"/.test(attrs)) continue;
    const hrefM = attrs.match(/href="([^"]+)"/);
    if (!hrefM) continue;
    const url = decodeDdgUrl(hrefM[1]);
    const title = oneLine(lm[2], 200);
    if (title && /^https?:\/\//.test(url)) out.push({ title, url, snippet: snippets[i] || '' });
    i++;
  }
  return out;
}

// --- Anti-SSRF -------------------------------------------------------
// web_search/web_fetch hanya boleh menyentuh alamat PUBLIK. URL dari
// model/halaman (termasuk tujuan redirect dan endpoint search custom)
// divalidasi SEBELUM fetch: skema http/https saja, hostname
// localhost/*.localhost/*.local/*.internal ditolak, IP literal
// privat/loopback/link-local/CGNAT/multicast/reserved ditolak, dan
// hostname biasa di-resolve DNS dulu — satu saja alamat hasil resolve
// privat = tolak semua. Kegagalan DNS = tolak (fail-closed: alamat yang
// tidak bisa dipastikan publik tidak diambil).
//
// BATAS JUJUR (TOCTOU/DNS rebinding): validasi resolve dan fetch adalah
// dua resolusi terpisah; penyerang yang mengendalikan DNS dengan TTL
// sangat pendek secara teori bisa menjawab publik saat validasi lalu
// privat saat fetch. Menutup celah itu tuntas butuh fetch yang mengunci
// IP hasil validasi (custom agent/dispatcher) — belum dilakukan di sini.
//
// Pengecualian internal, TIDAK diekspos ke tool/model:
//  - allowPrivate:true hanya untuk pemanggil langsung di kode/test
//    (mis. server lokal test lama); execTool tidak meneruskannya.
//  - fetchImpl suntikan (mock test) melewati lookup DNS karena mock
//    tidak membuka jaringan sungguhan dan test harus hijau offline;
//    cek IP literal/localhost tetap jalan sebelum mock dipanggil.
//    Bila lookupImpl ikut disuntik, cek DNS tetap dijalankan.
function isPrivateIpv4(a, b, c, d) {
  if (a === 0 || a === 10 || a === 127) return true;              // 0/8, privat, loopback
  if (a === 100 && b >= 64 && b <= 127) return true;              // CGNAT 100.64/10
  if (a === 169 && b === 254) return true;                        // link-local
  if (a === 172 && b >= 16 && b <= 31) return true;               // privat 172.16/12
  if (a === 192 && b === 168) return true;                        // privat 192.168/16
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;  // 192.0.0/24, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true;             // 6to4 relay lama
  if (a === 198 && (b === 18 || b === 19)) return true;           // benchmarking 198.18/15
  if (a === 198 && b === 51 && c === 100) return true;            // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true;             // TEST-NET-3
  if (a >= 224) return true;                                      // multicast 224/4 + reserved 240/4
  return false;
}

// IPv6 -> 8 grup 16-bit, atau null bila tidak valid. Bentuk terkompresi
// (::), ekor IPv4 (::ffff:127.0.0.1), dan zone id (fe80::1%eth0)
// ditangani; URL menormalkan mapped jadi heksadesimal (::ffff:7f00:1),
// jadi pemeriksaan mapped bekerja di level grup, bukan teks.
function parseIpv6Groups(s) {
  let addr = String(s).split('%')[0];
  if (addr.includes('.')) {
    const idx = addr.lastIndexOf(':');
    const v4 = addr.slice(idx + 1).split('.').map(Number);
    if (v4.length !== 4 || v4.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    addr = addr.slice(0, idx + 1) +
      ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parseHalf = (h) => (h === '' ? [] : h.split(':').map(g => parseInt(g, 16)));
  let groups;
  if (halves.length === 2) {
    const left = parseHalf(halves[0]);
    const right = parseHalf(halves[1]);
    if (left.length + right.length > 7) return null;
    groups = [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
  } else {
    groups = parseHalf(halves[0]);
    if (groups.length !== 8) return null;
  }
  if (groups.some(g => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  return groups;
}

function isPrivateIp(ip) {
  const s = String(ip || '').replace(/^\[|\]$/g, '');
  if (net.isIPv4(s)) {
    const [a, b, c, d] = s.split('.').map(Number);
    return isPrivateIpv4(a, b, c, d);
  }
  if (!net.isIPv6(s)) return true; // bukan IP valid = jangan percaya
  const g = parseIpv6Groups(s);
  if (!g) return true;
  const embeddedV4 = (hi, lo) => isPrivateIpv4(hi >> 8, hi & 0xff, lo >> 8, lo & 0xff);
  // ::/96 kompatibel-IPv4 lama (termasuk :: dan ::1) + ::ffff:0:0/96 mapped.
  if (g.slice(0, 5).every(x => x === 0) && (g[5] === 0 || g[5] === 0xffff)) {
    return embeddedV4(g[6], g[7]);
  }
  if (g[0] === 0x0064 && g[1] === 0xff9b && g.slice(2, 6).every(x => x === 0)) {
    return embeddedV4(g[6], g[7]); // NAT64 64:ff9b::/96 menyematkan IPv4
  }
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true; // NAT64 lokal 64:ff9b:1::/48
  if (g[0] === 0x2002) return embeddedV4(g[1], g[2]);             // 6to4 menyematkan IPv4
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;            // dokumentasi 2001:db8::/32
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // discard 100::/64
  if ((g[0] & 0xfe00) === 0xfc00) return true;                     // unique-local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true;                     // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return true;                     // site-local lama fec0::/10
  if ((g[0] & 0xff00) === 0xff00) return true;                     // multicast ff00::/8
  return false;
}

function ssrfError(host) {
  return new Error(`URL ditolak: host ${host} menunjuk alamat privat/lokal (anti-SSRF) — web hanya boleh mengambil alamat publik`);
}

// Validasi satu host (dipakai ulang clone git install_skill, v0.52.0
// temuan 22): localhost/*.local/*.internal + IP privat ditolak,
// hostname di-resolve dan satu alamat privat saja = tolak semua,
// DNS gagal = tolak (fail-closed). Mengembalikan host ternormalisasi.
async function assertPublicHost(rawHost, { lookupImpl, signal, timeoutMs, skipDns = false } = {}) {
  const host = String(rawHost || '').replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!host) throw new Error('URL ditolak: host kosong');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    throw ssrfError(host);
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw ssrfError(host);
    return host;
  }
  if (skipDns) return host;
  const lookup = lookupImpl || ((h) => dns.promises.lookup(h, { all: true, verbatim: true }));
  let addrs;
  try {
    const p = Promise.resolve().then(() => lookup(host));
    addrs = timeoutMs > 0
      ? await Promise.race([p, new Promise((_, reject) => {
          const t = setTimeout(() => {
            const e = new Error(`timeout ${Math.round(timeoutMs / 1000)} detik`);
            e.code = 'ETIMEOUT';
            reject(e);
          }, timeoutMs);
        })])
      : await p;
  } catch (e) {
    if (signal && signal.aborted) { const err = new Error('Dibatalkan oleh user (Ctrl+C).'); err.name = 'AbortError'; throw err; }
    throw new Error(`URL ditolak: DNS ${host} gagal (${(e && (e.code || e.message)) || e}) — alamatnya tidak bisa dipastikan publik, jadi tidak diambil`);
  }
  const list = (Array.isArray(addrs) ? addrs : [addrs])
    .map(a => (typeof a === 'string' ? a : a && a.address)).filter(Boolean);
  if (!list.length) {
    throw new Error(`URL ditolak: DNS ${host} tidak memberi alamat — alamatnya tidak bisa dipastikan publik, jadi tidak diambil`);
  }
  if (list.some(isPrivateIp)) throw ssrfError(host);
  return host;
}

// Validasi satu URL sebelum di-fetch. Mengembalikan URL terparse.
async function assertPublicUrl(raw, { allowPrivate = false, fetchImpl, lookupImpl, signal, timeoutMs } = {}) {
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error(`URL tidak valid: ${raw || '(kosong)'}`); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`URL ditolak: hanya http/https yang boleh diambil (diterima ${parsed.protocol}//)`);
  }
  if (allowPrivate) return parsed;
  if (!parsed.hostname) throw new Error(`URL ditolak: host kosong pada ${parsed.href}`);
  // Hostname: resolve dulu, tolak bila ADA alamat privat. Mock fetchImpl
  // tanpa lookupImpl melewati DNS (lihat komentar di atas).
  await assertPublicHost(parsed.hostname, {
    lookupImpl, signal, timeoutMs, skipDns: !!(fetchImpl && !lookupImpl),
  });
  return parsed;
}

// fetch dengan timeout + sinyal user (Ctrl+C) digabung. Error jaringan
// diterjemahkan jadi pesan jujur berisi sebab.
async function fetchWithTimeout(url, { timeoutMs, signal, fetchImpl, headers } = {}) {
  const doFetch = fetchImpl || fetch;
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  const onUserAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onUserAbort, { once: true });
  }
  let check = null;
  try {
    // Race eksplisit: timeout tetap menembak walau fetch di bawahnya lambat
    // menghormati AbortSignal.
    const timeoutP = new Promise((_, reject) => {
      check = setInterval(() => {
        if (timedOut) reject(new Error(`timeout ${Math.round(timeoutMs / 1000)} detik`));
        else if (signal && signal.aborted) { const err = new Error('Dibatalkan oleh user (Ctrl+C).'); err.name = 'AbortError'; reject(err); }
      }, 10);
    });
    return await Promise.race([
      doFetch(url, {
        signal: ctrl.signal,
        // Manual: tiap tujuan redirect divalidasi anti-SSRF dulu oleh
        // safeFetch sebelum hop berikutnya di-fetch.
        redirect: 'manual',
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'id,en;q=0.8', ...(headers || {}) },
      }),
      timeoutP,
    ]);
  } catch (e) {
    if (signal && signal.aborted) { const err = new Error('Dibatalkan oleh user (Ctrl+C).'); err.name = 'AbortError'; throw err; }
    if (timedOut) throw new Error(`timeout ${Math.round(timeoutMs / 1000)} detik`);
    const why = (e && e.cause && (e.cause.code || e.cause.message)) || (e && e.message) || String(e);
    throw new Error(why);
  } finally {
    clearTimeout(timer);
    if (check) clearInterval(check);
    if (signal) signal.removeEventListener('abort', onUserAbort);
  }
}

// Fetch aman: validasi anti-SSRF URL awal DAN tiap tujuan redirect
// (maks MAX_REDIRECTS hop) sebelum fetch hop itu. Timeout adalah jatah
// total semua hop, bukan per hop.
async function safeFetch(url, { timeoutMs, signal, fetchImpl, headers, allowPrivate, lookupImpl } = {}) {
  const deadline = Date.now() + timeoutMs;
  let current = url;
  for (let hop = 0; ; hop++) {
    const parsed = await assertPublicUrl(current, {
      allowPrivate, fetchImpl, lookupImpl, signal,
      timeoutMs: Math.max(1, deadline - Date.now()),
    });
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`timeout ${Math.round(timeoutMs / 1000)} detik`);
    const res = await fetchWithTimeout(parsed.href, { timeoutMs: remaining, signal, fetchImpl, headers });
    const location = res.headers && typeof res.headers.get === 'function'
      ? res.headers.get('location') : null;
    if (![301, 302, 303, 307, 308].includes(res.status) || !location) {
      return { res, finalUrl: parsed.href, deadline };
    }
    if (hop >= MAX_REDIRECTS) {
      throw new Error(`terlalu banyak redirect (maks ${MAX_REDIRECTS}) dari ${url}`);
    }
    try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch {}
    try { current = new URL(location, parsed.href).href; }
    catch { throw new Error(`URL redirect tidak valid dari ${parsed.href}: ${location}`); }
  }
}

// Baca body respons dengan batas byte (streaming; berhenti di batas).
// Timeout TOTAL + Ctrl+C berlaku juga selama body mengalir (temuan
// 10): dulu timeout hanya menjaga sampai header tiba, body yang
// menetes pelan menggantung selamanya dan Ctrl+C tidak menembusnya.
// opts: { signal, deadline (ms epoch), timeoutMs (untuk pesan) }.
async function readBodyCapped(res, maxBytes, opts = {}) {
  const signal = opts.signal || null;
  const deadline = opts.deadline || (opts.timeoutMs ? Date.now() + opts.timeoutMs : null);
  const timeoutMs = opts.timeoutMs || (deadline ? Math.max(0, deadline - Date.now()) : 0);
  const abortErr = () => { const e = new Error('Dibatalkan oleh user (Ctrl+C).'); e.name = 'AbortError'; return e; };
  const checkStop = () => {
    if (signal && signal.aborted) throw abortErr();
    if (deadline && Date.now() >= deadline) {
      throw new Error(`timeout ${Math.max(1, Math.round(timeoutMs / 1000))} detik (body respons tidak selesai)`);
    }
  };
  // Race satu langkah baca melawan abort/deadline: reader yang tidak
  // menghormati signal tetap tidak bisa menggantung pemanggil.
  const raceStop = (promise) => {
    checkStop();
    if (!signal && !deadline) return promise;
    return new Promise((resolve, reject) => {
      let timer = null;
      let poll = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (poll) clearInterval(poll);
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => { cleanup(); reject(abortErr()); };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      if (deadline) {
        timer = setTimeout(() => {
          cleanup();
          reject(new Error(`timeout ${Math.max(1, Math.round(timeoutMs / 1000))} detik (body respons tidak selesai)`));
        }, Math.max(1, deadline - Date.now()));
      }
      promise.then(
        (v) => { cleanup(); resolve(v); },
        (e) => { cleanup(); reject(e); }
      );
    });
  };
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await raceStop(Promise.resolve().then(() => res.text()));
    checkStop();
    return { text: text.slice(0, maxBytes), truncatedBytes: text.length > maxBytes };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  let truncatedBytes = false;
  try {
    for (;;) {
      const { done, value } = await raceStop(reader.read());
      if (done) break;
      bytes += value.length;
      if (bytes > maxBytes) {
        truncatedBytes = true;
        text += decoder.decode(value.slice(0, Math.max(0, value.length - (bytes - maxBytes))), { stream: true });
        try { await reader.cancel(); } catch {}
        break;
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch (e) {
    try { await reader.cancel(); } catch {}
    if (signal && signal.aborted && e.name !== 'AbortError') throw abortErr();
    throw e;
  }
  text += decoder.decode();
  return { text, truncatedBytes };
}

// web_search: coba endpoint berurutan sampai ada yang membalas hasil.
// Semua gagal -> error jujur merangkum sebab per endpoint. Endpoint
// (bawaan maupun custom) tunduk validasi anti-SSRF yang sama.
async function webSearch(query, { count = 8, signal, fetchImpl, timeoutMs = SEARCH_TIMEOUT_MS, endpoints = SEARCH_ENDPOINTS, allowPrivate, lookupImpl } = {}) {
  const q = strOrEmpty(query).trim();
  if (!q) throw new Error('query pencarian kosong');
  const n = Math.max(1, Math.min(10, Math.floor(Number(count) || 8)));
  const failures = [];
  for (const ep of endpoints) {
    let res;
    let deadline;
    try {
      ({ res, deadline } = await safeFetch(ep.url(q), { timeoutMs, signal, fetchImpl, allowPrivate, lookupImpl }));
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      failures.push(`${ep.name}: ${e.message}`);
      continue;
    }
    if (!res.ok) { failures.push(`${ep.name}: HTTP ${res.status}`); continue; }
    let html;
    try { ({ text: html } = await readBodyCapped(res, 1024 * 1024, { signal, deadline, timeoutMs })); }
    catch (e) {
      if (e.name === 'AbortError') throw e;
      failures.push(`${ep.name}: gagal membaca respons (${e.message})`); continue;
    }
    const results = ep.parse(html).slice(0, n);
    if (results.length) return { query: q, source: ep.name, results };
    failures.push(`${ep.name}: tidak ada hasil terbaca (mungkin diblokir/format berubah)`);
  }
  throw new Error(`pencarian web gagal untuk "${q}" — ${failures.join('; ')}. Endpoint HTML publik bisa memblokir sewaktu-waktu; coba lagi nanti atau beri URL langsung untuk web_fetch.`);
}

function formatSearchResult({ query, source, results }) {
  const lines = [`[web_search: "${query}" — ${results.length} hasil via ${source}]`];
  results.forEach((r, i) => {
    lines.push(`${i + 1}. ${r.title}`);
    lines.push(`   ${r.url}`);
    if (r.snippet) lines.push(`   ${r.snippet}`);
  });
  lines.push('Kutip URL sumber di jawabanmu. Ambil isi halaman dengan web_fetch bila snippet tidak cukup.');
  return lines.join('\n');
}

// Ekstrak teks terbaca dari HTML: buang script/style/nav/header/footer/
// aside/form/svg kasar, judul dari <title>, sisanya tag->teks terrapikan.
function extractReadable(html) {
  let src = strOrEmpty(html);
  const titleM = src.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleM ? oneLine(titleM[1], 300) : '';
  src = src
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|form|button|select|textarea|nav|header|footer|aside)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(script|style|link|meta|input|img|source)[^>]*\/?>/gi, ' ');
  // Utamakan <main>/<article> bila ada dan isinya substansial.
  const mainM = src.match(/<(?:main|article)[^>]*>([\s\S]*?)<\/(?:main|article)>/i);
  const bodyM = src.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  let inner = bodyM ? bodyM[1] : src;
  if (mainM && stripTags(mainM[1]).trim().length >= 200) inner = mainM[1];
  const text = cleanText(stripTags(inner));
  return { title, text };
}

// web_fetch: ambil halaman http/https publik -> teks terbaca maks ~12k
// char. allowPrivate/lookupImpl internal (test), tidak diekspos ke tool.
async function webFetch(url, { signal, fetchImpl, timeoutMs = FETCH_TIMEOUT_MS, allowPrivate, lookupImpl } = {}) {
  const raw = strOrEmpty(url).trim();
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error(`URL tidak valid: ${raw || '(kosong)'}`); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`URL ditolak: hanya http/https yang boleh diambil (diterima ${parsed.protocol}//)`);
  }
  let res;
  let finalUrl;
  let deadline;
  try {
    ({ res, finalUrl, deadline } = await safeFetch(parsed.href, {
      timeoutMs, signal, fetchImpl, allowPrivate, lookupImpl,
      headers: { Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5' },
    }));
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    // Penolakan anti-SSRF diteruskan apa adanya supaya sebabnya jelas.
    if (/^URL ditolak/.test(e.message)) throw e;
    throw new Error(`gagal mengambil ${parsed.href}: ${e.message}`);
  }
  if (!res.ok) throw new Error(`gagal mengambil ${finalUrl}: HTTP ${res.status}`);
  let html;
  let truncatedBytes;
  try {
    ({ text: html, truncatedBytes } = await readBodyCapped(res, FETCH_MAX_BYTES, { signal, deadline, timeoutMs }));
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error(`gagal mengambil ${finalUrl}: ${e.message}`);
  }
  const ctype = (res.headers && typeof res.headers.get === 'function' && res.headers.get('content-type')) || '';
  let title = '';
  let text;
  if (/text\/plain/.test(ctype) || !/<[a-z][\s\S]*>/i.test(html.slice(0, 2000))) {
    text = cleanText(html);
  } else {
    ({ title, text } = extractReadable(html));
  }
  if (!text) throw new Error(`halaman ${finalUrl} tidak berisi teks terbaca (mungkin butuh JavaScript/login)`);
  let truncated = truncatedBytes;
  if (text.length > FETCH_MAX_CHARS) { text = text.slice(0, FETCH_MAX_CHARS); truncated = true; }
  const head = `[web_fetch: ${finalUrl}${title ? ' — ' + title : ''} · ${text.length} char${truncated ? ' · terpotong' : ''}]`;
  return {
    url: finalUrl, title, text, truncated,
    formatted: head + '\n' + text + (truncated ? '\n… [isi terpotong — halaman lebih panjang dari batas]' : ''),
  };
}

module.exports = {
  webSearch, webFetch, formatSearchResult,
  parseBingResults, parseDdgResults, decodeBingUrl, decodeDdgUrl,
  decodeEntities, stripTags, extractReadable,
  assertPublicUrl, assertPublicHost, isPrivateIp, readBodyCapped,
  SEARCH_ENDPOINTS, SEARCH_TIMEOUT_MS, FETCH_TIMEOUT_MS, FETCH_MAX_CHARS, MAX_REDIRECTS,
};
