'use strict';
// v0.37.0: kontrak handoff lane (kategori bukti verifikasi, failure
// taxonomy, measurements terverifikasi), /review --thermos.
const test = require('node:test');
const assert = require('node:assert');

test('handoff: kategori verifikasi diparse, phone-verified denied, tanpa bukti diturunkan', () => {
  const { parseLaneHandoff } = require('../lib/lane-handoff');
  const ok = parseLaneHandoff('Selesai.\nVerification: test-verified\nEvidence: npm test -> 580/580 lolos');
  assert.strictEqual(ok.verification.claimed, 'test-verified');
  assert.strictEqual(ok.verification.effective, 'test-verified');
  const noEvidence = parseLaneHandoff('Selesai.\nVerification: live-verified');
  assert.strictEqual(noEvidence.verification.effective, 'typecheck-only');
  assert.match(noEvidence.verification.note, /Evidence/);
  const phone = parseLaneHandoff('Selesai.\nVerification: phone-verified\nEvidence: katanya bisa');
  assert.strictEqual(phone.verification.effective, 'unverified');
  assert.match(phone.verification.note, /phone-verified/);
  const missing = parseLaneHandoff('Selesai tanpa lines apa pun.');
  assert.strictEqual(missing.verification.effective, 'unverified');
  const blocked = parseLaneHandoff('Verification: blocked\nEvidence: provider menolak');
  assert.strictEqual(blocked.verification.effective, 'blocked');
});

test('handoff: failure taxonomy + saran retry baku per mode', () => {
  const { classifyLaneFailure, laneFailureNote } = require('../lib/lane-handoff');
  assert.strictEqual(classifyLaneFailure(new Error('request timeout after 60s')), 'timeout');
  assert.strictEqual(classifyLaneFailure(new Error('HTTP 503 dari provider')), 'provider-error');
  assert.strictEqual(classifyLaneFailure(new Error('fetch failed ECONNRESET')), 'provider-error');
  assert.strictEqual(classifyLaneFailure(new Error('tool bash failed: exit 1')), 'tool-error');
  assert.strictEqual(classifyLaneFailure(new Error('context length exceeded')), 'context-exhausted');
  assert.strictEqual(classifyLaneFailure(new Error('Denied oleh user')), 'permission-denied');
  assert.strictEqual(classifyLaneFailure(new Error('sesuatu yang aneh')), 'unknown');
  const note = laneFailureNote('keamanan', new Error('request timeout'));
  assert.match(note, /mode=timeout/);
  assert.match(note, /retry:/);
  assert.match(laneFailureNote('x', new Error('Denied oleh user')), /do not retry/);
});

test('handoff: measurements hanya perintah read-only allowlist, drift ditandai', async () => {
  const { parseLaneHandoff, isReadOnlyMeasureCommand, verifyMeasurements } = require('../lib/lane-handoff');
  assert.strictEqual(isReadOnlyMeasureCommand('ls lib | wc -l'), false, 'pipe denied');
  assert.strictEqual(isReadOnlyMeasureCommand('rm -rf x'), false);
  assert.strictEqual(isReadOnlyMeasureCommand('wc -l lib/swarm.js'), true);
  assert.strictEqual(isReadOnlyMeasureCommand('git status --porcelain'), true);
  assert.strictEqual(isReadOnlyMeasureCommand('git push'), false);
  assert.strictEqual(isReadOnlyMeasureCommand('cat .env'), false);
  const h = parseLaneHandoff('Verification: test-verified\nEvidence: wc -> 143\nMeasure: lines swarm.js = 143 | cmd: wc -l lib/swarm.js\nMeasure: file lib = 99 | cmd: ls lib');
  assert.strictEqual(h.measurements.length, 2);
  const results = await verifyMeasurements(h.measurements, {
    run: async (cmd) => cmd.startsWith('wc') ? { code: 0, stdout: '143 lib/swarm.js' } : { code: 0, stdout: 'a.js\nb.js' },
    allow: async () => true,
  });
  assert.strictEqual(results[0].status, 'cocok');
  assert.strictEqual(results[1].status, 'drift');
  const denied = await verifyMeasurements(h.measurements, { run: async () => { throw new Error('tidak boleh jalan'); }, allow: async () => false });
  assert.ok(denied.every(r => r.status === 'tidak-diverifikasi'));
});

test('thermos: dua rubrik terpisah + sintesis dedupe, review biasa utuh', () => {
  const { thermosTasks, thermosSynthesisTask, reviewTask, parseReviewArgs } = require('../lib/review');
  const tasks = thermosTasks('diff contoh', {});
  assert.strictEqual(tasks.length, 2);
  assert.match(tasks[0], /devex/i);
  assert.match(tasks[0], /feature-flag|feature gate/i);
  assert.match(tasks[0], /intended/i);
  assert.match(tasks[1], /1000|1k/);
  assert.match(tasks[1], /spaghetti/i);
  assert.match(tasks[1], /code-judo|code judo/i);
  const syn = thermosSynthesisTask('temuan A', 'temuan B');
  assert.match(syn, /dedupe|duplikat/i);
  assert.match(syn, /temuan A/);
  assert.doesNotMatch(reviewTask('diff', {}), /devex/i, '/review biasa tidak berubah');
  assert.deepStrictEqual(parseReviewArgs('--thermos'), { thermos: true, target: '' });
  assert.deepStrictEqual(parseReviewArgs('provider2/model-x --thermos'), { thermos: true, target: 'provider2/model-x' });
  assert.deepStrictEqual(parseReviewArgs(''), { thermos: false, target: '' });
});

test('swarm: instruksi koordinator memuat kontrak handoff lane', () => {
  const { coordinatorInstruction } = require('../lib/swarm');
  const s = coordinatorInstruction({ enabled: true, maxAgents: 5 }, { large: true, reasons: ['x'] });
  assert.match(s, /Verification:/);
  assert.match(s, /phone-verified/);
  assert.match(s, /Measure:/);
});
