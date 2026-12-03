// SPDX-License-Identifier: AGPL-3.0-or-later
const path = require('node:path');

const root = process.env.CRYPTPAD_DATA;
const main = new URL(process.env.CRYPTPAD_MAIN_ORIGIN);
const sandbox = new URL(process.env.CRYPTPAD_SANDBOX_ORIGIN);
if (!path.isAbsolute(root) || main.origin === sandbox.origin) {
  throw new Error('CryptPad requires an absolute data directory and two distinct browser origins');
}

module.exports = {
  httpUnsafeOrigin: main.origin, httpSafeOrigin: sandbox.origin, httpAddress: '127.0.0.1',
  httpPort: 3180, websocketPort: 3183, maxWorkers: 1,
  pinPath: path.join(root, 'pins'), blockPath: path.join(root, 'block'),
  filePath: path.join(root, 'datastore'), blobStagingPath: path.join(root, 'blobstage'),
  blobPath: path.join(root, 'blob'), decreePath: path.join(root, 'data'),
  base: path.join(root, 'data'), archivePath: path.join(root, 'data', 'archive'),
  taskPath: path.join(root, 'tasks'), logFeedback: false, logToStdout: false,
  logIP: false, installMethod: 'Dopame',
};
