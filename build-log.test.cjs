const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');

function replay(t, text, code) {
  fs.mkdirSync('.tmp',{recursive:true});
  const dir = fs.mkdtempSync('.tmp/log-test-');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const r = spawnSync(process.execPath,['build-log.cjs','google',process.execPath,
    '-e','process.stderr.write('+JSON.stringify(text)+',()=>process.exit('+code+'))'],{
    encoding:'utf8',env:{...process.env,EQEXT_LOG_DIR:dir,GITHUB_STEP_SUMMARY:dir+'/summary'}});
  assert.equal(r.status,code,r.stderr);
  assert.equal(fs.readFileSync(dir+'/google.log','utf8'),text);
  assert.match(fs.readFileSync(dir+'/google.csv','utf8'),/host_cpu_busy_pct,host_nonfree_MiB\n\d/);
  assert.match(fs.readFileSync(dir+'/summary','utf8'),new RegExp('exit '+code+';'));
  return r;
}
test('keep all diagnostics but show only progress, local warnings and statistics', t=>{
  const r = replay(t,'[1 / 3] Compiling x.cc\nexternal/a.cc:2: warning: noise\n  note: details\n'+
    'external/+local_repository+eqext/lexer.cc:3: warning: check me\n  note: relevant\n'+
    'INFO: 10 processes: 8 disk cache hit, 2 internal.\n',0);
  assert.match(r.stdout,/Compiling x/);
  assert.doesNotMatch(r.stdout,/noise|details/);
  assert.match(r.stdout,/check me\n  note: relevant/);
  assert.match(r.stdout,/2 warnings \(1 project paths\); 8 disk cache hits/);
});
test('propagate a failing Bazel status, compiler errors and the final context', t=>{
  const r = replay(t,'a.cc:4: error: cannot compile\n  offending source\nlast line',37);
  assert.match(r.stdout,/cannot compile\n  offending source/);
  assert.match(r.stderr,/Last Bazel diagnostics:[\s\S]*last line/);
});
