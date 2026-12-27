'use strict';
// Test v0.17.0: animasi menulis kode (frame murni + renderer + PTY
// ask-mode) dan README profesional (anchor, badge, tanpa brand lain /
// domain pribadi, perintah cocok dengan --help & slash REPL).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const ui = require('../lib/ui');
const { writingFrame, writeLineTotal, writingShown, LinearRenderer } = require('../lib/agent');

const strip = ui.strip;

// ---------- frame menulis (murni) ----------
test('anim menulis: label verb + file + penghitung naik menuju total', () => {
  const args = { path: 'app.js', content: Array.from({ length: 40 }, (_, i) => 'baris' + i).join('\n') };
  const f0 = strip(writingFrame('write_file', args, 0, 0));
  const f1 = strip(writingFrame('write_file', args, 1, 400));
  const f2 = strip(writingFrame('write_file', args, 2, 2000));
  assert.match(f0, /✎ menulis app\.js/);
  assert.match(f1, /✐ menulis app\.js/); // pena bergantian
  const shown = (f) => Number(f.match(/\+(\d+)\/40 baris/)[1]);
  assert.ok(shown(f0) >= 1 && shown(f0) < shown(f1), `${f0} -> ${f1}`);
  assert.ok(shown(f1) < shown(f2) && shown(f2) <= 40, `${f1} -> ${f2}`);
  assert.match(f2, /▓/); // bilah progres terisi
});

test('anim menulis: edit_file = mengedit, total dari new_string; kosong aman', () => {
  assert.strictEqual(writeLineTotal('edit_file', { new_string: 'a\nb\nc' }), 3);
  assert.strictEqual(writeLineTotal('write_file', { content: '' }), 0);
  assert.strictEqual(writeLineTotal('bash', { command: 'ls' }), 0);
  const f = strip(writingFrame('edit_file', { path: 'x.js', old_string: 'a', new_string: 'a\nb' }, 0, 100));
  assert.match(f, /mengedit x\.js/);
  assert.match(f, /\+[12]\/2 baris/);
  const kosong = strip(writingFrame('write_file', { path: 'kosong.txt', content: '' }, 0, 100));
  assert.match(kosong, /menulis kosong\.txt/);
  assert.ok(!kosong.includes('/0 baris'));
});

test('anim menulis: writingShown monoton, tidak pernah melewati total', () => {
  let prev = 0;
  for (const ms of [0, 50, 100, 250, 500, 1000, 3000, 60000]) {
    const s = writingShown(100, ms);
    assert.ok(s >= prev && s <= 100, `ms=${ms} shown=${s}`);
    prev = s;
  }
  assert.strictEqual(writingShown(0, 1000), 0);
});

// ---------- renderer: statis tanpa animasi (pipa/NO_ANIM) ----------
test('anim menulis: renderer non-TTY tidak mengeluarkan frame animasi', () => {
  const chunks = [];
  const out = { isTTY: false, columns: 80, rows: 24, write(s) { chunks.push(String(s)); } };
  const r = new LinearRenderer(out, null, { box: false });
  r.beginResponse();
  r.toolStart('write_file', { path: 'a.js', content: 'satu\ndua' }, {});
  r.toolResult('write_file', 'OK', false, { path: 'a.js', content: 'satu\ndua' }, { oldContent: null });
  r.endResponse();
  const raw = chunks.join('');
  assert.ok(!raw.includes('menulis a.js'), raw); // nol frame animasi di pipa
  assert.ok(!raw.includes('✎') && !raw.includes('✐'), raw);
});

test('anim menulis: KEYA_NO_ANIM=1 mematikan animEnabled', () => {
  const prev = process.env.KEYA_NO_ANIM;
  process.env.KEYA_NO_ANIM = '1';
  try { assert.strictEqual(ui.animEnabled(), false); }
  finally { if (prev == null) delete process.env.KEYA_NO_ANIM; else process.env.KEYA_NO_ANIM = prev; }
});

// ---------- README profesional ----------
const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
const allDocs = [readme,
  fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8'),
  ...fs.readdirSync(path.join(__dirname, '..', 'docs')).filter(f => f.endsWith('.md')).sort()
    .map(f => fs.readFileSync(path.join(__dirname, '..', 'docs', f), 'utf8'))].join('\n');
// Slug anchor gaya GitHub: '&' dibuang, tiap spasi jadi '-' (dobel tetap dobel).
const slug = (h) => h.toLowerCase().replace(/[^\w\s-]/g, '').replace(/ /g, '-');

test('README+docs: semua anchor internal menunjuk heading yang ada', () => {
  // Landing README + docs/*.md + CHANGELOG: anchor seberkas dan
  // lintas berkas (docs/x.md#anchor, ../README.md#anchor) wajib valid.
  const root = path.join(__dirname, '..');
  const files = ['README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md',
    ...fs.readdirSync(path.join(root, 'docs')).filter(f => f.endsWith('.md')).sort().map(f => 'docs/' + f)];
  const headings = {};
  for (const f of files) {
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    headings[f] = new Set([...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map(m => slug(m[1])));
  }
  let checked = 0;
  for (const f of files) {
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const href = m[1];
      if (/^https?:/.test(href)) continue;
      const [target, anchor] = href.split('#');
      const rel = target ? path.posix.normalize(path.posix.join(path.posix.dirname(f), target)) : f;
      if (!rel.endsWith('.md')) continue;
      assert.ok(headings[rel], `${f}: tautan ${href} ke berkas tak dikenal`);
      if (anchor) {
        checked++;
        assert.ok(headings[rel].has(anchor), `${f}: anchor ${href} tidak punya heading`);
      }
    }
  }
  assert.ok(checked >= 8, 'anchor lintas dokumen tercek: ' + checked);
});

test('README: badge shields terbentuk benar, versi tunggal cocok package.json', () => {
  const pkg = require('../package.json');
  const badges = [...readme.matchAll(/img\.shields\.io\/badge\/([^)\s]+)/g)].map(m => m[1]);
  assert.ok(badges.length >= 1 && badges.length <= 3, 'badge kecil maks 3: ' + badges.join(','));
  // Badge versi cukup satu: dinamis dari npm. Badge statis versi
  // dobel dirapikan v0.31.2; versi tertulis dijaga di baris Status.
  assert.ok(readme.includes('img.shields.io/npm/v/agentic-keya'), 'badge versi npm dinamis');
  assert.ok(!badges.some(b => b.includes('versi-')), 'tanpa badge versi statis dobel');
  assert.ok(readme.includes('Versi ' + pkg.version + ','), 'versi Status = package.json');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'LICENSE')), 'LICENSE ada');
  assert.ok(readme.includes('](LICENSE)'));
});

test('README: perintah & slash yang didokumentasikan benar-benar ada', () => {
  const bin = fs.readFileSync(path.join(__dirname, '..', 'lib', 'cli-help.js'), 'utf8');
  // Slash di tabel README harus ada di SLASH_HELP lib/cli-help.js.
  const slashReadme = new Set([...allDocs.matchAll(/^\| `(\/[a-z]+)/gm)].map(m => m[1]));
  assert.ok(slashReadme.size >= 15);
  for (const s of slashReadme) assert.ok(bin.includes(`'${s}`) || bin.includes(`'${s} `), `slash ${s} tidak ada di kode`);
  // Env KEYA_* di README harus dirujuk kode.
  const kode = ['bin/keya.js', ...fs.readdirSync(path.join(__dirname, '..', 'lib')).map(f => 'lib/' + f)]
    .map(f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');
  const envReadme = new Set([...allDocs.matchAll(/`(KEYA_[A-Z_]+)/g)].map(m => m[1]));
  for (const e of envReadme) assert.ok(kode.includes(e), `env ${e} tidak dirujuk kode`);
});

// ---------- PTY asli: ask-mode tugas tulis file, animasi tampil ----------
test('PTY: animasi menulis tampil, cabang final bersih (ask-mode)', { timeout: 30000 }, async (t) => {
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
            content = '\\n'.join('console.log(%d);' % i for i in range(40))
            args = json.dumps({'path': 'tulis.js', 'content': content})
            self.wfile.write(ev({'choices': [{'delta': {'tool_calls': [{'index': 0, 'id': 'c1', 'function': {'name': 'write_file', 'arguments': args}}]}}]}))
        else:
            self.wfile.write(ev({'choices': [{'delta': {'content': 'Beres, file ditulis.'}}]}))
        self.wfile.write(ev({'choices': [], 'usage': {'total_tokens': 5}}))
        self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d/v1' % srv.server_address[1]
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
env = dict(os.environ, HOME=home, KEYA_BASE_URL=base, KEYA_API_KEY='', KEYA_MODEL='mock', TERM='xterm')
env.pop('KEYA_NO_ANIM', None)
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
def drain_until(marker, sec=12.0):
    # Tunggu penanda nyata, bukan tidur tetap: di CI Node 13 startup
    # + giliran bisa lebih lambat dari jendela tetap, dan 'y' yang
    # tiba sebelum prompt izin masuk antrean baris (bukan jawaban
    # izin) sehingga giliran menggantung.
    end = time.time() + sec
    while time.time() < end:
        clean_now = re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', out.decode('utf-8', 'replace'))
        if marker in clean_now: return True
        drain(0.2)
    return False
drain_until('mode ask'); os.write(master, b'buat file tulis.js\\r')
drain_until('izin'); os.write(master, b'y\\r')
drain_until('Beres, file ditulis.')
os.write(master, b'/exit\\r'); drain(1.0)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
clean = re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', out.decode('utf-8', 'replace'))
print(clean)
print('FILE_OK' if os.path.exists(os.path.join(cwd, 'tulis.js')) else 'FILE_MISSING')
`;
  const child = spawn('python3', ['-c', driver], {
    env: { ...process.env, KEYA_REPO: path.join(__dirname, '..') },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); });
  assert.ok(out.includes('menulis tulis.js'), out);          // frame animasi tampil
  assert.ok(/\+[0-9]+\/40 baris/.test(out), out);           // penghitung baris
  assert.ok(out.includes('Tulis file tulis.js ✓'), out);    // cabang final bersih
  assert.ok(out.includes('+40 −0 baris'), out);             // anak ringkasan final
  assert.ok(out.includes('FILE_OK'), out);
});
