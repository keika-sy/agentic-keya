'use strict';
// Jalankan suite penuh di Node 13: node:test belum ada di sana, jadi
// require('node:test') diarahkan ke shim pengumpul. Tiap file test
// jalan di proses anak sendiri (isolasi seperti node --test modern:
// env/module cache satu file tidak bocor ke file lain), berurutan.
// Anak proses test memakai process.execPath, jadi CLI yang di-spawn
// ikut Node 13. Pakai:
//   /path/node13/bin/node scripts/test-node13.js [filter-substring]
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { spawnSync } = require('child_process');

const testDir = path.join(__dirname, '..', 'test');
const fileArgIndex = process.argv.indexOf('--file');

if (fileArgIndex === -1) {
  const filter = process.argv[2] || '';
  let pass = 0;
  let fail = 0;
  let skip = 0;
  const failures = [];
  for (const name of fs.readdirSync(testDir).sort()) {
    if (!name.endsWith('.test.js')) continue;
    if (filter && name.indexOf(filter) === -1) continue;
    const r = spawnSync(process.execPath, [__filename, '--file', name], {
      encoding: 'utf8',
      env: process.env,
      maxBuffer: 64 * 1024 * 1024,
    });
    const out = String(r.stdout || '');
    const err = String(r.stderr || '');
    if (process.env.KEYA_TEST_VERBOSE && err) process.stderr.write(err);
    let result = null;
    for (const line of out.split('\n')) {
      const marker = line.indexOf('RESULT_JSON ');
      if (marker !== -1) {
        try { result = JSON.parse(line.slice(marker + 'RESULT_JSON '.length)); } catch {}
      } else if (line.startsWith('✖') || line.startsWith('  ')) {
        console.log(line);
      }
    }
    if (!result) {
      fail++;
      failures.push(name + ' (runner anak gagal)');
      console.log('✖ ' + name + ' (runner anak gagal, status ' + r.status + ')');
      if (out) console.log(out.slice(-2000));
      if (err) console.log(err.slice(-2000));
      continue;
    }
    pass += result.pass;
    fail += result.fail;
    skip += result.skip;
    for (const f of result.failures) failures.push(f);
  }
  console.log(`ℹ tests ${pass + fail + skip}`);
  console.log(`ℹ pass ${pass}`);
  console.log(`ℹ fail ${fail}`);
  console.log(`ℹ skipped ${skip}`);
  if (failures.length) console.log('gagal: ' + failures.join(' | '));
  process.exitCode = fail ? 1 : 0;
} else {
  const compat = require('../lib/compat'); // pasang AbortController/fetch global bila hilang
  if (typeof fs.rmSync !== 'function') fs.rmSync = compat.rmSync;
  if (typeof fs.cpSync !== 'function') {
    fs.cpSync = function cpSync(src, dest, options) {
      const st = fs.lstatSync(src);
      if (st.isDirectory()) {
        fs.mkdirSync(dest, { recursive: true });
        for (const name of fs.readdirSync(src)) {
          cpSync(path.join(src, name), path.join(dest, name), options);
        }
      } else if (st.isSymbolicLink()) {
        try { fs.unlinkSync(dest); } catch {}
        fs.symlinkSync(fs.readlinkSync(src), dest);
      } else {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
      }
    };
  }

  const shim = path.join(testDir, 'node-test-shim.js');
  const origResolve = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, isMain, options) {
    if (request === 'node:test') return shim;
    if (request === 'node:assert') return origResolve.call(this, 'assert', parent, isMain, options);
    return origResolve.apply(this, arguments);
  };

  global.__keyaTests = [];
  require(path.join(testDir, process.argv[fileArgIndex + 1]));

  class Skip extends Error {}
  (async () => {
    // node:test modern menahan proses tetap hidup; di sini timer unref
    // milik kode yang diuji (mis. penunggu Esc) tidak boleh membuat
    // proses keluar diam-diam di tengah test.
    const keepAlive = setInterval(() => {}, 1000);
    let pass = 0;
    let fail = 0;
    let skip = 0;
    const failures = [];
    for (const t of global.__keyaTests) {
      if (process.env.KEYA_TEST_VERBOSE) console.error('▶ ' + t.name);
      const ctx = { skip(msg) { throw new Skip(msg || 'skip'); } };
      try {
        const run = Promise.resolve().then(() => t.fn(ctx));
        if (t.options && t.options.timeout) {
          await Promise.race([
            run,
            new Promise((resolve, reject) => {
              const timer = setTimeout(
                () => reject(new Error('timeout test ' + t.options.timeout + 'ms')),
                t.options.timeout
              );
              if (timer.unref) timer.unref();
            }),
          ]);
        } else {
          await run;
        }
        pass++;
      } catch (e) {
        if (e instanceof Skip) { skip++; continue; }
        fail++;
        failures.push(t.name);
        console.log('✖ ' + t.name);
        console.log('  ' + String((e && e.stack) || e).split('\n').slice(0, 6).join('\n  '));
      }
    }
    clearInterval(keepAlive);
    console.log('RESULT_JSON ' + JSON.stringify({ pass, fail, skip, failures }));
    // Handle sisa dari kode yang diuji (server/socket) tidak boleh
    // menahan runner; hasil sudah dilaporkan di atas.
    setImmediate(() => process.exit(fail ? 1 : 0));
  })();
}
