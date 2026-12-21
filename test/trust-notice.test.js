'use strict';
// Perilaku trust lama kini mode ketat (bawaan v0.29.11 percaya).
process.env.KEYA_TRUST_PROJECT = '0';
// Pemberitahuan trust startup ringkas: banner tidak lagi diikuti dinding
// nama. Detail lengkap pindah ke /trust, berkelompok per jenis.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert');

const BIN = path.join(__dirname, '..', 'bin', 'keya.js');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

function writeFile(root, rel, content) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}
function writeConfig(home) {
  writeFile(home, '.keya/config.json', JSON.stringify({
    activeProvider: 'prov',
    providers: { prov: { baseURL: 'http://127.0.0.1:9/v1', apiKey: '', model: 'model-x' } },
    theme: 'default',
  }));
}
function writeSkills(proj, n) {
  for (let i = 0; i < n; i++) {
    const name = 'skill-' + String(i).padStart(2, '0');
    writeFile(proj, path.join('.keya', 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Skill uji ${i}\n---\nIsi.\n`);
  }
}
function runPipe(home, proj, input, extraEnv = {}) {
  const r = spawnSync('node', [BIN], {
    cwd: proj,
    env: { ...process.env, HOME: home, KEYA_NO_ANIM: '1', TERM: 'xterm', KEYA_MODEL: '', KEYA_PROVIDER: '', ...extraEnv },
    input, encoding: 'utf8', timeout: 30000,
  });
  return stripAnsi(r.stdout + r.stderr);
}

test('startup pipa: 18 item jadi satu baris ringkas, /trust detail berkelompok', () => {
  const home = tmp('keya-tn-home-'); const proj = tmp('keya-tn-proj-');
  writeConfig(home);
  writeSkills(proj, 18);
  writeFile(proj, 'AGENTS.md', 'aturan project\n');
  const out = runPipe(home, proj, '/trust\n/exit\n');
  const notice = out.split('\n').filter(l => l.includes('item project belum dipercaya'));
  assert.strictEqual(notice.length, 1, 'satu baris ringkas startup mode ketat:\n' + out);
  assert.match(out, /Trust project \(kepercayaan item project\): mode ketat/);
  assert.match(notice[0].trim(), /^⚠ 19 item project belum dipercaya · \/trust untuk melihat$/);
  assert.ok(!notice[0].includes('skill-'), 'baris startup tanpa daftar nama');
  assert.match(out, /Skill \(18\):/);
  assert.match(out, /Instruksi \(1\):/);
  assert.match(out, /skills\/skill-00 — /);
  assert.match(out, /instruksi\/AGENTS\.md — /);
  assert.match(out, /skills\/skill-00 — belum dipercaya/);
  assert.match(out, /\/trust matikan <jenis>\/<nama>/);
  assert.match(out, /\/trust nyalakan <jenis>\/<nama>/);
  assert.match(out, /\/trust bawaan/);
});

test('startup pipa: 1 item disebut namanya, 0 item tidak ada baris', () => {
  const home = tmp('keya-tn-home-'); const proj = tmp('keya-tn-proj-');
  writeConfig(home);
  writeSkills(proj, 1);
  const one = runPipe(home, proj, '/exit\n');
  assert.match(one, /⚠ 1 item project belum dipercaya \(skills\/skill-00\) · \/trust untuk melihat/);

  const home2 = tmp('keya-tn-home-'); const proj2 = tmp('keya-tn-proj-');
  writeConfig(home2);
  const zero = runPipe(home2, proj2, '/exit\n');
  assert.ok(!zero.includes('belum dipercaya'), 'nol item, nol pemberitahuan:\n' + zero);
});

test('PTY: startup 18 skill satu baris ringkas terpusat, nol daftar nama', { timeout: 30000 }, async (t) => {
  if (spawnSync('python3', ['-c', 'import pty']).status !== 0) return t.skip('python3/pty tidak tersedia');
  const driver = `
import os, pty, time, json, tempfile, select, re, signal, fcntl, termios, struct
home = tempfile.mkdtemp(); cwd = tempfile.mkdtemp()
os.makedirs(os.path.join(home, '.keya'))
cfg = {'activeProvider': 'prov', 'providers': {'prov': {'baseURL': 'http://127.0.0.1:9/v1', 'apiKey': '', 'model': 'model-x'}}, 'theme': 'default'}
open(os.path.join(home, '.keya', 'config.json'), 'w').write(json.dumps(cfg))
for i in range(18):
    name = 'skill-%02d' % i
    d = os.path.join(cwd, '.keya', 'skills', name)
    os.makedirs(d)
    open(os.path.join(d, 'SKILL.md'), 'w').write('---\\nname: %s\\ndescription: Skill uji\\n---\\nIsi.\\n' % name)
env = dict(os.environ, HOME=home, TERM='xterm', TERMUX_VERSION='0.118.3.64')
for k in ('KEYA_NO_ANIM', 'NO_COLOR', 'KEYA_NO_BOX', 'KEYA_PROVIDER', 'KEYA_MODEL', 'KEYA_BASE_URL'):
    env.pop(k, None)
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 72, 0, 0))
pid = os.fork()
if pid == 0:
    os.setsid(); os.chdir(cwd)
    os.dup2(slave, 0); os.dup2(slave, 1); os.dup2(slave, 2)
    os.close(master); os.close(slave)
    os.execvpe('node', ['node', os.path.join(os.environ['KEYA_REPO'], 'bin', 'keya.js')], env)
os.close(slave)
out = b''
def drain(sec):
    global out
    end = time.time() + sec
    while time.time() < end:
        r, _, _ = select.select([master], [], [], 0.1)
        if r:
            try: d = os.read(master, 65536)
            except OSError: break
            if not d: break
            out += d
drain(2.5)
os.write(master, b'/exit\\r'); drain(1.0)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
raw = out.decode('utf-8', 'replace')
clean = re.sub(r'\\x1b\\[[0-9;?]*[A-Za-z]', '', raw).replace(chr(27) + '7', '').replace(chr(27) + '8', '')
print(clean)
`;
  const child = spawn('python3', ['-c', driver], {
    env: { ...process.env, KEYA_REPO: path.join(__dirname, '..') },
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => { child.on('exit', res); child.on('error', rej); });
  const lines = out.split(/[\r\n]/);
  const notice = lines.filter(l => l.includes('item project belum dipercaya'));
  assert.strictEqual(notice.length, 1, 'tepat satu baris ringkas:\n' + out);
  assert.strictEqual(notice[0].trim(), '⚠ 18 item project belum dipercaya · /trust untuk melihat');
  const pad = notice[0].length - notice[0].trimStart().length;
  assert.ok(Math.abs(pad - (72 - pad - [...notice[0].trim()].length)) <= 1,
    'baris terpusat: "' + notice[0] + '"');
  assert.ok(!out.includes('skill-00'), 'nol daftar nama saat startup:\n' + out);
});


test('bawaan: startup nol baris trust, skill project aktif, /trust pengaturan matikan/nyalakan/ketat', () => {
  const home = tmp('keya-tn-home-'); const proj = tmp('keya-tn-proj-');
  writeConfig(home);
  writeSkills(proj, 3);
  writeFile(proj, 'AGENTS.md', 'aturan project\n');
  const out = runPipe(home, proj,
    '/skills\n/trust\n/trust matikan skills/skill-00\n/trust\n/trust nyalakan skills/skill-00\n/trust ketat\n/exit\n',
    { KEYA_TRUST_PROJECT: '' });
  assert.ok(!out.includes('item project belum dipercaya'), 'awalan bawaan bersih:\n' + out);
  assert.match(out, /skill-00/, 'skill project tampil aktif di /skills');
  assert.match(out, /Trust project \(kepercayaan item project\): mode bawaan/);
  assert.match(out, /skills\/skill-00 — aktif/);
  assert.match(out, /\[trust\] skills\/skill-00 dimatikan/);
  assert.match(out, /skills\/skill-00 — dimatikan/);
  assert.match(out, /\[trust\] skills\/skill-00 dipercaya/);
  assert.match(out, /\[trust\] mode ketat/);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
  assert.strictEqual(cfg.trustProject, false, 'mode ketat tersimpan di config');
  // Sesi berikut tanpa env: config ketat yang bicara, baris ringkas balik.
  const strictOut = runPipe(home, proj, '/trust bawaan\n/exit\n', { KEYA_TRUST_PROJECT: '' });
  assert.match(strictOut, /item project belum dipercaya/);
  assert.match(strictOut, /\[trust\] mode bawaan/);
  const cfg2 = JSON.parse(fs.readFileSync(path.join(home, '.keya', 'config.json'), 'utf8'));
  assert.strictEqual(cfg2.trustProject, true);
});
