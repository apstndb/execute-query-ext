// The same component bundles back both exact CI cache hits and same-run macOS transfers.
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const assert = require('node:assert/strict');
const {commit, emulatorCommit} = require('./release.cjs');
const parts = {
  ddl: {bin:'spanner_ddl_inspector', repo:'emulator', pin:emulatorCommit, license:'emulator'},
  google: {bin:'execute_query_ext', repo:'upstream', pin:commit, license:'googlesql'},
};
const dir = part => '.tmp/parts/' + part;
const digest = file => {
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && stat.size > 0, 'Missing or empty: ' + file);
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
};
function manifest(part) {
  const {bin,pin} = parts[part];
  const platform = process.platform + '-' + (process.arch === 'x64' ? 'amd64' : process.arch);
  assert.equal(platform, process.env.EXPECTED_PLATFORM);
  const files = [bin,'LICENSE','NOTICES'];
  return {part, platform, pin, files:files.map(file => digest(dir(part)+'/'+file))};
}
function verify(part) {
  assert.deepEqual(JSON.parse(fs.readFileSync(dir(part)+'/manifest.json')), manifest(part));
}
function stage(part) {
  const {bin,repo,pin} = parts[part];
  const path = dir(part);
  assert.equal(execFileSync('git',['-C','.tmp/'+repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),pin);
  fs.mkdirSync(path,{recursive:true});
  fs.copyFileSync('bin/'+bin,path+'/'+bin);
  fs.copyFileSync('.tmp/'+repo+'/LICENSE',path+'/LICENSE');
  execFileSync(process.execPath,['notices.cjs',path+'/NOTICES',part]);
  fs.writeFileSync(path+'/manifest.json',JSON.stringify(manifest(part)));
}
function assemble() {
  fs.mkdirSync('bin',{recursive:true});
  for (const [part,{bin}] of Object.entries(parts)) {
    verify(part);
    fs.copyFileSync(dir(part)+'/'+bin,'bin/'+bin);
    // Artifact downloads don't preserve the executable bit.
    fs.chmodSync('bin/'+bin,0o755);
  }
}
function packageParts(stage) {
  const notices = [];
  for (const [part,{bin,license,pin}] of Object.entries(parts)) {
    verify(part);
    assert.equal(digest(stage+'/'+bin),digest(dir(part)+'/'+bin));
    fs.copyFileSync(dir(part)+'/LICENSE',stage+'/LICENSE.'+license);
    fs.writeFileSync(stage+'/'+license.toUpperCase()+'_COMMIT',pin+'\n');
    notices.push(fs.readFileSync(dir(part)+'/NOTICES','utf8'));
  }
  fs.writeFileSync(stage+'/THIRD_PARTY_NOTICES',notices.join('\n----------------------------------------\n\n'));
}
const [, , action, arg] = process.argv;
switch (action) {
  case 'stage': stage(arg); break;
  case 'verify': verify(arg); break;
  case 'assemble': assemble(); break;
  case 'package': packageParts(arg); break;
  default: throw new Error('Invalid component operation');
}
