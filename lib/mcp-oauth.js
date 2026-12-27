'use strict';
// OAuth 2.1 client untuk MCP streamable HTTP (v0.34.0), mengikuti
// spesifikasi otorisasi MCP: discovery Protected Resource Metadata
// (RFC 9728, dari header WWW-Authenticate atau .well-known),
// metadata authorization server (RFC 8414 / OpenID Connect
// Discovery), dynamic client registration (RFC 7591) bila server
// mendukungnya, authorization code + PKCE S256 (wajib; server yang
// tidak mengiklankan S256 ditolak), parameter resource (RFC 8707),
// refresh token dengan rotasi, dan revokasi (RFC 7009) bila ada.
// Token + client hasil registrasi disimpan di ~/.keya/mcp-oauth.json
// (0600, di luar repo, kunci = hash URL server). Token tidak pernah
// ditulis ke log/error; pesan error OAuth hanya mengambil field
// error/error_description dari respons server.
// Keamanan transport: endpoint OAuth wajib https, kecuali loopback
// (127.0.0.1/localhost/::1) untuk server lokal/pengembangan.
// Redirect pada request metadata/token ditolak (manual) supaya
// kredensial tidak diteruskan ke host lain.
const fs = require('fs');
const copy = require('./copy');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { keyaDir, hashContent } = require('./trust');
const { fetch: compatFetch, AbortController, readTextCapped } = require('./compat');
const { isPrivateIp } = require('./web');

const MAX_BODY = 256 * 1024;
const PENDING_TTL_MS = 10 * 60 * 1000;
const EXPIRY_SKEW_MS = 30 * 1000;

function oauthStorePath(home) { return path.join(keyaDir(home), 'mcp-oauth.json'); }
function recordKey(serverUrl) { return hashContent(canonicalResource(serverUrl)); }

// URI kanonis resource MCP: tanpa fragment, skema/host huruf kecil
// (URL sudah menormalkan), garis miring akhir tidak membedakan.
function canonicalResource(serverUrl) {
  const u = new URL(serverUrl);
  u.hash = '';
  let href = u.href;
  if (href.length > 1 && href.endsWith('/')) href = href.slice(0, -1);
  return href;
}
function sameResource(a, b) {
  try { return canonicalResource(a) === canonicalResource(b); } catch { return false; }
}
function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || h.startsWith('127.');
}
function assertSecureUrl(raw, label) {
  let u;
  try { u = new URL(raw); } catch { throw new Error(`${label} bukan URL valid: ${raw}`); }
  // https ke IP privat/link-local literal ditolak (temuan 44):
  // metadata server jahat tidak boleh mengarahkan discovery/token
  // ke jaringan lokal (SSRF). Loopback http tetap jalur dev sah;
  // hostname publik yang resolve privat adalah batas DNS terpisah.
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (u.protocol === 'https:' && !isLoopbackHost(host) && net.isIP(host) && isPrivateIp(host)) {
    throw new Error(`${label} menunjuk IP privat ${host} — ditolak (endpoint OAuth harus publik atau loopback)`);
  }
  if (u.protocol === 'https:') return u.href;
  if (u.protocol === 'http:' && isLoopbackHost(u.hostname)) return u.href;
  throw new Error(`${label} wajib https (http hanya untuk loopback): ${raw}`);
}
function base64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function pkcePair() {
  const verifier = base64url(crypto.randomBytes(48)); // 64 karakter
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

// Parse header WWW-Authenticate: Bearer resource_metadata="...",
// scope="...", error="...".
function parseWwwAuthenticate(header) {
  const out = {};
  if (!header || typeof header !== 'string') return out;
  const re = /([A-Za-z_-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(header)) !== null) out[m[1].toLowerCase()] = m[2];
  return {
    resourceMetadata: out.resource_metadata || null,
    scope: out.scope || null,
    error: out.error || null,
    errorDescription: out.error_description || null,
  };
}

// --- Penyimpanan token ------------------------------------------------
function loadStore(home) {
  try {
    const j = JSON.parse(fs.readFileSync(oauthStorePath(home), 'utf8'));
    if (j && typeof j === 'object' && j.records && typeof j.records === 'object') {
      return { version: 1, records: j.records };
    }
  } catch {}
  return { version: 1, records: {} };
}
function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
  catch { const end = Date.now() + ms; while (Date.now() < end) { /* tunggu */ } }
}
// Baca-ubah-tulis store di bawah lock antar-proses + tulis atomik
// 0600: refresh bersamaan dari dua sesi tidak saling menimpa rotasi
// refresh token.
function mutateStore(home, fn) {
  const dir = keyaDir(home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = oauthStorePath(home);
  const lock = file + '.lock';
  const deadline = Date.now() + 5000;
  let fd = null;
  for (;;) {
    try { fd = fs.openSync(lock, 'wx', 0o600); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let stale = false;
      try { stale = Date.now() - fs.statSync(lock).mtimeMs > 10000; } catch { stale = true; }
      if (stale) { try { fs.unlinkSync(lock); } catch {} continue; }
      if (Date.now() >= deadline) throw new Error('penyimpanan token MCP OAuth sedang ditulis proses lain — coba lagi sebentar');
      sleepSync(15);
    }
  }
  try {
    const store = loadStore(home);
    const result = fn(store);
    const tmp = path.join(dir, `.mcp-oauth.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
    try {
      fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch {}
      throw e;
    }
    try { fs.chmodSync(file, 0o600); } catch {}
    return result;
  } finally {
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(lock); } catch {}
  }
}
function getRecord(serverUrl, home) {
  return loadStore(home).records[recordKey(serverUrl)] || null;
}
function saveRecord(serverUrl, patch, home) {
  const key = recordKey(serverUrl);
  return mutateStore(home, (store) => {
    const prev = store.records[key] || {};
    const next = { ...prev, ...patch, resource: canonicalResource(serverUrl) };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    store.records[key] = next;
    return next;
  });
}

// --- HTTP JSON kecil (metadata/token/registrasi/revokasi) -------------
async function fetchJson(fetchImpl, url, { method = 'GET', headers = {}, body = null, timeoutSec = 15, signal = null, label = 'OAuth' } = {}) {
  const doFetch = fetchImpl || compatFetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(1, timeoutSec) * 1000);
  if (timer.unref) timer.unref();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) { clearTimeout(timer); const e = new Error('Dibatalkan oleh user (Ctrl+C).'); e.name = 'AbortError'; throw e; }
    signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    let res;
    try {
      res = await doFetch(url, { method, headers, body, signal: ctrl.signal, redirect: 'manual' });
    } catch (e) {
      if (signal && signal.aborted) { const err = new Error('Dibatalkan oleh user (Ctrl+C).'); err.name = 'AbortError'; throw err; }
      if (ctrl.signal.aborted) throw new Error(`${label}: timeout ${timeoutSec} detik menghubungi ${url}`);
      throw new Error(`${label}: tidak terhubungi (${url}): ${copy.humanError(e)}`);
    }
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`${label}: ${url} membalas redirect HTTP ${res.status} — ditolak (kredensial tidak diteruskan ke host lain)`);
    }
    const capped = await readTextCapped(res, MAX_BODY);
    if (capped.truncated) throw new Error(`${label}: respons ${url} lebih dari ${copy.fmtKB(256)} — ditolak`);
    const text = capped.text;
    let json = null;
    if (text.trim()) { try { json = JSON.parse(text); } catch {} }
    return { status: res.status, ok: res.status >= 200 && res.status < 300, json, headers: res.headers };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}
function oauthErrorText(label, r) {
  const j = r.json || {};
  const parts = [j.error, j.error_description].filter(v => typeof v === 'string' && v);
  return `${label} gagal (HTTP ${r.status})${parts.length ? ': ' + parts.join(' — ').slice(0, 300) : ''}`;
}

// --- Discovery ----------------------------------------------------------
// Kandidat URL metadata dengan penyisipan .well-known di antara host
// dan path (RFC 8414/9728), lalu varian root.
function wellKnownCandidates(baseUrl, wellKnown) {
  const u = new URL(baseUrl);
  const p = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '');
  const out = [];
  if (p) out.push(u.origin + '/.well-known/' + wellKnown + p);
  out.push(u.origin + '/.well-known/' + wellKnown);
  return [...new Set(out)];
}

async function discoverProtectedResource(server, { fetchImpl, wwwAuthenticate = null, signal = null } = {}) {
  const label = `MCP OAuth "${server.name}"`;
  const hinted = wwwAuthenticate && wwwAuthenticate.resourceMetadata;
  const candidates = hinted
    ? [assertSecureUrl(hinted, label + ': resource_metadata')]
    : wellKnownCandidates(server.url, 'oauth-protected-resource');
  let lastError = null;
  for (const url of candidates) {
    const r = await fetchJson(fetchImpl, url, {
      headers: { Accept: 'application/json' }, timeoutSec: server.timeout, signal,
      label: label + ' discovery resource',
    });
    if (r.status === 404) { lastError = new Error(`${label}: protected resource metadata tidak ditemukan di ${url}`); continue; }
    if (!r.ok || !r.json) throw new Error(oauthErrorText(label + ' discovery resource', r));
    const meta = r.json;
    // Wajib cocok dengan server yang diminta (anti token dikirim ke
    // resource lain): metadata resource harus sama dengan URL MCP.
    if (typeof meta.resource !== 'string' || !sameResource(meta.resource, server.url)) {
      throw new Error(`${label}: protected resource metadata menyebut resource "${meta.resource}" yang tidak cocok dengan URL server ${server.url} — ditolak`);
    }
    const servers = Array.isArray(meta.authorization_servers)
      ? meta.authorization_servers.filter(s => typeof s === 'string' && s) : [];
    if (!servers.length) throw new Error(`${label}: protected resource metadata tanpa authorization_servers — server tidak mendukung OAuth MCP`);
    return {
      resource: canonicalResource(server.url),
      authorizationServers: servers,
      scopesSupported: Array.isArray(meta.scopes_supported)
        ? meta.scopes_supported.filter(s => typeof s === 'string') : [],
      metadataUrl: url,
    };
  }
  throw lastError || new Error(label + ': discovery resource gagal');
}

async function discoverAuthorizationServer(server, issuer, { fetchImpl, signal = null } = {}) {
  const label = `MCP OAuth "${server.name}"`;
  assertSecureUrl(issuer, label + ': authorization server');
  const u = new URL(issuer);
  const p = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '');
  const candidates = [...new Set([
    ...(p ? [u.origin + '/.well-known/oauth-authorization-server' + p] : []),
    ...(p ? [u.origin + '/.well-known/openid-configuration' + p] : []),
    ...(p ? [u.origin + p + '/.well-known/openid-configuration'] : []),
    u.origin + '/.well-known/oauth-authorization-server',
    u.origin + '/.well-known/openid-configuration',
  ])];
  let lastError = null;
  for (const url of candidates) {
    const r = await fetchJson(fetchImpl, url, {
      headers: { Accept: 'application/json' }, timeoutSec: server.timeout, signal,
      label: label + ' discovery authorization server',
    });
    if (r.status === 404) { lastError = new Error(`${label}: metadata authorization server tidak ditemukan di ${url}`); continue; }
    if (!r.ok || !r.json) throw new Error(oauthErrorText(label + ' discovery authorization server', r));
    const meta = r.json;
    if (typeof meta.issuer !== 'string' || !sameResource(meta.issuer, issuer)) {
      throw new Error(`${label}: metadata issuer "${meta.issuer}" tidak cocok dengan authorization server ${issuer} — ditolak`);
    }
    // PKCE wajib: AS yang tidak mengiklankan S256 ditolak (spesifikasi
    // MCP mewajibkan client memverifikasi dukungan PKCE dari metadata).
    const methods = Array.isArray(meta.code_challenge_methods_supported)
      ? meta.code_challenge_methods_supported : [];
    if (!methods.includes('S256')) {
      throw new Error(`${label}: authorization server tidak mengiklankan PKCE S256 (code_challenge_methods_supported) — login ditolak demi keamanan`);
    }
    if (Array.isArray(meta.response_types_supported) && !meta.response_types_supported.includes('code')) {
      throw new Error(`${label}: authorization server tidak mendukung response_type=code`);
    }
    if (Array.isArray(meta.grant_types_supported) && !meta.grant_types_supported.includes('authorization_code')) {
      throw new Error(`${label}: authorization server tidak mendukung grant authorization_code`);
    }
    return {
      issuer: meta.issuer,
      authorizationEndpoint: assertSecureUrl(meta.authorization_endpoint, label + ': authorization_endpoint'),
      tokenEndpoint: assertSecureUrl(meta.token_endpoint, label + ': token_endpoint'),
      registrationEndpoint: meta.registration_endpoint
        ? assertSecureUrl(meta.registration_endpoint, label + ': registration_endpoint') : null,
      revocationEndpoint: meta.revocation_endpoint
        ? assertSecureUrl(meta.revocation_endpoint, label + ': revocation_endpoint') : null,
      tokenEndpointAuthMethods: Array.isArray(meta.token_endpoint_auth_methods_supported)
        ? meta.token_endpoint_auth_methods_supported : ['client_secret_basic'],
      scopesSupported: Array.isArray(meta.scopes_supported)
        ? meta.scopes_supported.filter(s => typeof s === 'string') : [],
      metadataUrl: url,
    };
  }
  throw lastError || new Error(label + ': discovery authorization server gagal');
}

async function discover(server, opts = {}) {
  const prm = await discoverProtectedResource(server, opts);
  let lastError = null;
  for (const issuer of prm.authorizationServers) {
    try {
      const as = await discoverAuthorizationServer(server, issuer, opts);
      return { ...prm, authorizationServer: as };
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      lastError = e;
    }
  }
  throw lastError;
}

// --- Registrasi client ----------------------------------------------------
function pickAuthMethod(methods, hasSecret) {
  const list = Array.isArray(methods) && methods.length ? methods : ['client_secret_basic'];
  if (!hasSecret) return 'none';
  if (list.includes('client_secret_basic')) return 'client_secret_basic';
  if (list.includes('client_secret_post')) return 'client_secret_post';
  return 'client_secret_basic';
}

async function ensureClient(server, discovery, redirectUri, { fetchImpl, home, signal = null, scope = '' } = {}) {
  const label = `MCP OAuth "${server.name}"`;
  const cfg = server.oauth || {};
  const as = discovery.authorizationServer;
  if (cfg.clientId) {
    return {
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret || null,
      authMethod: pickAuthMethod(as.tokenEndpointAuthMethods, !!cfg.clientSecret),
      registered: false,
    };
  }
  const stored = getRecord(server.url, home);
  // Client hasil DCR hanya dipakai ulang bila redirect URI-nya sama
  // persis dengan yang terdaftar — port loopback ephemeral berubah
  // tiap login, dan AS yang benar menolak redirect_uri tak terdaftar.
  if (stored && stored.clientId && stored.issuer === as.issuer && !stored.clientFromConfig &&
      stored.registeredRedirectUri === redirectUri) {
    return {
      clientId: stored.clientId,
      clientSecret: stored.clientSecret || null,
      authMethod: stored.authMethod || pickAuthMethod(as.tokenEndpointAuthMethods, !!stored.clientSecret),
      registered: false,
    };
  }
  if (!as.registrationEndpoint) {
    throw new Error(`${label}: authorization server tidak mendukung dynamic client registration — daftarkan client manual lalu isi "oauth": { "clientId": "..." } di config server ini`);
  }
  const body = {
    client_name: 'Agentic Keya',
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
  if (scope) body.scope = scope;
  const r = await fetchJson(fetchImpl, as.registrationEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body), timeoutSec: server.timeout, signal,
    label: label + ' registrasi client',
  });
  if (!r.ok || !r.json || typeof r.json.client_id !== 'string' || !r.json.client_id) {
    throw new Error(oauthErrorText(label + ' registrasi client', r));
  }
  const client = {
    clientId: r.json.client_id,
    clientSecret: typeof r.json.client_secret === 'string' && r.json.client_secret ? r.json.client_secret : null,
    authMethod: r.json.token_endpoint_auth_method || (r.json.client_secret ? 'client_secret_basic' : 'none'),
    registered: true,
  };
  saveRecord(server.url, {
    serverName: server.name, issuer: as.issuer,
    clientId: client.clientId, clientSecret: client.clientSecret || undefined,
    authMethod: client.authMethod, clientFromConfig: false,
    registeredRedirectUri: redirectUri,
  }, home);
  return client;
}

// --- Login (authorization code + PKCE) -----------------------------------
// Mulai login: discovery + registrasi bila perlu + simpan pending
// (state/verifier, kedaluwarsa 10 menit) + URL otorisasi untuk user.
async function beginLogin(server, { fetchImpl, home, signal = null, redirectUri, wwwAuthenticate = null } = {}) {
  if (!redirectUri) throw new Error('beginLogin butuh redirectUri loopback');
  let discovery;
  try {
    discovery = await discover(server, { fetchImpl, wwwAuthenticate, signal });
  } catch (e) {
    // Server yang tidak memasang .well-known PRM biasanya menunjuk
    // metadata-nya lewat WWW-Authenticate pada 401: probe satu
    // initialize tanpa auth, lalu discovery ulang dari petunjuk itu.
    if (wwwAuthenticate || (e && e.name === 'AbortError')) throw e;
    const probe = await fetchJson(fetchImpl, server.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'Agentic Keya', version: '0.0.0' } } }),
      timeoutSec: server.timeout, signal, label: `MCP OAuth "${server.name}" probe`,
    }).catch(() => null);
    const hint = probe && probe.headers && typeof probe.headers.get === 'function'
      ? parseWwwAuthenticate(probe.headers.get('www-authenticate')) : {};
    if (!hint.resourceMetadata) throw e;
    discovery = await discover(server, { fetchImpl, wwwAuthenticate: hint, signal });
    wwwAuthenticate = hint;
  }
  const as = discovery.authorizationServer;
  const stored = getRecord(server.url, home);
  const cfgScopes = (server.oauth && server.oauth.scopes) || [];
  const scope = (stored && stored.stepUpScope) ||
    (wwwAuthenticate && wwwAuthenticate.scope) ||
    (cfgScopes.length ? cfgScopes.join(' ') : '') ||
    discovery.scopesSupported.join(' ');
  const client = await ensureClient(server, discovery, redirectUri, { fetchImpl, home, signal, scope });
  const { verifier, challenge } = pkcePair();
  const state = base64url(crypto.randomBytes(32));
  const pending = {
    state, verifier, redirectUri, scope,
    issuer: as.issuer,
    authorizationEndpoint: as.authorizationEndpoint,
    tokenEndpoint: as.tokenEndpoint,
    revocationEndpoint: as.revocationEndpoint,
    clientId: client.clientId,
    clientSecret: client.clientSecret || undefined,
    authMethod: client.authMethod,
    clientFromConfig: !!(server.oauth && server.oauth.clientId),
    expiresAt: Date.now() + PENDING_TTL_MS,
  };
  saveRecord(server.url, {
    serverName: server.name, issuer: as.issuer,
    clientId: client.clientId,
    clientSecret: client.clientSecret || undefined,
    authMethod: client.authMethod,
    clientFromConfig: pending.clientFromConfig,
    tokenEndpoint: as.tokenEndpoint,
    revocationEndpoint: as.revocationEndpoint || undefined,
    pending, stepUpScope: undefined,
  }, home);
  const u = new URL(as.authorizationEndpoint);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', client.clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  if (scope) u.searchParams.set('scope', scope);
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('resource', discovery.resource);
  return { authorizationUrl: u.href, discovery, scope, clientId: client.clientId, registered: client.registered };
}

function clientAuth(client, form, headers) {
  if (client.clientSecret && client.authMethod === 'client_secret_basic') {
    headers.Authorization = 'Basic ' + Buffer.from(
      encodeURIComponent(client.clientId) + ':' + encodeURIComponent(client.clientSecret)).toString('base64');
  } else {
    form.set('client_id', client.clientId);
    if (client.clientSecret && client.authMethod === 'client_secret_post') {
      form.set('client_secret', client.clientSecret);
    }
  }
}

async function tokenRequest(server, { fetchImpl, signal = null, tokenEndpoint, client, form, label }) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  clientAuth(client, form, headers);
  const r = await fetchJson(fetchImpl, tokenEndpoint, {
    method: 'POST', headers, body: form.toString(),
    timeoutSec: server.timeout, signal, label,
  });
  if (!r.ok || !r.json) {
    const err = new Error(oauthErrorText(label, r));
    err.oauthError = r.json && typeof r.json.error === 'string' ? r.json.error : null;
    err.status = r.status;
    throw err;
  }
  const j = r.json;
  if (typeof j.access_token !== 'string' || !j.access_token) {
    throw new Error(label + ': respons token tanpa access_token — ditolak');
  }
  if (j.token_type !== undefined && String(j.token_type).toLowerCase() !== 'bearer') {
    throw new Error(label + `: token_type "${j.token_type}" bukan Bearer — ditolak`);
  }
  return j;
}

function storeTokens(server, home, base, j) {
  const now = Date.now();
  const expiresIn = Number(j.expires_in);
  return saveRecord(server.url, {
    ...base,
    accessToken: j.access_token,
    refreshToken: typeof j.refresh_token === 'string' && j.refresh_token
      ? j.refresh_token : (base.refreshToken || undefined),
    scope: typeof j.scope === 'string' && j.scope ? j.scope : (base.scope || undefined),
    expiresAt: Number.isFinite(expiresIn) && expiresIn >= 0 ? now + expiresIn * 1000 : null,
    obtainedAt: new Date(now).toISOString(),
    pending: undefined,
  }, home);
}

// Selesaikan login dengan kode dari redirect loopback / tempelan user.
async function completeLogin(server, { code, state = null, fetchImpl, home, signal = null } = {}) {
  const label = `MCP OAuth "${server.name}"`;
  const rec = getRecord(server.url, home);
  const pending = rec && rec.pending;
  if (!pending) {
    throw new Error(`${label}: tidak ada login yang menunggu kode — mulai dengan /mcp login ${server.name}`);
  }
  if (Date.now() > pending.expiresAt) {
    saveRecord(server.url, { pending: undefined }, home);
    throw new Error(`${label}: login kedaluwarsa (lebih dari 10 menit) — ulangi /mcp login ${server.name}`);
  }
  if (state !== null && state !== pending.state) {
    throw new Error(`${label}: state redirect tidak cocok — kode ditolak (kemungkinan CSRF), ulangi /mcp login ${server.name}`);
  }
  if (!code) throw new Error(label + ': kode otorisasi kosong');
  const form = new URLSearchParams();
  form.set('grant_type', 'authorization_code');
  form.set('code', code);
  form.set('redirect_uri', pending.redirectUri);
  form.set('code_verifier', pending.verifier);
  form.set('resource', canonicalResource(server.url));
  const j = await tokenRequest(server, {
    fetchImpl, signal, tokenEndpoint: pending.tokenEndpoint,
    client: { clientId: pending.clientId, clientSecret: pending.clientSecret, authMethod: pending.authMethod },
    form, label: label + ' tukar kode',
  });
  const saved = storeTokens(server, home, {
    serverName: server.name, issuer: pending.issuer,
    clientId: pending.clientId, clientSecret: pending.clientSecret,
    authMethod: pending.authMethod, clientFromConfig: pending.clientFromConfig,
    tokenEndpoint: pending.tokenEndpoint,
    revocationEndpoint: pending.revocationEndpoint || undefined,
    scope: pending.scope || undefined, refreshToken: undefined,
  }, j);
  return { scope: saved.scope || '', expiresAt: saved.expiresAt, hasRefresh: !!saved.refreshToken };
}

// Input tempelan user: URL redirect penuh (disarankan, state ikut
// terverifikasi) atau kode polos.
function parseCallbackInput(input) {
  const raw = String(input || '').trim();
  if (!raw) return { code: null, state: null, error: null };
  try {
    const u = new URL(raw);
    return {
      code: u.searchParams.get('code'),
      state: u.searchParams.get('state'),
      error: u.searchParams.get('error'),
      errorDescription: u.searchParams.get('error_description'),
    };
  } catch {
    return { code: raw, state: null, error: null };
  }
}

// --- Token aktif + refresh -------------------------------------------------
const refreshInFlight = new Map(); // kunci record -> Promise (single-flight)

function tokenValid(rec, now = Date.now()) {
  return !!(rec && rec.accessToken && (rec.expiresAt === null || rec.expiresAt === undefined ||
    rec.expiresAt > now + EXPIRY_SKEW_MS));
}

async function refreshTokens(server, { fetchImpl, home, signal = null } = {}) {
  const key = recordKey(server.url) + '|' + (home || '');
  if (refreshInFlight.has(key)) return refreshInFlight.get(key);
  const run = (async () => {
    const label = `MCP OAuth "${server.name}"`;
    const rec = getRecord(server.url, home);
    if (!rec || !rec.refreshToken) return null;
    if (!rec.tokenEndpoint || !rec.clientId) {
      throw new Error(`${label}: data refresh tidak lengkap — login ulang dengan /mcp login ${server.name}`);
    }
    const form = new URLSearchParams();
    form.set('grant_type', 'refresh_token');
    form.set('refresh_token', rec.refreshToken);
    form.set('resource', canonicalResource(server.url));
    let j;
    try {
      j = await tokenRequest(server, {
        fetchImpl, signal, tokenEndpoint: rec.tokenEndpoint,
        client: { clientId: rec.clientId, clientSecret: rec.clientSecret, authMethod: rec.authMethod },
        form, label: label + ' refresh token',
      });
    } catch (e) {
      if (e.oauthError === 'invalid_grant') {
        // Refresh token dicabut/kedaluwarsa: bersihkan token lokal,
        // user harus login ulang — jangan retry membabi buta.
        saveRecord(server.url, { accessToken: undefined, refreshToken: undefined, expiresAt: undefined }, home);
        throw new Error(`${label}: refresh token ditolak server (invalid_grant, mungkin dicabut) — login ulang dengan /mcp login ${server.name}`);
      }
      throw e;
    }
    const saved = storeTokens(server, home, {
      serverName: server.name, issuer: rec.issuer,
      clientId: rec.clientId, clientSecret: rec.clientSecret,
      authMethod: rec.authMethod, clientFromConfig: rec.clientFromConfig,
      tokenEndpoint: rec.tokenEndpoint, revocationEndpoint: rec.revocationEndpoint,
      scope: rec.scope, refreshToken: rec.refreshToken,
    }, j);
    return saved.accessToken;
  })();
  refreshInFlight.set(key, run);
  try { return await run; } finally { refreshInFlight.delete(key); }
}

// Access token siap pakai: yang tersimpan bila masih berlaku, refresh
// otomatis bila kedaluwarsa, null bila belum login/tidak bisa refresh.
async function getAccessToken(server, { fetchImpl, home, signal = null } = {}) {
  const rec = getRecord(server.url, home);
  if (!rec || !rec.accessToken) return null;
  if (tokenValid(rec)) return rec.accessToken;
  if (rec.refreshToken) return refreshTokens(server, { fetchImpl, home, signal });
  return null;
}

function noteStepUpScope(server, scope, home) {
  if (!scope) return;
  try { saveRecord(server.url, { stepUpScope: scope }, home); } catch {}
}

function oauthStatus(server, home) {
  const rec = getRecord(server.url, home);
  if (!rec || !rec.accessToken) {
    return { state: rec && rec.pending && Date.now() <= rec.pending.expiresAt ? 'pending' : 'none' };
  }
  if (tokenValid(rec)) return { state: 'valid', expiresAt: rec.expiresAt || null, scope: rec.scope || '' };
  return { state: rec.refreshToken ? 'expired-refresh' : 'expired', expiresAt: rec.expiresAt || null, scope: rec.scope || '' };
}

// Cabut token: revokasi ke server bila endpoint ada DAN pemanggil
// mengizinkan request (server project belum dipercaya = tanpa request
// apa pun, hanya hapus lokal). Token lokal selalu dibersihkan;
// registrasi client dipertahankan supaya login berikut tidak perlu
// registrasi ulang.
async function revokeTokens(server, { fetchImpl, home, signal = null, allowRequest = true } = {}) {
  const label = `MCP OAuth "${server.name}"`;
  const rec = getRecord(server.url, home);
  if (!rec || (!rec.accessToken && !rec.refreshToken && !rec.pending)) {
    return { had: false, revoked: false, note: 'tidak ada token tersimpan' };
  }
  let revoked = false;
  let note = null;
  const token = rec.refreshToken || rec.accessToken;
  if (allowRequest && token && rec.revocationEndpoint && rec.clientId) {
    try {
      const form = new URLSearchParams();
      form.set('token', token);
      form.set('token_type_hint', rec.refreshToken ? 'refresh_token' : 'access_token');
      const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
      clientAuth({ clientId: rec.clientId, clientSecret: rec.clientSecret, authMethod: rec.authMethod }, form, headers);
      const r = await fetchJson(fetchImpl, rec.revocationEndpoint, {
        method: 'POST', headers, body: form.toString(),
        timeoutSec: server.timeout, signal, label: label + ' revokasi',
      });
      if (r.ok) revoked = true;
      else note = oauthErrorText(label + ' revokasi', r);
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      note = e.message;
    }
  } else if (token && !rec.revocationEndpoint) {
    note = 'server tidak menyediakan revocation endpoint — token hanya dihapus lokal';
  } else if (token && !allowRequest) {
    note = 'server project belum dipercaya — tanpa request ke server, token hanya dihapus lokal';
  }
  saveRecord(server.url, {
    accessToken: undefined, refreshToken: undefined, expiresAt: undefined,
    pending: undefined, stepUpScope: undefined,
  }, home);
  return { had: true, revoked, note };
}

// --- Redirect loopback ------------------------------------------------------
// Server callback 127.0.0.1 sesaat: browser di HP yang sama (Termux)
// diarahkan authorization server ke sini sesudah user menyetujui.
// Port 0 = ephemeral; port tetap dari config oauth.redirectPort untuk
// client yang redirect URI-nya sudah terdaftar manual.
function startLoopbackCallback({ port = 0, timeoutMs = 5 * 60 * 1000, signal = null } = {}) {
  return new Promise((resolveStart, rejectStart) => {
    let resolveCode;
    let rejectCode;
    const promise = new Promise((res, rej) => { resolveCode = res; rejectCode = rej; });
    // Hindari unhandled rejection bila pemanggil memilih jalur manual.
    promise.catch(() => {});
    let settled = false;
    const srv = http.createServer((req, res) => {
      let u;
      try { u = new URL(req.url, 'http://127.0.0.1'); } catch { res.writeHead(400); res.end(); return; }
      if (u.pathname !== '/callback') { res.writeHead(404); res.end('tidak ditemukan'); return; }
      const code = u.searchParams.get('code');
      const state = u.searchParams.get('state');
      const error = u.searchParams.get('error');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><title>Agentic Keya</title>' +
        '<p>' + (error ? 'Login MCP gagal/dibatalkan. Kembali ke terminal.' :
          'Login MCP diterima. Kembali ke terminal Agentic Keya.') + '</p>');
      if (settled) return;
      settled = true;
      cleanup();
      if (error) rejectCode(new Error('authorization server menolak: ' + error +
        (u.searchParams.get('error_description') ? ' — ' + u.searchParams.get('error_description') : '')));
      else if (!code) rejectCode(new Error('redirect tanpa kode otorisasi'));
      else resolveCode({ code, state });
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectCode(new Error('menunggu redirect login terlalu lama (5 menit) — ulangi /mcp login, atau tempel URL redirect dengan /mcp login <nama> <url>'));
    }, timeoutMs);
    if (timer.unref) timer.unref();
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const e = new Error('Dibatalkan oleh user (Ctrl+C). Login yang menunggu tetap tersimpan 10 menit — selesaikan dengan /mcp login <nama> <url-redirect-atau-kode>.');
      e.name = 'AbortError';
      rejectCode(e);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    function cleanup() {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      try { srv.close(); } catch {}
    }
    srv.on('error', (e) => {
      cleanup();
      rejectStart(new Error(`gagal membuka port callback loopback ${port || '(ephemeral)'}: ${copy.humanError(e)}`));
    });
    srv.listen(port, '127.0.0.1', () => {
      const actual = srv.address().port;
      resolveStart({
        redirectUri: `http://127.0.0.1:${actual}/callback`,
        port: actual,
        promise,
        close() { if (!settled) { settled = true; cleanup(); } },
      });
    });
  });
}

// Buka URL di browser perangkat (Termux: termux-open-url). Kegagalan
// tidak fatal — URL selalu juga ditampilkan untuk dibuka manual.
function openBrowser(url) {
  const isTermux = !!process.env.TERMUX_VERSION ||
    String(process.env.PREFIX || '').includes('com.termux');
  const cmd = isTermux ? 'termux-open-url'
    : process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' && !isTermux ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch { return false; }
}

module.exports = {
  oauthStorePath, canonicalResource, sameResource, isLoopbackHost,
  parseWwwAuthenticate, pkcePair, base64url, discover, beginLogin,
  completeLogin, parseCallbackInput, getAccessToken, refreshTokens,
  revokeTokens, oauthStatus, noteStepUpScope, getRecord,
  startLoopbackCallback, openBrowser, tokenValid,
};
