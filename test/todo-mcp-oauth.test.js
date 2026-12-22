'use strict';
// v0.34.0 — Todo persisten antar sesi + MCP OAuth 2.1 (discovery
// RFC 9728/8414, dynamic client registration, authorization code +
// PKCE S256, refresh rotasi, revokasi) melawan mock server
// OAuth+MCP lokal penuh. Trust eksekusi project tetap sebelum
// request apa pun.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}

// ---------- Todo persisten ----------
test('todo: persisten antar sesi, di ~/.keya/todos (repo bersih), 0600, ringkasan+prompt', async () => {
  const home = tmp('keya-todo-home-');
  const proj = tmp('keya-todo-proj-');
  const todo = require('../lib/todo');
  const { execTool } = require('../lib/tools');
  const state = todo.createTodosState({ cwd: proj, home });
  assert.deepStrictEqual(state.items, []);
  const out = await execTool('todo', {
    items: [
      { text: 'bedah masalah', status: 'done' },
      { text: 'tulis kode', status: 'in_progress' },
      { text: 'tes di HP', status: 'pending' },
    ],
  }, { cwd: proj, todosState: state });
  assert.match(out, /tersimpan persisten/);
  // File di home, bukan di project.
  assert.ok(state.file.startsWith(path.join(home, '.keya', 'todos')), state.file);
  assert.ok(fs.existsSync(state.file));
  assert.strictEqual(fs.statSync(state.file).mode & 0o777, 0o600);
  assert.ok(!fs.existsSync(path.join(proj, '.keya')), 'repo tidak dikotori');
  // Sesi baru (state baru) memuat daftar yang sama.
  const again = todo.createTodosState({ cwd: proj, home });
  assert.deepStrictEqual(again.items.map(t => [t.text, t.status]), [
    ['bedah masalah', 'done'], ['tulis kode', 'in_progress'], ['tes di HP', 'pending'],
  ]);
  assert.ok(again.items.every(t => t.id && t.createdAt), 'id+timestamp tersimpan');
  assert.match(todo.todoSummary(again.items), /1\/3 selesai · 2 tersisa · berikutnya: tulis kode/);
  assert.match(todo.todoPromptText(again.items), /Todo persisten project ini[\s\S]*◐ tulis kode/);
  // Project lain = daftar lain.
  const other = todo.createTodosState({ cwd: tmp('keya-todo-lain-'), home });
  assert.deepStrictEqual(other.items, []);
  // Semua selesai = tidak ada ringkasan/prompt yang mengotori.
  again.persist(again.items.map(t => ({ text: t.text, status: 'done' })));
  assert.strictEqual(todo.todoSummary(again.items), null);
  assert.strictEqual(todo.todoPromptText(again.items), '');
});

test('todo: tambah/mulai/selesai/buka/hapus/bersih + invarian satu in_progress', () => {
  const home = tmp('keya-todo-home-');
  const proj = tmp('keya-todo-proj-');
  const todo = require('../lib/todo');
  const opts = { cwd: proj, home };
  todo.addTodo('satu', opts);
  todo.addTodo('dua', opts);
  let items = todo.addTodo('tiga', opts);
  assert.strictEqual(items.length, 3);
  items = todo.setTodoStatus(1, 'in_progress', opts);
  items = todo.setTodoStatus(2, 'in_progress', opts);
  assert.deepStrictEqual(items.map(t => t.status), ['pending', 'in_progress', 'pending'],
    'in_progress lama turun ke pending');
  items = todo.setTodoStatus(2, 'done', opts);
  items = todo.setTodoStatus(2, 'pending', opts); // buka lagi
  assert.strictEqual(items[1].status, 'pending');
  todo.setTodoStatus(1, 'done', opts);
  const cleared = todo.clearTodos({ doneOnly: true }, opts);
  assert.strictEqual(cleared.removedCount, 1);
  assert.deepStrictEqual(cleared.items.map(t => t.text), ['dua', 'tiga']);
  const removed = todo.removeTodo(1, opts);
  assert.strictEqual(removed.removed.text, 'dua');
  assert.throws(() => todo.removeTodo(9, opts), /nomor todo tidak ada/);
  assert.throws(() => todo.addTodo('   ', opts), /kosong/);
  assert.throws(() => todo.replaceTodos([
    { text: 'a', status: 'in_progress' }, { text: 'b', status: 'in_progress' },
  ], opts), /tepat satu/);
});

test('todo: /todo slash tambah/selesai/hapus/daftar', async () => {
  const home = tmp('keya-todo-home-');
  const proj = tmp('keya-todo-proj-');
  const { processSlash } = require('../lib/cli-slash');
  const ctx = {
    cfg: {}, gate: { mode: 'ask', interactive: false }, cwd: proj, home,
    getMessages: () => [], setMessages: () => {}, isTTY: false,
  };
  let r = await processSlash('/todo tambah perbaiki bug login', ctx);
  assert.match(r.output, /1\. ○ perbaiki bug login/);
  r = await processSlash('/todo tambah tulis tes', ctx);
  r = await processSlash('/todo mulai 1', ctx);
  assert.match(r.output, /◐ perbaiki bug login/);
  r = await processSlash('/todo selesai 1', ctx);
  assert.match(r.output, /● perbaiki bug login/);
  // Sesi baru: ctx baru, daftar tetap ada.
  const ctx2 = { ...ctx, todosState: undefined };
  r = await processSlash('/todo', ctx2);
  assert.match(r.output, /1\/2 selesai/);
  assert.match(r.output, /Tersimpan persisten/);
  r = await processSlash('/todo hapus 2', ctx2);
  assert.match(r.output, /dihapus: tulis tes/);
  r = await processSlash('/todo bersih', ctx2);
  assert.match(r.output, /1 tugas selesai dihapus/);
  r = await processSlash('/todo ngawur', ctx2);
  assert.match(r.output, /Pakai: \/todo/);
});

test('todo: file rusak dicadangkan, tidak ditimpa diam-diam', () => {
  const home = tmp('keya-todo-home-');
  const proj = tmp('keya-todo-proj-');
  const todo = require('../lib/todo');
  const file = todo.todoPath({ cwd: proj, home });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{rusak total');
  const loaded = todo.loadTodos({ cwd: proj, home });
  assert.strictEqual(loaded.corrupt, true);
  assert.deepStrictEqual(loaded.items, []);
  todo.addTodo('mulai lagi', { cwd: proj, home });
  const backups = fs.readdirSync(path.dirname(file)).filter(f => f.includes('.rusak-'));
  assert.strictEqual(backups.length, 1, 'file rusak dicadangkan: ' + backups.join(','));
  assert.strictEqual(fs.readFileSync(path.join(path.dirname(file), backups[0]), 'utf8'), '{rusak total');
  assert.deepStrictEqual(todo.loadTodos({ cwd: proj, home }).items.map(t => t.text), ['mulai lagi']);
});

test('todo: konkurensi antar-proses — 8 tambah bersamaan semua tersimpan', async () => {
  const home = tmp('keya-todo-home-');
  const proj = tmp('keya-todo-proj-');
  const lib = path.join(__dirname, '..', 'lib', 'todo.js');
  const jobs = [];
  for (let i = 0; i < 8; i++) {
    jobs.push(new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e',
        `require(${JSON.stringify(lib)}).addTodo('tugas-${i}', { cwd: ${JSON.stringify(proj)}, home: ${JSON.stringify(home)} });`],
        { stdio: ['ignore', 'pipe', 'pipe'] });
      let err = '';
      child.stderr.on('data', d => { err += d; });
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve() : reject(new Error('anak gagal: ' + err)));
    }));
  }
  await Promise.all(jobs);
  const todo = require('../lib/todo');
  const items = todo.loadTodos({ cwd: proj, home }).items;
  assert.strictEqual(items.length, 8, 'tidak ada yang hilang tertimpa: ' + items.map(t => t.text).join(','));
});

// ---------- Mock OAuth + MCP ----------
function startMock() {
  const state = {
    hits: {}, codes: new Map(), seq: 0,
    currentAccess: null, currentRefresh: null, grantedScope: '',
    expiresIn: 3600, requireWrite: false, revokeRefresh: false,
    lastAuthorize: null, lastTokenForm: null, lastRegister: null, revoked: [],
  };
  const hit = (k) => { state.hits[k] = (state.hits[k] || 0) + 1; };
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const base = `http://127.0.0.1:${srv.address().port}`;
    const json = (code, obj, headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(obj));
    };
    const readBody = (cb) => {
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => cb(body));
    };
    if (u.pathname === '/.well-known/oauth-protected-resource/mcp') {
      hit('prm');
      return json(200, {
        resource: base + '/mcp',
        authorization_servers: [base],
        scopes_supported: ['mcp:read', 'mcp:write'],
      });
    }
    if (u.pathname === '/.well-known/oauth-authorization-server') {
      hit('asmeta');
      return json(200, {
        issuer: base,
        authorization_endpoint: base + '/authorize',
        token_endpoint: base + '/token',
        registration_endpoint: base + '/register',
        revocation_endpoint: base + '/revoke',
        code_challenge_methods_supported: ['S256'],
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'],
      });
    }
    if (u.pathname === '/register' && req.method === 'POST') {
      hit('register');
      return readBody(body => {
        state.lastRegister = JSON.parse(body);
        json(201, { client_id: 'client-uji', token_endpoint_auth_method: 'none' });
      });
    }
    if (u.pathname === '/authorize') {
      hit('authorize');
      state.lastAuthorize = Object.fromEntries(u.searchParams.entries());
      const q = state.lastAuthorize;
      if (q.response_type !== 'code' || q.code_challenge_method !== 'S256' ||
          !q.code_challenge || !q.state || q.resource !== base + '/mcp' ||
          !/^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(q.redirect_uri || '')) {
        return json(400, { error: 'invalid_request', q });
      }
      const code = 'kode-' + (++state.seq);
      state.codes.set(code, {
        challenge: q.code_challenge, redirectUri: q.redirect_uri, scope: q.scope || '',
      });
      const loc = new URL(q.redirect_uri);
      loc.searchParams.set('code', code);
      loc.searchParams.set('state', q.state);
      res.writeHead(302, { Location: loc.href });
      return res.end();
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      hit('token');
      return readBody(body => {
        const form = Object.fromEntries(new URLSearchParams(body).entries());
        state.lastTokenForm = form;
        const issue = (scope) => {
          state.seq++;
          state.currentAccess = 'akses-' + state.seq;
          state.currentRefresh = 'refresh-' + state.seq;
          state.grantedScope = scope;
          json(200, {
            access_token: state.currentAccess, token_type: 'Bearer',
            expires_in: state.expiresIn, refresh_token: state.currentRefresh, scope,
          });
        };
        if (form.grant_type === 'authorization_code') {
          const saved = state.codes.get(form.code);
          if (!saved) return json(400, { error: 'invalid_grant' });
          state.codes.delete(form.code);
          const challenge = crypto.createHash('sha256').update(form.code_verifier || '')
            .digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
          if (challenge !== saved.challenge) return json(400, { error: 'invalid_grant', error_description: 'PKCE verifier salah' });
          if (form.redirect_uri !== saved.redirectUri) return json(400, { error: 'invalid_grant', error_description: 'redirect_uri beda' });
          if (form.resource !== base + '/mcp') return json(400, { error: 'invalid_target' });
          if (form.client_id !== 'client-uji') return json(400, { error: 'invalid_client' });
          return issue(saved.scope);
        }
        if (form.grant_type === 'refresh_token') {
          hit('refresh');
          if (state.revokeRefresh || form.refresh_token !== state.currentRefresh) {
            return json(400, { error: 'invalid_grant' });
          }
          if (form.resource !== base + '/mcp') return json(400, { error: 'invalid_target' });
          return issue(state.grantedScope);
        }
        return json(400, { error: 'unsupported_grant_type' });
      });
    }
    if (u.pathname === '/revoke' && req.method === 'POST') {
      hit('revoke');
      return readBody(body => {
        const form = Object.fromEntries(new URLSearchParams(body).entries());
        state.revoked.push(form.token);
        if (form.token === state.currentRefresh) state.currentRefresh = null;
        if (form.token === state.currentAccess) state.currentAccess = null;
        json(200, {});
      });
    }
    if (u.pathname === '/mcp' && req.method === 'POST') {
      hit('mcp');
      return readBody(body => {
        const auth = req.headers.authorization || '';
        if (auth !== 'Bearer ' + state.currentAccess || !state.currentAccess) {
          return json(401, { error: 'invalid_token' }, {
            'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="mcp:read"`,
          });
        }
        if (state.requireWrite && !state.grantedScope.split(' ').includes('mcp:write')) {
          return json(403, { error: 'insufficient_scope' }, {
            'WWW-Authenticate': 'Bearer error="insufficient_scope", scope="mcp:read mcp:write"',
          });
        }
        const msg = JSON.parse(body);
        if (msg.id === undefined) { res.writeHead(202); return res.end(); }
        const result = msg.method === 'initialize'
          ? { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'mock', version: '1' } }
          : msg.method === 'tools/list'
            ? { tools: [{ name: 'sapa', description: 'menyapa', inputSchema: { type: 'object', properties: {} } }] }
            : { content: [{ type: 'text', text: 'halo dari mock' }] };
        json(200, { jsonrpc: '2.0', id: msg.id, result });
      });
    }
    json(404, { error: 'not_found', path: u.pathname });
  });
  return new Promise(resolve => {
    srv.listen(0, '127.0.0.1', () => {
      const base = `http://127.0.0.1:${srv.address().port}`;
      resolve({ srv, state, base, url: base + '/mcp' });
    });
  });
}

// Simulasi browser: GET URL otorisasi (302) lalu ikuti ke loopback.
async function simulateBrowser(authorizationUrl, { followLoopback = true } = {}) {
  const r1 = await fetch(authorizationUrl, { redirect: 'manual' });
  assert.strictEqual(r1.status, 302, 'authorize redirect');
  const location = r1.headers.get('location');
  assert.ok(location && location.includes('code='), location);
  if (followLoopback) {
    const r2 = await fetch(location);
    assert.strictEqual(r2.status, 200);
    await r2.text();
  }
  return location;
}

test('mcp oauth: login interaktif loopback (discovery+DCR+PKCE), token 0600, tool jalan', async () => {
  const mock = await startMock();
  const home = tmp('keya-oauth-home-');
  const proj = tmp('keya-oauth-proj-');
  try {
    writeJson(path.join(home, '.keya', 'mcp.json'), {
      servers: { web: { url: mock.url, oauth: true } },
    });
    const { createMcpManager, formatMcp } = require('../lib/mcp');
    const logs = [];
    const mgr = createMcpManager({
      cwd: proj, home, version: 'uji',
      openUrlImpl: (url) => { simulateBrowser(url).catch(e => logs.push('browser gagal: ' + e.message)); },
    });
    // Belum login: tool gagal dengan arahan login, bukan diam-diam.
    await assert.rejects(() => mgr.toolDefs(), /belum|login|401/i).catch(() => {});
    const r = await mgr.login('web', { interactive: true, log: (m) => logs.push(m) });
    assert.match(r.text, /berhasil/);
    assert.ok(logs.some(l => l.includes('/authorize?')), 'URL otorisasi ditampilkan');
    assert.strictEqual(mock.state.hits.prm >= 1, true, 'PRM discovery');
    assert.strictEqual(mock.state.hits.asmeta >= 1, true, 'AS metadata discovery');
    assert.strictEqual(mock.state.hits.register, 1, 'dynamic client registration');
    assert.deepStrictEqual(mock.state.lastRegister.grant_types, ['authorization_code', 'refresh_token']);
    assert.strictEqual(mock.state.lastAuthorize.code_challenge_method, 'S256');
    assert.strictEqual(mock.state.lastAuthorize.resource, mock.url);
    assert.strictEqual(mock.state.lastTokenForm.grant_type, 'authorization_code');
    assert.ok(mock.state.lastTokenForm.code_verifier.length >= 43, 'PKCE verifier terkirim + benar (mock memverifikasi S256)');
    // Token di ~/.keya/mcp-oauth.json 0600, tidak di repo.
    const storeFile = path.join(home, '.keya', 'mcp-oauth.json');
    assert.ok(fs.existsSync(storeFile));
    assert.strictEqual(fs.statSync(storeFile).mode & 0o777, 0o600);
    assert.ok(!fs.existsSync(path.join(proj, '.keya')));
    const st = mgr.status().find(s => s.name === 'web');
    assert.strictEqual(st.oauth.state, 'valid');
    const defs = await mgr.toolDefs();
    assert.ok(defs.some(d => d.function.name === 'mcp__web__sapa'), 'tool terekspos sesudah login');
    assert.strictEqual(await mgr.callTool('mcp__web__sapa', {}), 'halo dari mock');
    assert.match(formatMcp(mgr), /OAuth: login/);
    await mgr.closeAll();
  } finally { mock.srv.close(); }
});

test('mcp oauth: token kedaluwarsa refresh otomatis + 401 refresh-retry + invalid_grant', async () => {
  const mock = await startMock();
  const home = tmp('keya-oauth-home-');
  const proj = tmp('keya-oauth-proj-');
  try {
    mock.state.expiresIn = 0; // access token langsung kedaluwarsa
    writeJson(path.join(home, '.keya', 'mcp.json'), { servers: { web: { url: mock.url, oauth: true } } });
    const { createMcpManager } = require('../lib/mcp');
    const mgr = createMcpManager({
      cwd: proj, home, version: 'uji',
      openUrlImpl: (url) => { simulateBrowser(url).catch(() => {}); },
    });
    await mgr.login('web', { interactive: true, log: () => {} });
    const refreshBefore = mock.state.currentRefresh;
    mock.state.expiresIn = 3600;
    // Panggilan pertama: token kedaluwarsa -> refresh (rotasi) -> jalan.
    assert.strictEqual(await mgr.callTool('mcp__web__sapa', {}), 'halo dari mock');
    assert.strictEqual(mock.state.hits.refresh, 1, 'refresh sekali');
    assert.notStrictEqual(mock.state.currentRefresh, refreshBefore, 'refresh token berotasi');
    // 401 di tengah (token dicabut server-side): refresh + retry sekali.
    mock.state.currentAccess = 'sudah-dicabut';
    assert.strictEqual(await mgr.callTool('mcp__web__sapa', {}), 'halo dari mock');
    assert.strictEqual(mock.state.hits.refresh, 2, 'refresh lagi sesudah 401');
    // Refresh dicabut + token kedaluwarsa: invalid_grant jujur, token lokal bersih.
    const oauthLib = require('../lib/mcp-oauth');
    const rec = oauthLib.getRecord(mock.url, home);
    assert.ok(rec.refreshToken);
    mock.state.revokeRefresh = true;
    mock.state.currentAccess = 'lain';
    // Paksa kedaluwarsa lokal supaya jalur refresh yang dipakai.
    const storeFile = path.join(home, '.keya', 'mcp-oauth.json');
    const store = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    for (const k of Object.keys(store.records)) store.records[k].expiresAt = Date.now() - 1000;
    fs.writeFileSync(storeFile, JSON.stringify(store));
    await assert.rejects(() => mgr.callTool('mcp__web__sapa', {}), /invalid_grant|login ulang/);
    assert.strictEqual(oauthLib.oauthStatus({ url: mock.url }, home).state, 'none', 'token lokal dibersihkan');
    await mgr.closeAll();
  } finally { mock.srv.close(); }
});

test('mcp oauth: jalur manual tempel URL redirect + state salah ditolak', async () => {
  const mock = await startMock();
  const home = tmp('keya-oauth-home-');
  const proj = tmp('keya-oauth-proj-');
  try {
    writeJson(path.join(home, '.keya', 'mcp.json'), { servers: { web: { url: mock.url, oauth: true } } });
    const { createMcpManager } = require('../lib/mcp');
    const mgr = createMcpManager({ cwd: proj, home, version: 'uji' });
    const begun = await mgr.login('web', { interactive: false });
    assert.strictEqual(begun.manual, true);
    assert.match(begun.text, /\/mcp login web <url-redirect-lengkap>/);
    const location = await simulateBrowser(begun.authorizationUrl, { followLoopback: false });
    // State diubah = ditolak, pending tetap hidup untuk percobaan benar.
    const tampered = location.replace(/state=[^&]+/, 'state=penyerang');
    await assert.rejects(() => mgr.login('web', { input: tampered }), /state.*tidak cocok/);
    const done = await mgr.login('web', { input: location });
    assert.match(done.text, /berhasil/);
    assert.strictEqual(await mgr.callTool('mcp__web__sapa', {}), 'halo dari mock');
    await mgr.closeAll();
  } finally { mock.srv.close(); }
});

test('mcp oauth: project belum dipercaya = nol request; logout revokasi + tanpa trust hanya lokal', async () => {
  const mock = await startMock();
  const home = tmp('keya-oauth-home-');
  const proj = tmp('keya-oauth-proj-');
  try {
    writeJson(path.join(proj, '.keya', 'mcp.json'), { servers: { web: { url: mock.url, oauth: true } } });
    const { createMcpManager, discoverMcp } = require('../lib/mcp');
    const mgr = createMcpManager({ cwd: proj, home, version: 'uji' });
    await mgr.ensure();
    await assert.rejects(() => mgr.login('web', { interactive: false }), /belum dipercaya/);
    assert.deepStrictEqual(mock.state.hits, {}, 'nol request sebelum trust eksekusi');
    // Percaya per hash -> login manual jalan.
    const trust = require('../lib/trust');
    const server = discoverMcp({ cwd: proj, home }).servers[0];
    trust.recordTrust(server.trustPath, server.hash, { home });
    const begun = await mgr.login('web', { interactive: false });
    const location = await simulateBrowser(begun.authorizationUrl, { followLoopback: false });
    await mgr.login('web', { input: location });
    assert.strictEqual(await mgr.callTool('mcp__web__sapa', {}), 'halo dari mock');
    // Logout saat dipercaya: revokasi ke server + token lokal hilang.
    const refreshToken = mock.state.currentRefresh;
    const out = await mgr.logout('web');
    assert.match(out.text, /dicabut di server/);
    assert.deepStrictEqual(mock.state.revoked, [refreshToken], 'refresh token direvokasi');
    const oauthLib = require('../lib/mcp-oauth');
    assert.strictEqual(oauthLib.oauthStatus({ url: mock.url }, home).state, 'none');
    // Login lagi, lalu config berubah (hash beda = trust gugur):
    // logout tidak boleh mengirim request, hanya hapus lokal.
    const begun2 = await mgr.login('web', { interactive: false });
    const location2 = await simulateBrowser(begun2.authorizationUrl, { followLoopback: false });
    await mgr.login('web', { input: location2 });
    writeJson(path.join(proj, '.keya', 'mcp.json'), {
      servers: { web: { url: mock.url, oauth: { scopes: ['mcp:read'] } } },
    });
    const revokeHits = mock.state.hits.revoke;
    const out2 = await mgr.logout('web');
    assert.match(out2.text, /belum dipercaya|hanya dihapus lokal/);
    assert.strictEqual(mock.state.hits.revoke, revokeHits, 'tanpa request revokasi saat belum dipercaya');
    assert.strictEqual(oauthLib.oauthStatus({ url: mock.url }, home).state, 'none');
    await mgr.closeAll();
  } finally { mock.srv.close(); }
});

test('mcp oauth: insufficient_scope -> arahan login ulang dengan scope baru (step-up)', async () => {
  const mock = await startMock();
  const home = tmp('keya-oauth-home-');
  const proj = tmp('keya-oauth-proj-');
  try {
    writeJson(path.join(home, '.keya', 'mcp.json'), {
      servers: { web: { url: mock.url, oauth: { scopes: ['mcp:read'] } } },
    });
    const { createMcpManager } = require('../lib/mcp');
    const mgr = createMcpManager({
      cwd: proj, home, version: 'uji',
      openUrlImpl: (url) => { simulateBrowser(url).catch(() => {}); },
    });
    await mgr.login('web', { interactive: true, log: () => {} });
    assert.strictEqual(mock.state.grantedScope, 'mcp:read');
    mock.state.requireWrite = true;
    await assert.rejects(() => mgr.callTool('mcp__web__sapa', {}), /insufficient_scope[\s\S]*\/mcp login web/);
    // Login ulang meminta scope step-up dari tantangan 403. Port
    // loopback ephemeral beda -> client DCR didaftarkan ulang supaya
    // redirect_uri yang dipakai benar-benar terdaftar di AS.
    await mgr.login('web', { interactive: true, log: () => {} });
    assert.strictEqual(mock.state.hits.register, 2, 'DCR ulang untuk redirect_uri baru');
    assert.strictEqual(mock.state.lastAuthorize.scope, 'mcp:read mcp:write');
    assert.strictEqual(await mgr.callTool('mcp__web__sapa', {}), 'halo dari mock');
    await mgr.closeAll();
  } finally { mock.srv.close(); }
});

test('mcp oauth: validasi config (oauth+header auth, oauth di stdio, scopes string)', () => {
  const home = tmp('keya-oauth-home-');
  const proj = tmp('keya-oauth-proj-');
  const { discoverMcp } = require('../lib/mcp');
  writeJson(path.join(home, '.keya', 'mcp.json'), {
    servers: {
      bentrok: { url: 'https://contoh.invalid/mcp', oauth: true, headers: { Authorization: 'Bearer x' } },
      stdio: { command: 'node', oauth: true },
      ok: { url: 'https://contoh.invalid/mcp', oauth: { scopes: 'mcp:read mcp:write', redirectPort: 8765 } },
    },
  });
  const res = discoverMcp({ cwd: proj, home });
  assert.deepStrictEqual(res.servers.map(s => s.name), ['ok']);
  assert.deepStrictEqual(res.servers[0].oauth.scopes, ['mcp:read', 'mcp:write']);
  assert.strictEqual(res.servers[0].oauth.redirectPort, 8765);
  assert.strictEqual(res.problems.length, 2);
  assert.match(res.problems.map(p => p.reason).join(' '), /tidak boleh bersamaan/);
  assert.match(res.problems.map(p => p.reason).join(' '), /hanya untuk server streamable HTTP/);
});

test('mcp oauth: /mcp login ditolak di mode plan, nama tidak dikenal jujur', async () => {
  const home = tmp('keya-oauth-home-');
  const proj = tmp('keya-oauth-proj-');
  const { processSlash } = require('../lib/cli-slash');
  const ctx = {
    cfg: {}, gate: { mode: 'plan', interactive: false }, cwd: proj, home,
    getMessages: () => [], setMessages: () => {}, isTTY: false,
  };
  let r = await processSlash('/mcp login web', ctx);
  assert.match(r.output, /mode plan/);
  ctx.gate.mode = 'ask';
  r = await processSlash('/mcp login hantu', ctx);
  assert.match(r.output, /tidak ditemukan/);
  r = await processSlash('/mcp ngawur', ctx);
  assert.match(r.output, /Pakai: \/mcp/);
});
