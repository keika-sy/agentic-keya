'use strict';
// Test v0.15.0 — 6 optimasi/rapihan dari screenshot sesi nyata HP:
// batas langkah + tanya lanjut, diff berdampingan, tree satu pohon,
// prompt nyangkut (PTY), hemat token read_file, saring blok think.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-'));
process.env.HOME = tmpHome;
process.env.TERM = 'xterm';
delete process.env.KEYA_DIFF;
delete process.env.KEYA_MAX_STEPS;

const test = require('node:test');
const assert = require('node:assert');
const { execTool, truncateMiddle } = require('../lib/tools');
const { runTurn, LinearRenderer, ThinkStripper, stripThinkBlocks, formatTree } = require('../lib/agent');
const cfgLib = require('../lib/config');
const ui = require('../lib/ui');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function proj() { return fs.mkdtempSync(path.join(os.tmpdir(), 'keya-v015-')); }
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
const GATE_YOLO = { mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' };
const mockCfg = (base, extra = {}) => ({ baseURL: base, apiKey: '', model: 'mock', provider: 'mock', ...extra });
class StubRenderer {
  constructor() { this.texts = []; this.notes = []; }
  setStatus() {} beginResponse() {} endResponse() {} reasoningFallback() {}
  text(t) { this.texts.push(t); }
  toolStart() {} toolExec() {} toolResult() {} usageDelta() {}
  note(t) { this.notes.push(t); }
  flushTree() {}
  async usage() {}
}
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b[78]/g, '');

// ---------- 1. Batas langkah ----------
test('steps: normalizeMaxSteps clamp 1-500, invalid -> null; default config 50', () => {
  assert.strictEqual(cfgLib.normalizeMaxSteps(50), 50);
  assert.strictEqual(cfgLib.normalizeMaxSteps(9999), 500);
  assert.strictEqual(cfgLib.normalizeMaxSteps(0), null);
  assert.strictEqual(cfgLib.normalizeMaxSteps('abc'), null);
  assert.strictEqual(cfgLib.DEFAULT_MAX_STEPS, 50);
  const cfg = cfgLib.loadConfig();
  assert.strictEqual(cfg.maxSteps, 50);
  assert.strictEqual(cfg.stripReasoning, true);
});

test('steps: askContinue y menambah jatah, n berhenti dengan penutup', async () => {
  const cwd = proj();
  fs.writeFileSync(path.join(cwd, 't.txt'), 'isi\n');
  let n = 0;
  const { server, base } = await startMock((req, res) => { n++; sse(res, [toolEv('c' + n, 'read_file', { path: 't.txt' }), usageEv()]); });
  try {
    const r = new StubRenderer();
    let asks = 0;
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'baca terus' }];
    await runTurn(mockCfg(base), messages, {
      cwd, gate: GATE_YOLO, renderer: r, maxSteps: 3,
      askContinue: async () => { asks++; return asks === 1; }, // y sekali, lalu n
    });
    assert.strictEqual(n, 7, '3 + jatah tambahan 3 + 1 langkah penutup tanpa tool (temuan 59)');
    assert.strictEqual(asks, 2);
    assert.match(r.notes.join('\n'), /Batas 3 langkah tercapai/);
  } finally { server.close(); }
});

test('steps: tanpa askContinue (run/non-interaktif) berhenti di batas', async () => {
  const cwd = proj();
  fs.writeFileSync(path.join(cwd, 't.txt'), 'isi\n');
  let n = 0;
  const { server, base } = await startMock((req, res) => { n++; sse(res, [toolEv('c' + n, 'read_file', { path: 't.txt' }), usageEv()]); });
  try {
    const r = new StubRenderer();
    await runTurn(mockCfg(base), [{ role: 'user', content: 'x' }], { cwd, gate: GATE_YOLO, renderer: r, maxSteps: 2 });
    assert.strictEqual(n, 3, '2 langkah tool + 1 penutup (temuan 59)');
    assert.match(r.notes.join('\n'), /Batas 2 langkah tercapai/);
  } finally { server.close(); }
});

// ---------- 2. Diff berdampingan ----------
test('diff side: lebar 120 -> kiri − merah, kanan + hijau, pasangan sejajar', () => {
  const summary = 'edit_file: a.js\n  konteks tetap\n- baris lama satu\n- baris lama dua\n+ baris baru satu\n  konteks akhir';
  const box = stripAnsi(ui.permissionBox(summary, 100, { termWidth: 120 }));
  const lines = box.split('\n');
  const pair = lines.find(l => l.includes('baris lama satu'));
  assert.ok(pair.includes('− baris lama satu'), pair);
  assert.ok(pair.includes('+ baris baru satu'), pair);
  assert.ok(pair.indexOf('−') < pair.indexOf('+'), 'kiri lama, kanan baru');
  const lone = lines.find(l => l.includes('baris lama dua'));
  assert.ok(lone && !lone.includes('+'), 'sisa blok tanpa pasangan: kanan kosong');
  const ctx = lines.find(l => l.includes('konteks tetap'));
  assert.strictEqual((ctx.match(/konteks tetap/g) || []).length, 2, 'konteks di kedua kolom');
  for (const l of lines) assert.ok([...l].length <= 100, 'tidak melebihi lebar kotak: ' + l);
});

test('diff stack: lebar 70 bertumpuk, wrap lanjutan sejajar sesudah awalan', () => {
  const long = 'kata '.repeat(30).trim();
  const summary = `edit_file: a.js\n- ${long}\n+ pengganti`;
  const box = stripAnsi(ui.permissionBox(summary, 70, { termWidth: 70 }));
  assert.ok(!box.includes('− '), 'mode stack pakai awalan - lama');
  const lines = box.split('\n').filter(l => l.includes('kata'));
  assert.ok(lines.length >= 2, 'baris panjang terwrap');
  // Baris lanjutan isi kotak diawali "│   kata" (sejajar sesudah "- ")
  assert.match(lines[1], /^│ {3}kata/);
});

test('diff: KEYA_DIFF=stack memaksa bertumpuk walau lebar; =side memaksa berdampingan', () => {
  const summary = 'edit_file: a.js\n- lama\n+ baru';
  process.env.KEYA_DIFF = 'stack';
  try {
    assert.ok(!stripAnsi(ui.permissionBox(summary, 100, { termWidth: 120 })).includes('− lama'));
    process.env.KEYA_DIFF = 'side';
    assert.ok(stripAnsi(ui.permissionBox(summary, 70, { termWidth: 70 })).includes('− lama'));
  } finally { delete process.env.KEYA_DIFF; }
});

// ---------- 3. Tree satu pohon per giliran ----------
test('tree: formatTree lastFinal=false -> semua ├─', () => {
  const lines = formatTree([{ label: '⚙ a' }, { label: '⚙ b' }], { lastFinal: false });
  assert.deepStrictEqual(lines, ['├─ ⚙ a', '├─ ⚙ b']);
});

test('tree: renderer segiliran 3 langkah -> ├─ ├─ ╰─, teks sesudah cabang', async () => {
  const out = { buf: '', isTTY: false, columns: 80, write(s) { this.buf += String(s); } };
  const r = new LinearRenderer(out, null, { box: false });
  r.setStatus('berpikir');
  for (const name of ['read_file', 'grep_search', 'bash']) {
    r.beginResponse();
    r.toolStart(name, { path: 'x' }, {});
    r.toolResult(name, 'hasil', false, { path: 'x' }, {});
    r.endResponse();
  }
  r.beginResponse();
  r.text('jawaban akhir\n');
  r.endResponse();
  await r.usage({}, { provider: 'p', model: 'm' }, {});
  const clean = stripAnsi(out.buf);
  const branches = clean.split('\n').filter(l => /^[├╰]─/.test(l));
  assert.strictEqual(branches.length, 3, clean);
  assert.match(branches[0], /^├─/);
  assert.match(branches[1], /^├─/);
  assert.match(branches[2], /^╰─/);
  assert.ok(clean.indexOf('╰─') < clean.indexOf('jawaban akhir'), 'cabang terakhir sebelum teks');
});

test('tree: teks di tengah menutup segmen ╰─, tool sesudahnya pohon baru', async () => {
  const out = { buf: '', isTTY: false, columns: 80, write(s) { this.buf += String(s); } };
  const r = new LinearRenderer(out, null, { box: false });
  r.beginResponse();
  r.toolStart('read_file', { path: 'x' }, {});
  r.toolResult('read_file', 'isi', false, { path: 'x' }, {});
  r.endResponse();
  r.beginResponse();
  r.text('Fix 4: lanjut\n');
  r.endResponse();
  r.beginResponse();
  r.toolStart('bash', { command: 'echo ok' }, {});
  r.toolResult('bash', 'ok', false, { command: 'echo ok' }, {});
  r.endResponse();
  await r.usage({}, { provider: 'p', model: 'm' }, {});
  const clean = stripAnsi(out.buf);
  const iBranch = clean.indexOf('╰─');
  const iText = clean.indexOf('Fix 4');
  const iBash = clean.lastIndexOf('╰─');
  assert.ok(iBranch >= 0 && iBranch < iText && iText < iBash, clean);
});

// ---------- 5. Hemat token ----------
test('read_file: default 500 baris + header rentang/total/offset lanjutan', async () => {
  const cwd = proj();
  fs.writeFileSync(path.join(cwd, 'big.txt'), Array.from({ length: 900 }, (_, i) => 'baris ' + (i + 1)).join('\n'));
  const out = await execTool('read_file', { path: 'big.txt' }, { cwd });
  assert.match(out, /\[read_file: big\.txt baris 1–500 dari total 900 — lanjutkan offset=501\]/);
  assert.ok(out.includes('500\tbaris 500'));
  assert.ok(!out.includes('501\tbaris 501'));
});

test('read_file: baca ulang rentang sama ditahan, force membaca lagi, file berubah terbaca', async () => {
  const cwd = proj();
  const f = path.join(cwd, 'a.txt');
  fs.writeFileSync(f, 'satu\ndua\ntiga\n');
  const cache = new Map();
  const first = await execTool('read_file', { path: 'a.txt' }, { cwd, readCache: cache });
  assert.ok(first.includes('satu'));
  const again = await execTool('read_file', { path: 'a.txt' }, { cwd, readCache: cache });
  assert.match(again, /sudah dibaca di langkah sebelumnya/);
  assert.ok(!again.includes('dua'), 'isi tidak diulang');
  const forced = await execTool('read_file', { path: 'a.txt', force: true }, { cwd, readCache: cache });
  assert.ok(forced.includes('dua'));
  await sleep(10);
  fs.writeFileSync(f, 'satu\nDUA BARU\ntiga\nempat\n');
  const changed = await execTool('read_file', { path: 'a.txt' }, { cwd, readCache: cache });
  assert.ok(changed.includes('DUA BARU'), 'file berubah -> isi segar');
  const otherRange = await execTool('read_file', { path: 'a.txt', offset: 2, limit: 1 }, { cwd, readCache: cache });
  assert.ok(otherRange.includes('DUA BARU'), 'rentang beda tidak ditahan');
});

test('truncateMiddle: kepala+ekor + penanda jujur; bash panjang ikut terpotong tengah', async () => {
  const s = Array.from({ length: 300 }, (_, i) => 'L' + (i + 1)).join('\n');
  const out = truncateMiddle(s);
  assert.ok(out.startsWith('L1\n'));
  assert.ok(out.endsWith('L300'));
  assert.match(out, /… 100 baris dipotong …/);
  const cwd = proj();
  const bash = await execTool('bash', { command: 'seq 1 300' }, { cwd });
  assert.match(bash, /baris dipotong/);
  assert.ok(bash.includes('\n300') || bash.endsWith('300'));
});

// ---------- 6. Saring blok think ----------
test('think: strip blok berpenanda, tag terpotong antar chunk, teks sah utuh', () => {
  assert.strictEqual(stripThinkBlocks('<think>rahasia</think>Halo dunia'), 'Halo dunia');
  assert.strictEqual(stripThinkBlocks('A<thinking>x</thinking>B<reasoning>y</reasoning>C'), 'ABC');
  assert.strictEqual(stripThinkBlocks('cold coffee, warm LO — teks tanpa penanda'), 'cold coffee, warm LO — teks tanpa penanda');
  assert.strictEqual(stripThinkBlocks('harga <thinktank> bukan tag'), 'harga <thinktank> bukan tag');
  const s = new ThinkStripper();
  let out = '';
  for (const chunk of ['<thi', 'nk>isi ra', 'hasia</th', 'ink>Jawaban', ' bersih']) out += s.push(chunk);
  out += s.flush();
  assert.strictEqual(out, 'Jawaban bersih');
  assert.strictEqual(s.stripped, 'isi rahasia');
});

test('think: runTurn menyaring dari tampilan + riwayat; stripReasoning=false mempertahankan', async () => {
  const { server, base } = await startMock((req, res) => {
    sse(res, [textEv('<think>cold coffee</think>Jawaban bersih'), usageEv()]);
  });
  try {
    const cwd = proj();
    const r = new StubRenderer();
    const messages = [{ role: 'user', content: 'halo' }];
    await runTurn(mockCfg(base), messages, { cwd, gate: GATE_YOLO, renderer: r });
    assert.strictEqual(r.texts.join(''), 'Jawaban bersih');
    assert.strictEqual(messages[1].content, 'Jawaban bersih');
    const r2 = new StubRenderer();
    const m2 = [{ role: 'user', content: 'halo' }];
    await runTurn(mockCfg(base, { stripReasoning: false }), m2, { cwd, gate: GATE_YOLO, renderer: r2 });
    assert.match(m2[1].content, /<think>cold coffee<\/think>/);
  } finally { server.close(); }
});

// ---------- 4. Prompt nyangkut (PTY asli) ----------
test('prompt: ketik di tengah streaming tidak terecho di dalam kotak (PTY)', { timeout: 30000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, threading, tempfile, select, re, signal, fcntl, termios, struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
count = {'n': 0}
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        count['n'] += 1; n = count['n']
        self.rfile.read(int(self.headers.get('Content-Length', 0)))
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        def ev(t): return ('data: ' + json.dumps({'choices': [{'delta': {'content': t}}]}) + '\\n\\n').encode()
        if n == 1:
            for line in ['Baris satu\\n', 'Baris dua\\n', 'Baris tiga\\n']:
                self.wfile.write(ev(line)); self.wfile.flush(); time.sleep(0.5)
        else:
            self.wfile.write(ev('JAWAB_DUA\\n'))
        self.wfile.write(('data: ' + json.dumps({'choices': [], 'usage': {'total_tokens': 5}}) + '\\n\\n').encode())
        self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d/v1' % srv.server_address[1]
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
env = dict(os.environ, HOME=home, KEYA_BASE_URL=base, KEYA_API_KEY='', KEYA_MODEL='mock', KEYA_NO_ANIM='1', TERM='xterm')
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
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
drain(1.5); os.write(master, b'satu\\r'); drain(0.7)
os.write(master, b'antrean\\r'); drain(4.0)
os.write(master, b'/exit\\r'); drain(1.0)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
clean = re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', out.decode('utf-8', 'replace')).replace('\\r', '')
clean = re.sub(r'\\x1b[78]', '', clean)
print(clean)
`;
  const child = spawn('python3', ['-c', driver], {
    env: { ...process.env, KEYA_REPO: path.join(__dirname, '..') },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); });
  const iSep = out.indexOf('selesai');
  const iAnt = out.indexOf('antrean');
  assert.ok(iSep > 0, out);
  assert.ok(iAnt > iSep, 'antrean tidak boleh muncul sebelum separator giliran 1:\n' + out);
  assert.ok(out.includes('JAWAB_DUA'), 'baris antrean tetap diproses sesudah giliran (T3)');
});
