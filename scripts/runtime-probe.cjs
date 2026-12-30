const { execFileSync } = require('node:child_process');
if (process.argv.includes('--child')) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  console.log(JSON.stringify({ node: process.versions.node, sqlite: db.prepare('select sqlite_version() version').get() }));
  db.close();
} else {
  console.log(execFileSync(require('electron'), [__filename, '--child'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, encoding: 'utf8', timeout: 15000,
  }).trim());
}
