'use strict';
// Test audit fase 3b (temuan 12-14): menu raw-mode CRLF + bracketed paste
// bocor, paste tanpa penanda akhir menelan Ctrl+C di transformer REPL,
// config bukan-objek ditimpa + field tak dikenal hilang saat save.
// HOME temp diset SEBELUM require lib/config (path dibaca saat load).
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-3b-'));
process.env.HOME = tmpHome;

const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { execFileSync } = require('child_process');
const ui = require('../lib/ui');
const { PromptSession, CancelError } = require('../lib/prompt');
const { InputTransformer, NL, PASTE_MAX_CHARS } = require('../lib/multiline');
const cfgLib = require('../lib/config');

const PS = '\x1b[200~', PE = '\x1b[201~';
const DOWN = '\x1b[B', ENTER = '\r', ESC = '\x1b', CTRLC = '\x03';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function fakeIO(opts = {}) {
  const input = new EventEmitter();
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (v) => { input.isRaw = v; };
  input.resume = () => {};
  input.pause = () => {};
  const chunks = [];
  const output = {
    isTTY: true, columns: 80, rows: 24, chunks,
    write(s) { chunks.push(String(s)); },
    text() { return ui.strip(chunks.join('')); },
  };
  const session = new PromptSession({ input, output, ...opts });
  const send = (...seqs) => { for (const s of seqs) input.emit('data', Buffer.from(s)); };
  return { input, output, session, send };
}

// ---------- 12: CRLF = satu Enter di menu ----------
test('12: CRLF satu Enter — selectList tidak answering dua kali', async () => {
  const { session, send } = fakeIO();
  const p = session.selectList({ title: 'Selectan', items: ['a', 'b', 'c'] });
  send('\r\n'); // pasangan CRLF terminal: SATU Enter
  assert.strictEqual(await p, 'a');
  const p2 = session.selectList({ title: 'Selectan', items: ['a', 'b', 'c'] });
  send(DOWN, '\r\n');
  assert.strictEqual(await p2, 'b', 'LF sisa CRLF tidak memilih a duluan');
  session.close();
});

test('12: "a\\r\\nb" — b masuk field berikut, bukan Enter kedua', async () => {
  const { session, send } = fakeIO();
  const p = session.textInput({ label: 'Satu' });
  send('a\r\n');
  assert.strictEqual(await p, 'a');
  const p2 = session.textInput({ label: 'Dua' });
  send('b\r\n');
  assert.strictEqual(await p2, 'b', 'field kedua tidak terkirim kosong oleh LF');
  // CRLF terpotong antar chunk juga satu Enter.
  const p3 = session.textInput({ label: 'Tiga' });
  send('c\r');
  assert.strictEqual(await p3, 'c');
  const p4 = session.textInput({ label: 'Empat' });
  send('\n', 'd\r\n');
  assert.strictEqual(await p4, 'd');
  session.close();
});

test('paste tanpa penanda di field: newline tidak submit, satu lines utuh', async () => {
  const { session, send } = fakeIO();
  let done = false;
  const p = session.textInput({ label: 'Satu' }).then(v => { done = true; return v; });
  send('satu\rdua\rtiga');
  await sleep(30);
  assert.strictEqual(done, false, 'tempelan tidak submit sendiri');
  await sleep(200); // jendela burst lewat
  send('\r');
  assert.strictEqual(await p, 'satu dua tiga');
  session.close();
});

// ---------- 12: bracketed paste di menu/wizard dibuang utuh ----------
test('12: paste berisi "y\\n" tidak memilih menu', async () => {
  const { session, send } = fakeIO();
  const p = session.selectList({ title: 'Yakin?', items: ['ya', 'tidak'], initial: 1 });
  send(PS + 'y\n' + PE);
  const hasil = await Promise.race([p.then(v => 'select:' + v), sleep(40).then(() => 'masih waiting')]);
  assert.strictEqual(hasil, 'masih waiting', 'isi paste tidak answering menu');
  send(ENTER);
  assert.strictEqual(await p, 'tidak');
  session.close();
});

test('12: paste sesudah field sensitif (apiKey) tidak bocor ke field berikut', async () => {
  const { session, send, output } = fakeIO();
  const p = session.textInput({ label: 'apiKey', mask: true });
  send(PS + 'rahasia-paste\nmodel-bocor\n' + PE); // tempelan multi-lines dibuang utuh
  send('kunci-asli', ENTER);
  assert.strictEqual(await p, 'kunci-asli');
  const p2 = session.textInput({ label: 'Model' });
  send('model-asli', ENTER);
  assert.strictEqual(await p2, 'model-asli', 'sisa paste tidak answering field model');
  assert.ok(!output.text().includes('rahasia-paste'), 'isi paste tidak tampil');
  assert.ok(!output.text().includes('model-bocor'), 'lines kedua paste tidak tampil');
  session.close();
});

test('12: penanda paste terpotong antar chunk tetap dibuang utuh', async () => {
  const { session, send } = fakeIO();
  const p = session.selectList({ title: 'Selectan', items: ['a', 'b'], initial: 1 });
  send('\x1b[20', '0~y\n', '\x1b[20', '1~');
  const hasil = await Promise.race([p.then(v => 'select:' + v), sleep(40).then(() => 'masih waiting')]);
  assert.strictEqual(hasil, 'masih waiting');
  send(ENTER);
  assert.strictEqual(await p, 'b');
  session.close();
});

test('12: ANSI di dalam paste menu tidak membatalkan', async () => {
  const { session, send } = fakeIO();
  const p = session.selectList({ title: 'Selectan', items: ['a', 'b'] });
  send(PS + '\x1b[31mmerah\x1b[0m\n' + PE, ENTER);
  assert.strictEqual(await p, 'a');
  session.close();
});

test('12: paste tanpa penanda akhir — Ctrl+C dan Esc jadi jalan quit', async () => {
  const a = fakeIO();
  const p = a.session.selectList({ title: 'Selectan', items: ['a', 'b'] });
  a.send(PS + 'y\ntanpa akhir', CTRLC);
  await assert.rejects(p, (e) => e instanceof CancelError && e.ctrlC === true);
  a.session.close();

  const b = fakeIO();
  const p2 = b.session.selectList({ title: 'Selectan', items: ['a', 'b'] });
  b.send(PS + 'y\ntanpa akhir', ESC + 'x'); // Esc lepas di dalam paste
  await assert.rejects(p2, (e) => e instanceof CancelError && e.ctrlC === false);
  b.session.close();
});

test('12: paste tanpa penanda akhir tidak menggantung — batas ukuran + durasi', async () => {
  const a = fakeIO({ pasteMaxChars: 4 });
  const p = a.session.selectList({ title: 'Selectan', items: ['a', 'b'] });
  a.send(PS + 'abcd'); // tepat di batas, masih mode paste
  a.send(ENTER); // melewati batas: mode paste ditutup, Enter bekerja lagi
  assert.strictEqual(await p, 'a');
  a.session.close();

  const b = fakeIO({ pasteTimeoutMs: 40 });
  const p2 = b.session.selectList({ title: 'Selectan', items: ['a', 'b'] });
  b.send(PS + 'y\ntanpa akhir');
  await sleep(90); // batas durasi lewat: mode paste ditutup sendiri
  b.send(ENTER);
  assert.strictEqual(await p2, 'a', 'Enter sesudah timeout tidak tertelan paste');
  b.session.close();
});

// ---------- 13: transformer paste tanpa penanda akhir ----------
test('13: paste tak tertutup + Ctrl+C — quit paste, sinyal diteruskan', () => {
  const tr = new InputTransformer();
  assert.strictEqual(tr.feed(PS + 'halo\nlines kedua'), '');
  assert.strictEqual(tr.feed(CTRLC), CTRLC, 'Ctrl+C diteruskan ke readline (SIGINT)');
  assert.strictEqual(tr.inPaste, false);
  assert.strictEqual(tr.feed('x\r'), 'x\r', 'input berikutnya normal, tidak tertelan');
});

test('13: paste tak tertutup + Esc — quit paste, Esc diteruskan', async () => {
  const tr = new InputTransformer();
  tr.feed(PS + 'halo');
  assert.strictEqual(tr.feed(ESC + 'z'), ESC + 'z');
  assert.strictEqual(tr.inPaste, false);
  assert.strictEqual(tr.feed('lagi\r'), 'lagi\r');

  // Esc sendirian di ekor chunk: sesudah jeda singkat tetap jalan quit.
  const flushed = [];
  const tr2 = new InputTransformer({ onFlush: (s) => flushed.push(s) });
  assert.strictEqual(tr2.feed(PS + 'halo' + ESC), '');
  await sleep(70);
  assert.deepStrictEqual(flushed, [ESC]);
  assert.strictEqual(tr2.inPaste, false);
  assert.strictEqual(tr2.feed('x\r'), 'x\r');
});

test('13: paste raksasa terpotong jujur, memori terbatas', () => {
  assert.strictEqual(PASTE_MAX_CHARS, 1024 * 1024, 'batas bawaan 1MB');
  const tr = new InputTransformer({ pasteMaxChars: 10 });
  const out = tr.feed(PS + '1234567890' + 'ABCDEF' + PE);
  const isi = tr.restore(out);
  assert.ok(isi.startsWith('1234567890'), isi);
  assert.ok(isi.includes('[paste truncated: 6 chars dropped, limit 10]'), isi);
  assert.ok(!isi.includes('ABCDEF'), 'kelebihan benar-benar dibuang');
  // Overflow lintas chunk dihitung juga.
  const tr2 = new InputTransformer({ pasteMaxChars: 5 });
  tr2.feed(PS + 'abcde');
  const out2 = tr2.feed('fgh' + PE);
  assert.ok(tr2.restore(out2).includes('3 chars dropped'), tr2.restore(out2));
});

test('13: paste tak tertutup melewati batas durasi ditutup dengan penanda', async () => {
  const flushed = [];
  const tr = new InputTransformer({ pasteTimeoutMs: 40, onFlush: (s) => flushed.push(s) });
  assert.strictEqual(tr.feed(PS + 'halo\nlines kedua'), '');
  await sleep(90);
  assert.strictEqual(tr.inPaste, false);
  assert.strictEqual(flushed.length, 1);
  assert.strictEqual(
    tr.restore(flushed[0]),
    'halo\nlines kedua\n[paste not closed: cut after timeout]');
  assert.strictEqual(tr.feed('x\r'), 'x\r', 'input berikutnya tidak tertelan');
});

test('13: paste normal tertutup tetap utuh (regresi) + ANSI tidak mengeluarkan', () => {
  const tr = new InputTransformer();
  const out = tr.feed(PS + 'satu\ndua\ttiga' + PE);
  assert.strictEqual(out, 'satu' + NL + 'dua' + '\u2409' + 'tiga');
  assert.strictEqual(tr.restore(out), 'satu\ndua\ttiga');
  const tr2 = new InputTransformer();
  const out2 = tr2.feed(PS + '\x1b[31mmerah\x1b[0m\nkedua' + PE);
  assert.strictEqual(tr2.restore(out2), 'merah\nkedua');
});

test('13: Ctrl+C di paste saat menu lain active tetap quit dari mode paste', () => {
  const tr = new InputTransformer();
  tr.enabled = false;
  assert.strictEqual(tr.feed(PS + 'tempelan'), '');
  assert.strictEqual(tr.feed(CTRLC), '', 'menu lain yang menangani Ctrl+C');
  assert.strictEqual(tr.inPaste, false, 'state paste tidak menggantung ke REPL');
  tr.enabled = true;
  assert.strictEqual(tr.feed('lagi\r'), 'lagi\r');
});

// ---------- 14: config bukan-objek + field tak dikenal ----------
const cfgPath = path.join(tmpHome, '.keya', 'config.json');
function writeCfg(txt) {
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, txt);
}
const readCfg = () => fs.readFileSync(cfgPath, 'utf8');

test('14: config "halo" — baca error, save model menolak, file utuh', () => {
  writeCfg('"halo"');
  assert.throws(() => cfgLib.loadStore(false), /must be a JSON object, not string/);
  const r = cfgLib.persistProviderModel('default', 'model-baru');
  assert.strictEqual(r.saved, false);
  assert.match(r.error, /must be a JSON object, not string/);
  assert.throws(
    () => cfgLib.saveStore({ activeProvider: 'x', providers: { x: { model: 'm' } }, theme: 'default' }),
    cfgLib.ConfigError);
  assert.strictEqual(readCfg(), '"halo"', 'file tidak ditimpa save apa pun');
});

test('14: config "halo" — loadConfig stopped dengan msgs jelas (child)', () => {
  writeCfg('"halo"');
  let status = 0, stderr = '';
  try {
    execFileSync(process.execPath, ['-e',
      `require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'config.js'))}).loadConfig();`],
      { env: { ...process.env, HOME: tmpHome }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) { status = e.status; stderr = e.stderr || ''; }
  assert.strictEqual(status, 1);
  assert.match(stderr, /Broken config at ~\/.keya\/config\.json: config content must be a JSON object, not string/);
  assert.strictEqual(readCfg(), '"halo"');
});

test('14: array/angka/null/providers rusak — semua error jujur, file utuh', () => {
  const kasus = [
    ['[1,2]', /must be a JSON object, not array/],
    ['42', /must be a JSON object, not number/],
    ['null', /must be a JSON object, not null/],
    ['true', /must be a JSON object, not boolean/],
    ['{"providers":"bukan-objek"}', /field "providers" must be an object, not string/],
    ['{"providers":[1]}', /field "providers" must be an object, not array/],
    ['{"providers":{"a":"bukan-objek"}}', /provider "a" must be an object, not string/],
    ['{"providers":{"a":null}}', /provider "a" must be an object, not null/],
  ];
  for (const [txt, pola] of kasus) {
    writeCfg(txt);
    assert.throws(() => cfgLib.loadStore(false), pola, txt);
    const r = cfgLib.persistActiveProvider('a');
    assert.strictEqual(r.saved, false, txt);
    assert.match(r.error, pola, txt);
    assert.strictEqual(readCfg(), txt, 'file utuh: ' + txt);
  }
});

test('14: field masa depan dipertahankan saat save tema + model', () => {
  writeCfg(JSON.stringify({
    activeProvider: 'a',
    providers: { a: { baseURL: 'https://api.example.com/v1', apiKey: 'k', model: 'm1' } },
    theme: 'default',
    fieldMasaDepan: { x: 1 },
  }));
  const store = cfgLib.loadStore();
  store.theme = 'matrix';
  cfgLib.saveStore(store);
  let disk = JSON.parse(readCfg());
  assert.strictEqual(disk.theme, 'matrix');
  assert.deepStrictEqual(disk.fieldMasaDepan, { x: 1 }, 'field tak dikenal tidak hilang');
  const r = cfgLib.persistProviderModel('a', 'm2');
  assert.strictEqual(r.saved, true, r.error);
  disk = JSON.parse(readCfg());
  assert.strictEqual(disk.providers.a.model, 'm2');
  assert.strictEqual(disk.theme, 'matrix');
  assert.deepStrictEqual(disk.fieldMasaDepan, { x: 1 });
});

test('14: merge dari file terkini — perubahan proses lain tidak tertimpa', () => {
  writeCfg(JSON.stringify({
    activeProvider: 'a',
    providers: {
      a: { baseURL: 'https://api.example.com/v1', apiKey: 'k', model: 'm1' },
      b: { baseURL: 'https://api.example.net/v1', apiKey: '', model: 'mb1' },
    },
    theme: 'default',
  }));
  const store = cfgLib.loadStore(); // salinan lama di memori
  // Proses lain mengubah tema, model provider b, dan menambah field baru.
  const diskLain = JSON.parse(readCfg());
  diskLain.theme = 'sunset';
  diskLain.providers.b.model = 'mb2';
  diskLain.fieldBaru = true;
  writeCfg(JSON.stringify(diskLain));
  store.providers.a.model = 'm-baru'; // hanya ini yang diubah pemanggil
  cfgLib.saveStore(store);
  const disk = JSON.parse(readCfg());
  assert.strictEqual(disk.providers.a.model, 'm-baru');
  assert.strictEqual(disk.providers.b.model, 'mb2', 'model provider lain dari file terkini');
  assert.strictEqual(disk.theme, 'sunset', 'tema proses lain tidak tertimpa salinan lama');
  assert.strictEqual(disk.fieldBaru, true);
});

test('14: config hanya tema + field masa depan tetap dihormati', () => {
  writeCfg(JSON.stringify({ theme: 'mono', fieldMasaDepan: [1, 2] }));
  const store = cfgLib.loadStore();
  assert.strictEqual(store.theme, 'mono');
  assert.strictEqual(store.activeProvider, 'default');
  store.theme = 'matrix';
  cfgLib.saveStore(store);
  const disk = JSON.parse(readCfg());
  assert.strictEqual(disk.theme, 'matrix');
  assert.deepStrictEqual(disk.fieldMasaDepan, [1, 2]);
});

test('14: migrasi flat lama mempertahankan field masa depan + backup', () => {
  writeCfg(JSON.stringify({
    baseURL: 'https://api.example.com/v1', apiKey: 'k', model: 'm1', fieldMasaDepan: 'tetap',
  }));
  const store = cfgLib.loadStore();
  assert.strictEqual(store.providers.default.model, 'm1');
  const disk = JSON.parse(readCfg());
  assert.strictEqual(disk.fieldMasaDepan, 'tetap');
  assert.strictEqual(disk.providers.default.baseURL, 'https://api.example.com/v1');
  assert.ok(fs.existsSync(cfgPath + '.bak'), 'backup config lama tetap dibuat');
});
