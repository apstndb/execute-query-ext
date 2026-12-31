#!/usr/bin/env bash
set -euo pipefail
source ./ci-cache.sh
root="$PWD"
EQEXT_OPT=0
EQEXT_CACHE=true
GITHUB_REF=refs/heads/main
flags=(build)
configure_cache ddl
[[ ${flags[*]} == "build --repository_cache=$root/.tmp/ci-cache/repo" ]]
configure_cache google
[[ ${flags[*]} == *"--disk_cache=$root/.tmp/ci-cache/disk "* ]]

unset EQEXT_CACHE
flags=(build)
configure_cache google
[[ ${flags[*]} == build ]]
EQEXT_CACHE=false
for target in ddl google; do
  flags=(build)
  configure_cache "$target"
  [[ ${flags[*]} == "build --disk_cache= --repository_cache=" ]]
done

# Even a mistakenly enabled cache must not affect a release or prerelease.
EQEXT_CACHE=true
for GITHUB_REF in refs/tags/v0.20261203.0 refs/tags/v0.20261203.0-rc.1 refs/heads/main; do
  if [[ $GITHUB_REF == refs/heads/main ]]; then EQEXT_OPT=1; fi
  if cache_enabled; then exit 1; fi
  for target in ddl google; do
    flags=(build)
    configure_cache "$target"
    [[ ${flags[*]} == "build --disk_cache= --repository_cache=" ]]
  done
done
