#!/usr/bin/env bash
# A second workspace keeps the emulator's GoogleSQL patches out of execute_query.
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd -P)
read -r version pin bazel < "$root/emulator.txt"
src="$root/.tmp/emulator"
mkdir -p "$root/.tmp" "$root/bin"
if [[ ! -e "$src" ]]; then
  git clone --depth 1 --branch "v$version" https://github.com/GoogleCloudPlatform/cloud-spanner-emulator.git "$src"
fi
cd "$src"
if [[ "$(git rev-parse HEAD)" != "$pin" || "$(<.bazelversion)" != "$bazel" ]] || ! git diff --quiet HEAD --; then
  echo "Unexpected Emulator revision or tracked edits under $src" >&2
  exit 1
fi
source "$root/ci-cache.sh"
dest="$root/bin/spanner_ddl_inspector"
license="$root/.tmp/ddl-googlesql.LICENSE"
cache="$root/.tmp/ci-cache/ddl"
if cache_enabled && [[ ${EQEXT_DDL_HIT:-} == true && -s "$cache/inspector" && -s "$cache/LICENSE" ]] &&
   (cd "$cache" && shasum -a 256 -c SHA256SUMS); then
  echo "Reusing the cached DDL inspector and its GoogleSQL license"
  install -m 755 "$cache/inspector" "$dest"
  install -m 644 "$cache/LICENSE" "$license"
  exit 0
fi
# Build in a project-owned package, inside the upstream visibility boundary.
mkdir -p eqext
install -m 644 "$root/ddl/BUILD.bazel" "$root/ddl/main.cc" eqext/
flags=(--jobs="${JOBS:-3}" --show_progress_rate_limit=12 --repo_env=GOWORK=off
       --cxxopt=-std=c++20 --host_cxxopt=-std=c++20)
if [[ "${GITHUB_REF:-}" == refs/tags/v0.* || "${EQEXT_OPT:-0}" == 1 ]]; then
  flags+=(-c opt)
fi
configure_cache ddl
if [[ "$(uname -s)" == Linux ]]; then
  flags+=(--dynamic_mode=off)
fi
# The server .bazelrc selects Linux-only linker flags and tcmalloc.
export USE_BAZEL_VERSION="$bazel" DO_NOT_TRACK=1
bazelisk --ignore_all_rc_files --output_base="$root/.tmp/ddl-bazel" build "${flags[@]}" //eqext:spanner_ddl_inspector
install -m 644 "$root/.tmp/ddl-bazel/external/googlesql+/LICENSE" "$license"
install -m 755 bazel-bin/eqext/spanner_ddl_inspector "$dest.new"
if [[ "$(uname -s)" == Darwin ]]; then
  strip -S -x "$dest.new"
else
  strip --strip-unneeded "$dest.new"
fi
mv "$dest.new" "$dest"
if cache_enabled; then
  mkdir -p "$cache"
  install -m 755 "$dest" "$cache/inspector"
  install -m 644 "$license" "$cache/LICENSE"
  (cd "$cache" && shasum -a 256 inspector LICENSE > SHA256SUMS)
fi
