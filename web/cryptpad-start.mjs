import host from 'acde:window';

async function open() {
  host.serveScheme('cryptpad', { standard: true });
  const response = await fetch('/api/config', { cache: 'no-store' });
  if (!response.ok) throw Error('startup');
  const config = await response.text();
  if (!config.includes('http://acde.local') || !config.includes('cryptpad://editor')) throw Error('configuration');
  console.info('CryptPad upstream configuration ready');
  host.load('/', { history: 'replace' });
}

open().catch(() => {
  document.querySelector('[role=status]').textContent = '加密协作服务启动失败。请重新打开应用。';
  const retry = document.querySelector('button');
  retry.hidden = false;
  retry.addEventListener('click', () => host.reload(), { once: true });
});
