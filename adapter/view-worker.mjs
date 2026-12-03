// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBrowserService } from './browser-service.mjs';
import { localLaunch, startChromium } from './chromium.mjs';
import { installRuntime } from './install.mjs';

const [payload, data] = process.argv.slice(2);
const assets = await installRuntime(payload, data);
const root = path.dirname(payload);
const config = fileURLToPath(new URL('config.cjs', import.meta.url));
const service = await startBrowserService({ assets, data, config });
const executable = process.platform === 'win32' ? 'windows-x64/chromium/chrome.exe' : 'linux-x64/chromium/chrome';
const options = { executable: path.join(root, 'workers', executable), profile: path.join(data, 'browser-profile'), ...service };
let browser;

const windows = new Map();
const input = createInterface({ input: process.stdin, terminal: false });
function send(message) { process.stdout.write(JSON.stringify(message) + '\n'); }
async function dispatch({ action, token, input }) {
  if (action === 'embed') {
    if (process.platform !== 'linux') throw Error('native embed needs Dopame OS');
    return localLaunch(options, true);
  }
  if (action === 'open') {
    if (windows.size >= 16) throw Error('window limit');
    if (!browser) browser = startChromium(options).catch(error => { browser = undefined; throw error; });
    const view = await (await browser).window({ width: input.width, height: input.height, page: input.page, ticket: input.ticket });
    const key = randomBytes(32).toString('base64url');
    windows.set(key, view);
    return { token: key };
  }
  const view = windows.get(token);
  if (!view) throw Error('closed');
  switch (action) {
    case 'frame': return { png: (await view.image()).toString('base64'), popup: await view.popup() };
    case 'controls': return { controls: await view.controls() };
    case 'duplicate': return { ticket: await view.duplicate() };
    case 'pointer': await view.pointer(input); break;
    case 'wheel': await view.wheel(input); break;
    case 'key': await view.key(input); break;
    case 'resize': await view.resize(input.width, input.height); break;
    case 'text': await view.text(input.text); break;
    case 'focus': await view.focus(input.id); break;
    case 'activate': await view.activate(input.id); break;
    case 'close': windows.delete(token); await view.close(); break;
    default: throw Error('invalid action');
  }
  return {};
}
input.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  dispatch(message).then(value => send({ id: message.id, value }), () => send({ id: message.id, error: true }));
});
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  if (browser) await (await browser).stop();
  await service.close();
}
input.once('close', close);
process.once('SIGTERM', close);
send({ ready: true });
