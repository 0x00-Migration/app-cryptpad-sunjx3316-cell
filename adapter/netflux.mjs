// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import path from 'node:path';

const maxFrame = 8 * 1024 * 1024;
const maxQueue = maxFrame * 4;
const maxSessions = 64;

export function createTransport({ assets, endpoint, mainOrigin }) {
  const WebSocket = createRequire(path.join(assets, 'cryptpad/package.json'))('ws');
  const sessions = new Map();
  function discard(token) {
    const session = sessions.get(token);
    if (!session) return;
    sessions.delete(token);
    session.socket.terminate();
    session.notify?.();
  }

  const reap = setInterval(() => {
    for (const [token, session] of sessions) {
      if (Date.now() - session.active > 90000) discard(token);
    }
  }, 30000);
  reap.unref();

  async function dispatch(headers, data) {
    // The custom header forces cross-origin browser callers through CORS. This route
    // sends no Access-Control-Allow-Origin header and only accepts the main host.
    if (headers.host !== new URL(mainOrigin).host || headers['x-cryptpad-transport'] !== '1' ||
        (headers.origin && headers.origin !== mainOrigin)) return { status: 403 };
    if (!data || typeof data !== 'object') return { status: 400 };
    if (data.action === 'open') {
      if (sessions.size >= maxSessions) return { status: 429 };
      const token = randomBytes(32).toString('base64url');
      const socket = new WebSocket(mainOrigin.replace(/^http/, 'ws') + '/cryptpad_websocket', {
        createConnection: () => connect(endpoint), origin: mainOrigin, maxPayload: maxFrame,
      });
      const session = { socket, active: Date.now(), queue: [], bytes: 0, sent: 0, received: 0 };
      sessions.set(token, session);
      socket.on('error', () => discard(token));
      socket.on('close', () => discard(token));
      socket.on('message', (bytes, binary) => {
        if (binary || session.bytes + bytes.length > maxQueue) return discard(token);
        session.queue.push({ sequence: ++session.received, text: bytes.toString(), size: bytes.length });
        session.bytes += bytes.length;
        session.notify?.();
      });
      const opened = await new Promise(resolve => {
        const timer = setTimeout(() => discard(token), 10000);
        const finish = value => { clearTimeout(timer); resolve(value); };
        socket.once('open', () => finish(true));
        socket.once('close', () => finish(false));
      });
      return opened ? { status: 200, token } : { status: 503 };
    }
    const token = (headers.authorization || '').replace(/^Bearer /, '');
    const session = sessions.get(token);
    if (!session) return { status: 401 };
    session.active = Date.now();
    if (data.action === 'close') { discard(token); return { status: 200 }; }
    if (data.action === 'send') {
      if (!Number.isSafeInteger(data.sequence) || data.sequence < 1 ||
          typeof data.text !== 'string' || Buffer.byteLength(data.text) > maxFrame) return { status: 400 };
      if (data.sequence === session.sent + 1) {
        session.socket.send(data.text);
        session.sent = data.sequence;
      } else if (data.sequence !== session.sent) return { status: 409 };
      return { status: 200 };
    }
    if (data.action !== 'receive' || !Number.isSafeInteger(data.ack) ||
        data.ack < 0 || data.ack > session.received) return { status: 400 };
    if (session.notify) return { status: 409 };
    while (session.queue.length && session.queue[0].sequence <= data.ack) {
      session.bytes -= session.queue.shift().size;
    }
    if (!session.queue.length) {
      await new Promise(resolve => {
        const timer = setTimeout(done, 12000);
        function done() { clearTimeout(timer); session.notify = undefined; resolve(); }
        session.notify = done;
      });
    }
    if (!sessions.has(token)) return { status: 410 };
    // Bound each IPC reply; the next poll acknowledges exactly the returned frames.
    const frames = [];
    let size = 0;
    for (const frame of session.queue) {
      frames.push([frame.sequence, frame.text]);
      size += frame.size;
      if (size >= 256 * 1024 || frames.length >= 64) break;
    }
    return { status: 200, frames };
  }

  return { dispatch, close() {
    clearInterval(reap);
    for (const token of sessions.keys()) discard(token);
  } };
}
