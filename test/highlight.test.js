'use strict';
// Test v0.20.0 — syntax highlighting penuh (lib/highlight.js): tokenizer
// per bahasa, state lintas baris, palet tema, diff simbol berwarna, toggle
// KEYA_SYNTAX//syntax, performa, PTY jawaban blok python+js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-'));
process.env.HOME = tmpHome;
process.env.TERM = 'xterm';
delete process.env.KEYA_SYNTAX;
delete process.env.NO_COLOR;

const test = require('node:test');
const assert = require('node:assert');
const ui = require('../lib/ui');
const hl = require('../lib/highlight');
const { renderMarkdown, MarkdownStream } = require('../lib/markdown');
const cfgLib = require('../lib/config');

const strip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');
const clsOf = (line, lang, text) => {
  const tok = hl.tokenizeLine(line, lang).find(t => t.text === text);
  return tok && tok.cls;
};

test('alias fence + ekstensi file terpetakan; asing = null/polos', () => {
  assert.strictEqual(hl.normalizeLang('js'), 'javascript');
  assert.strictEqual(hl.normalizeLang('TSX'), 'typescript');
  assert.strictEqual(hl.normalizeLang('py'), 'python');
  assert.strictEqual(hl.normalizeLang('sh'), 'bash');
  assert.strictEqual(hl.normalizeLang('yml'), 'yaml');
  assert.strictEqual(hl.normalizeLang('rs'), 'rust');
  assert.strictEqual(hl.normalizeLang('brainfuck'), null);
  assert.strictEqual(hl.langFromPath('src/app.py'), 'python');
  assert.strictEqual(hl.langFromPath('a/b/main.go'), 'go');
  assert.strictEqual(hl.langFromPath('README.md'), 'markdown');
  assert.strictEqual(hl.langFromPath('tanpa-ekstensi'), null);
  assert.strictEqual(hl.highlightLine('const x = 1;', 'asing'), 'const x = 1;');
  assert.strictEqual(hl.highlightLine('const x = 1;', ''), 'const x = 1;');
});

test('token per bahasa: keyword/string/angka/komentar/fungsi/tipe benar', () => {
  // JavaScript
  assert.strictEqual(clsOf('const x = "halo"; // cat', 'js', 'const'), 'keyword');
  assert.strictEqual(clsOf('const x = "halo"; // cat', 'js', '"halo"'), 'string');
  assert.strictEqual(clsOf('const x = "halo"; // cat', 'js', '// cat'), 'comment');
  assert.strictEqual(clsOf('function hitung(a) { return a * 42; }', 'js', 'hitung'), 'function');
  assert.strictEqual(clsOf('function hitung(a) { return a * 42; }', 'js', '42'), 'number');
  assert.strictEqual(clsOf('const r = /a+b/gi;', 'js', '/a+b/gi'), 'regex');
  assert.strictEqual(clsOf('const y = a / b / c;', 'js', '/'), 'operator');
  assert.strictEqual(clsOf('obj.metode().properti', 'js', 'metode'), 'function');
  assert.strictEqual(clsOf('obj.metode().properti', 'js', 'properti'), 'property');
  assert.strictEqual(clsOf('new Promise((res) => res(1))', 'js', 'Promise'), 'builtin');
  // Python
  assert.strictEqual(clsOf('def halo(nama):', 'py', 'def'), 'keyword');
  assert.strictEqual(clsOf('def halo(nama):', 'py', 'halo'), 'function');
  assert.strictEqual(clsOf('    return len(x)  # hitung', 'py', 'len'), 'builtin');
  assert.strictEqual(clsOf('    return len(x)  # hitung', 'py', '# hitung'), 'comment');
  assert.strictEqual(clsOf('@app.route("/")', 'py', '@app.route'), 'decorator');
  assert.strictEqual(clsOf('class Kotak(Benda):', 'py', 'Kotak'), 'type');
  // Bash
  assert.strictEqual(clsOf('export PATH=$HOME/bin', 'sh', 'export'), 'builtin');
  assert.strictEqual(clsOf('export PATH=$HOME/bin', 'sh', '$HOME'), 'variable');
  assert.strictEqual(clsOf('if [ -f "$1" ]; then echo ada; fi', 'sh', 'if'), 'keyword');
  assert.strictEqual(clsOf('grep -rn pola src/', 'sh', '-rn'), 'property');
  // JSON / YAML / TOML
  assert.strictEqual(clsOf('{"nama": "keya", "n": 42}', 'json', '"nama"'), 'key');
  assert.strictEqual(clsOf('{"nama": "keya", "n": 42}', 'json', '"keya"'), 'string');
  assert.strictEqual(clsOf('port: 8080 # http', 'yaml', 'port'), 'key');
  assert.strictEqual(clsOf('port: 8080 # http', 'yaml', '8080'), 'number');
  assert.strictEqual(clsOf('[server]', 'toml', '[server]'), 'selector');
  assert.strictEqual(clsOf('host = "localhost"', 'toml', 'host'), 'key');
  // HTML / CSS
  assert.strictEqual(clsOf('<div class="kotak">x</div>', 'html', '<div'), 'tag');
  assert.strictEqual(clsOf('<div class="kotak">x</div>', 'html', 'class'), 'property');
  assert.strictEqual(clsOf('.kotak { color: red; }', 'css', '.kotak'), 'selector');
  assert.strictEqual(clsOf('.kotak { color: #f80; }', 'css', '#f80'), 'number');
  // Go / Rust / PHP / SQL / C++ / Java / Kotlin
  assert.strictEqual(clsOf('func main() { fmt.Println("x") }', 'go', 'Println'), 'function');
  assert.strictEqual(clsOf('fn main() { println!("x"); }', 'rs', 'println'), 'decorator');
  assert.strictEqual(clsOf('let v: Vec<i32> = vec![];', 'rs', 'Vec'), 'type');
  assert.strictEqual(clsOf('<?php $x = count($a); ?>', 'php', '$x'), 'variable');
  assert.strictEqual(clsOf('SELECT COUNT(*) FROM t WHERE n > 1', 'sql', 'SELECT'), 'keyword');
  assert.strictEqual(clsOf('SELECT COUNT(*) FROM t WHERE n > 1', 'sql', 'COUNT'), 'builtin');
  assert.strictEqual(clsOf('#include <vector>', 'cpp', '<vector>'), 'string');
  assert.strictEqual(clsOf('public class Halo {}', 'java', 'Halo'), 'type');
  assert.strictEqual(clsOf('fun main() { val s: String = "x" }', 'kt', 'fun'), 'keyword');
  assert.strictEqual(clsOf('# Judul besar', 'md', '#'), 'keyword');
});

test('round-trip: strip ANSI = teks asli persis, semua bahasa', () => {
  const samples = {
    javascript: 'const s = `a ${b + `c`} d`; /* blok */ let r = /x{2,3}/g;',
    typescript: 'interface Kotak<T> { isi: T[]; ambil(): T | null }',
    python: 'def f(x=[1, 2]):\n    return {"a": x[0]}  # ok',
    bash: 'for f in *.js; do echo "$f: $(wc -l < "$f")"; done',
    json: '{"a": [1, 2.5e3, true, null], "b": {"c": "d\\"e"}}',
    html: '<a href="https://example.com/?a=1&b=2">tautan</a><!-- cat -->',
    css: '@media (max-width: 600px) { .a:hover { margin: 0 auto; } }',
    go: 'm := map[string]int{"a": 1}\nfor k, v := range m { _ = k; _ = v }',
    rust: 'impl<T: Clone> Kotak<T> { fn ambil(&self) -> &T { &self.isi } }',
    php: '<?php foreach ($xs as $x) { echo $x->nama ?? "anon"; }',
    sql: "INSERT INTO t (a, b) VALUES ('x''y', 42); -- selesai",
    yaml: 'daftar:\n  - nama: satu\n    nilai: [1, 2]\n  - nama: dua',
    toml: '[paket]\nnama = "keya"\nversi = "0.20.0"\ndeps = []',
    markdown: '## Sub\n\n- **tebal** `kode` [x](https://a.b) ~~coret~~',
    c: 'static int hitung(const char *s) { return (int)strlen(s); }',
    cpp: 'auto v = std::make_unique<Kotak>(42);',
    java: '@Override public String toString() { return "Kotak"; }',
    kotlin: 'data class Kotak(val isi: String) { fun tampil() = println(isi) }',
  };
  for (const [lang, code] of Object.entries(samples)) {
    assert.strictEqual(strip(hl.highlightBlock(code, lang)), code, lang);
    assert.ok(hl.highlightBlock(code, lang).includes('\x1b['), lang + ' berwarna');
  }
});

test('state lintas baris: komentar blok, template, triple-quote, heredoc, script HTML', () => {
  const h1 = hl.createHighlighter('js');
  assert.ok(h1.line('/* mulai').includes(hl.PALETTES.default.comment));
  assert.ok(h1.line('tengah komentar').includes(hl.PALETTES.default.comment));
  assert.ok(h1.line('selesai */ const a = 1;').includes(hl.PALETTES.default.keyword));
  const h2 = hl.createHighlighter('js');
  h2.line('const s = `satu ${x}');
  assert.ok(h2.line('dua ${y} tiga`;').includes(hl.PALETTES.default.string));
  const h3 = hl.createHighlighter('py');
  h3.line('s = """satu');
  assert.ok(h3.line('dua"""').includes(hl.PALETTES.default.string));
  assert.ok(h3.line('print(s)').includes(hl.PALETTES.default.builtin));
  const h4 = hl.createHighlighter('sh');
  h4.line('cat <<EOF');
  assert.ok(h4.line('isi $HOME mentah').includes(hl.PALETTES.default.string));
  h4.line('EOF');
  assert.ok(h4.line('echo sesudah').includes(hl.PALETTES.default.builtin));
  const html = hl.highlightBlock('<script>\nconst a = 1;\n</script>', 'html');
  assert.ok(html.includes(hl.PALETTES.default.keyword), 'JS di dalam <script> ter-highlight');
  // Streaming markdown: blok kode lintas chunk tetap benar.
  const md = new MarkdownStream({ width: 48, color: true });
  const out = md.push('```js\n/* a\nb */\nconst x = 1;\n```\n') + md.flush();
  assert.ok(strip(out).includes('b */'));
  assert.ok(out.includes(hl.PALETTES.default.comment));
});

test('tema: palet beda, mono tanpa warna, toggle + env mematikan', () => {
  const code = 'const x = "s";';
  const d = hl.highlightLine(code, 'js', { theme: 'default' });
  const m = hl.highlightLine(code, 'js', { theme: 'matrix' });
  const s = hl.highlightLine(code, 'js', { theme: 'sunset' });
  assert.notStrictEqual(d, m); assert.notStrictEqual(d, s); assert.notStrictEqual(m, s);
  const mono = hl.highlightLine(code, 'js', { theme: 'mono' });
  assert.ok(!/38;5|3[0-9]m/.test(mono), 'mono tanpa kode warna: ' + JSON.stringify(mono));
  assert.ok(mono.includes('\x1b[1m'), 'mono keyword tebal');
  assert.strictEqual(hl.highlightLine(code, 'js', { enabled: false }), code);
  assert.strictEqual(hl.highlightLine(code, 'js', { color: false }), code);
  process.env.KEYA_SYNTAX = '0';
  assert.strictEqual(hl.highlightLine(code, 'js'), code);
  assert.strictEqual(cfgLib.loadConfig().syntaxHighlight, false);
  process.env.KEYA_SYNTAX = '1';
  assert.strictEqual(cfgLib.loadConfig().syntaxHighlight, true);
  delete process.env.KEYA_SYNTAX;
  assert.strictEqual(cfgLib.loadConfig().syntaxHighlight, true);
  // Baris raksasa polos demi performa.
  const long = 'const x = "' + 'a'.repeat(3000) + '";';
  assert.strictEqual(hl.highlightLine(long, 'js'), long);
});

test('markdown fence python/js ter-highlight di kotak; asing + syntax off polos', () => {
  const lines = renderMarkdown('```python\ndef halo(nama):\n    return f"halo {nama}"\n```', { width: 48, color: true });
  assert.ok(lines[1].includes(hl.PALETTES.default.keyword), lines[1]);
  assert.ok(lines[2].includes(hl.PALETTES.default.string), lines[2]);
  assert.match(strip(lines[1]), /^│ def halo\(nama\):\s+│$/);
  assert.strictEqual(ui.visLen(lines[1]), 47);
  const asing = renderMarkdown('```brainfuck\nconst x = 1;\n```', { width: 48, color: true });
  assert.ok(!asing[1].includes('38;5'), 'bahasa asing polos: ' + JSON.stringify(asing[1]));
  const off = renderMarkdown('```js\nconst x = 1;\n```', { width: 48, color: true, syntax: false });
  assert.ok(!off[1].includes('38;5'), 'syntax off polos');
  // Legacy Markdown (markdown off): fence tetap ter-highlight.
  const legacy = new ui.Markdown({ gutter: false });
  const out = legacy.push('```py\nprint("halo")\n```\n') + legacy.flush();
  assert.ok(strip(out).includes('print("halo")'));
});

test('diff izin: hanya simbol −/+ berwarna tanpa latar, stack + side, mono, syntax off', () => {
  const summary = 'write_file: src/app.py (90 char)\n  import os\n- def halo(nama):\n-     return "halo " + nama\n+ def halo(nama: str) -> str:\n+     return f"halo {nama}!"';
  const stack = ui.permissionBox(summary, 64, { color: true, syntax: true });
  assert.ok(!stack.includes('48;'), 'nol latar baris penuh: ' + JSON.stringify(stack));
  assert.ok(stack.includes('\x1b[1;38;5;203m−\x1b[0m '), 'simbol − merah terang tebal saja');
  assert.ok(stack.includes('\x1b[1;38;5;82m+\x1b[0m '), 'simbol + hijau terang tebal saja');
  assert.ok(stack.includes(hl.PALETTES.default.keyword), 'token keyword tetap ter-highlight');
  assert.ok(stack.includes(hl.PALETTES.default.string), 'token string tetap ter-highlight');
  assert.ok(stack.includes('\x1b[2mimport os\x1b[0m'), 'konteks redup tanpa warna simbol');
  for (const l of stack.split('\n')) assert.strictEqual(ui.visLen(l), 64, JSON.stringify(strip(l)));
  const side = ui.permissionBox(summary, 110, { color: true, syntax: true, termWidth: 120 });
  assert.ok(!side.includes('48;'), 'side nol latar');
  assert.ok(side.includes('\x1b[1;38;5;203m−\x1b[0m ') && side.includes('\x1b[1;38;5;82m+\x1b[0m '));
  assert.ok(side.includes(hl.PALETTES.default.keyword), 'side token tetap ter-highlight');
  for (const l of side.split('\n')) assert.strictEqual(ui.visLen(l), 110, JSON.stringify(strip(l)));
  // Syntax off: kode polos, simbol tetap berwarna, nol latar.
  const off = ui.permissionBox(summary, 64, { color: true, syntax: false });
  assert.ok(!off.includes('48;'), 'syntax off tanpa latar');
  assert.ok(off.includes('\x1b[1;38;5;203m−\x1b[0m def halo(nama):'), 'syntax off: simbol berwarna + kode polos');
  assert.ok(!off.includes(hl.PALETTES.default.keyword), 'syntax off: tidak ada token syntax');
  assert.ok(!off.includes(hl.PALETTES.default.string), 'syntax off: string polos');
  // Warna mati (NO_COLOR/pipa): nol ANSI, teks polos lama.
  const plain = ui.permissionBox(summary, 64, { color: false, syntax: true });
  assert.ok(!plain.includes('\x1b['), 'warna mati nol ANSI');
  assert.ok(strip(plain).includes('- def halo(nama):'), 'polos stack awalan - lama');
  // Mono: tanpa warna/latar, simbol tebal saja.
  const mono = ui.diffStackLines(['- const x = 1;', '+ const x = 2;'], 40, { lang: 'js', color: true, syntax: true, theme: 'mono' });
  assert.ok(!mono.join('').includes('48;') && !mono.join('').includes('38;5'));
  assert.ok(mono[0].includes('\x1b[1m−\x1b[0m '), 'mono simbol − tebal saja');
  assert.ok(mono[1].includes('\x1b[1m+\x1b[0m '), 'mono simbol + tebal saja');
  // Wrap baris diff panjang: lanjutan menjorok sejajar isi kode
  // (hanging indent sesudah simbol), nol latar, lebar tetap rapi.
  const long = ui.diffStackLines(['+     req = urllib.request.Request(url, data=data, headers=headers, method=method)'], 48, { lang: 'py', color: true, syntax: true });
  assert.ok(long.length > 1);
  assert.ok(!long.join('').includes('48;'), 'wrap nol latar/bercak');
  for (const l of long) assert.strictEqual(ui.visLen(l), 48, JSON.stringify(strip(l)));
  assert.match(strip(long[1]), /^ {6}\S/, 'lanjutan sejajar isi kode: ' + JSON.stringify(strip(long[1])));
});

test('performa: blok 500 baris ter-highlight cepat', () => {
  const code = Array.from({ length: 500 }, (_, i) =>
    `function f${i}(x) { const s = "nilai ${i}"; return x + ${i}; } // baris ${i}`).join('\n');
  const t0 = Date.now();
  const out = hl.highlightBlock(code, 'js');
  const ms = Date.now() - t0;
  assert.strictEqual(strip(out), code);
  assert.ok(ms < 1000, `500 baris butuh ${ms}ms`);
});

test('PTY: jawaban blok python + js tampil ter-highlight di kotak', { timeout: 30000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, threading, tempfile, select, re, signal, fcntl, termios, struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length', 0)))
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        def ev(d): return ('data: ' + json.dumps(d) + '\\n\\n').encode()
        content = 'Contoh:\\n\\n\`\`\`python\\ndef halo(nama):\\n    return f"halo {nama}"\\n\`\`\`\\n\\n\`\`\`js\\nconst pesan = halo("keya");\\n\`\`\`\\n'
        self.wfile.write(ev({'choices': [{'delta': {'content': content}}]}))
        self.wfile.write(ev({'choices': [], 'usage': {'total_tokens': 5}}))
        self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d/v1' % srv.server_address[1]
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
env = dict(os.environ, HOME=home, KEYA_BASE_URL=base, KEYA_API_KEY='', KEYA_MODEL='mock', TERM='xterm')
env.pop('KEYA_SYNTAX', None); env.pop('NO_COLOR', None)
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
drain(1.5); os.write(master, b'kasih contoh kode\\r'); drain(3.5)
os.write(master, b'/exit\\r'); drain(1.0)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
raw = out.decode('utf-8', 'replace')
print('RAW_HAS_KEYWORD' if '\\x1b[1;38;5;81mdef' in raw else 'RAW_NO_KEYWORD')
print('RAW_HAS_STRING' if '38;5;114' in raw else 'RAW_NO_STRING')
print(re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', raw))
`;
  const child = spawn('python3', ['-c', driver], {
    env: { ...process.env, KEYA_REPO: path.join(__dirname, '..') },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); });
  assert.ok(out.includes('RAW_HAS_KEYWORD'), out);
  assert.ok(out.includes('RAW_HAS_STRING'), out);
  assert.ok(out.includes('def halo(nama):'), out);
  assert.ok(out.includes('const pesan = halo("keya");'), out);
});
