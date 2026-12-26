'use strict';
// Persona dicabut dari konteks model (v0.47.0): system prompt dan
// pengingat hanya instruksi fungsional netral — tanpa identitas,
// bahasa, atau gaya persona — supaya prompt bawaan model/provider
// tidak bentrok. Mode /bebas v0.46.0 ikut dicabut bersih; config
// lama ber-"bebas":true tetap terbaca aman (diabaikan).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const BIN = path.join(__dirname, '..', 'bin', 'keya.js');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const PERSONA = /Agentic Keya|Kamu Agentic|Bahasa Indonesia|Jawab ringkas/;

test('persona: system prompt normal nol persona, instruksi fungsional tetap', () => {
  const { systemPrompt } = require('../lib/agent');
  const proj = tmp('keya-persona-proj-');
  const sp = systemPrompt(proj, null, {});
  assert.doesNotMatch(sp, PERSONA);
  assert.match(sp, /Kerja di direktori project saat ini/);
  assert.match(sp, /baca file dulu sebelum edit/);
  assert.match(sp, /verifikasi pakai bash/);
  assert.match(sp, /tool ask_user/);
  assert.match(sp, /web_search/);
  assert.match(sp, /spawn_agent/);
});

test('persona: advisor + pengingat swarm nol persona', () => {
  const { ADVISOR_SYSTEM } = require('../lib/advisor');
  const { coordinatorInstruction } = require('../lib/swarm');
  assert.doesNotMatch(ADVISOR_SYSTEM, PERSONA);
  const swarm = coordinatorInstruction(
    { enabled: true, maxAgents: 5 }, { large: true, reasons: ['uji'] });
  assert.doesNotMatch(swarm, PERSONA);
  assert.match(swarm, /spawn_agent/);
});

test('bebas dicabut: /bebas tidak dikenal, config lama bebas:true aman', () => {
  const { BUILTIN_SLASH, helpText } = require('../lib/cli-help');
  assert.ok(!BUILTIN_SLASH.includes('bebas'), 'slash bebas hilang');
  assert.doesNotMatch(helpText(80), /KEYA_BEBAS|\/bebas/);
  const home = tmp('keya-persona-home-');
  const proj = tmp('keya-persona-proj-');
  fs.mkdirSync(path.join(home, '.keya'), { recursive: true });
  fs.writeFileSync(path.join(home, '.keya', 'config.json'), JSON.stringify({
    activeProvider: 'satu',
    providers: {
      satu: {
        baseURL: 'https://api.example.com/v1', apiKey: 'kunci-uji',
        model: 'model-utama', bebas: true,
      },
    },
  }));
  const r = spawnSync(process.execPath, [BIN], {
    cwd: proj, input: '/bebas on\n/exit\n', encoding: 'utf8', timeout: 30000,
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm' },
  });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /Slash tidak dikenal: \/bebas/);
});

test('persona: tampilan UI tidak berubah (banner tetap Agentic Keya)', () => {
  const ui = require('../lib/ui');
  const out = ui.banner({
    version: '0.47.0', provider: 'satu', model: 'model-utama',
    mode: 'ask', cwd: '/tmp', width: 80,
  });
  assert.match(out.replace(/\x1b\[[0-9;]*m/g, ''), /Agentic Keya v0\.47\.0/);
});
