'use strict';
// ECC (v0.39.0): secret scrubber + strategic compact advisor.
// Session summary + instinct /learn dicabut v0.64.0.
const test = require('node:test');
const assert = require('node:assert');
const { scrubSecrets } = require('../lib/redact');
const mem = require('../lib/memory-lite');

test('4 scrubber: secret contoh tidak lolos, teks normal utuh', () => {
  const dirty = [
    'api_key=sk-abc123def456ghi789jkl012',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart',
    'password: hunter2secret',
    'token ghp_1234567890abcdefghij1234567890abcd',
    'aws AKIAIOSFODNN7EXAMPLE',
    'cookie: session=abcdef1234567890',
    'https://user:s3cr3tpass@example.com/v1',
    '-----BEGIN PRIVATE KEY-----\nMIIBsecretmaterial\n-----END PRIVATE KEY-----',
  ].join('\n');
  const clean = scrubSecrets(dirty);
  for (const s of ['sk-abc123', 'eyJhbGci', 'hunter2secret', 'ghp_1234', 'AKIAIOSFODNN7EXAMPLE', 'abcdef1234567890', 's3cr3tpass', 'MIIBsecretmaterial']) {
    assert.ok(!clean.includes(s), 'bocor: ' + s);
  }
  assert.ok(clean.includes('[REDACTED]'));
  const normal = 'Perbaiki bug di app.js, tes 573/573 hijau, commit be2fcb1, versi 0.38.0.';
  assert.strictEqual(scrubSecrets(normal), normal);
});

test('2 compact advisor: ambang tool-call + token, re-arm, bisa mati', () => {
  const adv = mem.createCompactAdvisor({ enabled: true });
  assert.strictEqual(adv.check({ toolCalls: 49, tokens: 1000, window: 200000 }), null);
  assert.ok(adv.check({ toolCalls: 50, tokens: 1000, window: 200000 }).includes('/compact'));
  assert.strictEqual(adv.check({ toolCalls: 60, tokens: 1000, window: 200000 }), null);
  assert.ok(adv.check({ toolCalls: 75, tokens: 1000, window: 200000 }));
  const adv2 = mem.createCompactAdvisor({ enabled: true });
  assert.ok(adv2.check({ toolCalls: 1, tokens: 170000, window: 200000 }));
  assert.strictEqual(adv2.check({ toolCalls: 2, tokens: 175000, window: 200000 }), null);
  assert.strictEqual(adv2.check({ toolCalls: 3, tokens: 10000, window: 200000 }), null); // re-arm
  assert.ok(adv2.check({ toolCalls: 4, tokens: 170000, window: 200000 }));
  const off = mem.createCompactAdvisor({ enabled: false });
  assert.strictEqual(off.check({ toolCalls: 999, tokens: 999999, window: 200000 }), null);
});
