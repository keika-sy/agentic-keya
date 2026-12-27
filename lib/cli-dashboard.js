'use strict';
// Dashboard TUI opt-in --dashboard (dipisah dari bin/keya.js,
// v0.32.0): wiring Tui ke giliran agent + slash + picker.
const { AbortController, randomUUID } = require('./compat');
const { baseURLWarning } = require('./config');
const { runTurn, runDelegatedTurn } = require('./agent');
const { expandAtFiles, userContent, imageMarker } = require('./atfile');
const { JobManager } = require('./jobs');
const { notify } = require('./notify');
const { Tui } = require('./tui');
const copy = require('./copy');
const ui = require('./ui');
const { largeInputWarning } = require('./request-history');
const { VERSION } = require('./cli-help');
const { buildSystemPrompt, getMcp, getTodos, commandMetaNote, autoCategory, untrustedNotice } = require('./cli-project');
const { archiveSession, notifyOn, saveCtxSession, markCheckpoint, stopJobsForExit, jobsExitNote } = require('./cli-session');
const { chooseModelInteractive, chooseProviderInteractive, chooseSessionInteractive, resolvePicker } = require('./cli-model');
const { chooseThemeInteractive, chooseSkillInteractive, chooseAgentInteractive, chooseCommandInteractive, chooseTrustInteractive, chooseMcpInteractive, chooseFallbackInteractive, chooseRewindInteractive, chooseTodoInteractive, chooseJobsInteractive, chooseQueueInteractive, chooseComboInteractive, chooseTampilanInteractive } = require('./cli-picker');
const { processSlash, executeGoal, executeReview, executeAdvisor } = require('./cli-slash');
const providerStatus = require('./provider-status');

async function replTui(cfg, flags, cwd) {
  const gate = { mode: flags.plan ? 'plan' : flags.yolo ? 'yolo' : 'ask', interactive: true, auto: false, ask: null };
  let messages = [{ role: 'system', content: buildSystemPrompt(cwd, cfg, null) }];
  let ctrl = null;
  let exited = false;
  const ctx = {
    cfg, gate, cwd, picker: null, modelCache: null, sessionStats: { total: 0 },
    sessionFile: null, lastDiff: null, lastDiffs: [], dashboard: true, sessionStart: Date.now(), log: null,
    readCache: new Map(),
    skillCache: new Map(),
    ruleInjected: new Set(),
    sessionId: randomUUID(),
    hookState: {},
    systemParts: null,
    snapshots: [], branchMeta: null, checkpointMarks: [],
    goal: null, goalLabel: null,
    isTTY: true, // dashboard hanya jalan di TTY
    getMessages: () => messages, setMessages: m => { messages = m; },
    onTheme: null, // dashboard: aksen header mengikuti palet C dinamis otomatis
  };
  // Slash async dashboard (temuan 36): Ctrl+C membatalkan slash yang
  // berjalan (bukan keluar proses), antrean baris dibuang di onCtrlC.
  const withSlashCtrl = async (fn) => {
    ctrl = new AbortController();
    ctx.slashSignal = ctrl.signal;
    try { return await fn(); }
    finally { ctrl = null; ctx.slashSignal = null; }
  };
  const tui = new Tui({
    version: VERSION,
    cfg,
    cwd,
    diffStore: ctx,
    getMode: () => gate.mode,
    onCtrlC: async () => {
      if ((ctrl && ctrl.signal.aborted) || exited) {
        try { if (ctx.jobs) ctx.jobs.killAllSync(); } catch {}
        try { if (ctx.mcp) ctx.mcp.closeAllSync(); } catch {}
        tui.stop(); process.exit(130);
      }
      if (ctrl) {
        const dropped = tui.lineQueue.length;
        tui.lineQueue.length = 0; // antrean dibuang, tidak jalan sesudah batal (36)
        ctrl.abort();
        tui.addChat('system', '[dibatalkan]' + (dropped ? ` (${copy.fmtInt(dropped)} baris antrean dibuang)` : ''));
      }
      else if (!exited) {
        exited = true;
        await stopJobsForExit(ctx.jobs);
        tui.stop(); process.exit(0);
      }
    },
    onExit: () => { exited = true; },
    onLine: (input) => handleDashboardLine(input),
  });
  async function handleDashboardLine(input) {
    const multiline = String(input).includes('\n');
    if (ctx.picker && !multiline && !input.startsWith('/')) {
      const out = await withSlashCtrl(() => resolvePicker(ctx, input));
      if (out) tui.addChat('system', out);
      return;
    }
    if (multiline) ctx.picker = null;
    if (!multiline && input.startsWith('/')) ctx.picker = null; // slash melepas picker basi (temuan 8)
    let promptText = input;
    let meta = null;
    if (!multiline && input.startsWith('/')) {
      // Dashboard: picker model/provider di panel EKSEKUSI (v0.24.7),
      // tombol dimiliki picker — tidak bocor jadi pesan chat.
      if (input === '/model' || input === '/models' || input === '/provider') {
        const isProvider = input === '/provider';
        try {
          const pick = (opts) => tui.waitFilterPicker(opts);
          const result = await withSlashCtrl(() => isProvider
            ? chooseProviderInteractive(ctx, pick)
            : chooseModelInteractive(ctx, pick, { onRefresh: (name) => tui.addChat('system', `Mengambil daftar model dari ${name}…`) }));
          if (result.output) tui.addChat('system', result.output);
        } catch (e) { tui.addChat('system', e && e.name === 'AbortError' ? '[dibatalkan]' : '✗ ' + e.message); }
        return;
      }
      if (input === '/sessions' || input === '/resume') {
        try {
          const pick = (opts) => tui.waitFilterPicker(opts);
          const result = await withSlashCtrl(() => chooseSessionInteractive(ctx, pick));
          if (result.output) tui.addChat('system', result.output);
          if (ctx.resumedMessages) ctx.resumedMessages = null;
        } catch (e) { tui.addChat('system', e && e.name === 'AbortError' ? '[dibatalkan]' : '✗ ' + e.message); }
        return;
      }
      // Picker /theme, /skills, /agents, /commands, /trust
      // (v0.60.0) + /mcp, /fallback, /rewind, /checkpoint daftar,
      // /rollback, /todo, /jobs, /queue (v0.61.0): panel EKSEKUSI
      // yang sama dengan /models dan /sessions. Tanpa argumen saja;
      // berargumen tetap slash lama. Hasil runSlash (/commands,
      // login/logout MCP) dijalankan persis seperti diketik.
      const pickerSlash = {
        '/theme': (pick) => chooseThemeInteractive(ctx, pick),
        '/skills': (pick) => chooseSkillInteractive(ctx, pick),
        '/agents': (pick) => chooseAgentInteractive(ctx, pick),
        '/trust': (pick) => chooseTrustInteractive(ctx, pick),
        '/mcp': (pick) => chooseMcpInteractive(ctx, pick),
        '/fallback': (pick) => chooseFallbackInteractive(ctx, pick),
        '/rewind': (pick) => chooseRewindInteractive(ctx, pick),
        '/checkpoint daftar': (pick) => chooseRewindInteractive(ctx, pick),
        '/rollback': (pick) => chooseRewindInteractive(ctx, pick),
        '/todo': (pick) => chooseTodoInteractive(ctx, pick),
        '/jobs': (pick) => chooseJobsInteractive(ctx, pick),
        '/queue': (pick) => chooseQueueInteractive(ctx, pick),
        '/combo': (pick, askText) => chooseComboInteractive(ctx, pick, askText),
        '/tampilan': (pick) => chooseTampilanInteractive(ctx, pick),
      }[input];
      if (pickerSlash || input === '/commands') {
        try {
          const pick = (opts) => tui.waitFilterPicker(opts);
          const askText = (opts) => tui.waitTextInput(opts);
          const result = await withSlashCtrl(() => pickerSlash
            ? pickerSlash(pick, askText)
            : chooseCommandInteractive(ctx, pick, askText));
          if (result.runSlash) {
            // Dijalankan persis seperti diketik (trust prompt dan
            // giliran lewat jalur slash biasa).
            return handleDashboardLine(result.runSlash);
          }
          if (result.output) tui.addChat('system', result.output);
        } catch (e) { tui.addChat('system', e && e.name === 'AbortError' ? '[dibatalkan]' : '✗ ' + e.message); }
        return;
      }
      try {
        const r = await withSlashCtrl(() => processSlash(input, ctx));
        if (r.exit) return 'exit';
        if (r.runGoal || r.runReview || r.runAdvisor) {
          ctrl = new AbortController();
          const io = {
            log: (t) => tui.addChat('system', t),
            getSignal: () => ctrl.signal,
            setGoalLabel: (label) => { if (label) tui.setStatus('goal ' + label); },
            runGoalTurn: async (prompt) => {
              if (messages[0] && messages[0].role === 'system') {
                messages[0] = { role: 'system', content: buildSystemPrompt(cwd, cfg, ctx) };
              }
              messages.push({ role: 'user', content: prompt });
              tui.addChat('user', ui.compactLargeText(prompt));
              try {
                await runTurn(cfg, messages, {
                  cwd, gate, signal: ctrl.signal, renderer: tui, sessionStats: ctx.sessionStats,
                  readCache: ctx.readCache, skillCache: ctx.skillCache, ruleInjected: ctx.ruleInjected,
                  sessionId: ctx.sessionId, hookState: ctx.hookState, jobs: ctx.jobs,
                  onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx), todosState: getTodos(ctx),
                });
              } finally { try { saveCtxSession(ctx, messages); } catch {} tui.setStatus('idle'); }
              for (let i = messages.length - 1; i >= 0; i--) {
                if (messages[i].role === 'assistant' && messages[i].content) return messages[i].content;
              }
              return '';
            },
          };
          try {
            if (r.runGoal) await executeGoal(ctx, r.runGoal, io);
            else if (r.runAdvisor) await executeAdvisor(ctx, r.runAdvisor, io);
            else await executeReview(ctx, r.runReview, io);
          } finally { ctrl = null; tui.setStatus('idle'); }
          return;
        }
        if (r.runPrompt != null) { promptText = r.runPrompt; meta = r.commandMeta; }
        else {
          if (r.output) tui.addChat('system', r.output);
          return;
        }
      } catch (e) { tui.addChat('system', e && e.name === 'AbortError' ? '[dibatalkan]' : '✗ ' + e.message); return; }
    }
    const { text, notes, images } = expandAtFiles(promptText, cwd);
    for (const n of notes) tui.addChat('system', '⚠ @file: ' + n);
    const pasteWarn = largeInputWarning(Buffer.byteLength(promptText, 'utf8'), 'tempelan/prompt');
    if (pasteWarn) tui.addChat('system', '⚠ ' + pasteWarn);
    tui.addChat('user', ui.compactLargeText(input) + (images.length ? '\n' + images.map(imageMarker).join('\n') : ''));
    const metaNote = commandMetaNote(meta);
    if (metaNote) tui.addChat('system', metaNote);
    if (messages[0] && messages[0].role === 'system') {
      messages[0] = { role: 'system', content: buildSystemPrompt(cwd, cfg, ctx) };
    }
    messages.push({ role: 'user', content: userContent(text, images) });
    const prevModel = cfg.model;
    const prevMode = gate.mode;
    if (meta && meta.model && !meta.agent) cfg.model = meta.model;
    if (meta && meta.mode) gate.mode = meta.mode;
    ctrl = new AbortController();
    try {
      if (meta && meta.agent) {
        await runDelegatedTurn(cfg, messages, {
          cwd, gate, signal: ctrl.signal, renderer: tui, sessionStats: ctx.sessionStats,
          jobs: ctx.jobs, sessionId: ctx.sessionId, hookState: ctx.hookState,
          agentName: meta.agent, task: text, model: meta.model,
          onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx),
        });
      } else await runTurn(cfg, messages, {
        cwd, gate, askFirstTokenTimeout: (spec, o) => gate.askUser(spec, o),
        signal: ctrl.signal, renderer: tui, sessionStats: ctx.sessionStats,
        readCache: ctx.readCache,
        skillCache: ctx.skillCache,
        ruleInjected: ctx.ruleInjected,
        sessionId: ctx.sessionId,
        hookState: ctx.hookState,
        jobs: ctx.jobs,
        onCheckpoint: (m) => markCheckpoint(ctx, messages, m.id), onBeforeCompact: (msgs) => archiveSession(msgs), mcp: getMcp(ctx), todosState: getTodos(ctx),
        askContinue: async ({ limit }) => {
          tui.addChat('system', `Batas ${copy.fmtInt(limit)} langkah tercapai. Lanjut ${copy.fmtInt(limit)} langkah lagi? [y] lanjut · [n] berhenti + ringkasan penutup · Esc/Ctrl+C berhenti`);
          const ans = await tui.waitPermission(
            `Batas ${copy.fmtInt(limit)} langkah tercapai — lanjut ${copy.fmtInt(limit)} lagi?`,
            ctrl ? ctrl.signal : null, { autoCategory: null });
          return ans === 'y';
        },
      });
      if (notifyOn()) notify('Keya', 'Selesai menjawab');
    } catch (e) {
      if (e.name !== 'AbortError') {
        tui.addChat('system', '✗ ' + e.message);
        if (notifyOn()) notify('Keya', 'Gagal: ' + e.message);
      }
      tui.setStatus('idle');
    } finally { try { saveCtxSession(ctx, messages); } catch {} ctrl = null; cfg.model = prevModel; gate.mode = prevMode; }
  }
  ctx.log = (m) => tui.addChat('system', m);
  ctx.jobs = new JobManager({
    onDone: (j) => {
      tui.addChat('system', `[bg #${j.id} ${j.status}] ${j.command} — output: /jobs ${j.id}`);
      if (notifyOn()) notify('Keya', `Tugas background #${j.id} ${j.status}`);
    },
  });
  gate.ask = async (summary, signal, opts = {}) => tui.waitPermission(summary, signal, opts);
  // ask_user di dashboard: pertanyaan + pilihan tampil di panel EKSEKUSI,
  // tombol panah/spasi/Enter/Esc sama seperti mode simpel.
  gate.askUser = (spec, { signal } = {}) => tui.waitChoice(spec, signal);
  if (cfg.providerConfigured === false) tui.addChat('system', copy.NO_PROVIDER_TEXT + ' ' + copy.PROVIDER_MODEL_GLOSS);
  tui.addChat('system', '/help untuk slash commands · tempel multi-baris / Alt+Enter baris baru · PgUp/PgDn scroll chat · Ctrl+C batal/keluar');
  const trustNotice = untrustedNotice(cwd);
  if (trustNotice) tui.addChat('system', trustNotice);
  const urlWarn = baseURLWarning(cfg.baseURL);
  if (urlWarn) tui.addChat('system', urlWarn);
  // Todo lama tidak ditampilkan saat startup (v0.57.0) — /todo saja.
  // Titik status provider berubah (request nyata/probe): gambar ulang.
  providerStatus.onChange(() => tui.draw());
  try {
    tui.start();
    // Probe hemat startup (v0.35.0): satu GET /models di latar,
    // header dashboard langsung jujur tanpa polling.
    if (cfg.providerConfigured !== false && providerStatus.probeEnabled(cfg)) {
      providerStatus.probeProvider(cfg).then(() => tui.draw()).catch(() => {});
    }
    // Tahan proses sampai /exit atau Ctrl+C (keduanya memanggil process.exit / onExit).
    await new Promise(resolve => {
      const iv = setInterval(() => { if (exited || tui.stopped) { clearInterval(iv); resolve(); } }, 100);
    });
  } finally {
    await stopJobsForExit(ctx.jobs);
    tui.stop();
  }
}

module.exports = { replTui };
