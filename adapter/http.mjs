// SPDX-License-Identifier: AGPL-3.0-or-later
import { request } from 'node:http';

export function upstreamRequest(endpoint, method, resource, headers, onResponse) {
  if (!resource.startsWith('/') || resource.startsWith('//')) throw Error('Expected a local request path');
  return request({ socketPath: endpoint, method, path: resource, headers }, onResponse);
}

export function proxyPage(endpoint, req, res) {
  const upstream = upstreamRequest(endpoint, req.method, req.url, req.headers, reply => {
    res.writeHead(reply.statusCode, reply.headers);
    reply.pipe(res);
    res.once('close', () => reply.destroy());
  });
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(503);
    res.end();
  });
  req.on('aborted', () => upstream.destroy());
  req.pipe(upstream);
}

export function proxyUpgrade(endpoint, origins, incoming, downstream, head) {
  if (incoming.url.split('?')[0] !== '/cryptpad_websocket' || !origins.includes(incoming.headers.origin)) {
    return downstream.destroy();
  }
  const upstream = upstreamRequest(endpoint, 'GET', incoming.url, incoming.headers);
  upstream.on('upgrade', (reply, socket, buffered) => {
    const headers = reply.rawHeaders;
    let response = 'HTTP/1.1 101 Switching Protocols\r\n';
    for (let i = 0; i < headers.length; i += 2) response += headers[i] + ': ' + headers[i + 1] + '\r\n';
    downstream.write(response + '\r\n');
    if (buffered.length) downstream.write(buffered);
    if (head.length) socket.write(head);
    downstream.on('error', () => socket.destroy());
    socket.on('error', () => downstream.destroy());
    downstream.on('close', () => socket.destroy());
    socket.on('close', () => downstream.destroy());
    downstream.pipe(socket).pipe(downstream);
  });
  upstream.on('response', response => { response.resume(); downstream.destroy(); });
  upstream.on('error', () => downstream.destroy());
  upstream.end();
}
