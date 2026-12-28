'use strict';
// Test mini-diff isi lines berubah di tree eksekusi v0.21.0: data ops
// (treeDiffData), render lines (miniDiffLines), formatTree childLines,
// renderer linear berkotak/pipa/toggle/NO_COLOR, panel eksekusi
// dashboard, config/env, dan PTY asli tugas edit + slash /tampilan treediff.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');
const ui = require('../lib/ui');
const hl = require('../lib/highlight');
const cfgLib = require('../lib/config');
const { LinearRenderer, formatTree, treeDiffData } = require('../lib/agent');
const { Tui } = require('../lib/tui');

// Emulasi terminal mini: text() = layar akhir (redraw cabang terakhir
// ├─ -> ╰─ diterapkan), bukan aliran chunk mentah.
function screenText(raw) {
  const lines = [''];
  let row = 0;
  const s = ui.strip(String(raw));
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\x1b') {
      const m = s.slice(i).match(/^\x1b\[([0-9]*)([AK])/);
      if (m) {
        if (m[2] === 'A') row = Math.max(0, row - (Number(m[1]) || 1));
        else lines[row] = '';
        i += m[0].length - 1;
      }
      continue;
    }
    if (ch === '\r') continue;
    if (ch === '\n') { row++; if (lines[row] == null) lines[row] = ''; continue; }
    lines[row] = (lines[row] || '') + ch;
  }
  return lines.join('\n');
}
const fakeOut = (columns, isTTY = true) => {
  const chunks = [];
  return { isTTY, columns, rows: 24, chunks, write(s) { chunks.push(String(s)); }, text() { return screenText(chunks.join('')); }, raw() { return chunks.join(''); } };
};

test('treeDiffData edit: lines −/+ urut mengikuti diff, konteks tidak ikut', () => {
  const d = treeDiffData('edit_file',
    { path: 'app.js', old_string: 'const lama = 1', new_string: 'const baru = 2\nconsole.log(baru)' },
    { oldContent: 'const lama = 1\ntetap();\n' });
  assert.deepStrictEqual(d.lines, ['- const lama = 1', '+ const baru = 2', '+ console.log(baru)']);
  assert.strictEqual(d.hidden, 0);
  assert.strictEqual(d.path, 'app.js');
  // Tanpa oldContent: diff potongan old/new_string.
  const frag = treeDiffData('edit_file', { path: 'x.js', old_string: 'lama', new_string: 'baru\nbaru2' }, {});
  assert.deepStrictEqual(frag.lines, ['- lama', '+ baru', '+ baru2']);
});

test('treeDiffData write: file baru lines awal +, timpa diff isi lama, sama -> null', () => {
  const baru = treeDiffData('write_file', { path: 'a.js', content: 'satu\ndua\n' }, { oldContent: null });
  assert.deepStrictEqual(baru.lines, ['+ satu', '+ dua']); // newline akhir bukan lines kosong ekstra
  const timpa = treeDiffData('write_file', { path: 'a.js', content: 'a\nx\nc\n' }, { oldContent: 'a\nb\nc\n' });
  assert.deepStrictEqual(timpa.lines, ['- b', '+ x']);
  assert.strictEqual(treeDiffData('write_file', { path: 'a.js', content: 'sama\n' }, { oldContent: 'sama\n' }), null);
  assert.strictEqual(treeDiffData('bash', { command: 'ls' }, {}), null);
  assert.strictEqual(treeDiffData('write_file', { path: 'a.js', content: '' }, { oldContent: null }), null);
});

test('treeDiffData batas: 30 lines -> 10 tampil + hidden 20; maxLines custom/0', () => {
  const content = Array.from({ length: 30 }, (_, i) => `lines ${i + 1}`).join('\n');
  const d = treeDiffData('write_file', { path: 'a.txt', content }, { oldContent: null });
  assert.strictEqual(d.lines.length, 10);
  assert.strictEqual(d.lines[0], '+ lines 1');
  assert.strictEqual(d.lines[9], '+ lines 10');
  assert.strictEqual(d.hidden, 20);
  const tiga = treeDiffData('write_file', { path: 'a.txt', content }, { oldContent: null }, 3);
  assert.strictEqual(tiga.lines.length, 3);
  assert.strictEqual(tiga.hidden, 27);
  assert.strictEqual(treeDiffData('write_file', { path: 'a.txt', content }, { oldContent: null }, 0), null);
  // Edit banyak berubah: hidden menghitung sisa tambah + kurang.
  const oldC = Array.from({ length: 8 }, (_, i) => `lama ${i}`).join('\n');
  const newC = Array.from({ length: 8 }, (_, i) => `baru ${i}`).join('\n');
  const e = treeDiffData('write_file', { path: 'a.txt', content: newC }, { oldContent: oldC });
  assert.strictEqual(e.lines.length, 10);
  assert.strictEqual(e.hidden, 6); // total 16 lines berubah
});

test('treeDiffData biner/bukan teks -> null (hitungan saja)', () => {
  assert.strictEqual(treeDiffData('write_file', { path: 'a.bin', content: 'abc\0def' }, { oldContent: null }), null);
  assert.strictEqual(treeDiffData('write_file', { path: 'a.bin', content: 'teks bersih' }, { oldContent: 'lama\0biner' }), null);
  assert.strictEqual(treeDiffData('edit_file', { path: 'a.bin', old_string: 'x', new_string: 'y\0' }, {}), null);
  // Tab + newline adalah teks sah.
  assert.ok(treeDiffData('write_file', { path: 'a.js', content: '\tconst x = 1;\n' }, { oldContent: null }));
});

test('formatTree childLines: menjorok sejajar anak, cabang tengah + penutup', () => {
  const lines = formatTree([
    { label: '⚙ edit_file app.js', mark: '✓', dur: '0.1s', child: '+2 −1 lines', childLines: ['− const lama = 1', '+ const baru = 2', '+ console.log(baru)'] },
    { label: '⚙ bash node app.js', mark: '✓', dur: '0.0s', child: '2' },
  ]);
  assert.deepStrictEqual(lines, [
    '├─ ⚙ edit_file app.js ✓ 0.1s',
    '│    ╰─ +2 −1 lines',
    '│       − const lama = 1',
    '│       + const baru = 2',
    '│       + console.log(baru)',
    '╰─ ⚙ bash node app.js ✓ 0.0s',
    '     ╰─ 2',
  ]);
  const last = formatTree([{ label: '⚙ write_file a.js', mark: '✓', child: '+1 −0 lines', childLines: ['+ isi'] }]);
  assert.deepStrictEqual(last, ['╰─ ⚙ write_file a.js ✓', '     ╰─ +1 −0 lines', '        + isi']);
});

test('miniDiffLines berwarna: hanya simbol −/+ berwarna tanpa latar, penanda sisa', () => {
  const lines = ui.miniDiffLines(
    ['- const lama = 1', '+ const baru = "dua";', '… +7 lines lain'],
    40, { path: 'app.js', color: true, syntax: true });
  assert.strictEqual(lines.length, 3);
  assert.ok(!lines.join('').includes('48;'), 'nol latar lines penuh');
  assert.ok(lines[0].includes('\x1b[1;38;5;203m−\x1b[0m '), 'simbol − merah terang tebal saja');
  assert.ok(lines[1].includes('\x1b[1;38;5;82m+\x1b[0m '), 'simbol + hijau terang tebal saja');
  assert.ok(lines[0].includes(hl.PALETTES.default.keyword), 'token keyword tetap ter-highlight');
  assert.ok(lines[1].includes(hl.PALETTES.default.string), 'token string tetap ter-highlight');
  assert.ok(ui.strip(lines[0]).startsWith('− const lama = 1'));
  assert.ok(ui.strip(lines[1]).startsWith('+ const baru'));
  assert.strictEqual(ui.strip(lines[2]), '… +7 lines lain');
  assert.ok(lines[2].includes('\x1b[2m'), 'penanda sisa redup');
  for (const l of lines.slice(0, 2)) assert.strictEqual(ui.visLen(l), 40, JSON.stringify(ui.strip(l)));
  // Syntax off: kode polos, simbol tetap berwarna.
  const off = ui.miniDiffLines(['- const lama = 1', '+ const baru = 2'], 40,
    { path: 'app.js', color: true, syntax: false });
  assert.ok(!off.join('').includes('48;'), 'syntax off nol latar');
  assert.ok(off[0].includes('\x1b[1;38;5;203m−\x1b[0m const lama = 1'), 'syntax off: simbol berwarna + kode polos');
  assert.ok(!off.join('').includes(hl.PALETTES.default.keyword), 'syntax off: tidak ada token syntax');
  // Warna mati: nol ANSI.
  const plain = ui.miniDiffLines(['- const lama = 1', '+ const baru = 2'], 40, { color: false });
  for (const l of plain) assert.ok(!l.includes('\x1b['), JSON.stringify(l));
});

test('miniDiffLines: lines panjang dipotong elipsis satu lines, tab + kontrol aman', () => {
  const long = ui.miniDiffLines(['+ const msgs = "' + 'kata '.repeat(30) + '";'], 40,
    { path: 'app.js', color: true, syntax: true });
  assert.strictEqual(long.length, 1);
  assert.strictEqual(ui.visLen(long[0]), 40);
  assert.ok(ui.strip(long[0]).endsWith('…'), ui.strip(long[0]));
  const tab = ui.miniDiffLines(['+ \tconst x = 1;'], 40, { plain: true });
  assert.strictEqual(tab[0], '+   const x = 1;'); // tab -> 2 spasi
  const injeksi = ui.miniDiffLines(['+ \x1b[31mmerah\x07\r'], 40, { path: 'a.js', color: true, syntax: true });
  assert.ok(ui.strip(injeksi[0]).includes('+ merah'), JSON.stringify(ui.strip(injeksi[0])));
  assert.ok(!ui.strip(injeksi[0]).includes('[31m'), 'ESC dari isi file tidak lolos');
});

test('miniDiffLines plain (NO_COLOR): nol ANSI, isi + awalan − tetap tampil', () => {
  const lines = ui.miniDiffLines(['- const lama = 1', '+ const baru = 2', '… +3 lines lain'], 40, { plain: true });
  assert.deepStrictEqual(lines, ['− const lama = 1', '+ const baru = 2', '… +3 lines lain']);
  for (const l of lines) assert.ok(!l.includes('\x1b['), JSON.stringify(l));
});

async function editTurn(out, opts) {
  const r = new LinearRenderer(out, null, opts);
  r.setStatus('thinking');
  r.beginResponse();
  r.text('Siap.\n');
  r.endResponse();
  const args = { path: 'app.js', old_string: 'const lama = 1', new_string: 'const baru = 2\nconsole.log(baru)' };
  r.toolStart('edit_file', args, {});
  r.toolResult('edit_file', 'OK: app.js edited', false, args, { oldContent: 'const lama = 1\n' });
  r.beginResponse();
  r.text('Beres.\n');
  r.endResponse();
  await r.usage({ total_tokens: 1 }, { provider: 'p', model: 'm' }, { messageCount: 2, sessionTotal: 1, steps: 2, durationMs: 100 });
  return r;
}

test('renderer kotak: mini-diff di bawah +2 −1 di dalam kotak, lebar persis', async () => {
  const out = fakeOut(60);
  await editTurn(out, { env: {} });
  const lines = out.text().split('\n').filter(Boolean);
  const idx = (re) => lines.findIndex(l => re.test(l));
  const iChild = idx(/╰─ \+2 −1 lines/);
  const iDel = idx(/const lama = 1/);
  const iAdd = idx(/const baru = 2/);
  const iLog = idx(/console\.log\(baru\)/);
  const iText = idx(/Beres\./);
  assert.ok(iChild >= 0 && iChild < iDel && iDel < iAdd && iAdd < iLog && iLog < iText, out.text());
  for (const i of [iDel, iAdd, iLog]) {
    assert.ok(lines[i].startsWith('│') && lines[i].endsWith('│'), lines[i]);
    assert.strictEqual(ui.visLen(lines[i]), 60, lines[i]);
  }
});

test('renderer kotak: write 30 lines -> 10 isi + penanda … +20 lines lain', async () => {
  const out = fakeOut(60);
  const r = new LinearRenderer(out, null, { env: {} });
  const content = Array.from({ length: 30 }, (_, i) => `console.log(${i + 1});`).join('\n');
  r.toolStart('write_file', { path: 'a.js', content }, {});
  r.toolResult('write_file', 'OK', false, { path: 'a.js', content }, { oldContent: null });
  r.flushTree(true);
  const text = out.text();
  assert.ok(text.includes('+30 −0 lines'), text);
  assert.ok(text.includes('console.log(10);'), text);
  assert.ok(!text.includes('console.log(11);'), text);
  assert.ok(text.includes('… +20 hidden lines · /expand full diff'), text);
  for (const l of text.split('\n').filter(Boolean)) assert.strictEqual(ui.visLen(l), 60, l);
});

test('renderer: toggle mati / env KEYA_TREE_DIFF=0 / pipa / failed = hitungan saja', async () => {
  const off = fakeOut(60);
  await editTurn(off, { env: {}, treeDiff: false });
  assert.ok(off.text().includes('+2 −1 lines') && !off.text().includes('const lama'), off.text());
  const envOff = fakeOut(60);
  await editTurn(envOff, { env: { KEYA_TREE_DIFF: '0' } });
  assert.ok(!envOff.text().includes('const lama'), envOff.text());
  const lines0 = fakeOut(60);
  await editTurn(lines0, { env: {}, treeDiffLines: 0 });
  assert.ok(!lines0.text().includes('const lama'), lines0.text());
  // Pipa non-TTY: log bersih, hanya hitungan (keputusan terdokumentasi).
  const pipe = fakeOut(60, false);
  const rp = new LinearRenderer(pipe, null, { env: {}, box: false });
  rp.toolStart('write_file', { path: 'a.js', content: 'satu\ndua' }, {});
  rp.toolResult('write_file', 'OK', false, { path: 'a.js', content: 'satu\ndua' }, { oldContent: null });
  rp.flushTree(true);
  assert.ok(pipe.text().includes('+2 −0 lines') && !pipe.text().includes('satu'), pipe.text());
  // Gagal / denied izin: tidak ada mini-diff.
  const failed = fakeOut(60);
  const rg = new LinearRenderer(failed, null, { env: {} });
  const args = { path: 'app.js', old_string: 'const lama = 1', new_string: 'const baru = 2' };
  rg.toolStart('edit_file', args, {});
  rg.toolResult('edit_file', 'Denied by user.', true, args, { oldContent: 'const lama = 1\n' });
  rg.flushTree(true);
  assert.ok(failed.text().includes('Denied by user.') && !failed.text().includes('const baru'), failed.text());
});

test('renderer NO_COLOR TTY: mini-diff tampil polos tanpa ANSI di lines-nya', async () => {
  const out = fakeOut(60);
  await editTurn(out, { env: { NO_COLOR: '1' } });
  const rawLines = out.raw().split('\n');
  const del = rawLines.find(l => l.includes('const lama = 1'));
  const add = rawLines.find(l => l.includes('const baru = 2'));
  assert.ok(del && del.includes('− const lama = 1'), out.raw());
  assert.ok(add && add.includes('+ const baru = 2'), out.raw());
  assert.ok(!del.includes('\x1b[') && !add.includes('\x1b['), JSON.stringify([del, add]));
});

test('dashboard: mini-diff di panel EKSEKUSI, toggle cfg.treeDiff mati', () => {
  const mk = (cfg) => {
    const tui = new Tui({ version: '0', cfg, cwd: '/tmp', getMode: () => 'ask', onLine: async () => {} });
    tui.stopped = true;
    tui.draw = () => {};
    const args = { path: 'app.js', old_string: 'const lama = 1', new_string: 'const baru = 2\nconsole.log(baru)' };
    tui.toolStart('edit_file', args);
    tui.toolResult('edit_file', 'OK: app.js edited', false, args, { oldContent: 'const lama = 1\n' });
    return tui.execLines(50).map(l => ui.strip(l));
  };
  const on = mk({ provider: 'p', model: 'm' });
  assert.ok(on.some(l => l.includes('const lama = 1')), on.join('\n'));
  assert.ok(on.some(l => l.includes('const baru = 2')), on.join('\n'));
  assert.ok(on.some(l => l.includes('console.log(baru)')), on.join('\n'));
  const off = mk({ provider: 'p', model: 'm', treeDiff: false });
  assert.ok(!off.some(l => l.includes('const lama')), off.join('\n'));
});

test('config: env KEYA_TREE_DIFF + config treeDiff/treeDiffLines', () => {
  const prev = process.env.KEYA_TREE_DIFF;
  try {
    process.env.KEYA_TREE_DIFF = '0';
    assert.strictEqual(cfgLib.loadConfig().treeDiff, false);
    process.env.KEYA_TREE_DIFF = '1';
    assert.strictEqual(cfgLib.loadConfig().treeDiff, true);
  } finally {
    if (prev == null) delete process.env.KEYA_TREE_DIFF; else process.env.KEYA_TREE_DIFF = prev;
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-td-'));
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'p',
    providers: { p: { baseURL: 'https://api.example.com/v1', apiKey: '', model: 'm' } },
    treeDiff: false, treeDiffLines: 3,
  }));
  const snippet = `const c = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'config.js'))}); const cfg = c.loadConfig(); console.log(JSON.stringify({ treeDiff: cfg.treeDiff, treeDiffLines: cfg.treeDiffLines }));`;
  const out = execFileSync(process.execPath, ['-e', snippet], {
    env: { ...process.env, HOME: home }, encoding: 'utf8',
  });
  assert.deepStrictEqual(JSON.parse(out.trim()), { treeDiff: false, treeDiffLines: 3 });
  assert.strictEqual(cfgLib.normalizeTreeDiffLines(0), 0);
  assert.strictEqual(cfgLib.normalizeTreeDiffLines(500), 100);
  assert.strictEqual(cfgLib.normalizeTreeDiffLines(-1), null);
  assert.strictEqual(cfgLib.normalizeTreeDiffLines('abc'), null);
});

// ---------- PTY asli: tugas edit, mini-diff tampil di tree + /treediff ----------
test('PTY: edit_file -> mini-diff di tree berkotak, /tampilan treediff status + off', { timeout: 30000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, threading, tempfile, select, re, signal, fcntl, termios, struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
calls = [0]
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length', 0)))
        calls[0] += 1
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        def ev(d): return ('data: ' + json.dumps(d) + '\\n\\n').encode()
        if calls[0] == 1:
            args = json.dumps({'path': 'app.js', 'old_string': 'const lama = 1', 'new_string': 'const baru = 2\\nconsole.log(baru)'})
            self.wfile.write(ev({'choices': [{'delta': {'tool_calls': [{'index': 0, 'id': 'c1', 'function': {'name': 'edit_file', 'arguments': args}}]}}]}))
        else:
            self.wfile.write(ev({'choices': [{'delta': {'content': 'Beres, sudah diganti.'}}]}))
        self.wfile.write(ev({'choices': [], 'usage': {'total_tokens': 5}}))
        self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d/v1' % srv.server_address[1]
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
open(os.path.join(cwd, 'app.js'), 'w').write('const lama = 1\\n')
env = dict(os.environ, HOME=home, KEYA_BASE_URL=base, KEYA_API_KEY='', KEYA_MODEL='mock', TERM='xterm')
for k in ('KEYA_NO_ANIM', 'KEYA_TREE_DIFF', 'NO_COLOR'):
    env.pop(k, None)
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
drain(1.5); os.write(master, b'ubah app.js\\r'); drain(2.5)
os.write(master, b'y\\r'); drain(3.5)
os.write(master, b'/tampilan treediff\\r'); drain(1.5)
os.write(master, b'/tampilan treediff off\\r'); drain(1.5)
os.write(master, b'/exit\\r'); drain(1.0)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
raw = out.decode('utf-8', 'replace')
clean = re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', raw)
print(clean)
print('RAW_SYM_OK' if '\\x1b[1;38;5;203m' in raw and '\\x1b[1;38;5;82m' in raw and '48;5;52' not in raw and '48;5;22' not in raw else 'RAW_SYM_MISSING')
print('FILE_OK' if open(os.path.join(cwd, 'app.js')).read() == 'const baru = 2\\nconsole.log(baru)\\n' else 'FILE_BAD')
`;
  const child = spawn('python3', ['-c', driver], {
    env: { ...process.env, KEYA_REPO: path.join(__dirname, '..') },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); });
  assert.ok(out.includes('+2 −1 lines'), out);              // anak hitungan
  assert.ok(out.includes('− const lama = 1'), out);          // isi lines delete
  assert.ok(out.includes('+ const baru = 2'), out);          // isi lines tambah
  assert.ok(out.includes('+ console.log(baru)'), out);
  assert.ok(out.includes('RAW_SYM_OK'), out);                // simbol −/+ berwarna, nol latar diff
  assert.ok(out.includes('treediff — mini-diff'), out);          // slash status
  assert.ok(out.includes('[display] treediff off'), out);       // slash off tersimpan
  assert.ok(out.includes('FILE_OK'), out);
});
