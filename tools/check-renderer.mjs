// Run the actual browser child in a synthetic profile, through its production
// input methods. Only roles and labels are inspected; field values are omitted.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startBrowserService } from '../adapter/browser-service.mjs';
import { startChromium } from '../adapter/chromium.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const executable = process.argv[2];
if (!executable || !path.isAbsolute(executable)) throw Error('Pass the absolute path of a sandbox-enabled Chromium executable');
const data = await mkdtemp(path.join(os.tmpdir(), 'cryptpad-render-test-'));
let service, browser;
try {
  service = await startBrowserService({ data, config: path.join(root, 'adapter/config.cjs'), assets: path.join(root, 'runtime') });
  browser = await startChromium({ executable, profile: path.join(data, 'browser'), ...service });
  console.log(browser.version, 'private browser pipe ready');
  const view = await browser.window({ width: 1040, height: 760, page: 'register' });
  async function until(check, label) {
    const end = Date.now() + 45000;
    let controls;
    do {
      controls = await view.controls();
      const result = check(controls);
      if (result) return result;
      await delay(200);
    } while (Date.now() < end);
    throw Error('Timed out at ' + label + '; diagnostics: ' + JSON.stringify(view.diagnostics()) +
      '; failed scripts/styles: ' + JSON.stringify(view.failedAssets()) +
      '; visible controls: ' + controls.map(c => c.role + ' ' + c.name).slice(0, 20).join(', '));
  }
  const fields = await until(controls => {
    const matches = controls.filter(c => c.role === 'textbox');
    return matches.length >= 3 && view.settled() && matches;
  }, 'three original registration inputs');
  if (process.argv[3]) await writeFile(process.argv[3], await view.image());
  const name = '协作' + randomBytes(6).toString('hex');
  const password = randomBytes(20).toString('base64url');
  for (const [i, text] of [name, password, password].entries()) {
    console.log('Focusing original registration field', i + 1);
    await view.focus(fields[i].id);
    await view.text(text);
  }
  const button = await until(cs => cs.find(c => c.role === 'button' && c.controlId === 'register'), 'registration button');
  await view.activate(button.id);
  if (process.argv[3]) await writeFile(process.argv[3], await view.image());
  console.log('Submitted original registration form');
  const confirm = await until(cs => cs.find(c => c.role === 'button' && /password|密码/i.test(c.name)), 'upstream warning');
  await view.activate(confirm.id);
  console.log('Confirmed original account warning');
  const deadline = Date.now() + 45000;
  let pages;
  do {
    pages = await view.pages();
    if (pages.some(p => p.path === '/drive/inner.html' && p.origin === 'editor')) break;
    await delay(300);
  } while (Date.now() < deadline);
  assert.ok(pages.some(p => p.path === '/drive/' && p.origin === 'account'), 'registration did not open the drive');
  assert.ok(pages.some(p => p.path === '/drive/inner.html' && p.origin === 'editor'), 'drive lacks its isolated frame');
  assert.ok((await readdir(path.join(data, 'block'), { recursive: true })).some(n => n.includes(path.sep)), 'missing created login block');
  assert.ok((await view.image()).length > 4096, 'empty rendered view');
  console.log(browser.version, 'original registration, Chinese text input, drive and screenshot passed');
} finally {
  if (browser) await browser.stop();
  if (service) await service.close();
  await rm(data, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
}
