'use strict';
// Test v0.24.7 — bug picker model: /models dulu mencetak daftar polos
// tanpa prompt, angka pilihan user bocor jadi msgs chat. Sekarang
// /model + /models = menu panah/filter, /provider = menu panah,
// pipa = daftar bernomor ringkas yang tetap menangkap nomor.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const ui = require('../lib/ui');
const { PromptSession, CancelError } = require('../lib/prompt');
const { Tui } = require('../lib/tui');

const MODELS = Array.from({ length: 66 }, (_, i) => `grup/model-${String(i).padStart(2, '0')}`);
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function writeConfig(home, baseURL = 'https://api.example.com/v1') {
  const dir = path.join(home, '.keya');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: {
      satu: { baseURL, apiKey: '', model: 'grup/model-00', models: MODELS },
      dua: { baseURL, apiKey: '', model: 'grup/model-07', models: MODELS },
    },
    theme: 'default',
  }, null, 2));
}

function fakeIO(columns = 72) {
  const input = new EventEmitter();
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (v) => { input.isRaw = v; };
  input.resume = () => {};
  input.pause = () => {};
  const chunks = [];
  const output = {
    isTTY: true, columns, rows: 40, chunks,
    write(s) { chunks.push(String(s)); },
    text() { return ui.strip(chunks.join('')); },
  };
  const session = new PromptSession({ input, output });
  const send = (...seqs) => { for (const s of seqs) input.emit('data', Buffer.from(s)); };
  return { output, session, send };
}
const DOWN = '\x1b[B', ENTER = '\r', ESC = '\x1b';

test('filterSelect 66 item: jendela 12, posisi, active ditandai, angka = filter', async () => {
  const { session, send, output } = fakeIO();
  const items = MODELS.map((id, i) => ({ label: id, value: id, active: i === 0, hint: i === 0 ? 'active' : '' }));
  const p = session.filterSelect({ title: 'Select model · satu', items, initial: 0, allowManual: false });
  await new Promise(r => setTimeout(r, 10));
  let txt = output.text();
  assert.ok(txt.includes('1/66'), txt);
  assert.ok(txt.includes('• active grup/model-00'), txt); // v0.50.0: penanda kolom kiri
  assert.ok(txt.includes('active'), txt);
  assert.ok(txt.includes('grup/model-11'), txt);
  assert.ok(!txt.includes('grup/model-12'), 'jendela awal maks 12 item: ' + txt);
  send('1'); // angka menyaring, bukan memilih lines 1
  await new Promise(r => setTimeout(r, 10));
  txt = output.text();
  assert.ok(txt.includes('❯ 1▌'), txt);
  send('\x7f', 'model-42', ENTER);
  assert.strictEqual(await p, 'grup/model-42');
  session.close();
});

test('filterSelect Esc: cancel, tidak ada nilai terselect', async () => {
  const { session, send } = fakeIO();
  const p = session.filterSelect({ title: 'Select model', items: MODELS, allowManual: false });
  send(ESC);
  await assert.rejects(p, (e) => e instanceof CancelError && e.ctrlC === false);
  session.close();
});

test('dashboard waitFilterPicker: filter + Enter memilih, Esc cancel, input chat utuh', async () => {
  const tui = new Tui({ version: '0.0.0', cfg: { provider: 'satu', model: 'grup/model-00' }, cwd: process.cwd(), getMode: () => 'ask', onLine: async () => {} });
  tui.draw = () => {};
  const items = MODELS.map((id, i) => ({ label: id, value: id, active: i === 0, hint: i === 0 ? 'active' : '' }));
  const p = tui.waitFilterPicker({ title: 'Select model · satu', items, initial: 0, allowManual: false });
  const lines = ui.strip(tui.execLines(60).join('\n'));
  assert.ok(lines.includes('Select model · satu'), lines);
  assert.ok(lines.includes('1/66'), lines);
  assert.ok(!lines.includes('grup/model-12'), lines);
  tui.handleData(Buffer.from('model-42'));
  tui.handleData(Buffer.from('\r'));
  assert.deepStrictEqual(await p, { value: 'grup/model-42', label: 'grup/model-42', manual: false });
  assert.strictEqual(tui.picker, null);
  assert.strictEqual(tui.input, '', 'ketikan filter tidak bocor ke input chat');
  const p2 = tui.waitFilterPicker({ title: 'Select provider', items: ['satu', 'dua'], initial: 0, allowManual: false });
  tui.handleData(Buffer.from('\x1b[B'));
  tui.handleData(Buffer.from('\x1b'));
  assert.deepStrictEqual(await p2, { cancelled: true, ctrlC: false });
  assert.strictEqual(tui.input, '');
});

test('pipa: /models ringkas bernomor + nomor memilih, /model asing denied + saran, /provider bernomor', () => {
  const home = tmp('keya-picker-home-');
  const proj = tmp('keya-picker-proj-');
  writeConfig(home);
  const bin = path.join(__dirname, '..', 'bin', 'keya.js');
  const r = spawnSync('node', [bin], {
    cwd: proj,
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm' },
    input: '/models\n2\n/model grup/model-03\n/model dua/grup/model-03\n/model grup/model-99\n/model model-04\n/provider\n1\n/exit\n',
    encoding: 'utf8', timeout: 20000,
  });
  const out = stripAnsi(r.stdout + r.stderr);
  assert.match(out, /Select model \(132 model · 2 provider\)/);
  assert.match(out, /• active satu/);
  assert.match(out, /1\. • active grup\/model-00/);
  assert.match(out, /114 pilihan lain tidak ditampilkan/);
  assert.ok(!out.includes('grup/model-65'), 'daftar pipa tidak memenuhi layar:\n' + out);
  assert.match(out, /model: grup\/model-01 · provider: satu/, 'ketik nomor 2 memilih, bukan chat');
  assert.match(out, /Model ambigu: grup\/model-03 ada di satu\/grup\/model-03, dua\/grup\/model-03/);
  assert.match(out, /model: grup\/model-03 · provider: dua \(tersimpan di config\)/, 'bentuk provider/model memindah provider sekalian');
  assert.match(out, /Model tidak ditemukan: grup\/model-99/);
  assert.match(out, /Model tidak ditemukan: model-04 — mungkin maksudmu: dua\/grup\/model-04/);
  assert.match(out, /Model active tidak berubah: grup\/model-03 · provider: dua/);
  assert.match(out, /\[provider active: satu · model grup\/model-01 · tersimpan di config\]/);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
  assert.strictEqual(cfg.providers.dua.model, 'grup/model-03', 'model provider dua tersimpan');
});

test('PTY: /models filter memilih, /provider panah, Esc cancel — angka tidak bocor jadi chat', { timeout: 40000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, threading, tempfile, select, re, signal, fcntl, termios, struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
requests = []
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))))
        requests.append({
            'model': body.get('model'),
            'users': [m.get('content', '') for m in body.get('messages', []) if m.get('role') == 'user'],
        })
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        def ev(d): return ('data: ' + json.dumps(d) + '\\n\\n').encode()
        self.wfile.write(ev({'choices': [{'delta': {'content': 'Jawaban mock.'}}]}))
        self.wfile.write(ev({'choices': [], 'usage': {'total_tokens': 5}}))
        self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d/v1' % srv.server_address[1]
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
models = ['grup/model-%02d' % i for i in range(66)]
os.makedirs(os.path.join(home, '.keya'))
cfg = {
  'activeProvider': 'satu',
  'providers': {
    'satu': {'baseURL': base, 'apiKey': '', 'model': 'grup/model-00', 'models': models},
    'dua': {'baseURL': base, 'apiKey': '', 'model': 'grup/model-07', 'models': models},
  },
  'theme': 'default',
}
open(os.path.join(home, '.keya', 'config.json'), 'w').write(json.dumps(cfg))
env = dict(os.environ, HOME=home, TERM='xterm', KEYA_NO_ANIM='1')
for k in ('KEYA_MODEL', 'KEYA_PROVIDER', 'KEYA_BASE_URL', 'KEYA_API_KEY', 'NO_COLOR'):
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
drain(1.5)
os.write(master, b'/models\\r'); drain(1.2)
os.write(master, b'1'); drain(0.6)          # angka = filter, bukan chat/pilihan
os.write(master, b'\\x7f'); drain(0.4)
os.write(master, b'model-42'); drain(0.6)
os.write(master, b'\\r'); drain(1.2)        # select grup/model-42
os.write(master, b'/provider\\r'); drain(1.0)
os.write(master, b'\\x1b[B'); drain(0.5)    # turun ke provider dua
os.write(master, b'\\r'); drain(1.2)        # model ikut provider: grup/model-07
os.write(master, b'halo\\r'); drain(2.5)
os.write(master, b'/model\\r'); drain(1.0)
os.write(master, b'\\x1b'); drain(0.8)      # Esc cancel, model tidak berubah
os.write(master, b'cek lagi\\r'); drain(2.5)
os.write(master, b'/exit\\r'); drain(1.0)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
clean = re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', out.decode('utf-8', 'replace'))
print(clean)
print('REQUESTS_JSON=' + json.dumps(requests))
`;
  const child = spawn('python3', ['-c', driver], {
    env: { ...process.env, KEYA_REPO: path.join(__dirname, '..') },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); });
  const flat = out.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ');
  assert.ok(flat.includes('Select model'), out);
  assert.ok(flat.includes('1/134'), out);
  assert.ok(flat.includes('• active grup/model-00'), out); // v0.50.0: penanda kolom kiri
  assert.ok(flat.includes('Select model: satu · grup/model-42'), out);
  assert.ok(flat.includes('Select provider: dua'), out);
  assert.ok((flat.match(/tersimpan di config/g) || []).length >= 2, 'pilihan model + provider terkonfirmasi tersimpan permanen:\n' + out);
  assert.ok(flat.includes('Select model: (cancel)'), out);
  const m = out.match(/REQUESTS_JSON=(\[.*\])/);
  assert.ok(m, out);
  const requests = JSON.parse(m[1]);
  assert.strictEqual(requests.length, 2, JSON.stringify(requests));
  assert.strictEqual(requests[0].model, 'grup/model-07', 'sesudah /provider, request memakai model provider dua');
  assert.deepStrictEqual(requests[0].users, ['halo'], 'angka/filter menu tidak bocor jadi msgs chat');
  assert.strictEqual(requests[1].model, 'grup/model-07', 'Esc tidak mengubah model');
  assert.deepStrictEqual(requests[1].users, ['halo', 'cek lagi']);
});

test('filterSelect berkelompok: kepala provider tampil, filter nama provider menyaring', async () => {
  const { session, send, output } = fakeIO();
  const items = [
    { label: 'model-a1', value: { provider: 'satu', model: 'model-a1' }, group: 'satu', search: 'satu', active: true, hint: 'active', summaryLabel: 'satu · model-a1' },
    { label: 'model-b1', value: { provider: 'dua', model: 'model-b1' }, group: 'dua', search: 'dua', summaryLabel: 'dua · model-b1' },
    { label: 'model-b2', value: { provider: 'dua', model: 'model-b2' }, group: 'dua', search: 'dua', summaryLabel: 'dua · model-b2' },
  ];
  const p = session.filterSelect({ title: 'Select model', items, initial: 0, allowManual: false });
  await new Promise(r => setTimeout(r, 10));
  let txt = output.text();
  assert.ok(txt.includes('satu') && txt.includes('dua'), 'kepala kelompok provider tampil:\n' + txt);
  send('dua');
  await new Promise(r => setTimeout(r, 10));
  txt = output.text();
  assert.ok(txt.includes('1/2'), 'filter provider menyaring ke modelnya:\n' + txt);
  send(DOWN, ENTER);
  assert.deepStrictEqual(await p, { provider: 'dua', model: 'model-b2' });
  session.close();
});

test('pipa lintas provider: nomor model provider lain memindah, refresh failed tetap bisa select', () => {
  const home = tmp('keya-picker-home-');
  const proj = tmp('keya-picker-proj-');
  const dir = path.join(home, '.keya');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: {
      satu: { baseURL: 'http://127.0.0.1:9/v1', apiKey: '', model: 'model-a1', models: ['model-a1', 'model-a2'] },
      // dua tanpa cache + baseURL mati: refresh-nya failed jujur.
      dua: { baseURL: 'http://127.0.0.1:9/v1', apiKey: '', model: 'model-b1' },
    },
    theme: 'default',
  }));
  const bin = path.join(__dirname, '..', 'bin', 'keya.js');
  // Entri: 1 a1, 2 a2, 3 refresh satu, 4 b1, 5 refresh dua.
  const r = spawnSync('node', [bin], {
    cwd: proj,
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm' },
    input: '/models\n5\n4\n/exit\n',
    encoding: 'utf8', timeout: 30000,
  });
  const out = stripAnsi(r.stdout + r.stderr);
  assert.match(out, /Select model \(3 model · 2 provider\)/);
  assert.match(out, /dua\n\s+4\.\s+model-b1/);
  assert.match(out, /5\.\s+↻ Ambil daftar model dari provider \(belum ada daftar tersimpan\)/);
  assert.match(out, /Gagal ambil model dua:.*pilihan lain tetap bisa dipakai/s);
  assert.match(out, /model: model-b1 · provider: dua \(tersimpan di config\)/);
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  assert.strictEqual(cfg.activeProvider, 'dua');
  assert.strictEqual(cfg.providers.dua.model, 'model-b1');
  assert.strictEqual(cfg.providers.satu.model, 'model-a1', 'provider lain tidak tersentuh');
});

test('PTY lintas provider: filter nama provider, select modelnya, request pergi ke provider itu', { timeout: 40000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, threading, tempfile, select, re, signal, fcntl, termios, struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
hits = {'satu': [], 'dua': []}
def make(name):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))))
            hits[name].append(body.get('model'))
            self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
            def ev(d): return ('data: ' + json.dumps(d) + '\\n\\n').encode()
            self.wfile.write(ev({'choices': [{'delta': {'content': 'Jawaban ' + name + '.'}}]}))
            self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
    srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return 'http://127.0.0.1:%d/v1' % srv.server_address[1]
base_satu = make('satu'); base_dua = make('dua')
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
os.makedirs(os.path.join(home, '.keya'))
cfg = {'activeProvider': 'satu', 'providers': {
  'satu': {'baseURL': base_satu, 'apiKey': '', 'model': 'model-a1', 'models': ['model-a1', 'model-a2']},
  'dua': {'baseURL': base_dua, 'apiKey': '', 'model': 'model-b1', 'models': ['model-b1', 'model-b2']},
}, 'theme': 'default'}
cfg_path = os.path.join(home, '.keya', 'config.json')
open(cfg_path, 'w').write(json.dumps(cfg))
env = dict(os.environ, HOME=home, TERM='xterm', KEYA_NO_ANIM='1')
for k in ('KEYA_MODEL', 'KEYA_PROVIDER', 'KEYA_BASE_URL', 'KEYA_API_KEY', 'NO_COLOR'):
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
drain(1.5)
os.write(master, b'/models\\r'); drain(1.0)
os.write(master, b'dua'); drain(0.6)
os.write(master, b'\\x1b[B'); drain(0.4)
os.write(master, b'\\r'); drain(1.2)
os.write(master, b'halo\\r'); drain(2.5)
os.write(master, b'/exit\\r'); drain(1.0)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
clean = re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', out.decode('utf-8', 'replace'))
print(clean)
print('HITS_JSON=' + json.dumps(hits))
print('CFG_JSON=' + open(cfg_path).read())
`;
  const child = spawn('python3', ['-c', driver], {
    env: { ...process.env, KEYA_REPO: path.join(__dirname, '..') },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); });
  const flat = out.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ');
  assert.ok(flat.includes('Select model: dua · model-b2'), out);
  assert.ok(flat.includes('provider dua · model model-b2 · tersimpan di config'), out);
  const hits = JSON.parse(out.match(/HITS_JSON=(\{.*\})/)[1]);
  assert.deepStrictEqual(hits, { satu: [], dua: ['model-b2'] }, 'request chat pergi ke provider dua');
  const cfg = JSON.parse(out.match(/CFG_JSON=(\{.*\})/s)[1]);
  assert.strictEqual(cfg.activeProvider, 'dua');
  assert.strictEqual(cfg.providers.dua.model, 'model-b2');
});
