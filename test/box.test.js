'use strict';
// Test tampilan kotak per giliran v0.12.0: wrap/border murni, keputusan
// aktif/nonaktif (sempit/KEYA_NO_BOX/pipa), render giliran mock dengan tree
// di dalam kotak keya, kotak izin, separator, format status.
const test = require('node:test');
const assert = require('node:assert');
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

test('separator v0.24.2: ringkas di tengah, garis pengapit maks 12, bukan selebar terminal', () => {
  const label = 'selesai · 2.3s · 1 langkah · nouseCM';
  for (const w of [40, 60, 72, 80, 120]) {
    const s = ui.strip(ui.turnSeparator(label, w));
    assert.ok(ui.visLen(s) <= w, `lebar ${w}: ${s}`);
    assert.ok(s.includes(label), `teks utuh di lebar ${w}: ${s}`);
    const m = s.match(/^( *)(─*) ?selesai/);
    const dashL = (s.match(/─/g) || []).length;
    assert.ok(dashL <= 24, `garis total <=24 di lebar ${w}: ${s}`);
    if (w >= 60) {
      // terpusat: pad kiri ≈ sisa kanan, garis tiap sisi 3..12
      const core = s.trim();
      const side = core.match(/^(─+) /)[1].length;
      assert.ok(side >= 3 && side <= 12, `sisi ${side} di lebar ${w}`);
      const padL = s.length - s.trimStart().length;
      const padR = w - ui.visLen(s);
      assert.ok(Math.abs(padL - padR) <= 1, `terpusat di lebar ${w}: kiri ${padL} kanan ${padR}`);
      assert.ok(m, s);
    }
  }
  // Sempit 40: garis hilang, teks utuh terpusat.
  const s40 = ui.strip(ui.turnSeparator(label, 40));
  assert.ok(!s40.includes('─'), s40);
  assert.strictEqual(s40.trim(), label);
  // Model sangat panjang di lebar sempit: model dipotong elipsis,
  // durasi + langkah utuh.
  const long = ui.strip(ui.turnSeparator('selesai · 12.3s · 7 langkah · model-yang-namanya-sangat-panjang-sekali', 40));
  assert.ok(ui.visLen(long) <= 40, long);
  assert.ok(long.includes('selesai · 12.3s · 7 langkah · model'), long);
  assert.ok(long.trimEnd().endsWith('…'), long);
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
  // Separator selesai ringkas (v0.24.2): garis pengapit pendek, bukan
  // selebar kotak/terminal.
  assert.ok((lines[iSep].match(/─/g) || []).length <= 24, lines[iSep]);
  assert.match(lines[iSep], /^ *─{3,12} selesai · 3\.6s · 2 langkah · model-x ─{3,12}$/);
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

test('terminal sempit <40: fallback label lama, nol kotak', async () => {
  const out = fakeOut(39);
  const r = await mockTurn(out, { env: {} });
  assert.strictEqual(r.box, false);
  const text = out.text();
  assert.ok(text.includes('keya ❯ Siap, aku kerjakan.'));
  assert.ok(!/╭|╰─+╯/.test(text), text);
});

test('KEYA_NO_BOX=1: tampilan lama persis, nol kotak', async () => {
  const out = fakeOut(80);
  const r = await mockTurn(out, { env: { KEYA_NO_BOX: '1' } });
  assert.strictEqual(r.box, false);
  const text = out.text();
  assert.ok(text.includes('keya ❯'));
  assert.ok(!/╭|╰─+╯/.test(text), text);
  assert.ok(!text.includes('selesai ·'));
  // Pemisah footer tanpa kotak juga pendek terpusat (v0.24.2).
  for (const l of text.split('\n')) {
    assert.ok(!/^─{25,}$/.test(l.trim()), 'garis selebar terminal: ' + l);
  }
});

test('pipa non-TTY: nol karakter kotak, footer lama tetap', async () => {
  const out = fakeOut(80, false);
  const r = await mockTurn(out, { env: {} });
  assert.strictEqual(r.box, false);
  const text = out.text();
  assert.ok(!/[╭│]/.test(text.replace(/│ {4}╰─/g, '')) && !/╰─+╯/.test(text), text);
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
