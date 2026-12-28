'use strict';
// Warna teks bantuan + permukaan sekeluarga: TTY berwarna mengikuti
// tema, pipa/NO_COLOR/TERM=dumb nol ANSI persis polos, lebar visual
// tidak berubah oleh kode warna.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');

function run(script, envExtra = {}, tty = true) {
  const env = { ...process.env, ...envExtra };
  delete env.NO_COLOR;
  if ('NO_COLOR' in envExtra) env.NO_COLOR = envExtra.NO_COLOR;
  const pre = tty ? "Object.defineProperty(process.stdout, 'isTTY', { value: true });" : '';
  return execFileSync(process.execPath, ['-e', pre + script], { cwd: ROOT, env, encoding: 'utf8' });
}
const HELP = `const ui=require('./lib/ui');const h=require('./lib/cli-help');ui.setTheme(h.resolveHelpTheme());process.stdout.write(h.helpText(50));`;

test('help TTY berwarna: judul/perintah aksen tema, peringatan kuning', () => {
  const out = run(HELP, { KEYA_THEME: 'ungu' });
  assert.ok(out.includes('\x1b[1;38;5;141mAgentic Keya'), 'judul aksen ungu');
  assert.ok(out.includes('\x1b[1;38;5;141mUsage:'), 'judul kelompok tebal+aksen');
  assert.ok(out.includes('\x1b[38;5;141mkeya\x1b[0m'), 'perintah aksen');
  assert.ok(out.includes('\x1b[38;5;220mNo provider configured?'), 'peringatan kuning');
  const env = run(`const ui=require('./lib/ui');ui.setTheme('mint');process.stdout.write(require('./lib/cli-help').helpText(80));`);
  assert.ok(env.includes('\x1b[1;38;5;86mKEYA_PROVIDER'), 'env tebal+aksen mint');
  assert.ok(env.includes('(\x1b[38;5;216m5\x1b[0m)'), 'nilai bawaan dibedakan');
});

test('help pipa/NO_COLOR/TERM=dumb: nol ANSI, teks sama persis', () => {
  const colored = run(HELP, { KEYA_THEME: 'ungu' });
  const plain = colored.replace(/\x1b\[[0-9;]*m/g, '');
  for (const [label, out] of [
    ['pipa', run(HELP, { KEYA_THEME: 'ungu' }, false)],
    ['NO_COLOR', run(HELP, { KEYA_THEME: 'ungu', NO_COLOR: '' })],
    ['TERM=dumb', run(HELP, { KEYA_THEME: 'ungu', TERM: 'dumb' })],
  ]) {
    assert.ok(!out.includes('\x1b['), label + ' nol ANSI');
    assert.strictEqual(out, plain, label + ' teks identik tanpa warna');
  }
  for (const line of plain.split('\n')) assert.ok(line.length <= 50, 'lebar visual: ' + line);
});

test('slash help + todo + swarm + skill: warna hanya jalur tampilan', () => {
  const script = `
    const ui=require('./lib/ui'); ui.setTheme('mint');
    const out={};
    out.slash=require('./lib/cli-help').slashHelpText(50);
    out.todo=require('./lib/todo').formatTodos([{text:'a',status:'done'},{text:'b',status:'in_progress'}],{numbered:true,color:true});
    out.todoPlain=require('./lib/todo').formatTodos([{text:'a',status:'done'}]);
    out.swarm=require('./lib/swarm').formatSwarmStatus({enabled:true,maxAgents:5},{color:true});
    out.skill=require('./lib/skills').formatSkillList({skills:[{name:'demo',source:'global',description:'x'}],problems:[{name:'rusak',source:'project',reason:'y'}]},{color:true});
    out.skillPlain=require('./lib/skills').formatSkillList({skills:[{name:'demo',source:'global',description:'x'}]});
    process.stdout.write(JSON.stringify(out));`;
  const out = JSON.parse(run(script));
  assert.ok(out.slash.includes('\x1b[1;38;5;86m'), 'slash judul aksen mint');
  assert.ok(out.todo.includes('\x1b[38;5;48m●'), 'todo done hijau');
  assert.ok(out.todo.includes('\x1b[38;5;220m◐'), 'todo jalan kuning');
  assert.ok(!out.todoPlain.includes('\x1b['), 'todo tool ke model polos');
  assert.ok(out.swarm.includes('\x1b[38;5;48mactive'), 'swarm active hijau');
  assert.ok(out.skill.includes('\x1b[38;5;86mdemo'), 'skill nama aksen');
  assert.ok(out.skill.includes('\x1b[38;5;220m⚠'), 'skill bermasalah kuning');
  assert.ok(!out.skillPlain.includes('\x1b['), 'skill tool ke model polos');
});

test('doctor: tanda ✗ berwarna semantik di TTY', () => {
  const script = `
    const ui=require('./lib/ui'); ui.setTheme('default');
    require('./lib/doctor').runDoctor({cfg:{providerConfigured:false},cwd:process.cwd(),home:'/tmp'})
      .then(r=>process.stdout.write(r.text));`;
  const out = run(script, { HOME: '/tmp/keya-tidak-ada-home' });
  assert.ok(out.includes('\x1b[31m✗'), 'failed merah: ' + JSON.stringify(out.slice(0, 200)));
});

test('wrapStyled: reset di spasi pemisah tidak bocor warna', () => {
  const script = `
    const ui=require('./lib/ui'); const {C}=ui;
    process.stdout.write(ui.wrapStyled(C.bold('Provider')+' = layanan; '+C.bold('model')+' = x', 20).join('\\n'));`;
  const out = run(script);
  assert.ok(!out.includes('\x1b[1mProvider ='), 'tidak bocor: ' + JSON.stringify(out));
  assert.ok(out.includes('\x1b[1mProvider \x1b[0m='), JSON.stringify(out));
});
