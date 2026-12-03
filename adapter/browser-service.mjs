// SPDX-License-Identifier: AGPL-3.0-or-later
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { proxyPage, proxyUpgrade } from './http.mjs';
import { startInstance } from './instance.mjs';

export async function startBrowserService({ assets, data, config }) {
  await mkdir(data, { mode: 0o700, recursive: true });
  const record = path.join(data, 'browser-origins.json');
  let ports;
  try {
    ports = JSON.parse(await readFile(record, 'utf8'));
    if (!Array.isArray(ports) || ports.length !== 2 || ports[0] === ports[1] ||
        ports.some(port => !Number.isInteger(port) || port < 1024 || port > 65535)) throw Error('Invalid saved origins');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let instance;
  const listeners = [];
  async function listen(server, port) {
    listeners.push(server);
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    return server.address().port;
  }
  async function close() {
    await Promise.all(listeners.map(s => new Promise(resolve => {
      s.closeAllConnections();
      s.close(resolve);
    })));
    if (instance) await instance.stop();
  }
  try {
    const origins = [];
    for (let i = 0; i < 2; i++) {
      const server = createServer((req, res) => {
        if (!instance || req.headers.host !== new URL(origins[i]).host) { res.writeHead(403).end(); return; }
        proxyPage(instance.http, req, res);
      });
      const port = await listen(server, ports?.[i] ?? 0);
      origins.push('http://localhost:' + port);
      server.on('upgrade', (req, socket, head) => {
        if (!instance || req.headers.host !== new URL(origins[i]).host) return socket.destroy();
        proxyUpgrade(instance.ws, origins, req, socket, head);
      });
    }
    if (!ports) await writeFile(record, JSON.stringify(origins.map(origin => Number(new URL(origin).port))),
      { flag: 'wx', mode: 0o600 });
    instance = await startInstance({ assets, config, data, mainOrigin: origins[0], sandboxOrigin: origins[1] });
    // Chromium bypasses this rejecting proxy only for the application's two exact authorities.
    const deny = createServer((_req, res) => res.writeHead(403).end());
    deny.on('connect', (_req, socket) => socket.destroy());
    deny.on('upgrade', (_req, socket) => socket.destroy());
    const proxyPort = await listen(deny, 0);
    return { origins, proxyPort, close };
  } catch (error) {
    await close();
    throw error;
  }
}
