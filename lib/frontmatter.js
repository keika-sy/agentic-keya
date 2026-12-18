'use strict';
// Parser frontmatter sederhana zero-deps untuk custom commands + rules
// (v0.26.0). Bentuk yang didukung:
//   key: nilai
//   key: "nilai berkutip" / 'nilai'
//   key: [a, b]            (list inline)
//   key: a, b              (list koma — hanya bila pemanggil meminta list)
//   key:                   (list YAML sederhana)
//     - item
//     - item
//   key: > / |             (block scalar, pola yang sama dengan skills)
// Nilai selalu string atau array string; key dinormalisasi lowercase.
// Tanpa frontmatter: meta {} dan body = seluruh isi.

function unquote(v) {
  v = String(v).trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) {
    return v.slice(1, -1).replace(/''/g, "'");
  }
  return v;
}

// Pisah list koma menghormati kutip sederhana: "a, b", 'c' -> [a, b, c]
// (koma di dalam kutip tidak memisah).
function splitCommaList(v) {
  const out = [];
  let cur = '';
  let quote = null;
  for (const ch of String(v)) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map(s => unquote(s)).filter(Boolean);
}

// Ambil nilai meta sebagai list: array apa adanya, string dipecah koma,
// kosong/tidak ada -> [].
function metaList(meta, key) {
  const v = meta ? meta[key] : undefined;
  if (Array.isArray(v)) return v.map(s => String(s).trim()).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return splitCommaList(v);
  return [];
}
function metaString(meta, key) {
  const v = meta ? meta[key] : undefined;
  if (Array.isArray(v)) return v.join(', ');
  return typeof v === 'string' ? v.trim() : '';
}

function parseFrontmatter(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const m = src.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/);
  if (!m) return { meta: {}, body: src.replace(/^\r?\n+/, '') };
  const body = src.slice(m[0].length).replace(/^\r?\n+/, '');
  const meta = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    let v = kv[2].trim();
    const block = v.match(/^([>|])[+-]?\d*\s*(?:#.*)?$/);
    if (block) {
      const collected = [];
      let indent = null;
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        if (/^\s*$/.test(next)) { collected.push(''); i++; continue; }
        const ind = next.match(/^(\s+)\S/);
        if (!ind) break;
        if (indent === null) indent = ind[1].length;
        collected.push(next.slice(Math.min(indent, ind[1].length)));
        i++;
      }
      while (collected.length && collected[collected.length - 1] === '') collected.pop();
      v = block[1] === '>'
        ? collected.join('\n').replace(/([^\n])\n([^\n])/g, '$1 $2').trim()
        : collected.join('\n').trim();
      if (v) meta[key] = v;
      continue;
    }
    if (v === '') {
      // Mungkin list YAML: baris "- item" menjorok berikutnya.
      const items = [];
      while (i + 1 < lines.length) {
        const item = lines[i + 1].match(/^\s+-\s+(.*)$/) || lines[i + 1].match(/^-\s+(.*)$/);
        if (!item) break;
        items.push(unquote(item[1]));
        i++;
      }
      if (items.length) { meta[key] = items; continue; }
      continue; // key kosong tanpa list: abaikan
    }
    if (v.startsWith('[') && v.endsWith(']')) {
      meta[key] = splitCommaList(v.slice(1, -1));
      continue;
    }
    meta[key] = unquote(v);
  }
  return { meta, body };
}

module.exports = { parseFrontmatter, metaList, metaString, splitCommaList, unquote };
