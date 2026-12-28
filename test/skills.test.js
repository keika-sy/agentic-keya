'use strict';
// Behavior trust lama kini mode ketat (bawaan v0.29.11 percaya).
process.env.KEYA_TRUST_PROJECT = '0';
// Test v0.18.0 — fitur Skills: discovery global+project, indeks hemat
// token, load_skill/list_skills/install_skill (disuruh pasang sendiri),
// CLI keya skill, slash /skills + /skill, PTY menu panah + tree.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync, execFileSync } = require('child_process');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-'));
process.env.HOME = tmpHome;
process.env.TERM = 'xterm';

const test = require('node:test');
const assert = require('node:assert');
const skills = require('../lib/skills');
const { execTool, summarize, WRITE_TOOLS } = require('../lib/tools');
const { systemPrompt, runTurn, LinearRenderer, toolChild } = require('../lib/agent');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
function writeSkill(root, folder, { name, description, body = 'Isi skill.', extra = '' } = {}) {
  const dir = path.join(root, folder);
  fs.mkdirSync(dir, { recursive: true });
  const fm = ['---'];
  if (name !== null) fm.push(`name: ${name || folder}`);
  if (description !== null) fm.push(`description: ${description || ('Skill ' + folder)}`);
  if (extra) fm.push(extra);
  fm.push('---', '');
  fs.writeFileSync(path.join(dir, 'SKILL.md'), fm.join('\n') + body + '\n');
  return dir;
}
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

// ---------- parser frontmatter ----------
test('skills: parse frontmatter name/description/version, key lain diabaikan', () => {
  const p = skills.parseSkillMd('---\nname: demo\ndescription: "Untuk demo."\nversion: 1.2\nallowed-tools: bash\n---\n# Judul\nIsi.\n', 'folder');
  assert.strictEqual(p.name, 'demo');
  assert.strictEqual(p.description, 'Untuk demo.');
  assert.strictEqual(p.version, '1.2');
  assert.match(p.body, /^# Judul/);
});

test('skills: tanpa frontmatter/name/description -> fallback folder + lines pertama', () => {
  const p = skills.parseSkillMd('# Panduan singkat\n\nDetail lain.\n', 'folderku');
  assert.strictEqual(p.name, 'folderku');
  assert.strictEqual(p.description, 'Panduan singkat');
  const rusak = skills.parseSkillMd('---\nname: [bukan yaml valid\n---\nIsi tetap terbaca.\n', 'cadangan');
  assert.ok(rusak.body.includes('Isi tetap terbaca'));
});

// ---------- discovery ----------
test('skills: discovery global+project, project terpercaya menang nama sama', () => {
  const g = tmp('keya-sk-g-'); const proj = tmp('keya-sk-p-');
  writeSkill(g, 'satu', { description: 'Versi global' });
  writeSkill(g, 'dua', {});
  const projSkill = writeSkill(path.join(proj, '.keya', 'skills'), 'satu', { description: 'Versi project' });
  // Skill project wajib trust dulu (audit fase 2); sebelum itu global menang.
  const sebelum = skills.discoverSkills({ cwd: proj, globalDir: g });
  assert.strictEqual(sebelum.skills.find(x => x.name === 'satu').source, 'global');
  const trust = require('../lib/trust');
  const f = path.join(projSkill, 'SKILL.md');
  trust.recordTrust(f, trust.hashContent(fs.readFileSync(f)), { home: tmpHome });
  const r = skills.discoverSkills({ cwd: proj, globalDir: g });
  assert.deepStrictEqual(r.skills.map(s => s.name), ['dua', 'satu']);
  const satu = r.skills.find(s => s.name === 'satu');
  assert.strictEqual(satu.source, 'project');
  assert.strictEqual(satu.description, 'Versi project');
});

test('skills: file raksasa dilewati + tercatat, symlink quit denied', () => {
  const g = tmp('keya-sk-big-'); const proj = tmp('keya-sk-proj-');
  const big = writeSkill(g, 'raksasa', {});
  fs.writeFileSync(path.join(big, 'SKILL.md'), '---\nname: raksasa\ndescription: x\n---\n' + 'x'.repeat(300 * 1024));
  const outside = tmp('keya-sk-out-');
  writeSkill(outside, 'luar', {});
  fs.symlinkSync(path.join(outside, 'luar'), path.join(g, 'tautan'));
  writeSkill(g, 'normal', {});
  const r = skills.discoverSkills({ cwd: proj, globalDir: g });
  assert.deepStrictEqual(r.skills.map(s => s.name), ['normal']);
  assert.ok(r.problems.some(p => p.name === 'raksasa' && /terlalu besar/.test(p.reason)), JSON.stringify(r.problems));
  assert.ok(r.problems.some(p => p.name === 'tautan' && /symlink/.test(p.reason)), JSON.stringify(r.problems));
  assert.match(skills.formatSkillList(r), /Bermasalah/);
});

test('skills: indeks system prompt hanya nama+deskripsi, bukan isi', () => {
  const g = tmp('keya-sk-idx-'); const proj = tmp('keya-sk-proj-');
  writeSkill(g, 'demo', { description: 'Dipakai untuk demo.', body: 'RAHASIA-ISI-SKILL jangan masuk indeks.' });
  const r = skills.discoverSkills({ cwd: proj, globalDir: g });
  const prompt = systemPrompt(proj, r);
  assert.match(prompt, /- demo: Dipakai untuk demo\./);
  assert.match(prompt, /load_skill/);
  assert.match(prompt, /install_skill/);
  assert.ok(!prompt.includes('RAHASIA-ISI-SKILL'), 'isi penuh tidak boleh masuk system prompt');
  // Deskripsi panjang dipotong; >50 skill deskripsi lebih pendek lagi.
  const many = { skills: Array.from({ length: 60 }, (_, i) => ({ name: 's' + i, description: 'd'.repeat(300), source: 'global' })), problems: [] };
  const idx = skills.skillIndexPrompt(many);
  for (const line of idx.split('\n').filter(l => l.startsWith('- s'))) {
    assert.ok(line.length < 100, line);
  }
});

// ---------- tool load/list ----------
test('skills: load_skill isi tanpa frontmatter, cache session, force, nama asing error+daftar', async () => {
  const g = tmp('keya-sk-load-'); const proj = tmp('keya-sk-proj-');
  writeSkill(g, 'demo', { description: 'Demo.', body: 'Langkah satu.\nLangkah dua.' });
  const result = skills.discoverSkills({ cwd: proj, globalDir: g });
  const ctx = { cwd: proj, skills: result, skillCache: new Map(), globalSkillsDir: g };
  const first = await execTool('load_skill', { name: 'demo' }, ctx);
  assert.match(first, /^\[skill: demo \(global\) — Demo\.\]/);
  assert.ok(first.includes('Langkah satu.'));
  assert.ok(!first.includes('name: demo'), 'frontmatter tidak ikut');
  const second = await execTool('load_skill', { name: 'demo' }, ctx);
  assert.match(second, /sudah dimuat di session ini/);
  assert.ok(!second.includes('Langkah satu.'));
  const forced = await execTool('load_skill', { name: 'demo', force: true }, ctx);
  assert.ok(forced.includes('Langkah dua.'));
  await assert.rejects(() => execTool('load_skill', { name: 'tidak-ada' }, ctx), /tidak ditemukan.*tersedia: demo/s);
  const list = await execTool('list_skills', {}, ctx);
  assert.match(list, /demo \[global\] — Demo\./);
  // Anak tree load_skill/list_skills/install_skill.
  assert.match(toolChild('load_skill', { name: 'demo' }, first, false), /demo · \d+ lines/);
  assert.strictEqual(toolChild('list_skills', {}, list, false), '1 skill');
  assert.strictEqual(toolChild('install_skill', {}, 'OK: skill "x" terpasang di /tmp/x', false), 'terpasang: x');
});

// ---------- pasang dari folder ----------
test('skills: add folder tersalin, duplikat denied, --force timpa, .git tidak ikut', async () => {
  const g = tmp('keya-sk-dest-'); const src = tmp('keya-sk-src-');
  const dir = writeSkill(src, 'punyaku', { description: 'Skill saya.', body: 'Versi satu.' });
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'config'), 'rahasia');
  fs.mkdirSync(path.join(dir, 'refs'));
  fs.writeFileSync(path.join(dir, 'refs', 'catatan.md'), 'catatan');
  const installed = await skills.installSkill(dir, { globalDir: g });
  assert.strictEqual(installed.name, 'punyaku');
  assert.ok(fs.existsSync(path.join(g, 'punyaku', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(g, 'punyaku', 'refs', 'catatan.md')));
  assert.ok(!fs.existsSync(path.join(g, 'punyaku', '.git')), '.git tidak tersalin');
  await assert.rejects(() => skills.installSkill(dir, { globalDir: g }), /sudah terpasang/);
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: punyaku\ndescription: Skill saya.\n---\nVersi dua.\n');
  await skills.installSkill(dir, { globalDir: g, force: true });
  assert.match(fs.readFileSync(path.join(g, 'punyaku', 'SKILL.md'), 'utf8'), /Versi dua/);
});

test('skills: add folder tanpa SKILL.md / nama invalid / terlalu besar denied bersih', async () => {
  const g = tmp('keya-sk-dest-');
  const kosong = tmp('keya-sk-kosong-');
  await assert.rejects(() => skills.installSkill(kosong, { globalDir: g }), /tidak berisi SKILL\.md/);
  const jahat = writeSkill(tmp('keya-sk-jahat-'), 'x', { name: '../lolos' });
  await assert.rejects(() => skills.installSkill(jahat, { globalDir: g }), /nama skill tidak valid/);
  assert.ok(!fs.existsSync(path.join(path.dirname(g), 'lolos')));
  const besar = writeSkill(tmp('keya-sk-besar-'), 'besar', {});
  fs.writeFileSync(path.join(besar, 'data.bin'), Buffer.alloc(5 * 1024 * 1024 + 1));
  await assert.rejects(() => skills.installSkill(besar, { globalDir: g }), /terlalu besar/);
  assert.deepStrictEqual(fs.readdirSync(g), [], 'tidak ada sisa setengah terpasang');
});

// ---------- pasang dari git https lokal ----------
// Sumber git hanya https/ssh/git@ (audit fase 2: file:// denied), jadi
// repo uji disajikan lewat https lokal (git http-backend + sertifikat
// self-signed; GIT_SSL_NO_VERIFY hanya untuk test ini).
const repoServers = [];
let repoCert = null;
async function makeRepo(files) {
  const root = tmp('keya-sk-repo-');
  const bare = path.join(root, 'repo.git');
  execFileSync('git', ['init', '-q', '--bare', bare], { stdio: 'pipe' });
  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(work, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  const git = (...a) => execFileSync('git', a, { cwd: work, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 'tes@example.com');
  git('config', 'user.name', 'Tes');
  git('add', '-A');
  git('commit', '-qm', 'skill');
  git('push', '-q', bare, 'HEAD:refs/heads/main');
  execFileSync('git', ['-C', bare, 'symbolic-ref', 'HEAD', 'refs/heads/main'], { stdio: 'pipe' });
  if (!repoCert) {
    const certDir = tmp('keya-sk-cert-');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048',
      '-keyout', path.join(certDir, 'k.pem'), '-out', path.join(certDir, 'c.pem'),
      '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'], { stdio: 'pipe' });
    repoCert = { key: fs.readFileSync(path.join(certDir, 'k.pem')), cert: fs.readFileSync(path.join(certDir, 'c.pem')) };
  }
  const https = require('https');
  const { spawn: spawnChild } = require('child_process');
  const srv = https.createServer(repoCert, (req, res) => {
    const u = new URL(req.url, 'https://127.0.0.1');
    const child = spawnChild('git', ['http-backend'], {
      env: {
        ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1',
        REQUEST_METHOD: req.method, PATH_INFO: u.pathname,
        QUERY_STRING: u.search.slice(1), CONTENT_TYPE: req.headers['content-type'] || '',
      },
    });
    req.pipe(child.stdin);
    let head = Buffer.alloc(0); let sent = false;
    child.stdout.on('data', d => {
      if (sent) { res.write(d); return; }
      head = Buffer.concat([head, d]);
      const i = head.indexOf('\r\n\r\n'); if (i < 0) return;
      let status = 200; const headers = {};
      for (const line of head.slice(0, i).toString().split('\r\n')) {
        const j = line.indexOf(':'); if (j < 0) continue;
        const k = line.slice(0, j).trim(); const v = line.slice(j + 1).trim();
        if (k.toLowerCase() === 'status') status = parseInt(v, 10); else headers[k] = v;
      }
      res.writeHead(status, headers); sent = true; res.write(head.slice(i + 4));
    });
    child.stdout.on('end', () => res.end());
    child.on('error', e => { res.writeHead(500); res.end(String(e)); });
  });
  repoServers.push(srv);
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  process.env.GIT_SSL_NO_VERIFY = '1';
  return `https://127.0.0.1:${srv.address().port}/repo.git`;
}
const skillMd = (name, desc) => `---\nname: ${name}\ndescription: ${desc}\n---\nIsi ${name}.\n`;

test('skills: add git https satu skill + banyak skill select nama + tanpa pilihan error jelas', async () => {
  const g = tmp('keya-sk-dest-');
  const one = await makeRepo({ 'SKILL.md': skillMd('dari-git', 'Dari git.') });
  const installed = await skills.installSkill(one, { globalDir: g, allowPrivateClone: true });
  assert.strictEqual(installed.name, 'dari-git');
  assert.ok(fs.existsSync(path.join(g, 'dari-git', 'SKILL.md')));
  assert.ok(!fs.existsSync(path.join(g, 'dari-git', '.git')));

  const many = await makeRepo({
    'alpha/SKILL.md': skillMd('alpha', 'Alpha.'),
    'beta/SKILL.md': skillMd('beta', 'Beta.'),
  });
  await assert.rejects(() => skills.installSkill(many, { globalDir: g, allowPrivateClone: true }), /berisi 2 skill \(alpha, beta\)/);
  const picked = await skills.installSkill(many, { globalDir: g, pickName: 'beta', allowPrivateClone: true });
  assert.strictEqual(picked.name, 'beta');
  // choose callback (menu panah CLI) juga jalan.
  const chosen = await skills.installSkill(many, { globalDir: g, allowPrivateClone: true, choose: async (c) => c.find(x => x.name === 'alpha') });
  assert.strictEqual(chosen.name, 'alpha');
  for (const srv of repoServers.splice(0)) srv.close();
});

test('skills: clone failed = error jujur, tidak ada sisa terpasang', async () => {
  const g = tmp('keya-sk-dest-');
  await assert.rejects(
    () => skills.installSkill('https://127.0.0.1:9/repo-ini.git', { globalDir: g, allowPrivateClone: true }),
    /git clone failed/);
  assert.deepStrictEqual(fs.readdirSync(g), []);
});

// ---------- remove + CLI ----------
test('skills: remove global saja; CLI list/show/add/remove (non-TTY butuh --force)', async () => {
  const home = tmp('keya-sk-home-'); const proj = tmp('keya-sk-proj-');
  const src = writeSkill(tmp('keya-sk-src-'), 'cli-skill', { description: 'Via CLI.', body: 'Isi CLI.' });
  const bin = path.join(__dirname, '..', 'bin', 'keya.js');
  const run = (args) => spawnSync('node', [bin, ...args], {
    cwd: proj, env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 20000,
  });
  let r = run(['skill', 'add', src]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /cli-skill.*terpasang/);
  r = run(['skill', 'list']);
  assert.match(r.stdout, /cli-skill \[global\] — Via CLI\./);
  r = run(['skill', 'show', 'cli-skill']);
  assert.ok(r.stdout.includes('Isi CLI.'));
  r = run(['skill', 'show', 'ngawur']);
  assert.strictEqual(r.status, 1);
  r = run(['skill', 'remove', 'cli-skill']);
  assert.strictEqual(r.status, 1, 'non-TTY tanpa --force denied');
  assert.match(r.stderr, /--force/);
  r = run(['skill', 'remove', 'cli-skill', '--force']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(path.join(home, '.keya', 'skills', 'cli-skill')));
  // Skill project tidak terdelete lewat remove global.
  writeSkill(path.join(proj, '.keya', 'skills'), 'lokal', {});
  r = run(['skill', 'remove', 'lokal', '--force']);
  assert.strictEqual(r.status, 1);
  assert.ok(fs.existsSync(path.join(proj, '.keya', 'skills', 'lokal', 'SKILL.md')));
});

// ---------- install_skill tool + izin + indeks segar ----------
async function startMock(handler) {
  const server = http.createServer(handler);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}/v1` };
}
function sse(res, events) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write('data: ' + JSON.stringify(e) + '\n\n');
  res.end('data: [DONE]\n\n');
}
const toolEv = (id, name, args) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
const textEv = (t) => ({ choices: [{ delta: { content: t } }] });
const usageEv = () => ({ choices: [], usage: { total_tokens: 5 } });
class StubRenderer {
  constructor() { this.texts = []; this.toolResults = []; }
  setStatus() {} beginResponse() {} endResponse() {} reasoningFallback() {}
  text(t) { this.texts.push(t); }
  toolStart() {} toolExec() {}
  toolResult(name, result, isErr) { this.toolResults.push({ name, result: String(result), isErr }); }
  usageDelta() {} note() {} flushTree() {}
  async usage() {}
}

test('skills: install_skill tunduk izin ask, sesudah pasang load_skill langsung bisa', async () => {
  assert.ok(WRITE_TOOLS.has('install_skill'));
  const g = tmp('keya-sk-dest-'); const proj = tmp('keya-sk-proj-');
  const src = writeSkill(tmp('keya-sk-src-'), 'baru', { description: 'Skill baru.', body: 'MARKER-BARU ikuti ini.' });
  // Overview izin menampilkan sumber + nama tujuan.
  assert.match(summarize('install_skill', { source: src }, proj), new RegExp('install_skill: pasang skill dari .* → ~/\\.keya/skills/baru'));
  let n = 0;
  const bodies = [];
  const { server, base } = await startMock((req, res) => {
    let raw = '';
    req.on('data', d => { raw += d; });
    req.on('end', () => {
      bodies.push(raw); n++;
      if (n === 1) sse(res, [toolEv('c1', 'install_skill', { source: src }), usageEv()]);
      else if (n === 2) sse(res, [toolEv('c2', 'load_skill', { name: 'baru' }), usageEv()]);
      else sse(res, [textEv('Sudah kupasang dan kumuat.'), usageEv()]);
    });
  });
  try {
    const summaries = [];
    const gate = { mode: 'ask', interactive: true, auto: false, ask: async (s) => { summaries.push(s); return 'y'; } };
    const r = new StubRenderer();
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'pasang skill dari folder itu lalu pakai' }];
    await runTurn({ baseURL: base, apiKey: '', model: 'mock', provider: 'mock' }, messages, {
      cwd: proj, gate, renderer: r, globalSkillsDir: g, skillCache: new Map(),
    });
    assert.strictEqual(summaries.length, 1, 'izin ask muncul sekali untuk install_skill');
    assert.ok(summaries[0].includes(src), summaries[0]);
    assert.ok(fs.existsSync(path.join(g, 'baru', 'SKILL.md')), 'skill terpasang');
    const load = r.toolResults.find(t => t.name === 'load_skill');
    assert.ok(load && load.result.includes('MARKER-BARU'), JSON.stringify(r.toolResults));
    assert.ok(bodies[2].includes('MARKER-BARU'), 'isi skill sampai ke model di giliran yang sama');
  } finally { server.close(); }
});

test('skills: install_skill di mode plan denied, tidak terpasang', async () => {
  const g = tmp('keya-sk-dest-'); const proj = tmp('keya-sk-proj-');
  const src = writeSkill(tmp('keya-sk-src-'), 'baru', {});
  let n = 0;
  const { server, base } = await startMock((req, res) => {
    req.resume();
    req.on('end', () => {
      n++;
      if (n === 1) sse(res, [toolEv('c1', 'install_skill', { source: src }), usageEv()]);
      else sse(res, [textEv('Tidak bisa di mode plan.'), usageEv()]);
    });
  });
  try {
    const gate = { mode: 'plan', interactive: true, auto: false, ask: async () => 'y' };
    const r = new StubRenderer();
    await runTurn({ baseURL: base, apiKey: '', model: 'mock', provider: 'mock' },
      [{ role: 'system', content: 's' }, { role: 'user', content: 'pasang skill itu' }],
      { cwd: proj, gate, renderer: r, globalSkillsDir: g });
    const inst = r.toolResults.find(t => t.name === 'install_skill');
    assert.ok(inst && /Denied: mode plan \(project tidak diubah\)/.test(inst.result), JSON.stringify(r.toolResults));
    assert.ok(!fs.existsSync(path.join(g, 'baru')));
  } finally { server.close(); }
});

// ---------- slash /skills lewat pipa REPL ----------
test('skills: /skills picker pipa + /skills <nama> manual masuk konteks', async () => {
  const home = tmp('keya-sk-home-'); const proj = tmp('keya-sk-proj-');
  writeSkill(path.join(home, '.keya', 'skills'), 'demo', { description: 'Demo pipa.', body: 'Isi demo pipa.' });
  const bin = path.join(__dirname, '..', 'bin', 'keya.js');
  const r = spawnSync('node', [bin], {
    cwd: proj,
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1' },
    input: '/skills\n1\n/skills demo\n/skills ngawur\n/exit\n',
    encoding: 'utf8', timeout: 20000,
  });
  const out = stripAnsi(r.stdout + r.stderr);
  assert.match(out, /Select skill untuk dimuat/);
  assert.match(out, /1\. demo \[global\] — Demo pipa\./);
  assert.match(out, /\[skill demo dimuat \(\d+ lines\) — berlaku mulai giliran berikut\]/);
  assert.match(out, /Skill tidak ditemukan: ngawur/);
});

// ---------- PTY: menu panah /skills + load_skill tree ----------
test('PTY: /skills picker detail lalu muat, load_skill tampil di tree', { timeout: 30000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, threading, tempfile, select, re, signal, fcntl, termios, struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
calls = [0]
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length', 0))).decode('utf-8', 'replace')
        calls[0] += 1
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        def ev(d): return ('data: ' + json.dumps(d) + '\\n\\n').encode()
        if calls[0] == 1:
            args = json.dumps({'name': 'demo'})
            self.wfile.write(ev({'choices': [{'delta': {'tool_calls': [{'index': 0, 'id': 'c1', 'function': {'name': 'load_skill', 'arguments': args}}]}}]}))
        else:
            txt = 'Jawaban memakai DEMO-MARKER.' if 'DEMO-MARKER' in body else 'Marker tidak sampai.'
            self.wfile.write(ev({'choices': [{'delta': {'content': txt}}]}))
        self.wfile.write(ev({'choices': [], 'usage': {'total_tokens': 5}}))
        self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d/v1' % srv.server_address[1]
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
skill_dir = os.path.join(home, '.keya', 'skills', 'demo')
os.makedirs(skill_dir)
open(os.path.join(skill_dir, 'SKILL.md'), 'w').write('---\\nname: demo\\ndescription: Skill demo PTY.\\n---\\nDEMO-MARKER selalu sebut marker ini.\\n')
env = dict(os.environ, HOME=home, KEYA_BASE_URL=base, KEYA_API_KEY='', KEYA_MODEL='mock', TERM='xterm', KEYA_NO_ANIM='1')
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 72, 0, 0))
pid = os.fork()
if pid == 0:
    os.setsid(); os.chdir(cwd)
    os.dup2(slave, 0); os.dup2(slave, 1); os.dup2(slave, 2)
    os.close(master); os.close(slave)
    os.execvpe('node', ['node', os.path.join(os.environ['KEYA_REPO'], 'bin', 'keya.js')], env)
os.close(slave)
out = b''
def drain(sec):
    global out
    end = time.time() + sec
    while time.time() < end:
        r, _, _ = select.select([master], [], [], 0.1)
        if r:
            try: d = os.read(master, 65536)
            except OSError: break
            if not d: break
            out += d
drain(1.5)
os.write(master, b'kerjakan tugas demo\\r'); drain(4.0)
os.write(master, b'/skills\\r'); drain(1.5)
os.write(master, b'\\r'); drain(1.5)
os.write(master, b'\\x1b[A\\x1b[A'); drain(0.5)
os.write(master, b'\\r'); drain(1.5)
os.write(master, b'/exit\\r'); drain(1.0)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
clean = re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', out.decode('utf-8', 'replace'))
print(clean)
`;
  const child = spawn('python3', ['-c', driver], {
    env: { ...process.env, KEYA_REPO: path.join(__dirname, '..') },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); });
  assert.ok(out.includes('Select skill'), out);
  assert.ok(out.includes('Load skill ini'), out);
  assert.ok(out.includes('demo'), out);
  assert.ok(/skill demo dimuat/.test(out), out);
  assert.ok(out.includes('loading skill demo ✓'), out);
  assert.ok(/demo · \d+ lines/.test(out), out);
  assert.ok(out.includes('Jawaban memakai DEMO-MARKER.'), out);
});
