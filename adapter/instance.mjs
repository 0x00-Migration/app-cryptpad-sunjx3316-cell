// SPDX-License-Identifier: AGPL-3.0-or-later
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

function canConnect(endpoint) {
  return new Promise(resolve => {
    const client = connect(endpoint);
    client.once('connect', () => { client.destroy(); resolve(true); });
    client.once('error', () => resolve(false));
  });
}

export async function startInstance({ assets, config, data, mainOrigin, sandboxOrigin }) {
  if (new URL(mainOrigin).origin === new URL(sandboxOrigin).origin) {
    throw Error('The edit sandbox must have its own origin');
  }
  const windows = process.platform === 'win32';
  const executable = fileURLToPath(new URL(windows ? '../workers/windows-x64/node.exe' : '../workers/linux-x64/node', import.meta.url));
  const service = path.join(assets, 'cryptpad');
  await access(executable);
  await access(path.join(service, 'server.js'));
  await mkdir(data, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'cp-'));
  const prefix = process.platform === 'win32' ? '\\\\.\\pipe\\' + path.basename(temporary) + '-' : temporary + path.sep;
  const http = prefix + 'http', ws = prefix + 'ws';
  if (process.platform !== 'win32') await chmod(temporary, 0o700);
  const env = { ...process.env, CRYPTPAD_CONFIG: config, CRYPTPAD_DATA: data, CRYPTPAD_HTTP_PIPE: http,
    CRYPTPAD_WS_PIPE: ws, CRYPTPAD_MAIN_ORIGIN: mainOrigin, CRYPTPAD_SANDBOX_ORIGIN: sandboxOrigin };
  // This worker owns its private endpoints; the acdev listener preload belongs to the outer backend.
  delete env.NODE_OPTIONS;
  const child = spawn(executable, ['server.js'], {
    cwd: service, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    detached: false,
  });
  // Do not log upstream onboarding tokens, document URLs, or key material from this per-user instance.
  const failures = [];
  child.stderr.on('data', bytes => {
    const line = bytes.toString().match(/Cannot find module '[^'\r\n]+'|\b(?:E[A-Z]{3,}|MODULE_NOT_FOUND|TypeError|SyntaxError|RangeError)\b/);
    if (line && failures.length < 5) failures.push(line[0]);
  });
  const exited = once(child, 'close');
  const signal = new AbortController();
  const stopped = exited.finally(() => signal.abort());
  const stop = async () => {
    if (!signal.signal.aborted) child.kill();
    await stopped;
    await rm(temporary, { recursive: true, force: true });
  };
  try {
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline && !signal.signal.aborted) {
      if ((await canConnect(http)) && (await canConnect(ws))) return { http, ws, stopped, stop };
      await delay(120);
    }
    throw Error('CryptPad did not start its private services' + (failures.length ? ': ' + failures.join(', ') : ''));
  } catch (error) {
    await stop();
    throw error;
  }
}
