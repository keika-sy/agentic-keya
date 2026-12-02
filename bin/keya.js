#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { loadConfig, publicConfig, SESSIONS_DIR } = require('../lib/config');
const { systemPrompt, runTurn, listModels } = require('../lib/agent');
const { runBash } = require('../lib/tools');

const VERSION = require('../package.json').version;
const DIM = '\x1b[2m', BOLD = '\x1b[1m', RESET = '\x1b[0m';

const HELP = `Agentic Keya v${VERSION} — coding agent clean untuk terminal (Termux/Linux)

Pakai:
  keya                      REPL interaktif
  keya run "<prompt>"       Sekali jalan (non-interaktif; write/bash butuh --yolo)
  keya models               List model dari provider
  keya config               Tampilkan config aktif (tanpa apiKey)
  keya --help               Bantuan ini
  keya --version            Versi

Opsi:
  --yolo                    Skip semua permission gate
  --plan                    Mode read-only (write/edit/bash ditolak)
  --model <nama>            Override model sesi ini

Config: ~/.keya/config.json  |  Env override: KEYA_BASE_URL / KEYA_API_KEY / KEYA_MODEL / KEYA_YOLO=1
Slash di REPL: /help /model [nama] /models /clear /plan /build /yolo /diff /save /resume /exit`;

function parseFlags(argv) {
  const flags = { yolo: process.env.KEYA_YOLO === '1', plan: false, model: null };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--yolo') flags.yolo = true;
    else if (argv[i] === '--plan') flags.plan = true;
    else if (argv[i] === '--model') flags.model = argv[++i];
    else rest.push(argv[i]);
  }
  return { flags, rest };
}

function saveSession(messages) {
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  const file = path.join(SESSIONS_DIR, new Date().toISOString().replace(/[:.]/g, '-') + '.json');
  fs.writeFileSync(file, JSON.stringify(messages, null, 2));
  return file;
}

function loadLastSession() {
  const files = fs.readdirSync(SESSIONS_DIR).filter(f => f.endsWith('.json')).sort();
  if (!files.length) return null;
  return JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, files[files.length - 1]), 'utf8'));
}

async function cmdRun(prompt, cfg, flags, cwd) {
  const gate = { mode: flags.plan ? 'plan' : flags.yolo ? 'yolo' : 'ask', interactive: false, auto: false, ask: async () => 'n' };
  const messages = [{ role: 'system', content: systemPrompt(cwd) }, { role: 'user', content: prompt }];
  const ctrl = new AbortController();
  process.on('SIGINT', () => ctrl.abort());
  try {
    await runTurn(cfg, messages, { cwd, gate, signal: ctrl.signal });
    saveSession(messages);
  } catch (e) {
    if (e.name === 'AbortError') console.error('\n[dibatalkan]');
    else { console.error('Error: ' + e.message); process.exitCode = 1; }
  }
}

async function repl(cfg, flags, cwd) {
  const gate = {
    mode: flags.plan ? 'plan' : flags.yolo ? 'yolo' : 'ask',
    interactive: true, auto: false,
    ask: null, // diisi setelah rl dibuat
  };
  let messages = [{ role: 'system', content: systemPrompt(cwd) }];
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: `${BOLD}keya>${RESET} ` });
  gate.ask = summary => new Promise(resolve => {
    rl.question(`${BOLD}Izin?${RESET} ${summary}\n[y]a / [n]o / [a]uto sesi ini > `, a => {
      a = a.trim().toLowerCase();
      resolve(a === 'a' ? 'a' : a === 'y' || a === 'ya' ? 'y' : 'n');
    });
  });

  let ctrl = null;
  process.on('SIGINT', () => {
    if (ctrl) { ctrl.abort(); console.log('\n[dibatalkan]'); }
    else { console.log('\nSampai jumpa.'); process.exit(0); }
  });

  console.log(`${BOLD}Agentic Keya v${VERSION}${RESET} ${DIM}model=${cfg.model} mode=${gate.mode} cwd=${cwd}${RESET}`);
  console.log(`${DIM}/help untuk slash commands${RESET}`);
  rl.prompt();

  rl.on('line', async line => {
    const input = line.trim();
    if (!input) return rl.prompt();
    if (input.startsWith('/')) {
      const [cmd, ...args] = input.slice(1).split(/\s+/);
      try {
        if (cmd === 'exit' || cmd === 'quit') return rl.close();
        else if (cmd === 'help') console.log('Slash: /help /model [nama] /models /clear /plan /build /yolo /diff /save /resume /exit');
        else if (cmd === 'model') { if (args[0]) { cfg.model = args[0]; } console.log('model: ' + cfg.model); }
        else if (cmd === 'models') console.log((await listModels(cfg)).join('\n'));
        else if (cmd === 'clear') { messages = [{ role: 'system', content: systemPrompt(cwd) }]; console.log('[sesi dibersihkan]'); }
        else if (cmd === 'plan') { gate.mode = 'plan'; console.log('[mode PLAN — read-only]'); }
        else if (cmd === 'build') { gate.mode = gate.mode === 'yolo' ? 'yolo' : 'ask'; console.log('[mode BUILD — ' + gate.mode + ']'); }
        else if (cmd === 'yolo') { gate.mode = gate.mode === 'yolo' ? 'ask' : 'yolo'; console.log('[yolo: ' + gate.mode + ']'); }
        else if (cmd === 'diff') console.log(await runBash(cwd, 'git diff --stat; git diff | head -c 4000'));
        else if (cmd === 'save') console.log('[tersimpan] ' + saveSession(messages));
        else if (cmd === 'resume') {
          const last = loadLastSession();
          if (last) { messages = last; console.log('[sesi terakhir dimuat: ' + last.length + ' pesan]'); }
          else console.log('[belum ada sesi tersimpan]');
        } else console.log('Slash tidak dikenal: /' + cmd);
      } catch (e) { console.error('Error: ' + e.message); }
      return rl.prompt();
    }
    messages.push({ role: 'user', content: input });
    ctrl = new AbortController();
    try {
      await runTurn(cfg, messages, { cwd, gate, signal: ctrl.signal });
      saveSession(messages);
    } catch (e) {
      if (e.name !== 'AbortError') console.error('Error: ' + e.message);
    } finally { ctrl = null; }
    rl.prompt();
  });
  rl.on('close', () => process.exit(0));
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) return console.log(HELP);
  if (argv.includes('--version') || argv.includes('-v')) return console.log(VERSION);
  const { flags, rest } = parseFlags(argv);
  const cfg = loadConfig();
  if (flags.model) cfg.model = flags.model;
  const cwd = process.cwd();

  if (rest[0] === 'config') return console.log(JSON.stringify(publicConfig(cfg), null, 2));
  if (rest[0] === 'models') {
    try { console.log((await listModels(cfg)).join('\n')); }
    catch (e) { console.error('Error: ' + e.message); process.exitCode = 1; }
    return;
  }
  if (rest[0] === 'run') {
    const prompt = rest.slice(1).join(' ');
    if (!prompt) { console.error('Pakai: keya run "<prompt>"'); process.exitCode = 1; return; }
    return cmdRun(prompt, cfg, flags, cwd);
  }
  if (rest.length) { console.error('Perintah tidak dikenal. Lihat keya --help'); process.exitCode = 1; return; }
  return repl(cfg, flags, cwd);
}

main().catch(e => { console.error('Error: ' + e.message); process.exit(1); });
