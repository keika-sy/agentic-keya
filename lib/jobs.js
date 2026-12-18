'use strict';
// Tugas background (v0.25.0): perintah bash lama jalan di belakang,
// keya tetap bisa diajak ngobrol. Output dibatasi tail 32KB. Proses
// anak satu grup (detached) supaya /job stop membunuh pohonnya, dan
// killAll() saat keya keluar tidak meninggalkan zombie.
const { spawn } = require('child_process');

const MAX_OUTPUT = 32 * 1024;

class JobManager {
  constructor({ onDone = null } = {}) {
    this.jobs = new Map();
    this.nextId = 1;
    this.onDone = onDone;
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
    const append = (d) => {
      job.output += d.toString('utf8');
      if (job.output.length > MAX_OUTPUT) job.output = job.output.slice(-MAX_OUTPUT);
    };
    if (child.stdout) child.stdout.on('data', append);
    if (child.stderr) child.stderr.on('data', append);
    child.on('error', (e) => { append(Buffer.from('\nError: ' + e.message)); });
    child.on('close', (code, signal) => {
      if (job.status === 'dihentikan') { /* status stop dipertahankan */ }
      else job.status = code === 0 ? 'selesai' : 'gagal';
      job.exitCode = code;
      job.signal = signal || null;
      job.endedAt = Date.now();
      job.child = null;
      if (this.onDone) { try { this.onDone(job); } catch {} }
    });
    this.jobs.set(id, job);
    return job;
  }

  get(id) { return this.jobs.get(Number(id)) || null; }
  list() { return [...this.jobs.values()].sort((a, b) => a.id - b.id); }
  running() { return this.list().filter(j => j.status === 'jalan'); }

  stop(id) {
    const job = this.get(id);
    if (!job) return null;
    if (job.status !== 'jalan' || !job.child) return job;
    job.status = 'dihentikan';
    const pid = job.child.pid;
    try { process.kill(-pid, 'SIGTERM'); }
    catch { try { job.child.kill('SIGTERM'); } catch {} }
    const child = job.child;
    setTimeout(() => {
      try { process.kill(-pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
    }, 1500).unref();
    return job;
  }

  // Bersihkan semua yang masih jalan (keya keluar). Return jumlahnya.
  killAll() {
    const run = this.running();
    for (const j of run) this.stop(j.id);
    return run.length;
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
    lines.push(`  #${j.id} [${j.status}] ${fmtDuration(j)} · ${briefCommand(j.command)}${j.exitCode != null && j.status !== 'jalan' ? ` · exit ${j.exitCode}` : ''}`);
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
