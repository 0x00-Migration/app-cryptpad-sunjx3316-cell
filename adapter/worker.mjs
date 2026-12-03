// SPDX-License-Identifier: AGPL-3.0-or-later
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startInstance } from './instance.mjs';
import { upstreamRequest } from './http.mjs';
import { createTransport } from './netflux.mjs';
import { installRuntime } from './install.mjs';

// acde spawns this executable as a package worker. Its stdout is exclusively IPC.
const [source, data, mainOrigin, sandboxOrigin, mode] = process.argv.slice(2);
const assets = mode === 'archive' ? await installRuntime(source, data) : source;
const config = fileURLToPath(new URL('config.cjs', import.meta.url));
const service = await startInstance({ assets, data: path.resolve(data), config, mainOrigin, sandboxOrigin });
const transport = createTransport({ assets, endpoint: service.ws, mainOrigin });
const requests = new Map();
function send(message) { return process.stdout.write(JSON.stringify(message) + '\n'); }
const input = createInterface({ input: process.stdin, terminal: false });
input.on('line', line => {
  let message;
  try {
    message = JSON.parse(line);
    const { id, op } = message;
    if (op === 'netflux') {
      transport.dispatch(message.headers, message.body).then(
        reply => send({ op: 'netflux', id, reply }),
        () => send({ op: 'error', id }),
      );
    } else if (op === 'request') {
      const request = upstreamRequest(service.http, message.method, message.path, message.headers, response => {
        send({ op: 'headers', id, status: response.statusCode, headers: response.headers });
        response.on('data', chunk => {
          if (!send({ op: 'body', id, bytes: chunk.toString('base64') })) {
            response.pause();
            process.stdout.once('drain', () => response.resume());
          }
        });
        response.on('end', () => { requests.delete(id); send({ op: 'end', id }); });
        response.on('error', () => { requests.delete(id); send({ op: 'error', id }); });
      });
      requests.set(id, request);
      request.on('error', () => { requests.delete(id); send({ op: 'error', id }); });
    } else if (op === 'body') requests.get(id)?.write(Buffer.from(message.bytes, 'base64'));
    else if (op === 'end') requests.get(id)?.end();
    else if (op === 'cancel') requests.get(id)?.destroy();
  } catch {
    if (message?.id !== undefined) send({ op: 'error', id: message.id });
  }
});
let closing = false;
const close = async () => {
  if (closing) return;
  closing = true;
  transport.close();
  input.close();
  for (const req of requests.values()) req.destroy();
  await service.stop();
  process.exit(0);
};
input.once('close', close);
process.once('SIGTERM', close);
service.stopped.then(() => { if (!closing) process.exit(1); });
send({ op: 'ready' });
