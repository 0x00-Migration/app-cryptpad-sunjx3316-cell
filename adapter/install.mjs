// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function installRuntime(payload, data) {
  const raw = await readFile(path.join(payload, 'manifest.json'));
  const version = sha256(raw);
  if (version !== (await readFile(path.join(payload, 'manifest.sha256'), 'utf8')).trim()) throw Error('Invalid package manifest');
  const manifest = JSON.parse(raw);
  if (manifest.format !== 1 || !Array.isArray(manifest.files) || !manifest.files.length) throw Error('Unknown package manifest');
  const cache = path.join(data, 'installed');
  const installed = path.join(cache, version);
  const ready = async () => {
    try {
      if ((await readFile(path.join(installed, '.complete'), 'utf8')) !== version) return false;
      await Promise.all(['cryptpad/server.js', 'cryptpad/node_modules/ws/index.js', 'cryptpad/www/sheet/inner.html']
        .map(file => access(path.join(installed, file))));
      return true;
    } catch { return false; }
  };
  if (await ready()) return installed;
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(path.join(cache, '.install-'));
  try {
    const zip = createRequire(import.meta.url)(path.join(payload, 'jszip.cjs'));
    for (const [i, part] of manifest.files.entries()) {
      if (part.name !== 'files-' + String(i).padStart(3, '0') + '.zip') throw Error('Invalid package volume');
      const bytes = await readFile(path.join(payload, part.name));
      if (sha256(bytes) !== part.sha256) throw Error('Damaged package volume');
      const entries = Object.values((await zip.loadAsync(bytes)).files);
      const directories = new Map();
      async function unpack(entry) {
        const name = entry.unsafeOriginalName ?? entry.name;
        const segments = name.split('/');
        if (entry.dir || name.includes('\\') || segments.some(s => !s || s === '.' || s === '..' || s.includes(':'))) throw Error('Invalid archived path');
        const output = path.join(stage, ...segments);
        const directory = path.dirname(output);
        if (!directories.has(directory)) directories.set(directory, mkdir(directory, { recursive: true, mode: 0o700 }));
        await directories.get(directory);
        await pipeline(entry.nodeStream(), createWriteStream(output, { flags: 'wx', mode: 0o600 }));
      }
      for (let start = 0; start < entries.length; start += 8) {
        const results = await Promise.allSettled(entries.slice(start, start + 8).map(unpack));
        const failed = results.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
      }
    }
    await writeFile(path.join(stage, '.complete'), version, { flag: 'wx', mode: 0o600 });
    try { await rename(stage, installed); }
    catch (error) { if (!(await ready())) throw error; }
    if (!(await ready())) throw Error('Incomplete package extraction');
    return installed;
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
