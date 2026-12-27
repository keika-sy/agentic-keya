'use strict';
const { sanitizeTerminalText } = require('./frontmatter');
// Sesi + snapshot per giliran (v0.28.0): /rewind dan /branch.
//
// Format file sesi v3 (v0.49.0, audit tahap 2 temuan 4): objek
// { version: 3, messages: [...],
//   snapshots: [{ turn, ts, end, checkpointId? }], branch? }.
// Snapshot turn k = awalan riwayat sampai indeks `end` (turn 0 =
// sebelum giliran pertama) — dulu (v2) tiap snapshot menyimpan
// salinan utuh awalannya, jadi file sesi kuadratik (fixture 169
// pesan = 4,9 MB, 32x riwayatnya) dan save sinkron ratusan ms.
// Isi snapshot memang selalu diturunkan dari riwayat saat ini
// (mergeSnapshots), jadi offset tidak menghilangkan apa pun.
// Format lama tetap terbaca: v2 (snapshot bermuatan pesan; hanya
// metadata turn/ts/checkpointId yang dipakai, seperti sebelumnya)
// dan array pesan polos; keduanya termigrasi ke v3 saat disimpan
// lagi. Dibatasi maks 50 snapshot terakhir.

const MAX_SNAPSHOTS = 50;

function cloneMessages(messages) {
  return JSON.parse(JSON.stringify(messages || []));
}

// Salinan riwayat bebas base64 gambar (temuan 57): part image_url
// diganti penanda teks, data URI gambar di dalam string pun dibersihkan.
// Dipakai arsip /compact dan serialisasi sesi — dulu arsip compact
// menulis messages mentah, jadi base64 gambar (mis. giliran yang
// terpotong sebelum stripImageParts jalan) ikut tersimpan permanen di
// file arsip. Riwayat asli TIDAK diubah (salinan yang dibersihkan).
const DATA_URI_RE = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;
function stripImageData(messages) {
  const copy = cloneMessages(messages);
  for (const m of copy) {
    if (!m || typeof m !== 'object') continue;
    if (typeof m.content === 'string') {
      m.content = m.content.replace(DATA_URI_RE, '[gambar terlampir — base64 tidak tersimpan]');
    } else if (Array.isArray(m.content)) {
      if (m.content.some(part => part && part.type === 'image_url')) {
        const texts = m.content.filter(part => part && part.type === 'text').map(part => part.text);
        const n = m.content.filter(part => part && part.type === 'image_url').length;
        m.content = texts.join('\n') + `\n[gambar terlampir: ${n} gambar — sudah dikirim ke model, tidak tersimpan di riwayat]`;
      } else {
        for (const part of m.content) {
          if (part && typeof part.text === 'string') {
            part.text = part.text.replace(DATA_URI_RE, '[gambar terlampir — base64 tidak tersimpan]');
          }
        }
      }
    }
  }
  return copy;
}

function userTurns(messages) {
  return (messages || []).filter(m => m && m.role === 'user').length;
}

// Turunkan snapshot dari riwayat: batas tiap giliran adalah pesan user
// berikutnya. State turn k = pesan sebelum user ke-(k+1).
function deriveSnapshots(messages, { withMessages = true } = {}) {
  const msgs = messages || [];
  const userIdx = [];
  msgs.forEach((m, i) => { if (m && m.role === 'user') userIdx.push(i); });
  const snaps = [];
  for (let turn = 0; turn <= userIdx.length; turn++) {
    const end = turn < userIdx.length ? userIdx[turn] : msgs.length;
    snaps.push({ turn, ts: null, end, ...(withMessages ? { messages: cloneMessages(msgs.slice(0, end)) } : {}) });
  }
  return snaps;
}

// Gabung snapshot tersimpan (punya checkpointId/ts) dengan turunan
// riwayat sekarang: turunan menang untuk isi pesan, metadata lama
// dipertahankan per turn. Snapshot lama yang turn-nya melewati riwayat
// sekarang (mis. sesudah rewind) dibuang.
function mergeSnapshots(messages, stored, opts) {
  const derived = deriveSnapshots(messages, opts);
  const byTurn = new Map((stored || []).filter(s => s && Number.isInteger(s.turn)).map(s => [s.turn, s]));
  for (const snap of derived) {
    const old = byTurn.get(snap.turn);
    if (old) {
      if (old.ts) snap.ts = old.ts;
      if (old.checkpointId) snap.checkpointId = old.checkpointId;
    }
    if (!snap.ts) snap.ts = Date.now();
  }
  return derived.slice(-MAX_SNAPSHOTS);
}

// Pesan sah: objek polos ber-role dikenal. Entri rusak ([null],
// angka, role asing) dibuang (temuan 38) — dulu [null] lolos parse
// lalu picker /resume runtuh membaca m.role dari null.
const VALID_ROLES = new Set(['system', 'user', 'assistant', 'tool']);
function isValidMessage(m) {
  return !!m && typeof m === 'object' && !Array.isArray(m) && VALID_ROLES.has(m.role);
}
function cleanMessages(list) {
  return (Array.isArray(list) ? list : []).filter(isValidMessage);
}

function parseSessionData(data) {
  if (Array.isArray(data)) {
    const messages = cleanMessages(data);
    if (!messages.length) return null;
    return { messages, snapshots: deriveSnapshots(messages), branch: null, legacy: true };
  }
  if (data && typeof data === 'object' && Array.isArray(data.messages) && data.messages.length) {
    const messages = cleanMessages(data.messages);
    if (!messages.length) return null;
    const snapshots = Array.isArray(data.snapshots) && data.snapshots.length
      ? mergeSnapshots(messages, data.snapshots)
      : deriveSnapshots(messages);
    return {
      messages,
      snapshots,
      branch: data.branch && typeof data.branch === 'object' ? data.branch : null,
      legacy: false,
    };
  }
  return null;
}

function serializeSession({ messages, snapshots, branch } = {}) {
  // Temuan 57: file sesi + snapshot tidak pernah menyimpan base64
  // gambar, walau pemanggil lupa stripImageParts lebih dulu.
  const clean = stripImageData(messages);
  const out = {
    version: 3,
    messages: clean,
    // Delta/offset saja (temuan 4 audit tahap 2): tanpa salinan
    // pesan per snapshot, ukuran file ~ ukuran riwayat.
    snapshots: mergeSnapshots(clean, snapshots, { withMessages: false }).map(snap => ({
      turn: snap.turn,
      ts: snap.ts,
      end: snap.end,
      ...(snap.checkpointId ? { checkpointId: snap.checkpointId } : {}),
    })),
  };
  if (branch) out.branch = branch;
  return out;
}

// Rencana /rewind n: mundur n giliran dari turn sekarang. Return
// { fromTurn, toTurn, messages, snapshots, checkpointId } atau
// { error } jujur (n tidak valid / melewati awal / belum ada giliran).
// checkpointId bersesuaian: checkpoint yang tercatat di snapshot
// tujuan (manual, keadaan tepat di titik tujuan) menang; bila tidak
// ada, checkpoint terawal dari giliran yang dimundurkan (checkpoint
// otomatis pre-image giliran itu).
function planRewind(messages, snapshots, n) {
  const fromTurn = userTurns(messages);
  if (!Number.isInteger(n) || n < 1) {
    return { error: `[rewind] n tidak valid: ${n} — pakai /rewind [n] dengan n bilangan bulat >= 1 (default 1).` };
  }
  if (fromTurn < 1) return { error: '[rewind] belum ada giliran yang bisa dimundurkan di sesi ini.' };
  if (n > fromTurn) {
    return { error: `[rewind] n=${n} melewati awal sesi (baru ${fromTurn} giliran) — tidak ada yang diubah.` };
  }
  const toTurn = fromTurn - n;
  const snaps = mergeSnapshots(messages, snapshots);
  const target = snaps.find(s => s.turn === toTurn);
  if (!target) return { error: `[rewind] snapshot giliran ${toTurn} tidak tersedia (retensi maks ${MAX_SNAPSHOTS} snapshot) — tidak ada yang diubah.` };
  let checkpointId = target.checkpointId || null;
  if (!checkpointId) {
    const rewound = snaps.filter(s => s.turn > toTurn && s.checkpointId).sort((a, b) => a.turn - b.turn);
    if (rewound.length) checkpointId = rewound[0].checkpointId;
  }
  return {
    fromTurn,
    toTurn,
    messages: cloneMessages(target.messages),
    snapshots: snaps.filter(s => s.turn <= toTurn),
    checkpointId,
  };
}

function slugBranchName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

// Reset state per-sesi yang tidak boleh bocor ke sesi berikutnya
// (temuan 35): izin [a] auto per kategori, cache baca-ulang, dan diff
// /expand + daftar /diff sesi lama. Dipakai /clear dan /resume.
function resetSessionScopedState(ctx) {
  const gate = ctx.gate;
  if (gate) {
    gate.auto = false;
    if (gate.autoCats instanceof Set) gate.autoCats.clear();
    else if (gate.autoCats && typeof gate.autoCats === 'object') gate.autoCats = {};
  }
  if (ctx.readCache instanceof Map) ctx.readCache.clear();
  else ctx.readCache = new Map();
  ctx.lastDiff = null;
  ctx.lastDiffs = [];
}

// --- Cari + ekspor sesi (v0.32.1) ---
// Teks pesan untuk pencarian/ekspor: string apa adanya, content parts
// digabung bagian teksnya, tool_calls disebut namanya.
function messageText(m) {
  if (!m || typeof m !== 'object') return '';
  let text = '';
  if (typeof m.content === 'string') text = m.content;
  else if (Array.isArray(m.content)) {
    text = m.content.filter(part => part && part.type === 'text').map(part => part.text).join('\n');
  }
  if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
    const names = m.tool_calls.map(c => c && c.function && c.function.name).filter(Boolean);
    if (names.length) text += (text ? '\n' : '') + '[tool: ' + names.join(', ') + ']';
  }
  return text;
}
function sessionMatchesQuery(messages, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return (messages || []).some(m => messageText(m).toLowerCase().includes(q));
}
// Cuplikan di sekitar kecocokan pertama (untuk daftar hasil cari).
function sessionSnippet(messages, query, width = 70) {
  const q = String(query || '').trim().toLowerCase();
  for (const m of messages || []) {
    const text = sanitizeTerminalText(messageText(m)).replace(/\s+/g, ' ');
    const idx = q ? text.toLowerCase().indexOf(q) : -1;
    if (idx >= 0) {
      const start = Math.max(0, idx - Math.floor(width / 3));
      return (start > 0 ? '…' : '') + text.slice(start, start + width) +
        (start + width < text.length ? '…' : '');
    }
  }
  const firstUser = (messages || []).find(m => m && m.role === 'user');
  return firstUser ? sanitizeTerminalText(messageText(firstUser)).replace(/\s+/g, ' ').slice(0, 50) : '(tanpa pesan user)';
}
// Ekspor markdown: transkrip terbaca manusia. System prompt tidak
// ikut (isi internal: path project, indeks skill), base64 gambar
// dibersihkan, hasil tool dipotong jujur per pesan.
function sessionToMarkdown(messages, { title = 'Sesi Agentic Keya', date = null } = {}) {
  const clean = stripImageData(messages).filter(m => m.role !== 'system');
  const label = { user: 'You', assistant: 'Keya', tool: 'Hasil tool' }; // satu nama: You (temuan 48)
  const lines = [`# ${title}`, ''];
  if (date) lines.push(`Diekspor: ${date}`, '');
  for (const m of clean) {
    const text = messageText(m);
    if (!text && m.role !== 'assistant') continue;
    lines.push(`## ${label[m.role] || m.role}`, '');
    const shown = text.length > 8000 ? text.slice(0, 8000) + '\n\n… [dipotong di ekspor: ' + text.length + ' karakter]' : text;
    lines.push(shown || '(tanpa teks)', '');
  }
  return lines.join('\n');
}
function sessionToJson(messages, { date = null } = {}) {
  const clean = stripImageData(messages).filter(m => m.role !== 'system');
  return JSON.stringify({ exportedAt: date, messages: clean }, null, 2) + '\n';
}

module.exports = {
  MAX_SNAPSHOTS, cloneMessages, userTurns, deriveSnapshots, isValidMessage, cleanMessages,
  mergeSnapshots, parseSessionData, serializeSession, planRewind,
  slugBranchName, resetSessionScopedState, stripImageData,
  messageText, sessionMatchesQuery, sessionSnippet, sessionToMarkdown, sessionToJson,
};
