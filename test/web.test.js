'use strict';
// Test v0.19.0 — fitur Search internet (web_search + web_fetch zero-deps)
// + fix parser frontmatter skill block scalar (description: > / |).
// HOME temp diset SEBELUM require modul yang membaca os.homedir().
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'keya-home-'));
process.env.HOME = tmpHome;
process.env.TERM = 'xterm';
delete process.env.KEYA_WEB_SEARCH;

const test = require('node:test');
const assert = require('node:assert');
const web = require('../lib/web');
const skills = require('../lib/skills');
const { execTool, summarize, toolDefsFor, WEB_TOOLS } = require('../lib/tools');
const { systemPrompt, checkPermission, runTurn, LinearRenderer, toolChild, briefArgs } = require('../lib/agent');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

// Fixture HTML hasil Bing (struktur asli, dipangkas): redirect /ck/a dengan
// u=a1<base64url> + cite di dalam judul + b_caption snippet.
const BING_FIXTURE = `<ol id="b_results">
<li class="b_algo"><h2><a target="_blank" href="https://www.bing.com/ck/a?!&amp;&amp;p=abc&amp;u=a1aHR0cHM6Ly9naXRodWIuY29tL0p1bGl1c0JydXNzZWUvY2F2ZW1hbg&amp;ntb=1">GitHub - JuliusBrussee/<strong>caveman</strong>: why use many token</a></h2><div class="b_caption"><p>Skill + local proxy for coding agents: shorter answers &amp; smaller output.</p></div></li>
<li class="b_algo"><h2><a href="https://example.com/docs">Dokumentasi &quot;Contoh&quot;</a></h2><div class="b_caption"><p>Snippet kedua &#8212; dengan entitas.</p></div></li>
</ol>`;

// Fixture DuckDuckGo lite: redirect uddg= + result-snippet.
const DDG_FIXTURE = `<table>
<tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fhalaman&amp;rut=x" class="result-link">Halaman Contoh</a></td></tr>
<tr><td class="result-snippet">Isi snippet &lt;contoh&gt; pertama.</td></tr>
<tr><td><a href="https://example.net/langsung" class="result-link">Langsung</a></td></tr>
<tr><td class="result-snippet">Snippet kedua.</td></tr>
</table>`;

// ---------- parser hasil search ----------
test('web: parse hasil Bing — judul bersih, redirect u=a1 terdecode, snippet', () => {
  const r = web.parseBingResults(BING_FIXTURE);
  assert.strictEqual(r.length, 2);
  assert.strictEqual(r[0].url, 'https://github.com/JuliusBrussee/caveman');
  assert.match(r[0].title, /caveman/);
  assert.ok(!r[0].title.includes('<'), 'tag tidak bocor ke judul');
  assert.match(r[0].snippet, /shorter answers & smaller/);
  assert.strictEqual(r[1].url, 'https://example.com/docs');
  assert.strictEqual(r[1].title, 'Dokumentasi "Contoh"');
  assert.match(r[1].snippet, /Snippet kedua — dengan entitas/);
});

test('web: parse hasil Bing varian mobile — anchor membungkus h2', () => {
  // Struktur asli varian mobile: <a href=redirect><div><h2>judul</h2></a>,
  // stylesheet /rp/ ikut di blok dan harus dilewati.
  const mobile = `<li class="b_algo"><link rel="stylesheet" href="/rp/abc.css"/><a target="_blank" href="https://www.bing.com/ck/a?!&amp;&amp;p=x&amp;u=a1aHR0cHM6Ly9naXRodWIuY29tL0p1bGl1c0JydXNzZWUvY2F2ZW1hbg&amp;ntb=1"><div class="b_title"><h2>GitHub - JuliusBrussee/<strong>caveman</strong>: why use many token</h2></div></a><div class="b_caption"><p>Snippet mobile.</p></div></li>`;
  const r = web.parseBingResults(mobile);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].url, 'https://github.com/JuliusBrussee/caveman');
  assert.match(r[0].title, /GitHub - JuliusBrussee\/caveman/);
  assert.strictEqual(r[0].snippet, 'Snippet mobile.');
});

test('web: parse hasil DuckDuckGo — uddg terdecode, snippet sejajar', () => {
  const r = web.parseDdgResults(DDG_FIXTURE);
  assert.strictEqual(r.length, 2);
  assert.strictEqual(r[0].url, 'https://example.org/halaman');
  assert.strictEqual(r[0].title, 'Halaman Contoh');
  assert.match(r[0].snippet, /Isi snippet <contoh> pertama/);
  assert.strictEqual(r[1].url, 'https://example.net/langsung');
  assert.strictEqual(r[1].snippet, 'Snippet kedua.');
});

// ---------- web_search (mock fetch) ----------
function mockResponse(body, { status = 200, url = '', headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300, status, url,
    headers: { get: (k) => headers[k.toLowerCase()] || null },
    text: async () => body,
    body: null,
  };
}

test('web: web_search sukses endpoint pertama, count dibatasi 10', async () => {
  const seen = [];
  const fetchImpl = async (url) => { seen.push(url); return mockResponse(BING_FIXTURE); };
  const r = await web.webSearch('caveman skill', { count: 99, fetchImpl });
  assert.strictEqual(r.source, 'Bing');
  assert.strictEqual(r.results.length, 2);
  assert.match(seen[0], /bing\.com\/search\?q=caveman%20skill/);
  const fmt = web.formatSearchResult(r);
  assert.match(fmt, /1\. GitHub/);
  assert.match(fmt, /https:\/\/github\.com\/JuliusBrussee\/caveman/);
});

test('web: web_search query kosong ditolak; blokir semua endpoint = error jujur', async () => {
  await assert.rejects(() => web.webSearch('   ', { fetchImpl: async () => mockResponse('') }), /query pencarian kosong/);
  const blocked = async () => mockResponse('captcha', { status: 403 });
  await assert.rejects(
    () => web.webSearch('apa saja', { fetchImpl: blocked }),
    /pencarian web gagal.*Bing: HTTP 403.*DuckDuckGo lite: HTTP 403/s);
  const hang = () => new Promise(() => {}); // tidak pernah membalas
  await assert.rejects(
    () => web.webSearch('lambat', { fetchImpl: hang, timeoutMs: 50, endpoints: [web.SEARCH_ENDPOINTS[0]] }),
    /timeout 0 detik|timeout/);
});

test('web: web_search fallback ke endpoint berikutnya bila pertama kosong', async () => {
  let call = 0;
  const fetchImpl = async () => (++call === 1 ? mockResponse('<html>tidak ada hasil</html>') : mockResponse(DDG_FIXTURE));
  const r = await web.webSearch('contoh', { fetchImpl });
  assert.strictEqual(r.source, 'DuckDuckGo lite');
  assert.strictEqual(r.results[0].url, 'https://example.org/halaman');
});

// ---------- web_fetch (mock server lokal) ----------
async function startServer(handler) {
  const server = http.createServer(handler);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('web: web_fetch HTML -> teks bersih, script/style/nav dibuang, entitas terdecode', async () => {
  const { server, base } = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<html><head><title>Judul &amp; Halaman</title><style>.x{color:red}</style></head>
      <body><nav>Menu navigasi</nav><script>alert("jahat")</script>
      <main><h1>Heading</h1><p>Paragraf &lt;satu&gt; dengan&nbsp;spasi.</p><p>Paragraf dua.</p></main>
      <footer>Kaki halaman</footer></body></html>`);
  });
  try {
    // allowPrivate: opsi internal eksplisit untuk server lokal test ini;
    // default-nya mati dan tidak diekspos ke tool (anti-SSRF).
    const page = await web.webFetch(base + '/artikel', { allowPrivate: true });
    assert.strictEqual(page.title, 'Judul & Halaman');
    assert.match(page.text, /Heading/);
    assert.match(page.text, /Paragraf <satu> dengan spasi\./);
    assert.ok(!page.text.includes('alert'), 'script dibuang');
    assert.ok(!page.text.includes('color:red'), 'style dibuang');
    assert.ok(!page.text.includes('Menu navigasi'), 'nav dibuang');
    assert.match(page.formatted, /^\[web_fetch: http:\/\/127\.0\.0\.1:\d+\/artikel — Judul & Halaman · \d+ char\]/);
  } finally { server.close(); }
});

test('web: web_fetch potong 12k + penanda, redirect diikuti, skema file ditolak', async () => {
  const { server, base } = await startServer((req, res) => {
    if (req.url === '/lama') { res.writeHead(302, { Location: '/baru' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><head><title>Panjang</title></head><body><p>' + 'kata '.repeat(6000) + '</p></body></html>');
  });
  try {
    const page = await web.webFetch(base + '/lama', { allowPrivate: true });
    assert.match(page.url, /\/baru$/, 'redirect diikuti sampai URL akhir');
    assert.strictEqual(page.text.length, web.FETCH_MAX_CHARS);
    assert.strictEqual(page.truncated, true);
    assert.match(page.formatted, /terpotong/);
  } finally { server.close(); }
  await assert.rejects(() => web.webFetch('file:///etc/passwd'), /hanya http\/https/);
  await assert.rejects(() => web.webFetch('bukan url'), /URL tidak valid/);
});

test('web: execTool web_search/web_fetch + validasi argumen', async () => {
  const cwd = tmp('keya-web-');
  const out = await execTool('web_search', { query: 'caveman' }, { cwd, fetchImpl: async () => mockResponse(BING_FIXTURE) });
  assert.match(out, /2 hasil via Bing/);
  await assert.rejects(() => execTool('web_search', {}, { cwd }), /"query" wajib/);
  await assert.rejects(() => execTool('web_fetch', { url: 'ftp://x' }, { cwd }), /hanya http\/https/);
});

// ---------- izin + toggle ----------
test('web: izin ask prompt tampil query/URL, plan minta izin, yolo langsung, non-interaktif ditolak', async () => {
  const cwd = tmp('keya-web-');
  const asked = [];
  const gateAsk = { mode: 'ask', interactive: true, auto: false, ask: async (s) => { asked.push(s); return 'y'; } };
  assert.strictEqual(await checkPermission(gateAsk, 'web_search', { query: 'caveman skill' }, cwd), true);
  assert.match(asked[0], /web_search: cari di internet "caveman skill"/);
  assert.strictEqual(await checkPermission(gateAsk, 'web_fetch', { url: 'https://example.com/x' }, cwd), true);
  assert.match(asked[1], /web_fetch: ambil halaman https:\/\/example\.com\/x/);
  const gateNo = { mode: 'ask', interactive: true, auto: false, ask: async () => 'n' };
  assert.strictEqual(await checkPermission(gateNo, 'web_search', { query: 'x' }, cwd), 'Ditolak oleh user.');
  // plan: web mengakses internet, jadi minta izin seperti ask;
  // non-interaktif ditolak jujur.
  assert.strictEqual(await checkPermission({ mode: 'plan', interactive: true, ask: async () => 'y' }, 'web_search', { query: 'x' }, cwd), true);
  assert.strictEqual(await checkPermission({ mode: 'plan', interactive: true, ask: async () => 'n' }, 'web_fetch', { url: 'https://e.com' }, cwd), 'Ditolak oleh user.');
  assert.match(await checkPermission({ mode: 'plan', interactive: false, ask: async () => 'y' }, 'web_search', { query: 'x' }, cwd), /butuh izin/);
  assert.strictEqual(await checkPermission({ mode: 'yolo', interactive: false }, 'web_search', { query: 'x' }, cwd), true);
  assert.match(await checkPermission({ mode: 'ask', interactive: false }, 'web_search', { query: 'x' }, cwd), /butuh izin/);
  // summarize langsung juga benar
  assert.match(summarize('web_search', { query: 'halo' }, cwd), /"halo"/);
});

test('web: KEYA_WEB_SEARCH=0 / config webSearch false -> tool hilang + prompt tanpa internet', () => {
  const names = (defs) => defs.map(d => d.function.name);
  assert.ok(names(toolDefsFor({})).includes('web_search'));
  assert.ok(!names(toolDefsFor({ webSearch: false })).includes('web_search'));
  assert.ok(!names(toolDefsFor({ webSearch: false })).includes('web_fetch'));
  assert.ok(WEB_TOOLS.has('web_search') && WEB_TOOLS.has('web_fetch'));
  const cwd = tmp('keya-web-');
  assert.match(systemPrompt(cwd, null), /PUNYA akses internet.*web_search/);
  assert.ok(!/web_search/.test(systemPrompt(cwd, null, { webSearch: false })));
  // config: env override
  const cfgLib = require('../lib/config');
  process.env.KEYA_WEB_SEARCH = '0';
  try { assert.strictEqual(cfgLib.loadConfig().webSearch, false); }
  finally { delete process.env.KEYA_WEB_SEARCH; }
  assert.strictEqual(cfgLib.loadConfig().webSearch, true);
});

test('web: anak tree + briefArgs web_search/web_fetch', () => {
  assert.strictEqual(toolChild('web_search', { query: 'x' }, '[web_search: "x" — 5 hasil via Bing]\n1. A', false), '5 hasil');
  assert.match(toolChild('web_fetch', { url: 'https://example.com/a' }, '[web_fetch: https://example.com/a — Judul Halaman · 1\.234 karakter]\nisi', false), /Judul Halaman · 1\.234 karakter/);
  assert.strictEqual(briefArgs('web_search', { query: 'caveman skill' }), '"caveman skill"');
  assert.strictEqual(briefArgs('web_fetch', { url: 'https://example.com/a' }), 'https://example.com/a');
});

// ---------- frontmatter block scalar (fix v0.19.0) ----------
test('skills: frontmatter description block scalar > (folded) terbaca utuh', () => {
  const p = skills.parseSkillMd([
    '---',
    'name: caveman',
    'description: >',
    '  Jawab super ringkas gaya caveman.',
    '  Pakai saat user minta hemat token',
    '  atau bilang "caveman mode".',
    'version: 1.0',
    '---',
    '# Caveman',
    'Isi skill.',
  ].join('\n'), 'caveman');
  assert.strictEqual(p.name, 'caveman');
  assert.strictEqual(p.description, 'Jawab super ringkas gaya caveman. Pakai saat user minta hemat token atau bilang "caveman mode".');
  assert.strictEqual(p.version, '1.0');
  assert.match(p.body, /^# Caveman/);
});

test('skills: frontmatter block scalar | (literal), >- chomping, kuotasi petik', () => {
  const lit = skills.parseSkillMd('---\nname: demo\ndescription: |\n  Baris satu.\n  Baris dua.\n---\nIsi.\n', 'demo');
  assert.strictEqual(lit.description, 'Baris satu.\nBaris dua.');
  const chomp = skills.parseSkillMd('---\nname: demo\ndescription: >-\n  Terlipat rapi\n  tanpa newline akhir.\nname2: x\n---\nIsi.\n', 'demo');
  assert.strictEqual(chomp.description, 'Terlipat rapi tanpa newline akhir.');
  const sq = skills.parseSkillMd("---\nname: 'demo''s'\ndescription: 'It''s a skill'\n---\nIsi.\n", 'demo');
  assert.strictEqual(sq.name, "demo's");
  assert.strictEqual(sq.description, "It's a skill");
  const dq = skills.parseSkillMd('---\nname: demo\ndescription: "Kata \\"penting\\" di sini"\n---\nIsi.\n', 'demo');
  assert.strictEqual(dq.description, 'Kata "penting" di sini');
});

test('skills: skill list menampilkan deskripsi block scalar utuh (kasus HP)', () => {
  const g = tmp('keya-sk-block-');
  const dir = path.join(g, 'caveman');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'),
    '---\nname: caveman\ndescription: >\n  Ultra-compressed communication mode.\n  Cuts token usage ~75%.\n---\n# Caveman\nIsi.\n');
  const r = skills.discoverSkills({ cwd: tmp('keya-proj-'), globalDir: g });
  assert.strictEqual(r.skills.length, 1);
  assert.strictEqual(r.skills[0].description, 'Ultra-compressed communication mode. Cuts token usage ~75%.');
  const list = skills.formatSkillList(r);
  assert.match(list, /Ultra-compressed communication mode/);
  assert.ok(!/— >\s*$/m.test(list), 'deskripsi tidak lagi ">" saja');
});

// ---------- PTY-ish: runTurn mock provider -> web_search -> jawaban kutip URL ----------
function sse(res, events) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write('data: ' + JSON.stringify(e) + '\n\n');
  res.end('data: [DONE]\n\n');
}
const toolEv = (name, args) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name, arguments: JSON.stringify(args) } }] } }] });
const textEv = (t) => ({ choices: [{ delta: { content: t } }] });
const usageEv = () => ({ choices: [], usage: { total_tokens: 5, prompt_tokens: 3, completion_tokens: 2 } });

test('web: runTurn mock — tree web_search tampil, jawaban mengutip URL sumber', async () => {
  let turn = 0;
  const { server, base } = await startServer((req, res) => {
    turn++;
    if (turn === 1) return sse(res, [toolEv('web_search', { query: 'caveman skill github' }), usageEv()]);
    return sse(res, [textEv('Ketemu: repo caveman di https://github.com/JuliusBrussee/caveman'), usageEv()]);
  });
  const cwd = tmp('keya-web-turn-');
  const chunks = [];
  const out = { write: (s) => chunks.push(String(s)), isTTY: true, columns: 80 };
  const renderer = new LinearRenderer(out, null, {});
  const messages = [
    { role: 'system', content: systemPrompt(cwd, null) },
    { role: 'user', content: 'search skill caveman di internet' },
  ];
  try {
    await runTurn(
      { baseURL: base + '/v1', apiKey: '', model: 'mock', provider: 'mock' },
      messages,
      {
        cwd, gate: { mode: 'yolo', interactive: false, auto: false, ask: async () => 'n' },
        renderer, out,
        fetchImpl: async () => mockResponse(BING_FIXTURE),
      });
  } finally { server.close(); }
  const screen = stripAnsi(chunks.join(''));
  assert.match(screen, /Cari di internet "caveman skill github"/);
  assert.match(screen, /2 hasil/);
  assert.match(screen, /https:\/\/github\.com\/JuliusBrussee\/caveman/);
  // hasil tool masuk riwayat dengan URL asli
  const toolMsg = messages.find(m => m.role === 'tool');
  assert.match(toolMsg.content, /github\.com\/JuliusBrussee\/caveman/);
});
