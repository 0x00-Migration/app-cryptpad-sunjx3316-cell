import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { preview } from '../tools/preview.mjs';

const deps = createRequire(new URL('../runtime/cryptpad/package.json', import.meta.url));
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
      await once(socket, 'open', { signal: AbortSignal.timeout(10000) });
      const [first] = await once(socket, 'message', { signal: AbortSignal.timeout(10000) });
      const introduction = JSON.parse(first.toString());
      assert.ok(introduction.includes('IDENT'), 'expected a Netflux session handshake');
    } finally { socket.terminate(); }
    assert.equal((await readFile(new URL('../runtime/cryptpad/www/common/onlyoffice/dist/v9/.version', import.meta.url), 'utf8')).trim(), 'v9.2.0.119+5');
  } finally {
    if (app) await app.close();
    await rm(data, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
  }
});
