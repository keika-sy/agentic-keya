'use strict';
// Gate izin tool (dipisah dari lib/agent.js, v0.32.0): kategori izin
// per tool + prompt persetujuan. Antarmuka: toolCategory(name,args,cwd),
// autoFor/enableAutoCategory/cloneAutoCats (auto per kategori [a]),
// checkPermission(gate,name,args,cwd,signal) -> true | string penolakan.
const { WEB_TOOLS, summarize, isSecretPath, isExecPath } = require('./tools');
const mcpLib = require('./mcp');
const copy = require('./copy');

// Kategori izin untuk [a] auto: menjawab 'a' hanya menyalakan auto
// untuk kategori tool itu, bukan semua tool. gate.auto boolean lama
// tetap dihormati sebagai auto SEMUA kategori (kompatibilitas pemanggil
// lama); gate.autoCats (Set atau objek {kategori: true}) adalah bentuk
// per kategori.
function toolCategory(name, args = {}, cwd) {
  // Path eksekusi (v0.30.1) dicek paling dulu: menulis hook/MCP/agent/
  // git-hook tidak pernah tercakup auto tulis/rahasia.
  const editPaths = name === 'multi_edit' && args && Array.isArray(args.edits)
    ? args.edits.map(e => e && e.path).filter(p => typeof p === 'string')
    : (args && typeof args.path === 'string' ? [args.path] : []);
  if (['write_file', 'edit_file', 'multi_edit'].includes(name) &&
      editPaths.some(p => isExecPath(p, cwd))) return 'eksekusi';
  // File rahasia (temuan 56 + v0.30.1 realpath): read/grep/write/edit
  // ke .env/kunci (termasuk symlink nama netral) kategori izin sendiri
  // — [a] auto rahasia tidak menyalakan kategori lain, dan auto
  // tulis/bash/web tidak membuka rahasia.
  if (['read_file', 'grep_search', 'write_file', 'edit_file', 'multi_edit'].includes(name) &&
      editPaths.some(p => isSecretPath(p, cwd))) return 'rahasia';
  if (WEB_TOOLS.has(name)) return 'web';
  if (name === 'write_file' || name === 'edit_file' || name === 'multi_edit') return 'tulis';
  if (name === 'bash') return 'bash';
  if (name === 'install_skill') return 'install';
  // Todo (v0.52.0 temuan 24): mutasi persisten antar sesi, kategori
  // sendiri — ask minta izin ([a] auto todo saja), plan menolak
  // seperti tool tulis lain, yolo langsung.
  if (name === 'todo') return 'todo';
  // Tool MCP (v0.29.0): server eksternal tidak bisa dibuktikan
  // read-only, kategori sendiri — [a] auto MCP tidak menyalakan
  // bash/tulis/web, dan sebaliknya.
  if (mcpLib.isMcpToolName(name)) return 'mcp';
  return null;
}
function autoFor(gate, category) {
  if (!gate || !category) return false;
  if (gate.auto) return true; // boolean lama = semua kategori
  const cats = gate.autoCats;
  if (cats instanceof Set) return cats.has(category);
  if (cats && typeof cats === 'object') return !!cats[category];
  return false;
}
function enableAutoCategory(gate, category) {
  if (!category) return;
  if (gate.autoCats instanceof Set) gate.autoCats.add(category);
  else if (gate.autoCats && typeof gate.autoCats === 'object') gate.autoCats[category] = true;
  else gate.autoCats = new Set([category]);
}
function cloneAutoCats(cats) {
  if (cats instanceof Set) return new Set(cats);
  if (cats && typeof cats === 'object') return { ...cats };
  return undefined;
}

// gate: { mode: 'ask'|'yolo'|'plan', interactive: bool,
//         ask: async (summary) => 'y'|'n'|'a',
//         auto: bool (lama, semua kategori), autoCats: Set|objek }
async function checkPermission(gate, name, args, cwd, signal = null) {
  // ask_user (v0.22.0) selalu boleh di semua mode: ini bertanya ke user,
  // bukan aksi — tidak perlu prompt izin untuk meminta keputusan user.
  if (name === 'ask_user') return true;
  const category = toolCategory(name, args, cwd);
  if (!category) return true;
  // Tool web mengakses internet (query/URL keluar perangkat) dan baca
  // file rahasia mengirim isinya ke provider, jadi mode plan TIDAK
  // bebas untuk keduanya: plan minta izin seperti ask, dan plan
  // non-interaktif menolak jujur. Tool tulis/bash/install/todo di
  // plan tetap ditolak mutlak tanpa prompt — termasuk tulis file
  // rahasia/path eksekusi yang kategorinya bukan 'tulis'.
  if (gate.mode === 'plan' && category === 'mcp') {
    return `Ditolak: mode plan (project tidak diubah), tool MCP ${name} tidak diizinkan (server eksternal dianggap bisa mengubah apa pun).`;
  }
  if (gate.mode === 'plan' && ['write_file', 'edit_file', 'multi_edit'].includes(name)) {
    return `Ditolak: mode plan (project tidak diubah), tool ${name} tidak diizinkan.`;
  }
  if (gate.mode === 'plan' && !WEB_TOOLS.has(name) && category !== 'rahasia') {
    return `Ditolak: mode plan (project tidak diubah), tool ${name} tidak diizinkan.`;
  }
  // Path eksekusi (v0.30.1): selalu prompt khusus di mode ask — auto
  // kategori apa pun (termasuk gate.auto lama) tidak mencakupnya, dan
  // [a] tidak menyalakan auto untuknya. Yolo tetap yolo (pilihan
  // eksplisit user untuk sesi itu); plan sudah ditolak di atas.
  const execWrite = category === 'eksekusi';
  if (gate.mode === 'yolo') return true;
  if (!execWrite && autoFor(gate, category)) return true;
  if (!gate.interactive) {
    return category === 'rahasia'
      ? `Ditolak: ${name} ke file rahasia ${args && args.path ? args.path : ''} butuh izin kategori rahasia dan tidak ada terminal interaktif untuk bertanya.`
      : gate.mode === 'plan'
        ? `Ditolak: mode plan (project tidak diubah), tool ${name} butuh izin dan tidak ada terminal interaktif untuk bertanya. Jalankan interaktif atau dengan --yolo.`
        : `Ditolak: ${name} butuh izin. Di mode non-interaktif jalankan dengan --yolo.`;
  }
  // Ringkasan menyebut cakupan [a] supaya label prompt jujur: auto
  // hanya untuk kategori ini. Path eksekusi tanpa [a]: sekali ini saja.
  const summary = summarize(name, args, cwd) + (execWrite
    ? '\n— path eksekusi: ' + copy.onceOnlyText().slice(2) + '; auto kategori apa pun tidak mencakupnya'
    : '\n' + copy.autoScopeText(category));
  const ans = await gate.ask(summary, signal, { autoCategory: execWrite ? null : category });
  if (ans === 'a') { if (!execWrite) enableAutoCategory(gate, category); return true; }
  if (ans === 'y') return true;
  return 'Ditolak oleh user.';
}

module.exports = { toolCategory, autoFor, enableAutoCategory, cloneAutoCats, checkPermission };
