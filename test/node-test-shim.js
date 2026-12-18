'use strict';
// Pengganti node:test untuk runner Node 13 (scripts/test-node13.js):
// hanya mengumpulkan test, eksekusinya di runner.
function test(name, options, fn) {
  if (typeof options === 'function') { fn = options; options = {}; }
  if (!global.__keyaTests) global.__keyaTests = [];
  global.__keyaTests.push({ name, options: options || {}, fn });
}
test.test = test;
module.exports = test;
