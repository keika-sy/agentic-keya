'use strict';
const { str: strOrEmpty } = require('./compat');
// Choice questions interactive (v0.22.0): tool ask_user — model asking,
// user answering lewat menu panah radio (satu pilihan) atau centang
// checkbox (boleh lebih dari satu), plus opsi "Lainnya…" isi bebas.
// Modul ini murni logika: validasi argumen, state machine tombol, render
// lines pilihan, dan format hasil untuk model. Dipakai bersama oleh
// PromptSession (mode simpel, lib/prompt.js) dan dashboard (lib/tui.js)
// supaya perilaku tombolnya identik di kedua tampilan.
const ui = require('./ui');
const { C } = ui;

const OTHER_LABEL = 'Other…';

// Teks dari model tidak boleh menyuntik ANSI/kontrol ke terminal:
// tab jadi spasi, kontrol lain dibuang, whitespace diringkas satu lines.
// Limits panjang teks ask_user (temuan 33): pertanyaan/opsi raksasa dari
// model tidak boleh membanjiri terminal / menggeser panel. Kelebihan
// dipotong dengan elipsis jujur, bukan denied (pertanyaan tetap jalan).
const ASK_MAX_QUESTION = 500;
const ASK_MAX_LABEL = 120;
const ASK_MAX_DESCRIPTION = 300;
const ASK_MAX_OTHER = 1000;
function cleanText(s, max = 0) {
  let t = strOrEmpty(s)
    // Escape sequence utuh dibuang dulu (CSI/OSC/ESC+char) supaya sisa
    // "[31m" tidak tertinggal sebagai teks; kontrol lain sesudahnya.
    .replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b./g, '')
    .replace(/\t/g, ' ').replace(/[\x00-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim();
  if (max > 0 && t.length > max) t = t.slice(0, max - 1).trimEnd() + '…';
  return t;
}

// Validasi + normalisasi argumen ask_user. Melempar Error berisi aturan
// yang dilanggar supaya model bisa memperbaiki panggilannya.
function validateAskUser(args) {
  args = args || {};
  const aturan = 'ask_user rules: question = non-empty string; options = array 2-8 (string or {label, description}); label non-empty/unique; multi/allow_other boolean if set.';
  if (typeof args.question !== 'string' || !args.question.trim()) {
    throw new Error(`invalid ask_user argument: "question" must be a non-empty string. ${aturan}`);
  }
  if (!Array.isArray(args.options) || args.options.length < 2 || args.options.length > 8) {
    const n = Array.isArray(args.options) ? args.options.length : typeof args.options;
    throw new Error(`invalid ask_user argument: "options" must be an array of 2-8 (got: ${n}). ${aturan}`);
  }
  const options = [];
  const seen = new Set();
  for (const item of args.options) {
    let label, description = '';
    if (typeof item === 'string') label = item;
    else if (item && typeof item === 'object' && typeof item.label === 'string') {
      label = item.label;
      if (item.description !== undefined && typeof item.description !== 'string') {
        throw new Error(`invalid ask_user argument: "description" of option "${label}" must be a string. ${aturan}`);
      }
      description = cleanText(item.description || '', ASK_MAX_DESCRIPTION);
    } else {
      throw new Error(`invalid ask_user argument: each option must be a string or object {label, description}. ${aturan}`);
    }
    label = cleanText(label, ASK_MAX_LABEL);
    if (!label) throw new Error(`invalid ask_user argument: option label must not be empty. ${aturan}`);
    const key = label.toLowerCase();
    if (seen.has(key)) throw new Error(`invalid ask_user argument: duplicate option label "${label}". ${aturan}`);
    seen.add(key);
    options.push({ label, description });
  }
  for (const f of ['multi', 'allow_other']) {
    if (args[f] !== undefined && typeof args[f] !== 'boolean') {
      throw new Error(`invalid ask_user argument: "${f}" must boolean. ${aturan}`);
    }
  }
  return {
    question: cleanText(args.question, ASK_MAX_QUESTION),
    options,
    multi: !!args.multi,
    allowOther: args.allow_other !== false,
  };
}

// Baris-lines yang bisa diselect: opsi model + lines "Lainnya…" di akhir.
function choiceRows(spec) {
  const rows = spec.options.map(o => ({ label: o.label, description: o.description, other: false }));
  if (spec.allowOther) rows.push({ label: OTHER_LABEL, description: 'type your own answer', other: true });
  return rows;
}

function createChoiceState(spec) {
  return {
    spec,
    rows: choiceRows(spec),
    idx: 0,
    checked: new Set(),   // indeks opsi (bukan lines Lainnya) yang tercentang
    otherText: '',        // jawaban bebas yang sudah diisi (mode centang)
    otherChecked: false,  // jawaban bebas ikut dikirim (mode centang)
    mode: 'list',         // 'list' | 'other' (sedang mengetik jawaban bebas)
    draft: '',
    cursor: 0,
    error: null,
    done: null,           // outcome: {selected:[label], other:string|null} | {cancelled:true}
  };
}

function outcomeOf(state) {
  const selected = [...state.checked].sort((a, b) => a - b).map(i => state.spec.options[i].label);
  const other = state.otherChecked && state.otherText ? state.otherText : null;
  return { selected, other };
}

// Satu tombol masuk state. key: {type, ch} dengan type dari parser
// PromptSession (up/down/enter/esc/ctrlc/char/backspace/delete/left/
// right/home/end/clearline/delword/tab). Mengubah state di tempat;
// state.done terisi bila pertanyaan done (dijawab/dibatalkan).
function choiceKey(state, key) {
  if (state.done || !key) return state;
  if (!state.rows || !state.rows.length) { state.done = { cancelled: true }; return state; }
  const { spec, rows } = state;
  state.error = null;

  if (state.mode === 'other') {
    if (key.type === 'ctrlc') { state.done = { cancelled: true }; return state; }
    if (key.type === 'esc') { state.mode = 'list'; return state; } // Esc di isian = kembali ke daftar
    if (key.type === 'enter') {
      const text = state.draft.trim();
      if (!text) { state.error = 'Free answer must not be empty — type first, or Esc to go back.'; return state; }
      if (spec.multi) {
        // Simpan sebagai centangan "Lainnya", kembali ke daftar: user masih
        // bisa mencentang opsi lain sebelum Enter kirim.
        state.otherText = text;
        state.otherChecked = true;
        state.mode = 'list';
      } else {
        state.done = { selected: [], other: text };
      }
      return state;
    }
    const d = state.draft;
    if (key.type === 'char' && d.length < ASK_MAX_OTHER) { state.draft = d.slice(0, state.cursor) + key.ch + d.slice(state.cursor); state.cursor += key.ch.length; }
    else if (key.type === 'backspace') { if (state.cursor > 0) { state.draft = d.slice(0, state.cursor - 1) + d.slice(state.cursor); state.cursor--; } }
    else if (key.type === 'delete') { state.draft = d.slice(0, state.cursor) + d.slice(state.cursor + 1); }
    else if (key.type === 'left') state.cursor = Math.max(0, state.cursor - 1);
    else if (key.type === 'right') state.cursor = Math.min(d.length, state.cursor + 1);
    else if (key.type === 'home') state.cursor = 0;
    else if (key.type === 'end') state.cursor = d.length;
    else if (key.type === 'clearline') { state.draft = ''; state.cursor = 0; }
    else if (key.type === 'delword') {
      const before = d.slice(0, state.cursor).replace(/\S+\s*$/, '');
      state.draft = before + d.slice(state.cursor); state.cursor = before.length;
    }
    return state;
  }

  // Mode daftar.
  if (key.type === 'ctrlc' || key.type === 'esc') { state.done = { cancelled: true }; return state; }
  const move = (delta) => { state.idx = (state.idx + delta + rows.length) % rows.length; };
  if (key.type === 'up' || (key.type === 'char' && key.ch === 'k')) { move(-1); return state; }
  if (key.type === 'down' || (key.type === 'char' && key.ch === 'j')) { move(1); return state; }
  if (key.type === 'home') { state.idx = 0; return state; }
  if (key.type === 'end') { state.idx = rows.length - 1; return state; }

  const openOther = () => {
    state.mode = 'other';
    state.draft = state.otherText || '';
    state.cursor = state.draft.length;
  };
  const toggleAt = (i) => {
    if (rows[i].other) {
      if (state.otherText) state.otherChecked = !state.otherChecked;
      else openOther();
    } else if (state.checked.has(i)) state.checked.delete(i);
    else state.checked.add(i);
  };
  const submit = () => {
    if (!spec.multi) return; // tunggal: Enter = select lines kursor (di bawah)
    if (!state.checked.size && !(state.otherChecked && state.otherText)) {
      state.error = 'Check at least one option first (space), or fill Other.';
      return;
    }
    state.done = outcomeOf(state);
  };

  // Angka 1-9: tunggal = langsung select; centang = lompat + centang/lepas.
  if (key.type === 'char' && /^[1-9]$/.test(key.ch)) {
    const i = Number(key.ch) - 1;
    if (i < rows.length) {
      state.idx = i;
      if (spec.multi) toggleAt(i);
      else if (rows[i].other) openOther();
      else state.done = { selected: [rows[i].label], other: null };
    }
    return state;
  }
  if (key.type === 'char' && key.ch === ' ') {
    if (spec.multi) toggleAt(state.idx);
    else if (rows[state.idx].other) openOther();
    else state.done = { selected: [rows[state.idx].label], other: null };
    return state;
  }
  if (key.type === 'enter') {
    if (spec.multi) {
      // Enter di lines Lainnya = isi/ubah jawaban bebas; di lines lain = kirim.
      if (rows[state.idx].other) openOther();
      else submit();
    } else if (rows[state.idx].other) openOther();
    else state.done = { selected: [rows[state.idx].label], other: null };
    return state;
  }
  return state;
}

// Render lines-lines pertanyaan (tanpa border; pemanggil membungkus kotak /
// panel). width = lebar konten tersedia untuk wrap pertanyaan.
function choiceLines(state, width = 72) {
  const { spec, rows } = state;
  if (!rows || !rows.length) return [C.red('✗ no options to show')];
  const lines = [];
  for (const l of ui.wrapStyled(spec.question, Math.max(10, width))) lines.push(C.boldYellow(l));
  if (state.mode === 'other') {
    lines.push(`${C.boldCyan('Other:')} ${state.draft}▌`);
    lines.push(C.dim('type answer · Enter send · Esc back to options · Ctrl+C cancel'));
  } else {
    rows.forEach((row, i) => {
      const cursor = i === state.idx;
      let marker;
      if (spec.multi) {
        const on = row.other ? (state.otherChecked && !!state.otherText) : state.checked.has(i);
        marker = on ? C.green('[✓]') : '[ ]';
      } else {
        marker = cursor ? C.boldCyan('(•)') : '( )';
      }
      let label = row.label;
      if (row.other && spec.multi && state.otherText) label = `Other: ${state.otherText}`;
      const desc = row.description && !(row.other && state.otherText) ? '  ' + C.dim(row.description) : '';
      const num = C.dim(`${i + 1}.`);
      lines.push(`${cursor ? C.boldCyan('❯') : ' '} ${marker} ${num} ${cursor ? C.bold(label) : label}${desc}`);
    });
    const hint = spec.multi
      ? '↑↓/j/k move · space check · number direct · Enter send · Esc cancel'
      : '↑↓/j/k move · Home/End top/end · Enter select · number direct · Esc cancel · Ctrl+C cancel';
    for (const hl of ui.wrapStyled(hint, Math.max(16, width))) lines.push(C.dim(hl));
  }
  if (state.error) lines.push(C.red('✗ ' + state.error));
  return lines;
}

// Hasil tool untuk model. outcome null = tidak ada terminal interactive.
function formatAskResult(spec, outcome) {
  if (!outcome) {
    return `[ask_user: no interactive terminal to show options (pipe/run without TTY) — question "${spec.question}" not asked to user. Decide yourself if safe, or ask in your reply text.]`;
  }
  if (outcome.cancelled) {
    return `[ask_user: user cancelled question "${spec.question}" — no answer. Continue without inventing a user answer; decide yourself if safe, or ask in text.]`;
  }
  const selected = Array.isArray(outcome.selected) ? outcome.selected : [];
  const other = outcome.other ? String(outcome.other) : null;
  if (spec.multi) {
    const parts = [...selected];
    if (other) parts.push(`other: ${other}`);
    return `User answer to "${spec.question}" (checked, multiple allowed): ${parts.join(', ')}`;
  }
  if (other) return `User free answer to "${spec.question}": ${other}`;
  return `User answer to "${spec.question}": ${selected[0] || ''}`;
}

// Teks jawaban ringkas untuk ringkasan tree "? pertanyaan → jawaban".
function askAnswerText(result) {
  const res = strOrEmpty(result);
  if (/user cancelled question|user membatalkan pertanyaan/.test(res)) return 'cancelled by user';
  if (/no interactive terminal|tidak ada terminal interactive/.test(res)) return 'no interactive terminal';
  let m = res.match(/^(?:User answer to|Jawaban user untuk) ".*?" \((?:checked, multiple allowed|centang, boleh lebih dari satu)\): (.+)$/s);
  if (m) return m[1].trim();
  m = res.match(/^(?:User (?:free )?answer to|Jawaban (?:bebas )?user untuk) ".*": (.+)$/s);
  if (m) return m[1].trim();
  return null;
}

module.exports = { OTHER_LABEL, validateAskUser, choiceRows, createChoiceState, choiceKey, choiceLines, formatAskResult, askAnswerText, cleanText, ASK_MAX_QUESTION, ASK_MAX_LABEL, ASK_MAX_DESCRIPTION, ASK_MAX_OTHER };
