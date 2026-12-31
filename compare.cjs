// Optional compatibility check against the original local googlesql-lex corpus.
// Usage: node compare.cjs path/to/tokens.jsonl
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const input = fs.readFileSync(process.argv[2],'utf8').trim().split('\n').map(JSON.parse);
let checks=0;
const changes=[];
for(const expected of input) {
  const raw=cp.execFileSync(path.join(__dirname,'bin/execute_query_ext'),
    ['--mode=lex','--lexer_jsonl','--enabled_language_features=NONE','-'],
    {input:expected.sql,encoding:'utf8',timeout:30000});
  const lines=raw.trim().split('\n').map(JSON.parse);
  for(const [stage,v] of Object.entries(expected)) {
    if(!v.tokens)continue;
    ++checks;
    const actual=lines.filter(x=>x.stage===stage);
    assert.equal(typeof actual.at(-1)?.ok, 'boolean', stage+' missing status');
    const status=actual.at(-1).ok?'OK':'ERROR';
    const tokens=actual.filter(x=>x.kind).map(x=>[x.kind,x.start,x.end,x.hex]);
    // The reference uses "hex:xx" for fragments that do not form valid UTF-8.
    const wanted=v.tokens.map(([kind,image,a,b])=>[kind,a,b,
        /^hex:[a-f0-9]+$/.test(image) && Buffer.byteLength(image)!==b-a
          ? image.slice(4) : Buffer.from(image).toString('hex')]);
    if(status!==v.status || JSON.stringify(tokens)!==JSON.stringify(wanted)) {
      changes.push({i:expected.i,stage,expected:v.status,status,wanted,tokens});
    }
  }
}
console.log(JSON.stringify({cases:input.length,checks,delta:changes.length,examples:changes.slice(0,4)}));
assert(checks>0 && changes.length===0);
