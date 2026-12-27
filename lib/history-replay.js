'use strict';
// Replay riwayat /resume (v0.43.0): pesan teks tetap kotak masing-
// masing, tetapi run tool-call berurutan (pesan assistant tanpa teks
// yang hanya berisi tool_calls, berderet belasan) diringkas jadi
// SATU kotak tree berkelompok seperti tree live — bukan belasan
// kotak berisi JSON argumen mentah. Label perintah bermakna lewat
// briefArgs (bash -c ditandai, cd/echo tidak dibuang); JSON/escape tidak pernah ke
// layar. Detail utuh tiap langkah disimpan untuk /expand langkah.
// Hasil tool tidak ditampilkan mentah (hanya penanda gagal).
const copy = require('./copy');
const { C } = require('./ui');
const { briefArgs } = require('./brief');
const { formatTree, summarizeTreeItems } = require('./agent-render');

function parseToolArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

// Satu tool-call riwayat -> {name, label, err}. briefArgs bisa
// jatuh ke JSON.stringify untuk argumen tak dikenal — itu tidak
// boleh tampil di replay, jadi dibuang (nama tool saja yang jujur).
function replayCall(call, resultsById, max = 44) {
  const fn = (call && call.function) || {};
  const name = String(fn.name || '?');
  let brief = briefArgs(name, parseToolArgs(fn.arguments), { max });
  if (/^\s*[[{]/.test(brief)) brief = '';
  const result = call && call.id ? resultsById.get(call.id) : null;
  const err = typeof result === 'string' && /^(✗|Error|Ditolak)/.test(result);
  return {
    name, err,
    label: `${C.yellow('⚙')} ${C.bold(copy.toolHumanName(name))}${brief ? ' ' + C.dim(brief) : ''}`,
    detail: `${copy.toolHumanName(name)}${briefArgs(name, parseToolArgs(fn.arguments), { max: 160 }) && !/^\s*[[{]/.test(briefArgs(name, parseToolArgs(fn.arguments), { max: 160 })) ? ' ' + briefArgs(name, parseToolArgs(fn.arguments), { max: 160 }) : ''}${err ? ' ✗' : ''}`,
  };
}

// Baris tree ringkas untuk sekumpulan call (pengelompokan run
// sejenis yang sama dengan tree live v0.42.0).
function replayToolLines(calls, resultsById, width) {
  const items = calls.map(c => {
    const r = replayCall(c, resultsById);
    return { name: r.name, label: r.label, err: r.err, mark: r.err ? C.red('✗') : C.green('✓') };
  });
  return formatTree(summarizeTreeItems(items), { width });
}

// Kelompokkan riwayat jadi kotak-kotak replay:
//   {kind:'user', text} | {kind:'assistant', content, calls} |
//   {kind:'tools', calls}
// Maks maxBoxes kotak terakhir; detailLines = detail utuh langkah
// dari kotak yang ditampilkan (untuk /expand langkah).
function groupHistoryBoxes(msgs, maxBoxes = 12) {
  const resultsById = new Map();
  for (const m of msgs || []) {
    if (m && m.role === 'tool' && m.tool_call_id) {
      resultsById.set(m.tool_call_id, typeof m.content === 'string' ? m.content : '');
    }
  }
  const boxes = [];
  let pendingCalls = [];
  const flushTools = () => {
    if (pendingCalls.length) boxes.push({ kind: 'tools', calls: pendingCalls });
    pendingCalls = [];
  };
  for (const m of msgs || []) {
    if (!m || m.role === 'system' || m.role === 'tool') continue;
    if (m.role === 'user') {
      flushTools();
      boxes.push({ kind: 'user', text: typeof m.content === 'string' ? m.content : '' });
    } else if (m.role === 'assistant') {
      const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
      const content = typeof m.content === 'string' ? m.content : '';
      if (!content.trim() && calls.length) {
        pendingCalls.push(...calls); // run tool-call: kumpulkan
      } else {
        flushTools();
        if (content.trim() || calls.length) boxes.push({ kind: 'assistant', content, calls });
      }
    }
  }
  flushTools();
  const shown = boxes.slice(-maxBoxes);
  const detailLines = [];
  for (const box of shown) {
    for (const call of box.calls || []) {
      detailLines.push(replayCall(call, resultsById).detail);
    }
  }
  return { boxes: shown, hiddenCount: boxes.length - shown.length, detailLines, resultsById };
}

module.exports = { groupHistoryBoxes, replayToolLines, replayCall, parseToolArgs };
