(function () {
  const report = (name, value) => console.log('EDITOR_API ' + name + ' ' + JSON.stringify(value));
  const inspect = async (name, method) => {
    try { report(name, await method()); }
    catch (error) { report(name, { error: String(error) }); }
  };
  inspect('nacl-secretbox', () => {
    const key = nacl.randomBytes(nacl.secretbox.keyLength);
    const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
    const payload = new TextEncoder().encode('协作文档 ' + String.fromCodePoint(0x1F4DD));
    const encrypted = nacl.secretbox(payload, nonce, key);
    const clean = nacl.secretbox.open(encrypted, nonce, key);
    encrypted[0] ^= 1;
    return { roundtrip: !!clean && clean.every((byte, i) => byte === payload[i]) && clean.length === payload.length,
      tamperRejected: nacl.secretbox.open(encrypted, nonce, key) === null };
  });
  inspect('amd-jquery', () => new Promise((resolve, reject) => {
    if (typeof requirejs !== 'function') throw new Error('RequireJS missing');
    requirejs.config({paths: {jquery: 'vendor/jquery'}});
    requirejs(['jquery'], ($) => resolve({ version: $.fn.jquery, element: $('<p>').text('editor').text() }), reject);
    setTimeout(() => reject(new Error('AMD load exceeded 8000ms')), 8000);
  }));
  inspect('webcrypto-sha256', async () =>
    (await crypto.subtle.digest('SHA-256', new Uint8Array([1, 2, 3]))).byteLength);
  inspect('wasm', async () => Boolean((await WebAssembly.instantiate(Uint8Array.of(0,97,115,109,1,0,0,0))).instance));
  inspect('dedicated-worker', () => new Promise((resolve, reject) => {
    const worker = new Worker('dedicated-worker.js');
    const stop = setTimeout(() => {worker.terminate(); reject(new Error('no response within 6s'));}, 6000);
    worker.onmessage = (event) => {clearTimeout(stop); worker.terminate(); resolve(event.data);};
    worker.onerror = () => {clearTimeout(stop); worker.terminate(); reject(new Error('worker error'));};
    worker.postMessage('two windows');
  }));
  for (const origin of ['http://acde.local', 'http://localhost:3181']) {
    const frame = document.createElement('iframe');
    frame.title = 'Origin control ' + origin;
    frame.src = origin + '/api/frame';
    window.addEventListener('message', (event) => {
      if (event.source !== frame.contentWindow || event.data?.kind !== 'origin-control') return;
      report('frame-security', {requested: origin, delivered: event.origin, child: event.data});
    });
    document.body.appendChild(frame);
    inspect('fetch ' + origin, async () => {
      const result = await fetch(origin + '/api/source');
      return {status: result.status, route: await result.text()};
    });
  }
})();