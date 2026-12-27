'use strict';
// REPL linear simpel (dipisah dari bin/keya.js, v0.32.0): loop
// input multi-baris, picker, giliran chat, slash, jobs, notifikasi.
const { AbortController, randomUUID } = require('./compat');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { StringDecoder } = require('string_decoder');
const { PassThrough } = require('stream');
const { baseURLWarning, resolveContextWindow } = require('./config');
const { runTurn, runDelegatedTurn, LinearRenderer, historyStats } = require('./agent');
const memoryLite = require('./memory-lite');
const { expandAtFiles, userContent, imageMarker } = require('./atfile');
const { largeInputWarning } = require('./request-history');
const { JobManager } = require('./jobs');
const { notify } = require('./notify');
const ui = require('./ui');
const { C } = ui;
const { PromptSession, CancelError, interactiveEnabled } = require('./prompt');
const { promptFrame } = require('./provider-wizard');
const { renderMarkdown } = require('./markdown');
const { sanitizeTerminalText } = require('./frontmatter');
const { InputTransformer, NL } = require('./multiline');
const copy = require('./copy');
const { VERSION } = require('./cli-help');
const { buildSystemPrompt, getMcp, getTodos, commandMetaNote, autoCategory, untrustedNotice } = require('./cli-project');
const { archiveSession, loadHistory, appendHistory, flushHistory, makeCompleter, notifyOn, askUserInteractive, saveCtxSession, markCheckpoint, stopJobsForExit, jobsExitNote, HISTORY_MAX } = require('./cli-session');
const { checkForUpdate } = require('./update-check');
const { chooseModelInteractive, chooseProviderInteractive, chooseSessionInteractive, resolvePicker } = require('./cli-model');
const { chooseThemeInteractive, chooseSkillInteractive, chooseAgentInteractive, chooseCommandInteractive, chooseTrustInteractive, chooseMcpInteractive, chooseFallbackInteractive, chooseRewindInteractive, chooseTodoInteractive, chooseJobsInteractive, chooseQueueInteractive, chooseComboInteractive, chooseTampilanInteractive } = require('./cli-picker');
const { processSlash, executeGoal, executeReview, executeAdvisor } = require('./cli-slash');
const resilience = require('./resilience');
const { groupHistoryBoxes, replayToolLines } = require('./history-replay');
const providerStatus = require('./provider-status');
const comboLib = require('./combo');
// Catatan/error di luar kotak giliran lewat wrapBlock yang sama
// (v0.50.0 temuan 9); banner/header/kotak sudah sadar lebar sendiri.
const log = (text) => console.log(ui.wrapBlock(text));
const err = (text) => console.error(ui.wrapBlock(text));

async function repl(cfg, flags, cwd) {
  const gate = {
    mode: flags.plan ? 'plan' : flags.yolo ? 'yolo' : 'ask',
    interactive: true, auto: false,
    ask: null, // diisi setelah rl dibuat
  };
  let messages = [{ role: 'system', content: buildSystemPrompt(cwd, cfg, null) }];
  let rl = null; // dibuat setelah animasi startup (playStartup pegang stdin mentah dulu)
  const hist = loadHistory();
  const ctx = {
    cfg, gate, cwd, picker: null, modelCache: null, sessionStats: { total: 0 },
    sessionFile: null, lastDiff: null, lastDiffs: [], sessionStart: Date.now(), log: (m) => log(m),
    readCache: new Map(), // deteksi baca-ulang read_file satu sesi (v0.15.0)
    skillCache: new Map(), // cache load_skill satu sesi (v0.18.0)
    ruleInjected: new Set(), // rule path-scoped yang sudah disuntikkan sesi ini (v0.26.0)
    sessionId: randomUUID(), // identitas sesi untuk payload hook (v0.27.0)
    hookState: {}, // SessionStart hook sekali per sesi (v0.27.0)
    systemParts: null, // bagian system prompt untuk /context (v0.26.0)
    snapshots: [], branchMeta: null, checkpointMarks: [], // /rewind + /branch (v0.28.0)
    goal: null, goalLabel: null, // /goal (v0.28.0)
    isTTY: !!(process.stdin.isTTY && process.stdout.isTTY), // trust prompt hanya di terminal asli
    getMessages: () => messages, setMessages: m => { messages = m; },
    compactAdvisor: memoryLite.createCompactAdvisor({ enabled: memoryLite.normalizeMemoryLite(cfg.memoryLite).compactAdvisor }),
    compactAdvisorWasOff: !memoryLite.normalizeMemoryLite(cfg.memoryLite).compactAdvisor,
    onTheme: () => { try { if (rl) rl.setPrompt(ui.promptStr()); } catch {} },
  };
  // Tugas background (v0.25.0): selesai -> pemberitahuan ringkas yang
  // tidak menyela ketikan/giliran (antrean; dicetak saat prompt bebas).
  const jobNotices = [];
  let turnActive = false;
  let userInteracted = false; // ketikan apa pun membatalkan header probe telat (v0.35.0)
  ctx.jobs = new JobManager({
    onDone: (j) => {
      jobNotices.push(`[bg #${j.id} ${j.status}${j.exitCode != null && j.status === 'gagal' ? ' kode keluar ' + j.exitCode : ''}] ${j.command} — output: /jobs ${j.id}`);
      if (notifyOn()) notify('Keya', `Tugas background #${j.id} ${j.status}`);
      flushJobNotices();
    },
  });
  let noticeRetryTimer = null;
  const flushJobNotices = () => {
    if (!jobNotices.length || turnActive || pumping || questionPending || !rl) return;
    // Jangan menyela ketikan (temuan 46): pemberitahuan menunggu
    // sampai baris prompt kosong, bukan menghapus jendela prompt
    // yang sedang diketik user.
    if (rl.line && rl.line.length) {
      if (!noticeRetryTimer) {
        noticeRetryTimer = setTimeout(() => { noticeRetryTimer = null; flushJobNotices(); }, 1500);
        if (noticeRetryTimer.unref) noticeRetryTimer.unref();
      }
      return;
    }
    const lines = jobNotices.splice(0);
    process.stdout.write('\r\x1b[K');
    for (const l of lines) log(C.dim(l));
    showPrompt();
  };
  // Item 4 (v0.15.0): selama giliran berjalan, echo readline DIMUTE.
  // Akar bug "You ❯ nyangkut di tengah streaming": readline tetap aktif
  // selama runTurn dan mengecho ketikan user + menggambar ulang prompt di
  // posisi kursor saat itu (di dalam kotak yang sedang streaming).
  // Mute = rl.output dialihkan ke writable buang; input tetap diproses
  // (antrean T3 utuh, Ctrl+C tetap abort), hanya gambarnya yang ditahan.
  // Prompt izin / tanya-lanjut membuka mute sesaat; showPrompt membuka.
  const devNull = new (require('stream').Writable)({ write(c, e, cb) { cb(); } });
  let inputMuted = false;
  const muteInput = () => { if (rl && !inputMuted) { inputMuted = true; rl.output = devNull; } };
  const unmuteInput = () => { if (rl && inputMuted) { inputMuted = false; rl.output = process.stdout; } };
  // Penanda pertanyaan izin sedang aktif: baris jawaban user untuk
  // rl.question TIDAK boleh ikut masuk antrean input REPL (rl.question
  // berbagi event 'line' yang sama) — dipakai handler 'line' di bawah.
  let questionPending = false;
  let activeRenderer = null; // renderer giliran berjalan (kotak izin nested di dalamnya)
  // Antrean baris REPL (T3) dideklarasikan di sini supaya handler
  // SIGINT bisa membuangnya saat Ctrl+C (temuan 36).
  const pendingLines = [];
  let pumping = false;
  // Penunggu jawaban pertanyaan satu baris (izin/tanya-lanjut).
  // Pengganti rl.question (temuan 36): rl.question yang ditinggal
  // abort tetap menelan baris berikutnya sebagai jawabannya (bocor);
  // waiter ini bisa dibatalkan bersih saat Ctrl+C.
  let lineWaiter = null;
  const askLine = (prompt) => {
    let waiter;
    const promise = new Promise(res => { waiter = res; lineWaiter = res; });
    promise.cancel = () => { if (lineWaiter === waiter) lineWaiter = null; };
    try { rl.setPrompt(prompt); rl.prompt(true); } catch { try { process.stdout.write(prompt); } catch {} }
    return promise;
  };
  const restorePrompt = () => { try { rl.setPrompt(ui.promptStr()); } catch {} };
  // Input multi-baris (v0.24.0): stdin mentah melewati InputTransformer
  // (bracketed paste + Alt+Enter/Ctrl+J -> placeholder ⏎) sebelum masuk
  // readline lewat PassThrough, jadi readline tetap melihat satu baris
  // logis. Hanya TTY dua arah; pipa = jalur lama persis.
  const ttyInput = !!(process.stdin.isTTY && process.stdout.isTTY && process.stdin.setRawMode);
  let transformer = null;
  let rlInput = null;
  const pasteMode = (on) => { if (ttyInput) { try { process.stdout.write(on ? '\x1b[?2004h' : '\x1b[?2004l'); } catch {} } };
  // Menu raw-mode lain (ask_user, /skills) memegang stdin langsung:
  // forwarding ke readline dimatikan + bracketed paste dimatikan supaya
  // tombol menu tidak bocor jadi baris antrean REPL.
  const setMenuInput = (menuActive) => {
    if (!transformer) return;
    transformer.enabled = !menuActive;
    if (menuActive) transformer.reset();
    pasteMode(!menuActive);
  };
  // Prompt izin/tanya-lanjut: jawaban satu baris — newline manual dan
  // bracketed paste dimatikan sesaat supaya Enter/Ctrl+J tetap menjawab.
  const setQuestionInput = (questionActive) => {
    if (!transformer) return;
    transformer.multiline = !questionActive;
    pasteMode(!questionActive);
  };
  // Tampilan kotak (v0.12.0): hanya TTY dua arah; pipa = perilaku lama persis.
  const boxOn = () => ui.boxEnabled(process.stdout) && !!process.stdin.isTTY;
  const printBox = (label, text, opts) => console.log(ui.renderBox(label, text, ui.boxWidth(process.stdout), opts));
  gate.ask = (summary, signal, opts = {}) => new Promise(resolve => {
    const autoCategory = opts.autoCategory || null;
    summary = sanitizeTerminalText(summary); // ESC/OSC argumen model tidak memalsukan prompt izin (v0.30.1)
    const lines = String(summary).split('\n');
    const first = lines[0].replace(/^(\w+): /, '$1 — ');
    // Mode kotak (v0.13.1): kotak izin dicetak TERBUKA (tanpa border
    // bawah), prompt rl.question hidup di dalam kotak itu, dan sesudah
    // dijawab baris prompt ditimpa ringkasan ✓/✗ lalu kotak ditutup —
    // tidak ada baris giliran yang bocor ke tepi kiri di luar border.
    // Interaksi tetap ketik y/n/a + Enter lewat rl.question (bukan raw
    // mode) demi antrean REPL T3.
    let boxCtx = null; // { nested, innerW, prompt }
    if (boxOn()) {
      // Kotak pertanyaan "? keya bertanya": isi = ringkasan tool + diff
      // preview (batas 200 baris + peringatan terpotong dari summarize()).
      // Bila kotak keya sedang terbuka, kotak izin nested di dalamnya
      // supaya satu giliran tetap satu kotak keya.
      const nested = !!(activeRenderer && activeRenderer.box && activeRenderer._boxOpen);
      const innerW = nested ? Math.max(24, ui.boxWidth(process.stdout) - 4) : ui.boxWidth(process.stdout);
      const pOpts = { open: true, termWidth: process.stdout.columns || innerW, syntax: cfg.syntaxHighlight !== false };
      if (nested) activeRenderer._writeContent(ui.permissionBox(summary, innerW, pOpts) + '\n');
      else console.log(ui.permissionBox(summary, innerW, pOpts));
      boxCtx = { nested, innerW, prompt: ui.permissionPrompt(innerW, nested, { autoCategory }) };
    } else {
      log('\n' + C.yellow('⚠ izin: ' + first));
      const pathMatch = first.match(/^(?:write_file|edit_file) — (\S+)/);
      const diffLines = ui.diffStackLines(lines.slice(1), ui.cliWidth() || 80, {
        path: pathMatch && pathMatch[1], syntax: cfg.syntaxHighlight !== false,
      });
      for (const l of diffLines) log(l);
    }
    questionPending = true;
    setQuestionInput(true);
    unmuteInput(); // prompt izin harus terlihat + echo jawaban normal
    let done = false;
    let attempts = 0;
    const finishAsk = (ans, raw = ans, aborted = false) => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener('abort', onAbortAsk);
      questionPending = false;
      setQuestionInput(false);
      muteInput(); // giliran lanjut: echo ditahan lagi sampai prompt berikut
      restorePrompt();
      const a = String(raw || '').trim().toLowerCase();
      if (boxCtx) {
        // Kursor ada di baris sesudah prompt (Enter readline). Naik ke
        // baris prompt, bersihkan, tulis ringkasan + border bawah kotak
        // izin — prompt mentah tidak tertinggal di scrollback.
        const cols = process.stdout.columns || 80;
        const rows = Math.max(1, Math.ceil((ui.visLen(boxCtx.prompt) + a.length + 1) / cols));
        let seq = aborted ? (rows > 1 ? `\x1b[${rows - 1}A` : '') : `\x1b[${rows}A`;
        for (let i = 0; i < rows; i++) seq += '\r\x1b[K' + (i < rows - 1 ? '\x1b[1B' : '');
        if (rows > 1) seq += `\x1b[${rows - 1}A`;
        process.stdout.write(seq + '\r');
        const tail = ui.permissionResultLine(ans, boxCtx.innerW, { autoCategory, aborted }) + '\n' + ui.boxBottom(boxCtx.innerW, { borderColor: C.yellow }) + '\n';
        if (boxCtx.nested && activeRenderer && activeRenderer._boxOpen) activeRenderer._writeContent(tail);
        else process.stdout.write(tail);
      } else {
        // Tanpa kotak pun hasil izin eksplisit (termasuk Ctrl+C/Esc).
        log(C.dim(copy.permissionResultText(ans, { autoCategory, aborted })));
      }
      resolve(ans);
    };
    let pending = null;
    const askOnce = (notice) => {
      if (done) return;
      const basePrompt = boxCtx ? boxCtx.prompt
        : copy.permissionPromptText({ width: ui.cliWidth() || 80, allowAuto: !!autoCategory });
      pending = askLine(notice ? C.boldYellow(notice + ' ') + basePrompt : basePrompt);
      pending.then(raw => {
        if (done) return;
        const ans = copy.parsePermissionAnswer(raw, { allowAuto: !!autoCategory });
        if (ans) { finishAsk(ans, raw); return; }
        attempts++;
        if (attempts >= copy.PERMISSION_MAX_ATTEMPTS) {
          log(C.boldYellow(`Jawaban tidak dikenal sesudah ${copy.PERMISSION_MAX_ATTEMPTS} percobaan — dianggap ditolak.`));
          finishAsk('n', raw);
          return;
        }
        askOnce(copy.permissionRetryText({
          allowAuto: !!autoCategory,
          attemptsLeft: copy.PERMISSION_MAX_ATTEMPTS - attempts,
        }));
      });
    };
    const onAbortAsk = () => { if (pending) pending.cancel(); finishAsk('n', '', true); };
    if (signal) {
      if (signal.aborted) { onAbortAsk(); return; }
      signal.addEventListener('abort', onAbortAsk, { once: true });
    }
    askOnce('');
  });
  // ask_user (v0.22.0): readline di-pause selama PromptSession memegang
  // stdin raw (pola /skills) — tombol panah/spasi/Enter tidak bocor jadi
  // baris antrean REPL, echo prompt tidak muncul di tengah kotak tanya.
  gate.askUser = async (spec) => {
    if (!interactiveEnabled()) return null;
    questionPending = true;
    setMenuInput(true);
    if (rl) rl.pause();
    try {
      const nested = !!(activeRenderer && activeRenderer.box && activeRenderer._boxOpen);
      return await askUserInteractive(spec, { nested });
    } finally {
      questionPending = false;
      setMenuInput(false);
      if (rl) rl.resume();
      if (process.stdin.resume) process.stdin.resume();
      muteInput(); // giliran lanjut: echo ditahan lagi sampai prompt berikut
    }
  };

  let ctrl = null;
  let slashCtrl = null; // AbortController slash async berjalan (temuan 36)
  const withSlashCtrl = async (fn) => {
    slashCtrl = new AbortController();
    ctx.slashSignal = slashCtrl.signal;
    try { return await fn(); }
    finally { slashCtrl = null; ctx.slashSignal = null; }
  };
  let exiting = false; // keluar sedang menunggu job mati (temuan 11)
  let exitRequested = false; // /exit eksplisit: baris sesudahnya tidak diproses
  let bar = null; // StatusBar (sticky) / LineStatus (Termux) — dibuat setelah animasi startup
  const stopBar = () => { if (bar) { try { bar.stop(); } catch {} } };
  process.on('SIGINT', async () => {
    // Ctrl+C kedua saat pembatalan pertama belum selesai (atau saat
    // keluar sedang menunggu job) memaksa keluar 130 (temuan 32).
    if ((ctrl && ctrl.signal.aborted) || (slashCtrl && slashCtrl.signal.aborted) || exiting) {
      try { if (ctx.jobs) ctx.jobs.killAllSync(); } catch {}
      try { if (ctx.mcp) ctx.mcp.closeAllSync(); } catch {}
      stopBar(); pasteMode(false);
      log('\n[dipaksa keluar]');
      process.exit(130);
    }
    // Ctrl+C membatalkan yang sedang jalan DAN membuang antrean baris
    // di belakangnya (temuan 36) — baris yang diketik sebelum Ctrl+C
    // tidak boleh jalan sendiri sesudahnya.
    if (ctrl || slashCtrl) {
      const dropped = pendingLines.length;
      pendingLines.length = 0;
      if (ctrl) ctrl.abort();
      if (slashCtrl) slashCtrl.abort();
      if (!boxOn()) log('\n[dibatalkan]' + (dropped ? ` (${dropped} baris antrean dibuang)` : ''));
    }
    else if (!exiting) {
      exiting = true;
      stopBar(); pasteMode(false);
      const r = await stopJobsForExit(ctx.jobs);
      if (r) log('\n' + jobsExitNote(r));
      log('\nSampai jumpa.');
      process.exit(0);
    }
  });
  // Jaring pengaman: proses berakhir lewat jalur mana pun (error fatal,
  // rl.close, exit) -> scroll region WAJIB direset + baris status dibersihkan
  // secara sinkron, terminal tidak boleh tertinggal dalam keadaan sticky.
  process.once('exit', () => {
    if (ctx.jobs) ctx.jobs.killAllSync(); // jaring terakhir anti-orphan (sinkron)
    if (ttyInput) { try { fs.writeSync(1, '\x1b[?2004l'); } catch {} } // bracketed paste selalu mati saat keluar
    if (bar && bar.active && bar.mode === 'sticky') {
      try { fs.writeSync(1, `\x1b[${bar.rows};1H\x1b[2K\x1b[r`); bar.active = false; } catch {}
    }
  });

  // Animasi startup v0.7.0 (logo KEYA + sapuan gradasi) — no-op total bila
  // non-TTY / NO_COLOR / TERM=dumb / KEYA_NO_ANIM=1.
  await ui.playStartup();
  if (ttyInput) {
    transformer = new InputTransformer({
      onFlush: (s) => { if (s && rlInput) rlInput.write(s); },
    });
    rlInput = new PassThrough();
    try { process.stdin.setRawMode(true); } catch {}
    process.stdin.resume();
    const stdinDecoder = new StringDecoder('utf8'); // UTF-8 terpotong antar chunk (32)
    process.stdin.on('data', (d) => {
      userInteracted = true;
      // Slash async saat menu memegang stdin (fetch model): Ctrl+C
      // tidak jadi SIGINT terminal (raw mode) dan transformer mati —
      // teruskan manual supaya slash bisa dibatalkan (temuan 36).
      if (slashCtrl && !questionPending && Buffer.isBuffer(d) && d.includes(3)) process.emit('SIGINT');
      const out = transformer.feed(Buffer.isBuffer(d) ? stdinDecoder.write(d) : String(d));
      if (out) rlInput.write(out);
    });
  }
  rl = readline.createInterface({
    input: rlInput || process.stdin, output: process.stdout, prompt: ui.promptStr(),
    ...(ttyInput ? { terminal: true } : {}),
    history: hist.slice().reverse(), historySize: HISTORY_MAX,
    completer: makeCompleter(ctx),
  });
  if (ttyInput) {
    pasteMode(true); // bracketed paste aktif selama REPL hidup
    // Ctrl+C diterjemahkan readline jadi event SIGINT di interface;
    // teruskan ke handler proses (abort giliran / keluar saat idle).
    rl.on('SIGINT', () => process.emit('SIGINT'));
  }
  // Status info (v0.8.0/v0.8.1): sticky bar nempel bawah layar (scroll
  // region 1..rows-1, baris terakhir khusus bar) HANYA di terminal non-
  // Termux. Di Termux-like (ZeroTermux dll) DECSTBM mengosongkan area chat
  // saat resize keyboard -> diganti status line yang ikut mengalir.
  // Non-TTY / KEYA_NO_BAR=1 -> bar null, footer per-giliran tetap tampil.
  const bmode = ui.barMode();
  if (bmode === 'sticky') {
    bar = new ui.StatusBar(process.stdout);
    bar.start({ provider: cfg.provider, model: cfg.model, mode: gate.mode, messages: 0, total: ctx.sessionStats.total, providerConfigured: cfg.providerConfigured, swarm: cfg.swarm, providerStatus: providerStatus.getStatus(providerStatus.keyFor(cfg)) });
    bar.onResize = () => { try { rl.prompt(true); } catch {} };
  } else if (bmode === 'line') {
    bar = new ui.LineStatus(process.stdout);
    bar.start({ provider: cfg.provider, model: cfg.model, mode: gate.mode, messages: 0, total: ctx.sessionStats.total, providerConfigured: cfg.providerConfigured, swarm: cfg.swarm, providerStatus: providerStatus.getStatus(providerStatus.keyFor(cfg)) });
  }
  const syncBar = () => {
    if (!bar || !bar.active) return;
    bar.update({
      provider: cfg.provider, model: cfg.model, mode: gate.mode, providerConfigured: cfg.providerConfigured,
      providerStatus: providerStatus.getStatus(providerStatus.keyFor(cfg)), swarm: cfg.swarm, combo: comboLib.comboInfo(cfg),
      messages: messages.filter(m => m.role !== 'system').length,
      total: ctx.sessionStats.total,
      budgetRemaining: cfg.tokenBudget
        ? Math.max(0, cfg.tokenBudget - (ctx.sessionStats.total || 0)) : null,
      goal: ctx.goalLabel || null,
    });
  };
  ctx.onTheme = () => { try { rl.setPrompt(ui.promptStr()); } catch {} syncBar(); };
  // readline memancarkan \x1b[0J (erase-below) saat menggambar prompt, yang
  // ikut menghapus baris status bar di bawah area scroll. Karena itu bar
  // SELALU digambar ulang tepat sesudah setiap rl.prompt().
  const showPrompt = () => {
    if (exiting) return; // EOF//exit: readline sudah tutup, prompt tidak digambar lagi
    unmuteInput();
    try { rl.prompt(true); } catch { return; }
    if (bar && bar.active) bar.draw();
    if (pendingCompactHeader) flushCompactHeader();
  };
  // Header ringkas (v0.35.0): banner besar hanya awal sesi//banner;
  // sesudah itu perubahan provider/model/mode/tema + hasil probe
  // startup cukup satu baris tipis terpusat. Resize tidak mencetak
  // apa-apa (status bar menggambar ulang dirinya sendiri).
  const headerInfo = () => ({
    provider: cfg.provider, model: cfg.model, mode: gate.mode,
    providerConfigured: cfg.providerConfigured,
    providerStatus: providerStatus.getStatus(providerStatus.keyFor(cfg)), swarm: cfg.swarm, combo: comboLib.comboInfo(cfg),
  });
  const printCompactHeader = () => {
    if (!process.stdout.isTTY) return;
    console.log(ui.compactHeader(headerInfo(), ui.boxWidth(process.stdout)));
    if (bar && bar.active) bar.draw();
  };
  let pendingCompactHeader = false;
  const flushCompactHeader = () => {
    // Jangan menyela user yang sudah mengetik: baris probe yang
    // telat dibuang (status tetap terlihat di status bar/header
    // berikutnya), bukan menghapus echo ketikan di tengah jalan.
    if (!pendingCompactHeader || turnActive || pumping || questionPending || !rl || exiting) return;
    if (userInteracted || rl.line) { pendingCompactHeader = false; return; }
    pendingCompactHeader = false;
    process.stdout.write('\r\x1b[K');
    printCompactHeader();
    showPrompt();
  };
  // Titik status berubah (request nyata/probe): status bar ikut.
  providerStatus.onChange(() => syncBar());
  // Batas langkah mentok (v0.15.0): tanya lanjut di dalam kotak keya.
  // y = jatah +limit langkah; n/Ctrl+C = berhenti (baris penutup S4).
  const askContinue = ({ limit, signal }) => new Promise(resolve => {
    const nested = !!(activeRenderer && activeRenderer.box && activeRenderer._boxOpen);
    const label = `Batas ${copy.fmtInt(limit)} langkah tercapai. Lanjut ${copy.fmtInt(limit)} langkah lagi? [y] lanjut · [n] berhenti + ringkasan penutup · Esc/Ctrl+C berhenti › `;
    let prompt = label;
    if (boxOn()) {
      prompt = (nested ? ui.C.dim('│') + ' ' : '') + ui.C.boldYellow(label);
    }
    let done = false;
    let pending = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      if (pending) pending.cancel(); // waiter tidak bocor menelan baris berikut (36)
      if (signal) signal.removeEventListener('abort', onAbort);
      questionPending = false;
      setQuestionInput(false);
      muteInput();
      restorePrompt();
      resolve(v);
    };
    const onAbort = () => finish(false);
    if (signal) {
      if (signal.aborted) return resolve(false);
      signal.addEventListener('abort', onAbort, { once: true });
    }
    questionPending = true;
    setQuestionInput(true);
    unmuteInput();
    let attempts = 0;
    const askOnce = (notice) => {
      pending = askLine(notice ? C.boldYellow(notice + ' ') + prompt : prompt);
      pending.then(raw => {
        if (done) return;
        const ans = copy.parsePermissionAnswer(raw, { allowAuto: false });
        if (ans) { finish(ans === 'y'); return; }
        attempts++;
        if (attempts >= copy.PERMISSION_MAX_ATTEMPTS) {
          log(C.boldYellow(`Jawaban tidak dikenal sesudah ${copy.PERMISSION_MAX_ATTEMPTS} percobaan — berhenti + ringkasan penutup.`));
          finish(false);
          return;
        }
        askOnce(copy.permissionRetryText({ allowAuto: false, attemptsLeft: copy.PERMISSION_MAX_ATTEMPTS - attempts }));
      });
    };
    askOnce('');
  });
  // Budget habis (v0.33.0): tanya lewat kotak izin yang sama;
  // y = lanjut giliran ini saja, n/Ctrl+C = berhenti jujur.
  const askBudgetContinue = async ({ used, budget, signal }) => {
    const ans = await gate.ask(
      `budget tokens sesi habis: terpakai ${copy.fmtInt(used)} dari ${copy.fmtInt(budget)} tokens. Lanjutkan melewati budget untuk giliran ini saja? (naikkan permanen: /budget <angka>)\n` + copy.onceOnlyText(),
      signal, { autoCategory: null });
    return ans === 'y';
  };
  // Antre prompt offline (v0.33.0): prompt yang gagal karena jaringan
  // disimpan persisten (~/.keya/queue.json) dan dikirim otomatis
  // begitu probe koneksi berhasil (backoff berlipat, maks 60 dtk —
  // hemat baterai/kuota). Giliran yang terputus di tengah (tool
  // sudah jalan) dilanjutkan dari riwayat tercatat, tool tidak
  // diulang. Prompt antre dari folder lain tidak dikirim otomatis
  // dari folder ini. Batal: /queue batal <nomor|id|semua>.
  const queueFile = resilience.defaultQueueFile();
  let queueWaiterCtrl = null;
  let resumePending = false;
  let queueOnlineReady = false; // drain hanya sesudah probe membuktikan online
  const queueProbeBaseMs = () => {
    const n = parseInt(process.env.KEYA_OFFLINE_PROBE_MS, 10);
    return Number.isFinite(n) && n >= 50 ? Math.min(60000, n) : 5000;
  };
  const queueHasWork = () => {
    if (resumePending) return true;
    const { items } = resilience.loadQueue(queueFile);
    return items.some(i => !i.cwd || i.cwd === cwd);
  };
  function startQueueWaiter() {
    if (queueWaiterCtrl || cfg.offlineQueue === false || exiting) return;
    if (!queueHasWork()) return;
    const ctrlQ = new AbortController();
    queueWaiterCtrl = ctrlQ;
    (async () => {
      try {
        const online = await resilience.waitForOnline({
          probe: () => resilience.probeOnline(cfg, { signal: ctrlQ.signal }),
          signal: ctrlQ.signal,
          baseMs: queueProbeBaseMs(), maxMs: 60000,
        });
        if (!online) return;
        queueOnlineReady = true;
        jobNotices.push('[queue] koneksi balik — mengirim prompt antre.');
        flushJobNotices();
        drainQueue();
      } catch {} finally {
        if (queueWaiterCtrl === ctrlQ) queueWaiterCtrl = null;
      }
    })();
  }
  function stopQueueWaiter() {
    if (queueWaiterCtrl) { try { queueWaiterCtrl.abort(); } catch {} queueWaiterCtrl = null; }
  }
  // Kirim satu item antre / lanjutkan giliran terputus, hanya saat
  // REPL benar-benar bebas (tidak menyela giliran/baris user).
  let drainRetryTimer = null;
  function drainQueue() {
    if (!queueOnlineReady) return;
    if (turnActive || pumping || pendingLines.length || questionPending || exiting || exitRequested) return;
    // Antre offline tidak menyela ketikan (temuan 46): user yang
    // sedang mengetik prompt baru tidak kehilangan jendela prompt
    // karena drain tiba-tiba memulai giliran antre. Coba lagi
    // berkala sampai baris kosong (atau user mengirim barisnya,
    // drain jalan sesudah giliran itu seperti biasa).
    if (rl && rl.line && rl.line.length) {
      if (!drainRetryTimer) {
        drainRetryTimer = setTimeout(() => { drainRetryTimer = null; drainQueue(); }, 1500);
        if (drainRetryTimer.unref) drainRetryTimer.unref();
      }
      return;
    }
    if (resumePending) {
      resumePending = false;
      runResumeTurn();
      return;
    }
    const { items } = resilience.loadQueue(queueFile);
    const item = items.find(i => !i.cwd || i.cwd === cwd);
    if (!item) return;
    // Hapus dari antre SEBELUM jalan: restart di tengah giliran tidak
    // mengirim ulang prompt yang sama (riwayat sesi yang jadi bukti).
    resilience.removeQueued(queueFile, item.id);
    runUserTurn(item.text, item.text, null, true, item.text);
  }
  ctx.queueControl = {
    file: queueFile,
    get resumePending() { return resumePending; },
    onChanged: () => { if (!queueHasWork()) stopQueueWaiter(); },
    cancelResume: () => { resumePending = false; if (!queueHasWork()) stopQueueWaiter(); },
    sendNow: () => { stopQueueWaiter(); startQueueWaiter(); },
  };
  // Simpan sesi di tengah giliran (throttle 2 dtk): crash/putus
  // meninggalkan riwayat berpasangan yang bisa dilanjutkan (/queue lanjut).
  let lastProgressSave = 0;
  const onTurnProgress = () => {
    const now = Date.now();
    if (now - lastProgressSave < 2000) return;
    lastProgressSave = now;
    try { saveCtxSession(ctx, messages); } catch {}
  };

  console.log(ui.banner({ version: VERSION, provider: cfg.provider, model: cfg.model, mode: gate.mode, cwd, providerConfigured: cfg.providerConfigured, swarm: cfg.swarm, combo: comboLib.comboInfo(cfg), providerStatus: providerStatus.getStatus(providerStatus.keyFor(cfg)) }));
  // Probe hemat status provider (v0.35.0): satu GET /models di latar
  // sesudah banner — startup tidak menunggu jaringan. Hasilnya
  // tampil sebagai header ringkas satu baris saat REPL bebas;
  // probe mati (providerProbe:false/KEYA_PROVIDER_PROBE=0) = tidak
  // ada baris tambahan, titik jujur belum diketahui.
  if (process.stdout.isTTY && cfg.providerConfigured !== false && providerStatus.probeEnabled(cfg)) {
    providerStatus.probeProvider(cfg).then((st) => {
      syncBar();
      if (st && st.state !== 'unknown') { pendingCompactHeader = true; flushCompactHeader(); }
    }).catch(() => {});
  }
  const trustNotice = untrustedNotice(cwd);
  if (trustNotice) {
    const pad = ' '.repeat(Math.max(0, Math.floor((ui.boxWidth(process.stdout) - ui.visLen(trustNotice)) / 2)));
    log(pad + C.dim(trustNotice));
  }
  const urlWarn = baseURLWarning(cfg.baseURL);
  if (urlWarn) log(C.dim(urlWarn));
  // Todo lama TIDAK ditampilkan saat startup sesi baru (v0.57.0):
  // daftar hanya tampil bila pengguna membuka /todo.
  // Pemberitahuan versi baru: cek latar maks sekali sehari, satu
  // baris lewat antrean pemberitahuan (tidak menyela ketikan/giliran).
  checkForUpdate({ current: VERSION, enabled: cfg.updateCheck !== false })
    .then(note => { if (note) { jobNotices.push(note); flushJobNotices(); } })
    .catch(() => {});
  // v0.24.5: baris status awal "sesi 0 · total 0 tok" tidak lagi
  // dicetak sesudah header — info sesi/total ada di kotak selesai.
  showPrompt();
  // Antre offline dari sesi sebelumnya (v0.33.0): kabari + kirim
  // otomatis saat koneksi hidup (hanya prompt folder ini).
  try {
    const queued = resilience.loadQueue(queueFile);
    if (queued.error) log(C.dim('[queue] ⚠ ' + queued.error));
    if (queued.items.length) {
      const mine = queued.items.filter(i => !i.cwd || i.cwd === cwd).length;
      log(C.dim(`[queue] ${copy.fmtInt(queued.items.length)} prompt antre dari sesi sebelumnya${mine ? ` — ${copy.fmtInt(mine)} untuk folder ini, terkirim otomatis saat koneksi hidup` : ' (folder lain, tidak dikirim otomatis dari sini)'} · daftar/batal: /queue`));
      showPrompt();
      startQueueWaiter();
    }
  } catch {}

  // Audit T3: busy-guard REPL linear. Dulu handler 'line' async tanpa
  // penjaga — baris yang diketik di tengah giliran menjalankan runTurn
  // KEDUA secara konkuren di array messages yang sama (riwayat kacau,
  // Ctrl+C bisa meng-abort controller yang salah). Sekarang baris masuk
  // antrean dan diproses BERURUTAN sesudah giliran aktif selesai (pola
  // pump() TUI). Ctrl+C hanya meng-abort giliran yang sedang jalan.
  let stdinClosed = false; // EOF pipa: keluar sesudah antrean habis, bukan di tengah slash async (/mcp, /doctor)
  async function pumpLines() {
    if (pumping) return;
    pumping = true;
    try {
      while (pendingLines.length) { const it = pendingLines.shift(); await handleLine(it.line, it.muted); }
    } finally {
      pumping = false;
      if (stdinClosed && !pendingLines.length) exitRepl();
      else drainQueue();
    }
  }
  rl.on('line', line => {
    // Jawaban pertanyaan satu baris dimiliki waiter, bukan antrean.
    if (lineWaiter) { const w = lineWaiter; lineWaiter = null; w(line); return; }
    if (questionPending) return;
    // muted: baris diketik saat echo ditahan (tengah giliran) — tidak ada
    // echo prompt yang perlu dihapus saat baris ini diproses nanti.
    pendingLines.push({ line, muted: inputMuted });
    pumpLines();
  });
  // Render ulang riwayat sesi /resume dalam kotak (v0.12.0, dirapihkan
  // v0.43.0): maks 12 kotak terakhir; pesan teks tetap kotak masing-
  // masing, run tool-call berurutan diringkas satu kotak tree
  // berkelompok (label bermakna, tanpa JSON mentah), hasil tool tidak
  // ditampilkan mentah. Detail langkah masuk ctx.lastTree supaya
  // /expand langkah membuka detail utuhnya.
  function renderHistoryBoxes(msgs) {
    const { boxes, hiddenCount, detailLines, resultsById } = groupHistoryBoxes(msgs, 12);
    if (hiddenCount > 0) log(C.dim(`… ${copy.fmtInt(hiddenCount)} pesan/kotak lebih lama tidak ditampilkan`));
    if (detailLines.length) ctx.lastTree = detailLines;
    const innerW = ui.boxWidth(process.stdout) - 4;
    for (const box of boxes) {
      if (box.kind === 'user') {
        printBox('You', ui.compactLargeText(String(box.text || '')));
      } else if (box.kind === 'tools') {
        printBox('keya', replayToolLines(box.calls, resultsById, innerW).join('\n'));
      } else {
        const parts = [];
        if (box.content) {
          // Riwayat ikut ter-render markdown penuh (v0.16.0) selebar kotak.
          let rendered;
          if (cfg.markdown !== false) {
            rendered = renderMarkdown(String(box.content), { width: innerW, syntax: cfg.syntaxHighlight !== false }).join('\n');
          } else {
            const md = new ui.Markdown({ gutter: false, syntax: cfg.syntaxHighlight !== false, width: innerW });
            rendered = (md.push(String(box.content) + '\n') + md.flush()).replace(/\n$/, '');
          }
          if (rendered) parts.push(rendered);
        }
        if (box.calls && box.calls.length) {
          parts.push(replayToolLines(box.calls, resultsById, innerW).join('\n'));
        }
        if (parts.length) printBox('keya', parts.join('\n'));
      }
    }
  }
  async function handleLine(line, wasMuted = false) {
    pendingCompactHeader = false; // user sudah jalan: header probe telat tidak dicetak
    // Placeholder ⏎/token tempelan -> teks asli multi-baris (v0.24.0).
    const restored = transformer ? transformer.restore(line) : line;
    appendHistory(hist, restored); // riwayat persisten: satu entri utuh
    const input = restored.trim();
    const multiline = input.includes('\n');
    if (!input) return showPrompt();
    if (ctx.picker && !multiline && !input.startsWith('/')) {
      // Audit R8: cabang picker dibungkus try/catch sama seperti cabang
      // slash — throw tak terduga tidak boleh jadi unhandled rejection.
      const label = { model: 'model', provider: 'provider', theme: 'theme', session: 'resume', 'confirm-resume': 'resume', 'confirm-delete-session': 'sessions', 'confirm-delete-all-sessions': 'sessions', skill: 'skills' }[ctx.picker.type] || 'picker';
      try {
        muteInput(); // fetch picker bisa lama: echo ditahan (item 4)
        const pickerType = ctx.picker.type;
        const out = await withSlashCtrl(() => resolvePicker(ctx, input));
        if (out) { if (boxOn()) printBox(label, out); else log(out); }
        if (out && ['model', 'provider', 'theme'].includes(pickerType)) printCompactHeader();
        if (ctx.resumedMessages) {
          const msgs = ctx.resumedMessages;
          ctx.resumedMessages = null;
          if (boxOn()) renderHistoryBoxes(msgs);
        }
      } catch (e) { if (e && (e.name === 'CancelError' || e.name === 'AbortError')) log(C.dim('[dibatalkan]')); else err(C.red('✗ ' + e.message)); }
      syncBar(); // pilihan picker (model/provider) langsung tercermin di status
      return showPrompt();
    }
    // Slash hanya satu baris: tempelan multi-baris yang diawali '/'
    // adalah pesan biasa, bukan perintah (v0.24.0).
    if (multiline) ctx.picker = null;
    if (!multiline && input.startsWith('/')) {
      ctx.picker = null; // slash apa pun melepas picker basi (temuan 8)
      // /model, /models, /provider di TTY = menu panah/filter (v0.24.7).
      // Dulu /models hanya mencetak daftar polos tanpa prompt, jadi angka
      // pilihan user bocor jadi pesan chat. Sekarang PromptSession
      // memegang stdin raw (readline pause + bracketed paste mati, pola
      // /skills/ask_user): semua tombol milik menu sampai Enter/Esc.
      if ((input === '/model' || input === '/models' || input === '/provider') && interactiveEnabled()) {
        const isProvider = input === '/provider';
        setMenuInput(true);
        rl.pause();
        const session = new PromptSession({ frame: promptFrame(isProvider ? 'provider' : 'models') });
        const pick = async (opts) => {
          try {
            const value = isProvider
              ? await session.selectList(opts)
              : await session.filterSelect(opts);
            return { value, summarized: true };
          } catch (e) {
            if (e instanceof CancelError) return { cancelled: true, summarized: true };
            throw e;
          }
        };
        try {
          const result = await withSlashCtrl(() => isProvider
            ? chooseProviderInteractive(ctx, pick)
            : chooseModelInteractive(ctx, pick, { onRefresh: (name) => log(C.dim(`Mengambil daftar model dari ${name}…`)) }));
          if (result.output && !result.summarized) {
            if (boxOn()) printBox(isProvider ? 'provider' : 'models', result.output);
            else log(ui.wrapBlock(sanitizeTerminalText(result.output)));
          } else if (result.notice) {
            // Ringkasan menu sudah tampil; baris ini memastikan status
            // simpan permanen (atau gagalnya) tetap terlihat jelas.
            log(result.notice.startsWith('⚠') ? C.yellow(result.notice) : C.dim(result.notice));
          }
        } catch (e) { if (e && (e.name === 'CancelError' || e.name === 'AbortError')) log(C.dim('[dibatalkan]')); else err(C.red('✗ ' + e.message)); }
        finally {
          session.close();
          setMenuInput(false);
          rl.resume();
          if (process.stdin.resume) process.stdin.resume();
        }
        syncBar();
        printCompactHeader();
        return showPrompt();
      }
      // /sessions dan /resume tanpa argumen di TTY = picker sesi
      // langsung (v0.59.0): menu panah + filter, Enter buka,
      // Ctrl+D hapus, Esc batal. Sub-perintah (cari/ekspor/hapus)
      // dan pipa tetap jalur processSlash daftar teks.
      if ((input === '/sessions' || input === '/resume') && interactiveEnabled()) {
        setMenuInput(true);
        rl.pause();
        const session = new PromptSession({ frame: promptFrame('sessions') });
        const pick = async (opts) => {
          try { return { value: await session.filterSelect(opts), summarized: true }; }
          catch (e) {
            if (e instanceof CancelError) return { cancelled: true, summarized: true };
            throw e;
          }
        };
        try {
          const result = await withSlashCtrl(() => chooseSessionInteractive(ctx, pick));
          if (result.output) {
            if (boxOn()) printBox('sessions', sanitizeTerminalText(result.output));
            else log(ui.wrapBlock(sanitizeTerminalText(result.output)));
          }
          if (ctx.resumedMessages) {
            const msgs = ctx.resumedMessages;
            ctx.resumedMessages = null;
            if (boxOn()) renderHistoryBoxes(msgs);
          }
        } catch (e) { if (e && (e.name === 'CancelError' || e.name === 'AbortError')) log(C.dim('[dibatalkan]')); else err(C.red('✗ ' + e.message)); }
        finally {
          session.close();
          setMenuInput(false);
          rl.resume();
          if (process.stdin.resume) process.stdin.resume();
        }
        syncBar();
        return showPrompt();
      }
      // Picker /theme, /skills, /agents, /commands, /trust di TTY
      // (v0.60.0) + /mcp, /fallback, /rewind, /checkpoint daftar,
      // /rollback, /todo, /jobs, /queue (v0.61.0): menu panah +
      // filter yang sama dengan /models dan /sessions. Tanpa
      // argumen saja — slash berargumen dan pipa tetap jalur
      // processSlash lama. Readline di-pause selama PromptSession
      // memegang stdin raw, lalu dilanjutkan lagi. Hasil runSlash
      // (/commands, login/logout MCP) dijalankan sesudah sesi
      // picker ditutup, persis seperti diketik.
      const pickerSlash = {
        '/theme': ['theme', (pick) => chooseThemeInteractive(ctx, pick)],
        '/skills': ['skills', (pick) => chooseSkillInteractive(ctx, pick)],
        '/agents': ['agents', (pick) => chooseAgentInteractive(ctx, pick)],
        '/trust': ['trust', (pick) => chooseTrustInteractive(ctx, pick)],
        '/mcp': ['mcp', (pick) => chooseMcpInteractive(ctx, pick)],
        '/fallback': ['fallback', (pick) => chooseFallbackInteractive(ctx, pick)],
        '/rewind': ['rewind', (pick) => chooseRewindInteractive(ctx, pick)],
        '/checkpoint daftar': ['checkpoint', (pick) => chooseRewindInteractive(ctx, pick)],
        '/rollback': ['rollback', (pick) => chooseRewindInteractive(ctx, pick)],
        '/todo': ['todo', (pick) => chooseTodoInteractive(ctx, pick)],
        '/jobs': ['jobs', (pick) => chooseJobsInteractive(ctx, pick)],
        '/queue': ['queue', (pick) => chooseQueueInteractive(ctx, pick)],
        '/combo': ['combo', (pick, askText) => chooseComboInteractive(ctx, pick, askText)],
        '/tampilan': ['tampilan', (pick) => chooseTampilanInteractive(ctx, pick)],
      }[input];
      if ((pickerSlash || input === '/commands') && interactiveEnabled()) {
        const label = pickerSlash ? pickerSlash[0] : 'commands';
        setMenuInput(true);
        rl.pause();
        const session = new PromptSession({ frame: promptFrame(label) });
        const pick = async (opts) => {
          try { return { value: await session.filterSelect(opts), summarized: true }; }
          catch (e) {
            if (e instanceof CancelError) return { cancelled: true, summarized: true };
            throw e;
          }
        };
        const askText = async ({ label: textLabel, hint }) => {
          try { return { value: await session.textInput({ label: textLabel, hint }) }; }
          catch (e) {
            if (e instanceof CancelError) return { cancelled: true };
            throw e;
          }
        };
        let result = null;
        try {
          result = await withSlashCtrl(() => pickerSlash
            ? pickerSlash[1](pick, askText)
            : chooseCommandInteractive(ctx, pick, askText));
        } catch (e) {
          if (e && (e.name === 'CancelError' || e.name === 'AbortError')) log(C.dim('[dibatalkan]'));
          else err(C.red('✗ ' + e.message));
        } finally {
          session.close();
          setMenuInput(false);
          rl.resume();
          if (process.stdin.resume) process.stdin.resume();
        }
        if (result && result.runSlash) {
          // Command terpilih dijalankan persis seperti diketik:
          // sesi picker sudah ditutup, prompt trust/giliran berjalan
          // lewat jalur slash biasa (riwayat mencatat slash-nya).
          return handleLine(result.runSlash, true);
        }
        if (result && result.output) {
          if (boxOn()) printBox(label, sanitizeTerminalText(result.output));
          else log(ui.wrapBlock(sanitizeTerminalText(result.output)));
          if (result.compactHeader) printCompactHeader();
        }
        syncBar();
        return showPrompt();
      }
      let slashRun = null;
      let slashGoal = null;
      let slashReview = null;
      let slashAdvisor = null;
      try {
        muteInput(); // slash async (/compact, /model fetch): echo ditahan
        const r = await withSlashCtrl(() => processSlash(input, ctx));
        if (r.exit) { exitRequested = true; return rl.close(); }
        if (r.resumeTurn) { if (r.output) log(C.dim(r.output)); return runResumeTurn(); }
        if (r.runPrompt != null) slashRun = r; // custom command: jalan sebagai giliran
        else if (r.runGoal) slashGoal = r.runGoal;
        else if (r.runReview) slashReview = r.runReview;
        else if (r.runAdvisor) slashAdvisor = r.runAdvisor;
        else if (r.banner) {
          // /banner: banner besar lagi atas permintaan, tanpa kotak
          // pembungkus dobel; logo animasi hanya di TTY.
          await ui.playStartup();
          console.log(r.output);
        }
        else if (r.compactHeaderOnly) {
          console.log(r.output);
        }
        else if (r.output) {
          // Output slash/picker dikotakkan berlabel nama perintahnya;
          // interaksi picker (ketik nomor) tidak berubah.
          if (boxOn()) printBox(input.slice(1).split(/\s+/)[0] || 'keya', sanitizeTerminalText(r.output));
          else log(ui.wrapBlock(sanitizeTerminalText(r.output)));
          // Ganti provider/model/mode/tema//clear: header berikutnya
          // ringkas satu baris, bukan kotak banner besar lagi.
          if (r.compactHeader) printCompactHeader();
        }
      } catch (e) {
        if (e && (e.name === 'AbortError' || e.name === 'CancelError')) log(C.dim('[dibatalkan]'));
        else err(C.red('✗ ' + e.message));
      }
      if (slashRun) return runUserTurn(input, slashRun.runPrompt, slashRun.commandMeta, wasMuted, line);
      if (slashGoal || slashReview || slashAdvisor) {
        // Satu AbortController untuk seluruh loop/review: Ctrl+C
        // berhenti bersih, bukan keluar proses.
        ctrl = new AbortController();
        const io = {
          log: (t) => { if (boxOn()) printBox(slashGoal ? 'goal' : slashAdvisor ? 'advisor' : 'review', t); else log(t); },
          getSignal: () => ctrl.signal,
          setGoalLabel: () => syncBar(),
          runGoalTurn: async (prompt) => {
            if (messages[0] && messages[0].role === 'system') {
              messages[0] = { role: 'system', content: buildSystemPrompt(cwd, cfg, ctx) };
            }
            messages.push({ role: 'user', content: prompt });
            const renderer = new LinearRenderer(process.stdout, bar, { markdown: cfg.markdown !== false, syntax: cfg.syntaxHighlight !== false, treeDiff: cfg.treeDiff, treeDiffLines: cfg.treeDiffLines, live: cfg.liveTrace, cwd: process.cwd(), diffStore: ctx });
            renderer.sessionStats = ctx.sessionStats;
            renderer.getMessageCount = () => messages.filter(m => m.role !== 'system').length;
            activeRenderer = renderer;
            turnActive = true;
            muteInput();
            try {
              await runTurn(cfg, messages, { cwd, gate, askFirstTokenTimeout: interactiveEnabled() ? (spec) => gate.askUser(spec) : null, signal: ctrl.signal, sessionStats: ctx.sessionStats, renderer, askContinue, readCache: ctx.readCache, skillCache: ctx.skillCache, jobs: ctx.jobs, ruleInjected: ctx.ruleInjected, sessionId: ctx.sessionId, hookState: ctx.hookState, onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx), todosState: getTodos(ctx) });
            } finally { try { saveCtxSession(ctx, messages); } catch {} activeRenderer = null; turnActive = false; }
            for (let i = messages.length - 1; i >= 0; i--) {
              if (messages[i].role === 'assistant' && messages[i].content) return messages[i].content;
            }
            return '';
          },
        };
        try {
          if (slashGoal) await executeGoal(ctx, slashGoal, io);
          else if (slashAdvisor) await executeAdvisor(ctx, slashAdvisor, io);
          else await executeReview(ctx, slashReview, io);
        } catch (e) {
          if (e && (e.name === 'AbortError' || e.name === 'CancelError')) log(C.dim('[dibatalkan]'));
          else err(C.red('✗ ' + e.message));
        } finally { ctrl = null; }
        syncBar();
        return showPrompt();
      }
      syncBar();
      return showPrompt();
    }
    return runUserTurn(input, input, null, wasMuted, line);
  }
  // Satu giliran user: pesan biasa atau custom command (display = yang
  // diketik user, promptText = template ter-expand, meta = model/mode/
  // agent frontmatter yang berlaku giliran ini saja lalu dipulihkan).
  async function runUserTurn(display, promptText, meta, wasMuted, line) {
    const { text, notes, images } = expandAtFiles(promptText, cwd);
    for (const n of notes) log(C.dim('⚠ @file: ' + n));
    const pasteWarn = largeInputWarning(Buffer.byteLength(promptText, 'utf8'), 'tempelan/prompt');
    if (pasteWarn) log(C.dim('⚠ ' + pasteWarn));
    if (boxOn()) {
      // Ganti echo prompt "You ❯ <input>" dengan kotak "You": hapus baris
      // prompt yang baru ter-echo (perkiraan baris dari lebar terminal),
      // lalu cetak kotak berisi teks asli user.
      const cols = process.stdout.columns || 80;
      // Baris antrean dari tengah giliran (echo dimute): yang tampil hanya
      // prompt kosong 1 baris — hapus itu saja, jangan baris di atasnya.
      // Yang ter-echo adalah baris mentah readline (placeholder ⏎/token
      // tempelan), bukan teks multi-baris hasil restore — hitung dari itu.
      const rows = wasMuted ? 1 : Math.max(1, Math.ceil((ui.LABEL_W + [...line].length + 1) / cols));
      process.stdout.write(`\x1b[${rows}A\r\x1b[J`);
      printBox('You', ui.compactLargeText(display) + (images.length ? '\n' + images.map(imageMarker).join('\n') : ''));
      if (bar && bar.active) bar.draw();
    }
    const metaNote = commandMetaNote(meta);
    if (metaNote) log(C.dim(metaNote));
    // Indeks skill + rules disegarkan tiap giliran: yang baru dipasang /
    // dipercaya langsung dikenal model tanpa restart.
    if (messages[0] && messages[0].role === 'system') {
      messages[0] = { role: 'system', content: buildSystemPrompt(cwd, cfg, ctx) };
    }
    const turnStartLen = messages.length;
    messages.push({ role: 'user', content: userContent(text, images) });
    const prevModel = cfg.model;
    const prevMode = gate.mode;
    if (meta && meta.model && !meta.agent) cfg.model = meta.model;
    if (meta && meta.mode) gate.mode = meta.mode;
    ctrl = new AbortController();
    // Renderer eksplisit supaya status bar (bila aktif) ikut mengemudi footer/fase.
    const renderer = new LinearRenderer(process.stdout, bar, { markdown: cfg.markdown !== false, syntax: cfg.syntaxHighlight !== false, treeDiff: cfg.treeDiff, treeDiffLines: cfg.treeDiffLines, live: cfg.liveTrace, cwd: process.cwd(), diffStore: ctx });
    renderer.sessionStats = ctx.sessionStats;
    renderer.getMessageCount = () => messages.filter(m => m.role !== 'system').length;
    activeRenderer = renderer;
    turnActive = true;
    muteInput(); // echo ketikan di tengah giliran ditahan (item 4)
    try {
      if (meta && meta.agent) {
        await runDelegatedTurn(cfg, messages, { cwd, gate, signal: ctrl.signal, sessionStats: ctx.sessionStats, renderer, jobs: ctx.jobs, sessionId: ctx.sessionId, hookState: ctx.hookState, agentName: meta.agent, task: text, model: meta.model, onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx) });
      } else {
        await runTurn(cfg, messages, { cwd, gate, askFirstTokenTimeout: interactiveEnabled() ? (spec) => gate.askUser(spec) : null, signal: ctrl.signal, sessionStats: ctx.sessionStats, renderer, askContinue, askBudgetContinue, onProgress: onTurnProgress, readCache: ctx.readCache, skillCache: ctx.skillCache, jobs: ctx.jobs, ruleInjected: ctx.ruleInjected, sessionId: ctx.sessionId, hookState: ctx.hookState, onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx), todosState: getTodos(ctx) });
      }
      if (notifyOn()) notify('Keya', 'Selesai menjawab');
    } catch (e) {
      // Jaringan putus (v0.33.0): prompt belum sempat diproses ->
      // antre persisten + kirim otomatis saat online; giliran sudah
      // jalan sebagian -> lanjut dari riwayat tercatat. Gambar dan
      // delegasi agent tidak diantre (tidak bisa direplay utuh).
      if (resilience.isNetworkError(e)) queueOnlineReady = false;
      const canQueue = cfg.offlineQueue !== false && resilience.isNetworkError(e) &&
        !(meta && meta.agent);
      const progressed = messages.slice(turnStartLen + 1)
        .some(m => m.role === 'assistant' || m.role === 'tool');
      // Token pertama ganti/batal (temuan 46): pesan user belum
      // diproses apa pun — buang dari riwayat supaya kirim ulang
      // sesudah /models tidak menggandakan pesan yang sama. Bila
      // langkah tool sudah tercatat, riwayat utuh (tidak yatim).
      if (e && e.code === 'KEYA_FIRST_TOKEN_TIMEOUT' && !progressed) {
        messages.length = turnStartLen;
      }
      if (canQueue && !progressed && !images.length) {
        messages.length = turnStartLen; // prompt pindah ke antre, bukan dobel di riwayat
        try {
          const item = resilience.enqueuePrompt(queueFile, { text: promptText, cwd });
          const pos = resilience.loadQueue(queueFile).items.length;
          log(C.dim(`[queue] jaringan putus — prompt diantre [${item.id}] posisi ${copy.fmtInt(pos)}, terkirim otomatis saat koneksi balik. Batal: /queue batal ${item.id} · daftar: /queue`));
          startQueueWaiter();
        } catch (qe) {
          err(C.red('✗ ' + e.message + ' (gagal mengantre: ' + qe.message + ')'));
        }
      } else if (canQueue && progressed) {
        resumePending = true;
        log(C.dim('[queue] jaringan putus di tengah giliran — hasil tool yang tercatat tidak akan diulang; giliran dilanjutkan otomatis saat koneksi balik (atau /queue lanjut). Batalkan lanjut otomatis: /queue batal semua.'));
        startQueueWaiter();
      } else if (e.name !== 'AbortError') {
        err(C.red('✗ ' + e.message +
          (canQueue && images.length ? ' (prompt bergambar tidak diantre — kirim ulang manual saat online)' : '')));
        if (notifyOn()) notify('Keya', 'Gagal: ' + e.message);
      }
    } finally {
      try { saveCtxSession(ctx, messages); } catch {} // abort/error pun tersimpan (37)
      ctrl = null; activeRenderer = null; turnActive = false;
      cfg.model = prevModel; gate.mode = prevMode; // meta command hanya giliran itu
    }
    syncBar();
    console.log('');
    showPrompt();
    flushJobNotices();
    drainQueue();
  }
  // Lanjutkan giliran terputus dari riwayat tercatat (v0.33.0):
  // tanpa pesan user baru, tool selesai tidak diulang.
  async function runResumeTurn() {
    if (messages[0] && messages[0].role === 'system') {
      messages[0] = { role: 'system', content: buildSystemPrompt(cwd, cfg, ctx) };
    }
    ctrl = new AbortController();
    const renderer = new LinearRenderer(process.stdout, bar, { markdown: cfg.markdown !== false, syntax: cfg.syntaxHighlight !== false, treeDiff: cfg.treeDiff, treeDiffLines: cfg.treeDiffLines, live: cfg.liveTrace, cwd: process.cwd(), diffStore: ctx });
    renderer.sessionStats = ctx.sessionStats;
    renderer.getMessageCount = () => messages.filter(m => m.role !== 'system').length;
    activeRenderer = renderer;
    turnActive = true;
    muteInput();
    try {
      await runTurn(cfg, messages, { cwd, gate, askFirstTokenTimeout: interactiveEnabled() ? (spec) => gate.askUser(spec) : null, signal: ctrl.signal, sessionStats: ctx.sessionStats, renderer, askContinue, askBudgetContinue, onProgress: onTurnProgress, readCache: ctx.readCache, skillCache: ctx.skillCache, jobs: ctx.jobs, ruleInjected: ctx.ruleInjected, sessionId: ctx.sessionId, hookState: ctx.hookState, onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx), todosState: getTodos(ctx) });
      if (notifyOn()) notify('Keya', 'Selesai menjawab');
    } catch (e) {
      if (resilience.isNetworkError(e)) queueOnlineReady = false;
      if (cfg.offlineQueue !== false && resilience.isNetworkError(e)) {
        resumePending = true;
        log(C.dim('[queue] masih offline — giliran tetap menunggu koneksi, dilanjutkan otomatis saat online (atau /queue lanjut).'));
        startQueueWaiter();
      } else if (e.name !== 'AbortError') {
        err(C.red('✗ ' + e.message));
      }
    } finally {
      try { saveCtxSession(ctx, messages); } catch {}
      // Memory-lite (v0.39.0): summary hanya bila opt-in; advisor
      // hanya menyarankan, tidak memadatkan sendiri.
      try {
        const ml = memoryLite.normalizeMemoryLite(cfg.memoryLite);
        if (ml.summary) memoryLite.writeSessionSummary({ cwd, messages });
        if (ml.compactAdvisor) {
          if (!ctx.compactAdvisor || ctx.compactAdvisorWasOff) { ctx.compactAdvisor = memoryLite.createCompactAdvisor({ enabled: true }); ctx.compactAdvisorWasOff = false; }
          const toolCalls = messages.filter(m => m.role === 'tool').length;
          const advice = ctx.compactAdvisor.check({ toolCalls, tokens: historyStats(messages).tokens, window: resolveContextWindow(cfg) });
          if (advice) log(C.dim(advice));
        }
      } catch {}
      ctrl = null; activeRenderer = null; turnActive = false;
    }
    syncBar();
    console.log('');
    showPrompt();
    flushJobNotices();
    drainQueue();
  }
  async function exitRepl() {
    if (exiting) return; // jalur SIGINT yang mengurus exit
    exiting = true;
    // EOF pipa: baris yang sudah terantre tetap diproses sampai habis
    // dulu (mis. /jobs stop yang sekarang menunggu proses mati tidak
    // boleh memotong /jobs+/exit sesudahnya). /exit eksplisit tidak
    // menguras antrean. Pertanyaan izin yang menggantung karena EOF
    // tidak akan terjawab — berhenti menunggu, langsung keluar.
    while (!exitRequested && (pumping || pendingLines.length)) {
      if (questionPending) break;
      await new Promise(r => setTimeout(r, 25));
    }
    stopQueueWaiter();
    flushHistory(hist); stopBar(); pasteMode(false);
    const r = await stopJobsForExit(ctx.jobs);
    if (r) log(jobsExitNote(r));
    if (ctx.mcp) ctx.mcp.closeAllSync(); // server MCP tidak ditinggal jadi zombie
    process.exit(0);
  }
  rl.on('close', () => {
    stdinClosed = true;
    if (!pumping && !pendingLines.length) exitRepl();
  });
}

module.exports = { repl };
