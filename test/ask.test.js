'use strict';
// Test pertanyaan pilihan ask_user v0.22.0: validasi argumen, radio
// panah+angka, centang spasi (termasuk Enter kosong tidak mengirim dan
// lepas centang), Lainnya isi bebas (tunggal + centang), Esc/Ctrl+C
// cancel jujur, non-TTY tidak menggantung, izin semua mode, dashboard
// waitChoice, dan PTY asli REPL (centang -> radio -> ringkasan tree).
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const ui = require('../lib/ui');
const askLib = require('../lib/ask');
const { PromptSession } = require('../lib/prompt');
const { execTool, TOOL_DEFS } = require('../lib/tools');
const { checkPermission, systemPrompt, toolChild, briefArgs } = require('../lib/agent');
const { Tui } = require('../lib/tui');

function fakeIO(columns = 80) {
  const input = new EventEmitter();
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (v) => { input.isRaw = v; };
  input.resume = () => {};
  input.pause = () => {};
  const chunks = [];
  const output = {
    isTTY: true, columns, rows: 24, chunks,
    write(s) { chunks.push(String(s)); },
    text() { return ui.strip(chunks.join('')); },
  };
  const session = new PromptSession({ input, output });
  const send = (...seqs) => { for (const s of seqs) input.emit('data', Buffer.from(s)); };
  return { input, output, session, send };
}
const DOWN = '\x1b[B', UP = '\x1b[A', ENTER = '\r', ESC = '\x1b', CTRLC = '\x03', SPACE = ' ';
const tick = () => new Promise(r => setTimeout(r, 20));

// ---------- validasi argumen ----------
test('validateAskUser: bentuk sah dinormalisasi (string + objek, default)', () => {
  const spec = askLib.validateAskUser({
    question: '  Usage yang mana? ',
    options: [{ label: 'Cepat', description: 'patch minimal' }, 'Rapi'],
  });
  assert.deepStrictEqual(spec, {
    question: 'Usage yang mana?',
    options: [{ label: 'Cepat', description: 'patch minimal' }, { label: 'Rapi', description: '' }],
    multi: false, allowOther: true,
  });
  const spec2 = askLib.validateAskUser({ question: 'Q', options: ['a', 'b'], multi: true, allow_other: false });
  assert.strictEqual(spec2.multi, true);
  assert.strictEqual(spec2.allowOther, false);
});

test('validateAskUser: kurang/lebih/duplicate/empty/tipe salah denied berisi aturan', () => {
  const bad = [
    [{ options: ['a', 'b'] }, /question/],
    [{ question: '  ', options: ['a', 'b'] }, /question/],
    [{ question: 'Q', options: ['a'] }, /2-8/],
    [{ question: 'Q', options: ['1', '2', '3', '4', '5', '6', '7', '8', '9'] }, /2-8/],
    [{ question: 'Q', options: 'bukan array' }, /2-8/],
    [{ question: 'Q', options: ['a', 'A'] }, /duplicate/],
    [{ question: 'Q', options: ['a', '  '] }, /empty/],
    [{ question: 'Q', options: ['a', { description: 'tanpa label' }] }, /label/],
    [{ question: 'Q', options: ['a', 'b'], multi: 'ya' }, /boolean/],
    [{ question: 'Q', options: ['a', 'b'], allow_other: 1 }, /boolean/],
  ];
  for (const [args, re] of bad) {
    assert.throws(() => askLib.validateAskUser(args), (e) => re.test(e.message) && /ask_user rules/.test(e.message), JSON.stringify(args));
  }
});

test('validateAskUser: kontrol/ANSI dari model disanitize dari teks tampil', () => {
  const spec = askLib.validateAskUser({
    question: 'Select\x1b[31m merah?',
    options: ['A\x07', { label: 'B', description: 'x\x1b[0m y' }],
  });
  assert.ok(!spec.question.includes('\x1b'), spec.question);
  assert.ok(!JSON.stringify(spec.options).includes('\x1b'));
});

// ---------- radio ----------
test('choiceList radio: panah + Enter memilih opsi kedua, ringkasan tampil', async () => {
  const { session, send, output } = fakeIO();
  const spec = askLib.validateAskUser({ question: 'Usage pendekatan yang mana?', options: [{ label: 'Cepat', description: 'patch minimal' }, 'Rapi'] });
  const p = session.choiceList(spec);
  send(DOWN, ENTER);
  assert.deepStrictEqual(await p, { selected: ['Rapi'], other: null });
  const txt = output.text();
  assert.ok(txt.includes('Usage pendekatan yang mana?'), txt);
  assert.ok(txt.includes('(•) 1. Cepat'), txt);
  assert.ok(txt.includes('Other…'), txt);
  assert.ok(txt.includes('↑↓/j/k move') && txt.includes('Enter select') && txt.includes('Ctrl+C cancel'), txt);
  session.clear(); session.close();
});

test('choiceList radio: angka langsung memilih; j/k juga jalan', async () => {
  const { session, send } = fakeIO();
  const spec = askLib.validateAskUser({ question: 'Q?', options: ['Satu', 'Dua', 'Tiga'] });
  const p = session.choiceList(spec);
  send('3');
  assert.deepStrictEqual(await p, { selected: ['Tiga'], other: null });
  const p2 = session.choiceList(spec);
  send('j', ENTER);
  assert.deepStrictEqual(await p2, { selected: ['Dua'], other: null });
  session.close();
});

// ---------- centang ----------
test('choiceList centang: spasi centang dua opsi, Enter kirim keduanya', async () => {
  const { session, send, output } = fakeIO();
  const spec = askLib.validateAskUser({ question: 'Features mana saja?', options: ['Search', 'Skills', 'Highlight'], multi: true });
  const p = session.choiceList(spec);
  send(SPACE, DOWN, DOWN, SPACE, ENTER);
  assert.deepStrictEqual(await p, { selected: ['Search', 'Highlight'], other: null });
  const txt = output.text();
  assert.ok(txt.includes('[✓] 1. Search'), txt);
  assert.ok(txt.includes('↑↓/j/k move') && txt.includes('space check') && txt.includes('Enter') && txt.includes('send') && txt.includes('Esc cancel'), txt);
  session.close();
});

test('choiceList centang: Enter kosong tidak mengirim; lepas centang jalan', async () => {
  const { session, send, output } = fakeIO();
  const spec = askLib.validateAskUser({ question: 'Features mana saja?', options: ['Search', 'Skills'], multi: true });
  let settled = false;
  const p = session.choiceList(spec).then(v => { settled = true; return v; });
  send(ENTER); // kosong -> petunjuk, bukan kirim
  await tick();
  assert.strictEqual(settled, false, 'Enter kosong tidak boleh mengirim');
  assert.ok(output.text().includes('Check at least one option first'), output.text());
  send(SPACE, DOWN, SPACE, UP, SPACE, ENTER); // centang Search+Skills, lepas Search, kirim
  assert.deepStrictEqual(await p, { selected: ['Skills'], other: null });
  session.close();
});

// ---------- Lainnya ----------
test('choiceList Lainnya tunggal: select, ketik bebas, hasil teks user', async () => {
  const { session, send, output } = fakeIO();
  const spec = askLib.validateAskUser({ question: 'Warna apa?', options: ['Merah', 'Biru'] });
  const p = session.choiceList(spec);
  send(DOWN, DOWN, ENTER, 'ungu muda', ENTER);
  assert.deepStrictEqual(await p, { selected: [], other: 'ungu muda' });
  assert.ok(output.text().includes('Other:'), output.text());
  session.close();
});

test('choiceList Lainnya centang: isi bebas + centangan terkirim bersama', async () => {
  const { session, send } = fakeIO();
  const spec = askLib.validateAskUser({ question: 'Features mana saja?', options: ['Search', 'Skills'], multi: true });
  const p = session.choiceList(spec);
  send(SPACE, DOWN, DOWN, ENTER, 'panel kiri-kanan', ENTER, UP, ENTER);
  assert.deepStrictEqual(await p, { selected: ['Search'], other: 'panel kiri-kanan' });
  session.close();
});

test('choiceList Lainnya: Enter kosong denied, Esc kembali ke daftar', async () => {
  const { session, send, output } = fakeIO();
  const spec = askLib.validateAskUser({ question: 'Warna apa?', options: ['Merah', 'Biru'] });
  const p = session.choiceList(spec);
  send(DOWN, DOWN, ENTER, ENTER); // masuk Lainnya, Enter kosong
  await tick();
  assert.ok(output.text().includes('must not be empty'), output.text());
  send(ESC, UP, UP, ENTER); // kembali, select Merah
  assert.deepStrictEqual(await p, { selected: ['Merah'], other: null });
  session.close();
});

test('choiceList allow_other:false: tidak ada lines Lainnya', async () => {
  const { session, send, output } = fakeIO();
  const spec = askLib.validateAskUser({ question: 'Q?', options: ['Ya', 'Tidak'], allow_other: false });
  const p = session.choiceList(spec);
  send(ENTER);
  assert.deepStrictEqual(await p, { selected: ['Ya'], other: null });
  assert.ok(!output.text().includes('Lainnya'), output.text());
  session.close();
});

// ---------- cancel ----------
test('choiceList Esc dan Ctrl+C: cancel jujur, bukan jawaban karangan', async () => {
  const { session, send } = fakeIO();
  const spec = askLib.validateAskUser({ question: 'Q?', options: ['A', 'B'] });
  const p = session.choiceList(spec);
  send(ESC);
  assert.deepStrictEqual(await p, { cancelled: true });
  const p2 = session.choiceList(spec);
  send(CTRLC);
  assert.deepStrictEqual(await p2, { cancelled: true });
  session.close();
});

// ---------- execTool + format hasil ----------
test('execTool ask_user non-TTY: hasil jujur tanpa menggantung', async () => {
  const out = await execTool('ask_user', { question: 'Q?', options: ['A', 'B'] }, { cwd: process.cwd() });
  assert.ok(out.includes('no interactive terminal'), out);
  assert.ok(out.includes('Decide yourself'), out);
  const out2 = await execTool('ask_user', { question: 'Q?', options: ['A', 'B'] }, { cwd: process.cwd(), askUser: async () => null });
  assert.ok(out2.includes('no interactive terminal'), out2);
});

test('execTool ask_user: jawaban tunggal/centang/bebas/cancel terformat untuk model', async () => {
  const cwd = process.cwd();
  const single = await execTool('ask_user', { question: 'Pendekatan?', options: ['Cepat', 'Rapi'] },
    { cwd, askUser: async () => ({ selected: ['Cepat'], other: null }) });
  assert.strictEqual(single, 'User answer to "Pendekatan?": Cepat');
  const multi = await execTool('ask_user', { question: 'Features?', options: ['Search', 'Skills'], multi: true },
    { cwd, askUser: async () => ({ selected: ['Search'], other: 'panel' }) });
  assert.strictEqual(multi, 'User answer to "Features?" (checked, multiple allowed): Search, other: panel');
  const bebas = await execTool('ask_user', { question: 'Warna?', options: ['Merah', 'Biru'] },
    { cwd, askUser: async () => ({ selected: [], other: 'ungu' }) });
  assert.strictEqual(bebas, 'User free answer to "Warna?": ungu');
  const cancel = await execTool('ask_user', { question: 'Q?', options: ['A', 'B'] },
    { cwd, askUser: async () => ({ cancelled: true }) });
  assert.ok(cancel.includes('user cancelled question'), cancel);
  assert.ok(cancel.includes('without inventing a user answer'), cancel);
});

test('execTool ask_user: argumen tidak valid = error berisi aturan', async () => {
  await assert.rejects(
    execTool('ask_user', { question: 'Q?', options: ['satu'] }, { cwd: process.cwd(), askUser: async () => ({}) }),
    /2-8.*ask_user rules/s,
  );
});

test('ask_user terdaftar di TOOL_DEFS dengan skema options array', () => {
  const def = TOOL_DEFS.find(t => t.function.name === 'ask_user');
  assert.ok(def, 'ask_user ada di TOOL_DEFS');
  assert.strictEqual(def.function.parameters.properties.options.type, 'array');
  assert.strictEqual(def.function.parameters.properties.multi.type, 'boolean');
  assert.deepStrictEqual(def.function.parameters.required, ['question', 'options']);
});

test('izin ask_user: selalu boleh di ask/plan/yolo/non-interactive', async () => {
  for (const gate of [
    { mode: 'ask', interactive: true, auto: false, ask: async () => 'n' },
    { mode: 'plan', interactive: true, auto: false },
    { mode: 'yolo', interactive: false, auto: false },
    { mode: 'ask', interactive: false, auto: false },
  ]) {
    assert.strictEqual(await checkPermission(gate, 'ask_user', {}, process.cwd()), true, gate.mode);
  }
});

test('system prompt + tree: instruksi ask_user ada, ringkasan jawaban terbaca', () => {
  const sp = systemPrompt(process.cwd());
  assert.ok(sp.includes('ask_user'), sp);
  assert.ok(sp.includes('keputusan yang memang milik user'), sp);
  assert.strictEqual(briefArgs('ask_user', { question: 'Features mana saja?' }), 'Features mana saja?');
  assert.strictEqual(toolChild('ask_user', {}, 'User answer to "Q?": Cepat', false), 'Cepat');
  assert.strictEqual(
    toolChild('ask_user', {}, 'User answer to "Q?" (checked, multiple allowed): Search, Skills', false),
    'Search, Skills',
  );
  assert.strictEqual(toolChild('ask_user', {}, '[ask_user: user cancelled question "Q?" — x]', false), 'cancelled by user');
});

// ---------- dashboard ----------
test('dashboard waitChoice: centang via tombol, tampil di panel eksekusi, Esc cancel', async () => {
  const tui = new Tui({ version: '0.0.0', cfg: { provider: 'p', model: 'm' }, cwd: process.cwd(), getMode: () => 'ask', onLine: async () => {} });
  tui.draw = () => {}; // tanpa frame asli di test
  const spec = askLib.validateAskUser({ question: 'Features mana saja?', options: ['Search', 'Skills'], multi: true });
  tui.toolStart('ask_user', { question: spec.question, options: ['Search', 'Skills'], multi: true });
  const p = tui.waitChoice(spec, null);
  tui.handleData(Buffer.from(' '));            // centang Search
  const lines = ui.strip(tui.execLines(60).join('\n'));
  assert.ok(lines.includes('Features mana saja?'), lines);
  assert.ok(lines.includes('[✓] 1. Search'), lines);
  assert.ok(lines.includes('space check'), lines);
  tui.handleData(Buffer.from('\x1b[B'));       // turun ke Skills
  tui.handleData(Buffer.from(' '));            // centang Skills
  tui.handleData(Buffer.from('\r'));           // kirim
  assert.deepStrictEqual(await p, { selected: ['Search', 'Skills'], other: null });
  assert.strictEqual(tui.choice, null);
  tui.toolResult('ask_user', 'User answer to "Features mana saja?" (checked, multiple allowed): Search, Skills', false, { question: spec.question });
  // Esc membatalkan pertanyaan berikutnya tanpa membunuh session.
  const spec2 = askLib.validateAskUser({ question: 'Lanjut?', options: ['Ya', 'Tidak'] });
  tui.toolStart('ask_user', { question: 'Lanjut?', options: ['Ya', 'Tidak'] });
  const p2 = tui.waitChoice(spec2, null);
  tui.handleData(Buffer.from('\x1b'));
  assert.deepStrictEqual(await p2, { cancelled: true });
  assert.strictEqual(tui.input, '', 'input chat tidak tersentuh tombol pertanyaan');
});

// ---------- PTY asli: centang -> radio -> ringkasan tree ----------
test('PTY: ask_user centang + radio, jawaban sampai model, ringkasan ? → di tree', { timeout: 40000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, threading, tempfile, select, re, signal, fcntl, termios, struct
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
calls = [0]
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))))
        calls[0] += 1
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream'); self.end_headers()
        def ev(d): return ('data: ' + json.dumps(d) + '\\n\\n').encode()
        if calls[0] == 1:
            args = json.dumps({'question': 'Features mana saja yang ditambahkan?', 'options': [{'label': 'Search internet'}, {'label': 'Skills'}, {'label': 'Syntax highlighting'}], 'multi': True})
            self.wfile.write(ev({'choices': [{'delta': {'tool_calls': [{'index': 0, 'id': 'c1', 'function': {'name': 'ask_user', 'arguments': args}}]}}]}))
        elif calls[0] == 2:
            args = json.dumps({'question': 'Usage pendekatan yang mana?', 'options': ['Cepat', 'Rapi']})
            self.wfile.write(ev({'choices': [{'delta': {'tool_calls': [{'index': 0, 'id': 'c2', 'function': {'name': 'ask_user', 'arguments': args}}]}}]}))
        else:
            tools = [m.get('content', '') for m in body.get('messages', []) if m.get('role') == 'tool']
            self.wfile.write(ev({'choices': [{'delta': {'content': 'MODEL_DAPAT: ' + ' | '.join(tools)}}]}))
        self.wfile.write(ev({'choices': [], 'usage': {'total_tokens': 5}}))
        self.wfile.write(b'data: [DONE]\\n\\n'); self.wfile.flush()
srv = ThreadingHTTPServer(('127.0.0.1', 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d/v1' % srv.server_address[1]
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
env = dict(os.environ, HOME=home, KEYA_BASE_URL=base, KEYA_API_KEY='', KEYA_MODEL='mock', TERM='xterm')
for k in ('KEYA_NO_ANIM', 'NO_COLOR'):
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
drain(1.5); os.write(master, b'tambahkan fitur baru\\r'); drain(2.5)
# centang: Search + Syntax highlighting, Enter kirim
os.write(master, b' '); drain(0.6)
os.write(master, b'\\x1b[B'); drain(0.6)
os.write(master, b'\\x1b[B'); drain(0.6)
os.write(master, b' '); drain(0.6)
os.write(master, b'\\r'); drain(2.5)
# radio: turun ke Rapi, Enter select
os.write(master, b'\\x1b[B'); drain(0.6)
os.write(master, b'\\r'); drain(3.5)
os.write(master, b'/exit\\r'); drain(1.0)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
raw = out.decode('utf-8', 'replace')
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
  // Normalisasi: border kotak + wrap lines tidak boleh memecah asersi teks.
  const flat = out.replace(/[│╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ');
  assert.ok(flat.includes('? keya asking'), out);                       // kotak tanya nested
  assert.ok(flat.includes('[✓] 1. Search internet'), out);                // centangan tampil
  assert.ok(flat.includes('space check'), out);                         // petunjuk tombol
  assert.ok(flat.includes('→ Search internet, Syntax highlighting'), out); // ringkasan tree: jawaban utuh, pertanyaan dipotong elipsis selebar kotak (v0.23.0)
  assert.ok(flat.includes('? Usage pendekatan yang mana? → Rapi'), out);   // radio ringkasan
  assert.ok(flat.includes('MODEL_DAPAT:'), out);
  assert.ok(flat.includes('User answer to "Features mana saja yang ditambahkan?" (checked, multiple allowed): Search internet, Syntax highlighting'), out);
  assert.ok(flat.includes('User answer to "Usage pendekatan yang mana?": Rapi'), out);
});

test('askAnswerText: format baru Inggris + format lama Indonesia sama-sama terbaca', () => {
  assert.strictEqual(askLib.askAnswerText('User answer to "Q?" (checked, multiple allowed): A, B'), 'A, B');
  assert.strictEqual(askLib.askAnswerText('Jawaban user untuk "Q?" (centang, boleh lebih dari satu): A, B'), 'A, B');
  assert.strictEqual(askLib.askAnswerText('User free answer to "Q?": bebas'), 'bebas');
  assert.strictEqual(askLib.askAnswerText('Jawaban bebas user untuk "Q?": bebas'), 'bebas');
  assert.strictEqual(askLib.askAnswerText('[ask_user: user cancelled question "Q?" — no answer.]'), 'cancelled by user');
  assert.strictEqual(askLib.askAnswerText('[ask_user: user membatalkan pertanyaan "Q?" — tanpa jawaban.]'), 'cancelled by user');
});
