'use strict';
// Mode sekali jalan `keya run "<prompt>"` (dipisah dari bin/keya.js,
// v0.32.0): custom command, delegasi, giliran tunggal, simpan sesi.
const { AbortController, randomUUID } = require('./compat');
const { baseURLWarning } = require('./config');
const { runTurn, runDelegatedTurn } = require('./agent');
const { expandAtFiles, userContent, imageMarker } = require('./atfile');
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

async function cmdRun(prompt, cfg, flags, cwd) {
  if (flags.yolo) console.error(C.boldYellow('⚠ mode yolo (tanpa izin, shell penuh) — semua aksi langsung jalan'));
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
        console.error(`✗ [command /${custom.name}] mode "${custom.mode}" tidak valid (ask/plan/yolo) — tidak dijalankan.`);
        process.exitCode = 1;
        return;
      }
      if (!custom.trusted) {
        console.error(`✗ [command /${custom.name}] command project belum dipercaya — tidak dijalankan. Buka REPL lalu izinkan dengan /trust ${custom.name} (file: ${custom.path}).`);
        process.exitCode = 1;
        return;
      }
      if (!custom.body) {
        console.error(`✗ [command /${custom.name}] isi command kosong — tidak dijalankan.`);
        process.exitCode = 1;
        return;
      }
      // Delegasi agent: (v0.27.0): agent tidak ditemukan / project
      // belum dipercaya = tolak jujur, tidak jalan sebagai prompt biasa.
      if (custom.agent) {
        const resolved = await resolveCommandAgent(custom, cwd, gate, false);
        if (resolved.error) {
          console.error('✗ ' + resolved.error);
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
      if (note) console.error(note);
    }
  }
  const notice = untrustedNotice(cwd);
  if (notice) console.error(notice);
  const urlWarn = baseURLWarning(cfg.baseURL);
  if (urlWarn) console.error(urlWarn);
  const { text, notes, images } = expandAtFiles(promptText, cwd);
  for (const n of notes) console.log('⚠ @file: ' + n);
  // Mode kotak (TTY): prompt tampil sebagai kotak "You" sebelum kotak keya.
  if (ui.boxEnabled(process.stdout)) console.log(ui.renderBox('You', prompt + (images.length ? '\n' + images.map(imageMarker).join('\n') : ''), ui.boxWidth(process.stdout)));
  const messages = [{ role: 'system', content: buildSystemPrompt(cwd, cfg, null) }, { role: 'user', content: userContent(text, images) }];
  const jobs = new JobManager({ onDone: (j) => console.error(`[bg #${j.id} ${j.status}] ${j.command}`) });
  const ctrl = new AbortController();
  // Ctrl+C pertama membatalkan giliran; kedua memaksa keluar 130
  // (temuan 32) — giliran yang macet di hook/MCP/bash tidak bisa
  // menahan proses selamanya.
  process.on('SIGINT', () => {
    if (ctrl.signal.aborted) {
      try { jobs.killAllSync(); } catch {}
      console.error('\n[dipaksa keluar]');
      process.exit(130);
    }
    ctrl.abort();
  });
  const sessionStats = costLib.newCostStats();
  try {
    const mcp = mcpLib.createMcpManager({ cwd, version: VERSION });
    process.once('exit', () => { try { mcp.closeAllSync(); } catch {} });
    const sessionOpts = { cwd, gate, signal: ctrl.signal, jobs, ruleInjected: new Set(), sessionStats, sessionId: randomUUID(), hookState: {}, mcp, onBeforeCompact: (msgs) => archiveSession(msgs) };
    if (commandMeta && commandMeta.agent) {
      await runDelegatedTurn(cfg, messages, { ...sessionOpts, agentName: commandMeta.agent, task: text, model: commandMeta.model });
    } else {
      await runTurn(cfg, messages, sessionOpts);
    }
  } catch (e) {
    if (e.name === 'AbortError') { console.error('\n[dibatalkan]'); process.exitCode = 130; }
    else { console.error('✗ ' + e.message); process.exitCode = 1; }
  } finally {
    // Sesi + cost tetap disimpan saat abort/error (temuan 37): giliran
    // yang terpotong tidak hilang dari /resume dan /cost.
    try { costLib.saveCostSidecar(saveSession(messages), sessionStats); } catch {}
    const r = await stopJobsForExit(jobs);
    if (r) console.error(jobsExitNote(r));
  }
}

module.exports = { cmdRun };
