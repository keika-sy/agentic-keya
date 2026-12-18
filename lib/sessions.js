'use strict';
// Sesi + snapshot per giliran (v0.28.0): /rewind dan /branch.
//
// Format file sesi baru (v2): objek { version: 2, messages: [...],
// snapshots: [{ turn, ts, messages: [...], checkpointId? }],
// branch?: { name, from, ts } }. Format lama (array pesan polos) tetap
// bisa di-resume — snapshotnya diturunkan dari batas pesan user, lalu
// termigrasi aditif saat sesi disimpan lagi. Snapshot turn k = riwayat
// sesudah k giliran user selesai (turn 0 = sebelum giliran pertama).
// Salinan pesan disimpan utuh per snapshot supaya /rewind tetap benar
// sesudah /compact; dibatasi maks 50 snapshot terakhir.

const MAX_SNAPSHOTS = 50;

function cloneMessages(messages) {
  return JSON.parse(JSON.stringify(messages || []));
}

function userTurns(messages) {
  return (messages || []).filter(m => m && m.role === 'user').length;
}

// Turunkan snapshot dari riwayat: batas tiap giliran adalah pesan user
// berikutnya. State turn k = pesan sebelum user ke-(k+1).
function deriveSnapshots(messages) {
  const msgs = messages || [];
  const userIdx = [];
  msgs.forEach((m, i) => { if (m && m.role === 'user') userIdx.push(i); });
  const snaps = [];
  for (let turn = 0; turn <= userIdx.length; turn++) {
    const end = turn < userIdx.length ? userIdx[turn] : msgs.length;
    snaps.push({ turn, ts: null, messages: cloneMessages(msgs.slice(0, end)) });
  }
  return snaps;
}

// Gabung snapshot tersimpan (punya checkpointId/ts) dengan turunan
// riwayat sekarang: turunan menang untuk isi pesan, metadata lama
// dipertahankan per turn. Snapshot lama yang turn-nya melewati riwayat
// sekarang (mis. sesudah rewind) dibuang.
function mergeSnapshots(messages, stored) {
  const derived = deriveSnapshots(messages);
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

function parseSessionData(data) {
  if (Array.isArray(data)) {
    if (!data.length) return null;
    return { messages: data, snapshots: deriveSnapshots(data), branch: null, legacy: true };
  }
  if (data && typeof data === 'object' && Array.isArray(data.messages) && data.messages.length) {
    const snapshots = Array.isArray(data.snapshots) && data.snapshots.length
      ? mergeSnapshots(data.messages, data.snapshots)
      : deriveSnapshots(data.messages);
    return {
      messages: data.messages,
      snapshots,
      branch: data.branch && typeof data.branch === 'object' ? data.branch : null,
      legacy: false,
    };
  }
  return null;
}

function serializeSession({ messages, snapshots, branch } = {}) {
  const out = {
    version: 2,
    messages: cloneMessages(messages),
    snapshots: mergeSnapshots(messages, snapshots),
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

module.exports = {
  MAX_SNAPSHOTS, cloneMessages, userTurns, deriveSnapshots,
  mergeSnapshots, parseSessionData, serializeSession, planRewind,
  slugBranchName,
};
