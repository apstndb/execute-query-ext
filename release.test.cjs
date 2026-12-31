const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {prepare, publish, checkContext, commit, base, compareTags, preview} = require('./release.cjs');
const {emulatorCommit, versionBanner, skill, resources} = require('./release.cjs');

const tag = 'v0.' + base + '.10';
const env = {GITHUB_ACTIONS:'true', GITHUB_REPOSITORY:'apstndb/execute-query-ext',
  GITHUB_EVENT_NAME:'push', GITHUB_REF:'refs/tags/'+tag, GITHUB_REF_NAME:tag,
  GITHUB_SHA:'a'.repeat(40), GITHUB_ACTOR:'test', GH_TOKEN:'dummy'};
const sha = data => crypto.createHash('sha256').update(data).digest('hex');

function fixtures(root, badArch=false) {
  for (const platform of ['darwin-arm64', 'linux-amd64', 'linux-arm64']) {
    const dir = path.join(root,'artifacts','execute-query-ext-'+platform);
    fs.mkdirSync(dir,{recursive:true});
    const sums = [];
    const stem = 'execute_query_ext-' + platform;
    function pack(name,files) {
      execFileSync('tar',['-czf',name,...files],{cwd:dir,env:{...process.env,COPYFILE_DISABLE:'1'}});
      sums.push(sha(fs.readFileSync(path.join(dir,name))) + '  ' + name);
    }
    fs.writeFileSync(path.join(dir,'GOOGLESQL_COMMIT'),commit+'\n');
    fs.writeFileSync(path.join(dir,'execute_query_ext'),'test');
    fs.writeFileSync(path.join(dir,'spanner_ddl_inspector'),'test');
    fs.writeFileSync(path.join(dir,'EMULATOR_COMMIT'),emulatorCommit+'\n');
    fs.writeFileSync(path.join(dir,'VERSION'),versionBanner(tag.slice(1))+'\n');
    fs.mkdirSync(path.join(dir,path.dirname(skill)),{recursive:true});
    fs.copyFileSync(skill,path.join(dir,skill));
    pack(stem+'.tar.gz',['execute_query_ext','spanner_ddl_inspector','EMULATOR_COMMIT','GOOGLESQL_COMMIT','VERSION',skill]);
    if(platform.startsWith('linux-')) {
      // Minimal Docker save archive. Exercise the real regctl importer, no daemon or registry.
      const doc = 'usr/share/doc/execute-query-ext';
      fs.mkdirSync(path.join(dir,doc),{recursive:true});
      fs.copyFileSync(path.join(dir,'GOOGLESQL_COMMIT'),path.join(dir,doc,'GOOGLESQL_COMMIT'));
      fs.copyFileSync(path.join(dir,'EMULATOR_COMMIT'),path.join(dir,doc,'EMULATOR_COMMIT'));
      fs.copyFileSync(path.join(dir,'VERSION'),path.join(dir,doc,'VERSION'));
      const layer = execFileSync('tar',['-cf','-','usr'],{cwd:dir});
      const config = JSON.stringify({architecture:badArch?'arm64':platform.slice(6), os:'linux',
        config:{},rootfs:{type:'layers',diff_ids:['sha256:'+sha(layer)]}});
      const name = sha(config)+'.json';
      fs.writeFileSync(path.join(dir,name),config);
      fs.writeFileSync(path.join(dir,'layer.tar'),layer);
      fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify([
        {Config:name,RepoTags:['execute-query-ext:ci-'+commit+'-'+platform],Layers:['layer.tar']}]));
      pack(stem+'.docker.tar.gz',['manifest.json',name,'layer.tar']);
    }
    fs.writeFileSync(path.join(dir,'SHA256SUMS'),sums.join('\n')+'\n');
  }
}

test('offline assembly checks archive bytes and the actual OCI platforms', t => {
  fs.mkdirSync('.tmp',{recursive:true});
  const root = fs.mkdtempSync('.tmp/release-test-');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fixtures(root);
  assert.throws(()=>prepare(root,'wrong-version'),/wrong-version/);
  const result = prepare(root,tag.slice(1));
  assert.equal(result.assets.length,4);
  // Exercise the two registry copies against a second local OCI layout.
  const mirror = 'ocidir://' + path.resolve(root, 'mirror');
  const versioned = mirror + ':' + tag.slice(1);
  execFileSync('regctl',['image','copy',result.index,versioned]);
  execFileSync('regctl',['image','copy',mirror+'@'+result.digest,mirror+':latest']);
  for (const ref of [versioned, mirror+':latest']) {
    assert.equal(execFileSync('regctl',['image','digest',ref],{encoding:'utf8'}).trim(),result.digest);
  }
  const names = fs.readFileSync(result.assets.at(-1),'utf8').trim().split('\n');
  assert.equal(names.length,3);
  for(const file of result.assets.slice(0,3)) {
    assert(names.includes(sha(fs.readFileSync(file))+'  '+path.basename(file)));
  }
  const dir = path.join(root,'artifacts','execute-query-ext-linux-amd64');
  fs.writeFileSync(path.join(dir,'SHA256SUMS'),'');
  assert.throws(()=>prepare(root),/Checksum mismatch/);
  fixtures(root);
  fs.appendFileSync(path.join(dir,'execute_query_ext-linux-amd64.docker.tar.gz'),'bad');
  assert.throws(()=>prepare(root),/Checksum mismatch/);
  fixtures(root,true);
  assert.throws(()=>prepare(root),/linux\/amd64/);
});

test('only the expected tag push may publish', () => {
  assert.equal(checkContext(env).tag,tag);
  for (const change of [
    {GITHUB_ACTIONS:'false'}, {GITHUB_REPOSITORY:'fork/execute-query-ext'},
    {GITHUB_EVENT_NAME:'pull_request'}, {GITHUB_EVENT_NAME:'workflow_dispatch'},
    {GITHUB_REF:'refs/heads/main'}, {GH_TOKEN:''},
    ...['v0.19990101.0',tag+'-rc.0',tag+'-rc.01',tag+'-rc',tag+'-dev.1',
        tag+'+build',tag+'-RC.1',tag+'-alpha.1.1','v0.'+base+'.01'].map(t =>
      ({GITHUB_REF_NAME:t,GITHUB_REF:'refs/tags/'+t})),
  ]) assert.throws(()=>checkContext({...env,...change}), /Expected/);
});

test('tag order is numeric across revisions, channels and sequences', () => {
  const tags = ['v0.'+base+'.9',tag+'-alpha.10',tag+'-beta.1',tag+'-rc.2',tag+'-rc.10',tag,tag+'0-alpha.1'];
  assert.deepEqual(tags.toReversed().sort(compareTags),tags);
  assert.equal(compareTags(tag,tag),0);
});

const bundle = {dir:'fixture',index:'ocidir://fixture:release', assets:['a.tar.gz','b.tar.gz','c.tar.gz','SHA256SUMS'],
                digest:'sha256:'+'1'.repeat(64)};
const generate = 'gh api repos/'+env.GITHUB_REPOSITORY+'/releases/generate-notes';
function simulate(calls, overrides={}, ref=tag) {
  publish({...env,GITHUB_REF_NAME:ref,GITHUB_REF:'refs/tags/'+ref},bundle,(cmd,args,opts)=>{
    const id = [cmd,...args.slice(0,2)].join(' ');
    calls.push({id,args,notes:id==='gh release create' ? opts.input : undefined});
    if(id==='regctl registry login') {
      assert.equal(opts.input,'dummy\n');
      assert(!args.includes('dummy'));
    }
    if (overrides[id] instanceof Error) throw overrides[id];
    if (typeof overrides[id] === 'function') return overrides[id]();
    return overrides[id] ?? ({
      ['gh api repos/'+env.GITHUB_REPOSITORY+'/commits/'+ref]:env.GITHUB_SHA,
      'gh api --paginate':'v0.'+base+'.9\tfalse',
      [generate]:'## Changes from GitHub',
      'regctl tag ls':'latest\n0.'+base+'.9',
      'regctl image digest':bundle.digest,
    }[id] ?? '');
  });
}

test('draft with verified tag, versioned index, public release, then latest', () => {
  const calls=[];
  simulate(calls, {'regctl tag ls':Object.assign(new Error(),{stderr:'request failed: not found [http 404]'})});
  const writes=calls.filter(c=>/gh release|image copy/.test(c.id));
  assert.deepEqual(writes.map(c=>c.id),['gh release create','regctl image copy','gh release edit','regctl image copy']);
  for (const flag of ['--draft','--verify-tag',...bundle.assets]) assert(writes[0].args.includes(flag));
  const create=calls.find(c=>c.id==='packslip create --project');
  const verify=calls.find(c=>c.id==='packslip verify --issuer');
  assert(calls.indexOf(create)<calls.indexOf(verify) && calls.indexOf(verify)<calls.indexOf(writes[0]));
  for (const flag of [...resources, tag, env.GITHUB_SHA, ...bundle.assets.slice(0,3)]) assert(create.args.includes(flag));
  assert(!create.args.includes('SHA256SUMS') && !create.args.includes('--no-log'));
  assert(verify.args.includes('https://github.com/'+env.GITHUB_REPOSITORY+'/.github/workflows/ci.yml@refs/tags/'+tag));
  assert(writes[0].args.includes('fixture/packslip.sigstore.json'));
  const image='ghcr.io/'+env.GITHUB_REPOSITORY;
  assert.equal(writes[1].args.at(-1),image+':'+tag.slice(1));
  assert(writes[2].args.includes('--draft=false'));
  assert(writes[2].args.includes('--latest'));
  assert(!writes[0].args.includes('--prerelease'));
  assert.deepEqual(writes[3].args.slice(-2),[image+'@'+bundle.digest,image+':latest']);
});

test('first preview and published notes agree apart from the OCI digest', () => {
  const ref='v0.'+base+'.0-rc.1';
  const calls=[];
  simulate(calls,{'gh api --paginate':'','regctl tag ls':''},ref);
  const draft=calls.find(c=>c.id==='gh release create');
  assert(!calls.some(c=>c.id===generate));
  assert(draft.args.includes('--notes-file'));
  for (const text of [commit,emulatorCommit,bundle.digest,'11 lexer stages','Bazel: ', 'Web UI','JSON Lines',
                      'docker pull ghcr.io/'+env.GITHUB_REPOSITORY+':'+ref.slice(1),
                      'packslip:github.com/'+env.GITHUB_REPOSITORY, 'prerelease = true', 'mise skills sync']) {
    assert(draft.notes.includes(text),text);
  }
  const body=preview('notes',ref);
  assert(preview('preview',ref).endsWith(body));
  if (base==='20261203') assert.equal(draft.notes,body.replace('_pending CI assembly_','`'+bundle.digest+'`'));
  assert.throws(()=>preview('preview',ref+'.0'));
});

test('first regular release after previews includes highlights and native requirements', () => {
  const ref='v0.'+base+'.0', calls=[];
  simulate(calls,{'gh api --paginate':ref+'-rc.2\tfalse','regctl tag ls':ref.slice(1)+'-rc.2'},ref);
  assert(!calls.some(c=>c.id===generate));
  const {notes}=calls.find(c=>c.id==='gh release create');
  assert(!notes.includes('prerelease = true'));
  for (const text of ['11 lexer stages','macOS 15.5','glibc 2.38','GLIBCXX_3.4.32']) {
    assert(notes.includes(text),text);
  }
});

test('pre-releases leave both latest pointers untouched', () => {
  for (const suffix of ['-alpha.1','-beta.1','-rc.10']) {
    const ref=tag+suffix, calls=[];
    simulate(calls,{},ref);
    const writes=calls.filter(c=>/gh release|image copy/.test(c.id));
    assert.deepEqual(writes.map(c=>c.id),['gh release create','regctl image copy','gh release edit']);
    assert(writes[0].args.includes('--prerelease'));
    assert(writes[2].args.includes('--prerelease') && writes[2].args.includes('--latest=false'));
    assert.equal(writes[1].args.at(-1),'ghcr.io/'+env.GITHUB_REPOSITORY+':'+ref.slice(1));
    assert.match(preview('preview',ref),/unchanged/);
  }
});

test('compare pre-releases to the last publication and releases to the last regular release', () => {
  simulate([],{'gh api --paginate':tag+'0-alpha.1\tfalse','regctl tag ls':tag.slice(1)+'0-alpha.1'});
  const regular='v0.'+base+'.9', rc=tag+'-rc.2';
  const history=rc+'\tfalse\n'+tag+'-rc.3\ttrue\n'+regular+'\tfalse';
  for (const [ref,previous] of [[tag+'-rc.10',rc],[tag,regular]]) {
    const calls=[];
    simulate(calls,{'gh api --paginate':history,'regctl tag ls':rc.slice(1)},ref);
    const args=calls.find(c=>c.id===generate).args;
    assert(args.includes('tag_name='+ref) && args.includes('previous_tag_name='+previous));
    const {notes}=calls.find(c=>c.id==='gh release create');
    assert(notes.includes('## Changes from GitHub') && !notes.includes('pending'));
  }
  for (const other of [tag+'-rc.2',tag+'-rc.10',tag]) {
    assert.throws(()=>simulate([],{'regctl tag ls':other.slice(1)},rc),/roll back/);
    assert.throws(()=>simulate([],{'gh api --paginate':other+'\ttrue'},rc),/roll back/);
  }
});

test('moved tags, existing versions and registry failures stop publication', () => {
  for (const overrides of [
    {'packslip create --project':new Error('signing failed')},
    {'packslip verify --issuer':new Error('verification failed')},
    {[generate]:''}, {[generate]:new Error('generation failed')},
    {['gh api repos/'+env.GITHUB_REPOSITORY+'/commits/'+tag]:'wrong'},
    {'gh api --paginate':tag}, {'regctl tag ls':tag.slice(1)},
    {'regctl tag ls':'0.'+base+'.11'}, {'regctl tag ls':new Error('network error')},
    {'regctl tag ls':Object.assign(new Error(),{stderr:'denied [http 403]'})},
  ]) {
    const calls=[];
    assert.throws(()=>simulate(calls,overrides));
    assert(!calls.some(c=>/gh release|image copy/.test(c.id)));
  }
  const calls=[];
  assert.throws(()=>simulate(calls,{'regctl image digest':'unexpected'}),/digest/);
  assert(!calls.some(c=>c.id==='gh release edit'||c.args.at(-1).endsWith(':latest')));
  const moved=[], heads=[env.GITHUB_SHA,'wrong'];
  assert.throws(()=>simulate(moved,{['gh api repos/'+env.GITHUB_REPOSITORY+'/commits/'+tag]:()=>heads.shift()}),/Remote tag/);
  assert(moved.some(c=>c.id==='regctl image copy'));
  assert(!moved.some(c=>c.id==='gh release edit'||c.args.at(-1).endsWith(':latest')));
});
