'use strict';
// Mode bebas/kompatibilitas provider (v0.46.0): untuk provider/model
// yang sudah membawa prompt bawaannya sendiri. Keya seminimal mungkin
// ikut campur konteks: system prompt satu baris netral (sebagian
// provider menolak request tanpa pesan system sama sekali), tanpa
// injeksi instruksi project/indeks skill/rules/todo/ringkasan sesi/
// pengingat swarm, dan hanya tool inti coding yang ditawarkan.
// Perilaku agent di mode ini sepenuhnya dari prompt bawaan model itu
// — Keya hanya menjalankan tool yang diminta model + gate izin.
const BEBAS_SYSTEM = 'You are a helpful assistant. Use the available tools when needed.';

// Tool inti yang tetap ditawarkan di mode bebas: baca/tulis/edit/cari/
// shell/git. Tool khas Keya (todo, skill, spawn_agent, ask_user, web,
// MCP) tidak ditawarkan supaya konteks tidak diisi definisi + perilaku
// yang tidak dikenal prompt bawaan provider.
const BEBAS_TOOLS = [
  'read_file', 'write_file', 'edit_file', 'multi_edit',
  'list_dir', 'glob', 'grep_search', 'bash', 'git_status', 'git_diff',
];

function isBebas(cfg) { return !!(cfg && cfg.bebas === true); }

// Env KEYA_BEBAS=0|1 menang atas config per provider sesi ini.
function applyBebasEnv(cfg) {
  if (!cfg) return cfg;
  if (process.env.KEYA_BEBAS === '0') cfg.bebas = false;
  else if (process.env.KEYA_BEBAS === '1') cfg.bebas = true;
  return cfg;
}

function bebasSegment(bebas) { return bebas ? 'bebas' : null; }

module.exports = { BEBAS_SYSTEM, BEBAS_TOOLS, isBebas, applyBebasEnv, bebasSegment };
