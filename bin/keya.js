#!/usr/bin/env node
'use strict';
// Pintu masuk tipis (v0.32.0): --version/--help dijawab tanpa
// memuat agent/provider (require berat ditunda sampai perintah
// nyata). Logika CLI tinggal di lib/cli-*.js:
//   cli-help     teks bantuan + slash builtin
//   cli-project  konteks project/trust/system prompt
//   cli-provider subcommand provider + skill
//   cli-session  sesi/riwayat/completer/resume
//   cli-model    provider/model/tema/picker
//   cli-slash    slash command + goal/review
//   cli-run      mode sekali jalan
//   cli-repl     REPL linear simpel
//   cli-dashboard dashboard TUI opt-in
const argv = process.argv.slice(2);
// --help/-h/--version/-v hanya sebagai argumen PERTAMA (temuan 45):
// di posisi lain itu argumen perintah/prompt (keya run "--help" =
// prompt, bukan bantuan).
if (argv[0] === '--version' || argv[0] === '-v') {
  console.log(require('../package.json').version);
} else if (argv[0] === '--help' || argv[0] === '-h') {
  const help = require('../lib/cli-help');
  require('../lib/ui').setTheme(help.resolveHelpTheme());
  console.log(help.helpText());
} else {
  main(argv).catch(e => { const ui = require('../lib/ui'); const copy = require('../lib/copy'); console.error(ui.wrapBlock(ui.C.red('✗ ' + copy.humanError(e)))); process.exit(1); });
}

async function main(argv) {
  // Lazy require per perintah (temuan 49): jalur ringan tidak
  // memuat graph penuh agent/REPL/dashboard. provider/skill hanya
  // modulnya; config/doctor/models/run/repl memuat yang dipakai.
  if (argv[0] === 'provider' || argv[0] === 'skill') {
    const { cmdProvider, cmdSkill } = require('../lib/cli-provider');
    return argv[0] === 'provider' ? cmdProvider(argv.slice(1)) : cmdSkill(argv.slice(1));
  }
  const { loadConfig, publicConfig } = require('../lib/config');
  const ui = require('../lib/ui');
  const { C } = ui;
  const copy = require('../lib/copy');
  const { parseFlags } = require('../lib/cli-session');
  const { flags, rest } = parseFlags(argv);
  const cfg = loadConfig();
  ui.setTheme(cfg.theme);
  if (flags.model) cfg.model = flags.model;
  const cwd = process.cwd();

  if (rest[0] === 'config') return console.log(JSON.stringify(publicConfig(cfg), null, 2));
  if (rest[0] === 'doctor') {
    const { runDoctor } = require('../lib/doctor');
    const { fetchModels } = require('../lib/agent');
    const r = await runDoctor({ cfg, cwd, fetchModelsImpl: fetchModels });
    console.log(ui.wrapBlock(r.text));
    if (r.bad) process.exitCode = 1;
    return;
  }
  if (rest[0] === 'models') {
    if (cfg.providerConfigured === false) { console.error(ui.wrapBlock(C.red('✗ ' + copy.NO_PROVIDER_TEXT))); process.exitCode = 1; return; }
    try {
      const { listModels } = require('../lib/agent');
      const models = await listModels(cfg);
      console.log(ui.wrapBlock(C.boldCyan(`${copy.fmtInt(models.length)} model`) + C.dim(` · provider ${cfg.provider || '-'}:`)));
      if (models.length) console.log(ui.wrapBlock(models.join('\n')));
    }
    catch (e) { console.error(ui.wrapBlock(C.red('✗ ' + copy.humanError(e)))); process.exitCode = 1; }
    return;
  }
  if (rest[0] === 'run') {
    // keya run [--json] "<prompt>" | keya run --json - (prompt stdin)
    // | echo prompt | keya run --json (tanpa prompt + stdin pipa).
    const runArgs = rest.slice(1);
    if (runArgs[0] === '--json') { flags.json = true; runArgs.shift(); }
    const prompt = runArgs.join(' ');
    if (!prompt && process.stdin.isTTY) {
      console.error(ui.wrapBlock(C.red('✗ Pakai: keya run [--json] "<prompt>" — atau pipa prompt lewat stdin: echo "..." | keya run --json')));
      process.exitCode = 1;
      return;
    }
    return require('../lib/cli-run').cmdRun(prompt, cfg, flags, cwd);
  }
  if (rest.length) { console.error(ui.wrapBlock(C.red('✗ Perintah tidak dikenal. Lihat keya --help'))); process.exitCode = 1; return; }
  // v0.4.0 "Simpel": default = REPL linear simpel. Dashboard opt-in saja.
  if (flags.dashboard && process.stdout.isTTY && process.stdin.isTTY) {
    return require('../lib/cli-dashboard').replTui(cfg, flags, cwd);
  }
  return require('../lib/cli-repl').repl(cfg, flags, cwd);
}
