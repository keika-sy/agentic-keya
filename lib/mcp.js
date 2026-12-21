'use strict';
// MCP client stdio (v0.29.0): server eksternal dari .keya/mcp.json
// (project) + ~/.keya/mcp.json (global), format
// { "servers": { "<nama>": { "command": "...", "args": [...],
//   "env": {...}, "timeout": 30 } } }.
// Protokol JSON-RPC 2.0 newline-delimited di stdio: initialize ->
// notifications/initialized -> tools/list -> tools/call. Tool server
// terekspos ke model sebagai mcp__<server>__<tool> (nama disanitasi,
// skema dari inputSchema server) dan lewat gate izin yang sama seperti
// tool tulis: mode plan MENOLAK semua tool MCP (server eksternal tidak
// bisa dibuktikan read-only, jadi diperlakukan berbahaya secara
// default), mode ask prompt per panggilan, yolo langsung.
// Keamanan: server project = perintah pihak ketiga — wajib trust per
// hash entri config server itu (/trust mcp/<nama>) sebelum di-start;
// config berubah = hash beda = trust lagi. Global milik user sendiri.
// Env anak: hanya variabel dasar (PATH/HOME/LANG/TERM/TMPDIR/USER)
// + env eksplisit config — apiKey config/env provider TIDAK bocor.
// Server mati/error/timeout = error tool jujur, sesi tidak jatuh;
// panggilan berikut mencoba start ulang. Proses anak dibersihkan
// closeAll() saat sesi keluar.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { hashContent, isExecutionTrusted, keyaDir } = require('./trust');
const { truncateMiddle } = require('./tools');
const { fetch, AbortController } = require('./compat');

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const PROTOCOL_VERSION = '2024-11-05';
const DEFAULT_TIMEOUT_SEC = 30;
const MAX_TIMEOUT_SEC = 300;
const ENV_ALLOWLIST = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'USER', 'SHELL'];

function globalMcpPath(home) { return path.join(keyaDir(home), 'mcp.json'); }
function projectMcpPath(cwd) { return path.join(cwd || process.cwd(), '.keya', 'mcp.json'); }

function clampTimeout(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_SEC;
  return Math.min(MAX_TIMEOUT_SEC, Math.max(1, Math.floor(n)));
}

// Baca satu file mcp.json. File tidak ada = kosong (bukan masalah);
// JSON rusak / bentuk salah = problems jujur, server lain tetap jalan.
function readMcpFile(file, source, problems) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) {
    if (e.code !== 'ENOENT') problems.push({ name: source, source, reason: `mcp.json tidak terbaca: ${e.message}` });
    return [];
  }
  let j;
  try { j = JSON.parse(raw); }
  catch (e) {
    problems.push({ name: source, source, reason: `mcp.json JSON rusak: ${e.message} — dilewati` });
    return [];
  }
  const servers = j && typeof j === 'object' ? j.servers : null;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    problems.push({ name: source, source, reason: 'mcp.json harus berbentuk { "servers": { "<nama>": { "command": "..." } } } — dilewati' });
    return [];
  }
  const out = [];
  for (const [name, cfg] of Object.entries(servers)) {
    const bad = (reason) => problems.push({ name, source, reason: `server MCP "${name}": ${reason} — dilewati` });
    if (!NAME_RE.test(name)) { bad('nama tidak valid (huruf/angka/-/_ saja, diawali huruf/angka)'); continue; }
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) { bad('config harus objek {command, args, env, timeout} atau {url, headers, timeout}'); continue; }
    // Dua transport (v0.32.1): stdio {command,...} atau streamable
    // HTTP {url, headers}. Tepat satu yang boleh diisi.
    const hasCommand = typeof cfg.command === 'string' && !!cfg.command.trim();
    const hasUrl = typeof cfg.url === 'string' && !!cfg.url.trim();
    if (hasCommand === hasUrl) { bad('isi tepat satu: "command" (stdio) atau "url" (streamable HTTP)'); continue; }
    let url = null;
    let headers = {};
    if (hasUrl) {
      try {
        const u = new URL(cfg.url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protokol');
        url = u.href;
      } catch { bad('"url" harus URL http/https valid'); continue; }
      headers = cfg.headers === undefined ? {} : cfg.headers;
      if (!headers || typeof headers !== 'object' || Array.isArray(headers) ||
          Object.values(headers).some(v => typeof v !== 'string')) { bad('"headers" harus objek string->string'); continue; }
    }
    const args = cfg.args === undefined ? [] : cfg.args;
    if (!Array.isArray(args) || args.some(a => typeof a !== 'string')) { bad('"args" harus array string'); continue; }
    const env = cfg.env === undefined ? {} : cfg.env;
    if (!env || typeof env !== 'object' || Array.isArray(env) ||
        Object.values(env).some(v => typeof v !== 'string')) { bad('"env" harus objek string->string'); continue; }
    const server = {
      name,
      source,
      transport: hasUrl ? 'http' : 'stdio',
      command: hasCommand ? cfg.command : null,
      url,
      headers: { ...headers },
      args: [...args],
      env: { ...env },
      timeout: clampTimeout(cfg.timeout),
      path: file,
    };
    // Hash per entri server (bukan seluruh file): /trust mcp/<nama>
    // mempercayai server ini saja; mengubah server lain tidak
    // menggugurkan trust ini, mengubah server ini menggugurkannya.
    // Header HTTP ikut di-hash (token di header tidak disimpan, hanya
    // sidiknya di trust store).
    server.hash = hashContent(JSON.stringify({
      name: server.name, transport: server.transport, command: server.command,
      url: server.url, headers: server.headers, args: server.args,
      env: server.env, timeout: server.timeout,
    }));
    server.trustPath = file + '#' + name;
    out.push(server);
  }
  return out;
}

// Discovery segar tiap dipanggil (config/trust yang baru berubah
// langsung berlaku). Project menang atas global bila nama sama —
// versi project tetap wajib trust, jadi tidak bisa menyusup diam-diam.
function discoverMcp({ cwd = process.cwd(), home } = {}) {
  const problems = [];
  const found = [
    ...readMcpFile(globalMcpPath(home), 'global', problems),
    ...readMcpFile(projectMcpPath(cwd), 'project', problems),
  ];
  const byName = new Map();
  const overridden = [];
  const shadowed = [];
  for (const s of found) {
    s.trusted = s.source === 'global' ? true : isExecutionTrusted(s.trustPath, s.hash, { home }); // eksekusi: selalu izin per hash (v0.30.1)
    const prev = byName.get(s.name.toLowerCase());
    if (prev && prev.source === 'global' && s.source === 'project' && !s.trusted) {
      // Server project belum dipercaya tidak menimpa server global
      // senama (pola agent): global tetap jalan, versi project tetap
      // terdaftar untuk di-/trust, sesudah dipercaya ia menang.
      shadowed.push(s);
      overridden.push({ name: s.name, source: 'project', by: 'global (project belum dipercaya — global tetap aktif)' });
      continue;
    }
    if (prev) overridden.push({ name: prev.name, source: prev.source, by: s.source });
    byName.set(s.name.toLowerCase(), s);
  }
  const servers = [...byName.values(), ...shadowed].sort((a, b) => a.name.localeCompare(b.name));
  return { servers, problems, overridden };
}

function sanitizeToolName(server, tool) {
  const clean = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, '_');
  return `mcp__${clean(server)}__${clean(tool)}`.slice(0, 64);
}
function isMcpToolName(name) { return typeof name === 'string' && name.startsWith('mcp__'); }

function childEnv(server) {
  const env = {};
  for (const k of ENV_ALLOWLIST) if (process.env[k] !== undefined) env[k] = process.env[k];
  const out = { ...env, ...server.env };
  // Locale tidak boleh dispoof config server (rendah-keamanan): LC_ALL
  // dari config project dibuang; pakai locale proses, atau C.UTF-8
  // supaya output server tetap UTF-8 (LC_ALL=C merusak teks non-ASCII).
  out.LC_ALL = process.env.LC_ALL || 'C.UTF-8';
  if (!out.LANG) out.LANG = out.LC_ALL;
  return out;
}

// Satu koneksi server: proses anak + peta request JSON-RPC pending.
class McpConnection {
  constructor(server, { cwd, version } = {}) {
    this.server = server;
    this.cwd = cwd;
    this.version = version || '0.0.0';
    this.child = null;
    this.buf = '';
    this.pending = new Map();
    this.nextId = 1;
    this.dead = null; // alasan mati (string) bila proses sudah keluar
    this.stderrTail = '';
  }

  start() {
    const s = this.server;
    let child;
    try {
      child = spawn(s.command, s.args, {
        cwd: this.cwd, env: childEnv(s), stdio: ['pipe', 'pipe', 'pipe'], detached: true,
      });
    } catch (e) {
      throw new Error(`server MCP "${s.name}" gagal di-start (${s.command}): ${e.message}`);
    }
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => this._onData(d));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { this.stderrTail = (this.stderrTail + d).slice(-2000); });
    child.on('error', (e) => this._die(`gagal jalan: ${e.message}`));
    child.on('exit', (code, signal) => {
      this._die(`proses keluar (kode keluar ${code === null ? signal : code})`);
    });
    child.stdin.on('error', () => {}); // EPIPE ditangani lewat exit/pending
  }

  _die(reason) {
    if (this.dead) return;
    this.dead = reason;
    const tail = this.stderrTail.trim().split('\n').filter(Boolean).pop();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(`server MCP "${this.server.name}" mati di tengah panggilan: ${reason}${tail ? ' — stderr: ' + tail : ''}`));
    }
    this.pending.clear();
  }

  _onData(chunk) {
    this.buf += chunk;
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; } // log server ke stdout: abaikan
      if (msg.id === undefined || msg.id === null) continue; // notifikasi server
      const p = this.pending.get(msg.id);
      if (!p) continue; // respons terlambat sesudah timeout: abaikan
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) {
        p.reject(new Error(`server MCP "${this.server.name}" error ${msg.error.code === null || msg.error.code === undefined ? '' : msg.error.code}: ${msg.error.message || 'tanpa pesan'}`.trim()));
      } else {
        p.resolve(msg.result);
      }
    }
    if (this.buf.length > 4 * 1024 * 1024) this.buf = ''; // baris raksasa tanpa newline: buang
  }

  request(method, params, timeoutSec, signal = null) {
    if (!this.child || this.dead) {
      return Promise.reject(new Error(`server MCP "${this.server.name}" tidak jalan${this.dead ? ': ' + this.dead : ''}`));
    }
    if (signal && signal.aborted) {
      const e = new Error('Dibatalkan oleh user (Ctrl+C).'); e.name = 'AbortError';
      return Promise.reject(e);
    }
    const id = this.nextId++;
    const timeout = timeoutSec || this.server.timeout;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        cleanup();
        reject(new Error(`server MCP "${this.server.name}" timeout ${timeout} detik pada ${method} — panggilan dibatalkan, sesi lanjut`));
      }, timeout * 1000);
      if (timer.unref) timer.unref();
      // Ctrl+C tembus panggilan MCP (temuan 32/37): handshake maupun
      // tools/call yang menggantung dibatalkan seketika, bukan
      // menunggu timeout server.
      const onAbort = () => {
        this.pending.delete(id);
        cleanup();
        const e = new Error('Dibatalkan oleh user (Ctrl+C).'); e.name = 'AbortError';
        reject(e);
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        resolve: (v) => { cleanup(); resolve(v); },
        reject: (e) => { cleanup(); reject(e); },
        timer,
      });
      try {
        this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      } catch (e) {
        this.pending.delete(id);
        cleanup();
        reject(new Error(`server MCP "${this.server.name}" tidak bisa ditulis: ${e.message}`));
      }
    });
  }

  notify(method, params) {
    if (!this.child || this.dead) return;
    try { this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); } catch {}
  }

  async handshake(signal = null) {
    await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'Agentic Keya', version: this.version },
    }, null, signal);
    this.notify('notifications/initialized', {});
  }

  async listTools(signal = null) {
    const tools = [];
    let cursor;
    for (let page = 0; page < 10; page++) {
      const res = await this.request('tools/list', cursor ? { cursor } : {}, null, signal);
      const list = res && Array.isArray(res.tools) ? res.tools : [];
      for (const t of list) {
        if (t && typeof t.name === 'string' && t.name) tools.push(t);
      }
      cursor = res && res.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }

  close() {
    const child = this.child;
    this.child = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(`server MCP "${this.server.name}" ditutup`));
    }
    this.pending.clear();
    if (!child) return;
    try { child.stdin.end(); } catch {}
    const signalTree = (sig) => {
      try { process.kill(-child.pid, sig); }
      catch { try { child.kill(sig); } catch {} }
    };
    signalTree('SIGTERM');
    const t = setTimeout(() => signalTree('SIGKILL'), 2000);
    if (t.unref) t.unref();
  }
}

// Koneksi streamable HTTP (v0.32.1): POST JSON-RPC ke url server,
// respons JSON polos atau SSE (data: ...) diterima, Mcp-Session-Id
// dari initialize disimpan dan dikirim ulang, notifikasi = POST tanpa
// id (202). Redirect ditolak (manual) supaya header kredensial tidak
// diteruskan ke host lain. Batas respons 4MB, timeout + abort sama
// seperti stdio. Server project tetap wajib trust per hash sebelum
// request pertama — discovery tidak menghubungi apa pun.
class McpHttpConnection {
  constructor(server, { version, fetchImpl } = {}) {
    this.server = server;
    this.version = version || '0.0.0';
    this.fetchImpl = fetchImpl || fetch;
    this.nextId = 1;
    this.sessionId = null;
    this.dead = null;
    this.closed = false;
  }

  start() { /* HTTP tanpa proses: koneksi lahir per request */ }

  async _post(payload, timeoutSec, signal) {
    if (this.closed) throw new Error(`server MCP "${this.server.name}" ditutup`);
    if (signal && signal.aborted) {
      const e = new Error('Dibatalkan oleh user (Ctrl+C).'); e.name = 'AbortError';
      throw e;
    }
    const timeout = timeoutSec || this.server.timeout;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout * 1000);
    if (timer.unref) timer.unref();
    const onAbort = () => ctrl.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PROTOCOL_VERSION,
        ...this.server.headers,
      };
      if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
      let res;
      try {
        res = await this.fetchImpl(this.server.url, {
          method: 'POST', headers, body: JSON.stringify(payload),
          signal: ctrl.signal, redirect: 'manual',
        });
      } catch (e) {
        if (signal && signal.aborted) {
          const err = new Error('Dibatalkan oleh user (Ctrl+C).'); err.name = 'AbortError';
          throw err;
        }
        if (ctrl.signal.aborted) {
          throw new Error(`server MCP "${this.server.name}" timeout ${timeout} detik — panggilan dibatalkan, sesi lanjut`);
        }
        throw new Error(`server MCP "${this.server.name}" tidak terhubungi (${this.server.url}): ${e.message}`);
      }
      const sid = res.headers && typeof res.headers.get === 'function'
        ? res.headers.get('mcp-session-id') : null;
      if (sid) this.sessionId = sid;
      if (res.status >= 300 && res.status < 400) {
        throw new Error(`server MCP "${this.server.name}" membalas redirect HTTP ${res.status} — ditolak (header tidak diteruskan ke host lain); pakai url tujuan langsung di config`);
      }
      const text = res.body && typeof res.text === 'function' ? await res.text() : '';
      if (text.length > 4 * 1024 * 1024) {
        throw new Error(`server MCP "${this.server.name}" membalas lebih dari 4MB — ditolak`);
      }
      if (!res.ok && res.status !== 202) {
        throw new Error(`server MCP "${this.server.name}" HTTP ${res.status}: ${text.slice(0, 200)}`);
      }
      return text;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  // Ambil pesan JSON-RPC ber-id cocok dari body JSON atau SSE.
  _parseResponse(text, id) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return null;
    const candidates = [];
    try { candidates.push(JSON.parse(trimmed)); } catch {}
    if (!candidates.length) {
      for (const line of trimmed.split('\n')) {
        const m = line.match(/^data:\s*(.*)$/);
        if (!m) continue;
        try { candidates.push(JSON.parse(m[1])); } catch {}
      }
    }
    for (const msg of candidates) {
      const list = Array.isArray(msg) ? msg : [msg];
      for (const item of list) {
        if (item && item.id === id) return item;
      }
    }
    return candidates.length ? candidates[0] : null;
  }

  async request(method, params, timeoutSec, signal = null) {
    const id = this.nextId++;
    const text = await this._post({ jsonrpc: '2.0', id, method, params }, timeoutSec, signal);
    const msg = this._parseResponse(text, id);
    if (!msg) {
      throw new Error(`server MCP "${this.server.name}" membalas kosong/tidak dikenal pada ${method}`);
    }
    if (msg.error) {
      throw new Error(`server MCP "${this.server.name}" error ${msg.error.code == null ? '' : msg.error.code}: ${msg.error.message || 'tanpa pesan'}`.trim());
    }
    return msg.result;
  }

  notify(method, params) {
    // Notifikasi HTTP tidak menunggu hasil; gagalnya tidak menjatuhkan
    // handshake (server yang ketat tetap melihat initialized berikutnya
    // lewat request berikut yang membawa session id).
    this._post({ jsonrpc: '2.0', method, params }, null, null).catch(() => {});
  }

  async handshake(signal = null) {
    await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'Agentic Keya', version: this.version },
    }, null, signal);
    this.notify('notifications/initialized', {});
  }

  async listTools(signal = null) {
    const tools = [];
    let cursor;
    for (let page = 0; page < 10; page++) {
      const res = await this.request('tools/list', cursor ? { cursor } : {}, null, signal);
      const list = res && Array.isArray(res.tools) ? res.tools : [];
      for (const t of list) {
        if (t && typeof t.name === 'string' && t.name) tools.push(t);
      }
      cursor = res && res.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }

  close() {
    this.closed = true;
    this.dead = 'ditutup';
  }
}

function toolResultText(serverName, toolName, result) {
  const parts = [];
  const content = result && Array.isArray(result.content) ? result.content : [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'text' && typeof item.text === 'string') parts.push(item.text);
    else if (item.type === 'resource' && item.resource && typeof item.resource.text === 'string') parts.push(item.resource.text);
    else parts.push(JSON.stringify(item));
  }
  if (!parts.length && result && result.structuredContent !== undefined) {
    parts.push(JSON.stringify(result.structuredContent));
  }
  const text = parts.join('\n');
  if (result && result.isError) {
    throw new Error(`tool MCP ${serverName}/${toolName} gagal: ${text || '(tanpa pesan dari server)'}`);
  }
  return truncateMiddle(text || '(tool MCP selesai tanpa output teks)');
}

// Manager per sesi: discovery segar tiap ensure(), server di-start
// malas (pertama kali tool-nya dibutuhkan / /mcp), config berubah =
// server lama dimatikan + start ulang (atau trust gugur). Server
// belum dipercaya TIDAK pernah di-start.
function createMcpManager({ cwd = process.cwd(), home, version } = {}) {
  const entries = new Map(); // nama -> {server, conn, tools, state, error}
  let lastDiscovery = { servers: [], problems: [], overridden: [] };
  // ensure() diserialkan (temuan 37): dua panggilan bersamaan dulu
  // sama-sama men-start server yang sama, entri pertama tertimpa dan
  // prosesnya jadi yatim (tidak pernah ditutup). Antrean promise
  // membuat ensure berikutnya menunggu yang berjalan selesai.
  let ensureChain = Promise.resolve();
  function ensure(signal = null) {
    const run = () => ensureInner(signal);
    const p = ensureChain.then(run, run);
    ensureChain = p.then(() => {}, () => {});
    return p;
  }

  async function ensureInner(signal = null) {
    lastDiscovery = discoverMcp({ cwd, home });
    const seen = new Set();
    for (const server of lastDiscovery.servers) {
      seen.add(server.name);
      const prev = entries.get(server.name);
      if (!server.trusted) {
        if (prev && prev.conn) prev.conn.close();
        entries.set(server.name, { server, conn: null, tools: [], state: 'belum-dipercaya', error: null });
        continue;
      }
      if (prev && prev.server.hash === server.hash && prev.state === 'jalan' &&
          prev.conn && !prev.conn.dead) {
        prev.server = server;
        continue;
      }
      if (prev && prev.conn) prev.conn.close();
      const entry = { server, conn: null, tools: [], state: 'belum-start', error: null };
      entries.set(server.name, entry);
      const conn = server.transport === 'http'
        ? new McpHttpConnection(server, { version })
        : new McpConnection(server, { cwd, version });
      entry.conn = conn;
      try {
        conn.start();
        await conn.handshake(signal);
        entry.tools = await conn.listTools(signal);
        entry.state = 'jalan';
      } catch (e) {
        entry.state = 'error';
        entry.error = e.message;
        entry.tools = [];
        conn.close();
        entry.conn = null;
        // Ctrl+C saat handshake: batalkan ensure utuh, jangan lanjut
        // men-start server berikutnya / diam-diam tanpa MCP.
        if (e && e.name === 'AbortError') throw e;
      }
    }
    for (const [name, entry] of [...entries]) {
      if (!seen.has(name)) {
        if (entry.conn) entry.conn.close();
        entries.delete(name);
      }
    }
    return lastDiscovery;
  }

  // Definisi tool untuk model (format function calling yang sama
  // dengan lib/tools). Nama terekspos disanitasi + tabrakan diberi
  // akhiran _2 dst; peta nama terekspos -> {server, tool asli}.
  function exposedTools() {
    const defs = [];
    const map = new Map();
    for (const entry of entries.values()) {
      if (entry.state !== 'jalan') continue;
      for (const t of entry.tools) {
        let exposed = sanitizeToolName(entry.server.name, t.name);
        if (map.has(exposed)) {
          let n = 2;
          while (map.has(`${exposed}_${n}`)) n++;
          exposed = `${exposed}_${n}`;
        }
        map.set(exposed, { server: entry.server.name, tool: t.name });
        const schema = t.inputSchema && typeof t.inputSchema === 'object' &&
          t.inputSchema.type === 'object'
          ? t.inputSchema
          : { type: 'object', properties: {} };
        defs.push({
          type: 'function',
          function: {
            name: exposed,
            description: `[MCP ${entry.server.name}] ${t.description || t.name} (server eksternal — butuh izin, ditolak di mode plan)`,
            parameters: schema,
          },
        });
      }
    }
    return { defs, map };
  }

  return {
    async ensure(signal = null) { return ensure(signal); },
    // Discovery tanpa start (mode PLAN / daftar saja): status jujur,
    // tidak ada proses server yang dilahirkan.
    discoveryOnly() {
      lastDiscovery = discoverMcp({ cwd, home });
      for (const server of lastDiscovery.servers) {
        const prev = entries.get(server.name);
        if (!prev || prev.state !== 'jalan') {
          entries.set(server.name, {
            server, conn: null, tools: [],
            state: server.trusted ? 'belum-start' : 'belum-dipercaya', error: null,
          });
        } else prev.server = server;
      }
      return lastDiscovery;
    },
    async toolDefs(signal = null) {
      await ensure(signal);
      return exposedTools().defs;
    },
    isMcpTool(name) { return isMcpToolName(name); },
    async callTool(exposedName, args, signal = null) {
      await ensure(signal);
      const target = exposedTools().map.get(exposedName);
      if (!target) {
        const known = [...exposedTools().map.keys()];
        throw new Error(`tool MCP "${exposedName}" tidak dikenal/tidak tersedia (server mati, belum dipercaya, atau tool tidak ada). Tool MCP yang tersedia: ${known.length ? known.join(', ') : '(tidak ada — cek /mcp)'}`);
      }
      const entry = entries.get(target.server);
      if (!entry || entry.state !== 'jalan' || !entry.conn) {
        throw new Error(`server MCP "${target.server}" tidak jalan${entry && entry.error ? ': ' + entry.error : ''} — cek /mcp`);
      }
      try {
        const result = await entry.conn.request('tools/call', {
          name: target.tool,
          arguments: args && typeof args === 'object' && !Array.isArray(args) ? args : {},
        }, null, signal);
        return toolResultText(target.server, target.tool, result);
      } catch (e) {
        // Server mati di tengah panggilan: tandai supaya ensure()
        // berikutnya start ulang; error tetap dilaporkan apa adanya.
        if (entry.conn && entry.conn.dead) entry.state = 'error', entry.error = entry.conn.dead;
        throw e;
      }
    },
    status() {
      return lastDiscovery.servers.map(s => {
        const e = entries.get(s.name);
        return {
          name: s.name, source: s.source, command: s.command, url: s.url || null,
          transport: s.transport || 'stdio', args: s.args,
          timeout: s.timeout, trusted: s.trusted, path: s.path,
          state: e ? e.state : (s.trusted ? 'belum-start' : 'belum-dipercaya'),
          error: e ? e.error : null,
          tools: e && e.state === 'jalan' ? e.tools.map(t => sanitizeToolName(s.name, t.name)) : [],
        };
      });
    },
    discovery() { return lastDiscovery; },
    async closeAll() {
      for (const entry of entries.values()) if (entry.conn) entry.conn.close();
      entries.clear();
    },
    // Sinkron untuk jalur exit proses: bunuh anak tanpa menunggu.
    closeAllSync() {
      for (const entry of entries.values()) if (entry.conn) entry.conn.close();
      entries.clear();
    },
  };
}

function formatMcp(mgr) {
  const discovery = mgr.discovery();
  const status = mgr.status();
  if (!status.length && !discovery.problems.length) {
    return '[mcp] belum ada server MCP. Buat .keya/mcp.json di project atau ~/.keya/mcp.json untuk global, format { "servers": { "<nama>": { "command": "...", "args": [...], "env": {...}, "timeout": 30 } } } untuk stdio, atau { "url": "https://...", "headers": {...} } untuk streamable HTTP. Server project wajib dipercaya dulu dengan /trust mcp/<nama>.';
  }
  const lines = ['Server MCP:'];
  for (const s of status) {
    const stateText = s.state === 'jalan' ? `jalan · ${s.tools.length} tool`
      : s.state === 'belum-dipercaya' ? `belum dipercaya — tidak di-start (izinkan dengan /trust mcp/${s.name})`
      : s.state === 'error' ? `error: ${s.error || 'tidak diketahui'}`
      : 'belum di-start';
    const target = s.transport === 'http' ? s.url : `${s.command}${s.args.length ? ' ' + s.args.join(' ') : ''}`;
    lines.push(`  ${s.name} [${s.source}] ${target} — ${stateText} · timeout ${s.timeout}d`);
    if (s.tools.length) lines.push('      tool: ' + s.tools.join(', '));
  }
  for (const o of discovery.overridden || []) {
    lines.push(`  (${o.name} [${o.source}] ditimpa versi ${o.by})`);
  }
  if (discovery.problems.length) {
    lines.push('Bermasalah (dilewati):');
    for (const p of discovery.problems) lines.push(`  ⚠ ${p.name} [${p.source}]: ${p.reason}`);
  }
  lines.push('Tool MCP butuh izin seperti tool tulis dan ditolak di mode plan (server eksternal tidak bisa dibuktikan hanya-baca).');
  return lines.join('\n');
}

module.exports = {
  discoverMcp, createMcpManager, formatMcp, sanitizeToolName, isMcpToolName, childEnv,
  globalMcpPath, projectMcpPath, clampTimeout, PROTOCOL_VERSION, McpHttpConnection,
};
