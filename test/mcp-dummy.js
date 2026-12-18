'use strict';
// Server MCP dummy untuk test v0.29.0: JSON-RPC 2.0 newline-delimited di
// stdio. Bukan dependensi, tidak ikut paket npm (package.json files hanya
// bin/ + lib/). MCP_DUMMY_LOG: file untuk mencatat method yang diterima.
const fs = require('fs');
const readline = require('readline');

function log(entry) {
  if (process.env.MCP_DUMMY_LOG) {
    try { fs.appendFileSync(process.env.MCP_DUMMY_LOG, JSON.stringify(entry) + '\n'); } catch {}
  }
}
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }

const TOOLS = [
  { name: 'sapa', description: 'Sapa seseorang', inputSchema: { type: 'object', properties: { nama: { type: 'string' } }, required: ['nama'] } },
  { name: 'hitung.total', description: 'Jumlahkan dua angka', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] } },
  { name: 'lambat', description: 'Tidur 5 detik', inputSchema: { type: 'object', properties: {} } },
  { name: 'gagal', description: 'Selalu error', inputSchema: { type: 'object', properties: {} } },
  { name: 'cek_env', description: 'Laporkan env yang terlihat', inputSchema: { type: 'object', properties: {} } },
  { name: 'mati', description: 'Server mati di tengah panggilan', inputSchema: { type: 'object', properties: {} } },
];

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  log({ method: msg.method, params: msg.params || null });
  if (msg.id === undefined || msg.id === null) return; // notifikasi
  if (msg.method === 'initialize') {
    return send({ jsonrpc: '2.0', id: msg.id, result: {
      protocolVersion: (msg.params && msg.params.protocolVersion) || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'dummy', version: '1.0.0' },
    } });
  }
  if (msg.method === 'tools/list') {
    return send({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } });
  }
  if (msg.method === 'tools/call') {
    const name = msg.params && msg.params.name;
    const args = (msg.params && msg.params.arguments) || {};
    const ok = (text) => send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text }] } });
    if (name === 'sapa') return ok('halo ' + (args.nama || '?'));
    if (name === 'hitung.total') return ok(String(Number(args.a) + Number(args.b)));
    if (name === 'lambat') return setTimeout(() => ok('selesai lambat'), 5000);
    if (name === 'gagal') {
      return send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'dummy gagal total' }] } });
    }
    if (name === 'cek_env') {
      return ok('KEYA_API_KEY=' + (process.env.KEYA_API_KEY ? 'ADA' : 'tidak-ada') +
        ' DUMMY_CUSTOM=' + (process.env.DUMMY_CUSTOM || 'tidak-ada') +
        ' PATH=' + (process.env.PATH ? 'ada' : 'tidak-ada'));
    }
    if (name === 'mati') return process.exit(1);
    return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'tool tidak dikenal: ' + name } });
  }
  return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method tidak dikenal: ' + msg.method } });
});
