import host from 'acde:window';

async function open() {
  console.info('CryptPad opening local service');
  host.serveScheme('cryptpad', { standard: true });
  const response = await fetch('/api/config', { cache: 'no-store' });
  if (!response.ok) throw Error('startup');
  const config = await response.text();
  if (!config.includes('http://acde.local') || !config.includes('cryptpad://editor')) throw Error('configuration');
  document.querySelector('[role=status]').textContent = 'CryptPad service ready · 本地加密服务已就绪。此构建用于验证服务安装与重启。';
  console.info('CryptPad upstream configuration ready');
}

open().catch(error => {
  console.warn('CryptPad startup did not finish: ' + (error?.message === 'configuration' ? 'configuration' : 'service'));
  document.querySelector('[role=status]').textContent = '加密协作服务启动失败。请重新打开应用。';
  const retry = document.querySelector('button');
  retry.hidden = false;
  retry.addEventListener('click', () => host.reload(), { once: true });
});
