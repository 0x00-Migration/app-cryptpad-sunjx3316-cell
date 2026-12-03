import host from 'acde:window';

const expected = 'cryptpad://editor';
try {
  host.serveScheme('cryptpad', {standard: true});
  console.log('SCHEME_SERVE registered');
  const frame = document.createElement('iframe');
  frame.title = 'System-isolated editor';
  let received = false;
  window.addEventListener('message', (event) => {
    if (event.data?.kind !== 'origin-control') return;
    console.log('SCHEME_MESSAGE ' + JSON.stringify({origin: event.origin, payload: event.data, sameFrame: event.source === frame.contentWindow}));
    if (event.source !== frame.contentWindow || event.origin !== expected) return;
    received = true;
    let parentReadsChild;
    try { parentReadsChild = !!frame.contentWindow.document.body; } catch { parentReadsChild = false; }
    console.log('SCHEME_ISOLATION ' + JSON.stringify({origin: event.origin, childReadsParent: event.data.canReadParent, parentReadsChild}));
  });
  frame.src = expected + '/api/frame';
  document.body.appendChild(frame);
  setTimeout(() => { if (!received) console.log('SCHEME_IFRAME no verified editor reply in 8s'); }, 8000);
  fetch(expected + '/api/source').then(async response => console.log('SCHEME_FETCH ' + response.status + ' ' + await response.text())).catch(err => console.log('SCHEME_FETCH ' + String(err)));
} catch (err) {
  console.log('SCHEME_SERVE ' + String(err));
}