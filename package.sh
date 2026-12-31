#!/usr/bin/env bash
set -euo pipefail

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) platform=darwin-arm64 ;;
  Linux-x86_64) platform=linux-amd64 ;;
  Linux-aarch64) platform=linux-arm64 ;;
  *) echo "Unsupported native build platform" >&2; exit 1 ;;
esac
if [[ "${EXPECTED_PLATFORM:-$platform}" != "$platform" ]]; then
  echo "Expected $EXPECTED_PLATFORM, built $platform" >&2
  exit 1
fi

stage=".tmp/package/$platform"
out="dist/$platform"
mkdir -p "$stage" "$out"
install -m 755 bin/execute_query_ext "$stage/execute_query_ext"
install -m 755 bin/spanner_ddl_inspector "$stage/spanner_ddl_inspector"
if [[ ${EQEXT_PARTS:-} == true ]]; then
  node ci-parts.cjs package "$stage"
else
  install -m 644 .tmp/emulator/LICENSE "$stage/LICENSE.emulator"
  install -m 644 .tmp/upstream/LICENSE "$stage/LICENSE.googlesql"
  node notices.cjs "$stage/THIRD_PARTY_NOTICES"
  git -C .tmp/upstream rev-parse HEAD > "$stage/GOOGLESQL_COMMIT"
  git -C .tmp/emulator rev-parse HEAD > "$stage/EMULATOR_COMMIT"
fi
install -m 644 LICENSE "$stage/LICENSE"
mkdir -p "$stage/skills/execute-query-ext"
install -m 644 skills/execute-query-ext/SKILL.md "$stage/skills/execute-query-ext/SKILL.md"
"$stage/execute_query_ext" --version > "$stage/VERSION"
archive="execute_query_ext-$platform.tar.gz"
COPYFILE_DISABLE=1 tar -czf "$out/$archive" -C "$stage" execute_query_ext LICENSE LICENSE.googlesql \
  spanner_ddl_inspector LICENSE.emulator EMULATOR_COMMIT \
  THIRD_PARTY_NOTICES GOOGLESQL_COMMIT VERSION skills/execute-query-ext/SKILL.md
tar -xOzf "$out/$archive" skills/execute-query-ext/SKILL.md | cmp - skills/execute-query-ext/SKILL.md
# Exercise the actual archive away from the build outputs.
unpacked=$(mktemp -d .tmp/archive-test-XXXXXXXX)
trap 'rm -f "$unpacked/execute_query_ext" "$unpacked/spanner_ddl_inspector"; rmdir "$unpacked"' EXIT
tar -xzf "$out/$archive" -C "$unpacked" execute_query_ext spanner_ddl_inspector
"$unpacked/execute_query_ext" --mode=spanner_ddl_proto 'DROP TABLE T' > .tmp/archive-ddl.txt
grep -Fq 'table_name: "T"' .tmp/archive-ddl.txt
node packslip.test.cjs "$out/$archive"
(
  cd "$out"
  shasum -a 256 "$archive" > SHA256SUMS
  shasum -a 256 -c SHA256SUMS
)
