// SPDX-License-Identifier: AGPL-3.0-or-later
// The pinned upstream Netflux factory calls this in both its AMD and worker builds.
export function openCryptPadSocket(url, request = globalThis.fetch.bind(globalThis)) {
  if (url !== 'ws://acde.local/cryptpad_websocket') return new globalThis.WebSocket(url);
  let token, received = 0, sent = 0;
  let outgoing = Promise.resolve();
  async function call(body) {
    const headers = { 'content-type': 'application/json', 'x-cryptpad-transport': '1' };
    if (token) headers.authorization = 'Bearer ' + token;
    const response = await request('/api/dopame/netflux', {
      method: 'POST', headers, body: JSON.stringify(body), cache: 'no-store', redirect: 'error',
    });
    if (!response.ok) throw Error('CryptPad transport unavailable');
    return response.json();
  }
  function close() {
    if (socket.readyState === 3) return;
    socket.readyState = 3;
    if (token) call({ action: 'close' }).catch(() => {});
    socket.onclose?.({ reason: 'closed' });
  }
  const socket = {
    readyState: 0, onmessage: null, onclose: null, onopen: null, close,
    send(text) {
      if (socket.readyState !== 1) throw Error('CryptPad transport is closed');
      const sequence = ++sent;
      outgoing = outgoing.then(() => {
        if (socket.readyState === 1) return call({ action: 'send', sequence, text });
      }).catch(close);
    },
  };
  (async () => {
    token = (await call({ action: 'open' })).token;
    if (socket.readyState === 3) { await call({ action: 'close' }); return; }
    socket.readyState = 1;
    socket.onopen?.();
    while (socket.readyState === 1) {
      const { frames } = await call({ action: 'receive', ack: received });
      if (socket.readyState !== 1) break;
      for (const [sequence, text] of frames) {
        if (sequence !== received + 1) throw Error('CryptPad transport frame out of order');
        received = sequence;
        socket.onmessage?.({ data: text });
      }
    }
  })().catch(close);
  return socket;
}
