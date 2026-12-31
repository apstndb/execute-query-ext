// Capture Bazel only. The console is a view, never the source of diagnostics.
const fs = require('node:fs');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {stripVTControlCharacters} = require('node:util');

const [, , part, command, ...args] = process.argv;
const dir = process.env.EQEXT_LOG_DIR;
fs.mkdirSync(dir,{recursive:true});
const log = fs.openSync(dir+'/'+part+'.log','w');
const metrics = dir+'/'+part+'.csv';
fs.writeFileSync(metrics,'elapsed_s,host_cpu_busy_pct,host_nonfree_MiB\n');
const start = performance.now();
const seconds = () => ((performance.now()-start)/1000).toFixed(1);
function cpu() {
  const times = os.cpus().map(c => c.times);
  return {idle:times.reduce((n,t)=>n+t.idle,0),
          total:times.reduce((n,t)=>n+t.idle+t.user+t.nice+t.sys+t.irq,0)};
}
const initial = cpu();
let last = initial, peak = 0, samples = 0;
function busy(a,b) {
  return (100*(1-(b.idle-a.idle)/Math.max(1,b.total-a.total))).toFixed(1);
}
function sample() {
  const now = cpu();
  const used = Math.round((os.totalmem()-os.freemem())/2**20);
  peak = Math.max(used,peak);
  samples++;
  fs.appendFileSync(metrics,[seconds(),busy(last,now),used].join(',')+'\n');
  last = now;
}
const timer = setInterval(sample,10000);
let warnings = 0, own = 0, hits = 0, errors = false, context = false;
const tail = [];
// Merge stderr at the source to retain the order of compiler diagnostics.
const child = spawn('bash',['-c','exec "$@" 2>&1','_',command,...args],{stdio:['ignore','pipe','inherit']});
child.stdout.on('data',chunk => fs.writeFileSync(log,chunk));
createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',raw => {
  const line = stripVTControlCharacters(raw);
  tail.push(line);
  if (tail.length > 40) tail.shift();
  const match = line.match(/([\d,]+) disk cache hit/);
  if (match) hits = Number(match[1].replaceAll(',',''));
  const status = /^(INFO:|WARNING:|\[[\d,]+ \/|Analyzing:|Loading:|Computing main repo)/.test(line);
  if (status) context = false;
  if (/\bwarning:/i.test(line)) {
    warnings++;
    context = /(?:^|[+/])(?:eqext|extension|ddl)\/|googlesql\/tools\/execute_query\//.test(line);
    if (context) own++;
  }
  if (/\b(?:error|fatal):|^FAILED:/i.test(line)) errors = true;
  if (errors || context || /^(?:\[[\d,]+ \/|INFO: (?:Elapsed time|[\d,]+ processes|Build completed|Analyzed target)|WARNING:|Analyzing:|Loading:)/.test(line)) {
    console.log(line);
  }
});
child.on('close',(code,signal)=>{
  clearInterval(timer);
  sample();
  fs.closeSync(log);
  const result = code ?? (128 + (os.constants.signals[signal] || 0));
  const summary = part+': exit '+result+'; '+seconds()+' s; '+warnings+' warnings ('+own+
    ' project paths); '+hits+' disk cache hits; host CPU busy '+busy(initial,last)+
    '%; host peak non-free RAM '+peak+' MiB (includes caches; 10 s + final, '+samples+' samples).';
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,'- '+summary+'\n');
  if (result) console.error('Last Bazel diagnostics:\n'+tail.join('\n'));
  process.exitCode = result;
});
