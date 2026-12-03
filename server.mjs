// SPDX-License-Identifier: AGPL-3.0-or-later
import { info, spawnWorker, signal } from 'acde:backend';

const main = 'http://acde.local';
const sandbox = 'http://localhost:3181';
const pending = new Map();
const encoder = new TextEncoder(), decoder = new TextDecoder();
let nextId = 0, service;

function decode(bytes) {
  return Uint8Array.from(atob(bytes), c => c.charCodeAt(0));
}

function spawn() {
  let buffer = '', worker, readyResolve, readyReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const fail = () => {
    const error = new Error('CryptPad service stopped');
    readyReject(error);
    for (const call of pending.values()) call.reject(error);
    pending.clear();
    service = undefined;
  };
  const events = {
    stdout(chunk) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let nl; (nl = buffer.indexOf('\n')) !== -1;) {
        const message = JSON.parse(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        if (message.op === 'ready') { readyResolve(); continue; }
        const call = pending.get(message.id);
        if (!call) continue;
        if (message.op === 'headers') { call.status = message.status; call.headers = message.headers; }
        if (message.op === 'body') call.chunks.push(decode(message.bytes));
        if (message.op === 'end' || message.op === 'error') {
          pending.delete(message.id);
          if (message.op === 'error') call.reject(new Error('CryptPad request failed'));
          else call.resolve(call);
        }
      }
    },
    error: fail,
    stderr() { /* The upstream can print private onboarding data. */ },
  };
  const base = info.packageRoot.replace(/[\\/]$/, '') + '/backend';
  const executable = new URL(info.os === 'windows' || info.os === 'win32' ? './workers/windows-x64/node.exe' : './workers/linux-x64/node', import.meta.url);
  worker = spawnWorker(executable, [base + '/adapter/worker.mjs', base + '/runtime', info.dataDir, main, sandbox], events);
  worker.exited.then(fail, fail);
  return { worker, ready };
}

function write(worker, message) { return worker.write(encoder.encode(JSON.stringify(message) + '\n')); }

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.origin !== main && url.origin !== sandbox) return new Response('Unknown CryptPad origin', { status: 403 });
    if (!service) service = spawn();
    const { worker, ready } = service;
    const id = ++nextId;
    try {
      await ready;
      const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject, chunks: [] }));
      // Attach immediately in case a worker exits while writing an upload.
      result.catch(() => {});
      const headers = Object.fromEntries(request.headers);
      delete headers.connection;
      delete headers['transfer-encoding'];
      // Native fetch might auto-decompress while replaying a response.
      headers['accept-encoding'] = 'identity';
      headers.host = url.host;
      await write(worker, { id, op: 'request', method: request.method, path: url.pathname + url.search, headers });
      if (!['GET', 'HEAD'].includes(request.method)) {
        const bytes = new Uint8Array(await request.arrayBuffer());
        for (let i = 0; i < bytes.length; i += 16384) {
          const block = bytes.subarray(i, i + 16384);
          await write(worker, { id, op: 'body', bytes: btoa(String.fromCharCode(...block)) });
        }
      }
      await write(worker, { id, op: 'end' });
      const reply = await result;
      const outgoing = new Headers();
      for (const [name, value] of Object.entries(reply.headers)) {
        if (['connection', 'transfer-encoding', 'keep-alive'].includes(name)) continue;
        for (const field of Array.isArray(value) ? value : [value]) outgoing.append(name, field);
      }
      const noBody = request.method === 'HEAD' || [204, 205, 304].includes(reply.status);
      const bytes = noBody ? null : new Uint8Array(reply.chunks.reduce((sum, chunk) => sum + chunk.length, 0));
      if (bytes) {
        let offset = 0;
        for (const chunk of reply.chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      }
      return new Response(bytes, { status: reply.status, headers: outgoing });
    } catch {
      pending.delete(id);
      return new Response('CryptPad is unavailable. Reopen this window to retry.', { status: 503 });
    }
  },
};

signal.addEventListener('abort', () => service?.worker.closeStdin().catch(() => {}));
