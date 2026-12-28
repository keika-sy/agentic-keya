'use strict';
// Renderer giliran mode simpel (dipisah dari lib/agent.js, v0.32.0):
// tree eksekusi tool, mini-diff, animasi writing, LinearRenderer
// (kotak/gutter, markdown streaming, status bar). Antarmuka:
// LinearRenderer + helper murni tree/diff (toolChild, treeDiffData,
// expandDiffData/Text, formatTree, summarizeTreeItems, writingFrame, briefArgs dari
// lib/brief.js). Tidak running tool/provider.
const { str: strOrEmpty } = require('./compat');
const { changedOpsCapped } = require('./diff');
const { replaceLiteral } = require('./tools');
const { C, Spinner, Markdown, assistantLabel, LABEL_W, animEnabled, FRAMES, PEN_FRAMES, gradient, boxEnabled, boxWidth, boxTop, boxBottom, boxContentLines, turnDoneBox, miniDiffLines, visLen, clipStyled, strip, ansiChars, wrapBlock, cliWidth } = require('./ui');
const { MarkdownStream, RawStream } = require('./markdown');
const askLib = require('./ask');
const copy = require('./copy');
const { sanitizeTerminalText } = require('./frontmatter');
const { briefArgs, cutWord, clipMiddle } = require('./brief');
const liveTrace = require('./live-trace');
const RESET = '\x1b[0m';

// Angka format id-ID: 39616 -> "39.616"
function fmtNum(n) { return copy.fmtInt(n); }

// Overview argumen tool satu lines, maks ~44 char (field penting saja).
// Tidak pernah "{}" kosong: list_dir tanpa path -> ".", tool tanpa argumen
// bermakna -> '' (pemanggil tidak menampilkan kurung sama sekali).
// Teks ringkasan tree dibersihkan dari ANSI/kontrol/tab: output tool atau
// argumen yang membawa escape/tab lebar tampilnya tidak terhitung pasti
// dan bisa menembus border kotak (screenshot HP 18 Des).
function cleanTreeText(s) {
  return sanitizeTerminalText(s).replace(/\t/g, '  ').replace(/\r/g, '');
}


// --- Tree eksekusi (v0.10.0) — helper murni, dipakai unit test ---
// Hitung lines +/- dari dua versi teks memakai ops diff yang sama dengan
// tampilan diff izin. max: Infinity supaya penghitungan tidak terpotong
// batas tampilan diffOps (semua op perubahan selalu terhitung).
function diffStat(oldStr, newStr) {
  const r = changedOpsCapped(
    splitLines(oldStr === null || oldStr === undefined ? '' : oldStr),
    splitLines(newStr === null || newStr === undefined ? '' : newStr), 0);
  return { add: r.add, del: r.del };
}

// Kode exit bash dari penanda "[exit] X" yang ditambahkan runBash di akhir
// output (hanya muncul bila proses failed/timeout). null = tidak ada penanda.
function bashExit(result) {
  const m = strOrEmpty(result).match(/\[exit\] (\S+)\s*$/);
  return m ? m[1] : null;
}

const cutLine = cutWord;

// Pecah isi file jadi lines: newline di akhir = terminator lines terakhir,
// bukan lines kosong ekstra ('' = 0 lines, 'a\n' = 1 lines).
function splitLines(s) {
  const str = strOrEmpty(s);
  if (str === '') return [];
  const parts = str.split('\n');
  if (parts[parts.length - 1] === '') parts.pop();
  return parts;
}

// Data mini-diff isi lines berubah untuk tree (v0.21.0): sesudah
// write/edit SUKSES, lines −/+ yang berubah ditampilkan di bawah anak
// "+n −n lines" (maks maxLines, sisanya dihitung di hidden untuk penanda
// "… +N lines lain"). Return { lines: ['- x','+ y'], hidden, path } atau
// null: bukan write/edit, maxLines 0, tidak ada perubahan, atau isi
// biner/bukan teks (kontrol selain tab/newline) — hitungan saja.
// File baru: lines awal isi sebagai '+'. Edit: diff LCS isi penuh bila
// oldContent tersedia, selain itu diff potongan old/new_string.
function diffOpsFor(name, args, meta = {}, maxOps = 100) {
  args = args || {};
  if (name === 'multi_edit') {
    // Gabungan per file dari meta.multiEdits (isi lama/baru final per
    // file dari agent): ops diberi kepala path, cap total tetap jalan.
    const entries = Array.isArray(meta.multiEdits) ? meta.multiEdits : [];
    if (!entries.length) return null;
    const ops = [];
    let add = 0;
    let del = 0;
    let total = 0;
    for (const entry of entries) {
      const d = diffOpsFor(entry.oldContent == null ? 'write_file' : 'edit_file',
        entry.oldContent == null
          ? { path: entry.path, content: entry.newContent }
          : { path: entry.path, old_string: entry.oldContent, new_string: entry.newContent },
        { oldContent: entry.oldContent }, Math.max(0, maxOps - ops.length));
      if (!d) continue;
      add += d.add; del += d.del; total += d.total;
      if (ops.length < maxOps) ops.push({ t: ' ', s: entry.path + ':' });
      for (const op of d.ops) if (ops.length < maxOps) ops.push(op);
    }
    if (!total) return null;
    return { ops, add, del, total, path: entries.map(e => e.path).join(', ') };
  }
  if (name !== 'write_file' && name !== 'edit_file') return null;
  let oldStr = null, newStr = '';
  if (name === 'write_file') {
    newStr = strOrEmpty(args.content);
    oldStr = meta.oldContent == null ? null : String(meta.oldContent);
  } else {
    let oldS = strOrEmpty(args.old_string), newS = strOrEmpty(args.new_string);
    const old = meta.oldContent;
    if (old != null && oldS !== '' && String(old).split(oldS).length - 1 === 1) {
      newS = replaceLiteral(String(old), oldS, newS); oldS = String(old);
    }
    oldStr = oldS; newStr = newS;
  }
  const binary = (s) => s != null && /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s);
  if (binary(oldStr) || binary(newStr)) return null;
  // Cap sejak pengumpulan ops: file baru 1 juta lines tidak membangun
  // 1 juta objek ops hanya untuk ditampilkan 10/2000 pertama.
  if (oldStr == null) {
    const lines = splitLines(newStr);
    if (!lines.length) return null;
    return {
      ops: lines.slice(0, maxOps).map(s => ({ t: '+', s })),
      add: lines.length, del: 0, total: lines.length, path: args.path,
    };
  }
  const r = changedOpsCapped(splitLines(oldStr), splitLines(newStr), maxOps);
  if (!r.total) return null;
  return { ops: r.ops, add: r.add, del: r.del, total: r.total, path: args.path };
}

function treeDiffData(name, args, meta = {}, maxLines = 10) {
  const max = Math.floor(Number(maxLines));
  if (!(max > 0)) return null;
  const cappedMax = Math.min(max, 100);
  const d = diffOpsFor(name, args, meta, cappedMax);
  if (!d) return null;
  const shown = d.ops.slice(0, cappedMax);
  return {
    lines: shown.map(op => (op.t === ' ' ? op.s : op.t + ' ' + op.s)),
    hidden: Math.max(0, d.total - shown.filter(op => op.t !== ' ').length),
    path: d.path,
  };
}

// Diff PENUH satu write/edit untuk /expand (v0.23.0): semua lines
// berubah tanpa batas mini-diff, disimpan renderer di store session
// (giliran terakhir yang mengubah file). null = bukan write/edit,
// tidak ada perubahan, atau biner.
// Limits diff /expand (temuan 28): file raksasa tidak boleh menahan
// memori session / membanjiri terminal tanpa batas. Baris + byte dibatasi,
// sisanya dihitung di hidden dan ditandai jujur saat render.
const EXPAND_MAX_LINES = 2000;
const EXPAND_MAX_BYTES = 256 * 1024;
function capExpandLines(lines) {
  const out = [];
  let bytes = 0;
  let truncated = false;
  for (const line of lines || []) {
    if (out.length >= EXPAND_MAX_LINES) break;
    let l = String(line);
    const room = EXPAND_MAX_BYTES - bytes;
    if (room <= 0) break;
    if (l.length > room) { l = l.slice(0, Math.max(0, room - 1)) + '…'; truncated = true; }
    out.push(l);
    bytes += l.length + 1;
    if (l.length >= room) break;
  }
  return { lines: out, hidden: Math.max(0, (lines || []).length - out.length), truncated };
}
function expandDiffData(name, args, meta = {}) {
  const d = diffOpsFor(name, args, meta, EXPAND_MAX_LINES);
  if (!d) return null;
  const capped = capExpandLines(d.ops.map(op => (op.t === ' ' ? op.s : op.t + ' ' + op.s)));
  return {
    path: d.path, lines: capped.lines, add: d.add, del: d.del,
    hidden: capped.hidden + Math.max(0, d.total - d.ops.filter(op => op.t !== ' ').length),
    truncated: capped.truncated,
  };
}
// List entri /expand per file (multi_edit = satu entri per file,
// supaya /expand <file> tetap menyaring per path).
function expandDiffDataList(name, args, meta = {}) {
  if (name === 'multi_edit' && Array.isArray(meta.multiEdits)) {
    return meta.multiEdits.map(entry => expandDiffData(
      entry.oldContent == null ? 'write_file' : 'edit_file',
      entry.oldContent == null
        ? { path: entry.path, content: entry.newContent }
        : { path: entry.path, old_string: entry.oldContent, new_string: entry.newContent },
      { oldContent: entry.oldContent })).filter(Boolean);
  }
  const one = expandDiffData(name, args, meta);
  return one ? [one] : [];
}
// Gabung diff /expand edit berikutnya ke entri file yang sama, tetap
// dalam batas lines/byte (renderer linear + TUI memakai ini).
function mergeExpandDiff(prev, full) {
  const capped = capExpandLines([...(prev.lines || []), ...(full.lines || [])]);
  prev.lines = capped.lines;
  prev.hidden = (prev.hidden || 0) + (full.hidden || 0) + capped.hidden;
  prev.truncated = !!(prev.truncated || full.truncated || capped.truncated);
  prev.add += full.add; prev.del += full.del;
  return prev;
}

// Penanda sisa mini-diff + petunjuk expand. Klik mouse SENGAJA tidak
// dipakai: SGR mouse reporting di Termux menyuntikkan escape sequence
// ke readline (mengotori lines input) dan mematikan seleksi teks/scroll
// sentuh selama active — risikonya tidak sebanding; /expand cukup.
// Teks memendek di lebar sempit supaya petunjuknya tidak ikut terpotong.
function hiddenDiffMarker(hidden, avail = 80) {
  const full = `… +${copy.fmtInt(hidden)} hidden lines · /expand full diff`;
  if (full.length <= avail) return full;
  const short = `… +${copy.fmtInt(hidden)} hidden · /expand`;
  return short.length <= avail ? short : `… +${copy.fmtInt(hidden)} · /expand`;
}

// Render diff penuh tersimpan untuk slash /expand [file]: kepala per
// file (nama + +n −n) lalu semua lines berubah, format mini-diff sama
// (simbol +/− berwarna saja, syntax highlight). filter menyaring path
// persis / basename / substring. Kosong/tidak ketemu = msgs jujur.
function expandDiffText(diffs, filter, opts = {}) {
  const list = Array.isArray(diffs) ? diffs : [];
  if (!list.length) {
    return '[expand] no file changes in last turn this session — diff kept only while session runs; new session starts empty.';
  }
  let picked = list;
  const f = String(filter || '').trim();
  if (f) {
    const lf = f.toLowerCase();
    picked = list.filter(d => {
      const p = String(d.path || '');
      return p.toLowerCase() === lf || p.split('/').pop().toLowerCase() === lf || p.toLowerCase().includes(lf);
    });
    if (!picked.length) {
      return `[expand] no diff for "${f}" in last turn. Changed files: ${list.map(d => d.path).join(', ')}`;
    }
  }
  const width = Math.max(10, Math.floor(opts.width) || 80);
  // Limits total render juga ditegakkan di sini (data lama/gabungan
  // bisa melewati batas per-file): lines yang tidak tampil ditandai.
  let budget = EXPAND_MAX_LINES;
  return picked.map(d => {
    const head = `${d.path} · +${d.add} −${d.del} lines`;
    const capped = capExpandLines(d.lines || []);
    const shown = capped.lines.slice(0, Math.max(0, budget));
    budget -= shown.length;
    const hidden = (d.hidden || 0) + capped.hidden + (capped.lines.length - shown.length);
    const lines = miniDiffLines(shown, width, {
      path: d.path, syntax: opts.syntax, plain: opts.plain,
      color: opts.plain ? false : opts.color, pad: opts.pad,
    });
    if (hidden > 0 || d.truncated || capped.truncated) lines.push(`… ${copy.fmtInt(hidden)} hidden diff lines not shown${d.truncated || capped.truncated ? ' + very long lines trimmed' : ''} (/expand cap ${copy.fmtInt(EXPAND_MAX_LINES)} lines / ${copy.fmtBytes(EXPAND_MAX_BYTES)} per file)`);
    return [opts.plain ? head : C.bold(head), ...lines].join('\n');
  }).join('\n\n');
}

// Anak ringkasan satu lines untuk lines tool di pohon eksekusi, diturunkan
// dari HASIL tool (dan args/meta) — null bila tidak ada data yang layak.
// meta.oldContent: isi file sebelum write/edit (dibaca runTurn untuk undo).
// Tool failed: lines pertama msgs error (bash failed: info exit-nya).
function toolChild(name, args, result, isErr, meta = {}) {
  args = args || {};
  const res = strOrEmpty(result);
  const lines = res.split('\n').map(l => cleanTreeText(l).trim()).filter(Boolean);
  if (name === 'bash') {
    const bx = bashExit(res);
    const out = lines.filter(l => !/^\[exit\] /.test(l) && l !== '(tidak ada output)' && l !== '(no output)');
    // Cuplikan bersih satu lines: lewati pemisah/kurung JSON/lines
    // simbol saja; output panjang diringkas hitungan lines-nya.
    const clean = out.filter(l => !/^[\s=+\-_*#~.]+$/.test(l) && !/^[{}[\],]+$/.test(l));
    const last = clean[clean.length - 1];
    if (!isErr && (bx == null || bx === '0') && out.length > 6) return `${out.length} lines output`;
    if (bx != null && bx !== '0') return last ? cutLine(last, 48) + ` (exit ${bx})` : `exit ${bx}`;
    if (isErr) return lines.length ? cutLine(lines[0], 100) : null;
    return last ? cutLine(last, 60) : null;
  }
  if (isErr) return lines.length ? cutLine(lines[0], 100) : null;
  switch (name) {
    case 'write_file': {
      if (meta.oldContentUnknown) return 'old content unreadable';
      const content = strOrEmpty(args.content);
      if (meta.oldContent == null) {
        return `+${splitLines(content).length} −0 lines`;
      }
      const { add, del } = diffStat(meta.oldContent, content);
      return `+${add} −${del} lines`;
    }
    case 'edit_file': {
      if (meta.oldContentUnknown) return 'old content unreadable';
      let oldS = args.old_string === null || args.old_string === undefined ? '' : args.old_string, newS = args.new_string === null || args.new_string === undefined ? '' : args.new_string;
      const old = meta.oldContent;
      if (old != null && String(old).split(oldS).length - 1 === 1) {
        newS = replaceLiteral(String(old), oldS, newS); oldS = String(old); // literal: pola $ aman (K1)
      }
      const { add, del } = diffStat(oldS, newS);
      return `+${add} −${del} lines`;
    }
    case 'todo': {
      const items = Array.isArray(args.items) ? args.items : [];
      if (!items.length) return 'todo list cleared';
      const cur = items.find(t => t && t.status === 'in_progress');
      const done = items.filter(t => t && t.status === 'done').length;
      return `${done}/${items.length} done${cur ? ' · ◐ ' + cutLine(String(cur.text || ''), 44) : ''}`;
    }
    case 'multi_edit': {
      const entries = Array.isArray(meta.multiEdits) ? meta.multiEdits : [];
      const diag = lines.find(l => l.includes('TIDAK valid') || l.includes('RUSAK') || l.includes('INVALID') || l.includes('BROKEN'));
      if (entries.length) {
        let add = 0;
        let del = 0;
        for (const e of entries) { const d = diffStat(e.oldContent, e.newContent); add += d.add; del += d.del; }
        return `${entries.length} file · +${add} −${del} lines${diag ? ' · ⚠ diagnostics issue' : ''}`;
      }
      return diag ? '⚠ diagnostics issue' : null;
    }
    case 'read_file': {
      if (res.startsWith('[sudah dibaca') || res.startsWith('[already read')) return 'cache — not repeated';
      const m = res.match(/^\[read_file: .* lines (\d+)–(\d+)/);
      if (m) return `${Number(m[2]) - Number(m[1]) + 1} lines`;
      return `${res === '' ? 0 : res.split('\n').length} lines`;
    }
    case 'grep_search': {
      if (res.startsWith('(tidak ditemukan)') || res.startsWith('(no matches)')) return '0 matches';
      const n = lines.filter(l => !(l.startsWith('... [dipotong') || l.startsWith('... [trimmed')) && !/lines (dipotong|trimmed)/.test(l)).length;
      return `${n} matches`;
    }
    case 'glob': {
      if (res.startsWith('(tidak ada yang cocok)') || res.startsWith('(no matches)')) return '0 items';
      const n = lines.filter(l => !(l.startsWith('... [dipotong') || l.startsWith('... [trimmed')) && !/lines (dipotong|trimmed)/.test(l)).length;
      return `${n} items`;
    }
    case 'list_dir': {
      if (res.startsWith('(kosong)') || res.startsWith('(empty)')) return '0 items';
      return `${lines.length} items`;
    }
    case 'git_status': {
      const n = lines.filter(l => !l.startsWith('##')).length;
      return n ? `${n} changes` : 'clean';
    }
    case 'git_diff': {
      const n = lines.filter(l => l.startsWith('diff --git')).length;
      return n ? `${n} files changed` : null;
    }
    case 'load_skill': {
      if (res.startsWith('[skill "')) return 'cache — not repeated';
      const m = res.match(/^\[skill: ([^ (]+)/);
      const n = res === '' ? 0 : res.split('\n').length;
      return m ? `${m[1]} · ${n} lines` : `${n} lines`;
    }
    case 'list_skills': {
      if (res.startsWith('(Belum ada skill') || res.startsWith('(no skills')) return '0 skills';
      const n = lines.filter(l => /\[(global|project)\]/.test(l)).length;
      return `${n} skills`;
    }
    case 'install_skill': {
      const m = res.match(/skill "([^"]+)" (?:terpasang|installed)/);
      return m ? `installed: ${m[1]}` : null;
    }
    case 'web_search': {
      const m = res.match(/— (\d+) (?:hasil|results) via/);
      return m ? `${m[1]} results` : null;
    }
    case 'web_fetch': {
      const m = res.match(/^\[web_fetch: (\S+?)(?: — (.+?))? · ([\d.]+) (?:char|karakter)/);
      if (!m) return null;
      let host = m[1];
      try { host = new URL(m[1]).hostname; } catch {}
      return cutLine(`${m[2] || host} · ${copy.fmtInt(Number(String(m[3]).replace(/\./g, '')))} chars`, 60);
    }
    case 'ask_user': {
      const ans = askLib.askAnswerText(res);
      return ans ? cutLine(ans, 60) : null;
    }
    case 'spawn_agent': {
      const m = res.match(/^\[(?:subagent|lane [^:\]]+): ([^\]]+)\]/);
      return m ? cutLine(m[1], 60) : null;
    }
    default:
      return null;
  }
}

// Susun lines-lines pohon dari item blok tool. Item: { label, mark, dur,
// child } — label/mark/dur/child boleh sudah distyle pemanggil; fungsi ini
// murni menyusun prefix cabang. Cabang anak sejajar di bawah nama tool
// (label diawali "⚙ ", nama mulai kolom 5) supaya indent-nya terbaca
// jelas, termasuk di font HP (v0.13.1):
//   ├─ ⚙ <nama> <mark> <dur>
//   │    ╰─ <child>
//   │       <childLines…>   (mini-diff isi lines berubah, v0.21.0)
//   ╰─ ⚙ <nama> <mark> <dur>
//        ╰─ <child>
// opts.lastFinal=false: item terakhir BUKAN penutup pohon (masih ada cabang
// berikutnya dalam giliran yang sama) -> semua cabang ├─. Dipakai renderer
// satu-pohon-per-giliran (v0.15.0) saat mencetak cabang yang tertahan
// begitu cabang berikutnya datang.
// Potong string ber-ANSI ke lebar visual `width` dengan elipsis,
// utamakan batas kata (cutWord pada teks polosnya) supaya ringkasan
// perintah/anak tree tidak terbelah di tengah kata; gaya ANSI char
// yang dipertahankan ikut terbawa.
function clipStyledWord(s, width) {
  const str = String(s);
  const w = Math.floor(width);
  if (!(w > 0)) return '';
  if (visLen(str) <= w) return str;
  if (w === 1) return '…';
  const target = cutWord(strip(str), w);
  const keep = [...target].length - 1; // tanpa elipsis akhir
  let out = '', kept = 0;
  for (const it of ansiChars(str)) {
    if (kept >= keep) break;
    out += it.codes + it.ch;
    if (it.ch) kept++;
  }
  return out + '…' + (str.includes('\x1b[') ? RESET : '');
}

// Potong TENGAH string ber-ANSI (temuan 36): label tree berpath
// tidak kehilangan nama file di ekornya saat layar HP sempit.
// Kepala mempertahankan kode ANSI-nya, ekor dibuka ulang dengan
// kode active terakhir sebelum potongan.
function clipStyledMiddle(s, width) {
  const str = String(s);
  const w = Math.floor(width);
  if (!(w > 0)) return '';
  if (visLen(str) <= w) return str;
  if (w < 5) return clipStyledWord(str, w);
  const items = ansiChars(str);
  const headW = Math.ceil((w - 1) * 0.45);
  const tailW = w - 1 - headW;
  const head = [];
  let hw = 0;
  for (const it of items) {
    if (hw + (it.w || 0) > headW) break;
    head.push(it); hw += it.w || 0;
  }
  const tail = [];
  let tw = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (tw + (it.w || 0) > tailW) break;
    tail.unshift(it); tw += it.w || 0;
  }
  const render = (list) => list.map(it => it.codes + it.ch).join('');
  const hasAnsi = str.includes('\x1b[');
  return render(head) + (hasAnsi ? RESET : '') + '…' + render(tail) + (hasAnsi ? RESET : '');
}

// Ringkas run steps sejenis berurutan (v0.42.0): giliran audit 17
// steps tidak lagi dinding cabang "Run command ..." berulang.
// Run >=4 sejenis (atau >=3 bila total >10) jadi satu cabang ringkas;
// detail utuh tetap di /expand steps. Item ber-diff (write/edit)
// dan ask_user tidak pernah digabung.
const TREE_GROUP_NOUN = {
  bash: 'bash commands', read_file: 'file reads', grep_search: 'text searches',
  list_dir: 'folder lists', glob: 'file searches', web_fetch: 'page fetches',
  web_search: 'web searches', git_status: 'git status', git_diff: 'git diffs',
};
function summarizeTreeItems(items) {
  const minRun = items.length > 10 ? 3 : 4;
  const out = [];
  for (let i = 0; i < items.length;) {
    const it = items[i];
    let j = i + 1;
    if (it.name && !it.diff && it.name !== 'ask_user') {
      while (j < items.length && items[j].name === it.name && !items[j].diff) j++;
    }
    const run = items.slice(i, j);
    if (run.length >= minRun) {
      const noun = TREE_GROUP_NOUN[it.name] || copy.toolHumanName(it.name).toLowerCase();
      const totalMs = run.reduce((a, x) => a + (x.durMs || 0), 0);
      const failed = run.filter(x => x.err).length;
      out.push({
        label: `${C.yellow('⚙')} ${C.bold(`${copy.fmtInt(run.length)} ${noun}`)}`,
        mark: failed ? C.red('✗') : C.green('✓'),
        // Replay resume tidak tahu durasi steps lama: jangan
        // mengarang "total 0,0s".
        dur: run.some(x => x.durMs != null)
          ? C.dim('total ' + copy.fmtDurationMs(totalMs)) : '',
        child: C.dim((failed ? `${failed} failed · ` : '') + '/expand steps for detail'),
        name: it.name, durMs: totalMs, err: failed > 0,
      });
    } else {
      out.push(...run);
    }
    i = j;
  }
  return out;
}

// Clip tengah hanya bila path memang isi utama label/anak (token
// ber-"/" panjang & dominan); label perintah banyak kata dipotong
// di batas kata supaya programnya tetap terbaca (temuan 36).
function pathDominant(plain) {
  const words = String(plain).split(/\s+/).filter(Boolean);
  return words.some(w => w.includes('/') && w.length >= 12
    && (words.length <= 4 || w.length > String(plain).length * 0.5));
}
function formatTree(items, opts = {}) {
  const out = [];
  // opts.width (v0.23.0): lebar isi yang tersedia (inner kotak / kolom
  // terminal). Semua lines tree dipotong elipsis di batas itu — label
  // tool + anak ringkasan tidak lagi menembus border kanan di layar HP
  // sempit, dan mark ✓/✗ + durasi di ekor selalu utuh.
  const W = opts.width > 0 ? Math.floor(opts.width) : null;
  items.forEach((it, i) => {
    const last = opts.lastFinal !== false && i === items.length - 1;
    let label = it.label;
    if (W) {
      const tailVis = (it.mark ? 1 + visLen(it.mark) : 0) + (it.dur ? 1 + visLen(it.dur) : 0);
      const labelAvail = Math.max(4, W - 3 - tailVis);
      // Overview ask_user "? pertanyaan → jawaban": jawaban sesudah →
      // dipertahankan utuh, pertanyaannya yang dipotong.
      const plain = strip(label);
      const arrow = plain.indexOf(' → ');
      if (visLen(label) > labelAvail && arrow > 0) {
        const ans = plain.slice(arrow + 3);
        const headAvail = labelAvail - [...ans].length - 3;
        if (headAvail >= 8) {
          label = clipStyledWord(label, headAvail)
            + (String(label).includes('\x1b[') ? ` ${C.dim('→')} ${ans}` : ` → ${ans}`);
        } else {
          label = pathDominant(plain) ? clipStyledMiddle(label, labelAvail) : clipStyledWord(label, labelAvail);
        }
      } else {
        label = pathDominant(plain) ? clipStyledMiddle(label, labelAvail) : clipStyledWord(label, labelAvail);
      }
    }
    let line = (last ? '╰─ ' : '├─ ') + label;
    if (it.mark) line += ' ' + it.mark;
    if (it.dur) line += ' ' + it.dur;
    if (W && visLen(line) > W) line = clipStyled(line, W); // jaring pengaman lebar ekstrem
    out.push(line);
    if (it.child) {
      let child = it.child;
      if (W && visLen(child) > W - 8) {
        // Suffix "(exit N)" anak bash dipertahankan utuh, kepalanya yang
        // dipotong — info kegagalan tidak boleh ikut hilang.
        const m = strip(child).match(/^(.*) \((?:kode quit|exit) ([^)]+)\)$/);
        if (m) {
          const suffix = ` (exit ${m[2]})`;
          child = clipStyledWord(child, Math.max(4, W - 8 - [...suffix].length)) + suffix;
        } else {
          child = pathDominant(strip(child))
            ? clipStyledMiddle(child, Math.max(4, W - 8))
            : clipStyledWord(child, Math.max(4, W - 8));
        }
      }
      out.push((last ? '     ' : '│    ') + '╰─ ' + child);
    }
    // Mini-diff (v0.21.0): lines isi berubah menjorok sejajar sesudah
    // awalan anak (prefix cabang 5 + 3 spasi), sudah dirender pemanggil
    // selebar sisa kolom yang tersedia.
    if (Array.isArray(it.childLines)) {
      for (const cl of it.childLines) {
        out.push((last ? '     ' : '│    ') + '   ' + (W ? clipStyled(cl, Math.max(4, W - 8)) : cl));
      }
    }
  });
  return out;
}


// --- Animasi writing kode (v0.17.0) ---
// Saat write_file/edit_file berjalan, cabang tree sementara menampilkan
// pena berdenyut + label "writing/editing <file>" disapu gradasi +
// penghitung lines yang naik menuju total lines isi baru + bilah progres
// kecil. Tool tulis biasanya done <0,1s — animasi ini terutama
// terasa pada file besar / perangkat slow, dan tidak pernah menahan
// tool: timer render terpisah, dibersihkan di toolResult/abort.
const WRITE_TOOLS_ANIM = new Set(['write_file', 'edit_file']);
function writeLineTotal(name, args) {
  args = args || {};
  const src = name === 'write_file' ? args.content : name === 'edit_file' ? args.new_string : null;
  if (typeof src !== 'string' || src === '') return 0;
  return src.split('\n').length;
}
// Penghitung naik asimtotik menuju total: cepat di awal, meslow —
// tidak pernah melewati total, mencapai total hanya saat benar done
// (frame final diganti cabang ✓ + anak +n −n yang sebenarnya).
function writingShown(total, elapsedMs) {
  if (!total) return 0;
  const shown = Math.ceil(total * (1 - Math.exp(-Math.max(0, elapsedMs) / 500)));
  return Math.min(total, Math.max(1, shown));
}
function writingFrame(name, args, frame, elapsedMs) {
  args = args || {};
  const verb = name === 'edit_file' ? 'editing' : 'writing';
  const file = clipMiddle(String(args.path || 'file'), 28);
  const total = writeLineTotal(name, args);
  const pen = PEN_FRAMES[frame % PEN_FRAMES.length];
  const label = gradient(`${verb} ${file}`, frame);
  let tail = '';
  if (total > 0) {
    const shown = writingShown(total, elapsedMs);
    const cells = 6;
    const filled = Math.round((shown / total) * cells);
    tail = ` ${C.green('▓'.repeat(filled))}${C.dim('░'.repeat(cells - filled))} ${C.dim(`+${shown}/${total} lines`)}`;
  }
  return `${C.yellow(pen)} ${label}${tail} ${C.dim(copy.fmtDurationMs(elapsedMs))}`;
}

// Renderer linear (mode simpel — DEFAULT v0.4.0; juga pipe / run).
// Renderer TUI (lib/tui.js) mengimplementasikan interface yang sama.
class LinearRenderer {
  // bar: StatusBar (sticky) / LineStatus (Termux) dari lib/ui.js, atau null.
  // Bila bar active (mode simpel TTY), footer per-giliran 2-lines TIDAK
  // dicetak — sticky menampilkan info di bar nempel (+ fase kerja di kanan
  // bar); line mencetak satu lines status ringkas di akhir giliran.
  // opts.box: paksa mode kotak on/off (test); default dari boxEnabled(out)
  // — TTY berwarna >= 40 kolom, KEYA_NO_BOX/NO_COLOR/TERM=dumb/pipa = lama.
  constructor(out, bar = null, opts = {}) {
    this.out = out;
    this.bar = bar;
    this.box = opts.box != null ? !!opts.box : boxEnabled(out, opts.env);
    // Render markdown penuh (v0.16.0): default ON di TTY; pipa/non-TTY =
    // markdown mentah apa adanya; opts.markdown=false (config/KEYA_MARKDOWN=0)
    // = highlight ringan lama. TERM=dumb: struktur tanpa ANSI.
    this.markdown = opts.markdown !== false;
    this.syntax = opts.syntax !== false; // v0.20.0 syntax highlighting
    this._env = opts.env || process.env;
    // Mini-diff isi lines berubah di tree (v0.21.0): default ON di TTY;
    // pipa/non-TTY hanya hitungan "+n −n lines" (log scripting bersih).
    // opts.treeDiff (config/slash) menang atas env KEYA_TREE_DIFF.
    this.treeDiff = opts.treeDiff != null ? !!opts.treeDiff : this._env.KEYA_TREE_DIFF !== '0';
    // Live Trace (v0.56.0): label kata kerja + output bash mengalir.
    // Bawaan on di TTY; opts.live (config/slash) menang atas env
    // KEYA_LIVE; pipa/non-TTY tidak pernah live.
    this.live = !!out.isTTY && (opts.live != null ? !!opts.live : this._env.KEYA_LIVE !== '0');
    this._liveTail = null; // buffer tail output bash tool berjalan
    this._liveCwd = opts.cwd || null;
    const tdLines = Math.floor(Number(opts.treeDiffLines));
    this.treeDiffLines = Number.isFinite(tdLines) && tdLines >= 0 ? Math.min(tdLines, 100) : 10;
    // Diff penuh giliran terakhir untuk /expand (v0.23.0): renderer
    // dibuat per giliran di REPL, jadi store-nya dibagi pemanggil
    // (ctx session); tanpa store, renderer memegangnya sendiri.
    this.diffStore = opts.diffStore || { lastDiffs: [] };
    this._pendingDiffs = []; // perubahan giliran berjalan, commit di akhir giliran
    this.sessionStats = null; // diisi pemanggil: { total } token session
    this.getMessageCount = null; // diisi pemanggil: () => jumlah msgs non-system
    this._treeBuf = []; // item tool done segmen berjalan (v0.10.0)
    this._lastTreeLines = 0; // lines fisik cabang terakhir yang sudah tercetak live
    this._treeDetailLines = []; // detail utuh giliran ini untuk /expand steps
    this._toolLabel = null;
    this._toolT0 = null;
    this._boxOpen = false; // kotak keya giliran ini sedang terbuka (v0.12.0)
    this._turnT0 = 0;
    this._steps = 0; // steps model (request) giliran ini, untuk separator
    this._phaseTimer = null;
    this._phaseDrawn = false;
    // Fase provider jujur (v0.41.0): contacting (request terkirim,
    // belum byte) -> waiting (belum teks tampil; reasoning tersaring
    // tetap di sini) -> answering (teks pertama tampil). _waitMs =
    // akumulasi contacting+waiting giliran ini untuk separator.
    // Penghalusan v0.42.0: label tampil tenang "thinking…" selama
    // request berjalan <3s (tidak berganti contacting/waiting
    // tiap steps tool); lewat ambang itu baru "waiting provider…".
    // Timer tampil = timer giliran yang stabil, bukan per request.
    this._phaseKind = null;
    this._phaseNote = '';
    this._phaseT0 = 0;
    this._phaseLimitMs = null; // batas token pertama request ini (v0.43.0)
    this._reqT0 = 0; // awal request berjalan (ambang label tenang)
    this._waitMs = 0;
    this._slowHintShown = false;
    this._slowHintPending = false; // hint waiting tree done (tidak memotong tree)
    const slowRaw = Number(opts.slowHintMs);
    this._slowHintMs = Number.isFinite(slowRaw) && slowRaw >= 0 ? slowRaw : 15000;
    const calmRaw = Number(opts.phaseCalmMs);
    this._phaseCalmMs = Number.isFinite(calmRaw) && calmRaw >= 0 ? calmRaw : 3000;
    this._now = typeof opts.now === 'function' ? opts.now : Date.now;
    this._animOpt = opts.anim != null ? !!opts.anim : null;
    this._donePrinted = false; // kotak done giliran ini sudah dicetak
  }
  _width() { return boxWidth(this.out); }
  _ensureBox() {
    if (!this.box || this._boxOpen) return;
    this._boxOpen = true;
    this._turnT0 = this._now();
    this._steps = 0;
    this.out.write(boxTop('keya', this._width()) + '\n');
  }
  // Tulis teks (boleh multi-lines, lines terakhir boleh tanpa \n) sebagai
  // isi kotak: tiap lines dibungkus border + wrap sadar lebar. Mode lama:
  // tulis apa adanya.
  _writeContent(text) {
    if (!this.box) { this.out.write(text); return; }
    this._ensureBox();
    this._stopPhaseDraw(); // timer fase tetap hidup (bar answering/wait)
    const parts = String(text).split('\n');
    if (parts.length && parts[parts.length - 1] === '') parts.pop();
    for (const p of parts) {
      for (const l of boxContentLines(p, this._width())) this.out.write(l + '\n');
    }
  }
  // Label fase TAMPIL saat ini (tanpa timer): catatan generik saja
  // (percobaan ulang/fallback provider/model thinking) — nama
  // provider/model tidak pernah masuk label fase. Request pendek
  // (<ambang tenang) tampil satu label "thinking" apa pun fase
  // internalnya; retry/failover tetap disebut segera karena itu
  // kejadian nyata, bukan pergantian label rutin.
  _phaseLabel() {
    if (this._phaseKind === 'answering') return 'answering';
    if (!this._isWaitKind(this._phaseKind)) return 'thinking';
    const urgent = this._phaseNote.startsWith('retry') ||
      this._phaseNote === 'fallback provider';
    const reqMs = this._reqT0 ? Math.max(0, this._now() - this._reqT0) : 0;
    if (reqMs < this._phaseCalmMs && !urgent) return 'thinking';
    // Catatan "composing tool" tidak ditampilkan (berisik tiap
    // steps); reasoning/subagent/retry/failover tetap jujur disebut.
    const note = this._phaseNote === 'composing tool' ? '' : this._phaseNote;
    return note ? `waiting provider (${note})` : 'waiting provider';
  }
  // Timer tampil = lama giliran berjalan (stabil antar-request).
  _turnElapsedMs() {
    return this._turnT0 ? Math.max(0, this._now() - this._turnT0) : 0;
  }
  // Suffix batas token pertama: hanya saat label jujur waiting
  // provider tampil (request lewat ambang tenang) dan batas active.
  _limitSuffix() {
    if (!this._phaseLimitMs || !this._isWaitKind(this._phaseKind)) return '';
    if (this._phaseLabel() === 'thinking') return '';
    return ` (limit ${this._phaseLimitMs >= 1000 ? Math.round(this._phaseLimitMs / 1000) + 's' : this._phaseLimitMs + ' ms'})`;
  }
  // Timer fase: saat waiting provider dengan batas active, yang
  // ditampilkan lama request INI waiting (jujur terhadap batas),
  // bukan timer giliran yang bisa sudah jauh lebih besar karena
  // steps tool sebelumnya. Selain itu timer giliran stabil.
  _phaseElapsedMs() {
    if (this._limitSuffix() && this._reqT0) {
      return Math.max(0, this._now() - this._reqT0);
    }
    return this._turnElapsedMs();
  }
  _isWaitKind(kind) { return kind === 'contacting' || kind === 'waiting'; }
  // Animasi fase mengikuti stream renderer ini (bukan stdout global):
  // pipa/NO_COLOR/TERM=dumb/KEYA_NO_ANIM = bersih tanpa frame/hint.
  _animOk() {
    if (!(this.out && this.out.isTTY)) return false;
    if ('NO_COLOR' in this._env || this._env.TERM === 'dumb' ||
        this._env.KEYA_NO_ANIM === '1') return false;
    // Bawaan mengikuti gerbang global lama (stdout TTY); opts.anim
    // eksplisit hanya untuk renderer ber-out bukan stdout (tes).
    return this._animOpt != null ? this._animOpt : animEnabled();
  }
  // Total provider wait giliran ini termasuk segmen berjalan.
  _waitTotalMs() {
    return this._waitMs + (this._isWaitKind(this._phaseKind)
      ? Math.max(0, this._now() - this._phaseT0) : 0);
  }
  _closeWaitSegment() {
    if (this._isWaitKind(this._phaseKind)) {
      this._waitMs += Math.max(0, this._now() - this._phaseT0);
    }
  }
  // Transisi fase dari transport/agent. Kind sama (mis. waiting ->
  // waiting+reasoning, contacting failover -> contacting request
  // cadangan) TIDAK me-reset timer fase; catatan baru menggantikan
  // catatan lama, info kosong mempertahankan catatan yang ada.
  providerPhase(kind, info = {}) {
    if (!['contacting', 'waiting', 'answering'].includes(kind)) return;
    const note = info.attempt ? `retry ${info.attempt}/${info.maxRetries || '?'}`
      : info.failover ? 'fallback provider'
      : info.reasoning ? 'model thinking'
      : info.composingTool ? 'composing tool'
      : info.subagent ? 'subagent working' : '';
    if (this._isWaitKind(kind) && !this._reqT0) this._reqT0 = this._now();
    if ('firstTokenLimitMs' in info) {
      this._phaseLimitMs = info.firstTokenLimitMs > 0 ? info.firstTokenLimitMs : null;
    }
    if (kind === this._phaseKind) {
      if (note) this._phaseNote = note;
      this._phaseTick();
      return;
    }
    this._closeWaitSegment();
    this._phaseKind = kind;
    this._phaseNote = note;
    this._phaseT0 = this._now();
    if (kind === 'answering') {
      this._reqT0 = 0;
      // Teks mulai tampil: spinner in-box stopped, konten yang
      // berbicara; status bar tetap menunjukkan answering + timer.
      this._stopPhaseDraw();
      if (this.spinner) this.spinner.stop();
    } else if (!this.box && this.spinner) {
      this.spinner.text = this._phaseLabel() + this._limitSuffix() + '…';
    }
    this._ensurePhaseTimer();
    this._phaseTick();
  }
  _ensurePhaseTimer() {
    if (this._phaseTimer) return;
    if (!this._animOk()) return;
    if (!this.box && !(this.bar && this.bar.active) && !(this.spinner && this.spinner.timer)) return;
    this._phaseTimer = setInterval(() => this._phaseTick(), 150);
    if (this._phaseTimer.unref) this._phaseTimer.unref();
  }
  // Cetak petunjuk provider slow yang tertahan: hanya saat tidak
  // ada cabang tree yang waiting flush (sesudah tree done),
  // supaya lines hint tidak pernah menyelinap di tengah tree.
  _printSlowHint() {
    if (!this._slowHintPending || !this._animOk()) return;
    if (this._treeBuf && this._treeBuf.length) return;
    this._slowHintPending = false;
    const hint = this.box && this._width() < 52
      ? 'provider slow · Ctrl+C · /models'
      : 'provider slow — Ctrl+C cancel, /models switch model';
    this._stopPhaseDraw();
    if (this.box) this._writeContent(C.dim(hint) + '\n');
    else {
      if (this.spinner) this.spinner.stop();
      this.out.write(wrapBlock(C.dim(hint), this.out.columns || cliWidth() || undefined) + '\n');
      if (this.spinner && this._phaseKind && this._phaseKind !== 'answering') {
        this.spinner.text = this._phaseLabel() + this._limitSuffix() + '…'; this.spinner.start();
      }
    }
  }
  _phaseTick() {
    if (!this._phaseKind) return;
    const el = copy.fmtDurationMs(this._phaseElapsedMs());
    // Petunjuk lembut sekali per giliran bila provider wait lewat
    // ambang: selama tree masih berjalan hint hanya pendamping di
    // status bar; lines permanennya dicetak sesudah tree done.
    if (this._isWaitKind(this._phaseKind) && !this._slowHintShown &&
        this._waitTotalMs() > this._slowHintMs && this._animOk()) {
      this._slowHintShown = true;
      this._slowHintPending = true;
      this._printSlowHint(); // langsung bila tidak ada tree tertahan
    }
    if (!this.box && this.spinner && this._phaseKind !== 'answering') {
      this.spinner.text = this._phaseLabel() + this._limitSuffix() + '…';
    }
    if (this.box && this._phaseKind !== 'answering' && this._animOk()) {
      this._ensureBox();
      const f = (this._phaseFrame = (this._phaseFrame || 0) + 1);
      // Label dipendekkan supaya timer TIDAK terpotong di HP:
      // catatan dibuang dulu, lalu kata provider, timer selalu utuh.
      const inner = this._width() - 4;
      const suffix = this._limitSuffix();
      const room = inner - 2 - 1 - el.length - suffix.length; // frame, spasi, timer, batas
      const dots = '.'.repeat(1 + (f % 3));
      let label = this._phaseLabel() + dots;
      if (label.length > room) label = this._phaseLabel() + '…';
      if (label.length > room) {
        const short = this._phaseLabel().startsWith('thinking') ? 'thinking' : 'waiting';
        label = short === 'waiting' ? 'waiting provider…' : 'thinking…';
        if (label.length > room) label = short + '…';
      }
      const content = `${C.cyan(FRAMES[f % FRAMES.length])} ${gradient(label, f)} ${C.dim(el + suffix)}`;
      this.out.write('\r\x1b[K' + boxContentLines(content, this._width())[0]);
      this._phaseDrawn = true;
    }
    this._barPhase(this._phaseLabel() + ' ' + el + this._limitSuffix() +
      (this._slowHintPending ? ' · provider slow · Ctrl+C · /models' : ''));
  }
  _stopPhaseDraw() {
    if (this._phaseDrawn) { this._phaseDrawn = false; this.out.write('\r\x1b[K'); }
  }
  // Spinner fase in-place DI DALAM kotak (label fase + timer per
  // fase): satu lines sementara berbordir, dibersihkan sebelum
  // konten ditulis. Label string lama tetap diterima (kompat).
  _startPhase(label) {
    if (label && !this._phaseKind) {
      this._phaseKind = 'waiting';
      this._phaseNote = '';
      this._phaseT0 = this._now();
      if (!this._reqT0) this._reqT0 = this._now();
    }
    this._ensurePhaseTimer();
    this._phaseTick();
  }
  _stopPhase() {
    if (this._phaseTimer) { clearInterval(this._phaseTimer); this._phaseTimer = null; }
    this._stopPhaseDraw();
  }
  // Akhiri fase provider (tool mulai/giliran done): segmen wait
  // ditutup ke akumulasi, timer stopped.
  _endProviderPhase() {
    this._closeWaitSegment();
    this._phaseKind = null;
    this._phaseNote = '';
    this._phaseLimitMs = null;
    this._reqT0 = 0;
    this._stopPhase();
  }
  // Tutup kotak keya + cetak kotak done melengkung (v0.24.4):
  // judul "done/stopped · Xs · n steps" terpusat di border atas,
  // isi "model · provider · session N msgs · total N token" terpusat di dalam.
  // Sekali per giliran (jalur sukses lewat usage(), failed/cancel lewat
  // setStatus('idle')) — mode tanpa kotak/pipa kotak yang sama.
  _closeBox(kind, extra = {}, info = {}) {
    if (this._donePrinted) return;
    this._donePrinted = true;
    this._stopPhase();
    this._flushTree();
    if (this.box && this._boxOpen) {
      this._boxOpen = false;
      this.out.write(boxBottom(this._width()) + '\n');
    }
    const durationMs = extra.durationMs != null ? extra.durationMs : this._turnElapsedMs();
    const steps = extra.steps != null ? extra.steps : this._steps;
    const barInfo = (this.bar && this.bar.info) || {};
    let messages = info.messages;
    if (messages == null && this.getMessageCount) { try { messages = this.getMessageCount(); } catch {} }
    if (messages == null) messages = barInfo.messages;
    const total = info.total != null ? info.total
      : (this.sessionStats && this.sessionStats.total != null ? this.sessionStats.total : barInfo.total);
    const w = this.box ? this._width() : Math.max(10, Math.min(72, this.out.columns || cliWidth() || 72));
    this.out.write(turnDoneBox({
      kind, durationMs, steps,
      waitMs: extra.waitMs != null ? extra.waitMs : this._waitTotalMs(),
      model: info.model || this._model || barInfo.model || '-',
      provider: info.provider || barInfo.provider || null,
      messages, total: total || 0,
      budgetRemaining: this.tokenBudget ? Math.max(0, this.tokenBudget - (total || 0)) : null,
    }, w) + '\n');
  }
  // Retry provider (v0.42.0): SATU lines status yang diperbarui
  // (label fase "waiting provider (retry n/m)" + status bar),
  // bukan lines permanen baru tiap percobaan yang memotong tree.
  // Di pipa/non-animasi tetap tercatat ringkas satu lines per coba.
  retryNote(info = {}) {
    const text = `provider hiccup${info.status ? ' (HTTP ' + info.status + ')' : ' (network)'} — retry ${info.attempt}/${info.maxRetries} in ${copy.fmtDurationMs(info.delayMs || 0)}`;
    if (this._animOk()) {
      this._phaseNote = `retry ${info.attempt}/${info.maxRetries}`;
      this._barPhase(text);
      this._phaseTick();
    } else {
      this.out.write(wrapBlock(C.dim('[' + text + ']'), this.out.columns || cliWidth() || undefined) + '\n');
    }
  }
  // Catatan sistem di tengah giliran (mis. batas 25 steps): di dalam
  // kotak bila mode kotak, format lama bila tidak.
  note(text) {
    this.flushTree(true); // cabang tertahan jadi ╰─ sebelum catatan sistem
    if (this.box) this._writeContent(C.dim('[' + text + ']') + '\n');
    else this.out.write(wrapBlock(C.dim('[' + text + ']'), this.out.columns || cliWidth() || undefined) + '\n');
  }
  _barPhase(phase) { if (this.bar && this.bar.active) this.bar.setPhase(phase); }
  _barSync() {
    if (!this.bar || !this.bar.active) return;
    const patch = {};
    if (this.sessionStats) {
      patch.total = this.sessionStats.total;
      patch.budgetRemaining = this.tokenBudget
        ? Math.max(0, this.tokenBudget - (this.sessionStats.total || 0)) : null;
    }
    if (this.getMessageCount) { try { patch.messages = this.getMessageCount(); } catch {} }
    this.bar.update(patch);
  }
  get lastDiffs() { return this.diffStore.lastDiffs || []; }
  // Akhir giliran: perubahan giliran ini jadi "diff terakhir" untuk
  // /expand; giliran tanpa perubahan tidak menimpa yang sebelumnya.
  _commitDiffs() {
    if (this._pendingDiffs.length) {
      this.diffStore.lastDiffs = this._pendingDiffs;
      this._pendingDiffs = [];
    }
  }
  setStatus(s) {
    if (s === 'thinking') {
      this._donePrinted = false; this._turnT0 = this._now(); this._steps = 0;
      this._waitMs = 0; this._slowHintShown = false; this._slowHintPending = false;
      this._phaseKind = null; this._phaseNote = ''; this._reqT0 = 0; this._stopPhase();
      this._treeDetailLines = [];
      this._commitDiffs(); this._ensureBox(); this._barPhase('thinking');
    }
    else if (s === 'idle') {
      this._commitDiffs();
      // Giliran failed/cancel: kotak ditutup rapi + separator "stopped"
      // (jalur sukses menutup lewat usage() dengan "done").
      this._stopToolAnim();
      this._endProviderPhase();
      this._closeBox('stopped');
      this._flushTree();
      this._barPhase(null);
    }
  }
  // Baris tree untuk sekumpulan item (mini-diff dirender di sini,
  // lebar terminal saat gambar yang berlaku) + detail utuh tanpa
  // mini-diff untuk /expand steps. summarize hanya untuk jalur
  // non-interactive (pipa) dan replay resume — di TTY tiap steps
  // tampil individual live, pengelompokan tidak boleh menyembunyikan
  // atau menahan eksekusi (penegasan pengguna 26 Des 19:32).
  _treeLines(items, final, summarize = false) {
    const innerW = this.box ? this._width() - 4 : (this.out.columns || cliWidth() || 80);
    const avail = innerW - 8;
    const plain = !!('NO_COLOR' in this._env || this._env.TERM === 'dumb' || !this.out.isTTY);
    const rendered = items.map(it => {
      if (!it.diff) return it;
      const raw = it.diff.hidden > 0
        ? [...it.diff.lines, hiddenDiffMarker(it.diff.hidden, Math.max(4, avail))]
        : it.diff.lines;
      return {
        ...it,
        childLines: miniDiffLines(raw, Math.max(4, avail), {
          path: it.diff.path, syntax: this.syntax, plain,
          color: plain ? false : undefined,
        }),
      };
    });
    const detail = formatTree(
      rendered.map(it => ({ ...it, childLines: undefined })),
      { lastFinal: true, width: innerW }).map(l => strip(l));
    const shown = summarize ? summarizeTreeItems(rendered) : rendered;
    const lines = formatTree(shown, { lastFinal: final, width: innerW });
    return { lines, detail };
  }
  _writeTreeLines(lines) {
    if (this.box) this._writeContent(lines.join('\n') + '\n');
    else for (const l of lines) this.out.write(l + '\n');
  }
  // Progres live (kembali seperti sebelum v0.42.0): cabang tool yang
  // baru done DICETAK PERMANEN saat itu juga — terlihat bertambah
  // satu-satu di scrollback selama giliran berjalan, dan tetap
  // terlihat di atas spinner waiting provider sesudahnya. Dulu
  // (v0.42.0) cabang ditahan di buffer demi pengelompokan akhir,
  // sehingga sesudah izin bash layar cuma animasi thinking.
  _printTreeItem(item) {
    const { lines } = this._treeLines([item], false);
    this._writeTreeLines(lines);
    this._lastTreeLines = lines.length;
    // Geometri saat cabang tercetak (temuan 46): finalisasi redraw
    // naik sejumlah lines ini — hanya sah bila lebar/tinggi tidak
    // berubah sejak itu (keyboard HP buka-tutup mengubah rows dan
    // wrap, redraw buta menimpa lines yang salah).
    this._lastTreeGeom = `${this.out.columns || 0}x${this.out.rows || 0}`;
    item._printed = true;
  }
  // Finalisasi segmen: cabang terakhir yang sudah tercetak live
  // sebagai ├─ diubah di tempat jadi ╰─ (redraw hanya lines cabang
  // itu, kursor sedang di lines spinner tepat di bawahnya).
  _finalizeLastTreeItem(item) {
    if (!item || !item._printed || !this._lastTreeLines) return;
    if (!this.out.isTTY || this._env.TERM === 'dumb') return;
    if (this._lastTreeLines > Math.max(2, (this.out.rows || 24) - 2)) return;
    // Resize sejak cabang tercetak (keyboard HP): jumlah lines
    // fisik di layar tidak lagi sama — jangan redraw buta ke atas.
    // Cabang tetap ├─ apa adanya; isi steps tidak hilang.
    if (this._lastTreeGeom &&
        this._lastTreeGeom !== `${this.out.columns || 0}x${this.out.rows || 0}`) return;
    const { lines } = this._treeLines([item], true);
    const old = this._lastTreeLines;
    let s = `\x1b[${old}A`;
    for (const l of lines) {
      s += '\r\x1b[K' + (this.box ? boxContentLines(l, this._width())[0] : l) + '\n';
    }
    if (old > lines.length) {
      const extra = old - lines.length;
      for (let i = 0; i < extra; i++) s += '\r\x1b[K\n';
      s += `\x1b[${extra}A`;
    }
    this.out.write(s);
  }
  // Segmen berakhir (teks/catatan/prompt eksternal/akhir giliran):
  // detail utuh masuk /expand steps, cabang terakhir jadi ╰─.
  // Di pipa/non-TTY cabang belum tercetak: pohon ringkas lahir
  // sekali di sini, log scripting tetap bersih.
  flushTree(final = false) {
    if (!this._treeBuf || !this._treeBuf.length) {
      if (final) this._printSlowHint();
      return;
    }
    const items = this._treeBuf;
    this._treeBuf = [];
    const unprinted = items.filter(it => !it._printed);
    const { lines, detail } = this._treeLines(items, final, unprinted.length === items.length);
    this._treeDetailLines.push(...detail);
    if (this.diffStore) this.diffStore.lastTree = [...this._treeDetailLines];
    this._stopPhaseDraw();
    this._stopToolAnim();
    if (unprinted.length === items.length) {
      this._writeTreeLines(lines);
    } else if (final) {
      this._finalizeLastTreeItem(items[items.length - 1]);
    }
    this._lastTreeLines = 0;
    // Hint provider slow yang tertahan lahir SESUDAH tree done,
    // tidak pernah di antara cabang-cabangnya.
    if (final) this._printSlowHint();
  }
  _flushTree() { this.flushTree(true); }
  beginResponse() {
    // Cabang tertahan TIDAK diflush final di sini: steps berikut bisa
    // berisi tool lagi (cabang itu jadi ├─) atau teks (text() flush ╰─).
    this._stopToolAnim();
    this._ensureBox();
    this._steps++;
    if (!this.markdown) {
      this.md = new Markdown({
        gutter: !this.box,
        syntax: this.syntax,
        width: () => this.box ? this._width() - 4 : Math.max(20, (this.out.columns || cliWidth() || 80) - LABEL_W),
      });
    }
    else if (!this.out.isTTY) this.md = new RawStream({ gutter: !this.box });
    else {
      this.md = new MarkdownStream({
        gutter: !this.box,
        syntax: this.syntax,
        color: ('NO_COLOR' in this._env || this._env.TERM === 'dumb') ? false : undefined,
        // Lebar wrap mengikuti kotak (inner) / terminal dikurangi gutter;
        // fungsi supaya resize di tengah giliran ikut lines berikutnya.
        width: () => this.box ? this._width() - 4 : Math.max(20, (this.out.columns || cliWidth() || 80) - LABEL_W),
      });
    }
    this.printed = false;
    // Request berikutnya (termasuk sesudah tool) kembali ke fase
    // internal contacting; label tampil tetap tenang "thinking…"
    // selama request ini <3s (v0.42.0).
    this._closeWaitSegment();
    this._phaseKind = null; this._phaseNote = ''; this._phaseLimitMs = null; this._reqT0 = 0;
    if (!this.box) {
      if (this.spinner) this.spinner.stop();
      this.spinner = new Spinner('thinking…'); this.spinner.start();
    }
    this.providerPhase('contacting', {});
  }
  text(t) {
    if (!this.printed && String(t).trim()) {
      // Teks bermakna pertama (temuan 45): spasi/newline pembuka
      // tidak mengunci fase 'answering' dan tidak memfinalisasi tree.
      // Teks jawaban mulai: segmen tree berakhir, cabang tertahan
      // jadi ╰─ SEBELUM teks (urutan teks vs tree tidak tertukar).
      this.flushTree(true);
      this.providerPhase('answering', {});
      this.printed = true;
    }
    const rendered = this.md.push(t);
    if (rendered) this._writeContent(rendered);
  }
  endResponse() {
    this._stopToolAnim();
    if (this.spinner) this.spinner.stop();
    this._stopPhaseDraw();
    const tail = this.md ? this.md.flush() : '';
    if (tail) { this._writeContent(tail + (this.box ? '\n' : '')); this.printed = true; }
    if (this.printed && !this.box) this.out.write('\n');
  }
  // Fallback: content kosong tapi reasoning ada -> reasoning jadi jawaban,
  // diberi label jelas. Dipanggil sebelum endResponse().
  reasoningFallback(text) {
    this.flushTree(true);
    this.providerPhase('answering', {});
    const lines = sanitizeTerminalText(text).trim().split('\n'); // ESC/OSC reasoning tidak lolos
    if (this.box) {
      lines.forEach((l, i) => this._writeContent((i === 0 ? C.dim('(reasoning) ') : '') + l + '\n'));
    } else {
      lines.forEach((l, i) => {
        const g = i === 0 ? assistantLabel() : ' '.repeat(LABEL_W);
        this.out.write(g + (i === 0 ? C.dim('(reasoning) ') : '') + l + '\n');
      });
    }
    this.printed = true;
  }
  // Tree eksekusi live: tool mulai -> lines jalan spinner in-place
  // (prefix cabang "├─ ", label + timer); tool done -> cabang
  // permanen ✓/✗ + durasi + cuplikan dicetak saat itu juga, terlihat
  // bertambah satu-satu selama giliran berjalan. Bila tool butuh izin
  // (willAsk), segmen steps sebelumnya difinalisasi dulu, prompt
  // izin mengumumkan tool-nya, animasi jalan lewat toolExec() setelah
  // izin diberikan — lines izin tidak pernah tertimpa.
  // Label steps: Live Trace = kata kerja + target ("editing
  // lib/agent.js"); mati = nama tool manusiawi + ringkasan lama.
  _stepLabel(name, args, opts = {}) {
    if (this.live) {
      const text = liveTrace.liveLabel(name, args, { cwd: opts.cwd || this._liveCwd, phase: opts.phase });
      return `${C.yellow('⚙')} ${C.bold(cleanTreeText(text))}`;
    }
    const b = briefArgs(name, args);
    return `${C.yellow('⚙')} ${C.bold(copy.toolHumanName(name))}${b ? ' ' + C.dim(b) : ''}`;
  }
  // Output bash mengalir (Live Trace): lines lengkap tampil saat
  // tiba, tail terbatas maks 12 lines per perintah, dibungkus/
  // dipotong lebar HP. Pipa/live mati = diam (ringkasan akhir saja).
  toolOutput(chunk) {
    if (!this.live || !this.out.isTTY) return;
    if (!this._liveTail) this._liveTail = liveTrace.createTail();
    const lines = this._liveTail.push(chunk);
    if (!lines.length) return;
    this._stopToolAnim();
    const width = this.box ? this._width() - 4 : (this.out.columns || cliWidth() || 80);
    for (const line of lines) {
      const content = clipStyledWord(`│ ${C.dim(cleanTreeText(line))}`, width);
      if (this.box) this._writeContent(content + '\n');
      else this.out.write(content + '\n');
    }
    this._lastTreeLines = 0; // lines output di bawah cabang terakhir
    if (this._toolAnim) { const t0 = this._toolT0; this._startToolAnim(); if (t0) this._toolT0 = t0; }
  }
  toolStart(name, args, opts = {}) {
    this._stopToolAnim();
    this._endProviderPhase(); // lines spinner fase bersih sebelum kotak izin/tool
    this._ensureBox();
    // Prompt izin/pertanyaan eksternal akan writing di bawah steps
    // yang sudah tercetak: finalisasi segmen dulu (cabang terakhir
    // jadi ╰─) supaya redraw final tidak menimpa kotak izin.
    if (opts.willAsk && this._treeBuf.length) this.flushTree(true);
    this._barPhase(opts.phase || (opts.willAsk ? 'waiting permission' : 'exec'));
    this._toolLabel = this._stepLabel(name, args, opts);
    this._liveTail = null;
    this._toolName = name;
    this._toolArgs = args || {};
    this._toolAnim = false;
    this._toolDeferred = false;
    this._toolT0 = null;
    if (opts.willAsk) { this._toolDeferred = true; return; }
    if (this._animOk()) this._startToolAnim();
    else this._toolT0 = Date.now();
  }
  // Tool paralel/lane swarm mulai (v0.51.0 temuan 17): batch dulu
  // jalan SEBELUM toolStart loop sekuensial, jadi layar tetap
  // "waiting provider" selama eksekusi dan durasi cabang ~0.
  // Sekarang tiap tool/lane mengumumkan mulai SAAT itu juga
  // (lines permanen redup), cabang hasil menyusul dengan durasi
  // nyata lewat meta.durationMs di toolResult.
  toolStartLive(name, args, opts = {}) {
    this._stopToolAnim();
    this._endProviderPhase();
    this._ensureBox();
    this._barPhase(opts.phase || 'exec');
    const label = this._stepLabel(name, args, opts);
    const line = `├─ ${label} ${C.dim('… running')}`;
    const content = clipStyledWord(line, this.box ? this._width() - 4 : (this.out.columns || cliWidth() || 80));
    if (this.box) this._writeContent(content + '\n');
    else this.out.write(content + '\n');
    // Baris mulai tercetak sesudah cabang terakhir: cabang itu tidak
    // lagi tepat di atas kursor, jangan di-redraw jadi ╰─.
    this._lastTreeLines = 0;
  }
  toolExec() {
    this._barPhase('exec');
    // Hanya untuk jalur willAsk (animasi memang belum mulai). Bila animasi
    // sudah jalan dari toolStart, JANGAN start lagi — interval ganda akan
    // meng-orphan interval pertama (tidak pernah stopped).
    if (!this._toolDeferred) return;
    this._toolDeferred = false;
    if (!this._toolLabel) return;
    if (this._animOk()) this._startToolAnim();
    else this._toolT0 = Date.now();
  }
  _startToolAnim() {
    this._stopToolAnim();
    this._toolT0 = Date.now();
    this._toolFrame = 0;
    this._toolAnim = true;
    const writing = WRITE_TOOLS_ANIM.has(this._toolName);
    const tick = () => {
      const elapsedMs = Date.now() - this._toolT0;
      const el = copy.fmtDurationMs(elapsedMs);
      const f = this._toolFrame++;
      // v0.17.0: write/edit = animasi writing (pena + penghitung lines);
      // tool lain = spinner generik seperti sebelumnya.
      const rawContent = writing
        ? `├─ ${writingFrame(this._toolName, this._toolArgs, f, elapsedMs)}`
        : `├─ ${this._toolLabel} ${C.cyan(FRAMES[f % FRAMES.length])} ${C.dim(el)}`;
      // Baris animasi satu lines fisik: clip ke lebar isi, jangan wrap
      // menembus border (label bash panjang, v0.23.0).
      const content = clipStyledWord(rawContent, this.box ? this._width() - 4 : (this.out.columns || cliWidth() || 80));
      // Mode kotak: lines spinner tool juga di dalam kotak (border utuh).
      if (this.box) this.out.write('\r\x1b[K' + boxContentLines(content, this._width())[0]);
      else this.out.write(`\r\x1b[K${content}`);
      this._toolAnimDrawn = true;
      this._barPhase(writing
        ? `${this._toolName === 'edit_file' ? 'editing' : 'writing'} ${cutWord(String((this._toolArgs || {}).path || 'file'), 20)} ${el}`
        : 'exec ' + el);
    };
    tick();
    this._toolTimer = setInterval(tick, 150);
  }
  _stopToolAnim() {
    if (this._toolTimer) { clearInterval(this._toolTimer); this._toolTimer = null; }
    // Baris animasi sementara selalu dibersihkan saat stopped (done/
    // failed/abort) — tidak ada sisa frame writing di scrollback.
    if (this._toolAnimDrawn) { this._toolAnimDrawn = false; this.out.write('\r\x1b[K'); }
  }
  toolResult(name, result, isErr, args, meta = {}) {
    // Sisa lines parsial output bash + ringkasan lines tersembunyi.
    if (this._liveTail && this.live && this.out.isTTY) {
      const rest = this._liveTail.flush();
      const width = this.box ? this._width() - 4 : (this.out.columns || cliWidth() || 80);
      this._stopToolAnim();
      for (const line of rest) {
        const content = clipStyledWord(`│ ${C.dim(cleanTreeText(line))}`, width);
        if (this.box) this._writeContent(content + '\n');
        else this.out.write(content + '\n');
      }
      const st = this._liveTail.stats();
      if (st.hidden > 0) {
        const note = clipStyledWord(`│ ${C.dim(`… +${st.hidden} more output lines (summary below)`)}`, width);
        if (this.box) this._writeContent(note + '\n');
        else this.out.write(note + '\n');
      }
      if (rest.length || st.hidden > 0) this._lastTreeLines = 0;
    }
    this._liveTail = null;
    const wasAnim = this._toolAnim;
    this._stopToolAnim();
    this._toolAnim = false;
    let label = this._toolLabel;
    if (!label && meta && meta.live) label = this._stepLabel(name, args || {}, meta);
    // Durasi nyata eksekusi paralel/lane (temuan 17) menang atas
    // timer loop sekuensial yang baru mulai saat hasil dicetak.
    const durMs = meta && Number.isFinite(meta.durationMs)
      ? Math.max(0, meta.durationMs)
      : (this._toolT0 ? Date.now() - this._toolT0 : null);
    const dur = durMs != null ? copy.fmtDurationMs(durMs) : null;
    this._toolLabel = null;
    this._toolT0 = null;
    this._toolDeferred = false;
    if (!label) {
      // Tanpa toolStart (jalur tak terduga): perilaku lama, langsung cetak.
      const firstLine = String(result).split('\n')[0].slice(0, 100);
      this._writeContent((isErr ? C.red('  → ' + firstLine) : C.dim('  → ' + firstLine)) + '\n');
    } else {
      // Baris spinner in-place dibersihkan tanpa newline; lines permanennya
      // lahir nanti sebagai bagian pohon saat blok diflush.
      if (wasAnim) this.out.write('\r\x1b[K');
      // bash exit != 0 tidak terdeteksi isErr (runBash tidak melempar) —
      // untuk tampilan pohon, cabang itu failed (✗) sesuai kenyataan.
      const bx = name === 'bash' ? bashExit(result) : null;
      const effErr = isErr || (bx != null && bx !== '0');
      let child = toolChild(name, args || this._toolArgs || {}, result, effErr, meta);
      if (this.live && name === 'bash' && !effErr) {
        const cd = liveTrace.detectCd((args || this._toolArgs || {}).command, this._liveCwd);
        if (cd && !cd.only) child = `cd ${cd.display}${child ? ' · ' + child : ''}`;
      }
      // ask_user (v0.22.0): kotak tanya menyusut jadi ringkasan satu lines
      // di tree "? <pertanyaan> → <jawaban>" (bukan cabang ⚙ + anak).
      let itemLabel = label;
      if (name === 'ask_user' && !effErr) {
        const q = cutWord(String((args || this._toolArgs || {}).question || ''), 44);
        const ans = askLib.askAnswerText(result);
        itemLabel = `${C.boldYellow('?')} ${q} ${C.dim('→')} ${ans ? cutWord(ans, 44) : '?'}`;
        child = null;
      }
      // Mini-diff hanya untuk write/edit yang benar-benar berhasil di
      // TTY (failed/denied izin/pipa = hitungan saja, v0.21.0).
      const diff = (!effErr && this.treeDiff && this.out.isTTY)
        ? treeDiffData(name, args || this._toolArgs || {}, meta, this.treeDiffLines)
        : null;
      // Diff penuh untuk /expand disimpan terlepas dari toggle
      // mini-diff/TTY; file yang sama diubah lagi dalam satu giliran
      // digabung jadi satu entri (lines + hitungan menumpuk).
      if (!effErr && ['write_file', 'edit_file', 'multi_edit'].includes(name)) {
        for (const full of expandDiffDataList(name, args || this._toolArgs || {}, meta)) {
          const prev = this._pendingDiffs.find(d => d.path === full.path);
          if (prev) mergeExpandDiff(prev, full);
          else this._pendingDiffs.push(full);
        }
      }
      const item = {
        label: itemLabel,
        mark: effErr ? C.red('✗') : C.green('✓'),
        dur: dur ? C.dim(dur) : null,
        child: child ? C.dim(child) : null,
        diff,
        name, err: effErr,
        durMs: durMs || 0,
      };
      this._treeBuf.push(item);
      // TTY: cabang done langsung tercetak permanen (progres live
      // satu-satu); pipa waiting flush ringkas di akhir segmen.
      if (this.out.isTTY) this._printTreeItem(item);
    }
    this._toolArgs = null;
    // Pemulihan: gambar ulang status bar setelah tool done (bila
    // output tool sempat mengacaukan lines terakhir). Fase provider
    // berikutnya lahir di beginResponse (contacting provider).
    if (this.bar && this.bar.active) { this.bar.setPhase(null); this.bar.draw(); }
  }
  usageDelta(u) {
    if (u) this._lastUsage = u;
    this._barSync(); // usage masuk per respons -> bar ikut ter-update live
  }
  async usage(u, cfg, extra = {}) {
    this._model = cfg.model;
    this._endProviderPhase();
    this._commitDiffs(); // diff giliran ini siap di-/expand sesudah giliran
    this._flushTree(); // blok tool terakhir giliran ini lahir sebelum kotak done
    // Kotak done melengkung (v0.24.4) menggantikan pill + lines status
    // lama di SEMUA mode (kotak/tanpa kotak/pipa/bar): judul done di
    // border atas, isi model · provider · session · total token, semua
    // terpusat. Baris status LineStatus tidak lagi dicetak per giliran —
    // mode tetap terlihat di banner + status startup + sticky bar.
    this._closeBox('done', extra, {
      model: cfg.model || '-',
      provider: cfg.provider || null,
      messages: extra.messageCount,
      total: extra.sessionTotal != null ? extra.sessionTotal
        : (this.sessionStats && this.sessionStats.total != null ? this.sessionStats.total
          : ((u && u.total_tokens) || (this._lastUsage && this._lastUsage.total_tokens) || 0)),
    });
    if (this.bar && this.bar.active) {
      this.bar.update({
        provider: cfg.provider || '-',
        model: cfg.model || '-',
        messages: extra.messageCount != null ? extra.messageCount : this.bar.info.messages,
        total: extra.sessionTotal != null ? extra.sessionTotal : this.bar.info.total,
        phase: null,
      });
    }
  }
}

module.exports = { LinearRenderer, briefArgs, cutWord, diffStat, bashExit, toolChild, treeDiffData, expandDiffData, expandDiffDataList, expandDiffText, mergeExpandDiff, capExpandLines, EXPAND_MAX_LINES, EXPAND_MAX_BYTES, hiddenDiffMarker, clipStyledWord, clipStyledMiddle, splitLines, formatTree, summarizeTreeItems, writingFrame, writeLineTotal, writingShown };
