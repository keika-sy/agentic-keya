'use strict';
// Definisi subagent (v0.27.0): file .keya/agents/<nama>.md (project) dan
// ~/.keya/agents/<nama>.md (global). Isi file = system prompt agent.
// Frontmatter opsional: name (menang atas nama file), description, model,
// provider, tools (allowlist tool anak; tanpa tools = tool default aman).
// Project menang atas global bila nama sama. Agent project = prompt pihak
// ketiga: wajib trust (hash isi file) sebelum spawn pertama; global milik
// user sendiri. spawn_agent selalu dicabut dari anak (kedalaman maks 1),
// ditegakkan di lib/agent.js + lib/tools.js, bukan di sini.
const path = require('path');
const { parseFrontmatter, metaString, metaList, sanitizeTerminalText } = require('./frontmatter');
const { cutWord, clipMiddle } = require('./brief');
const { scanMdRoot, NAME_RE } = require('./md-files');
const { isTrusted, keyaDir, trustSnapshot } = require('./trust');

function globalAgentsDir(home) { return path.join(keyaDir(home), 'agents'); }
function projectAgentsDir(cwd) { return path.join(cwd || process.cwd(), '.keya', 'agents'); }

function discoverAgents({ cwd = process.cwd(), home } = {}) {
  const problems = [];
  const found = [];
  for (const [root, source] of [[globalAgentsDir(home), 'global'], [projectAgentsDir(cwd), 'project']]) {
    const r = scanMdRoot(root, source);
    problems.push(...r.problems);
    found.push(...r.files);
  }
  const byName = new Map();
  const overridden = [];
  const shadowed = []; // project belum dipercaya yang namanya bentrok global
  const snapshot = trustSnapshot(home);
  for (const f of found) {
    const { meta, body } = f.parsed || parseFrontmatter(f.content); // parsed dari cache discovery (temuan 39)
    const declared = metaString(meta, 'name');
    const name = declared || f.name;
    if (!NAME_RE.test(name)) {
      problems.push({ name: f.name, source: f.source, reason: `name "${name}" tidak valid (huruf/angka/-/_ saja) — dilewati` });
      continue;
    }
    const agent = {
      name,
      description: metaString(meta, 'description'),
      model: metaString(meta, 'model') || null,
      provider: metaString(meta, 'provider') || null,
      // tools hadir di frontmatter (termasuk list kosong) = allowlist
      // eksplisit; tidak hadir = null (tool default aman saat spawn).
      tools: Object.prototype.hasOwnProperty.call(meta, 'tools') ? metaList(meta, 'tools') : null,
      body: body.trim(),
      path: f.path,
      source: f.source,
      hash: f.hash,
      trusted: f.source === 'global' ? true : isTrusted(f.path, f.hash, { home, snapshot }),
    };
    const prev = byName.get(name.toLowerCase());
    if (prev && prev.source === 'global' && agent.source === 'project' && !agent.trusted) {
      // Agent project yang BELUM dipercaya tidak boleh menimpa agent
      // global milik user: dulu clone project mematikan agent global
      // sampai user mempercayai prompt pihak ketiga itu. Global tetap
      // aktif; versi project tetap terdaftar (bisa di-/trust), dan
      // sesudah dipercaya ia menang seperti biasa.
      shadowed.push(agent);
      overridden.push({ name: agent.name, source: 'project', by: 'global (project belum dipercaya — global tetap aktif; /trust agents/' + agent.name + ' untuk memakai versi project)' });
      continue;
    }
    if (prev) overridden.push({ name: prev.name, source: prev.source, by: agent.source });
    byName.set(name.toLowerCase(), agent); // project dipindai belakangan: menang
  }
  const agents = [...byName.values(), ...shadowed].sort((a, b) => a.name.localeCompare(b.name));
  return { agents, problems, overridden };
}

function findAgent(result, name) {
  const q = String(name || '').trim().toLowerCase();
  if (!q) return null;
  const hits = ((result && result.agents) || []).filter(a => a.name.toLowerCase() === q);
  // Bentrok global vs project belum dipercaya: yang terpercaya menang.
  return hits.find(a => a.trusted) || hits[0] || null;
}

// Indeks ringkas untuk system prompt induk: hanya agent yang boleh jalan
// (global + project terpercaya) — deskripsi agent project yang belum
// dipercaya adalah teks pihak ketiga, tidak disuntikkan ke prompt.
// Cap indeks agent (v0.49.0, audit tahap 2 temuan 5): deskripsi
// maks 160 char, maks 50 agent terindeks — dulu tanpa potong sama
// sekali, diulang tiap request.
const AGENT_INDEX_MAX = 50;
const AGENT_DESC_MAX = 160;
function agentIndexPrompt(result) {
  const usable = ((result && result.agents) || []).filter(a => a.trusted);
  if (!usable.length) return '';
  const shown = usable.slice(0, AGENT_INDEX_MAX);
  const lines = shown.map(a => {
    const desc = String(a.description || '').replace(/\s+/g, ' ').trim();
    const cut = desc.length > AGENT_DESC_MAX ? desc.slice(0, AGENT_DESC_MAX - 1) + '…' : desc;
    return `- ${a.name}${cut ? ' — ' + cut : ''}${a.model ? ` (model ${a.model})` : ''}`;
  });
  if (usable.length > shown.length) {
    lines.push(`… ${usable.length - shown.length} agent lain tidak diindeks (batas ${AGENT_INDEX_MAX})`);
  }
  return 'Subagent yang tersedia untuk tool spawn_agent (delegasikan tugas mandiri, hasil balik laporan akhir saja):\n' + lines.join('\n');
}

function formatAgents(result) {
  const agents = (result && result.agents) || [];
  const problems = (result && result.problems) || [];
  if (!agents.length && !problems.length) {
    return '[agents] belum ada agent. Buat .keya/agents/<nama>.md di project atau ~/.keya/agents/<nama>.md untuk global (frontmatter name/description/model/provider/tools, isi file = system prompt agent), lalu delegasikan lewat tool spawn_agent atau frontmatter agent: di custom command.';
  }
  const lines = ['Agent (subagent):'];
  const one = (v) => sanitizeTerminalText(v).replace(/\s+/g, ' ').trim();
  for (const a of agents) {
    const status = a.source === 'project' && !a.trusted
      ? ' — belum dipercaya (izinkan dengan /trust agents/' + a.name + ')'
      : '';
    lines.push(`  ${one(a.name)} [${a.source}]${a.description ? ' — ' + cutWord(one(a.description), 100) : ''}${status}`);
    const meta = [
      a.provider ? 'provider=' + cutWord(one(a.provider), 40) : null,
      a.model ? 'model=' + clipMiddle(one(a.model), 40) : null,
      a.tools ? 'tools=' + (a.tools.length ? cutWord(a.tools.map(one).join(', '), 80) : '(kosong — tanpa tool)') : 'tool bawaan yang aman',
    ].filter(Boolean);
    lines.push('      ' + meta.join(' · '));
  }
  for (const o of (result && result.overridden) || []) {
    lines.push(`  (${one(o.name)} [${o.source}] ditimpa versi ${o.by})`);
  }
  if (problems.length) {
    lines.push('Bermasalah (dilewati):');
    for (const p of problems) lines.push(`  ⚠ ${one(p.name)} [${p.source}]: ${cutWord(one(p.reason), 140)}`);
  }
  return lines.join('\n');
}

module.exports = {
  discoverAgents, findAgent, formatAgents, agentIndexPrompt,
  globalAgentsDir, projectAgentsDir, AGENT_INDEX_MAX, AGENT_DESC_MAX,
};
