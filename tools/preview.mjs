// Local integration runner for the packaged service, with ordinary browser origins.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startInstance } from '../adapter/instance.mjs';
import { proxyPage, proxyUpgrade } from '../adapter/http.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function preview({ data, port = 0, sandboxPort = 0, assets = path.join(root, 'runtime') }) {
  const servers = [];
  let instance;
  try {
    for (const number of [port, sandboxPort]) {
      const server = createServer((req, res) => {
        if (!instance) { res.writeHead(503); res.end(); return; }
        proxyPage(instance.http, req, res);
      });
      servers.push(server);
      server.listen(number, '127.0.0.1');
      await once(server, 'listening');
    }
    const origins = servers.map(s => 'http://localhost:' + s.address().port);
    instance = await startInstance({
      assets, config: path.join(root, 'adapter/config.cjs'), data,
      mainOrigin: origins[0], sandboxOrigin: origins[1],
    });
    for (const server of servers) server.on('upgrade', (req, socket, head) => proxyUpgrade(instance.ws, origins, req, socket, head));
    return { origins, close: async () => {
      servers.forEach(s => { s.closeAllConnections(); s.close(); });
      await instance.stop();
    } };
  } catch (error) {
    servers.forEach(s => s.close());
    if (instance) await instance.stop();
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await preview({ data: path.resolve(process.env.CRYPTPAD_DATA || '.test-data'),
    port: Number(process.env.PORT || 34190), sandboxPort: Number(process.env.SAFE_PORT || 34191) });
  console.log('CryptPad preview', ...app.origins);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await app.close(); process.exit(0); });
}
