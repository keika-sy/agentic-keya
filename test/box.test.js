'use strict';
// Test tampilan kotak per giliran v0.12.0: wrap/border murni, keputusan
// active/nonactive (sempit/KEYA_NO_BOX/pipa), render giliran mock dengan tree
// di dalam kotak keya, kotak izin, separator, format status.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const ui = require('../lib/ui');
const { LinearRenderer } = require('../lib/agent');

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
  return { isTTY, columns, rows: 24, chunks, write(s) { chunks.push(String(s)); }, text() { return screenText(chunks.join('')); } };
};

test('wrap: teks panjang terwrap sadar kata, tidak melebihi lebar', () => {
  const lines = ui.wrapStyled('satu dua tiga empat lima enam tujuh delapan sembilan sepuluh', 20);
  assert.ok(lines.length > 1);
  for (const l of lines) assert.ok(ui.visLen(l) <= 20, l);
  assert.strictEqual(lines.join(' '), 'satu dua tiga empat lima enam tujuh delapan sembilan sepuluh');
});

test('wrap: kata sangat panjang dipotong paksa', () => {
  const lines = ui.wrapStyled('x'.repeat(55), 20);
  assert.deepStrictEqual(lines.map(l => l.length), [20, 20, 15]);
});

test('wrap: ANSI tidak mengacaukan hitungan lebar', () => {
  const styled = '\x1b[36m' + 'kata '.repeat(12).trim() + '\x1b[0m';
  const lines = ui.wrapStyled(styled, 24);
  for (const l of lines) assert.ok(ui.visLen(l) <= 24, JSON.stringify(l));
  assert.strictEqual(ui.strip(lines.join(' ')).replace(/\s+/g, ' '), 'kata '.repeat(12).trim());
});

test('wrap: indent awal dipertahankan di lines lanjutan; lines muat apa adanya', () => {
  assert.deepStrictEqual(ui.wrapStyled('   ╰─ pendek', 40), ['   ╰─ pendek']);
  const lines = ui.wrapStyled('   ╰─ ' + 'isi '.repeat(15).trim(), 24);
  assert.ok(lines.length > 1);
  for (const l of lines) { assert.ok(l.startsWith('   '), l); assert.ok(ui.visLen(l) <= 24); }
});

test('renderBox: label di border atas, semua lines tepat selebar kotak', () => {
  const out = ui.strip(ui.renderBox('You', 'halo\ndunia yang cukup panjang untuk diwrap di kotak ini ya', 40));
  const lines = out.split('\n');
  assert.match(lines[0], /^╭─ You ─+╮$/);
  assert.match(lines[lines.length - 1], /^╰─+╯$/);
  for (const l of lines) assert.strictEqual(ui.visLen(l), 40, l);
  assert.ok(lines[1].startsWith('│ halo'));
});

test('boxEnabled: TTY lebar active; sempit/KEYA_NO_BOX/NO_COLOR/dumb/pipa nonactive', () => {
  assert.strictEqual(ui.boxEnabled({ isTTY: true, columns: 80 }, {}), true);
  assert.strictEqual(ui.boxEnabled({ isTTY: true, columns: 40 }, {}), true);
  assert.strictEqual(ui.boxEnabled({ isTTY: true, columns: 39 }, {}), false);
  assert.strictEqual(ui.boxEnabled({ isTTY: true, columns: 80 }, { KEYA_NO_BOX: '1' }), false);
  assert.strictEqual(ui.boxEnabled({ isTTY: true, columns: 80 }, { NO_COLOR: '1' }), false);
  assert.strictEqual(ui.boxEnabled({ isTTY: true, columns: 80 }, { TERM: 'dumb' }), false);
  assert.strictEqual(ui.boxEnabled({ isTTY: false, columns: 80 }, {}), false);
  assert.strictEqual(ui.boxWidth({ columns: 200 }), 100);
  assert.strictEqual(ui.boxWidth({ columns: 60 }), 60);
});

test('kotak done v0.24.4: judul+isi+kotak SEMUA terpusat, bentuk persis kasus pengguna', () => {
  const info = { kind: 'done', dur: '1.9', steps: 1, model: 'model-x', provider: 'prov', messages: 2, total: 4179 };
  for (const w of [40, 60, 72, 80, 120]) {
    const lines = ui.strip(ui.turnDoneBox(info, w)).split('\n');
    assert.strictEqual(lines.length, 3, `tiga lines di lebar ${w}`);
    for (const l of lines) assert.ok(ui.visLen(l) <= w, `lebar ${w}: ${l}`);
    // Kotak terpusat: pad kiri vs sisa kanan selisih maks 1, sudut sejajar.
    const padL = lines[0].length - lines[0].trimStart().length;
    const boxW = ui.visLen(lines[0].trim());
    assert.ok(Math.abs(padL - (w - padL - boxW)) <= 1, `kotak terpusat ${w}: ${lines[0]}`);
    for (const l of lines) {
      assert.strictEqual(l.length - l.trimStart().length, padL, `sudut sejajar ${w}: ${l}`);
      assert.strictEqual(ui.visLen(l.trim()), boxW, `lebar fisik persis ${w}: ${l}`);
    }
    // Judul terpusat di border atas: garis kiri/kanan selisih maks 1.
    const top = lines[0].trim().match(/^╭(─+) done · 1,9s · 1 steps (─+)╮$/);
    assert.ok(top, `judul di border atas ${w}: ${lines[0]}`);
    assert.ok(Math.abs(top[1].length - top[2].length) <= 1, `judul terpusat ${w}: ${lines[0]}`);
    // Isi terpusat di dalam kotak: ruang kiri/kanan selisih maks 1.
    const mid = lines[1].trim().match(/^│( +)(.+?)( +)│$/);
    assert.ok(mid, `isi berkotak ${w}: ${lines[1]}`);
    assert.ok(Math.abs(mid[1].length - mid[3].length) <= 1, `isi terpusat ${w}: ${lines[1]}`);
    assert.match(lines[2].trim(), /^╰─+╯$/);
    if (w >= 60) assert.strictEqual(mid[2], 'model-x · prov · session 2 msgs · total 4.179 tokens', lines[1]);
  }
  // Sempit 40: provider hilang, model elipsis, judul + total utuh.
  const s40 = ui.strip(ui.turnDoneBox(info, 40));
  assert.ok(s40.includes('done · 1,9s · 1 steps'), s40);
  assert.ok(s40.includes('model-x · prov'), s40); // sempit: model/provider dipertahankan, total tokens dibuang dulu
  assert.ok(!s40.includes('total'), s40);
  // Model sangat panjang: elipsis, judul + total tetap utuh.
  const long = ui.strip(ui.turnDoneBox({ ...info, dur: '12.3', steps: 7, model: 'model-yang-namanya-sangat-panjang-sekali' }, 40));
  for (const l of long.split('\n')) assert.ok(ui.visLen(l) <= 40, l);
  assert.ok(long.includes('done · 12,3s · 7 steps'), long);
  assert.ok(long.includes('prov'), long); // model/provider sebelum total saat sempit
  assert.ok(long.includes('…'), long);
  // Isi pendek (judul lebih panjang dari isi): isi tetap terpusat ±1.
  const short = ui.strip(ui.turnDoneBox({ kind: 'done', dur: '0.5', steps: 1, model: 'm', provider: 'p', messages: 1, total: 3 }, 72)).split('\n');
  const sm = short[1].trim().match(/^│( +)(.+?)( +)│$/);
  assert.strictEqual(sm[2], 'm · p · session 1 msgs · total 3 tokens', short[1]);
  assert.ok(Math.abs(sm[1].length - sm[3].length) <= 1, short[1]);
});

test('kotak izin: label "? keya asking" + diff preview + peringatan terpotong', () => {
  const summary = 'edit_file: lib/ui.js\n- lines lama\n+ lines baru\n⚠ 5 more diff lines hidden — approve for full content?';
  const out = ui.strip(ui.permissionBox(summary, 60));
  const lines = out.split('\n');
  assert.match(lines[0], /^╭─ \? keya asking ─+╮$/);
  assert.ok(out.includes('⚠ permission: Edit file (edit_file) — lib/ui.js'));
  assert.ok(out.includes('- lines lama'));
  assert.ok(out.includes('+ lines baru'));
  assert.ok(out.includes('more diff lines hidden'));
  for (const l of lines) assert.strictEqual(ui.visLen(l), 60, l);
});

test('markdown tanpa gutter: tidak ada label keya ❯', () => {
  const md = new ui.Markdown({ gutter: false });
  assert.strictEqual(md.push('halo dunia\n'), 'halo dunia\n');
});

async function mockTurn(out, opts) {
  const r = new LinearRenderer(out, null, opts);
  r.setStatus('thinking');
  r.beginResponse();
  r.text('Siap, aku kerjakan.\n');
  r.endResponse();
  r.toolStart('write_file', { path: 'a.txt', content: 'isi' }, {});
  r.toolResult('write_file', 'OK', false, { path: 'a.txt', content: 'isi' }, { oldContent: null });
  r.beginResponse();
  r.text('Beres, file sudah dibuat.\n');
  r.endResponse();
  await r.usage({ total_tokens: 42 }, { provider: 'prov', model: 'model-x' }, { messageCount: 4, sessionTotal: 100, steps: 2, durationMs: 3600 });
  return r;
}

test('giliran kotak: border atas -> teks -> tree di dalam -> teks -> border bawah -> separator', async () => {
  const out = fakeOut(60);
  const r = await mockTurn(out, { env: {} });
  assert.strictEqual(r.box, true);
  const text = out.text();
  const lines = text.split('\n').filter(Boolean);
  const idx = (re) => lines.findIndex(l => re.test(l));
  const iTop = idx(/^╭─ keya ─+╮$/);
  const iText1 = idx(/Siap, aku kerjakan\./);
  const iTree = idx(/╰─ ⚙ writing a\.txt ✓/);
  const iChild = idx(/╰─ \+1 −0 lines/);
  const iText2 = idx(/Beres, file sudah dibuat\./);
  const iBot = idx(/^╰─+╯$/);
  const iSep = idx(/done · 3,6s · 2 steps/);
  for (const [name, i] of Object.entries({ iTop, iText1, iTree, iChild, iText2, iBot, iSep })) {
    assert.ok(i >= 0, name + ' tidak ditemukan:\n' + text);
  }
  assert.ok(iTop < iText1 && iText1 < iTree && iTree < iChild && iChild < iText2 && iText2 < iBot && iBot < iSep, text);
  // Tree benar-benar di dalam kotak: lines-nya berbordir kiri-kanan.
  assert.ok(lines[iTree].startsWith('│ ╰─'), lines[iTree]);
  assert.ok(lines[iTree].endsWith('│'), lines[iTree]);
  assert.ok(!text.includes('keya ❯'));
  assert.ok(text.includes('╰─ ⚙') && !text.includes('└'), text); // cabang terakhir membulat ╰─ (v0.20.1)
  // Kotak done melengkung (v0.24.4): judul terpusat di border atas,
  // isi model · provider · session · total tokens, tanpa lines status lama.
  assert.match(lines[iSep], /^ *╭─+ done · 3,6s · 2 steps ─+╮$/);
  assert.match(lines[iSep + 1], /^ *│ +model-x · prov · session 4 msgs · total 100 tokens +│$/);
  assert.match(lines[iSep + 2], /^ *╰─+╯$/);
  assert.ok(!text.includes('mode ask') && !text.includes('tok\n'), text);
  for (const l of lines) assert.ok(ui.visLen(l) <= 60, l);
});

test('giliran failed: kotak ditutup separator stopped', async () => {
  const out = fakeOut(60);
  const r = new LinearRenderer(out, null, { env: {} });
  r.setStatus('thinking');
  r.beginResponse();
  r.text('sebagian\n');
  r.endResponse();
  r.setStatus('idle');
  const text = out.text();
  assert.match(text, /╰─+╯/);
  assert.match(text, /stopped · [\d,]+s · 1 steps/);
});

test('terminal sempit <40: fallback label lama, nol kotak giliran, kotak done tetap', async () => {
  const out = fakeOut(39);
  const r = await mockTurn(out, { env: {} });
  assert.strictEqual(r.box, false);
  const text = out.text();
  assert.ok(text.includes('keya ❯ Siap, aku kerjakan.'));
  assert.ok(!/╭─ (You|keya) /.test(text), text);
  assert.match(text, /╭─+ done · 3,6s · 2 steps ─+╮/);
  assert.match(text, /│ +model-x · prov · session 4 msgs +│/);
});

test('KEYA_NO_BOX=1: tampilan lama, nol kotak giliran, kotak done sama', async () => {
  const out = fakeOut(80);
  const r = await mockTurn(out, { env: { KEYA_NO_BOX: '1' } });
  assert.strictEqual(r.box, false);
  const text = out.text();
  assert.ok(text.includes('keya ❯'));
  assert.ok(!/╭─ (You|keya) /.test(text), text);
  // Footer tanpa kotak = kotak done melengkung terpusat (v0.24.4).
  assert.match(text, /^ *╭─+ done · 3,6s · 2 steps ─+╮$/m);
  assert.match(text, /^ *│ +model-x · prov · session 4 msgs · total 100 tokens +│$/m);
  for (const l of text.split('\n')) {
    assert.ok(!/^─{25,}$/.test(l.trim()), 'garis selebar terminal: ' + l);
  }
});

test('pipa non-TTY: nol kotak giliran, kotak done glyph tampil tanpa ANSI', async () => {
  const out = fakeOut(80, false);
  const r = await mockTurn(out, { env: {} });
  assert.strictEqual(r.box, false);
  const text = out.text();
  assert.ok(!/╭─ (You|keya) /.test(text), text);
  assert.match(text, /╭─+ done · 3,6s · 2 steps ─+╮/);
  assert.ok(text.includes('keya ❯ Siap, aku kerjakan.'));
  assert.match(text, /│ +model-x · prov · session 4 msgs · total 100 tokens +│/);
  assert.ok(!text.includes('\x1b['), 'pipa nol ANSI');
});

test('status: format keya · model · fase; info session/tokens tetap', () => {
  const lineOut = fakeOut(120);
  const line = new ui.LineStatus(lineOut);
  line.start({ provider: 'prov', model: 'model-x', mode: 'ask', messages: 4, total: 1234 });
  assert.match(line.text(), /^keya · model-x · prov · ○ unknown · mode ask · session 4 msgs · total 1\.234 tokens$/);
  line.print(); // indent 2 selaras isi kotak (v0.24.2)
  assert.match(lineOut.text(), /^  keya · model-x · prov · ○ unknown · mode ask · session 4 msgs · total 1\.234 tokens\n$/);
  const bar = new ui.StatusBar(fakeOut(100));
  bar.info = { provider: 'prov', model: 'model-x', mode: 'ask', messages: 4, total: 1234, phase: 'eksekusi 1.2s' };
  const busy = bar._plainLine().text;
  assert.ok(busy.startsWith('keya · model-x'), busy);
  assert.ok(busy.endsWith('eksekusi 1.2s'), busy);
  bar.info.phase = null;
  const idle = bar._plainLine().text;
  assert.ok(idle.includes('prov · ○ unknown · mode ask · session 4 msgs · total 1.234 tokens'), idle);
});

test('izin v0.13.1: kotak terbuka + prompt di dalam + ringkasan jawaban, nol lines bocor', async () => {
  const out = fakeOut(70);
  const r = new LinearRenderer(out, null, { env: {} });
  r.setStatus('thinking');
  r.beginResponse();
  r.text('Siap.\n');
  r.endResponse();
  // Segmen izin persis seperti gate.ask mode kotak nested: kotak terbuka,
  // (prompt rl.question hidup di lines berikutnya di dalam kotak), lalu
  // ringkasan jawaban + border bawah.
  const innerW = 70 - 4;
  r._writeContent(ui.permissionBox('bash: echo halo\n+ lines diff', innerW, { open: true }) + '\n');
  const prompt = ui.strip(ui.permissionPrompt(innerW, true, { autoCategory: 'bash' }));
  assert.strictEqual(prompt, '│ │ Allow? [y] once · [n] no · [a] auto this session › ');
  r._writeContent(ui.permissionResultLine('y', innerW) + '\n' + ui.boxBottom(innerW, { borderColor: ui.C.yellow }) + '\n');
  r.toolStart('bash', { command: 'echo halo' }, {});
  r.toolResult('bash', 'halo', false, { command: 'echo halo' }, {});
  r.beginResponse();
  r.text('Beres.\n');
  r.endResponse();
  await r.usage({ total_tokens: 10 }, { provider: 'prov', model: 'model-x' }, { messageCount: 4, sessionTotal: 10, steps: 2, durationMs: 1000 });
  const lines = out.text().split('\n').filter(Boolean);
  const iTop = lines.findIndex(l => /^╭─ keya ─+╮$/.test(l));
  const iBot = lines.findIndex(l => /^╰─+╯$/.test(l));
  assert.ok(iTop >= 0 && iBot > iTop, out.text());
  // Setiap lines di dalam kotak keya berbordir kiri+kanan — tidak ada
  // lines segmen izin/tree yang bocor ke tepi kiri.
  for (const l of lines.slice(iTop + 1, iBot)) {
    assert.ok(l.startsWith('│') && l.endsWith('│'), 'lines bocor: ' + JSON.stringify(l));
    assert.strictEqual(ui.visLen(l), 70, l);
  }
  assert.ok(lines.some(l => l.includes('│ ╭─ ? keya asking')), out.text());
  assert.ok(lines.some(l => l.includes('│ │ ✓ allowed')), out.text());
  assert.ok(lines.some(l => /│ {6}╰─ halo/.test(l)), out.text()); // anak tree menjorok di bawah nama tool
  assert.ok(!out.text().includes('[y]a/[n]o/[a]uto'), out.text());
});

test('izin v0.13.1: prompt sempit pakai label pendek; ringkasan n/a benar', () => {
  assert.strictEqual(ui.strip(ui.permissionPrompt(44, true, { autoCategory: 'bash' })), '│ │ Allow? [y]/[n]/[a] › ');
  assert.strictEqual(ui.strip(ui.permissionPrompt(44, true)), '│ │ Allow? [y]/[n] › ');
  assert.strictEqual(ui.strip(ui.permissionPrompt(66, false, { autoCategory: 'bash' })), '│ Allow? [y] once · [n] no · [a] auto this session › ');
  const n = ui.strip(ui.permissionResultLine('n', 50));
  assert.ok(n.startsWith('│ ✗ denied') && n.endsWith('│') && ui.visLen(n) === 50, n);
  const a = ui.strip(ui.permissionResultLine('a', 50, { autoCategory: 'bash' }));
  assert.ok(a.includes('✓ auto bash (full shell)') && ui.visLen(a) === 50, a);
  // Kotak terbuka: tidak ada border bawah, lebar tepat.
  const open = ui.strip(ui.permissionBox('bash: ls', 50, { open: true })).split('\n');
  assert.ok(!open.some(l => l.startsWith('╰')), open.join('\n'));
  for (const l of open) assert.strictEqual(ui.visLen(l), 50, l);
});

test('wrap: token panjang putus sesudah pemisah alami, bukan tengah suku kata', () => {
  const lines = ui.wrapStyled('echo halo-dunia-ini-output-yang-cukup-panjang-untuk-dipotong', 30);
  assert.ok(lines.length > 1);
  for (const l of lines) assert.ok(ui.visLen(l) <= 30, l);
  assert.ok(lines.some(l => l.endsWith('-')), lines.join(' / '));
  assert.strictEqual(lines.join('').replace(/ /g, ''), 'echohalo-dunia-ini-output-yang-cukup-panjang-untuk-dipotong');
});

// ---------- PTY asli: pill pemisah done persis kasus pengguna ----------
test('PTY: kotak done melengkung semua terpusat sesudah giliran (kasus pengguna)', { timeout: 30000 }, async (t) => {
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
        self.wfile.write(ev({'choices': [{'delta': {'content': 'Halo juga.'}}]}))
        self.wfile.write(ev({'choices': [], 'usage': {'total_tokens': 5}}))
        self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d/v1' % srv.server_address[1]
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
env = dict(os.environ, HOME=home, KEYA_BASE_URL=base, KEYA_API_KEY='', KEYA_MODEL='model-x', TERM='xterm')
for k in ('KEYA_NO_ANIM', 'NO_COLOR', 'KEYA_NO_BOX'):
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
drain(1.5); os.write(master, b'halo\\r'); drain(3.5)
os.write(master, b'/exit\\r'); drain(1.0)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
raw = out.decode('utf-8', 'replace')
clean = re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', raw).replace(chr(27) + '7', '').replace(chr(27) + '8', '')
print(clean)
`;
  const child = spawn('python3', ['-c', driver], {
    env: { ...process.env, KEYA_REPO: path.join(__dirname, '..') },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); });
  const lines = out.split('\n').map(l => l.replace(/\r$/, ''));
  const iTop = lines.findIndex(l => /╭─+ done ·/.test(l));
  assert.ok(iTop >= 0, 'kotak done tidak ditemukan:\n' + out);
  const iBot = lines.findIndex((l, i) => i > iTop && /^\s*╰─+╯\s*$/.test(l));
  const top = lines[iTop], mid = lines[iTop + 1], bot = lines[iBot];
  // Judul terpusat di border atas, isi terpusat, kotak terpusat di 72.
  const tm = top.trim().match(/^╭(─+) done · [\d,]+s · 1 steps (─+)╮$/);
  assert.ok(tm, top);
  assert.ok(Math.abs(tm[1].length - tm[2].length) <= 1, 'judul terpusat: ' + top);
  const mm = mid.trim().match(/^│( +)(model-x · \S+ · session 2 msgs · total 5 tokens)( +)│$/);
  assert.ok(mm, mid);
  assert.ok(Math.abs(mm[1].length - mm[3].length) <= 1, 'isi terpusat: ' + mid);
  assert.match(bot.trim(), /^╰─+╯$/, bot);
  const padL = top.length - top.trimStart().length;
  assert.ok(Math.abs(padL - (72 - ui.visLen(top))) <= 1, 'kotak terpusat: ' + top);
  assert.strictEqual(mid.length - mid.trimStart().length, padL, mid);
  assert.strictEqual(bot.length - bot.trimStart().length, padL, bot);
});

// ---------- Header banner kotak melengkung terpusat (v0.24.5) ----------
test('header v0.24.5: kotak melengkung semua terpusat, nol lines dobel/session-0', () => {
  const info = { version: '0.24.6', provider: 'prov', model: 'model-x', mode: 'ask', cwd: require('os').homedir() };
  for (const w of [40, 60, 72, 80, 120]) {
    const text = ui.strip(ui.banner({ ...info, width: w }));
    const lines = text.split('\n').filter(Boolean);
    // Baris versi terpusat sejajar blok logo (v0.24.6).
    assert.strictEqual(lines[0].trim(), 'Agentic Keya v0.24.6', text);
    const vPad = lines[0].length - lines[0].trimStart().length;
    assert.ok(Math.abs(vPad - (w - vPad - ui.visLen(lines[0].trim()))) <= 1, `versi terpusat ${w}: ${lines[0]}`);
    const box = lines.slice(1);
    for (const l of box) assert.ok(ui.visLen(l) <= w, `lebar ${w}: ${l}`);
    const padL = box[0].length - box[0].trimStart().length;
    const boxW = ui.visLen(box[0].trim());
    assert.ok(Math.abs(padL - (w - padL - boxW)) <= 1, `kotak terpusat ${w}: ${box[0]}`);
    for (const l of box) {
      assert.strictEqual(l.length - l.trimStart().length, padL, `sudut sejajar ${w}: ${l}`);
      assert.strictEqual(ui.visLen(l.trim()), boxW, `lebar fisik persis ${w}: ${l}`);
    }
    const top = box[0].trim().match(/^╭(─+) (.+?) (─+)╮$/);
    assert.ok(top, `judul di border atas ${w}: ${box[0]}`);
    assert.ok(Math.abs(top[1].length - top[3].length) <= 1, `judul terpusat ${w}: ${box[0]}`);
    assert.ok(top[2].startsWith('model-x · prov · ○'), `judul model·provider·status ${w}: ${top[2]}`);
    assert.ok(top[2].includes('mode ask'), `judul mode ${w}: ${top[2]}`);
    assert.match(box[box.length - 1].trim(), /^╰─+╯$/);
    // Isi petunjuk utuh (wrap di sempit), terpusat ±1.
    const body = box.slice(1, -1).map(l => l.trim().match(/^│( +)(.+?)( +)│$/));
    for (const m of body) {
      assert.ok(m, `isi berkotak ${w}`);
      assert.ok(Math.abs(m[1].length - m[3].length) <= 1, `isi terpusat ${w}`);
    }
    assert.ok(body.map(m => m[2]).join(' ').includes('ask before anything changes'), text);
    assert.ok(body.map(m => m[2]).join(' ').includes('/help · Alt+Enter new line'), text);
    assert.ok(body.map(m => m[2]).join(' ').includes('Ctrl+C cancel/quit'), text);
    assert.ok(!text.includes('session 0') && !text.includes('total 0 tok'), 'nol session-0: ' + text);
    assert.strictEqual((text.match(/mode ask/g) || []).length, 1, 'mode sekali: ' + text);
  }
  // Cwd panjang: elipsis, judul tetap muat; resumed masuk isi kotak.
  const long = ui.strip(ui.banner({ ...info, cwd: '/home/x/project-yang-sangat-panjang-sekali/sub', resumed: 12, width: 72 }));
  for (const l of long.split('\n')) assert.ok(ui.visLen(l) <= 72, l);
  assert.ok(long.includes('…') && long.includes('session loaded: 12 msgs'), long);
  // Yolo: peringatan tetap mencolok di bawah kotak.
  const yolo = ui.strip(ui.banner({ ...info, mode: 'yolo', width: 72 }));
  assert.ok(yolo.includes('mode yolo') && yolo.includes('⚠ yolo mode (no permission, full shell)'), yolo);
});

test('PTY: startup header kotak terpusat, nol status session-0 (kasus pengguna)', { timeout: 30000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, tempfile, select, re, signal, fcntl, termios, struct
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
os.makedirs(os.path.join(home, '.keya'))
cfg = {'activeProvider': 'prov', 'providers': {'prov': {'baseURL': 'http://127.0.0.1:9/v1', 'apiKey': '', 'model': 'model-x'}}, 'theme': 'default'}
open(os.path.join(home, '.keya', 'config.json'), 'w').write(json.dumps(cfg))
env = dict(os.environ, HOME=home, TERM='xterm', TERMUX_VERSION='0.118.3.64')
for k in ('KEYA_NO_ANIM', 'NO_COLOR', 'KEYA_NO_BOX', 'KEYA_PROVIDER', 'KEYA_MODEL', 'KEYA_BASE_URL'):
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
drain(2.0)
os.write(master, b'/exit\\r'); drain(1.0)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
raw = out.decode('utf-8', 'replace')
clean = re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', raw).replace(chr(27) + '7', '').replace(chr(27) + '8', '')
print(clean)
`;
  const child = spawn('python3', ['-c', driver], {
    env: { ...process.env, KEYA_REPO: path.join(__dirname, '..') },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); });
  const lines = out.split('\n').map(l => l.replace(/\r$/, ''));
  const iTop = lines.findIndex(l => /╭─+ model-x · prov · ○ unknown · mode ask/.test(l));
  assert.ok(iTop >= 0, 'kotak header tidak ditemukan:\n' + out);
  const iBot = lines.findIndex((l, i) => i > iTop && /^\s*╰─+╯\s*$/.test(l));
  const top = lines[iTop], mid = lines[iTop + 1], bot = lines[iBot];
  const tm = top.trim().match(/^╭(─+) (model-x · prov · ○ unknown · mode ask[^─]*) (─+)╮$/);
  assert.ok(tm, top);
  assert.ok(Math.abs(tm[1].length - tm[3].length) <= 1, 'judul terpusat: ' + top);
  const mm = mid.trim().match(/^│( +)(.+?)( +)│$/);
  assert.ok(mm, mid);
  assert.ok(Math.abs(mm[1].length - mm[3].length) <= 1, 'isi terpusat: ' + mid);
  assert.match(bot.trim(), /^╰─+╯$/, bot);
  const padL = top.length - top.trimStart().length;
  assert.ok(Math.abs(padL - (72 - ui.visLen(top))) <= 1, 'kotak terpusat: ' + top);
  assert.ok(!out.includes('session 0') && !out.includes('total 0 tok'), 'nol status session-0:\n' + out);
  // Probe startup ke provider mati (127.0.0.1:9): header ringkas
  // satu lines sesudah banner menyebut titik merah failed (v0.35.0).
  assert.ok(out.includes('model-x · prov · ● failed · mode ask'), 'header ringkas probe:\n' + out);
  // Banner logo + lines versi terpusat (v0.24.6, kasus pengguna): frame
  // animasi terakhir tiap lines logo berindent sama (blok utuh),
  // lines versi terpusat terhadap lebar 72.
  const segs = out.split(/[\r\n]/);
  const logoSegs = ui.LOGO.map(l => segs.filter(s => s.trim() === l).pop());
  for (const [i, s] of logoSegs.entries()) {
    assert.ok(s, `lines logo ${i} tidak ditemukan:\n` + out);
    const pad = s.length - s.trimStart().length;
    assert.ok(Math.abs(pad - (72 - pad - 15)) <= 1, `logo terpusat lines ${i}: "${s}"`);
    assert.strictEqual(pad, logoSegs[0].length - logoSegs[0].trimStart().length, 'indent blok sama');
  }
  const vSeg = segs.find(s => s.trim().startsWith('Agentic Keya v'));
  assert.ok(vSeg, 'lines versi tidak ditemukan:\n' + out);
  const vPad = vSeg.length - vSeg.trimStart().length;
  assert.ok(Math.abs(vPad - (72 - vPad - ui.visLen(vSeg.trim()))) <= 1, `versi terpusat: "${vSeg}"`);
});

// ---------- Banner logo terpusat (v0.24.6) ----------
test('banner logo v0.24.6: blok logo terpusat utuh per lebar', () => {
  for (const w of [40, 60, 72, 80, 120]) {
    const lines = ui.bannerLogo(w).map(l => ui.strip(l));
    assert.strictEqual(lines.length, ui.LOGO.length);
    const pads = lines.map(l => l.length - l.trimStart().length);
    // Blok utuh: indent sama semua lines, logo tidak rusak/dipotong.
    assert.ok(pads.every(p => p === pads[0]), `indent blok sama ${w}: ${JSON.stringify(lines)}`);
    lines.forEach((l, i) => assert.strictEqual(l.trim(), ui.LOGO[i], `logo utuh ${w} lines ${i}`));
    assert.ok(Math.abs(pads[0] - (w - pads[0] - 15)) <= 1, `blok terpusat ${w}: pad=${pads[0]}`);
    for (const l of lines) assert.ok(ui.visLen(l) <= w, `tidak tembus ${w}: ${l}`);
  }
  // Lebih sempit dari logo: indent 0, logo tetap utuh.
  const narrow = ui.bannerLogo(10).map(l => ui.strip(l));
  narrow.forEach((l, i) => assert.strictEqual(l, ui.LOGO[i]));
});
