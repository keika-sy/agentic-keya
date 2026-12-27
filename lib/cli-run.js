'use strict';
// Mode sekali jalan `keya run "<prompt>"` (dipisah dari bin/keya.js,
// v0.32.0): custom command, delegasi, giliran tunggal, simpan sesi.
const { AbortController, randomUUID } = require('./compat');
const copy = require('./copy');
const { baseURLWarning } = require('./config');
const { runTurn, runDelegatedTurn } = require('./agent');
const { expandAtFiles, userContent, imageMarker } = require('./atfile');
const { largeInputWarning } = require('./request-history');
const costLib = require('./cost');
const { JobManager } = require('./jobs');
const ui = require('./ui');
const { C } = ui;
const { interactiveEnabled } = require('./prompt');
const commandsLib = require('./commands');
const mcpLib = require('./mcp');
const { VERSION, BUILTIN_SLASH } = require('./cli-help');
const { buildSystemPrompt, commandMetaNote, resolveCommandAgent, untrustedNotice } = require('./cli-project');
const { saveSession, archiveSession, askUserInteractive, stopJobsForExit, jobsExitNote } = require('./cli-session');
const { applyModel, switchProvider } = require('./cli-model');
const todoLib = require('./todo');
// Catatan/error di luar kotak giliran lewat wrapBlock (v0.50.0
// temuan 9); stdout --json tidak pernah dibungkus.
const err = (text) => console.error(ui.wrapBlock(text));
const log = (text) => console.log(ui.wrapBlock(text));

// Renderer mode --json (v0.32.1): tidak mencetak apa pun ke stdout —
// stdout khusus satu objek JSON hasil di akhir, semua catatan lain ke
// stderr. Tool yang jalan dicatat nama+hasilnya untuk objek hasil.
class JsonRenderer {
  constructor() { this.tools = []; this.notes = []; this.usageTotal = null; }
  setStatus() {}
  beginResponse() {}
  text() {}
  endResponse() {}
  reasoningFallback() {}
  toolStart() {}
  toolExec() {}
  toolResult(name, result, isErr) {
    this.tools.push({ name, ok: !isErr });
  }
  usageDelta(u) { if (u) this.usageTotal = u; }
  async usage() {}
  note(t) { this.notes.push(String(t)); }
  addChat(role, t) { this.notes.push(String(t)); }
  flushTree() {}
}

// Baca prompt dari stdin (pipa): maks 1 MB, UTF-8.
function readStdinPrompt(input = process.stdin) {
  return new Promise((resolve, reject) => {
    let buf = '';
    input.setEncoding('utf8');
    input.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > 1024 * 1024) {
        reject(new Error(`prompt stdin melebihi batas ${copy.fmtMB(1)}`));
        if (input.destroy) input.destroy();
      }
    });
    input.on('end', () => resolve(buf));
    input.on('error', reject);
  });
}

async function cmdRun(prompt, cfg, flags, cwd, deps = {}) {
  const json = !!(flags && flags.json);
  // Prompt stdin: "-" eksplisit, atau prompt kosong dengan stdin pipa
  // (bin sudah menolak prompt kosong di TTY).
  if (prompt === '-' || !prompt) {
    try {
      prompt = (deps.stdinText !== undefined ? deps.stdinText : await readStdinPrompt(deps.stdin)).trim();
    } catch (e) {
      if (json) console.log(JSON.stringify({ ok: false, error: e.message }));
      else err('✗ ' + e.message);
      process.exitCode = 1;
      return;
    }
    if (!prompt) {
      const msg = 'prompt kosong dari stdin — tidak ada yang dijalankan';
      if (json) console.log(JSON.stringify({ ok: false, error: msg }));
      else err('✗ ' + msg);
      process.exitCode = 1;
      return;
    }
  }
  if (flags.yolo) err(C.boldYellow('⚠ mode yolo (tanpa izin, shell penuh) — semua aksi langsung jalan'));
  const gate = { mode: flags.plan ? 'plan' : flags.yolo ? 'yolo' : 'ask', interactive: false, auto: false, ask: async () => 'n' };
  // run di TTY tetap bisa ditanya pilihan; pipa/tanpa TTY = hasil jujur
  // tidak-ada-terminal dari execTool (tidak menggantung).
  if (interactiveEnabled()) {
    gate.askUser = (spec) => askUserInteractive(spec, { nested: ui.boxEnabled(process.stdout) });
  }
  // Custom command (v0.26.0): keya run "/nama argumen" menjalankan
  // template .keya/commands. Non-interaktif tidak bisa meminta trust:
  // command project yang belum dipercaya ditolak jujur, tidak jalan
  // diam-diam. Mode frontmatter hanya menurunkan izin mode sesi.
  let promptText = prompt;
  let commandMeta = null;
  const slashMatch = prompt.match(/^\/(\S+)(?:\s+([\s\S]*))?$/);
  if (slashMatch) {
    const custom = commandsLib.findCommand(
      commandsLib.discoverCommands({ cwd, builtinNames: BUILTIN_SLASH }), slashMatch[1]);
    if (custom && !custom.conflict) {
      if (custom.mode && !commandsLib.VALID_MODES.includes(custom.mode)) {
        err(`✗ [command /${custom.name}] mode "${custom.mode}" tidak valid (ask/plan/yolo) — tidak dijalankan.`);
        process.exitCode = 1;
        return;
      }
      if (!custom.trusted) {
        err(`✗ [command /${custom.name}] command project belum dipercaya — tidak dijalankan. Buka REPL lalu izinkan dengan /trust ${custom.name} (file: ${custom.path}).`);
        process.exitCode = 1;
        return;
      }
      if (!custom.body) {
        err(`✗ [command /${custom.name}] isi command kosong — tidak dijalankan.`);
        process.exitCode = 1;
        return;
      }
      // Delegasi agent: (v0.27.0): agent tidak ditemukan / project
      // belum dipercaya = tolak jujur, tidak jalan sebagai prompt biasa.
      if (custom.agent) {
        const resolved = await resolveCommandAgent(custom, cwd, gate, false);
        if (resolved.error) {
          err('✗ ' + resolved.error);
          process.exitCode = 1;
          return;
        }
      }
      promptText = commandsLib.expandCommand(custom, slashMatch[2] || '');
      // Mode command hanya menurunkan izin relatif mode sesi (flag
      // --plan/--yolo menentukan mode sesi; command tidak menaikkan).
      const modeRes = commandsLib.resolveCommandMode(gate.mode, custom.mode);
      commandMeta = {
        name: custom.name, source: custom.source, model: custom.model,
        mode: custom.mode ? modeRes.mode : null, modeNote: modeRes.note, agent: custom.agent,
      };
      if (custom.model && !custom.agent) cfg.model = custom.model;
      if (custom.mode) gate.mode = modeRes.mode;
      const note = commandMetaNote(commandMeta);
      if (note) err(note);
    }
  }
  const notice = untrustedNotice(cwd);
  if (notice) err(notice);
  const urlWarn = baseURLWarning(cfg.baseURL);
  if (urlWarn) err(urlWarn);
  const { text, notes, images } = expandAtFiles(promptText, cwd);
  for (const n of notes) (json ? err : log)('⚠ @file: ' + n);
  const pasteWarn = largeInputWarning(Buffer.byteLength(promptText, 'utf8'), 'tempelan/prompt');
  if (pasteWarn) err('⚠ ' + pasteWarn); // stderr: stdout --json tetap bersih
  // Mode kotak (TTY): prompt tampil sebagai kotak "You" sebelum kotak keya.
  if (!json && ui.boxEnabled(process.stdout)) console.log(ui.renderBox('You', ui.compactLargeText(prompt) + (images.length ? '\n' + images.map(imageMarker).join('\n') : ''), ui.boxWidth(process.stdout)));
  const messages = [{ role: 'system', content: buildSystemPrompt(cwd, cfg, null) }, { role: 'user', content: userContent(text, images) }];
  const jobs = new JobManager({ onDone: (j) => err(`[bg #${j.id} ${j.status}] ${j.command}`) });
  const ctrl = new AbortController();
  // Ctrl+C pertama membatalkan giliran; kedua memaksa keluar 130
  // (temuan 32) — giliran yang macet di hook/MCP/bash tidak bisa
  // menahan proses selamanya.
  process.on('SIGINT', () => {
    if (ctrl.signal.aborted) {
      try { jobs.killAllSync(); } catch {}
      err('\n[dipaksa keluar]');
      process.exit(130);
    }
    ctrl.abort();
  });
  const sessionStats = costLib.newCostStats();
  const renderer = json ? new JsonRenderer() : undefined;
  // Todo persisten project (v0.34.0): dimuat dari ~/.keya/todos,
  // tool todo menulis balik; ringkasan tersisa ke stderr (stdout
  // --json tetap satu objek bersih).
  const todosState = todoLib.createTodosState({ cwd });
  if (!json) {
    const summary = todoLib.todoSummary(todosState.items);
    if (summary) err(summary);
  }
  let runError = null;
  let sessionFile = null;
  try {
    const mcp = mcpLib.createMcpManager({ cwd, version: VERSION });
    process.once('exit', () => { try { mcp.closeAllSync(); } catch {} });
    const sessionOpts = { cwd, gate, askFirstTokenTimeout: (!json && interactiveEnabled()) ? (spec) => gate.askUser(spec) : null, signal: ctrl.signal, jobs, ruleInjected: new Set(), sessionStats, sessionId: randomUUID(), hookState: {}, mcp, todosState, renderer, onBeforeCompact: (msgs) => archiveSession(msgs) };
    if (commandMeta && commandMeta.agent) {
      await (deps.runDelegatedTurn || runDelegatedTurn)(cfg, messages, { ...sessionOpts, agentName: commandMeta.agent, task: text, model: commandMeta.model });
    } else {
      await (deps.runTurn || runTurn)(cfg, messages, sessionOpts);
    }
  } catch (e) {
    runError = e;
    if (!json) {
      if (e.name === 'AbortError') err('\n[dibatalkan]');
      else err('✗ ' + e.message);
    }
    process.exitCode = e.name === 'AbortError' ? 130 : 1;
  } finally {
    // Sesi + cost tetap disimpan saat abort/error (temuan 37): giliran
    // yang terpotong tidak hilang dari /resume dan /cost.
    try { sessionFile = (deps.saveSession || saveSession)(messages); if (!deps.saveSession) costLib.saveCostSidecar(sessionFile, sessionStats); } catch {}
    const r = await stopJobsForExit(jobs);
    if (r) err(jobsExitNote(r));
  }
  if (json) {
    const lastAssistant = [...messages].reverse()
      .find(m => m.role === 'assistant' && typeof m.content === 'string' && m.content);
    const out = runError
      ? { ok: false, error: runError.message, notes: renderer.notes, provider: cfg.providerConfigured === false ? null : (cfg.provider || null), model: cfg.providerConfigured === false ? null : (cfg.model || null), tools: renderer.tools, sessionFile }
      : {
          ok: true,
          response: lastAssistant ? lastAssistant.content : '',
          provider: cfg.providerConfigured === false ? null : (cfg.provider || null),
          model: cfg.providerConfigured === false ? null : (cfg.model || null),
          tools: renderer.tools,
          todos: todosState.items,
          usage: renderer.usageTotal,
          tokens: sessionStats.total || 0,
          notes: renderer.notes,
          sessionFile,
        };
    console.log(JSON.stringify(out));
  }
}

module.exports = { cmdRun, JsonRenderer, readStdinPrompt };
