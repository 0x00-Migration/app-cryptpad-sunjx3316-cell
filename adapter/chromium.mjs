// SPDX-License-Identifier: AGPL-3.0-or-later
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, stat } from 'node:fs/promises';

// Chromium's debugging channel is an inherited child-process pipe. No debugging
// TCP listener exists and the caller never receives the protocol connection.
export async function localLaunch({ executable, profile, origins, proxyPort }, embedded) {
  await mkdir(profile, { recursive: true, mode: 0o700 });
  const hosts = origins.map(origin => new URL(origin).host);
  const env = {};
  // Some Linux distributions restrict unprivileged user namespaces and supply
  // a separately installed, root-owned Chromium sandbox helper instead.
  if (process.platform === 'linux' && !env.CHROME_DEVEL_SANDBOX) {
    for (const candidate of ['/usr/lib/chromium/chrome-sandbox', '/opt/google/chrome/chrome-sandbox']) {
      const file = await stat(candidate).catch(() => undefined);
      if (file?.isFile() && file.uid === 0 && (file.mode & 0o4000) && !(file.mode & 0o022)) {
        env.CHROME_DEVEL_SANDBOX = candidate;
        break;
      }
    }
  }
  return { argv: [executable, ...(embedded ? ['--ozone-platform=wayland', '--new-window'] : ['--headless=new', '--remote-debugging-pipe']),
    '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
    ...(process.platform === 'win32' ? ['--disable-gpu'] : []),
    '--disable-breakpad', '--lang=zh-CN', '--proxy-server=http://127.0.0.1:' + proxyPort,
    '--proxy-bypass-list=<-loopback>;' + hosts.join(';'), '--user-data-dir=' + profile,
    embedded ? '--app=' + origins[0] + '/' : 'about:blank'], env };
}
export async function startChromium(options) {
  const { origins } = options;
  const { argv, env } = await localLaunch(options, false);
  const child = spawn(argv[0], argv.slice(1), { env: { ...process.env, ...env }, windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  child.stderr.on('data', bytes => {
    // No URLs, user-profile paths, document fragments, or page contents in logs.
    if (/No usable sandbox|Failed to move to new namespace|SUID sandbox helper/.test(bytes.toString())) {
      console.error('CP_BROWSER_SANDBOX_UNAVAILABLE');
    }
  });
  const stopped = once(child, 'close');
  const pending = new Map(), failures = new Map(), traffic = new Map();
  const diagnostic = new Set();
  let sequence = 0, parts = [];
  const writer = child.stdio[3];
  const reader = child.stdio[4];
  writer.on('error', () => {});
  reader.on('data', chunk => {
    let start = 0;
    for (let end; (end = chunk.indexOf(0, start)) !== -1; start = end + 1) {
      parts.push(chunk.subarray(start, end));
      const message = JSON.parse(Buffer.concat(parts).toString('utf8'));
      parts = [];
      if (message.method?.startsWith('Network.') && message.sessionId) {
        const activity = traffic.get(message.sessionId);
        if (activity && message.method === 'Network.requestWillBeSent') {
          activity.pending.add(message.params.requestId); activity.last = Date.now();
        }
        if (activity && ['Network.loadingFinished', 'Network.loadingFailed'].includes(message.method)) {
          activity.pending.delete(message.params.requestId); activity.last = Date.now();
        }
      }
      if (message.method === 'Network.responseReceived' && message.params.response.status >= 400) {
        const asset = new URL(message.params.response.url).pathname.split('/').pop();
        if (/^[A-Za-z0-9_.-]+\.(js|css|less)$/.test(asset)) failures.set(asset, message.params.response.status);
      }
      if (message.method === 'Runtime.exceptionThrown' || (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error')) {
        const detail = message.params.exceptionDetails || message.params;
        const frame = detail.stackTrace?.callFrames?.[0];
        const name = frame?.url?.split('?')[0].split('/').pop() || 'script';
        if (/^[A-Za-z0-9_.-]+$/.test(name)) diagnostic.add(name + ' line ' + (1 + (frame?.lineNumber ?? 0)));
      }
      if (message.method === 'Network.loadingFinished') {
        const activity = traffic.get(message.sessionId);
        if (activity?.important.get(message.params.requestId)) {
          diagnostic.add('loaded ' + activity.important.get(message.params.requestId));
          activity.important.delete(message.params.requestId);
        }
      } else if (message.method === 'Network.requestWillBeSent') {
        const route = new URL(message.params.request.url).pathname;
        if (['/register/main.js', '/customize/template.js', '/common/cryptpad-common.js'].includes(route)) {
          traffic.get(message.sessionId)?.important.set(message.params.requestId, route);
        }
      }
      const reply = pending.get(message.id);
      if (!reply) continue;
      pending.delete(message.id);
      clearTimeout(reply.timer);
      if (message.error) reply.reject(Error('Browser rejected ' + reply.method));
      else reply.resolve(message.result);
    }
    if (start < chunk.length) parts.push(chunk.subarray(start));
  });
  stopped.then(() => {
    for (const reply of pending.values()) {
      clearTimeout(reply.timer);
      reply.reject(Error('Local browser closed'));
    }
    pending.clear();
  }).catch(() => {});
  function command(method, params = {}, sessionId) {
    if (child.exitCode !== null || child.signalCode || writer.destroyed) return Promise.reject(Error('Local browser unavailable'));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(Error('Browser timed out: ' + method)); }, 10000);
      pending.set(id, { resolve, reject, timer, method });
      writer.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }
  async function stop() {
    try { await command('Browser.close'); } catch { child.kill(); }
    await stopped;
  }
  try {
    const version = (await command('Browser.getVersion')).product;
    const resumes = new Map();
    return { version, stop, async window({ width, height, page = 'home', ticket }) {
      if (![width, height].every(value => Number.isInteger(value) && value >= 200 && value <= 4096)) throw Error('Invalid viewport');
      const routes = new Map([['home', '/'], ['register', '/register/'], ['login', '/login/'], ['drive', '/drive/']]);
      let initial = origins[0] + routes.get(page);
      let existing;
      if (ticket) {
        const saved = resumes.get(ticket);
        resumes.delete(ticket);
        if (!saved || saved.expires < Date.now()) throw Error('Expired window request');
        initial = saved.url;
        existing = saved.targetId;
      } else if (!routes.has(page)) throw Error('Unknown initial page');
      const targetId = existing || (await command('Target.createTarget', { url: 'about:blank' })).targetId;
      const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
      const activity = { last: Date.now(), pending: new Set(), important: new Map() };
      traffic.set(sessionId, activity);
      const send = (method, params) => command(method, params, sessionId);
      await send('Network.enable');
      await send('Runtime.enable');
      await send('Page.bringToFront');
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      if (!existing) await send('Page.navigate', { url: initial });
      let controls = new Map();
      const handedOff = new Set();
      return {
        failedAssets() { return Array.from(failures); },
        diagnostics() { return Array.from(diagnostic); },
        settled() { return !activity.pending.size && Date.now() - activity.last > 600; },
        async popup() {
          const { targetInfos } = await command('Target.getTargets');
          const childPage = targetInfos.find(t => t.type === 'page' && t.openerId === targetId &&
            !handedOff.has(t.targetId) && t.url.startsWith(origins[0] + '/'));
          if (!childPage) return;
          handedOff.add(childPage.targetId);
          const ticket = crypto.randomUUID();
          resumes.set(ticket, { targetId: childPage.targetId, expires: Date.now() + 30000 });
          return ticket;
        },
        async resize(w, h) {
          if (![w, h].every(value => Number.isInteger(value) && value >= 200 && value <= 4096)) throw Error('Invalid viewport');
          await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
          width = w; height = h;
        },
        async duplicate() {
          const history = await send('Page.getNavigationHistory');
          const url = new URL(history.entries[history.currentIndex].url);
          if (url.origin !== origins[0] || !/^\/(drive|pad|sheet|kanban)\/$/.test(url.pathname)) throw Error('Open a document or drive first');
          for (const [id, item] of resumes) if (item.expires < Date.now()) resumes.delete(id);
          if (resumes.size >= 32) throw Error('Too many pending windows');
          const id = crypto.randomUUID();
          resumes.set(id, { url: url.href, expires: Date.now() + 30000 });
          return id;
        },
        async pages() {
          const { frameTree } = await send('Page.getFrameTree');
          const visible = [];
          function visit(frame) {
            const url = new URL(frame.frame.url);
            if (origins.includes(url.origin) && /^\/(drive|register|login|pad|sheet|kanban)\/(inner\.html)?$/.test(url.pathname)) {
              visible.push({ origin: origins.indexOf(url.origin) === 0 ? 'account' : 'editor', path: url.pathname });
            }
            for (const nested of frame.childFrames || []) visit(nested);
          }
          visit(frameTree);
          return visible;
        },
        async controls() {
          const { frameTree } = await send('Page.getFrameTree');
          const nodes = [];
          async function read(frame) {
            const tree = await send('Accessibility.getFullAXTree', { frameId: frame.frame.id });
            nodes.push(...tree.nodes);
            for (const childFrame of frame.childFrames || []) await read(childFrame);
          }
          await read(frameTree);
          const available = nodes.filter(n => !n.ignored && n.backendDOMNodeId &&
            ['button', 'link', 'textbox', 'checkbox', 'radio', 'combobox'].includes(n.role?.value));
          controls = new Map(available.map(n => [n.nodeId, { node: n.backendDOMNodeId, role: n.role.value }]));
          return Promise.all(available.map(async n => {
            const { node } = await send('DOM.describeNode', { backendNodeId: n.backendDOMNodeId });
            const attributes = new Map();
            for (let i = 0; i < node.attributes?.length; i += 2) attributes.set(node.attributes[i], node.attributes[i + 1]);
            return { id: n.nodeId, role: n.role.value,
              name: n.name?.value || attributes.get('aria-label') || attributes.get('placeholder') || '',
              tag: node.localName || '', controlId: attributes.get('id') || '' };
          }));
        },
        async focus(id) {
          const backendNodeId = controls.get(id)?.node;
          if (!backendNodeId) throw Error('Unknown control');
          await send('DOM.focus', { backendNodeId });
        },
        async activate(id) {
          const control = controls.get(id);
          const backendNodeId = control?.node;
          if (!backendNodeId) throw Error('Unknown control');
          if (['button', 'link'].includes(control.role)) {
            await send('DOM.focus', { backendNodeId });
            await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            return;
          }
          await send('DOM.scrollIntoViewIfNeeded', { backendNodeId });
          const { model } = await send('DOM.getBoxModel', { backendNodeId });
          const x = (model.border[0] + model.border[4]) / 2, y = (model.border[1] + model.border[5]) / 2;
          if (x < 0 || x >= width || y < 0 || y >= height) throw Error('Control outside viewport');
          for (const type of ['mousePressed', 'mouseReleased']) {
            await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
          }
        },
        async image() {
          const result = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
          return Buffer.from(result.data, 'base64');
        },
        async text(text) {
          if (typeof text !== 'string' || text.length > 16384) throw Error('Invalid text');
          await send('Input.insertText', { text });
        },
        async pointer({ type, x, y, button = 'left', buttons = 0, clickCount = 1 }) {
          if (!['mouseMoved', 'mousePressed', 'mouseReleased'].includes(type) ||
              !['left', 'right', 'middle', 'none'].includes(button) ||
              ![x, y].every(Number.isFinite) || x < 0 || x >= width || y < 0 || y >= height ||
              ![0, 1, 2, 4].includes(buttons) || ![0, 1, 2].includes(clickCount)) throw Error('Invalid pointer');
          await send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount });
        },
        async wheel({ x, y, deltaX, deltaY }) {
          if (![x, y, deltaX, deltaY].every(Number.isFinite) || x < 0 || x >= width || y < 0 || y >= height ||
              Math.abs(deltaX) > 5000 || Math.abs(deltaY) > 5000) throw Error('Invalid wheel');
          await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY });
        },
        async key({ type, key, code, modifiers = 0 }) {
          if (!['keyUp', 'rawKeyDown'].includes(type) || typeof key !== 'string' || key.length > 32 ||
              typeof code !== 'string' || !/^[A-Za-z0-9]{1,30}$/.test(code) ||
              !Number.isInteger(modifiers) || modifiers < 0 || modifiers > 15) throw Error('Invalid key');
          await send('Input.dispatchKeyEvent', { type, key, code, modifiers });
        },
        async close() { traffic.delete(sessionId); await command('Target.closeTarget', { targetId }); },
      };
    } };
  } catch (error) { child.kill(); await stopped.catch(() => {}); throw error; }
}
