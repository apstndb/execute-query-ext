// Only the disposable CI cache is eligible for upload. Keep small downloads
// ahead of large toolchains; Bazel can fetch any missing archive by digest.
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const path = require('node:path');

if (process.env.SAVE_CACHE !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main' ||
    process.env.GITHUB_EVENT_NAME !== 'push' || !process.env.GITHUB_OUTPUT) {
  throw new Error('Only prepare caches on a main push');
}
const downloads = '.tmp/ci-cache/repo/content_addressable';
const disk = '.tmp/ci-cache/disk';
const entries = [];
for (const algorithm of fs.readdirSync(downloads)) {
  const dir = path.join(downloads, algorithm);
  if (!fs.lstatSync(dir).isDirectory()) continue;
  for (const hash of fs.readdirSync(dir)) {
    const entry = path.join(dir, hash);
    const file = path.join(entry, 'file');
    if (fs.existsSync(file)) entries.push({entry, size: fs.statSync(file).size});
  }
}
let bytes = 0;
const excluded = '.tmp/uncached-downloads';
fs.mkdirSync(excluded, {recursive:true});
for (const {entry,size} of entries.sort((a,b) => a.size - b.size)) {
  if (bytes + size <= 512 * 1024 ** 2) bytes += size;
  else fs.renameSync(entry, path.join(excluded, path.basename(entry)));
}
// Bazel's size-based GC runs only when idle; don't rely on it before upload.
const kib = Number.parseInt(execFileSync('du',['-sk',disk],{encoding:'utf8'}),10);
console.log(`Bazel disk cache: ${kib} KiB; retained downloads: ${bytes} bytes`);
if (kib <= 8 * 1024 ** 2) fs.appendFileSync(process.env.GITHUB_OUTPUT,'save=true\n');
else console.log('Skipping oversized Bazel cache');
