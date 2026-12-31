// Create Bazel inputs only inside the disposable, verified GoogleSQL checkout.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {plan, versionBanner} = require('./release.cjs');

const ref = process.env.GITHUB_REF || '';
const version = ref.startsWith('refs/tags/v0.') ? plan(ref.slice(10)).version : 'dev';
const tool = path.join(__dirname, '.tmp/upstream/googlesql/tools/execute_query');
const banner = JSON.stringify(versionBanner(version));
fs.writeFileSync(path.join(tool, 'ext_version.h'),
  'inline constexpr char kExtensionVersion[] = ' + banner + ';\n');

const cache = path.join(__dirname, '.tmp');
// Match upstream: v11 strips the ast-col/ast-range markup used for hover.
const versionJS = '10.7.3';
const archive = path.join(cache, 'highlightjs-cdn-assets-' + versionJS + '.tgz');
if (!fs.existsSync(archive)) {
  execFileSync('npm', ['pack', '--ignore-scripts', '--silent', '@highlightjs/cdn-assets@' + versionJS], {cwd:cache});
}
assert.equal(createHash('sha512').update(fs.readFileSync(archive)).digest('base64'),
  'Bz1c7NOPQE1h/0S3lYaDyA5wTimP9b8ppeN3HBfv+SF0IEeLsu86xneMcBvCaXBMwcwLc6/xGpyPOmPhCM8hAg==',
  'Unexpected Highlight.js archive');
function asset(file) {
  return execFileSync('tar', ['-xOzf', archive, 'package/' + file]);
}
fs.writeFileSync(path.join(cache,'highlight.LICENSE'),asset('LICENSE'));

// Data URLs keep the bundled scripts out of the Mustache template language.
const web = path.join(tool, 'web');
let html = fs.readFileSync(path.join(web, 'page_template.html'),'utf8');
for (const file of ['styles/stackoverflow-light.min.css','highlight.min.js','languages/sql.min.js','languages/less.min.js']) {
  const url = 'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/' + versionJS + '/' + file;
  assert(html.includes(url), 'Review changed upstream Web assets');
  const type = file.endsWith('.css') ? 'text/css' : 'text/javascript';
  html = html.replace(url, 'data:' + type + ';base64,' + asset(file).toString('base64'));
}
assert.doesNotMatch(html, /(?:href|src)="(?:https?:)?\/\//i);
fs.writeFileSync(path.join(web, 'offline_template.html'), html);
