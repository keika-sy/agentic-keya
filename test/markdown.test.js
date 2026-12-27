'use strict';
// Test v0.16.0 — render markdown penuh (lib/markdown.js): elemen inline/
// blok, tabel muat vs sempit, streaming chunk terpotong, integrasi kotak
// mode simpel + panel chat dashboard, pipa mentah, toggle KEYA_MARKDOWN.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-'));
process.env.HOME = tmpHome;
process.env.TERM = 'xterm';
delete process.env.KEYA_MARKDOWN;

const test = require('node:test');
const assert = require('node:assert');
const ui = require('../lib/ui');
const { MarkdownStream, RawStream, renderMarkdown, renderInline } = require('../lib/markdown');
const { LinearRenderer } = require('../lib/agent');
const { Tui } = require('../lib/tui');
const cfgLib = require('../lib/config');

const plain = (lines) => lines.map(l => ui.strip(l));
const md = (text, width = 56) => plain(renderMarkdown(text, { width, color: true }));
const fakeOut = (columns, isTTY = true) => {
  const chunks = [];
  return { isTTY, columns, rows: 24, chunks, write(s) { chunks.push(String(s)); }, text() { return ui.strip(chunks.join('')); }, raw() { return chunks.join(''); } };
};

test('inline: bold/italic/keduanya/coret/kode/tautan, penanda hilang, ANSI ada', () => {
  const s = renderInline('**tebal** *miring* ***dua*** ~~coret~~ `kode_x` [situs](https://example.com)', { color: true });
  assert.strictEqual(ui.strip(s), 'tebal miring dua coret kode_x situs (https://example.com)');
  assert.ok(s.includes('\x1b[1m'), 'bold ANSI');
  assert.ok(s.includes('\x1b[3m'), 'italic ANSI');
  assert.ok(s.includes('\x1b[9m'), 'strike ANSI');
  assert.ok(!s.includes('**') && !s.includes('`') && !s.includes('~~'));
  // Tautan teks == URL: URL tidak diulang.
  assert.strictEqual(ui.strip(renderInline('[https://a.b](https://a.b)', { color: true })), 'https://a.b');
  assert.strictEqual(ui.strip(renderInline('<https://a.b/c>', { color: true })), 'https://a.b/c');
});

test('inline: bersarang, escape, snake_case + matematika tidak termakan, tak berpasangan apa adanya', () => {
  assert.strictEqual(ui.strip(renderInline('**tebal *miring* dan `kode`**', { color: true })), 'tebal miring dan kode');
  assert.strictEqual(ui.strip(renderInline('\\*bukan italic\\* \\\\ tetap', { color: true })), '*bukan italic* \\ tetap');
  assert.strictEqual(ui.strip(renderInline('bot_profile_menu dan _miring_ dan __tebal__', { color: true })), 'bot_profile_menu dan miring dan tebal');
  assert.strictEqual(ui.strip(renderInline('2 * 3 * 4 = 24', { color: true })), '2 * 3 * 4 = 24');
  assert.strictEqual(ui.strip(renderInline('**tidak ditutup dan `kode tanpa tutup', { color: true })), '**tidak ditutup dan `kode tanpa tutup');
  // Warna bersarang tidak bocor: reset terakhir menutup semuanya.
  const nested = renderInline('**a `b` c** sesudah', { color: true });
  assert.ok(nested.endsWith(' sesudah'), nested);
  assert.ok((nested.match(/\x1b\[0m/g) || []).length >= 2);
});

test('blok: heading, hr, kutipan bersarang, daftar bersarang/checkbox/nomor/lanjutan', () => {
  const lines = md([
    '# Judul', '### Sub **penting**', '###### Kecil',
    '---',
    '> kutipan satu', '>> kutipan dalam',
    '- item **satu**', '- [x] beres', '- [ ] belum', '  - anak item',
    '  lanjutan anak yang cukup panjang untuk diwrap ke baris berikut',
    '1. pertama', '2. kedua',
  ].join('\n'), 44);
  assert.strictEqual(lines[0], 'Judul');
  assert.strictEqual(lines[1], 'Sub penting');
  assert.strictEqual(lines[2], 'Kecil');
  assert.strictEqual(lines[3], '─'.repeat(44));
  assert.strictEqual(lines[4], '│ kutipan satu');
  assert.strictEqual(lines[5], '│ │ kutipan dalam');
  assert.strictEqual(lines[6], '• item satu');
  assert.strictEqual(lines[7], '☑ beres');
  assert.strictEqual(lines[8], '☐ belum');
  assert.strictEqual(lines[9], '  • anak item');
  assert.ok(lines[10].startsWith('    lanjutan anak'), lines[10]);
  assert.ok(lines.some(l => l.startsWith('1. pertama')));
  assert.ok(lines.some(l => l.startsWith('2. kedua')));
  for (const l of lines) assert.ok(ui.visLen(l) <= 44, l);
});

test('blok kode: pagar berlabel, highlight, tak tertutup tetap rapi, baris panjang diwrap keras', () => {
  const lines = renderMarkdown('```js\nconst x = 42; // jawaban\n```\nsesudah', { width: 40, color: true });
  const p = plain(lines);
  assert.match(p[0], /^┌─ js ─+┐$/);
  assert.strictEqual(ui.visLen(p[0]), 39);
  assert.match(p[1], /^│ const x = 42; \/\/ jawaban\s+│$/);
  assert.strictEqual(ui.visLen(p[1]), 39);
  assert.ok(lines[1].includes('\x1b['), 'highlight ANSI di isi kode');
  assert.match(p[2], /^└─+┘$/);
  assert.strictEqual(ui.visLen(p[2]), 39);
  assert.strictEqual(p[3], 'sesudah');
  // Tanpa pagar penutup (stream berhenti): pagar bawah tetap lahir.
  const open = md('```py\nprint("halo")', 40);
  assert.match(open[0], /^┌─ py ─+┐$/);
  assert.match(open[1], /^│ print\("halo"\)\s+│$/);
  assert.match(open[2], /^└─+┘$/);
  // Baris kode sangat panjang: wrap keras, spasi internal utuh, lebar aman.
  const long = md('```\n' + 'kata    '.repeat(12).trim() + '\n```', 32);
  for (const l of long) assert.strictEqual(ui.visLen(l), 31, l);
  assert.ok(long[1].includes('kata    kata'), long[1]);
  assert.ok(long[2].startsWith('│   '), long[2]); // hanging indent lanjutan
});

test('blok kode v0.24.1: fence inset 1 kolom, sudut kanan sejajar di semua lebar/mode', () => {
  const source = [
    '```bash',
    'python3 viewsource.py https://example.com/path/yang/sangat/panjang --header "Authorization: Bearer token" -o site.html',
    '```',
    '```code',
    'const token = "abcdefghijklmnopqrstuvwxyz0123456789";',
    '```',
  ].join('\n');
  for (const outer of [40, 60, 72, 80, 100]) {
    const inner = outer - 4;
    const rendered = renderMarkdown(source, { width: inner, color: true });
    assert.ok(rendered.length > 6, 'bash panjang harus wrap di lebar ' + outer);
    for (const line of rendered) {
      assert.strictEqual(ui.visLen(line), inner - 1, `fence width outer=${outer}: ${ui.strip(line)}`);
      assert.ok(/[┐│┘]$/.test(ui.strip(line)), ui.strip(line));
    }
    assert.match(ui.strip(rendered[0]), /^┌─ bash ─+┐$/);
    assert.ok(rendered.some(l => /^┌─ code ─+┐$/.test(ui.strip(l))), rendered.map(ui.strip).join('\n'));
    // Di dalam kotak luar (mode simpel + /resume): border fence kanan
    // berhenti 2 spasi sebelum border luar, tidak menyentuh/mepet.
    const boxed = rendered.flatMap(l => ui.boxContentLines(l, outer)).map(l => ui.strip(l));
    for (const line of boxed) {
      assert.strictEqual(ui.visLen(line), outer, line);
      assert.match(line, /[┐│┘]  │$/, line);
    }
    // Lanjutan wrap menjorok 2 kolom dari awal isi kode.
    const bashLines = boxed.slice(1, boxed.findIndex(l => l.includes('└')));
    assert.ok(bashLines.length > 1 && bashLines[1].startsWith('│ │   '), bashLines.join('\n'));
  }

  // Tanpa kotak: gutter label + fence tetap menyisakan margin kanan.
  const noBox = new MarkdownStream({ width: 72 - ui.LABEL_W, gutter: true, color: false });
  const noBoxLines = (noBox.push(source + '\n') + noBox.flush()).split('\n').filter(Boolean);
  for (const line of noBoxLines) {
    assert.ok(ui.visLen(line) <= 71, line);
    assert.ok(/[┐│┘]$/.test(line), line);
  }

  // Dashboard panel chat: prefix keya + fence inset dari tepi panel.
  const tui = new Tui({ version: '0', cfg: { provider: 'p', model: 'm', markdown: true }, cwd: '/tmp', getMode: () => 'ask', onLine: async () => {} });
  tui.stopped = true;
  tui.text(source + '\n');
  tui.endResponse();
  const dash = plain(tui.chatLines(72)).filter(l => /[┌│└]/.test(l));
  assert.ok(dash.length > 6, dash.join('\n'));
  for (const line of dash) {
    assert.ok(ui.visLen(line) <= 71, line);
    assert.ok(/[┐│┘]$/.test(line), line);
  }

  // Renderer lama (markdown off) memakai geometri fence yang sama.
  const legacy = new ui.Markdown({ gutter: false, width: 56 });
  const legacyLines = ui.strip(legacy.push(source + '\n') + legacy.flush()).split('\n').filter(Boolean);
  assert.ok(legacyLines.length > 6, legacyLines.join('\n'));
  for (const line of legacyLines) {
    assert.strictEqual(ui.visLen(line), 55, line);
    assert.ok(/[┐│┘]$/.test(line), line);
  }
});

test('tabel: sejajar + align kanan/tengah, header tebal, sel kode berisi pipa', () => {
  const lines = renderMarkdown([
    '| Nama | Nilai | Tengah |',
    '|:-----|------:|:------:|',
    '| alpha | 1 | x |',
    '| `a|b` | 200 | yy |',
  ].join('\n'), { width: 56, color: true });
  const p = plain(lines);
  assert.strictEqual(p.length, 4);
  assert.ok(lines[0].includes('\x1b[1m'), 'header tebal');
  assert.match(p[1], /^─+┼─+┼─+$/);
  assert.ok(p[2].includes('alpha') && /│\s+1 │/.test(p[2]), p[2]);
  assert.ok(p[3].includes('a|b') && p[3].includes('200'), p[3]);
  const widths = p.map(l => ui.visLen(l));
  assert.ok(widths.every(w => w === widths[0]), JSON.stringify(p));
});

test('tabel sempit: sel terpotong jadi tumpuk utuh (48), terlalu banyak kolom jadi tumpuk', () => {
  const shrink = md([
    '| Kolom pertama panjang | Kolom kedua panjang |',
    '|---|---|',
    '| isi yang sangat panjang sekali | isi lain yang juga panjang |',
  ].join('\n'), 40);
  for (const l of shrink) assert.ok(ui.visLen(l) <= 40, l);
  // Temuan 48: di 40 kolom isi tidak lagi dipotong elipsis —
  // mode tumpuk membungkus utuh.
  assert.ok(shrink.join(' ').replace(/\s+/g, ' ').includes('isi yang sangat panjang sekali'), shrink.join('\n'));
  assert.ok(!shrink.some(l => l.includes('…')), shrink.join('\n'));
  const stacked = md([
    '| A | B | C | D | E | F |',
    '|---|---|---|---|---|---|',
    '| 1 | 2 | 3 | 4 | 5 | 6 |',
  ].join('\n'), 28);
  assert.ok(stacked.some(l => l === 'A: 1'), stacked.join('\n'));
  assert.ok(stacked.some(l => l === 'F: 6'), stacked.join('\n'));
  for (const l of stacked) assert.ok(ui.visLen(l) <= 28, l);
});

test('streaming: chunk terpotong di penanda/pagar/tabel = hasil sama dengan utuh', () => {
  const text = [
    '# Judul **x**', '', 'Para **tebal** dan `kode`.', '',
    '```js', 'const a = 1;', '```', '',
    '| A | B |', '|---|---|', '| 1 | 2 |', '',
    '- item satu', '- item dua',
  ].join('\n') + '\n';
  const whole = new MarkdownStream({ width: 48, color: true });
  const expected = whole.push(text) + whole.flush();
  for (const size of [1, 3, 7]) {
    const s = new MarkdownStream({ width: 48, color: true });
    let out = '';
    for (let i = 0; i < text.length; i += size) out += s.push(text.slice(i, i + size));
    out += s.flush();
    assert.strictEqual(out, expected, 'chunk ' + size);
  }
  // Kandidat tabel yang ternyata bukan tabel: baris pipa jadi paragraf.
  const notTable = md('pilihan a | b saja\nbaris berikut', 48);
  assert.deepStrictEqual(notTable, ['pilihan a | b saja', 'baris berikut']);
});

test('HTML mentah tampil sebagai teks; blank beruntun diciutkan', () => {
  const lines = md('teks <b>tebal html</b> biasa\n\n\n\n<div>blok</div>', 48);
  assert.deepStrictEqual(lines, ['teks <b>tebal html</b> biasa', '', '<div>blok</div>']);
});

test('integrasi kotak: jawaban markdown kaya, nol penanda mentah, lebar + ANSI seimbang', async () => {
  const out = fakeOut(64);
  const r = new LinearRenderer(out, null, { env: {} });
  r.setStatus('berpikir');
  r.beginResponse();
  r.text('# Hasil Audit\n\nDitemukan **3 masalah** di `bottme.py`:\n\n- item *satu*\n- [ ] tindak lanjut\n\n| File | Baris |\n|---|---:|\n| bottme.py | 3475 |\n\n```py\nprint("cek")\n```\n');
  r.endResponse();
  await r.usage({ total_tokens: 9 }, { provider: 'prov', model: 'model-x' }, { messageCount: 2, sessionTotal: 9, steps: 1, durationMs: 1000 });
  const text = out.text();
  assert.ok(text.includes('Hasil Audit'), text);
  assert.ok(text.includes('Ditemukan 3 masalah di bottme.py:'), text);
  assert.ok(text.includes('• item satu'), text);
  assert.ok(text.includes('☐ tindak lanjut'), text);
  assert.ok(text.includes('┼'), text);
  assert.ok(text.includes('┌─ py'), text);
  assert.ok(!text.includes('**') && !text.includes('# Hasil') && !text.includes('```'), text);
  for (const l of text.split('\n').filter(Boolean)) assert.ok(ui.visLen(l) <= 64, l);
  // ANSI seimbang per baris: kode terakhir tiap baris adalah reset.
  for (const l of out.raw().split('\n')) {
    const codes = l.match(/\x1b\[[0-9;]*m/g) || [];
    if (codes.length) assert.strictEqual(codes[codes.length - 1], '\x1b[0m', JSON.stringify(l));
  }
});

test('dashboard: panel chat merender markdown assistant, user tetap polos, cache jalan', () => {
  const tui = new Tui({ version: '0', cfg: { provider: 'p', model: 'm', markdown: true }, cwd: '/tmp', getMode: () => 'ask', onLine: async () => {} });
  tui.stopped = true; // jangan gambar frame ke stdout test; chatLines tetap jalan
  tui.addChat('user', '**bukan bold**');
  tui.text('# Judul\n\n- **item** satu\n');
  tui.endResponse();
  const lines = plain(tui.chatLines(50));
  assert.ok(lines.some(l => l.includes('You: **bukan bold**')), lines.join('\n'));
  assert.ok(lines.some(l => l.includes('keya: Judul')), lines.join('\n'));
  assert.ok(lines.some(l => l.includes('• item satu')), lines.join('\n'));
  assert.ok(!lines.some(l => l.includes('# Judul') || l.includes('**item**')), lines.join('\n'));
  // Cache: panggil lagi lebar sama -> baris sama; markdown off -> mentah.
  assert.deepStrictEqual(plain(tui.chatLines(50)), lines);
  tui.cfg.markdown = false;
  const raw = plain(tui.chatLines(50));
  assert.ok(raw.some(l => l.includes('# Judul')), raw.join('\n'));
});

test('pipa: markdown mentah apa adanya + gutter; toggle off = highlight ringan lama', async () => {
  const out = fakeOut(80, false);
  const r = new LinearRenderer(out, null, { env: {} });
  r.beginResponse();
  r.text('# Judul\n\n**tebal** dan `kode`\n');
  r.endResponse();
  const text = out.text();
  assert.ok(text.includes('keya ❯ # Judul'), text);
  assert.ok(text.includes('**tebal** dan `kode`'), text);
  // RawStream langsung: chunk terpotong tetap utuh.
  const raw = new RawStream({ gutter: false });
  assert.strictEqual(raw.push('# Ju') + raw.push('dul\n**x**') + raw.flush(), '# Judul\n**x**');
  // Markdown off di TTY: perilaku lama (heading # hilang, backtick tampil).
  const out2 = fakeOut(64);
  const r2 = new LinearRenderer(out2, null, { env: {}, markdown: false });
  r2.beginResponse();
  r2.text('# Judul\n\n**tebal** `kode`\n');
  r2.endResponse();
  const text2 = out2.text();
  assert.ok(text2.includes('Judul') && !text2.includes('# Judul'), text2);
  assert.ok(text2.includes('`kode`'), text2);
});

test('config: markdown default ON, env KEYA_MARKDOWN, store roundtrip', () => {
  assert.strictEqual(cfgLib.loadConfig().markdown, true);
  process.env.KEYA_MARKDOWN = '0';
  assert.strictEqual(cfgLib.loadConfig().markdown, false);
  process.env.KEYA_MARKDOWN = '1';
  assert.strictEqual(cfgLib.loadConfig().markdown, true);
  delete process.env.KEYA_MARKDOWN;
  const store = cfgLib.loadStore();
  store.markdown = false;
  cfgLib.saveStore(store);
  assert.strictEqual(cfgLib.loadStore().markdown, false);
  assert.strictEqual(cfgLib.loadConfig().markdown, false);
  const store2 = cfgLib.loadStore();
  store2.markdown = true;
  cfgLib.saveStore(store2);
  assert.strictEqual(cfgLib.loadConfig().markdown, true);
});

// ---------- PTY asli: satu giliran ask-mode jawaban markdown ----------
test('PTY: jawaban markdown ter-render di kotak (ask-mode, mock provider)', { timeout: 30000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, threading, tempfile, select, re, signal, fcntl, termios, struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length', 0)))
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        def ev(t): return ('data: ' + json.dumps({'choices': [{'delta': {'content': t}}]}) + '\\n\\n').encode()
        for chunk in ['# Hasil **Audit**\\n\\n', '- item *satu*\\n- [ ] lanjut\\n\\n', '| File | Baris |\\n|---|---:|\\n| bottme.py | 3475 |\\n\\n', '\`\`\`py\\nprint("cek")\\n\`\`\`\\n\\n', '\`\`\`bash\\npython3 viewsource.py https://example.com/path/yang/sangat/panjang --header "Authorization: Bearer token" -o site.html\\n\`\`\`\\n']:
            self.wfile.write(ev(chunk)); self.wfile.flush(); time.sleep(0.15)
        self.wfile.write(('data: ' + json.dumps({'choices': [], 'usage': {'total_tokens': 5}}) + '\\n\\n').encode())
        self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d/v1' % srv.server_address[1]
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
env = dict(os.environ, HOME=home, KEYA_BASE_URL=base, KEYA_API_KEY='', KEYA_MODEL='mock', KEYA_NO_ANIM='1', TERM='xterm')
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
drain(1.5); os.write(master, b'audit dong\\r'); drain(4.0)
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
  assert.ok(out.includes('Hasil Audit'), out);
  assert.ok(out.includes('• item satu'), out);
  assert.ok(out.includes('☐ lanjut'), out);
  assert.ok(out.includes('┼') && out.includes('3475'), out);
  assert.ok(out.includes('┌─ py'), out);
  const bashTop = out.split('\n').find(l => l.includes('┌─ bash'));
  const bashBottom = out.split('\n').filter(l => l.includes('└')).pop();
  assert.match(bashTop || '', /┌─ bash ─+┐  │$/, out);
  assert.match(bashBottom || '', /└─+┘  │$/, out);
  assert.ok(out.split('\n').some(l => /│ │   .*│  │$/.test(l)), out); // wrap bash hanging indent
  assert.ok(!out.includes('**Audit**') && !out.includes('# Hasil') && !out.includes('```'), out);
});

// ---------- PTY dashboard: panel chat merender markdown ----------
test('PTY dashboard: jawaban markdown ter-render di panel chat', { timeout: 30000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, threading, tempfile, select, re, signal, fcntl, termios, struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length', 0)))
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        def ev(t): return ('data: ' + json.dumps({'choices': [{'delta': {'content': t}}]}) + '\\n\\n').encode()
        self.wfile.write(ev('# Judul Dash\\n\\n- **item** dash\\n\\n| A | B |\\n|---|---|\\n| 1 | 2 |\\n')); self.wfile.flush()
        self.wfile.write(('data: ' + json.dumps({'choices': [], 'usage': {'total_tokens': 5}}) + '\\n\\n').encode())
        self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d/v1' % srv.server_address[1]
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
env = dict(os.environ, HOME=home, KEYA_BASE_URL=base, KEYA_API_KEY='', KEYA_MODEL='mock', KEYA_NO_ANIM='1', TERM='xterm')
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 100, 0, 0))
pid = os.fork()
if pid == 0:
    os.setsid(); os.chdir(cwd)
    os.dup2(slave, 0); os.dup2(slave, 1); os.dup2(slave, 2)
    os.close(master); os.close(slave)
    os.execvpe('node', ['node', os.path.join(os.environ['KEYA_REPO'], 'bin', 'keya.js'), '--dashboard'], env)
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
drain(1.5); os.write(master, b'halo dash\\r'); drain(3.5)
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
  assert.ok(out.includes('CHAT'), out.slice(-2000));
  assert.ok(out.includes('Judul Dash'), out.slice(-2000));
  assert.ok(out.includes('• item dash'), out.slice(-2000));
  assert.ok(!out.includes('**item**') && !out.includes('# Judul'), out.slice(-2000));
});
