'use strict';
// Test v0.23.0: /expand diff penuh giliran terakhir (data, store sesi,
// render, filter, kosong) + baris tree dipotong elipsis selebar
// kotak/panel (bash panjang + anak output + tool lain, lebar
// 40/60/80/120, mark+durasi utuh) + PTY asli.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const ui = require('../lib/ui');
const { LinearRenderer, formatTree, expandDiffData, expandDiffText, hiddenDiffMarker, briefArgs } = require('../lib/agent');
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
const content30 = Array.from({ length: 30 }, (_, i) => `console.log(${i + 1});`).join('\n');

test('expandDiffData: semua baris berubah + hitungan, biner/bukan write-edit null', () => {
  const d = expandDiffData('write_file', { path: 'big.js', content: content30 }, { oldContent: null });
  assert.strictEqual(d.lines.length, 30);
  assert.strictEqual(d.add, 30);
  assert.strictEqual(d.del, 0);
  const e = expandDiffData('edit_file',
    { path: 'a.js', old_string: 'lama', new_string: 'baru\nbaru2' }, { oldContent: 'lama\ntetap\n' });
  assert.deepStrictEqual(e.lines, ['- lama', '+ baru', '+ baru2']);
  assert.strictEqual(e.add, 2);
  assert.strictEqual(e.del, 1);
  assert.strictEqual(expandDiffData('bash', { command: 'ls' }, {}), null);
  assert.strictEqual(expandDiffData('write_file', { path: 'a.bin', content: 'x\0y' }, { oldContent: null }), null);
});

test('hiddenDiffMarker: petunjuk /expand, memendek di lebar sempit', () => {
  assert.strictEqual(hiddenDiffMarker(71, 60), '… +71 baris tersembunyi · /expand untuk diff penuh');
  assert.strictEqual(hiddenDiffMarker(71, 28), '… +71 tersembunyi · /expand');
  assert.ok(hiddenDiffMarker(71, 28).length <= 28);
});

test('expandDiffText: penuh berkepala, multi-file, filter, kosong, tidak ketemu', () => {
  const diffs = [
    expandDiffData('write_file', { path: 'src/big.js', content: content30 }, { oldContent: null }),
    expandDiffData('edit_file', { path: 'lain.js', old_string: 'lama', new_string: 'baru' }, { oldContent: 'lama\n' }),
  ];
  const full = expandDiffText(diffs, '', { width: 60, plain: true });
  assert.ok(full.includes('src/big.js · +30 −0 baris'), full);
  assert.ok(full.includes('+ console.log(30);'), 'baris ke-30 tampil penuh');
  assert.ok(full.includes('lain.js · +1 −1 baris'), full);
  assert.ok(full.includes('− lama') && full.includes('+ baru'), full);
  const satu = expandDiffText(diffs, 'big.js', { width: 60, plain: true });
  assert.ok(satu.includes('src/big.js') && !satu.includes('lain.js'), satu);
  const miss = expandDiffText(diffs, 'tidakada.js', { width: 60, plain: true });
  assert.ok(miss.includes('tidak ada diff') && miss.includes('src/big.js'), miss);
  assert.ok(expandDiffText([], '', {}).includes('belum ada perubahan'));
  assert.ok(expandDiffText(null, '', {}).includes('sesi baru mulai kosong'));
});

test('renderer: store sesi — commit akhir giliran, multi-file, file sama digabung, giliran kosong tidak menimpa', async () => {
  const store = { lastDiffs: [] };
  const out = fakeOut(60);
  const r = new LinearRenderer(out, null, { env: {}, diffStore: store });
  r.toolStart('write_file', { path: 'big.js', content: content30 }, {});
  r.toolResult('write_file', 'OK', false, { path: 'big.js', content: content30 }, { oldContent: null });
  r.toolStart('edit_file', { path: 'big.js', old_string: 'console.log(1);', new_string: 'console.log(100);' }, {});
  r.toolResult('edit_file', 'OK', false,
    { path: 'big.js', old_string: 'console.log(1);', new_string: 'console.log(100);' },
    { oldContent: content30 + '\n' });
  r.toolStart('write_file', { path: 'b.js', content: 'satu' }, {});
  r.toolResult('write_file', 'OK', false, { path: 'b.js', content: 'satu' }, { oldContent: null });
  assert.deepStrictEqual(store.lastDiffs, [], 'belum commit sebelum giliran selesai');
  await r.usage({ total_tokens: 1 }, { provider: 'p', model: 'm' }, { steps: 1, durationMs: 10 });
  assert.strictEqual(store.lastDiffs.length, 2);
  assert.strictEqual(store.lastDiffs[0].path, 'big.js');
  assert.strictEqual(store.lastDiffs[0].lines.length, 32, 'write 30 + edit 2 digabung satu file');
  assert.ok(out.text().includes('… +20 tersembunyi · /expand'), out.text());
  // Giliran berikut tanpa perubahan: diff terakhir tetap yang lama.
  const r2 = new LinearRenderer(fakeOut(60), null, { env: {}, diffStore: store });
  await r2.usage({ total_tokens: 1 }, { provider: 'p', model: 'm' }, { steps: 1, durationMs: 10 });
  assert.strictEqual(store.lastDiffs.length, 2);
  // Toggle mini-diff mati: /expand tetap punya data.
  const store2 = { lastDiffs: [] };
  const r3 = new LinearRenderer(fakeOut(60), null, { env: {}, treeDiff: false, diffStore: store2 });
  r3.toolStart('write_file', { path: 'x.js', content: content30 }, {});
  r3.toolResult('write_file', 'OK', false, { path: 'x.js', content: content30 }, { oldContent: null });
  await r3.usage({ total_tokens: 1 }, { provider: 'p', model: 'm' }, { steps: 1, durationMs: 10 });
  assert.strictEqual(store2.lastDiffs[0].lines.length, 30);
});

test('briefArgs bash: awalan cd ditandai, tidak dibuang diam-diam (temuan 36)', () => {
  assert.ok(briefArgs('bash', { command: 'cd ~ && python3 viewsource.py example.com' }).startsWith('(di ~) python3 viewsource.py'));
  const cdBrief = briefArgs('bash', { command: 'cd . && ls fetch-output.txt 2>/dev/null && head -5 fetch-output.txt' });
  assert.ok(cdBrief.startsWith('(di .) ls') && cdBrief.includes('fetch-output.txt'), cdBrief);
  assert.ok(briefArgs('bash', { command: 'cd "/folder saya" && cd sub; make test' }).includes('(di sub) make test'));
});

test('formatTree width: label + anak dipotong elipsis, mark/durasi/exit utuh', () => {
  for (const w of [36, 56, 76, 116]) {
    const lines = formatTree([
      { label: '⚙ bash ls fetch-output.txt 2>/dev/null && head -5 fetch-output.txt', mark: '✓', dur: '1,1 dtk', child: '[3] konfirmasi klien terkirim (cc=a4d1efa97f49cc1fb7a6a495d0123456789abcdef)' },
      { label: '⚙ bash python3 script_panjang.py --argumen-sangat-panjang sekali', mark: '✗', dur: '10,5 dtk', child: 'hasil akhir yang sangat panjang sekali untuk ditampilkan (kode keluar 3)' },
    ], { width: w });
    for (const l of lines) assert.ok(ui.visLen(l) <= w, `w=${w}: ${l} (${ui.visLen(l)})`);
    assert.ok(lines[0].endsWith('✓ 1,1 dtk'), lines[0]);
    assert.ok(lines[2].endsWith('✗ 10,5 dtk'), lines[2]);
    assert.ok(lines[3].endsWith('(kode keluar 3)'), lines[3]);
    if (w < 76) assert.ok(lines.some(l => l.includes('…')), lines.join('\n'));
  }
  // Ringkasan ask_user: jawaban sesudah → utuh, pertanyaan dipotong.
  const ask = formatTree([
    { label: '? Fitur mana saja yang ditambahkan? → Search internet, Syntax highlighting', mark: '✓', dur: '0,0 dtk' },
  ], { width: 68 });
  assert.ok(ui.visLen(ask[0]) <= 68, ask[0]);
  assert.ok(ask[0].includes('→ Search internet, Syntax highlighting ✓ 0,0 dtk'), ask[0]);
});

test('renderer kotak lebar 40/60/80/120: bash panjang + anak hash tidak tembus border', () => {
  for (const cols of [40, 60, 80, 120]) {
    const out = fakeOut(cols);
    const r = new LinearRenderer(out, null, { env: {} });
    const cmd = 'cd ~ && ls fetch-output.txt 2>/dev/null && head -5 fetch-output.txt && python3 checker.py --semua';
    r.toolStart('bash', { command: cmd }, {});
    r.toolResult('bash', '[3] konfirmasi klien terkirim (cc=a4d1efa97f49cc1fb7a6a495d0123456789abcdef0123456789)', false, { command: cmd }, {});
    r.flushTree(true);
    const lines = out.text().split('\n').filter(Boolean);
    for (const l of lines) {
      assert.ok(ui.visLen(l) <= cols, `cols=${cols}: ${l} (${ui.visLen(l)})`);
      if (l.startsWith('│') || l.startsWith('╭') || l.startsWith('╰')) {
        assert.strictEqual(ui.visLen(l), Math.min(100, cols), `border persis cols=${cols}: ${l}`);
      }
    }
    assert.ok(lines.some(l => /✓ \d+,\d dtk\s+│$/.test(l)), out.text());
    if (cols >= 60) assert.ok(out.text().includes('pindah folder ~'), 'folder cd ditandai jujur, program terbaca: ' + out.text());
  }
});

test('renderer: tool lain path/URL/pola panjang ikut aturan potong sama', () => {
  for (const cols of [40, 60]) {
    const out = fakeOut(cols);
    const r = new LinearRenderer(out, null, { env: {} });
    const longPath = 'folder/sangat/panjang/sekali/nama-file-yang-panjang-banget.js';
    r.toolStart('read_file', { path: longPath }, {});
    r.toolResult('read_file', '[read_file: x baris 1–500 dari 900]', false, { path: longPath }, {});
    const url = 'https://contoh.example.com/path/sangat/panjang/sekali/halaman.html?query=panjang';
    r.toolStart('web_fetch', { url }, {});
    r.toolResult('web_fetch', `[web_fetch: ${url} — Judul Halaman Yang Sangat Panjang Sekali Untuk Tree · 12000 char]`, false, { url }, {});
    const pat = 'pola-pencarian-yang-sangat-panjang-sekali-untuk-grep';
    r.toolStart('grep_search', { pattern: pat }, {});
    r.toolResult('grep_search', 'a.js:1: cocok', false, { pattern: pat }, {});
    r.flushTree(true);
    for (const l of out.text().split('\n').filter(Boolean)) {
      assert.ok(ui.visLen(l) <= cols, `cols=${cols}: ${l} (${ui.visLen(l)})`);
    }
    assert.ok(out.text().includes('✓'), out.text());
  }
});

test('dashboard execLines: lebar panel dihormati, status utuh, marker berpetunjuk', () => {
  for (const w of [40, 60, 80]) {
    const tui = new Tui({ version: '0', cfg: { provider: 'p', model: 'm' }, cwd: '/tmp', getMode: () => 'ask', onLine: async () => {} });
    tui.stopped = true;
    tui.draw = () => {};
    const cmd = 'cd ~ && ls fetch-output.txt 2>/dev/null && head -5 fetch-output.txt && python3 checker.py';
    tui.toolStart('bash', { command: cmd });
    tui.toolResult('bash', '[3] konfirmasi klien terkirim (cc=a4d1efa97f49cc1fb7a6a495d0123456789abcdef)', false, { command: cmd }, {});
    tui.toolStart('write_file', { path: 'big.js', content: content30 });
    tui.toolResult('write_file', 'OK', false, { path: 'big.js', content: content30 }, { oldContent: null });
    const lines = tui.execLines(w);
    for (const l of lines) assert.ok(ui.visLen(l) <= w, `w=${w}: ${ui.strip(l)} (${ui.visLen(l)})`);
    const plain = lines.map(l => ui.strip(l));
    assert.ok(plain.some(l => l.includes('✓ selesai')), plain.join('\n'));
    assert.ok(plain.some(l => l.includes('/expand')), plain.join('\n'));
    // Diff penuh dashboard ikut tersimpan untuk /expand sesudah usage.
    tui.usage();
    assert.strictEqual(tui.diffStore.lastDiffs[0].lines.length, 30);
  }
});

// ---------- PTY asli: write besar -> penanda -> /expand full; bash panjang rapi ----------
test('PTY: mini-diff terpotong + /expand full + tree bash panjang tidak tembus', { timeout: 30000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, threading, tempfile, select, re, signal, fcntl, termios, struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
calls = [0]
content = '\\n'.join('console.log(%d);' % i for i in range(1, 31))
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length', 0)))
        calls[0] += 1
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        def ev(d): return ('data: ' + json.dumps(d) + '\\n\\n').encode()
        if calls[0] == 1:
            args = json.dumps({'path': 'big.js', 'content': content})
            self.wfile.write(ev({'choices': [{'delta': {'tool_calls': [{'index': 0, 'id': 'c1', 'function': {'name': 'write_file', 'arguments': args}}]}}]}))
        elif calls[0] == 3:
            args = json.dumps({'command': 'cd ~ && ls fetch-output.txt 2>/dev/null && head -5 fetch-output.txt; echo "[3] konfirmasi klien terkirim (cc=a4d1efa97f49cc1fb7a6a495d0123456789abcdef)"'})
            self.wfile.write(ev({'choices': [{'delta': {'tool_calls': [{'index': 0, 'id': 'c2', 'function': {'name': 'bash', 'arguments': args}}]}}]}))
        else:
            self.wfile.write(ev({'choices': [{'delta': {'content': 'Beres.'}}]}))
        self.wfile.write(ev({'choices': [], 'usage': {'total_tokens': 5}}))
        self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d/v1' % srv.server_address[1]
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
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
drain(1.5); os.write(master, b'buat big.js\\r'); drain(2.5)
os.write(master, b'y\\r'); drain(3.5)
os.write(master, b'/expand\\r'); drain(1.5)
os.write(master, b'cek bash panjang\\r'); drain(2.5)
os.write(master, b'y\\r'); drain(3.5)
os.write(master, b'/exit\\r'); drain(1.0)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
raw = out.decode('utf-8', 'replace')
clean = re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', raw).replace(chr(27) + '7', '').replace(chr(27) + '8', '')
print(clean)
segs = clean.replace(chr(13), chr(10)).splitlines()
boxlens = [i + 1 for l in segs if l[:1] in ('│', '╭', '╰') for i, ch in enumerate(l) if ch in ('│', '╮', '╯') and i >= 10]
print('MAXLEN', max(boxlens, default=0))
print('LINE30_COUNT', clean.count('console.log(30);'))
`;
  const child = spawn('python3', ['-c', driver], {
    env: { ...process.env, KEYA_REPO: path.join(__dirname, '..') },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); });
  assert.ok(out.includes('… +20 baris tersembunyi · /expand untuk diff penuh'), out);
  assert.ok(out.includes('big.js · +30 −0 baris'), out); // kepala /expand
  const m = out.match(/LINE30_COUNT (\d+)/);
  assert.ok(m && Number(m[1]) >= 2, out); // preview izin + /expand full
  assert.ok(out.includes('ls fetch-output.txt'), out);
  const max = out.match(/MAXLEN (\d+)/);
  assert.ok(max && Number(max[1]) <= 72, 'tidak ada baris tembus 72 kolom: ' + out);
});
