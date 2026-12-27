'use strict';
// v0.60.0 — picker 1–5: /theme (pratinjau langsung), /skills
// (detail + hapus global), /agents (definisi), /commands (jalankan
// + argumen), /trust (cabut izin). Komponen filter bersama yang
// sama dengan /models + /sessions; pipa tetap daftar teks lama.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-pick15-home-'));
process.env.HOME = tmpHome;
delete process.env.KEYA_TRUST_PROJECT;
delete process.env.KEYA_THEME;

const test = require('node:test');
const assert = require('node:assert');

const ui = require('../lib/ui');
const trustLib = require('../lib/trust');
const { createFilterState, filterKey, filterLines } = require('../lib/prompt');
const {
  chooseThemeInteractive, chooseSkillInteractive, chooseAgentInteractive,
  chooseCommandInteractive, chooseTrustInteractive,
} = require('../lib/cli-picker');
const { processSlash } = require('../lib/cli-slash');
const { Tui } = require('../lib/tui');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
function ctxFor(cwd) {
  return {
    cfg: { theme: 'default', provider: 'satu', model: 'm' },
    gate: { mode: 'ask', interactive: false, ask: null },
    cwd, picker: null, isTTY: false,
    messages: [{ role: 'system', content: 'x' }],
    getMessages() { return this.messages; },
    setMessages(m) { this.messages = m; },
    onTheme: () => {},
  };
}
const itemByLabel = (opts, label) => opts.items.find(i => i.label === label);

test('komponen picker: j/k navigasi filter kosong, ketik filter, onHighlight, hint 40 kolom', () => {
  const seen = [];
  const st = createFilterState({
    title: 'Pilih', allowManual: false, deleteAction: true,
    deleteLabel: 'cabut', enterLabel: 'cabut',
    items: [
      { label: 'alpha', value: 'a' }, { label: 'beta', value: 'b' },
      { label: 'kerja', value: 'k' },
    ],
    onHighlight: (v) => seen.push(v),
  });
  filterKey(st, { type: 'char', ch: 'j' });
  assert.strictEqual(st.idx, 1, 'j turun saat filter kosong');
  filterKey(st, { type: 'char', ch: 'k' });
  assert.strictEqual(st.idx, 0, 'k naik saat filter kosong');
  filterKey(st, { type: 'pagedown' });
  assert.strictEqual(st.idx, 2, 'PgDn melompat halaman');
  filterKey(st, { type: 'pageup' });
  assert.strictEqual(st.idx, 0, 'PgUp kembali');
  // Filter substring tetap jalan sesudah karakter pertama bukan j/k.
  for (const ch of 'erja') filterKey(st, { type: 'char', ch });
  assert.strictEqual(st.filter, 'erja');
  assert.deepStrictEqual(seen.slice(-1), ['k'], 'sorotan mengikuti hasil filter');
  const lines = filterLines(createFilterState({
    title: 'Cabut izin', allowManual: false, deleteAction: true,
    deleteLabel: 'cabut', enterLabel: 'cabut',
    items: [{ label: 'mcp/contoh', value: 1 }],
  }), 40).map(l => ui.strip(l));
  const hint = lines[lines.length - 1];
  assert.match(hint, /Enter cabut · Ctrl\+D cabut · Esc batal/);
  assert.ok(hint.length <= 40, 'hint muat 40 kolom: ' + hint);
  for (const l of lines) assert.ok(ui.visLen(l) <= 40, 'baris muat 40 kolom: ' + l);
});

test('picker tema: pratinjau tanpa simpan, Esc pulihkan persis, Enter menerapkan+menyimpan', async () => {
  const proj = tmp('keya-pick15-proj-');
  const ctx = ctxFor(proj);
  ui.setTheme('default');
  const configFile = path.join(tmpHome, '.keya', 'config.json');
  const before = fs.existsSync(configFile) ? fs.readFileSync(configFile, 'utf8') : null;

  const cancelPick = async (opts) => {
    assert.strictEqual(opts.items[opts.initial].value, 'default', 'sorotan awal = tema aktif');
    assert.strictEqual(opts.items[0].active, true);
    opts.onHighlight('mint');
    assert.strictEqual(ui.getTheme(), 'mint', 'pratinjau langsung saat sorotan bergerak');
    opts.onHighlight('ungu');
    assert.strictEqual(ui.getTheme(), 'ungu');
    return { cancelled: true, summarized: true };
  };
  const batal = await chooseThemeInteractive(ctx, cancelPick);
  assert.match(batal.output, /dibatalkan — tema tetap default/);
  assert.strictEqual(ui.getTheme(), 'default', 'Esc mengembalikan tema semula persis');
  assert.strictEqual(ctx.cfg.theme, 'default', 'cfg tidak berubah saat pratinjau/batal');
  const afterCancel = fs.existsSync(configFile) ? fs.readFileSync(configFile, 'utf8') : null;
  assert.strictEqual(afterCancel, before, 'config tidak ditulis saat batal');

  const enterPick = async (opts) => {
    opts.onHighlight('mint');
    return { value: 'mint', summarized: true };
  };
  const ok = await chooseThemeInteractive(ctx, enterPick);
  assert.match(ok.output, /\[tema: mint\] tersimpan di config/);
  assert.strictEqual(ui.getTheme(), 'mint');
  assert.strictEqual(ctx.cfg.theme, 'mint');
  assert.strictEqual(JSON.parse(fs.readFileSync(configFile, 'utf8')).theme, 'mint');
  ui.setTheme('default');
});

test('picker skills: detail+muat, hapus project ditolak, hapus global konfirmasi+refresh', async () => {
  const proj = tmp('keya-pick15-proj-');
  const globalDir = path.join(tmpHome, '.keya', 'skills', 'alpha');
  write(path.join(globalDir, 'SKILL.md'),
    '---\nname: alpha\ndescription: Skill alpha global\n---\nIsi alpha baris satu.\nBaris dua alpha.\n');
  const projDir = path.join(proj, '.keya', 'skills', 'beta');
  write(path.join(projDir, 'SKILL.md'),
    '---\nname: beta\ndescription: Skill beta project\n---\nIsi beta.\n');
  const ctx = ctxFor(proj);

  // Enter -> detail (pratinjau isi) -> muat.
  let step = 0;
  const loadPick = async (opts) => {
    step++;
    if (step === 1) {
      assert.strictEqual(opts.deleteAction, true);
      assert.ok(itemByLabel(opts, 'alpha') && itemByLabel(opts, 'beta'));
      return { value: itemByLabel(opts, 'alpha').value, summarized: true };
    }
    assert.match(opts.title, /Skill alpha/);
    assert.match(opts.notice, /Skill alpha global/);
    assert.match(opts.notice, /Isi alpha baris satu/);
    return { value: 'load', summarized: true };
  };
  const loaded = await chooseSkillInteractive(ctx, loadPick);
  assert.match(loaded.output, /\[skill alpha dimuat/);
  assert.ok(ctx.messages.some(m => String(m.content).includes('Isi alpha baris satu')),
    'isi skill masuk konteks giliran berikut');

  // Ctrl+D skill project ditolak jelas; Ctrl+D global konfirmasi
  // berbawaan Batal, lalu daftar refresh tanpa alpha.
  step = 0;
  const deletePick = async (opts) => {
    step++;
    if (step === 1) return { value: itemByLabel(opts, 'beta').value, action: 'delete' };
    if (step === 2) {
      assert.match(opts.notice, /berasal dari project.*tidak dihapus dari picker/);
      return { value: itemByLabel(opts, 'alpha').value, action: 'delete' };
    }
    if (step === 3) {
      assert.match(opts.title, /Hapus skill alpha\?/);
      assert.strictEqual(opts.items[opts.initial].label, 'Batal', 'konfirmasi berbawaan Batal');
      assert.match(opts.notice, /hilang permanen/);
      return { value: 'y', summarized: true };
    }
    assert.match(opts.notice, /skill dihapus: alpha/);
    assert.ok(!itemByLabel(opts, 'alpha'), 'daftar refresh sesudah hapus');
    assert.ok(itemByLabel(opts, 'beta'), 'skill project tetap ada');
    return { cancelled: true, summarized: true };
  };
  const out = await chooseSkillInteractive(ctx, deletePick);
  assert.match(out.output, /dibatalkan/);
  assert.ok(!fs.existsSync(globalDir), 'folder skill global terhapus');
  assert.ok(fs.existsSync(projDir), 'skill project tidak disentuh');
});

test('picker agents: Enter definisi ringkas, kembali, Esc batal bersih', async () => {
  const proj = tmp('keya-pick15-proj-');
  write(path.join(tmpHome, '.keya', 'agents', 'peninjau.md'),
    '---\nname: peninjau\ndescription: Meninjau kode dengan teliti\ntools: [read_file, grep]\n---\nKamu peninjau.\nFokus temuan nyata.\n');
  write(path.join(proj, '.keya', 'agents', 'lokal.md'),
    '---\nname: lokal\ndescription: Agent project\n---\nIsi lokal.\n');
  const ctx = ctxFor(proj);
  let step = 0;
  const pick = async (opts) => {
    step++;
    if (step === 1) {
      assert.ok(itemByLabel(opts, 'peninjau') && itemByLabel(opts, 'lokal'));
      return { value: itemByLabel(opts, 'peninjau').value, summarized: true };
    }
    if (step === 2) {
      assert.match(opts.title, /Agent peninjau/);
      assert.match(opts.notice, /Meninjau kode dengan teliti/);
      assert.match(opts.notice, /tools=read_file, grep/);
      assert.match(opts.notice, /Kamu peninjau/);
      return { value: 'back', summarized: true };
    }
    return { cancelled: true, summarized: true };
  };
  const out = await chooseAgentInteractive(ctx, pick);
  assert.match(out.output, /\[picker agents dibatalkan\]/);
  assert.strictEqual(step, 3, 'detail kembali ke daftar, bukan keluar');
});

test('picker commands: argumen ditanya, runSlash sama persis slash ketikan, bentrok ditolak', async () => {
  const proj = tmp('keya-pick15-proj-');
  write(path.join(tmpHome, '.keya', 'commands', 'periksa.md'),
    '---\ndescription: Periksa file\nargument-hint: <file> [fokus]\n---\nPeriksa $1 dengan fokus $ARGUMENTS.\n');
  write(path.join(tmpHome, '.keya', 'commands', 'sapa.md'),
    '---\ndescription: Sapa singkat\n---\nSapa pengguna dengan singkat.\n');
  write(path.join(tmpHome, '.keya', 'commands', 'help.md'),
    '---\ndescription: Bentrok builtin\n---\nTidak boleh jalan.\n');
  const ctx = ctxFor(proj);

  // Command berargumen: askText dipanggil, hasil = slash utuh.
  let asked = null;
  const pickPeriksa = async (opts) => {
    const item = opts.items.find(i => i.label.startsWith('/periksa'));
    assert.ok(item, 'command periksa tampil');
    return { value: item.value, summarized: true };
  };
  const r1 = await chooseCommandInteractive(ctx, pickPeriksa, async (opts) => {
    asked = opts;
    return { value: 'app.js keamanan' };
  });
  assert.match(asked.label, /Argumen \/periksa/);
  assert.match(asked.hint, /<file> \[fokus\]/);
  assert.strictEqual(r1.runSlash, '/periksa app.js keamanan');
  // Sama persis seperti mengetik slash-nya: processSlash mengembang.
  const slash = await processSlash(r1.runSlash, ctxFor(proj));
  assert.match(slash.runPrompt, /Periksa app\.js dengan fokus app\.js keamanan/);

  // Command tanpa placeholder: argumen tidak ditanya.
  const r2 = await chooseCommandInteractive(ctx,
    async (opts) => ({ value: opts.items.find(i => i.label === '/sapa').value, summarized: true }),
    async () => { throw new Error('askText tidak boleh dipanggil'); });
  assert.strictEqual(r2.runSlash, '/sapa');

  // Batal isi argumen: kembali ke daftar, command tidak jalan.
  let step = 0;
  const r3 = await chooseCommandInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) return { value: opts.items.find(i => i.label.startsWith('/periksa')).value, summarized: true };
    assert.match(opts.notice, /dibatalkan — command tidak dijalankan/);
    return { cancelled: true, summarized: true };
  }, async () => ({ cancelled: true }));
  assert.match(r3.output, /dibatalkan/);
  assert.strictEqual(r3.runSlash, undefined);

  // Bentrok builtin: Enter ditolak dengan pesan, tetap di daftar.
  step = 0;
  const r4 = await chooseCommandInteractive(ctx, async (opts) => {
    step++;
    if (step === 1) return { value: opts.items.find(i => i.label === '/help').value, summarized: true };
    assert.match(opts.notice, /bentrok dengan builtin/);
    return { cancelled: true, summarized: true };
  }, async () => ({ value: '' }));
  assert.match(r4.output, /dibatalkan/);
});

test('picker trust: detail sebelum cabut, konfirmasi Batal, refresh di tempat', async () => {
  const proj = tmp('keya-pick15-proj-');
  write(path.join(proj, 'AGENTS.md'), 'Instruksi project contoh.\n');
  write(path.join(proj, '.keya', 'hooks.json'), JSON.stringify({
    hooks: { SessionStart: [{ command: 'echo halo-contoh' }] },
  }));
  write(path.join(proj, '.keya', 'mcp.json'), JSON.stringify({
    servers: { contoh: { url: 'https://api.example.com/mcp' } },
  }));
  const { projectTrustItems } = require('../lib/cli-project');
  // Hook/MCP eksekusi: izinkan dulu per hash supaya aktif di picker.
  for (const { kind, item } of projectTrustItems(proj)) {
    if (kind === 'hooks' || kind === 'mcp') {
      trustLib.recordTrust(item.trustPath || item.path, item.hash);
    }
  }
  const ctx = ctxFor(proj);
  let step = 0;
  const pick = async (opts) => {
    step++;
    if (step === 1) {
      assert.strictEqual(opts.deleteLabel, 'cabut');
      const labels = opts.items.map(i => i.label);
      assert.ok(labels.includes('instruksi/AGENTS.md'), labels.join(','));
      assert.ok(labels.includes('hooks (hooks.json)'), labels.join(','));
      assert.ok(labels.includes('mcp/contoh'), labels.join(','));
      return { value: itemByLabel(opts, 'mcp/contoh').value, summarized: true };
    }
    if (step === 2) {
      assert.match(opts.title, /Cabut izin mcp\/contoh\?/);
      assert.strictEqual(opts.items[opts.initial].label, 'Batal', 'konfirmasi berbawaan Batal');
      assert.match(opts.notice, /api\.example\.com\/mcp/, 'URL MCP terlihat sebelum cabut');
      return { value: 'y', summarized: true };
    }
    if (step === 3) {
      assert.match(opts.notice, /izin dicabut: mcp\/contoh/);
      assert.ok(!itemByLabel(opts, 'mcp/contoh'), 'daftar refresh: MCP hilang dari aktif');
      return { value: itemByLabel(opts, 'hooks (hooks.json)').value, action: 'delete' };
    }
    if (step === 4) {
      assert.match(opts.notice, /echo halo-contoh/, 'perintah hook terlihat sebelum cabut');
      return { value: 'n', summarized: true }; // Batal
    }
    assert.match(opts.notice, /Cabut izin dibatalkan/);
    assert.ok(itemByLabel(opts, 'hooks (hooks.json)'), 'hook tetap aktif sesudah batal');
    return { cancelled: true, summarized: true };
  };
  const out = await chooseTrustInteractive(ctx, pick);
  assert.match(out.output, /dibatalkan/);
  const after = projectTrustItems(proj);
  const mcp = after.find(x => x.kind === 'mcp');
  const hooks = after.find(x => x.kind === 'hooks');
  assert.strictEqual(trustLib.isDenied(mcp.item.trustPath || mcp.item.path), true, 'izin MCP tercabut');
  assert.strictEqual(hooks.item.trusted, true, 'hook tetap dipercaya');
});

test('dashboard: waitTextInput argumen + Esc batal, input chat utuh', async () => {
  const tui = new Tui({
    version: '0.0.0', cfg: { provider: 'satu', model: 'm' },
    cwd: process.cwd(), getMode: () => 'ask', onLine: async () => {},
  });
  tui.draw = () => {};
  const p = tui.waitTextInput({ label: 'Argumen /periksa', hint: '<file> [fokus]' });
  const lines = ui.strip(tui.execLines(44).join('\n'));
  assert.match(lines, /Argumen \/periksa:/);
  assert.match(lines, /Enter jalankan · Esc batal/);
  tui.handleData(Buffer.from('app.js'));
  tui.handleData(Buffer.from('\r'));
  assert.deepStrictEqual(await p, { value: 'app.js' });
  assert.strictEqual(tui.input, '', 'argumen tidak bocor ke input chat');
  const p2 = tui.waitTextInput({ label: 'Argumen /periksa' });
  tui.handleData(Buffer.from('\x1b'));
  assert.deepStrictEqual(await p2, { cancelled: true });
});

test('pipa: /theme /skills /agents /commands /trust tetap teks lama tanpa ANSI', async () => {
  const proj = tmp('keya-pick15-proj-');
  write(path.join(proj, '.keya', 'agents', 'lokal.md'),
    '---\nname: lokal\ndescription: Agent project\n---\nIsi lokal.\n');
  write(path.join(proj, '.keya', 'commands', 'cek.md'),
    '---\ndescription: Cek sesuatu\n---\nCek $ARGUMENTS.\n');
  write(path.join(proj, 'AGENTS.md'), 'Instruksi contoh.\n');
  const ctx = ctxFor(proj);

  const theme = await processSlash('/theme', ctx);
  assert.match(theme.output, /Pilih tema — ketik nomor/);
  assert.strictEqual(ctx.picker.type, 'theme');
  const themeArg = await processSlash('/theme mono', ctxFor(proj));
  assert.match(themeArg.output, /\[tema: mono\]/);
  ui.setTheme('default');

  const skills = await processSlash('/skills', ctxFor(proj));
  assert.match(skills.output, /beta|\(Belum ada skill/);

  const agents = await processSlash('/agents', ctxFor(proj));
  assert.match(agents.output, /lokal \[project\]/);

  const commands = await processSlash('/commands', ctxFor(proj));
  assert.match(commands.output, /\/cek \[project\]/);

  const trust = await processSlash('/trust', ctxFor(proj));
  assert.match(trust.output, /instruksi\/AGENTS\.md/);
  assert.match(trust.output, /Matikan: \/trust matikan/);

  for (const out of [theme.output, skills.output, agents.output, commands.output, trust.output]) {
    assert.ok(!out.includes('\x1b['), 'pipa tanpa ANSI: ' + JSON.stringify(out.slice(0, 80)));
  }
});
