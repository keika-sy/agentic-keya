'use strict';
// Tugas background (v0.25.0): perintah bash lama jalan di belakang,
// keya tetap bisa diajak ngobrol. Output dibatasi tail 32KB. Proses
// anak satu grup (detached) supaya /job stop membunuh pohonnya, dan
// killAll() saat keya keluar tidak meninggalkan zombie.
//
// Audit fase 3a (temuan 11): job yang mengabaikan SIGTERM dulu jadi
// orphan — stop() menandai 'dihentikan' seketika dan SIGKILL susulan
// di-unref, jadi keya bisa exit sebelum eskalasi. Sekarang stop()
// async: SIGTERM ke grup, tunggu close selama grace, eskalasi
// SIGKILL ke grup, tunggu lagi; status hanya 'dihentikan' sesudah
// event close benar-benar datang. Selama menunggu statusnya
// 'menghentikan' (jujur: belum mati). killAll() menunggu semuanya,
// jadi jalur keluar keya tidak exit sebelum proses anak mati.
const { spawn } = require('child_process');

const MAX_OUTPUT = 32 * 1024;
const DEFAULT_TERM_GRACE_MS = 1500; // SIGTERM -> SIGKILL
const DEFAULT_KILL_WAIT_MS = 3000; // tunggu close sesudah SIGKILL

class JobManager {
  constructor({ onDone = null, termGraceMs = DEFAULT_TERM_GRACE_MS, killWaitMs = DEFAULT_KILL_WAIT_MS } = {}) {
    this.jobs = new Map();
    this.nextId = 1;
    this.onDone = onDone;
    this.termGraceMs = termGraceMs;
    this.killWaitMs = killWaitMs;
  }

  start(command, cwd) {
    const id = this.nextId++;
    const job = {
      id, command: String(command), cwd, status: 'jalan',
      startedAt: Date.now(), endedAt: null, exitCode: null, output: '',
    };
    let child;
    try {
      child = spawn('/bin/sh', ['-c', job.command], {
        cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      job.status = 'gagal'; job.endedAt = Date.now(); job.output = 'Error: ' + e.message;
      this.jobs.set(id, job);
      if (this.onDone) { try { this.onDone(job); } catch {} }
      return job;
    }
    job.child = child;
    job._stopRequested = false;
    job._stopPromise = null;
    // Promise close: resolve sekali saat proses benar-benar berakhir.
    job._closed = new Promise(resolve => { job._resolveClosed = resolve; });
    const append = (d) => {
      job.output += d.toString('utf8');
      if (job.output.length > MAX_OUTPUT) job.output = job.output.slice(-MAX_OUTPUT);
    };
    if (child.stdout) child.stdout.on('data', append);
    if (child.stderr) child.stderr.on('data', append);
    child.on('error', (e) => { append(Buffer.from('\nError: ' + e.message)); });
    child.on('close', (code, signal) => {
      // 'dihentikan' hanya di sini: proses sudah benar-benar mati.
      if (job._stopRequested) job.status = 'dihentikan';
      else job.status = code === 0 ? 'selesai' : 'gagal';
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

  // Tunggu close maks ms. Timer TIDAK di-unref: jalur keluar keya yang
  // meng-await stop()/killAll() harus menahan event loop sampai proses
  // anak mati atau batas tunggu habis.
  _waitClosed(job, ms) {
    if (!job.child) return Promise.resolve(true);
    return Promise.race([
      job._closed.then(() => true),
      new Promise(resolve => setTimeout(() => resolve(!job.child), ms)),
    ]);
  }

  // Hentikan satu job dan TUNGGU sampai benar-benar mati:
  // SIGTERM grup -> grace -> SIGKILL grup (diulang selama menunggu)
  // -> tunggu close. Resolve job apa pun hasilnya; bila sesudah semua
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

  // Bersihkan semua yang masih jalan (keya keluar) dan tunggu sampai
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
  const s = Math.max(0, Math.round((end - job.startedAt) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

function briefCommand(cmd, n = 60) {
  const s = String(cmd).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function formatJobs(manager) {
  const jobs = manager ? manager.list() : [];
  if (!jobs.length) return '[jobs] belum ada tugas background. Mulai dengan /bg <perintah>.';
  const lines = ['Tugas background:'];
  for (const j of jobs) {
    lines.push(`  #${j.id} [${j.status}] ${fmtDuration(j)} · ${briefCommand(j.command)}${j.exitCode != null && j.status !== 'jalan' && j.status !== 'menghentikan' ? ` · exit ${j.exitCode}` : ''}`);
  }
  lines.push('Lihat output: /job <id> · hentikan: /job stop <id>');
  return lines.join('\n');
}

function formatJob(job) {
  if (!job) return '[job] tidak ditemukan — lihat /jobs';
  const tail = job.output.trim() ? job.output.trim().split('\n').slice(-40).join('\n') : '(belum ada output)';
  return `#${job.id} [${job.status}] ${fmtDuration(job)} · ${job.command}\n--- output terakhir ---\n${tail}`;
}

module.exports = { JobManager, formatJobs, formatJob, fmtDuration, briefCommand, MAX_OUTPUT };
