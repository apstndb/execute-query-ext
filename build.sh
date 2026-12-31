#!/usr/bin/env bash
# Run with bash. Only .tmp/ and bin/ are build outputs.
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd -P)
base="$root/.tmp"
src="$base/upstream"
read -r version pin bazel < "$root/upstream.txt"
mkdir -p "$base" "$root/bin"
if [[ ! -e "$src" ]]; then
  git clone --depth 1 --branch "$version" https://github.com/google/googlesql.git "$src"
fi
cd "$src"
if [[ "$(git rev-parse HEAD)" != "$pin" ]]; then
  echo "Unexpected GoogleSQL revision: expected $pin" >&2
  exit 1
fi
if [[ "$(<.bazelversion)" != "$bazel" ]]; then
  echo "Bazel version does not match upstream.txt" >&2
  exit 1
fi
export USE_BAZEL_VERSION="$bazel" DO_NOT_TRACK=1
patches=("$root"/patches/*.patch)
# Patch 04 depends on 02. A single "git apply --check" would check both
# against HEAD, so preflight the series in an isolated index instead.
prepare_tree() (
  export GIT_INDEX_FILE="$base/verify-index"
  git read-tree HEAD
  for patch in "${patches[@]}"; do
    git apply --cached "$patch"
  done
)
prepare_tree
if git diff --quiet HEAD --; then
  git apply "${patches[@]}"
fi
GIT_INDEX_FILE="$base/verify-index" git diff --quiet -- || {
  echo "Unexpected edits under $src; leave it intact and use a fresh build directory." >&2
  exit 1
}
node "$root/assets.cjs"
flags=(--inject_repository="eqext=$root/extension" --repo_env=GOWORK=off
       --jobs="${JOBS:-3}" --show_progress_rate_limit=8)
if [[ "${GITHUB_REF:-}" == refs/tags/v0.* || "${EQEXT_OPT:-0}" == 1 ]]; then
  flags+=(-c opt)
fi
if [[ "$(uname -s)" == Darwin ]]; then
  flags+=(--features=-supports_start_end_lib --host_features=-supports_start_end_lib
          --host_linkopt=--ld-path=/usr/bin/ld --linkopt=--ld-path=/usr/bin/ld)
fi
if [[ "$(uname -s)" == Linux ]]; then
  flags+=(--dynamic_mode=off)
fi
source "$root/ci-cache.sh"
configure_cache google
run_bazel google --output_base="$base/bazel" build "${flags[@]}" //googlesql/tools/execute_query:execute_query
install -m 755 bazel-bin/googlesql/tools/execute_query/execute_query "$root/bin/execute_query_ext.new"
if [[ "$(uname -s)" == Darwin ]]; then
  strip -S -x "$root/bin/execute_query_ext.new"
else
  strip --strip-unneeded "$root/bin/execute_query_ext.new"
fi
mv "$root/bin/execute_query_ext.new" "$root/bin/execute_query_ext"
echo "Built $root/bin/execute_query_ext"
