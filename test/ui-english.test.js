'use strict';
// Campur Inggris ringkas (v0.65.0): label/hint/status Inggris pendek
// di semua permukaan; penjelasan boleh Indonesia singkat.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const live = require('../lib/live-trace');
const ui = require('../lib/ui');
const copy = require('../lib/copy');

test('live labels English short', () => {
  assert.strictEqual(live.liveLabel('read_file', { path: 'lib/agent.js' }), 'reading lib/agent.js');
  assert.strictEqual(live.liveLabel('edit_file', { path: 'lib/agent.js' }), 'editing lib/agent.js');
  assert.strictEqual(live.liveLabel('bash', { command: 'npm test' }), 'running npm test');
  assert.strictEqual(live.liveLabel('bash', { command: 'cd lib' }, { cwd: '/proj' }), 'cd lib');
  assert.strictEqual(live.liveLabel('grep_search', { pattern: 'x' }), 'searching x');
});

test('picker hint + status English, fits 40 cols', () => {
  assert.match(copy.PICKER_HINT, /Enter select/);
  assert.match(copy.PICKER_HINT, /Esc cancel/);
  assert.doesNotMatch(copy.PICKER_HINT, /pilih|batal|halaman/);
  const line = ui.strip(ui.turnDoneBox({ kind: 'done', durationMs: 1900, steps: 3, model: 'm', provider: 'p', messages: 2, total: 100 }, 40));
  assert.match(line, /done · 1,9s · 3 steps/);
  for (const l of line.split('\n')) assert.ok(ui.visLen(l) <= 40, l);
});

test('help/docs/README use English labels', () => {
  const root = path.join(__dirname, '..');
  const help = fs.readFileSync(path.join(root, 'lib/cli-help.js'), 'utf8');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.match(help, /Usage|Commands|Examples/);
  assert.match(readme, /Install|Features|Usage/);
});

test('active marker short: • on', () => {
  assert.strictEqual(copy.ACTIVE_MARK, '• on');
  assert.strictEqual(copy.activeMarkColumn(true), '• on ');
  assert.strictEqual(copy.activeMarkColumn(false), '     ');
  const root = path.join(__dirname, '..');
  for (const f of fs.readdirSync(path.join(root, 'lib')).filter(n => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(root, 'lib', f), 'utf8');
    assert.doesNotMatch(src, /• active/, f + ' masih memuat penanda lama');
  }
});
