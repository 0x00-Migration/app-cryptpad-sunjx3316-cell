import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { installRuntime } from '../adapter/install.mjs';

const deps = createRequire(new URL('../runtime/cryptpad/package.json', import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');
test('offline installation verifies each volume, preserves nested/hidden files, and publishes one complete version', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'cryptpad-volumes-'));
  try {
    const payload = path.join(folder, 'payload'), data = path.join(folder, 'data');
    await mkdir(payload);
    await copyFile(deps.resolve('jszip/dist/jszip.min.js'), path.join(payload, 'jszip.cjs'));
    const zip = new (deps('jszip'))();
    const names = ['cryptpad/server.js', 'cryptpad/node_modules/ws/index.js', 'cryptpad/www/sheet/inner.html',
      'cryptpad/node_modules/jszip/node_modules/readable-stream/index.js', 'cryptpad/www/common/onlyoffice/dist/v9/.version'];
    for (const name of names) zip.file(name, name, { createFolders: false });
    const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const filename = 'files-000.zip';
    const manifest = JSON.stringify({ format: 1, files: [{ name: filename, sha256: hash(bytes) }] });
    await writeFile(path.join(payload, 'manifest.json'), manifest);
    await writeFile(path.join(payload, 'manifest.sha256'), hash(manifest));
    await writeFile(path.join(payload, filename), 'damaged');
    await assert.rejects(installRuntime(payload, data), /Damaged package volume/);
    assert.deepEqual(await readdir(path.join(data, 'installed')), []);
    await writeFile(path.join(payload, filename), bytes);
    const [first, concurrent] = await Promise.all([installRuntime(payload, data), installRuntime(payload, data)]);
    assert.equal(first, concurrent);
    for (const name of names) assert.equal(await readFile(path.join(first, name), 'utf8'), name);
    assert.equal(await installRuntime(payload, data), first);
  } finally { await rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
});
