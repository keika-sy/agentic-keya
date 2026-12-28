'use strict';
// Tugas background (v0.25.0): perintah bash lama jalan di belakang,
// keya tetap bisa diajak ngobrol. Output dibatasi tail 32 KB. Proses
// anak satu grup (detached) supaya /jobs stop membunuh pohonnya, dan
// killAll() saat keya quit tidak meninggalkan zombie.
//
// Audit fase 3a (temuan 11): job yang mengabaikan SIGTERM dulu jadi
// orphan — stop() menandai 'dihentikan' seketika dan SIGKILL susulan
// di-unref, jadi keya bisa exit sebelum eskalasi. Sekarang stop()
// async: SIGTERM ke grup, wait close selama grace, eskalasi
// SIGKILL ke grup, wait lagi; status hanya 'dihentikan' sesudah
// event close benar-benar datang. Selama waiting statusnya
// 'menghentikan' (jujur: belum mati). killAll() waiting semuanya,
// jadi jalur quit keya tidak exit sebelum proses anak mati.
const { spawn } = require('child_process');
const { childEnv } = require('./env');
const copy = require('./copy');
const { sanitizeTerminalText } = require('./frontmatter');

const MAX_OUTPUT = 32 * 1024;
// Limits waktu job background (temuan 17): dulu job jalan tanpa batas
// sampai keya quit, dan ringkasan izin tidak menyebutnya. Sekarang
// maks 60 menit (timeout argumen tool bash dihormati sampai batas
// itu); melewati batas = grup proses dihentikan, status 'timeout'.
const MAX_JOB_MS = 60 * 60 * 1000;
const DEFAULT_JOB_MS = MAX_JOB_MS;
function normalizeJobTimeoutMs(timeoutSec, fallbackMs = DEFAULT_JOB_MS) {
  const n = Number(timeoutSec);
  if (!Number.isFinite(n) || n <= 0) return Math.min(fallbackMs, MAX_JOB_MS);
  return Math.max(1, Math.min(Math.round(n * 1000), MAX_JOB_MS));
}
function fmtJobLimit(ms) {
  // Limits waktu dalam kalimat penuh: "60 menit" / "45 detik"
  // (temuan 32: durasi terukur/status ringkas memakais/mnt
  // dari copy.fmtDurationMs, batas prose kata penuh — satu aturan
  // kontekstual, bukan dua format untuk hal yang sama).
  const sec = Math.round(ms / 1000);
  return sec >= 60 && sec % 60 === 0 ? `${sec / 60} min` : `${sec} s`;
}
const DEFAULT_TERM_GRACE_MS = 1500; // SIGTERM -> SIGKILL
const DEFAULT_KILL_WAIT_MS = 3000; // wait close sesudah SIGKILL

class JobManager {
  constructor({ onDone = null, termGraceMs = DEFAULT_TERM_GRACE_MS, killWaitMs = DEFAULT_KILL_WAIT_MS, maxJobMs = MAX_JOB_MS } = {}) {
    this.jobs = new Map();
    this.nextId = 1;
    this.onDone = onDone;
    this.termGraceMs = termGraceMs;
    this.killWaitMs = killWaitMs;
    this.maxJobMs = Math.max(1, Math.min(maxJobMs || MAX_JOB_MS, MAX_JOB_MS));
  }

  start(command, cwd, { timeoutSec = null, timeoutMs = null } = {}) {
    const id = this.nextId++;
    const limitMs = timeoutMs != null
      ? Math.max(1, Math.min(Math.round(timeoutMs), this.maxJobMs))
      : normalizeJobTimeoutMs(timeoutSec, this.maxJobMs);
    const job = {
      id, command: String(command), cwd, status: 'jalan',
      startedAt: Date.now(), endedAt: null, exitCode: null, output: '',
      timeoutMs: limitMs, timedOut: false,
    };
    let child;
    try {
      child = spawn('/bin/sh', ['-c', job.command], {
        // Env tersaring (temuan 29): rahasia tidak ke job background.
        cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv(),
      });
    } catch (e) {
      job.status = 'failed'; job.endedAt = Date.now(); job.output = '✗ ' + e.message;
      this.jobs.set(id, job);
      if (this.onDone) { try { this.onDone(job); } catch {} }
      return job;
    }
    job.child = child;
    job._stopRequested = false;
    job._timeoutTimer = setTimeout(() => {
      if (job.status !== 'jalan' || !job.child) return;
      job.timedOut = true;
      job.output += `\n[timeout: job time limit ${fmtJobLimit(job.timeoutMs)} reached — stopped]`;
      if (job.output.length > MAX_OUTPUT) job.output = job.output.slice(-MAX_OUTPUT);
      // Usage jalur stop yang sama (SIGTERM -> SIGKILL grup, diwait);
      // status akhir dibedakan 'timeout' di handler close.
      this.stop(id).catch(() => {});
    }, limitMs);
    if (job._timeoutTimer.unref) job._timeoutTimer.unref();
    job._stopPromise = null;
    // Promise close: resolve sekali saat proses benar-benar berakhir.
    job._closed = new Promise(resolve => { job._resolveClosed = resolve; });
    const append = (d) => {
      job.output += d.toString('utf8');
      if (job.output.length > MAX_OUTPUT) job.output = job.output.slice(-MAX_OUTPUT);
    };
    if (child.stdout) child.stdout.on('data', append);
    if (child.stderr) child.stderr.on('data', append);
    child.on('error', (e) => { append(Buffer.from('\n✗ ' + e.message)); });
    child.on('close', (code, signal) => {
      if (job._timeoutTimer) { clearTimeout(job._timeoutTimer); job._timeoutTimer = null; }
      // 'dihentikan'/'timeout' hanya di sini: proses benar-benar mati.
      if (job.timedOut) job.status = 'timeout';
      else if (job._stopRequested) job.status = 'dihentikan';
      else job.status = code === 0 ? 'done' : 'failed';
      job.exitCode = code;
      job.signal = signal || null;
      job.endedAt = Date.now();
      job.child = null;
      if (job._resolveClosed) job._resolveClosed(job);
      if (this.onDone) { try { this.onDone(job); } catch {} }
    });
    this.jobs.set(id, job);
    return job;
  }

  get(id) { return this.jobs.get(Number(id)) || null; }
  list() { return [...this.jobs.values()].sort((a, b) => a.id - b.id); }
  // 'menghentikan' = masih hidup, sedang dimatikan — tetap dihitung jalan.
  running() { return this.list().filter(j => j.status === 'jalan' || j.status === 'menghentikan'); }

  _signalGroup(job, signal) {
    const pid = job.child && job.child.pid;
    if (!pid) return;
    try { process.kill(-pid, signal); }
    catch { try { job.child.kill(signal); } catch {} }
  }

  // Tunggu close maks ms. Timer TIDAK di-unref: jalur quit keya yang
  // meng-await stop()/killAll() harus menahan event loop sampai proses
  // anak mati atau batas wait habis.
  _waitClosed(job, ms) {
    if (!job.child) return Promise.resolve(true);
    return Promise.race([
      job._closed.then(() => true),
      new Promise(resolve => setTimeout(() => resolve(!job.child), ms)),
    ]);
  }

  // Hentikan satu job dan TUNGGU sampai benar-benar mati:
  // SIGTERM grup -> grace -> SIGKILL grup (diulang selama waiting)
  // -> wait close. Resolve job apa pun hasilnya; bila sesudah semua
  // itu proses masih hidup (mis. uninterruptible sleep), status tetap
  // 'menghentikan' — pemanggil melaporkan apa adanya, dan close yang
  // datang belakangan tetap mengubahnya jadi 'dihentikan'.
  stop(id) {
    const job = this.get(id);
    if (!job) return Promise.resolve(null);
    if (job._stopPromise) return job._stopPromise;
    if (job.status !== 'jalan' || !job.child) return Promise.resolve(job);
    job._stopRequested = true;
    job.status = 'menghentikan';
    job._stopPromise = (async () => {
      this._signalGroup(job, 'SIGTERM');
      if (await this._waitClosed(job, this.termGraceMs)) return job;
      // Abaikan SIGTERM: eskalasi SIGKILL ke seluruh grup proses.
      const deadline = Date.now() + this.killWaitMs;
      while (job.child && Date.now() < deadline) {
        this._signalGroup(job, 'SIGKILL');
        if (await this._waitClosed(job, Math.min(500, Math.max(1, deadline - Date.now())))) break;
      }
      return job;
    })();
    return job._stopPromise;
  }

  // Bersihkan semua yang masih jalan (keya quit) dan wait sampai
  // semuanya benar-benar mati. Return jumlah yang terkonfirmasi mati
  // karena dihentikan; selisih dari running().length sebelum panggilan
  // = yang belum mati sesudah SIGTERM+SIGKILL.
  async killAll() {
    const run = this.running();
    const done = await Promise.all(run.map(j => this.stop(j.id)));
    return done.filter(j => j && j.status === 'dihentikan').length;
  }

  // Jaring pengaman sinkron untuk handler process 'exit' (tidak bisa
  // async): SIGKILL langsung ke grup semua job yang masih hidup.
  killAllSync() {
    let n = 0;
    for (const j of this.running()) { this._signalGroup(j, 'SIGKILL'); n++; }
    return n;
  }
}

function fmtDuration(job) {
  const end = job.endedAt || Date.now();
  return copy.fmtDurationMs(Math.max(0, end - job.startedAt));
}

function briefCommand(cmd, n = 60) {
  const s = sanitizeTerminalText(String(cmd)).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

const JOB_STATUS_LABEL = { jalan: 'running', menghentikan: 'stopping', dihentikan: 'stopped' };
function jobStatusLabel(status) { return JOB_STATUS_LABEL[status] || status; }

function formatJobs(manager) {
  const jobs = manager ? manager.list() : [];
  if (!jobs.length) return '[jobs] no background jobs yet. Start with /bg <command>.';
  const lines = ['Background jobs:'];
  for (const j of jobs) {
    lines.push(`  #${j.id} [${jobStatusLabel(j.status)}] ${fmtDuration(j)}${j.timeoutMs && (j.status === 'jalan' || j.status === 'menghentikan') ? ' / max ' + fmtJobLimit(j.timeoutMs) : ''} · ${briefCommand(j.command)}${j.exitCode != null && j.status !== 'jalan' && j.status !== 'menghentikan' ? ` · exit code ${j.exitCode}` : ''}`);
  }
  lines.push('View output: /jobs <id> · stop: /jobs stop <id>');
  return lines.join('\n');
}

function formatJob(job) {
  if (!job) return '[job] not found — see /jobs';
  const tail = job.output.trim() ? sanitizeTerminalText(job.output.trim()).split('\n').slice(-40).join('\n') : '(no output yet)';
  return `#${job.id} [${jobStatusLabel(job.status)}] ${fmtDuration(job)}${job.timeoutMs ? ' · timeout ' + fmtJobLimit(job.timeoutMs) : ''} · ${sanitizeTerminalText(job.command)}\n--- latest output ---\n${tail}`;
}

module.exports = { JobManager, formatJobs, formatJob, fmtDuration, briefCommand, MAX_OUTPUT, MAX_JOB_MS, DEFAULT_JOB_MS, normalizeJobTimeoutMs, fmtJobLimit };
