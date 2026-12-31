// Sign the native archive with a disposable test key, without OIDC or Rekor.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {base, resources} = require('./release.cjs');

const dir = fs.mkdtempSync('.tmp/packslip-');
const artifact = process.argv[2];
const key = path.join(dir, 'test.key');
const run = (...args) => execFileSync('packslip', args, {stdio:'pipe'});
try {
  run('keygen', '-o', key);
  run('create', '--project', 'execute-query-ext.test', '--version', '0.' + base + '.0-rc.1',
      '--key', key, '--no-log', '--url-base', 'https://execute-query-ext.test/fixture',
      ...resources, '--out', dir, artifact);
  const verify = file => run('verify', '--pubkey', path.join(dir, 'test.pub'), '--allow-unlogged',
                             '--artifact', file, path.join(dir, 'packslip.sigstore.json'));
  verify(artifact);
  const bad = path.join(dir, path.basename(artifact));
  fs.writeFileSync(bad, 'truncated');
  assert.throws(() => verify(bad));
} finally {
  fs.rmSync(dir, {recursive:true, force:true});
}
