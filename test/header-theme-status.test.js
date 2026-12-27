'use strict';
// v0.35.0 kelompok tampilan: ikon status provider (titik
// hijau/kuning/merah/redup dari request nyata + probe hemat),
// tema warna /theme (bawaan/mint/ungu/oranye/merah-muda + lama),
// header ringkas sesudah banner + /banner + /tampilan header.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const ui = require('../lib/ui');
const themes = require('../lib/themes');
const providerStatus = require('../lib/provider-status');
const highlight = require('../lib/highlight');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

// ---------- Tema: daftar, alias, palet ----------
test('tema v0.35.0: urutan picker, alias ramah, tema lama tetap valid', () => {
  assert.deepStrictEqual(themes.THEME_NAMES,
    ['default', 'mint', 'ungu', 'oranye', 'merah-muda', 'matrix', 'mono', 'sunset']);
  assert.strictEqual(themes.normalizeThemeName('bawaan'), 'default');
  assert.strictEqual(themes.normalizeThemeName('pink'), 'merah-muda');
  assert.strictEqual(themes.normalizeThemeName('Merah Muda'), 'merah-muda');
  assert.strictEqual(themes.normalizeThemeName('purple'), 'ungu');
  assert.strictEqual(themes.normalizeThemeName('orange'), 'oranye');
  assert.strictEqual(themes.normalizeThemeName('tidak-ada'), null);
  for (const name of themes.THEME_NAMES) {
    assert.ok(themes.PALETTES[name], 'palet UI ' + name);
    assert.ok(name in themes.GRADIENTS, 'gradasi ' + name);
    assert.ok(themes.THEME_LABELS[name], 'label picker ' + name);
    // Palet syntax highlighting wajib ada untuk tiap tema UI.
    assert.ok(highlight.PALETTES[name], 'palet highlight ' + name);
  }
});

// Snapshot warna per tema: aksen yang sama mengalir ke label prompt,
// kotak, header ringkas, kotak selesai (separator), gradasi banner,
// dan keyword syntax. Dijalankan di subprocess TTY palsu supaya
// warna aktif; NO_COLOR diuji terpisah di bawah.
const SNAPSHOT = {
  default: { accent: '1;36', gradientFirst: '51', keyword: '1;38;5;81' },
  mint: { accent: '1;38;5;86', gradientFirst: '86', keyword: '1;38;5;86' },
  ungu: { accent: '1;38;5;141', gradientFirst: '141', keyword: '1;38;5;141' },
  oranye: { accent: '1;38;5;208', gradientFirst: '208', keyword: '1;38;5;208' },
  'merah-muda': { accent: '1;38;5;211', gradientFirst: '211', keyword: '1;38;5;211' },
  matrix: { accent: '1;32', gradientFirst: '46', keyword: '1;38;5;46' },
  sunset: { accent: '1;38;5;208', gradientFirst: '208', keyword: '1;38;5;208' },
};
test('snapshot warna per tema: aksen konsisten banner/kotak/tree picker/separator/dashboard', () => {
  const script = `
    Object.defineProperty(process.stdout, 'isTTY', { value: true });
    const ui = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'ui.js'))});
    const hl = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'highlight.js'))});
    const out = {};
    for (const name of ui.THEMES) {
      ui.setTheme(name);
      const info = { provider: 'prov', model: 'model-x', mode: 'ask', providerStatus: { state: 'ok', label: 'sehat' } };
      out[name] = {
        label: ui.assistantLabel(),
        gradient: ui.gradient('Agentic Keya'),
        boxTop: ui.boxTop('keya', 40),
        headerBox: ui.headerBox({ ...info, cwd: '~' }, 72),
        compact: ui.compactHeader(info, 72),
        done: ui.turnDoneBox({ kind: 'selesai', durationMs: 1000, steps: 1, model: 'm', provider: 'p', messages: 2, total: 5 }, 72),
        diff: ui.miniDiffLines(['- const a = 1;', '+ const a = 2;'], 40, { path: 'x.js' }).join('\\n'),
        keyword: hl.createHighlighter('js', { theme: name, color: true, enabled: true }).line('const a = 1;'),
      };
    }
    process.stdout.write(JSON.stringify(out));
  `;
  const env = { ...process.env };
  delete env.NO_COLOR;
  const out = JSON.parse(execFileSync(process.execPath, ['-e', script], { env, encoding: 'utf8' }));
  for (const [name, snap] of Object.entries(SNAPSHOT)) {
    const r = out[name];
    for (const key of ['label', 'boxTop', 'headerBox', 'compact', 'done']) {
      assert.ok(r[key].includes(`\x1b[${snap.accent}m`),
        `${name}/${key} aksen ${snap.accent}: ${JSON.stringify(r[key])}`);
    }
    assert.ok(r.gradient.includes(`38;5;${snap.gradientFirst}`), `${name}/gradient: ${JSON.stringify(r.gradient)}`);
    assert.ok(r.keyword.includes(snap.keyword), `${name}/keyword: ${JSON.stringify(r.keyword)}`);
    // Diff tetap simbol +/− saja yang berwarna semantik, tanpa latar
    // baris penuh, di semua tema.
    assert.ok(r.diff.includes('\x1b[1;38;5;203m−'), `${name}/diff minus: ${JSON.stringify(r.diff)}`);
    assert.ok(r.diff.includes('\x1b[1;38;5;82m+'), `${name}/diff plus: ${JSON.stringify(r.diff)}`);
    assert.ok(!r.diff.includes('48;5;'), `${name}/diff tanpa latar: ${JSON.stringify(r.diff)}`);
    // Titik status hijau semantik, tidak ikut aksen tema.
    assert.ok(r.compact.includes('\x1b[38;5;82m●'), `${name}/titik sehat: ${JSON.stringify(r.compact)}`);
  }
  // Mono: tanpa warna sama sekali, titik tetap terbaca dari label.
  assert.ok(!/\x1b\[(?:3[0-9]|38;5)/.test(out.mono.label + out.mono.compact.replace('\x1b[38;5;82m●', '')),
    'mono tanpa warna aksen');
});

test('NO_COLOR dihormati: tema apa pun tanpa ANSI, status tetap berlabel', () => {
  const script = `
    Object.defineProperty(process.stdout, 'isTTY', { value: true });
    const ui = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'ui.js'))});
    ui.setTheme('mint');
    const info = { provider: 'prov', model: 'model-x', mode: 'ask', providerStatus: { state: 'slow', label: 'lambat' } };
    process.stdout.write(ui.compactHeader(info, 72) + '\\n' + ui.banner({ version: '0.35.0', ...info, cwd: '~', width: 72 }));
  `;
  const out = execFileSync(process.execPath, ['-e', script],
    { env: { ...process.env, NO_COLOR: '1' }, encoding: 'utf8' });
  assert.ok(!out.includes('\x1b['), 'nol ANSI: ' + JSON.stringify(out));
  assert.ok(out.includes('● lambat'), out);
});

// ---------- Status provider: klasifikasi bukti ----------
test('status provider: sehat/lambat/gagal/belum diketahui dari bukti nyata', () => {
  providerStatus.reset();
  assert.deepStrictEqual(
    (({ state, label }) => ({ state, label }))(providerStatus.getStatus('prov')),
    { state: 'unknown', label: 'belum diketahui' });
  providerStatus.recordSuccess('prov', { latencyMs: 300 });
  assert.strictEqual(providerStatus.getStatus('prov').state, 'ok');
  providerStatus.recordSuccess('prov', { latencyMs: providerStatus.SLOW_MS + 1 });
  assert.strictEqual(providerStatus.getStatus('prov').state, 'slow', 'respons lambat = kuning');
  providerStatus.recordHttp('prov', 429, { latencyMs: 100 });
  assert.strictEqual(providerStatus.getStatus('prov').state, 'slow', '429 terdegradasi = kuning');
  providerStatus.recordHttp('prov', 401, { latencyMs: 100 });
  assert.strictEqual(providerStatus.getStatus('prov').state, 'down', '401 ditolak = merah, bukan hijau palsu');
  providerStatus.recordFailure('prov', new Error('ECONNREFUSED'));
  assert.strictEqual(providerStatus.getStatus('prov').state, 'down');
  // Ctrl+C user bukan bukti provider mati.
  providerStatus.recordSuccess('prov', { latencyMs: 100 });
  const abort = new Error('batal'); abort.name = 'AbortError';
  providerStatus.recordFailure('prov', abort);
  assert.strictEqual(providerStatus.getStatus('prov').state, 'ok');
  // Bukti basi = kembali belum diketahui, jujur.
  const stale = providerStatus.getStatus('prov', Date.now() + providerStatus.STALE_MS + 1);
  assert.strictEqual(stale.state, 'unknown');
  assert.strictEqual(stale.stale, true);
});

test('probe hemat: dedupe, throttle, bisa dimatikan, timeout = merah', async () => {
  providerStatus.reset();
  const cfg = { provider: 'prov', baseURL: 'http://127.0.0.1:9/v1', apiKey: '', providerConfigured: true };
  let calls = 0;
  const fetchImpl = async () => { calls++; return { status: 200, body: { cancel: async () => {} } }; };
  const [a, b] = await Promise.all([
    providerStatus.probeProvider(cfg, { fetchImpl }),
    providerStatus.probeProvider(cfg, { fetchImpl }),
  ]);
  assert.strictEqual(calls, 1, 'probe bersamaan didedupe jadi satu request');
  assert.strictEqual(a.state, 'ok');
  assert.strictEqual(b.state, 'ok');
  await providerStatus.probeProvider(cfg, { fetchImpl });
  assert.strictEqual(calls, 1, 'throttle: probe ulang dalam semenit dilewati');
  await providerStatus.probeProvider(cfg, { fetchImpl, force: true });
  assert.strictEqual(calls, 2, 'force menembus throttle');
  // Mati via config: nol request, status apa adanya.
  providerStatus.reset();
  const off = await providerStatus.probeProvider({ ...cfg, providerProbe: false }, { fetchImpl });
  assert.strictEqual(calls, 2, 'providerProbe:false = nol jaringan');
  assert.strictEqual(off.state, 'unknown');
  // Belum ada provider: nol request.
  await providerStatus.probeProvider({ ...cfg, providerConfigured: false }, { fetchImpl });
  assert.strictEqual(calls, 2);
  // Gagal jaringan = merah.
  const down = await providerStatus.probeProvider(cfg, {
    force: true,
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
  });
  assert.strictEqual(down.state, 'down');
});

// ---------- Transport: request nyata mengisi status ----------
function mockServer(handler) {
  return new Promise(resolve => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}/v1` }));
  });
}
test('request chat nyata: sukses hijau, 429-then-sukses kuning, 500 merah', async () => {
  const { streamChat } = require('../lib/agent-transport');
  let mode = 'ok';
  const { srv, base } = await mockServer((req, res) => {
    if (mode === 'ok') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'hai' } }] }) + '\n\ndata: [DONE]\n\n');
    } else if (mode === 'flaky') {
      mode = 'ok';
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end('{"error":"rate"}');
    } else {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end('{"error":"boom"}');
    }
  });
  const cfg = { provider: 'mock', baseURL: base, apiKey: '', model: 'm', retryBaseMs: 1 };
  try {
    providerStatus.reset();
    await streamChat(cfg, [{ role: 'user', content: 'x' }], { toolDefs: [] });
    assert.strictEqual(providerStatus.getStatus('mock').state, 'ok');
    mode = 'flaky';
    await streamChat(cfg, [{ role: 'user', content: 'x' }], { toolDefs: [] });
    const degraded = providerStatus.getStatus('mock');
    assert.strictEqual(degraded.state, 'slow', 'berhasil sesudah retry = kuning');
    assert.match(degraded.reason, /retry/);
    mode = 'down';
    await assert.rejects(streamChat({ ...cfg, retryMax: 0 }, [{ role: 'user', content: 'x' }], { toolDefs: [] }));
    assert.strictEqual(providerStatus.getStatus('mock').state, 'down');
  } finally { srv.close(); }
});

// ---------- Header ringkas + banner ----------
test('header ringkas: satu baris terpusat model · provider · status · mode', () => {
  const info = { provider: 'prov', model: 'model-x', mode: 'ask', providerStatus: { state: 'ok', label: 'sehat' } };
  const line = ui.strip(ui.compactHeader(info, 72));
  assert.strictEqual(line.trim(), 'model-x · prov · ● sehat · mode ask');
  const padL = line.length - line.trimStart().length;
  assert.ok(Math.abs(padL - (72 - padL - ui.visLen(line.trim()))) <= 1, 'terpusat: ' + line);
  // Belum diketahui: titik redup + keterangan, bukan hijau palsu.
  const unknown = ui.strip(ui.compactHeader({ provider: 'prov', model: 'model-x', mode: 'plan' }, 72));
  assert.strictEqual(unknown.trim(), 'model-x · prov · ○ belum diketahui · mode plan');
  // Sempit: tetap satu baris muat, label menyusut jadi titik.
  for (const w of [30, 40, 50]) {
    const narrow = ui.strip(ui.compactHeader(info, w));
    assert.ok(!narrow.includes('\n') && ui.visLen(narrow) <= w, `lebar ${w}: ${narrow}`);
    assert.ok(narrow.includes('●'), narrow);
  }
  // Banner startup memuat titik status di judul kotak.
  const banner = ui.strip(ui.banner({ version: '0.35.0', ...info, cwd: '~', width: 72 }));
  assert.ok(banner.includes('model-x · prov · ● sehat · mode ask'), banner);
  const bannerUnknown = ui.strip(ui.banner({
    version: '0.35.0', provider: 'prov', model: 'model-x', mode: 'ask', cwd: '~', width: 72,
  }));
  assert.ok(bannerUnknown.includes('○ belum diketahui'), bannerUnknown);
  // Status bar ikut memuat titik + label.
  const bar = ui.fitStatusLine({ ...info, messages: 2, total: 100 }, 100);
  assert.ok(bar.includes('prov · ● sehat · mode ask'), bar);
});

// ---------- Slash /theme /banner /tampilan header ----------
test('slash: /theme alias tersimpan, /banner besar, /tampilan header ringkas', async () => {
  const home = tmp('keya-theme-home-');
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    // Config ditulis manual; modul config membaca HOME saat load,
    // jadi uji lewat subprocess supaya HOME baru berlaku.
    const script = `
      const fs = require('fs'); const path = require('path');
      fs.mkdirSync(path.join(process.env.HOME, '.keya'), { recursive: true });
      fs.writeFileSync(path.join(process.env.HOME, '.keya', 'config.json'), JSON.stringify({
        activeProvider: 'prov',
        providers: { prov: { baseURL: 'http://127.0.0.1:9/v1', apiKey: '', model: 'model-x' } },
        theme: 'default',
      }));
      const { processSlash } = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'cli-slash.js'))});
      const ui = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'ui.js'))});
      (async () => {
        const ctx = {
          cfg: { provider: 'prov', model: 'model-x', baseURL: 'http://127.0.0.1:9/v1', apiKey: '', providerConfigured: true, theme: 'default' },
          gate: { mode: 'ask', interactive: true },
          cwd: process.env.HOME, picker: null, isTTY: false,
          getMessages: () => [{ role: 'system', content: 'x' }],
          setMessages: () => {}, onTheme: null,
        };
        const list = await processSlash('/theme', ctx);
        const pink = await processSlash('/theme pink', ctx);
        const saved = JSON.parse(fs.readFileSync(path.join(process.env.HOME, '.keya', 'config.json'), 'utf8'));
        const banner = await processSlash('/banner', ctx);
        const header = await processSlash('/tampilan header', ctx);
        const bad = await processSlash('/theme pelangi', ctx);
        process.stdout.write(JSON.stringify({
          list: list.output, pink: pink.output, pinkCompact: !!pink.compactHeader,
          savedTheme: saved.theme, activeTheme: ui.getTheme(),
          banner: ui.strip(banner.output), bannerFlag: !!banner.banner,
          header: ui.strip(header.output), headerFlag: !!header.compactHeaderOnly,
          bad: bad.output,
        }));
      })().catch(e => { console.error(e); process.exit(1); });
    `;
    const out = JSON.parse(execFileSync(process.execPath, ['-e', script],
      { env: { ...process.env, HOME: home }, encoding: 'utf8' }));
    assert.ok(out.list.includes('mint') && out.list.includes('merah muda'), out.list);
    assert.ok(out.pink.includes('merah-muda'), out.pink);
    assert.strictEqual(out.pinkCompact, true, 'ganti tema diikuti header ringkas');
    assert.strictEqual(out.savedTheme, 'merah-muda', 'tema tersimpan kanonis di config');
    assert.strictEqual(out.activeTheme, 'merah-muda');
    assert.strictEqual(out.bannerFlag, true);
    assert.ok(out.banner.includes('Agentic Keya v'), out.banner);
    assert.ok(out.banner.includes('○ belum diketahui'), out.banner);
    assert.strictEqual(out.headerFlag, true);
    assert.strictEqual(out.header.trim(), 'model-x · prov · ○ belum diketahui · mode ask');
    assert.ok(out.bad.includes('Tema tidak dikenal'), out.bad);
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    providerStatus.reset();
    ui.setTheme('default');
  }
});
