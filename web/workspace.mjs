import { open } from 'acde:open';
import { window as self } from 'acde:window';
import launch from 'acde:launch';

const $ = selector => document.querySelector(selector);
const screen = $('#screen'), keyboard = $('#keyboard'), main = $('main'), panel = $('#panel'), status = $('#status');
let token, timer, rendering = false, order = Promise.resolve(), activeUntil = 0, requesting = 0;
let width = 900, height = 650;
const dimensions = () => ({ width: Math.min(4096, Math.max(200, Math.round(main.clientWidth))),
  height: Math.min(4096, Math.max(200, Math.round(main.clientHeight))) });

async function call(action, input = {}, key = token, keepalive = false) {
  const headers = { 'content-type': 'application/json', 'x-cryptpad-view': '1' };
  if (key) headers.authorization = 'Bearer ' + key;
  const response = await fetch('/api/view', { method: 'POST', headers, body: JSON.stringify({ action, input }),
    cache: 'no-store', keepalive });
  if (!response.ok) throw Error('workspace unavailable');
  return response.json();
}
function failed() {
  status.hidden = false;
  status.textContent = '工作区未能响应。请关闭并重新打开此窗口。';
}
function input(action, value) {
  activeUntil = Date.now() + 1500;
  const key = token;
  order = order.then(() => call(action, value, key)).catch(failed);
  return order;
}
async function openChild(ticket) {
  try { await open('cryptpad', { kind: 'open-document', ticket }, { newWindow: true }); }
  catch { await start(ticket); }
}
async function frame() {
  if (rendering || !token || document.hidden) return;
  rendering = true;
  const key = token;
  try {
    const result = await call('frame', {}, key);
    if (key !== token) return;
    screen.src = 'data:image/png;base64,' + result.png;
    if (!status.hidden) { status.hidden = true; console.info('CryptPad original browser frame displayed'); }
    if (result.popup) await openChild(result.popup);
  } catch { failed(); }
  finally { rendering = false; }
}
async function pump() { await frame(); timer = setTimeout(pump, Date.now() < activeUntil ? 65 : 400); }
async function start(ticket) {
  const n = ++requesting, old = token;
  if (old) { token = undefined; await call('close', {}, old).catch(() => {}); }
  if (!ticket) {
    try {
      const { argv, env } = await call('embed');
      await launch.embed(argv, { env });
      status.textContent = 'CryptPad 已在当前窗口打开。';
      console.info('CryptPad native embedded browser opened');
      return;
    } catch { /* The desktop-development host has no native-embedding slot. */ }
  }
  const size = dimensions();
  const opened = await call('open', { ...size, ticket });
  if (n !== requesting) { await call('close', {}, opened.token); return; }
  token = opened.token;
  width = size.width; height = size.height;
  $('#duplicate').disabled = $('#controls').disabled = false;
  if (!timer) await pump();
}
self.on('request', request => {
  if (request.kind === 'open-document' && typeof request.ticket === 'string') start(request.ticket).catch(failed);
});
start().catch(failed);
$('#duplicate').onclick = async () => {
  try { await openChild((await call('duplicate')).ticket); }
  catch { status.hidden = false; status.textContent = '请先打开云盘或文档。'; }
};

function point(event) {
  const rect = screen.getBoundingClientRect();
  return { x: Math.max(0, Math.min(width - 1, (event.clientX - rect.left) * width / rect.width)),
    y: Math.max(0, Math.min(height - 1, (event.clientY - rect.top) * height / rect.height)) };
}
for (const [name, type] of [['pointerdown', 'mousePressed'], ['pointerup', 'mouseReleased'], ['pointermove', 'mouseMoved']]) {
  screen.addEventListener(name, event => {
    if (!token || (name === 'pointermove' && !event.buttons)) return;
    event.preventDefault();
    if (name === 'pointerdown') { keyboard.focus(); screen.setPointerCapture(event.pointerId); }
    const button = name === 'pointermove' ? 'none' : ['left', 'middle', 'right'][event.button];
    input('pointer', { ...point(event), type, button, buttons: event.buttons, clickCount: Math.min(2, event.detail || 1) });
  });
}
screen.addEventListener('wheel', event => {
  event.preventDefault();
  input('wheel', { ...point(event), deltaX: event.deltaX, deltaY: event.deltaY });
}, { passive: false });
screen.addEventListener('contextmenu', event => event.preventDefault());
keyboard.addEventListener('input', event => {
  if (event.isComposing) return;
  const value = keyboard.value;
  if (value) input('text', { text: value });
  keyboard.value = '';
});
keyboard.addEventListener('compositionend', () => {
  if (keyboard.value) input('text', { text: keyboard.value });
  keyboard.value = '';
});
for (const [name, type] of [['keydown', 'rawKeyDown'], ['keyup', 'keyUp']]) {
  keyboard.addEventListener(name, event => {
    if (event.isComposing || event.key === 'Process') return;
    const modifiers = Number(event.altKey) + 2 * Number(event.ctrlKey) + 4 * Number(event.metaKey) + 8 * Number(event.shiftKey);
    if (event.key.length === 1 && !event.altKey && !event.ctrlKey && !event.metaKey) return;
    if (event.key === 'Enter' || event.key === 'Backspace' || event.key === 'Tab' || event.key === 'Delete' ||
        event.key.startsWith('Arrow') || event.ctrlKey || event.metaKey) event.preventDefault();
    input('key', { type, key: event.key, code: event.code, modifiers });
  });
}
$('#controls').onclick = async () => {
  panel.hidden = !panel.hidden;
  $('#controls').setAttribute('aria-expanded', String(!panel.hidden));
  if (panel.hidden) { keyboard.focus(); return; }
  panel.replaceChildren();
  try {
    const result = await call('controls');
    for (const control of result.controls) {
      const button = document.createElement('button');
      button.textContent = control.name || ({ textbox: '文本输入', checkbox: '复选框' }[control.role] || control.role);
      button.onclick = async () => {
        await input(control.role === 'textbox' ? 'focus' : 'activate', { id: control.id });
        panel.hidden = true;
        $('#controls').setAttribute('aria-expanded', 'false');
        keyboard.focus();
      };
      panel.append(button);
    }
  } catch { failed(); }
};
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(async () => {
    if (!token) return;
    const size = dimensions();
    try { await call('resize', size); ({ width, height } = size); await frame(); } catch { failed(); }
  }, 160);
});
window.addEventListener('pagehide', () => { clearTimeout(timer); if (token) call('close', {}, token, true).catch(() => {}); });
