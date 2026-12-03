import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const backend = path.resolve(process.argv[2] || '.acde', 'backend');
const { installRuntime } = await import(pathToFileURL(path.join(backend, 'adapter/install.mjs')));
const { startInstance } = await import(pathToFileURL(path.join(backend, 'adapter/instance.mjs')));
const { upstreamRequest } = await import(pathToFileURL(path.join(backend, 'adapter/http.mjs')));
const data = await mkdtemp(path.join(os.tmpdir(), 'cryptpad-installed-test-'));
try {
  let previous;
  for (let launch = 1; launch <= 2; launch++) {
    const assets = await installRuntime(path.join(backend, 'payload'), data);
    if (previous) assert.equal(assets, previous);
    previous = assets;
    const require = createRequire(path.join(assets, 'cryptpad/package.json'));
    assert.equal(typeof require('ws'), 'function');
    const instance = await startInstance({ data, assets, config: path.join(backend, 'adapter/config.cjs'),
      mainOrigin: 'http://acde.local', sandboxOrigin: 'cryptpad://editor' });
    try {
      const config = await new Promise((resolve, reject) => {
        const request = upstreamRequest(instance.http, 'GET', '/api/config', { host: 'acde.local' }, response => {
          let content = '';
          response.setEncoding('utf8');
          response.on('data', chunk => { content += chunk; });
          response.on('end', () => resolve(content));
          response.on('error', reject);
        });
        request.on('error', reject);
        request.end();
      });
      assert.ok(config.includes('cryptpad://editor'));
      console.log('Verified packaged service launch', launch);
    } finally { await instance.stop(); }
  }
} finally { await rm(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
