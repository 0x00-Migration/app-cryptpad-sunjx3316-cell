import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { openCryptPadSocket } from '../adapter/browser-socket.mjs';
import { requestOrigin } from '../adapter/origins.mjs';
import { preview } from '../tools/preview.mjs';

const deps = createRequire(new URL('../runtime/cryptpad/package.json', import.meta.url));
function stage(label, task, ms = 10000) {
  let timer;
  return Promise.race([task, new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('Timed out at ' + label)), ms);
  })]).finally(() => clearTimeout(timer));
}
test('native loopback and standard-scheme requests retain distinct logical authorities', () => {
  const make = headers => new Request('http://localhost:3000/test', { headers });
  assert.equal(requestOrigin(make({ host: 'localhost:3000' })), 'http://acde.local');
  assert.equal(requestOrigin(make({ host: 'editor', 'acde-scheme': 'cryptpad' })), 'cryptpad://editor');
  assert.equal(requestOrigin(make({ host: 'editor' })), undefined);
  assert.equal(requestOrigin(make({ host: 'localhost:3000', 'acde-scheme': 'cryptpad' })), undefined);
  assert.equal(requestOrigin(make({ host: 'unrelated.test' })), undefined);
});
test('packaged CryptPad serves separate origins, installed editors, and a working Netflux socket', { timeout: 120000 }, async () => {
  const data = await mkdtemp(path.join(os.tmpdir(), 'cryptpad-test-'));
  let app;
  try {
    app = await preview({ data });
    const [main, safe] = app.origins;
    assert.notEqual(main, safe);
    for (const pathname of ['/register/', '/login/', '/drive/', '/pad/', '/sheet/', '/kanban/']) {
      const response = await fetch(main + pathname);
      assert.equal(response.status, 200, pathname);
      assert.match(await response.text(), /CryptPad|cryptpad/i);
    }
    const config = await (await fetch(main + '/api/config')).text();
    assert.ok(config.includes(safe), 'server must advertise the second origin');
    assert.ok(config.includes(main), 'server must advertise the main origin');
    for (const pathname of ['/pad/inner.html', '/sheet/inner.html', '/kanban/inner.html',
      '/common/onlyoffice/dist/v9/web-apps/apps/api/documents/api.js', '/common/onlyoffice/dist/x2t/x2t.wasm']) {
      const response = await fetch(safe + pathname, { method: 'HEAD' });
      assert.equal(response.status, 200, pathname);
    }
    const WebSocket = deps('ws');
    const socket = new WebSocket(main.replace('http:', 'ws:') + '/cryptpad_websocket', { origin: main });
    try {
      const [, [first]] = await Promise.all(['open', 'message'].map(event =>
        once(socket, event, { signal: AbortSignal.timeout(10000) })));
      const introduction = JSON.parse(first.toString());
      assert.ok(introduction.includes('IDENT'), 'expected a Netflux session handshake');
    } finally { socket.terminate(); }
    assert.equal((await readFile(new URL('../runtime/cryptpad/www/common/onlyoffice/dist/v9/.version', import.meta.url), 'utf8')).trim(), 'v9.2.0.119+5');
  } finally {
    if (app) await app.close();
    await rm(data, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
  }
});

test('two real Netflux clients exchange upstream-encrypted edits over the package worker', { timeout: 60000 }, async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const assets = path.join(root, 'runtime');
  const data = await mkdtemp(path.join(os.tmpdir(), 'cryptpad-relay-'));
  const exe = path.join(root, 'workers', process.platform === 'win32' ? 'windows-x64/node.exe' : 'linux-x64/node');
  const worker = spawn(exe, [path.join(root, 'adapter/worker.mjs'), assets, data, 'http://acde.local', 'http://localhost:3181'],
    { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const end = once(worker, 'close');
  const pending = new Map(), clients = [];
  let sequence = 0;
  const ready = Promise.withResolvers();
  createInterface({ input: worker.stdout }).on('line', line => {
    const message = JSON.parse(line);
    if (message.op === 'ready') return ready.resolve();
    pending.get(message.id)?.resolve(message.reply);
    pending.delete(message.id);
  });
  end.then(() => {
    ready.reject(Error('worker exited during startup'));
    for (const request of pending.values()) request.reject(Error('worker exited'));
  });
  function call(headers, body) {
    const id = ++sequence;
    const reply = Promise.withResolvers();
    pending.set(id, reply);
    worker.stdin.write(JSON.stringify({ id, op: 'netflux', headers, body }) + '\n');
    return reply.promise;
  }
  const headers = { host: 'acde.local', origin: 'http://acde.local', 'x-cryptpad-transport': '1' };
  const netflux = deps('netflux-websocket');
  try {
    await stage('private service startup', ready.promise, 20000);
    for (const denied of [{ origin: 'null' }, { host: 'localhost:3181' }, { 'x-cryptpad-transport': '' }]) {
      assert.equal((await stage('reject untrusted sender', call({ ...headers, ...denied }, { action: 'open' }))).status, 403);
    }
    assert.equal((await call(headers, { action: 'receive', ack: 0 })).status, 401);
    const factory = url => openCryptPadSocket(url, async (resource, init) => {
      assert.equal(resource, '/api/dopame/netflux');
      const { status, ...payload } = await call({ ...headers, ...init.headers }, JSON.parse(init.body));
      return Response.json(payload, { status });
    });
    for (let n = 0; n < 2; n++) clients.push(await stage('Netflux identification ' + n,
      netflux.connect('ws://acde.local/cryptpad_websocket', factory)));
    const channel = randomBytes(16).toString('hex');
    const [a, b] = await stage('two channel memberships', Promise.all(clients.map(client => client.join(channel))));
    const crypto = deps('chainpad-crypto');
    const keys = crypto.createEditCryptor2();
    const editor = crypto.createEncryptor(keys);
    const reader = crypto.createEncryptor({ cryptKey: keys.cryptKey });
    for (const [from, to, edit] of [[a, b, 'sample from A'], [b, a, 'sample from B']]) {
      const received = new Promise(resolve => to.on('message', resolve));
      const encrypted = editor.encrypt(edit);
      assert.ok(!encrypted.includes(edit));
      await stage('signed broadcast acknowledgement', from.bcast(encrypted));
      assert.equal(reader.decrypt(await stage('peer receives signed edit', received), keys.validateKey), edit);
    }
  } finally {
    clients.forEach(client => client.disconnect());
    worker.stdin.end();
    try { await stage('worker shutdown', end, 5000); }
    catch { worker.kill('SIGKILL'); await end; }
    await rm(data, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
  }
});
