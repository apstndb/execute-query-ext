// License inventory for the pinned Bazel graph. Review on every upstream bump.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {upstream,commit,emulator,emulatorCommit} = require('./release.cjs');
const external = '.tmp/bazel/external';
const deps = {
  'Abseil': 'abseil-cpp+/LICENSE',
  'BoringSSL': 'boringssl+/LICENSE',
  'Boost': 'boost.mpl+/LICENSE',
  'CivetWeb': 'civetweb+/LICENSE.md',
  'Google APIs': 'googleapis+/LICENSE',
  'GoogleTest': 'googletest+/LICENSE',
  'JSON for Modern C++': 'nlohmann_json+/LICENSE.MIT',
  'Public Suffix List (source included below)': '+googlesql_http_archive_deps+org_publicsuffix/LICENSE',
  'Protocol Buffers': 'protobuf+/LICENSE',
  'UTF-8 Range': 'protobuf+/third_party/utf8_range/LICENSE',
  'RE2': 're2+/LICENSE',
  'Riegeli': 'riegeli+/LICENSE',
  'zlib': 'zlib+/LICENSE',
  'Google Differential Privacy': '+googlesql_http_archive_deps+com_google_differential_privacy/LICENSE',
  'FarmHash': '+googlesql_http_archive_deps+com_google_farmhash/COPYING',
  'ICU': '+googlesql_http_archive_deps+icu/LICENSE',
  'mstch': '+googlesql_http_archive_deps+mstch/LICENSE',
};
const sections = [];
if (process.argv[3] !== 'google') sections.push(
  'Spanner Emulator ' + emulator + ' (' + emulatorCommit + ')\nSee LICENSE.emulator.\n' +
  fs.readFileSync('.tmp/emulator/THIRD_PARTY_NOTICES.txt','utf8'),
  'GoogleSQL dependency of the Emulator (separate from the CLI)\n' +
  fs.readFileSync('.tmp/ddl-googlesql.LICENSE','utf8'),
  // The generated DDL parser includes C++ support code from JavaCC templates.
  'JavaCC 7.0.13 (https://github.com/javacc/javacc/blob/javacc-7.0.13/LICENSE)\n' +
  fs.readFileSync(path.join(__dirname, 'ddl/LICENSE.javacc'),'utf8'),
);
if (process.argv[3] !== 'ddl') {
  sections.push(
    'GoogleSQL ' + upstream + ' (' + commit + ')\nCopyright Google LLC. See LICENSE.googlesql.\n' +
    'Modified by execute_query_ext: build visibility, lexer observation, CLI and Web integration.',
    'Highlight.js 10.7.3\n' + fs.readFileSync('.tmp/highlight.LICENSE','utf8'),
  );
  for (const [name,file] of Object.entries(deps)) {
    const license = fs.readFileSync(path.join(external,file),'utf8');
    assert(license.trim(), 'Empty license: ' + name);
    sections.push(name + '\n' + license);
  }
  sections.push('Public Suffix List source\n' + fs.readFileSync(
      path.join(external, '+googlesql_http_archive_deps+org_publicsuffix/public_suffix_list.dat'), 'utf8'));
}
fs.writeFileSync(process.argv[2], sections.join('\n----------------------------------------\n\n'));
