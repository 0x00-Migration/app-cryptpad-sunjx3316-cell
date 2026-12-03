import { info, signal, spawnWorker } from 'acde:backend';
import { mainOrigin, requestOrigin } from './origins.mjs';

const pending = new Map();
const encoder = new TextEncoder();
let next = 0, running;
function start() {
  let buffer = '', resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const decoder = new TextDecoder();
  function failed() {
    running = undefined;
    rejectReady(Error('renderer stopped'));
    for (const call of pending.values()) call.reject(Error('renderer stopped'));
    pending.clear();
  }
  const exe = new URL(info.os === 'windows' || info.os === 'win32' ? '../workers/windows-x64/node.exe' : '../workers/linux-x64/node', import.meta.url);
  const base = info.packageRoot.replace(/[\\/]$/, '') + '/backend';
  const worker = spawnWorker(exe, [base + '/adapter/view-worker.mjs', base + '/payload', info.dataDir], {
    stdout(bytes) {
      buffer += decoder.decode(bytes, { stream: true });
      for (let end; (end = buffer.indexOf('\n')) !== -1;) {
        const message = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (message.ready) { resolveReady(); continue; }
        const call = pending.get(message.id);
        if (!call) continue;
        pending.delete(message.id);
        if (message.error) call.reject(Error('invalid window action'));
        else call.resolve(message.value);
      }
    },
    stderr(bytes) {
      const category = new TextDecoder().decode(bytes).match(/\b(ENOENT|EACCES|EPERM|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|SyntaxError|TypeError|CP_[A-Z_]+)\b/);
      if (category) console.error('CryptPad local renderer ' + category[1]);
    },
    error: failed,
  });
  worker.exited.then(failed, failed);
  return { ready, worker };
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/view') return new Response(null, { status: 404 });
    if (requestOrigin(request) !== mainOrigin || request.method !== 'POST' ||
        request.headers.get('x-cryptpad-view') !== '1' ||
        (request.headers.get('origin') && request.headers.get('origin') !== mainOrigin)) return new Response(null, { status: 403 });
    const body = await request.text();
    if (body.length > 65536) return new Response(null, { status: 413 });
    let message;
    try { message = JSON.parse(body); } catch { return new Response(null, { status: 400 }); }
    const id = ++next;
    try {
      if (!running) running = start();
      const { ready, worker } = running;
      await ready;
      const reply = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
      reply.catch(() => {});
      await worker.write(encoder.encode(JSON.stringify({ id, action: message.action,
        token: request.headers.get('authorization')?.replace(/^Bearer /, ''), input: message.input }) + '\n'));
      return Response.json(await reply, { headers: { 'cache-control': 'no-store' } });
    } catch {
      pending.delete(id);
      return new Response(null, { status: 503, headers: { 'cache-control': 'no-store' } });
    }
  },
};
signal.addEventListener('abort', () => running?.worker.closeStdin().catch(() => {}));
