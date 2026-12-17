'use strict';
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
  return String(s ?? '')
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
  return decodeEntities(String(html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ''));
}
function cleanText(s) {
  return String(s ?? '').replace(/[ \t\r\f\v]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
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
      const decoded = Buffer.from(m[1], 'base64url').toString('utf8');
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
  const blocks = String(html ?? '').split(/<li[^>]*class="b_algo"[^>]*>/i).slice(1);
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
  const src = String(html ?? '');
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
      if (check.unref) check.unref();
    });
    return await Promise.race([
      doFetch(url, {
        signal: ctrl.signal,
        redirect: 'follow',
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

// Baca body respons dengan batas byte (streaming; berhenti di batas).
async function readBodyCapped(res, maxBytes) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text();
    return { text: text.slice(0, maxBytes), truncatedBytes: text.length > maxBytes };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  let truncatedBytes = false;
  for (;;) {
    const { done, value } = await reader.read();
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
  text += decoder.decode();
  return { text, truncatedBytes };
}

// web_search: coba endpoint berurutan sampai ada yang membalas hasil.
// Semua gagal -> error jujur merangkum sebab per endpoint.
async function webSearch(query, { count = 8, signal, fetchImpl, timeoutMs = SEARCH_TIMEOUT_MS, endpoints = SEARCH_ENDPOINTS } = {}) {
  const q = String(query ?? '').trim();
  if (!q) throw new Error('query pencarian kosong');
  const n = Math.max(1, Math.min(10, Math.floor(Number(count) || 8)));
  const failures = [];
  for (const ep of endpoints) {
    let res;
    try {
      res = await fetchWithTimeout(ep.url(q), { timeoutMs, signal, fetchImpl });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      failures.push(`${ep.name}: ${e.message}`);
      continue;
    }
    if (!res.ok) { failures.push(`${ep.name}: HTTP ${res.status}`); continue; }
    let html;
    try { ({ text: html } = await readBodyCapped(res, 1024 * 1024)); }
    catch (e) { failures.push(`${ep.name}: gagal membaca respons (${e.message})`); continue; }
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
  let src = String(html ?? '');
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

// web_fetch: ambil halaman http/https -> teks terbaca maks ~12k char.
async function webFetch(url, { signal, fetchImpl, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const raw = String(url ?? '').trim();
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error(`URL tidak valid: ${raw || '(kosong)'}`); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`URL ditolak: hanya http/https yang boleh diambil (diterima ${parsed.protocol}//)`);
  }
  let res;
  try {
    res = await fetchWithTimeout(parsed.href, {
      timeoutMs, signal, fetchImpl,
      headers: { Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5' },
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error(`gagal mengambil ${parsed.href}: ${e.message}`);
  }
  if (!res.ok) throw new Error(`gagal mengambil ${parsed.href}: HTTP ${res.status}`);
  const finalUrl = res.url || parsed.href;
  const { text: html, truncatedBytes } = await readBodyCapped(res, FETCH_MAX_BYTES);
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
  SEARCH_ENDPOINTS, SEARCH_TIMEOUT_MS, FETCH_TIMEOUT_MS, FETCH_MAX_CHARS,
};
