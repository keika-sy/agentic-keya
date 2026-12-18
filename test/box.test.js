'use strict';
// Test tampilan kotak per giliran v0.12.0: wrap/border murni, keputusan
// aktif/nonaktif (sempit/KEYA_NO_BOX/pipa), render giliran mock dengan tree
// di dalam kotak keya, kotak izin, separator, format status.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const ui = require('../lib/ui');
const { LinearRenderer } = require('../lib/agent');

const fakeOut = (columns, isTTY = true) => {
  const chunks = [];
  return { isTTY, columns, rows: 24, chunks, write(s) { chunks.push(String(s)); }, text() { return ui.strip(chunks.join('')); } };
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

test('wrap: indent awal dipertahankan di baris lanjutan; baris muat apa adanya', () => {
  assert.deepStrictEqual(ui.wrapStyled('   ╰─ pendek', 40), ['   ╰─ pendek']);
  const lines = ui.wrapStyled('   ╰─ ' + 'isi '.repeat(15).trim(), 24);
  assert.ok(lines.length > 1);
  for (const l of lines) { assert.ok(l.startsWith('   '), l); assert.ok(ui.visLen(l) <= 24); }
});

test('renderBox: label di border atas, semua baris tepat selebar kotak', () => {
  const out = ui.strip(ui.renderBox('You', 'halo\ndunia yang cukup panjang untuk diwrap di kotak ini ya', 40));
  const lines = out.split('\n');
  assert.match(lines[0], /^╭─ You ─+╮$/);
  assert.match(lines[lines.length - 1], /^╰─+╯$/);
  for (const l of lines) assert.strictEqual(ui.visLen(l), 40, l);
  assert.ok(lines[1].startsWith('│ halo'));
});

test('boxEnabled: TTY lebar aktif; sempit/KEYA_NO_BOX/NO_COLOR/dumb/pipa nonaktif', () => {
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

test('separator v0.24.3: pill melengkung terpusat, border utuh, bukan selebar terminal', () => {
  const label = 'selesai · 2.3s · 1 langkah · nouseCM';
  for (const w of [40, 60, 72, 80, 120]) {
    const s = ui.strip(ui.turnSeparator(label, w));
    assert.ok(ui.visLen(s) <= w, `lebar ${w}: ${s}`);
    // Pill utuh: ╭─ teks ─╮, tanpa garis pengapit tambahan.
    assert.match(s.trim(), /^╭─ selesai · 2\.3s · 1 langkah · [^ ]+ ─╮$/, `pill di lebar ${w}: ${s}`);
    assert.strictEqual((s.match(/─/g) || []).length, 2, `hanya border pill di lebar ${w}: ${s}`);
    // Terpusat: pad kiri ≈ sisa kanan.
    const padL = s.length - s.trimStart().length;
    const padR = w - ui.visLen(s);
    assert.ok(Math.abs(padL - padR) <= 1, `terpusat di lebar ${w}: kiri ${padL} kanan ${padR}`);
    if (w >= 60) assert.ok(s.includes(label), `teks utuh di lebar ${w}: ${s}`);
  }
  // Sempit 40: pill menyusut, nama model elipsis, durasi+langkah utuh.
  const s40 = ui.strip(ui.turnSeparator(label, 40));
  assert.ok(s40.includes('selesai · 2.3s · 1 langkah · nous'), s40);
  assert.ok(s40.trim().endsWith('… ─╮'), s40);
  // Model sangat panjang di lebar sempit: model dipotong elipsis,
  // durasi + langkah + border pill utuh.
  const long = ui.strip(ui.turnSeparator('selesai · 12.3s · 7 langkah · model-yang-namanya-sangat-panjang-sekali', 40));
  assert.ok(ui.visLen(long) <= 40, long);
  assert.ok(long.includes('╭─ selesai · 12.3s · 7 langkah · mod'), long);
  assert.ok(long.trimEnd().endsWith('… ─╮'), long);
});

test('kotak izin: label "? keya bertanya" + diff preview + peringatan terpotong', () => {
  const summary = 'edit_file: lib/ui.js\n- baris lama\n+ baris baru\n⚠ 5 baris diff lain tidak ditampilkan — setujui untuk isi lengkap?';
  const out = ui.strip(ui.permissionBox(summary, 60));
  const lines = out.split('\n');
  assert.match(lines[0], /^╭─ \? keya bertanya ─+╮$/);
  assert.ok(out.includes('⚠ izin: edit_file — lib/ui.js'));
  assert.ok(out.includes('- baris lama'));
  assert.ok(out.includes('+ baris baru'));
  assert.ok(out.includes('tidak ditampilkan'));
  for (const l of lines) assert.strictEqual(ui.visLen(l), 60, l);
});

test('markdown tanpa gutter: tidak ada label keya ❯', () => {
  const md = new ui.Markdown({ gutter: false });
  assert.strictEqual(md.push('halo dunia\n'), 'halo dunia\n');
});

async function mockTurn(out, opts) {
  const r = new LinearRenderer(out, null, opts);
  r.setStatus('berpikir');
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
  const iTree = idx(/╰─ ⚙ write_file a\.txt ✓/);
  const iChild = idx(/╰─ \+1 −0 baris/);
  const iText2 = idx(/Beres, file sudah dibuat\./);
  const iBot = idx(/^╰─+╯$/);
  const iSep = idx(/selesai · 3\.6s · 2 langkah · model-x/);
  for (const [name, i] of Object.entries({ iTop, iText1, iTree, iChild, iText2, iBot, iSep })) {
    assert.ok(i >= 0, name + ' tidak ditemukan:\n' + text);
  }
  assert.ok(iTop < iText1 && iText1 < iTree && iTree < iChild && iChild < iText2 && iText2 < iBot && iBot < iSep, text);
  // Tree benar-benar di dalam kotak: barisnya berbordir kiri-kanan.
  assert.ok(lines[iTree].startsWith('│ ╰─'), lines[iTree]);
  assert.ok(lines[iTree].endsWith('│'), lines[iTree]);
  assert.ok(!text.includes('keya ❯'));
  assert.ok(text.includes('╰─ ⚙') && !text.includes('└'), text); // cabang terakhir membulat ╰─ (v0.20.1)
  // Separator selesai pill melengkung (v0.24.3), bukan selebar terminal.
  assert.match(lines[iSep], /^ *╭─ selesai · 3\.6s · 2 langkah · model-x ─╮$/);
  for (const l of lines) assert.ok(ui.visLen(l) <= 60, l);
});

test('giliran gagal: kotak ditutup separator berhenti', async () => {
  const out = fakeOut(60);
  const r = new LinearRenderer(out, null, { env: {} });
  r.setStatus('berpikir');
  r.beginResponse();
  r.text('sebagian\n');
  r.endResponse();
  r.setStatus('idle');
  const text = out.text();
  assert.match(text, /╰─+╯/);
  assert.match(text, /berhenti · [\d.]+s · 1 langkah/);
});

test('terminal sempit <40: fallback label lama, nol kotak giliran, pill tetap', async () => {
  const out = fakeOut(39);
  const r = await mockTurn(out, { env: {} });
  assert.strictEqual(r.box, false);
  const text = out.text();
  assert.ok(text.includes('keya ❯ Siap, aku kerjakan.'));
  assert.ok(!/╭─ (You|keya) |╰─+╯/.test(text), text);
  assert.match(text, /╭─ selesai · 3\.6s · 2 langkah · model-x ─╮/);
});

test('KEYA_NO_BOX=1: tampilan lama, nol kotak giliran, pill pemisah sama', async () => {
  const out = fakeOut(80);
  const r = await mockTurn(out, { env: { KEYA_NO_BOX: '1' } });
  assert.strictEqual(r.box, false);
  const text = out.text();
  assert.ok(text.includes('keya ❯'));
  assert.ok(!/╭─ (You|keya) |╰─+╯/.test(text), text);
  // Pemisah footer tanpa kotak = pill melengkung terpusat (v0.24.3).
  assert.match(text, /^ *╭─ selesai · 3\.6s · 2 langkah · model-x ─╮$/m);
  for (const l of text.split('\n')) {
    assert.ok(!/^─{25,}$/.test(l.trim()), 'garis selebar terminal: ' + l);
  }
});

test('pipa non-TTY: nol kotak giliran, pill glyph tampil tanpa ANSI', async () => {
  const out = fakeOut(80, false);
  const r = await mockTurn(out, { env: {} });
  assert.strictEqual(r.box, false);
  const text = out.text();
  assert.ok(!/╭─ (You|keya) |╰─+╯/.test(text), text);
  assert.match(text, /╭─ selesai · 3\.6s · 2 langkah · model-x ─╮/);
  assert.ok(text.includes('keya ❯ Siap, aku kerjakan.'));
  assert.ok(text.includes('prov · model-x · 42 tokens'));
});

test('status: format keya · model · fase; info sesi/token tetap', () => {
  const lineOut = fakeOut(120);
  const line = new ui.LineStatus(lineOut);
  line.start({ provider: 'prov', model: 'model-x', mode: 'ask', messages: 4, total: 1234 });
  assert.match(line.text(), /^keya · model-x · prov · mode=ask · sesi 4 · total 1\.234 tok$/);
  line.print(); // indent 2 selaras isi kotak (v0.24.2)
  assert.match(lineOut.text(), /^  keya · model-x · prov · mode=ask · sesi 4 · total 1\.234 tok\n$/);
  const bar = new ui.StatusBar(fakeOut(100));
  bar.info = { provider: 'prov', model: 'model-x', mode: 'ask', messages: 4, total: 1234, phase: 'eksekusi 1.2s' };
  const busy = bar._plainLine().text;
  assert.ok(busy.startsWith('keya · model-x'), busy);
  assert.ok(busy.endsWith('eksekusi 1.2s'), busy);
  bar.info.phase = null;
  const idle = bar._plainLine().text;
  assert.ok(idle.includes('prov · mode=ask · sesi 4 pesan · total 1.234 tokens'), idle);
});

test('izin v0.13.1: kotak terbuka + prompt di dalam + ringkasan jawaban, nol baris bocor', async () => {
  const out = fakeOut(70);
  const r = new LinearRenderer(out, null, { env: {} });
  r.setStatus('berpikir');
  r.beginResponse();
  r.text('Siap.\n');
  r.endResponse();
  // Segmen izin persis seperti gate.ask mode kotak nested: kotak terbuka,
  // (prompt rl.question hidup di baris berikutnya di dalam kotak), lalu
  // ringkasan jawaban + border bawah.
  const innerW = 70 - 4;
  r._writeContent(ui.permissionBox('bash: echo halo\n+ baris diff', innerW, { open: true }) + '\n');
  const prompt = ui.strip(ui.permissionPrompt(innerW, true));
  assert.strictEqual(prompt, '│ │ Izinkan? [y] ya · [n] tidak · [a] auto › ');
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
  // Setiap baris di dalam kotak keya berbordir kiri+kanan — tidak ada
  // baris segmen izin/tree yang bocor ke tepi kiri.
  for (const l of lines.slice(iTop + 1, iBot)) {
    assert.ok(l.startsWith('│') && l.endsWith('│'), 'baris bocor: ' + JSON.stringify(l));
    assert.strictEqual(ui.visLen(l), 70, l);
  }
  assert.ok(lines.some(l => l.includes('│ ╭─ ? keya bertanya')), out.text());
  assert.ok(lines.some(l => l.includes('│ │ ✓ diizinkan')), out.text());
  assert.ok(lines.some(l => /│ {6}╰─ halo/.test(l)), out.text()); // anak tree menjorok di bawah nama tool
  assert.ok(!out.text().includes('[y]a/[n]o/[a]uto'), out.text());
});

test('izin v0.13.1: prompt sempit pakai label pendek; ringkasan n/a benar', () => {
  assert.strictEqual(ui.strip(ui.permissionPrompt(44, true)), '│ │ Izinkan? [y]/[n]/[a] › ');
  assert.strictEqual(ui.strip(ui.permissionPrompt(66, false)), '│ Izinkan? [y] ya · [n] tidak · [a] auto › ');
  const n = ui.strip(ui.permissionResultLine('n', 50));
  assert.ok(n.startsWith('│ ✗ ditolak') && n.endsWith('│') && ui.visLen(n) === 50, n);
  const a = ui.strip(ui.permissionResultLine('a', 50));
  assert.ok(a.includes('✓ auto — izin berikutnya otomatis') && ui.visLen(a) === 50, a);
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

// ---------- PTY asli: pill pemisah selesai persis kasus Keika ----------
test('PTY: pill ╭─ selesai · … · nouseCM ─╮ terpusat sesudah giliran', { timeout: 30000 }, async (t) => {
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
env = dict(os.environ, HOME=home, KEYA_BASE_URL=base, KEYA_API_KEY='', KEYA_MODEL='nouseCM', TERM='xterm')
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
  const pill = out.split('\n').map(l => l.replace(/\r$/, '')).find(l => l.includes('╭─ selesai ·'));
  assert.ok(pill, 'pill tidak ditemukan:\n' + out);
  assert.match(pill, /^ *╭─ selesai · [\d.]+s · 1 langkah · nouseCM ─╮$/, pill);
  assert.ok(ui.visLen(pill) <= 72, pill);
  // Terpusat selebar kotak 72: pad kiri ≈ sisa kanan.
  const padL = pill.length - pill.trimStart().length;
  assert.ok(Math.abs(padL - (72 - ui.visLen(pill))) <= 1, pill);
});
