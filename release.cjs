// Prepare locally; only the tag-push entry point can publish.
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const repo = 'apstndb/execute-query-ext';
const registry = 'ghcr.io/' + repo;
const platforms = ['darwin-arm64', 'linux-amd64', 'linux-arm64'];
const skill = 'skills/execute-query-ext/SKILL.md';
const resources = ['--bin', 'execute_query_ext', '--bin', 'spanner_ddl_inspector',
                   '--resource', 'skill/execute-query-ext=archive:skills/execute-query-ext'];
const [upstream, commit, bazel] = fs.readFileSync(path.join(__dirname, 'upstream.txt'), 'utf8').trim().split(/\s+/);
const [emulator, emulatorCommit] = fs.readFileSync(path.join(__dirname, 'emulator.txt'), 'utf8').trim().split(/\s+/);
function versionBanner(version) {
  return 'execute_query_ext ' + version + '\nGoogleSQL ' + upstream + ' (' + commit.slice(0,12) + ')' +
         '\nSpanner Emulator ' + emulator + ' (' + emulatorCommit.slice(0,12) + ')';
}
const base = upstream.split('.').map(n => n.padStart(2, '0')).join('');
const tagRE = /^v0\.(\d{8})\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.([1-9]\d*))?$/;

function compareTags(a, b) {
  function key(tag) {
    const [, upstreamID, revision, channel, sequence] = tagRE.exec(tag);
    return [BigInt(upstreamID), BigInt(revision),
            ['alpha', 'beta', 'rc', undefined].indexOf(channel), BigInt(sequence || 0)];
  }
  const left = key(a), right = key(b);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

function plan(tag) {
  const match = tagRE.exec(tag);
  assert(match?.[1] === base && tag.length <= 129, 'Expected v0.' + base + '.N optionally followed by -alpha.N, -beta.N or -rc.N');
  const version = tag.slice(1);
  return {tag, version, title: 'execute_query_ext ' + tag + ' — GoogleSQL ' + upstream +
          ' / Spanner Emulator ' + emulator, prerelease: !!match[3],
          target: registry + ':' + version};
}

const highlights = [
  "## What's Changed",
  '',
  '- Inspect 11 lexer stages with `--mode=lex`, alone or alongside normal query execution.',
  '- Compare token images and byte ranges in the existing Web UI.',
  '- Inspect Spanner Emulator DDL tokens, syntax trees and DDLStatement protos offline.',
  '- Export token records and per-stage status as JSON Lines with `--lexer_jsonl`.',
].join('\n');

function notes({prerelease, version, target}, changes, digest) {
  const google = 'https://github.com/google/googlesql';
  return [
    (prerelease ? '**Pre-release.** ' : '') + 'No backward compatibility is guaranteed.',
    '',
    'Based on [GoogleSQL ' + upstream + '](' + google + '/releases/tag/' + upstream + ').',
    '',
    changes,
    '',
    '## Installation',
    '',
    'The macOS arm64 binaries target macOS 15.5 or later. Both Linux architectures require glibc 2.38 or later. ' +
    'The Linux DDL helper also needs `libgcc_s.so.1` and `libstdc++.so.6` with `GLIBCXX_3.4.32`. ' +
    'Use the container if your Linux host lacks these libraries.',
    '',
    '```toml',
    '# mise.toml',
    '[tools]',
    '"packslip:github.com/' + repo + '" = { version = "' + version + '", workflow = "ci.yml"' +
      (prerelease ? ', prerelease = true' : '') + ' }',
    '```',
    '',
    '```sh',
    'mise install',
    'mise skills sync --dir .agents/skills  # optional',
    '# Or use the Linux container:',
    'docker pull ' + target,
    '```',
    '',
    '## Build information',
    '',
    '- GoogleSQL: [`' + commit.slice(0, 12) + '`](' + google + '/commit/' + commit + ')',
    '- Bazel: ' + bazel,
    '- Spanner Emulator ' + emulator + ': [source](https://github.com/GoogleCloudPlatform/cloud-spanner-emulator/commit/' + emulatorCommit + ')',
    '- Native archives: ' + platforms.join(', ') + ' (see `SHA256SUMS`)',
    '- Container: linux/amd64, linux/arm64',
    '- OCI index digest: ' + (digest ? '`' + digest + '`' : '_pending CI assembly_'),
  ].join('\n');
}

function preview(mode, tag) {
  const release = plan(tag);
  // Offline previews assume the first planned RC or first regular release has no baseline.
  const initial = tag === 'v0.20261203.0-rc.1' || tag === 'v0.20261203.0';
  const body = notes(release, initial ? highlights : '_Changes will be generated from GitHub release history._');
  if (mode === 'notes') return body;
  return [
    '# ' + release.title,
    '',
    '> Offline preview. Nothing will be published.',
    '',
    '- GitHub: ' + repo + ' (' + (release.prerelease ? 'pre-release' : 'release') + ')',
    '- GHCR: `' + release.target + '`',
    '- GitHub Latest and GHCR `latest`: ' + (release.prerelease ? 'unchanged' : 'update'),
    '',
    '---',
    '',
    body,
  ].join('\n');
}

function run(cmd, args, options = {}) {
  const {GH_TOKEN, ...env} = process.env;
  if (cmd !== 'packslip' || args[0] !== 'create') {
    delete env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    delete env.ACTIONS_ID_TOKEN_REQUEST_URL;
  }
  if (cmd === 'gh') env.GH_TOKEN = GH_TOKEN;
  return execFileSync(cmd, args, {env, encoding: 'utf8', stdio: 'pipe', ...options})?.trim();
}

function checkContext(env) {
  const tag = env.GITHUB_REF_NAME;
  assert(env.GITHUB_ACTIONS === 'true' && env.GITHUB_EVENT_NAME === 'push' &&
         env.GITHUB_REPOSITORY === repo && env.GITHUB_REF === 'refs/tags/' + tag &&
         /^[a-f0-9]{40}$/.test(env.GITHUB_SHA) &&
         env.GITHUB_ACTOR && env.GH_TOKEN, 'Expected an authorized v0.' + base + '.N tag push');
  return plan(tag);
}

function checksum(file) {
  return run('shasum', ['-a', '256', file]).split(' ')[0];
}

function prepare(root, version) {
  const out = path.resolve(root, 'dist');
  fs.mkdirSync(out, {recursive: true});
  const dir = fs.mkdtempSync(path.join(out, 'release-'));
  const layout = 'ocidir://' + dir + '/oci';
  const assets = [], sums = [], refs = [];
  for (const platform of platforms) {
    const src = path.join(root, 'artifacts', 'execute-query-ext-' + platform);
    const stem = 'execute_query_ext-' + platform;
    const binary = stem + '.tar.gz';
    const image = stem + '.docker.tar.gz';
    const linux = platform.startsWith('linux-');
    // Never interpret paths supplied by a downloaded checksum file.
    const files = linux ? [binary, image] : [binary];
    const expected = fs.readFileSync(path.join(src, 'SHA256SUMS'), 'utf8').trimEnd().split('\n');
    const actual = files.map(file => checksum(path.join(src, file)) + '  ' + file);
    assert.deepEqual(actual.toSorted(), expected.sort(), 'Checksum mismatch: ' + platform);
    const archive = path.join(src, binary);
    assert.equal(run('tar', ['-xOzf', archive, 'GOOGLESQL_COMMIT']), commit);
    const banner = run('tar', ['-xOzf', archive, 'VERSION']);
    version ??= banner.split('\n')[0].split(' ')[1];
    assert.equal(banner, versionBanner(version));
    assert.equal(run('tar', ['-xOzf', archive, 'EMULATOR_COMMIT']), emulatorCommit);
    assert(run('tar', ['-tzf', archive]).split('\n').includes('spanner_ddl_inspector'));
    assert.equal(run('tar', ['-xOzf', archive, skill]), fs.readFileSync(path.join(__dirname, skill), 'utf8').trim());
    fs.copyFileSync(archive, path.join(dir, binary));
    assets.push(path.join(dir, binary));
    sums.push(actual[0]);
    if (!linux) continue;

    // Match image.sh: Docker save may include an untagged attestation alongside
    // the image. regctl selects the entry by the destination tag in that case.
    const ref = layout + ':ci-' + commit + '-' + platform;
    const tar = path.join(dir, 'image.tar');
    const fd = fs.openSync(tar, 'w');
    try {
      run('gzip', ['-dc', path.join(src, image)], {stdio: ['ignore', fd, 'pipe']});
      run('regctl', ['image', 'import', ref, tar]);
    } finally {
      fs.closeSync(fd);
      fs.unlinkSync(tar);
    }
    const target = platform.replace('-', '/');
    assert.equal(run('regctl', ['image', 'inspect', ref, '--format', '{{.OS}}/{{.Architecture}}']), target);
    assert.equal(run('regctl', ['image', 'get-file', ref, '/usr/share/doc/execute-query-ext/GOOGLESQL_COMMIT']), commit);
    assert.equal(run('regctl', ['image', 'get-file', ref, '/usr/share/doc/execute-query-ext/VERSION']), banner);
    assert.equal(run('regctl', ['image', 'get-file', ref, '/usr/share/doc/execute-query-ext/EMULATOR_COMMIT']), emulatorCommit);
    refs.push('--ref', ref);
  }

  const index = layout + ':release';
  run('regctl', ['index', 'create', index, '--annotation', 'org.opencontainers.image.source=https://github.com/' + repo, ...refs]);
  const manifest = JSON.parse(run('regctl', ['manifest', 'get', index, '--format', 'raw-body']));
  assert.deepEqual(manifest.manifests.map(m => m.platform.os + '/' + m.platform.architecture).sort(),
                   ['linux/amd64', 'linux/arm64']);
  const digest = run('regctl', ['image', 'digest', index]);
  assert.match(digest, /^sha256:[a-f0-9]{64}$/);
  assets.push(path.join(dir, 'SHA256SUMS'));
  fs.writeFileSync(assets.at(-1), sums.join('\n') + '\n');
  return {dir, assets, index, digest};
}

function publish(env, bundle, exec) {
  const release = checkContext(env);
  const {tag, target, prerelease} = release;
  const api = 'repos/' + repo;
  function verifyHead() {
    const head = exec('gh', ['api', api + '/commits/' + tag, '--jq', '.sha']);
    assert.equal(head, env.GITHUB_SHA, 'Remote tag no longer matches the build');
  }
  verifyHead();
  const existing = exec('gh', ['api', '--paginate', api + '/releases', '--jq',
                               '.[] | [.tag_name, .draft] | @tsv']);
  function checkOlder(other) {
    if (tagRE.test(other) && (prerelease || !other.includes('-'))) {
      assert(compareTags(other, tag) < 0,
             'Refusing to replace or roll back ' + other);
    }
  }
  const published = [];
  for (const line of existing.split('\n')) {
    const [other, draft] = line.split('\t');
    checkOlder(other);
    if (draft === 'false' && tagRE.test(other)) published.push(other);
  }
  // A regular release should include changes already shipped in its previews.
  published.sort(compareTags);
  const previous = prerelease ? published.at(-1) : published.findLast(t => !t.includes('-'));
  let changes = highlights;
  if (previous) {
    changes = exec('gh', ['api', api + '/releases/generate-notes', '-X', 'POST',
                          '-f', 'tag_name=' + tag, '-f', 'previous_tag_name=' + previous, '--jq', '.body']);
    assert(changes && changes !== 'null', 'GitHub generated no release notes');
  }

  exec('regctl', ['registry', 'login', 'ghcr.io', '-u', env.GITHUB_ACTOR, '--pass-stdin'],
       {input: env.GH_TOKEN + '\n'});
  try {
    const tags = exec('regctl', ['tag', 'ls', registry]);
    for (const other of tags.split(/\s+/)) checkOlder('v' + other);
  } catch (err) {
    // The first release has no GHCR repository yet. Never ignore auth or network errors.
    if (!/not found \[http 404\]/i.test(String(err.stderr))) throw err;
  }

  const url = 'https://github.com/' + repo;
  const archives = bundle.assets.filter(a => a.endsWith('.tar.gz'));
  assert.equal(archives.length, platforms.length);
  const slip = path.join(bundle.dir, 'packslip.sigstore.json');
  exec('packslip', ['create', '--project', 'github.com/' + repo, '--version', release.version,
                    ...resources, '--source-repo', url, '--commit', env.GITHUB_SHA, '--tag', tag,
                    '--url-base', url + '/releases/download/' + tag, '--out', bundle.dir, ...archives]);
  exec('packslip', ['verify', '--issuer', 'https://token.actions.githubusercontent.com',
                    '--identity', url + '/.github/workflows/ci.yml@refs/tags/' + tag,
                    ...archives.flatMap(a => ['--artifact', a]), slip]);

  // A registry failure must not expose an incomplete GitHub release.
  exec('gh', ['release', 'create', tag, '--repo', repo, '--verify-tag', '--draft',
              ...(prerelease ? ['--prerelease'] : []), '--title', release.title,
              '--notes-file', '-', ...bundle.assets, slip], {input: notes(release, changes, bundle.digest)});
  function copy(src, dst) {
    exec('regctl', ['image', 'copy', src, dst]);
    assert.equal(exec('regctl', ['image', 'digest', dst]), bundle.digest, 'Unexpected remote image digest');
  }
  copy(bundle.index, target);
  verifyHead();
  exec('gh', ['release', 'edit', tag, '--repo', repo, '--tag', tag, '--verify-tag', '--draft=false',
              ...(prerelease ? ['--prerelease', '--latest=false'] : ['--latest'])]);
  if (!prerelease) copy(registry + '@' + bundle.digest, registry + ':latest');
}

function main(mode) {
  if (mode === 'notes' || mode === 'preview') {
    assert.equal(process.argv.length, 4, 'Expected one release tag');
    console.log(preview(mode, process.argv[3]));
    return;
  }
  assert(['prepare', 'publish'].includes(mode), 'Expected prepare, publish, notes or preview');
  const release = mode === 'publish' ? checkContext(process.env) : undefined;
  const bundle = prepare(process.cwd(), release?.version);
  console.log('Verified archives and OCI index:', bundle.dir, bundle.digest);
  if (mode === 'prepare') return;

  const auth = fs.mkdtempSync(path.join(bundle.dir, 'auth-'));
  try {
    process.env.REGCTL_CONFIG = path.join(auth, 'config.json');
    process.env.DOCKER_CONFIG = auth;
    publish(process.env, bundle, run);
  } finally {
    fs.rmSync(auth, {recursive:true, force:true});
  }
}

if (require.main === module) main(process.argv[2]);
module.exports = {prepare, publish, checkContext, commit, base, compareTags, preview, plan, upstream, resources, skill,
                  emulator, emulatorCommit, versionBanner};
