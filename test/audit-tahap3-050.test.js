'use strict';
// v0.50.0 audit tahap 3 (temuan 9-12): permukaan CLI luar REPL
// terbungkus lebar HP, picker tidak memotong penanda/hint, header
// dashboard mencadangkan info keselamatan, contoh --help benar.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { EventEmitter } = require('events');
const test = require('node:test');
const assert = require('node:assert');
const ui = require('../lib/ui');

const BIN = path.join(__dirname, '..', 'bin', 'keya.js');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function longHome() {
  const home = tmp('keya-audit3-home-');
  fs.mkdirSync(path.join(home, '.keya', 'skills', 'skill-nama-sangat-panjang-sekali-untuk-uji'),
    { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'provider-dengan-nama-sangat-panjang-sekali',
    providers: {
      'provider-dengan-nama-sangat-panjang-sekali': {
        baseURL: 'https://contoh.invalid/v1/jalur/yang/sangat/panjang/sekali/untuk/uji/lebar',
        apiKey: 'x',
        model: 'model-dengan-nama-sangat-panjang-sekali-varian-ultra',
      },
    },
    theme: 'default',
  }));
  fs.writeFileSync(
    path.join(home, '.keya', 'skills', 'skill-nama-sangat-panjang-sekali-untuk-uji', 'SKILL.md'),
    '---\nname: skill-nama-sangat-panjang-sekali-untuk-uji\n' +
    'description: Deskripsi skill yang sangat panjang untuk menguji pembungkusan ' +
    'baris di terminal telepon yang sempit sekali\n---\nIsi skill.\n');
  return home;
}

function runCli(home, args, { columns = 40, input = '', cwd = home, env = {} } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd, input, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, HOME: home, COLUMNS: String(columns), KEYA_NO_ANIM: '1', ...env },
  });
  return { ...r, out: (r.stdout || '') + (r.stderr || '') };
}

function assertWidth(text, w, label) {
  for (const line of ui.strip(text).split('\n')) {
    assert.ok(ui.visLen(line) <= w,
      `${label} lebar ${w}: baris ${ui.visLen(line)} kolom: ${JSON.stringify(line)}`);
  }
}

test('audit3-9: provider/skill list, doctor, error models terbungkus 40/50 kolom', () => {
  const home = longHome();
  const empty = tmp('keya-audit3-empty-');
  const proj = path.join(home, 'folder-project-dengan-nama-yang-sangat-panjang-sekali');
  fs.mkdirSync(proj, { recursive: true });
  for (const w of [40, 50]) {
    const list = runCli(home, ['provider', 'list'], { columns: w });
    assert.strictEqual(list.status, 0, list.out);
    assertWidth(list.out, w, 'provider list');
    assert.match(ui.strip(list.out), /• aktif/);
    assert.ok(!list.out.includes('\x1b['), 'pipa tanpa ANSI');

    const skills = runCli(home, ['skill', 'list'], { columns: w });
    assert.strictEqual(skills.status, 0, skills.out);
    assertWidth(skills.out, w, 'skill list');

    // Doctor tanpa provider: tidak ada fetch jaringan, baris tetap panjang.
    const doctor = runCli(empty, ['doctor'], { columns: w, cwd: proj });
    assertWidth(doctor.out, w, 'doctor');
    assert.match(ui.strip(doctor.out), /provider belum\s+terkonfigurasi/);

    const models = runCli(empty, ['models'], { columns: w });
    assert.strictEqual(models.status, 1, models.out);
    assertWidth(models.out, w, 'error models');

    const remove = runCli(home,
      ['provider', 'remove', 'provider-dengan-nama-sangat-panjang-sekali'], { columns: w });
    assert.strictEqual(remove.status, 1, remove.out);
    assertWidth(remove.out, w, 'error provider remove');
    assert.match(ui.strip(remove.out).replace(/\s+/g, ' '), /tidak bisa dibatalkan/);
  }
});

test('audit3-9: REPL pipa COLUMNS=40 — banner + output slash + error tidak melebihi lebar', () => {
  const empty = tmp('keya-audit3-repl-');
  const r = runCli(empty, [], {
    columns: 40,
    input: '/doctor\n/perintah-tidak-ada-sama-sekali\n/exit\n',
    env: { NO_COLOR: '1', TERM: 'dumb' },
  });
  assert.strictEqual(r.status, 0, r.out);
  assertWidth(r.out, 40, 'REPL pipa');
  assert.ok(!r.out.includes('\x1b['), 'NO_COLOR/TERM=dumb tanpa ANSI');
});

test('audit3-9: wrapBlock sanitasi escape tak tepercaya (pipa tanpa ANSI), JSON config tidak dibungkus', () => {
  const evil = '✗ error \x1b[31mmerah\x1b[0m \x1b]8;;https://jahat.invalid\x07tautan' +
    '\x1b]8;;\x07 \x1b[2Jbersih kata kata kata kata';
  const out = ui.wrapBlock(evil, 40);
  assert.ok(!out.includes('\x1b['), 'pipa/non-TTY: SGR tak tepercaya ikut dibuang, tanpa ANSI bocor (temuan 35)');
  assert.ok(!out.includes('jahat.invalid'), 'payload OSC dibuang');
  assert.ok(!out.includes('\x1b[2J'), 'CSI non-SGR dibuang');
  assertWidth(out, 40, 'wrapBlock');

  const home = longHome();
  const cfg = runCli(home, ['config'], { columns: 40 });
  assert.strictEqual(cfg.status, 0, cfg.out);
  const parsed = JSON.parse(cfg.stdout); // JSON mesin: tidak boleh di-wrap
  assert.ok(parsed.providers || parsed.provider, 'config tetap JSON valid');
});

test('audit3-10: picker filter — penanda aktif kolom kiri, elipsis, hint Enter/Esc terlihat', () => {
  const { createFilterState, filterLines } = require('../lib/prompt');
  for (const w of [36, 46]) { // konten di dalam frame terminal 40/50
    const state = createFilterState({
      title: 'Pilih model · provider-dengan-nama-sangat-panjang',
      items: [
        { label: 'model-dengan-nama-sangat-panjang-sekali-varian', value: 1, active: true, hint: 'aktif' },
        { label: 'model-lain-yang-juga-sangat-panjang-sekali', value: 2, hint: 'deskripsi hint yang panjang sekali' },
      ],
      initial: 0,
    });
    const lines = filterLines(state, w);
    for (const l of lines) assert.ok(ui.visLen(l) <= w, `lebar ${w}: ${ui.strip(l)}`);
    const text = ui.strip(lines.join('\n'));
    assert.match(text, /❯ • aktif model-.*…/, 'penanda aktif kiri + nama elipsis:\n' + text);
    assert.match(text, /Enter pilih · Esc batal/, 'hint Enter/Esc terlihat:\n' + text);
    assert.match(text, /posisi 1\/2/, 'posisi tetap terlihat');
  }
});

test('audit3-10: selectList + picker dashboard di 40 kolom — penanda, elipsis, hint', async () => {
  const { PromptSession } = require('../lib/prompt');
  const input = new EventEmitter();
  input.isTTY = true; input.isRaw = false;
  input.setRawMode = (v) => { input.isRaw = v; };
  input.resume = () => {}; input.pause = () => {};
  const chunks = [];
  const output = { isTTY: true, columns: 40, rows: 24, write(s) { chunks.push(String(s)); } };
  const session = new PromptSession({ input, output });
  const p = session.selectList({
    title: 'Pilih provider',
    items: [
      { label: 'provider-dengan-nama-sangat-panjang-sekali', value: 'a', active: true, hint: 'model-sangat-panjang' },
      { label: 'provider-lain-yang-juga-sangat-panjang', value: 'b' },
    ],
  });
  await new Promise(r => setTimeout(r, 10));
  const text = ui.strip(chunks.join('')).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  assert.match(text, /• aktif provider-.*…/, 'penanda + elipsis:\n' + text);
  assert.match(text, /Enter pilih · Esc batal/, 'hint terlihat:\n' + text);
  for (const line of text.split('\n')) {
    assert.ok(ui.visLen(line.replace(/\r/g, '')) <= 40, 'baris picker <= 40: ' + JSON.stringify(line));
  }
  input.emit('data', Buffer.from('\x1b'));
  await assert.rejects(p, /dibatalkan/);
  session.close();

  const { Tui } = require('../lib/tui');
  const tui = new Tui({
    version: '0.50.0', cfg: { provider: 'satu', model: 'model-x' },
    cwd: process.cwd(), getMode: () => 'ask', onLine: async () => {},
  });
  tui.draw = () => {};
  const pick = tui.waitFilterPicker({
    title: 'Pilih model',
    items: [{ label: 'model-dengan-nama-sangat-panjang-sekali', value: 'm', active: true }],
    initial: 0, allowManual: false,
  });
  const lines = tui.execLines(38);
  for (const l of lines) assert.ok(ui.visLen(l) <= 38, 'panel picker <= 38: ' + ui.strip(l));
  const panel = ui.strip(lines.join('\n'));
  assert.match(panel, /• aktif model-.*…/, panel);
  assert.match(panel, /Enter pilih · Esc batal/, panel);
  tui.handleData(Buffer.from('\x1b'));
  assert.deepStrictEqual(await pick, { cancelled: true, ctrlC: false });
});

test('audit3-11: header dashboard 40/50 — status/mode/yolo/swarm tidak hilang, nama elipsis', () => {
  const { dashboardHeader, Tui } = require('../lib/tui');
  for (const W of [40, 50]) {
    for (const mode of ['ask', 'yolo']) {
      const head = dashboardHeader({
        version: '0.50.0',
        provider: 'provider-dengan-nama-sangat-panjang-sekali',
        model: 'model-dengan-nama-sangat-panjang-sekali-varian',
        mode, swarm: { enabled: true, maxAgents: 5 },
        providerStatus: { state: 'unknown' },
      }, W - 2);
      const text = ui.strip(head);
      assert.ok(ui.visLen(head) <= W - 2, `header ${W}: ${text}`);
      assert.match(text, /○/, 'titik status terlihat: ' + text);
      assert.match(text, mode === 'yolo' ? /yolo/ : /mode ask/, 'mode terlihat: ' + text);
      if (mode === 'yolo') assert.match(text, /⚠/, 'peringatan yolo terlihat: ' + text);
      assert.match(text, /swarm ≤5/, 'swarm terlihat: ' + text);
      assert.match(text, /…/, 'nama menyusut elipsis: ' + text);
    }
  }
  // Nama normal lebar desktop: format lama utuh.
  const wide = ui.strip(dashboardHeader({
    version: '0.50.0', provider: 'satu', model: 'model-x', mode: 'ask',
    providerStatus: { state: 'ok' },
  }, 78));
  assert.strictEqual(wide.trim(),
    'Agentic Keya v0.50.0 ─ model-x · satu · ● sehat · mode ask');

  // Panel monitoring sempit: label status + mode + swarm utuh.
  const tui = new Tui({
    version: '0.50.0',
    cfg: {
      provider: 'provider-dengan-nama-sangat-panjang-sekali',
      model: 'model-dengan-nama-sangat-panjang-sekali',
      swarm: { enabled: true, maxAgents: 5 },
    },
    cwd: process.cwd(), getMode: () => 'yolo', onLine: async () => {},
  });
  const mon = tui.monitoringLines(37);
  for (const l of mon.slice(0, 6)) {
    assert.ok(ui.visLen(l) <= 37, 'monitoring <= 37: ' + ui.strip(l));
  }
  const monText = ui.strip(mon.join('\n'));
  assert.match(monText, /belum diketahui/, monText);
  assert.match(monText, /mode: yolo ⚠ tanpa izin/, monText);
  assert.match(monText, /swarm: aktif/, monText);
});

test('audit3-12: contoh --help ter-parse sesuai urutan flag nyata', () => {
  const { HELP_SECTIONS } = require('../lib/cli-help');
  const { parseFlags } = require('../lib/cli-session');
  const tokenize = (cmd) => {
    const out = [];
    const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let m;
    while ((m = re.exec(cmd))) out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
    return out;
  };
  const GLOBAL_FLAGS = ['--yolo', '--plan', '--dashboard', '--simple', '--model'];
  let checked = 0;
  for (const [, entries] of HELP_SECTIONS) {
    for (const [cmd] of entries) {
      // Ambil sisi keya dari contoh pipa; buang alternatif " / -h".
      const side = cmd.split('|').map(s => s.trim()).find(s => s.startsWith('keya'));
      if (!side) {
        // Entri flag mandiri di kelompok mode: harus flag global sah.
        if (cmd.startsWith('--')) {
          const { flags, rest } = parseFlags(tokenize(cmd).slice(0, 1));
          assert.deepStrictEqual(rest, [], cmd);
          assert.ok(flags.yolo || flags.plan || flags.dashboard || cmd.startsWith('--model'),
            'flag mode dikenal: ' + cmd);
          checked++;
        }
        continue;
      }
      const argv = tokenize(side.split(' / ')[0]).slice(1); // buang 'keya'
      checked++;
      if (argv[0] === 'provider' || argv[0] === 'skill') {
        const known = argv[0] === 'provider'
          ? ['list', 'add', 'use', 'rename', 'remove']
          : ['list', 'show', 'add', 'remove'];
        if (argv[1]) assert.ok(known.includes(argv[1]), 'subcommand dikenal: ' + cmd);
        for (const tok of argv.slice(1)) {
          assert.ok(!GLOBAL_FLAGS.includes(tok),
            `flag global sesudah perintah tidak dibaca: ${cmd}`);
        }
        continue;
      }
      if (argv[0] === '--help' || argv[0] === '-h' || argv[0] === '--version' || argv[0] === '-v') {
        continue; // argumen pertama, ditangani bin
      }
      const { rest } = parseFlags(argv);
      assert.ok(!rest.length || ['run', 'config', 'doctor', 'models'].includes(rest[0]),
        'perintah dikenal: ' + cmd);
      rest.forEach((tok, i) => {
        assert.ok(!GLOBAL_FLAGS.includes(tok),
          `flag global sesudah perintah jadi prompt, bukan flag: ${cmd}`);
        if (tok === '--json') {
          assert.ok(rest[0] === 'run' && i === 1, '--json hanya tepat sesudah run: ' + cmd);
        }
      });
    }
  }
  assert.ok(checked >= 20, 'contoh help tersapu: ' + checked);

  // Contoh yolo spesifik: flag terbaca, prompt utuh.
  const contoh = HELP_SECTIONS.flatMap(([, e]) => e)
    .find(([, desc]) => /tanpa tanya izin/.test(desc));
  assert.ok(contoh, 'contoh yolo ada');
  const parsed = parseFlags(tokenize(contoh[0]).slice(1));
  assert.strictEqual(parsed.flags.yolo, true, contoh[0]);
  assert.deepStrictEqual(parsed.rest, ['run', 'jalankan tes'], contoh[0]);

  // Sapu README/docs: tidak ada contoh flag global sesudah run.
  const root = path.join(__dirname, '..');
  const docs = ['README.md', ...fs.readdirSync(path.join(root, 'docs'))
    .filter(f => f.endsWith('.md')).map(f => path.join('docs', f))];
  for (const f of docs) {
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(!/keya run --(yolo|plan|model|dashboard|simple)\b/.test(text),
      f + ' memuat contoh urutan flag salah');
  }
});
