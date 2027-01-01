// Node 20+. No external dependencies or cloud access.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const exe = path.join(__dirname, 'bin', 'execute_query_ext');
const baseline = process.env.UPSTREAM_EXECUTE_QUERY;
function invoke(args, input, cmd=exe, success=true) {
  const r = cp.spawnSync(cmd, args, {input, encoding:'utf8', timeout:30000});
  if (r.error) throw r.error;
  if (success) assert.equal(r.status, 0, String(args) + ': ' + r.stderr);
  else assert.notEqual(r.status, 0, String(args));
  return r.stdout + (success ? '' : r.stderr);
}
const query = 'SELECT 1 AS x';
const ddl = ['spanner_ddl_lex','spanner_ddl_parse','spanner_ddl_proto'];
const create = 'CREATE TABLE T (K INT64, V STRING(-1)) PRIMARY KEY (K)';
const view = 'CREATE VIEW V SQL SECURITY INVOKER AS SELECT `5abc` AS x FROM (SELECT 1 AS `5abc`)';
const overflow = 'SELECT 18446744073709551616';
const modes = ['raw','stream','provider','tokenizer','statement','standalone_provider','keep',
               'public','public_comments','image','attached'];
const ordinary = [
  [['--output_mode=json',query], /"x":\s*"1"/],
  [['--output_mode=textproto',query], /x: 1/],
  [['--catalog=sample','SELECT * FROM KeyValue ORDER BY key LIMIT 1'], /Value/],
  [['--mode=parse','--sql_mode=expression','1+2'], /BinaryExpression/],
  [[query], /│ 1 │|\| 1 \|/],
  [['--mode=parse,analyze,execute', query], /QueryStatement[\s\S]*QueryStmt/],
  [['--mode=unparse,unanalyze,explain', query], /ComputeOp/],
  [['--mode=execute','--sql_mode=expression','1+2'], /^3/],
  [['--sql_mode=script','SELECT 9 AS x; SELECT 7 AS y;'], /9[\s\S]*7/],
  [['--mode=parser','SELECT 1; SELECT 2;'], /IntLiteral\(2\)/],
  [['--parameters=p=42','SELECT @p AS x'], /42/],
  [['--mode=parse','-'], /IntLiteral\(1\)/, query],
  [['--mode=parse','SELECT )'], /Syntax error/i],
];
async function inspectorLimits() {
  // Keep stdin open: even if the launcher ignores SIGALRM, the inspector
  // must time out on its own before the test watchdog kills it.
  const helper = path.join(__dirname,'bin','spanner_ddl_inspector');
  const child = cp.spawn('bash',['-ec','trap "" ALRM\nexec "$@"','_',helper,ddl[2]],
    {timeout:20000,killSignal:'SIGKILL'});
  const [code,signal] = await once(child,'exit');
  assert.equal(code,null);
  assert.equal(signal,'SIGALRM');
}
function inspectorFailures(simple) {
  // Linux discards the helper's exit status if SIGCHLD stays ignored after
  // exec. On macOS waitpid still succeeds, so only Linux catches that regression.
  const limited = ['-ec','trap "" CHLD XFSZ\nulimit -f 8\nexec "$@"','_'];
  assert.equal(invoke([...limited,exe,'--mode='+ddl.join(','),'-'],'DROP TABLE T','bash'),simple);
  const tmp = path.join(__dirname,'.tmp');
  fs.mkdirSync(tmp,{recursive:true});
  const dir = fs.mkdtempSync(path.join(tmp,'ddl-test-'));
  try {
    const output = fs.openSync(path.join(dir,'trace'),'w');
    try {
      const helper = path.join(__dirname,'bin','spanner_ddl_inspector');
      const r = cp.spawnSync('bash',[...limited,helper,ddl[0]],
        {input:'('.repeat(2048),stdio:['pipe',output,'pipe'],timeout:15000});
      assert.ifError(r.error);
      assert.equal(r.signal,'SIGXFSZ');
    } finally { fs.closeSync(output); }
    // A helper can exit successfully with only part of its output.
    const isolated = path.join(dir,'execute_query_ext');
    fs.copyFileSync(exe,isolated,fs.constants.COPYFILE_FICLONE);
    fs.writeFileSync(path.join(dir,'spanner_ddl_inspector'),'#!/bin/sh\necho partial\n',{mode:0o755});
    assert.match(invoke(['--mode='+ddl[2],'DROP TABLE T'],null,isolated,false),/Missing DDL trace status/);
    const failed = cp.spawnSync(isolated,['--mode='+ddl[2],'--inspection_jsonl','DROP TABLE T'],
      {encoding:'utf8',timeout:15000});
    assert.ifError(failed.error);
    assert.equal(failed.status,1);
    assert.deepEqual(JSON.parse(failed.stdout),{stage:ddl[2],error:'interrupted'});
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
function cli() {
  const {plan, versionBanner} = require('./release.cjs');
  const ref = process.env.GITHUB_REF || '';
  const version = ref.startsWith('refs/tags/v0.') ? plan(ref.slice(10)).version : 'dev';
  assert.equal(invoke(['--version']).trim(), versionBanner(version));
  const inspect = (sql, modes=ddl) => invoke(['--mode='+modes.join(','),'-'],sql);
  const simple = inspect('DROP TABLE T');
  const outcomes = (sql,stages=['parse'],extra=[]) =>
    invoke(['--mode='+stages.join(','),'--inspection_jsonl',...extra,'-'],sql)
      .trim().split('\n').map(s=>JSON.parse(s));
  const root = {stage:'parse',statement:1,kind:'QueryStatement',start:0,end:8};
  const rejected = {stage:'parse',statement:2,error:'rejected'};
  assert.deepEqual(outcomes('SELECT 1; SELECT ; SELECT 2'),[root,rejected,
    {...root,statement:3,start:19,end:27},{stage:'parse',ok:false}]);
  assert.deepEqual(outcomes('SELECT 1; SELECT ;'),[root,rejected,{stage:'parse',ok:false}]);
  assert.deepEqual(outcomes(overflow),[{...rejected,statement:1},{stage:'parse',ok:false}]);
  // Literal validation in GetParseTokens can stop statement splitting early.
  assert.deepEqual(outcomes('SELECT 1; '+overflow+'; SELECT 2;'),
    [root,rejected,{stage:'parse',ok:false}]);
  assert.deepEqual(outcomes('1',['parse'],['--sql_mode=expression']),
    [{...root,kind:'IntLiteral',end:1},{stage:'parse',ok:true}]);
  assert.deepEqual(outcomes('SELECT 1; SELECT 2',['parse'],['--sql_mode=script'])
    .map(r=>r.kind ?? r.ok),['Script',true]);
  const tree = {stage:ddl[1],ok:true,kind:'ddl_statement',start:0,end:create.length};
  const lexed = {stage:ddl[0],ok:true};
  const protoError = {stage:ddl[2],ok:false,error:'rejected'};
  assert.deepEqual(outcomes(create,ddl),[lexed,tree,protoError]);
  assert.deepEqual(outcomes('DROP TABLE T;',ddl),[lexed,{...protoError,stage:ddl[1]},protoError]);
  assert.deepEqual(outcomes('DROP TABLE T',ddl),[lexed,{...tree,end:12},{stage:ddl[2],ok:true}]);
  invoke(['--mode=parse,execute','--inspection_jsonl',query],null,exe,false);
  invoke(['--mode=parse','--inspection_jsonl','--web'],null,exe,false);
  inspectorFailures(simple);
  // A short trace fits in the output buffer. A failed final flush must
  // still fail the helper, even though parsing succeeded.
  const readOnly = fs.openSync('/dev/null','r');
  try {
    const r = cp.spawnSync(path.join(__dirname,'bin','spanner_ddl_inspector'),[ddl[2]],
      {input:'DROP TABLE T',stdio:['pipe',readOnly,'pipe'],timeout:15000});
    assert.ifError(r.error);
    assert.equal(r.status,1);
    for (const [args,error] of [
      [['--show_language_options'],/Cannot write language options/],
      [['--mode=lex','--lexer_jsonl','--lexer_stage=raw',query],/Cannot write lexer JSON Lines/],
      [['--mode=parse','--inspection_jsonl',query],/Cannot write outcomes/],
    ]) {
      const stream = cp.spawnSync(exe,args,{stdio:['ignore',readOnly,'pipe'],timeout:15000});
      assert.ifError(stream.error);
      assert.equal(stream.status,1);
      assert.match(stream.stderr.toString(),error);
    }
  } finally { fs.closeSync(readOnly); }
  assert.match(simple,/ddl_statement \[0:12\)/);
  assert.match(simple,/drop_table \{\s+table_name: "T"/);
  assert.equal(inspect('DROP TABLE T'),simple);
  assert.match(inspect('/*é*/ DROP TABLE T'),/7:11\t"drop"\tDROP\t44524f50/);
  const length = inspect(create);
  assert.match(length,/34:36\t"<INTEGER_LITERAL>"\t-1\t2d31/);
  assert.match(length,/length \[34:36\) -1[\s\S]*OK\n\[spanner_ddl_proto\]\nERROR: .*Invalid length/);
  assert.match(inspect(create.replace('-1','- 1')),/spanner_ddl_parse\]\nERROR: .*Syntax error/);
  assert.match(inspect(view,['lex',ddl[1]]),/\[attached\][\s\S]+OK\n\[spanner_ddl_parse\]\nERROR: .*column 46/);
  assert.match(inspect('DROP TABLE T; DROP TABLE U',[ddl[1]]),/Syntax error/);
  assert.match(inspect('DROP TABLE T' + '\n' + '9',[ddl[1]]),/T\\n9/);
  assert.match(invoke(['--mode='+ddl[1],'-'],'a'.repeat(1024*1024+1),exe,false),/1 MiB/);
  assert.match(invoke(['--mode='+ddl[0],'--output_mode=json',query],null,exe,false),/requires --output_mode=box/);
  console.log('Emulator DDL: token spans, parse vs proto errors, SQL comparison and single statement passed');
  for (const [args,re,input] of ordinary) {
    const data = invoke(args,input);
    assert.match(data,re);
    if (baseline) assert.equal(data,invoke(args,input,baseline),String(args));
  }
  console.log('Original CLI:', ordinary.length, baseline ? 'byte-identical stdout comparisons' : 'smoke cases');
  const sql = 'SELECT 123.abc';
  const all = invoke(['--mode=lex',sql]);
  for (const stage of modes) assert(all.includes('['+stage+']'),stage);
  assert.match(all,/7:10\tDECIMAL_INTEGER_LITERAL\t123/);
  assert.match(all,/7:11\tFLOATING_POINT_LITERAL\t123\./);
  assert.match(invoke(['--mode=lex,parse,execute','--lexer_stage=public',query]),
               /\[public\][\s\S]+QueryStatement[\s\S]+1/);
  const layers = (stages,sql,extra=[]) => invoke(['--mode=lex','--lexer_jsonl',
    '--lexer_stage='+stages,...extra,'-'],sql).trim().split('\n').map(s=>JSON.parse(s));
  const none = '--enabled_language_features=NONE';
  const keywords = ['QUALIFY','GRAPH_TABLE','MATCH_RECOGNIZE','ALIGN'];
  for (const policy of ['NONE','ALL']) {
    const flags = [none,'--reserved_keywords='+policy];
    const tokens = layers('tokenizer,statement',keywords.join(' '),flags);
    for (const stage of ['tokenizer','statement']) {
      const rows = tokens.filter(r=>r.stage===stage && r.kind?.startsWith('KW_'));
      assert.deepEqual(rows.map(r=>r.kind),keywords.map(k=>
        'KW_'+k+(policy==='ALL'?'_RESERVED':'_NONRESERVED')));
    }
    assert.equal(layers('attached','SELECT QUALIFY',flags).at(-1).ok,policy==='NONE');
  }
  const options = (...flags)=>JSON.parse(invoke(['--show_language_options',...flags]));
  const defaults = options(none);
  assert.deepEqual(defaults.reserved_keywords,[...keywords,'PER'].sort());
  assert.deepEqual(defaults.enabled_language_features,[]);
  assert.deepEqual(options(none,'--reserved_keywords=NONE,+ALIGN,+QUALIFY,-ALIGN')
    .reserved_keywords,['QUALIFY']);
  const pipes = options(none+',+PIPES').enabled_language_features;
  assert(pipes.includes('FEATURE_PIPES') && pipes.includes('FEATURE_STATEMENT_WITH_PIPE_OPERATORS'));
  for (const policy of ['SOME','ALL,','NONE,QUALIFY','ALL,-SELECT']) {
    invoke(['--reserved_keywords='+policy,'--show_language_options'],null,exe,false);
  }
  const big = layers('public,attached',overflow);
  for (const input of ["SELECT 'demo_0123'", "SELECT 'demo_0123", "SELECT 1 AS demo_0123 )"]) {
    const full = layers('all',input);
    const r = cp.spawnSync(exe,['--mode=lex','--lexer_jsonl','--lexer_ranges','-'],
      {input,encoding:'utf8',timeout:30000});
    assert.ifError(r.error);
    assert.equal(r.status,0);
    assert.equal(r.stderr,'');
    assert.doesNotMatch(r.stdout,/demo_0123|64656d6f5f30313233/i);
    assert.deepEqual(r.stdout.trim().split('\n').map(s=>JSON.parse(s)),
      full.filter(x=>!('sql_escaped' in x)).map(({image,hex,error,...row})=>row));
  }
  invoke(['--mode=lex','--lexer_ranges',query],null,exe,false);
  // Reject the entire stage list before emitting any tokens.
  const badStage = cp.spawnSync(exe,['--mode=lex','--lexer_jsonl','--lexer_stage=raw,bogus',query],
    {encoding:'utf8',timeout:15000});
  assert.ifError(badStage.error);
  assert.equal(badStage.status,1);
  assert.equal(badStage.stdout,'');
  assert.match(badStage.stderr,/Invalid --lexer_stage/);
  // Lexer rejection is data: keep preceding tokens and the terminal status.
  assert.deepEqual(layers('raw',"SELECT 'broken",['--lexer_ranges']),[
    {stage:'raw',kind:'KW_SELECT',start:0,end:6},
    {stage:'raw',kind:'INVALID_TOKEN',start:7,end:14},
    {stage:'raw',ok:false},
  ]);
  const batch = ['--mode=lex','--lexer_jsonl','--input_format=jsonl'];
  const frame = (id,sql)=>JSON.stringify({id,sql_base64:Buffer.from(sql).toString('base64')});
  const samples = ['', 'SELECT \0',Buffer.from([0xe3,0x81]),"SELECT 'open",query];
  for (const extra of [[],['--lexer_ranges']]) {
    const lines = samples.map((sql,i)=>frame('x",\\,\n'+i,sql));
    const expected = samples.flatMap((sql,i)=>{
      const rows = layers('all',sql,extra);
      assert.deepEqual(rows.filter(r=>'ok' in r).map(r=>r.stage).sort(),[...modes].sort());
      const key = {frame:i+1,id:'x",\\,\n'+i};
      return [{...key,event:'begin'},...rows,{...key,event:'end'}];
    });
    const result = invoke([...batch,...extra,'-'],lines.join('\n')).trim().split('\n');
    assert.deepEqual(result.map(s=>JSON.parse(s)),expected);
  }
  const mib = 1024 * 1024;
  const boundary = query.padStart(mib);
  const maxFrame = frame('limit',boundary).padEnd(2*mib);
  const accepted = invoke([...batch,'--lexer_stage=public','-'],maxFrame+'\n')
    .trim().split('\n').map(s=>JSON.parse(s));
  assert.deepEqual(accepted,[{id:'limit',frame:1,event:'begin'},...layers('public',boundary),
    {id:'limit',frame:1,event:'end'}]);
  const invalid = [
    ['{',null], ['',null], ['{"id":"bad","sql_base64":"%%"}','bad'],
    [maxFrame+' ',null], [frame('large',boundary+' '),'large'],
    ['{"id":"first","id":"last","sql_base64":""}',null],
    ['{"id":"x","sql_base64":"","sql_base64":"MQ=="}',null],
    ['{"id":"x","sql_base64":"","\\u0069d":"x"}',null],
  ];
  const last = {id:'last',frame:invalid.length+1};
  const recovered = invoke([...batch,'--lexer_stage=public','-'],
    [...invalid.map(([line])=>line),frame('last',query)].join('\n')+'\n').trim().split('\n').map(s=>JSON.parse(s));
  assert.deepEqual(recovered,[
    ...invalid.map(([,id],i)=>({id,frame:i+1,event:'end',error:'invalid_request'})),
    {...last,event:'begin'},...layers('public',query),{...last,event:'end'},
  ]);
  invoke([...batch,query],null,exe,false);
  invoke(['--input_format=jsonl','--mode=execute','-'],'',exe,false);
  assert.equal(big.find(x=>x.stage==='public' && 'ok' in x).ok,false);
  assert.equal(big.at(-1).ok,true);
  const adjacent = layers('image','SELECT 123.abc/**/+ 1');
  assert.equal(adjacent[0].sql_escaped,'SELECT 123.abc + 1');
  const bytes = layers('public_comments',"SELECT /*é*/ r'a\\\r\nb'");
  assert.equal(bytes.find(x=>x.kind==='COMMENT').hex,'2f2ac3a92a2f');
  assert.equal(bytes.find(x=>x.kind==='VALUE').hex,'7227615c0d0a6227');
  assert.equal(layers('attached','SELECT )').at(-1).ok,false);
  assert.equal(layers('attached','1 + 2',['--sql_mode=expression']).at(-1).ok,true);
  assert.equal(layers('attached','SELECT 1; SELECT 2;',['--sql_mode=script']).at(-1).ok,true);
  assert.match(invoke(['--mode=lex','--lexer_stage=bogus',query],null,exe,false),/Invalid --lexer_stage/);
  assert.match(invoke(['--mode=lex','--output_mode=json',query],null,exe,false),/--lexer_jsonl/);
  assert.match(invoke(['--mode=lex','--lexer_stage=raw','--sql_file='+path.join(__dirname,'sample.sql')]),/KW_SELECT/);
  // Statement extraction in upstream --mode=parse uses GetParseTokens. Keep
  // its failure, even though the independent direct parser trace succeeds.
  const mixedError = invoke(['--mode=lex,parse','--lexer_stage=public,attached',overflow],null,exe,false);
  assert.match(mixedError,/\[public\][\s\S]*Invalid integer literal[\s\S]*\[attached\][\s\S]*INTEGER_LITERAL[\s\S]*OK/);
  if (baseline) assert(mixedError.endsWith(invoke(['--mode=parse',overflow],null,baseline,false)));
  assert.match(invoke(['--mode=lex,execute','--lexer_jsonl',query],null,exe,false),/requires --mode=lex/);
  assert.match(invoke(['--web','--lexer_jsonl'],null,exe,false),/cannot be used with --web/);
  console.log('Lexer CLI: all stages, byte images, JSONL, failures, mixed modes, expression and script passed');
}

async function web() {
  const probe=net.createServer();
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const base='http://127.0.0.1:'+port+'/';
  const child=cp.spawn(exe,['--web','--port='+port],
    {stdio:['ignore','ignore','inherit'],env:{...process.env,EQEXT_LISTEN_ALL:'0'}});
  const exit=once(child,'exit');
  try {
    let html;
    for(let i=0;i<100;i++){
      if(child.exitCode!=null) throw Error('Server exited: '+child.exitCode);
      try { html=await (await fetch(base,{signal:AbortSignal.timeout(3000)})).text(); break; }
      catch { await delay(100); }
    }
    assert(html && html.includes('id="mode-lex"'),'Lexer mode control missing');
    assert(html.includes('id="mode-execute"'));
    assert.doesNotMatch(html, /<(?:script|link)\b[^>]*(?:src|href)="(?:https?:)?\/\//i);
    assert.equal(html.match(/src="data:text\/javascript;base64,/g)?.length,3);
    async function submit(sql, modes) {
      const body = new URLSearchParams({query:sql,sql_mode:'query'});
      for(const mode of modes) body.append('mode',mode);
      const r=await fetch(base,{method:'POST',body,signal:AbortSignal.timeout(15000)});
      assert.equal(r.status,200);
      return r.text();
    }
    const normal=await submit(query,['execute','parse','analyze']);
    const definition=await submit(create,ddl);
    assert.match(definition,/<section class="lexer-results" aria-labelledby="([^"]+)">\s*<h3 id="\1">Inspection<\/h3>/);
    for (const name of ddl) {
      assert(definition.includes('<summary>'+name+'</summary>'),name);
      assert.match(definition,new RegExp('value="'+name+'"[^>]+checked'));
    }
    assert.match(definition,/34:36[\s\S]+length \[34:36\) -1[\s\S]+Invalid length/);
    assert.doesNotMatch(definition,/class="output executed"/);
    const comparison=await submit(view,['lex',ddl[1]]);
    assert(comparison.includes('<summary>attached</summary>') && comparison.includes('column 46'));
    const escape=await submit("CREATE VIEW V SQL SECURITY INVOKER AS SELECT '<script>notCode</script>' AS x",ddl);
    assert(!escape.includes('<script>notCode</script>') && escape.includes('&lt;script&gt;'));
    console.log('Web: Spanner DDL modes, comparisons and escaping passed');
    assert(!normal.includes('class="lexer-results"'));
    assert(normal.includes('QueryStatement') && normal.includes('class="output executed"'));
    for (const mark of ['ast-node','ast-col ','ast-range']) {
      assert(normal.includes('<span class="'+mark), 'Missing tree markup: '+mark);
    }
    const mixed=await submit(query,['lex','parse','execute']);
    assert(mixed.includes('QueryStatement') && mixed.includes('class="output executed"'));
    for(const mode of modes)assert(mixed.includes('<summary>'+mode+'</summary>'),mode);
    const diag=await submit(overflow,['lex']);
    assert(diag.includes('Invalid integer literal') && diag.includes('INTEGER_LITERAL'));
    assert(!diag.includes('class="output executed"'));
    const unsafe=await submit("SELECT '<script>alert(99)</script>'",['lex']);
    assert(!unsafe.includes('<script>alert(99)</script>'));
    assert(unsafe.includes('&lt;script&gt;'));
    const labels=Array.from({length:8},(_,i)=>'thread_probe_'+i+'_end');
    await Promise.all(labels.map(async label=>{
      const page=await submit('CREATE VIEW V SQL SECURITY INVOKER AS SELECT 1 AS '+label,['lex',ddl[2]]);
      const proto=page.split('<summary>spanner_ddl_proto</summary>')[1].split('</details>')[0];
      assert(proto.includes(label) && !labels.some(x=>x!==label&&proto.includes(x)));
      const section=page.split('<summary>attached</summary>')[1].split('</details>')[0];
      assert(section.includes(label));
      assert(!labels.some(x=>x!==label&&section.includes(x)));
    }));
    console.log('Web: original, lexer-only, mixed, escaping, overflow and concurrent traces passed');
  } finally {
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGTERM');
    // Only this test's own loopback server. Some hosts ignore SIGTERM.
    const force = setTimeout(() => child.kill('SIGKILL'), 3000);
    try { await exit; } finally { clearTimeout(force); }
  }
}
(async()=>{cli();await Promise.all([web(),inspectorLimits()])})().catch(err=>{console.error(err);process.exitCode=1});
