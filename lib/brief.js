'use strict';
const copy = require('./copy');
const { sanitizeTerminalText } = require('./frontmatter');
const { clipPlain, stringWidth } = require('./width');
// Ringkasan argumen tool satu baris — SATU implementasi (v0.32.0)
// untuk tree mode simpel (lib/agent-render.js) dan panel dashboard
// (lib/tui.js); sebelumnya dua salinan yang perlahan menyimpang.
// opts: { max=44, middle=false } — middle: potong tengah (dashboard),
// selain itu potong di batas kata (tree). Lebar dihitung visual
// (CJK/emoji, lib/width.js), bukan jumlah code unit.
// Tidak pernah "{}" kosong: list_dir tanpa path -> ".", tool tanpa
// argumen bermakna -> '' (pemanggil tidak menampilkan kurung).
function briefValue(name, args, opts = {}) {
  args = args || {};
  let v;
  if (name === 'bash') {
    v = String(args.command || '');
    // Awalan "cd <dir> &&" bukan isi perintahnya — ringkasan mulai
    // dari program yang bermakna (detail penuh tetap di kotak izin).
    let prev;
    do { prev = v; v = v.replace(/^\s*cd\s+(?:"[^"]+"|'[^']+'|\S+)\s*(?:&&|;)\s*/, ''); } while (v !== prev);
    // "bash -c 'echo ...; ls'" bukan label bermakna: kupas pembungkus
    // shell -c (berulang) supaya label mulai dari perintah sebenarnya.
    for (let i = 0; i < 3; i++) {
      const m = v.match(/^\s*(?:bash|sh|zsh)\s+-[a-z]*c\s+(?:'([\s\S]*)'|"([\s\S]*)")\s*$/);
      if (!m) break;
      v = (m[1] != null ? m[1] : m[2]).trim();
    }
    // Segmen pembuka echo/printf/set bukan isi kerja bila masih ada
    // perintah sesudahnya: "echo === audit ===; ls" -> "ls".
    do {
      prev = v;
      v = v.replace(/^\s*(?:echo|printf)\b[^;&|]*(?:&&|;)\s*/, '');
      v = v.replace(/^\s*set\s+-[a-z]+\s*(?:&&|;)\s*/, '');
    } while (v !== prev);
  }
  else if (name === 'load_skill') v = args.name ? String(args.name) : '';
  else if (name === 'install_skill') v = args.source ? String(args.source) : '';
  else if (name === 'list_skills') v = '';
  else if (name === 'web_search') v = args.query ? `"${args.query}"` : '';
  else if (name === 'web_fetch') v = args.url ? String(args.url) : '';
  else if (name === 'ask_user') v = args.question ? String(args.question) : '';
  else if (name === 'spawn_agent') v = (args.lane ? 'lane ' + args.lane + ' · ' : '') + (args.agent ? args.agent + ': ' : '') + (args.isolation ? '[' + args.isolation + '] ' : '') + String(args.task || '');
  else if (name === 'list_dir') v = args.path ? String(args.path) : '.';
  else if (name === 'todo') {
    const items = Array.isArray(args.items) ? args.items : [];
    const cur = items.find(t => t && t.status === 'in_progress');
    v = items.length ? `${items.filter(t => t && t.status === 'done').length}/${items.length} selesai${cur ? ' · ' + cur.text : ''}` : 'daftar dibersihkan';
  }
  else if (name === 'multi_edit') {
    const paths = [...new Set((Array.isArray(args.edits) ? args.edits : []).map(e => e && e.path).filter(Boolean))];
    v = paths.length ? `${paths.length} file: ${paths.join(', ')}` : 'tanpa edit';
  }
  else if (args.path) v = String(args.path) + (name === 'write_file' && opts.writeCount ? ` (${copy.fmtInt((args.content || '').length)} karakter)` : '');
  else if (args.pattern) v = String(args.pattern);
  else {
    const keys = Object.keys(args).filter(k => args[k] !== '' && args[k] != null);
    v = keys.length ? JSON.stringify(args) : '';
  }
  // Teks ringkasan dibersihkan dari ANSI/kontrol/tab: argumen yang
  // membawa escape/tab lebar tampilnya tidak terhitung pasti dan bisa
  // menembus border kotak/panel.
  v = sanitizeTerminalText(v).replace(/\t/g, '  ').replace(/\r/g, '').replace(/\s+/g, ' ').trim();
  if (v === '{}') v = '';
  return v;
}
// Potong ke maks n kolom visual dengan … — utamakan batas kata
// terakhir yang masih wajar (>= 60% batas).
function cutWord(s, n) {
  s = String(s);
  if (stringWidth(s) <= n) return s;
  const head = clipPlain(s, Math.max(0, n - 1));
  const sp = head.lastIndexOf(' ');
  return (sp >= Math.floor(n * 0.6) ? head.slice(0, sp) : head) + '…';
}
// Potong tengah: awal+akhir tetap terbaca (path/model panjang).
function clipMiddle(s, w) {
  s = String(s);
  if (stringWidth(s) <= w) return s;
  if (w < 5) return clipPlain(s, w);
  const head = Math.ceil((w - 1) * 0.55);
  const tail = w - 1 - head;
  const clusters = require('./width').clusters(s);
  let tailText = '', tw = 0;
  for (let i = clusters.length - 1; i >= 0 && tw + clusters[i].width <= tail; i--) {
    tailText = clusters[i].text + tailText; tw += clusters[i].width;
  }
  return clipPlain(s, head) + '…' + tailText;
}
function briefArgs(name, args, opts = {}) {
  const max = opts.max || 44;
  const v = briefValue(name, args, opts);
  return opts.middle ? clipMiddle(v, max) : cutWord(v, max);
}
module.exports = { briefArgs, briefValue, cutWord, clipMiddle };
