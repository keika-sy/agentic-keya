'use strict';
// Test input multi-baris v0.24.0: transformer bracketed paste +
// Alt+Enter/Ctrl+J (unit), dashboard paste native, dan PTY asli REPL
// (tempelan 3 baris utuh ke model, newline manual, riwayat ↑, tempelan
// 50 baris jadi token ringkasan, slash satu baris tetap jalan, tempelan
// diawali / jadi pesan, antrean tengah giliran satu pesan, bracketed
// paste dimatikan bersih saat keluar).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const ui = require('../lib/ui');
const { InputTransformer, cleanPaste, NL, TAB } = require('../lib/multiline');
const { Tui } = require('../lib/tui');

const PS = '\x1b[200~', PE = '\x1b[201~';

// ---------- transformer: tempelan ----------
test('paste kecil inline: newline jadi ⏎, restore utuh persis', () => {
  const tr = new InputTransformer();
  const isi = 'python3 viewsource.py https://contoh.example.com\nerror: HTTPError: HTTP Error 401: Unauthorized';
  const out = tr.feed(PS + isi + PE);
  assert.strictEqual(out, isi.replace('\n', NL));
  assert.strictEqual(tr.restore(out), isi);
  // Enter sesudah tempelan tetap Enter biasa (mengirim).
  assert.strictEqual(tr.feed('\r'), '\r');
});

test('paste terpotong antar chunk: penanda + isi tetap utuh', () => {
  const tr = new InputTransformer();
  let out = '';
  out += tr.feed('\x1b[20');
  out += tr.feed('0~baris satu\nbaris ');
  out += tr.feed('dua\x1b[20');
  out += tr.feed('1~');
  assert.strictEqual(tr.restore(out), 'baris satu\nbaris dua');
});

test('paste besar: token ringkasan di baris input, isi utuh saat restore', () => {
  const tr = new InputTransformer();
  const isi = Array.from({ length: 50 }, (_, i) => 'baris ' + (i + 1)).join('\n');
  const out = tr.feed(PS + isi + PE);
  assert.strictEqual(out, '[tempelan 50 baris #1]');
  assert.strictEqual(tr.restore('cek ini: ' + out), 'cek ini: ' + isi);
  // Token yang diubah user tidak diekspansi (terkirim apa adanya).
  assert.strictEqual(tr.restore('[tempelan 50 baris]'), '[tempelan 50 baris]');
});

test('paste dibersihkan: ANSI + kontrol dibuang, tab jadi placeholder', () => {
  const tr = new InputTransformer();
  const out = tr.feed(PS + '\x1b[31mmerah\x1b[0m\tkolom\x07\r\nkedua' + PE);
  assert.strictEqual(out, 'merah' + TAB + 'kolom' + NL + 'kedua');
  assert.strictEqual(tr.restore(out), 'merah\tkolom\nkedua');
  assert.strictEqual(cleanPaste('a\rb\r\nc'), 'a\nb\nc');
});

// ---------- transformer: newline manual + tombol lain ----------
test('Alt+Enter dan Ctrl+J = baris baru; Enter = kirim; pasangan \\r\\n ditelan', () => {
  const tr = new InputTransformer();
  assert.strictEqual(tr.feed('satu\x1b\rdua\ntiga'), `satu${NL}dua${NL}tiga`);
  assert.strictEqual(tr.restore(`satu${NL}dua${NL}tiga`), 'satu\ndua\ntiga');
  assert.strictEqual(tr.feed('\r'), '\r');
  assert.strictEqual(tr.feed('\n'), ''); // pasangan \r\n dari Enter, bukan Ctrl+J
  assert.strictEqual(tr.feed('x\n'), 'x' + NL);
});

test('panah/Home/Alt+key diteruskan apa adanya; Esc sendirian di-flush', async () => {
  const flushed = [];
  const tr = new InputTransformer({ onFlush: (s) => flushed.push(s) });
  assert.strictEqual(tr.feed('\x1b[A\x1b[B\x1b[H\x1bb'), '\x1b[A\x1b[B\x1b[H\x1bb');
  assert.strictEqual(tr.feed('\x1b'), '');
  await new Promise(r => setTimeout(r, 60));
  assert.deepStrictEqual(flushed, ['\x1b']);
});

test('mode izin (multiline=false): Ctrl+J/Alt+Enter menjawab, bukan baris baru', () => {
  const tr = new InputTransformer();
  tr.multiline = false;
  assert.strictEqual(tr.feed('y\n'), 'y\n');
  assert.strictEqual(tr.feed('y\x1b\r'), 'y\r');
});

test('menu lain aktif (enabled=false): tidak ada yang diteruskan ke readline', () => {
  const tr = new InputTransformer();
  tr.enabled = false;
  assert.strictEqual(tr.feed('halo\r'), '');
  assert.strictEqual(tr.feed(PS + 'tempelan\nrahasia' + PE), '');
  tr.enabled = true;
  assert.strictEqual(tr.feed('lagi\r'), 'lagi\r');
  assert.strictEqual(tr.pastes.size, 0, 'tempelan saat menu tidak disimpan');
});

// ---------- tempelan tanpa bracketed paste (v0.45.0) ----------
// Bug HP 26 Des: terminal tanpa DECSET 2004 mengirim newline tempelan
// sebagai '\r' — kata/baris pertama terkirim, sisanya menyusul chat.
test('paste tanpa penanda, newline \\r: satu input utuh, tidak terkirim', () => {
  const tr = new InputTransformer({ onFlush: () => {} });
  const out = tr.feed('halo\rbaris kedua\rbaris ketiga');
  assert.ok(!out.includes('\r'), 'tidak ada Enter yang lolos: ' + JSON.stringify(out));
  assert.strictEqual(tr.restore(out), 'halo\nbaris kedua\nbaris ketiga');
});

test('paste tanpa penanda CRLF + emoji/unicode utuh', () => {
  const tr = new InputTransformer({ onFlush: () => {} });
  const out = tr.feed('héllo 🌍\r\nbaris kedua é\r\nketiga');
  assert.strictEqual(tr.restore(out), 'héllo 🌍\nbaris kedua é\nketiga');
});

test('paste kata-per-kata cepat: Enter antar kata jadi baris baru', async () => {
  const flushed = [];
  const tr = new InputTransformer({ onFlush: (s) => flushed.push(s) });
  let out = tr.feed('kata\r');            // kata pertama TIDAK terkirim
  out += tr.feed('kedua kata\r');
  out += tr.feed('ketiga');
  assert.ok(!out.includes('\r'), JSON.stringify(out));
  assert.strictEqual(tr.restore(out), 'kata\nkedua kata\nketiga');
  await new Promise(r => setTimeout(r, 250)); // jendela sunyi lewat
  assert.strictEqual(tr.feed('\r'), '\r', 'Enter eksplisit sesudah tempelan = kirim');
  assert.deepStrictEqual(flushed, []);
});

test('satu chunk kalimat + Enter: terkirim utuh sekali, tidak terpecah', async () => {
  const flushed = [];
  const tr = new InputTransformer({ onFlush: (s) => flushed.push(s) });
  const out = tr.feed('ini pesan tempelan yang cukup panjang sekali\r');
  assert.strictEqual(out, 'ini pesan tempelan yang cukup panjang sekali');
  await new Promise(r => setTimeout(r, 180));
  assert.deepStrictEqual(flushed, ['\r'], 'Enter diteruskan utuh sesudah hold');
});

test('paste besar tanpa penanda: token ringkasan, isi utuh', () => {
  const tr = new InputTransformer({ onFlush: () => {} });
  const isi = Array.from({ length: 20 }, (_, i) => 'baris ' + (i + 1)).join('\r');
  const out = tr.feed(isi);
  assert.strictEqual(out, '[tempelan 20 baris #1]');
  assert.strictEqual(tr.restore(out), isi.replace(/\r/g, '\n'));
});

test('ketikan manusia: Enter tetap kirim (ditahan 100 ms saja)', async () => {
  const flushed = [];
  const tr = new InputTransformer({ onFlush: (s) => flushed.push(s) });
  assert.strictEqual(tr.feed('halo'), 'halo');
  assert.strictEqual(tr.feed('\r'), '', 'Enter ditahan sebentar');
  await new Promise(r => setTimeout(r, 180));
  assert.deepStrictEqual(flushed, ['\r'], 'sunyi = Enter diteruskan');
  // Jawaban izin pendek ditahan sebentar (v0.51.0 temuan 14:
  // tempelan per-baris "y\r" tidak boleh menjawab sebelum baris
  // lanjutan membuktikan tempelan), lalu terkirim utuh saat sunyi.
  const flushed2 = [];
  const tr2 = new InputTransformer({ onFlush: (x) => flushed2.push(x) });
  tr2.multiline = false;
  assert.strictEqual(tr2.feed('y\r'), 'y');
  await new Promise(r => setTimeout(r, 220));
  assert.deepStrictEqual(flushed2, ['\r']);
});

test('paste saat prompt izin: satu baris, tidak menjawab berkali-kali', () => {
  const tr = new InputTransformer({ onFlush: () => {} });
  tr.multiline = false;
  const out = tr.feed('y\rbaris lain\ry');
  assert.ok(!out.includes('\r'), JSON.stringify(out));
  assert.strictEqual(out, 'y baris lain y');
  const tr2 = new InputTransformer({ onFlush: () => {} });
  tr2.multiline = false;
  assert.strictEqual(tr2.feed(PS + 'y\nn' + PE), 'y n');
});

// ---------- dashboard ----------
test('dashboard: paste multi-baris + Alt+Enter + Ctrl+J satu pesan, riwayat utuh', async () => {
  const got = [];
  const tui = new Tui({
    version: '0.0.0', cfg: { provider: 'p', model: 'm' }, cwd: process.cwd(),
    getMode: () => 'ask', onLine: async (l) => { got.push(l); },
  });
  tui.draw = () => {};
  tui.handleData(Buffer.from(PS + 'python3 viewsource.py https://contoh.app\nerror: 401' + PE));
  assert.strictEqual(tui.input, 'python3 viewsource.py https://contoh.app\nerror: 401');
  tui.handleData(Buffer.from('\r')); // Enter sesudah tempelan = kirim satu pesan
  await new Promise(r => setTimeout(r, 30));
  assert.deepStrictEqual(got, ['python3 viewsource.py https://contoh.app\nerror: 401']);
  // Alt+Enter + Ctrl+J menyisipkan baris baru tanpa mengirim.
  tui.handleData(Buffer.from('satu\x1b\rdua\ntiga'));
  assert.strictEqual(tui.input, 'satu\ndua\ntiga');
  assert.strictEqual(got.length, 1, 'belum terkirim');
  tui.handleData(Buffer.from('\r'));
  await new Promise(r => setTimeout(r, 30));
  assert.strictEqual(got[1], 'satu\ndua\ntiga');
  // Riwayat ↑ memanggil pesan multi-baris sebagai satu entri.
  tui.handleData(Buffer.from('\x1b[A'));
  assert.strictEqual(tui.input, 'satu\ndua\ntiga');
  tui.handleData(Buffer.from('\x1b[A'));
  assert.strictEqual(tui.input, 'python3 viewsource.py https://contoh.app\nerror: 401');
});

test('dashboard: paste tanpa penanda newline \\r satu pesan utuh', async () => {
  const got = [];
  const tui = new Tui({
    version: '0.0.0', cfg: { provider: 'p', model: 'm' }, cwd: process.cwd(),
    getMode: () => 'ask', onLine: async (l) => { got.push(l); },
  });
  tui.draw = () => {};
  tui.handleData(Buffer.from('kata\rbaris kedua\rketiga'));
  assert.strictEqual(tui.input, 'kata\nbaris kedua\nketiga');
  assert.deepStrictEqual(got, [], 'belum terkirim');
  await new Promise(r => setTimeout(r, 250));
  tui.handleData(Buffer.from('\r'));
  await new Promise(r => setTimeout(r, 30));
  assert.deepStrictEqual(got, ['kata\nbaris kedua\nketiga']);
});

test('dashboard: paste terpotong chunk + penanda saat choice tidak memilih sendiri', async () => {
  const got = [];
  const tui = new Tui({
    version: '0.0.0', cfg: { provider: 'p', model: 'm' }, cwd: process.cwd(),
    getMode: () => 'ask', onLine: async (l) => { got.push(l); },
  });
  tui.draw = () => {};
  tui.handleData(Buffer.from('\x1b[20'));
  tui.handleData(Buffer.from('0~a\nb\x1b[201~'));
  assert.strictEqual(tui.input, 'a\nb');
  tui.handleData(Buffer.from('\x15')); // Ctrl+U bersihkan
  assert.strictEqual(tui.input, '');
});

// ---------- PTY asli REPL ----------
test('PTY: paste utuh, newline manual, riwayat, token besar, slash, antrean', { timeout: 90000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, threading, tempfile, select, re, signal, fcntl, termios, struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
users = []
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))))
        last = [m.get('content','') for m in body.get('messages',[]) if m.get('role')=='user'][-1]
        users.append(last)
        if last == 'lambat':
            time.sleep(3)
        self.send_response(200); self.send_header('Content-Type','text/event-stream'); self.end_headers()
        def ev(d): return ('data: ' + json.dumps(d) + '\\n\\n').encode()
        self.wfile.write(ev({'choices':[{'delta':{'content':'OK'}}]}))
        self.wfile.write(ev({'choices':[],'usage':{'total_tokens':5}}))
        self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
srv = ThreadingHTTPServer(('127.0.0.1',0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d/v1' % srv.server_address[1]
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
env = dict(os.environ, HOME=home, KEYA_BASE_URL=base, KEYA_API_KEY='', KEYA_MODEL='mock', TERM='xterm', KEYA_NO_ANIM='1')
env.pop('NO_COLOR', None)
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 72, 0, 0))
pid = os.fork()
if pid == 0:
    os.setsid(); os.chdir(cwd)
    os.dup2(slave,0); os.dup2(slave,1); os.dup2(slave,2)
    os.close(master); os.close(slave)
    os.execvpe('node', ['node', os.path.join(os.environ['KEYA_REPO'],'bin','keya.js')], env)
os.close(slave)
out = b''
def drain(sec):
    global out
    end = time.time() + sec
    while time.time() < end:
        r,_,_ = select.select([master],[],[],0.1)
        if r:
            try: d = os.read(master, 65536)
            except OSError: break
            if not d: break
            out += d
PS = b'\\x1b[200~'; PE = b'\\x1b[201~'
drain(1.5)
# 1) tempelan 3 baris + Enter
os.write(master, PS + 'python3 viewsource.py https://contoh.example.com\\nerror: HTTPError: HTTP Error 401: Unauthorized\\nkenapa ya'.encode() + PE)
drain(0.6); os.write(master, b'\\r'); drain(2.5)
# 2) Alt+Enter + Ctrl+J
os.write(master, b'satu\\x1b\\rdua\\ntiga'); drain(0.6); os.write(master, b'\\r'); drain(2.5)
# 3) riwayat naik: panggil pesan multi-baris utuh, kirim lagi
os.write(master, b'\\x1b[A'); drain(0.6); os.write(master, b'\\r'); drain(2.5)
# 4) tempelan besar 50 baris -> token ringkasan, isi utuh
big = '\\n'.join('baris %d' % i for i in range(1,51))
os.write(master, PS + big.encode() + PE); drain(0.6); os.write(master, b'\\r'); drain(2.5)
# 5) slash satu baris tetap jalan
os.write(master, b'/help\\r'); drain(1.2)
# 6) tempelan diawali / multi-baris = pesan biasa
os.write(master, PS + b'/bukan-slash\\nbaris kedua' + PE); drain(0.6); os.write(master, b'\\r'); drain(2.5)
# 7) antrean tengah giliran: pesan lambat, lalu tempelan saat berjalan
os.write(master, b'lambat\\r'); drain(1.0)
os.write(master, PS + b'antre satu\\nantre dua' + PE); drain(0.5); os.write(master, b'\\r'); drain(7)
os.write(master, b'/exit\\r'); drain(1.2)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
print('USERS_JSON:' + json.dumps(users))
print('PASTE_ON:' + str(b'\\x1b[?2004h' in out))
print('PASTE_OFF:' + str(b'\\x1b[?2004l' in out))
raw = out.decode('utf-8','replace')
clean = re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', raw)
print(clean)
`;
  const child = spawn('python3', ['-c', driver], {
    env: { ...process.env, KEYA_REPO: path.join(__dirname, '..') },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); });
  const m = out.match(/USERS_JSON:(\[.*\])/);
  assert.ok(m, out);
  const users = JSON.parse(m[1]);
  assert.strictEqual(users[0],
    'python3 viewsource.py https://contoh.example.com\nerror: HTTPError: HTTP Error 401: Unauthorized\nkenapa ya',
    'tempelan 3 baris sampai model utuh persis: ' + JSON.stringify(users));
  assert.strictEqual(users[1], 'satu\ndua\ntiga', 'Alt+Enter + Ctrl+J satu pesan');
  assert.strictEqual(users[2], 'satu\ndua\ntiga', 'riwayat ↑ memanggil utuh');
  assert.strictEqual(users[3].split('\n').length, 50, 'tempelan 50 baris utuh');
  assert.ok(users[3].endsWith('baris 50'));
  assert.strictEqual(users[4], '/bukan-slash\nbaris kedua', 'tempelan diawali / = pesan, bukan slash');
  assert.strictEqual(users[5], 'lambat');
  assert.strictEqual(users[6], 'antre satu\nantre dua', 'antrean tengah giliran satu pesan utuh');
  assert.ok(out.includes('PASTE_ON:True'), 'bracketed paste diaktifkan: ' + out.slice(0, 500));
  assert.ok(out.includes('PASTE_OFF:True'), 'bracketed paste dimatikan bersih saat keluar');
  const flat = out.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ');
  assert.ok(flat.includes('[tempelan 50 baris #1]'), 'token ringkasan tampil di prompt');
  assert.ok(flat.includes('error: HTTPError'), 'kotak You memuat semua baris tempelan');
  assert.ok(flat.includes('/expand'), 'slash /help satu baris tetap jalan');
});
