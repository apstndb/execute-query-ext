#!/usr/bin/env bash
set -euo pipefail
source ./ci-cache.sh

case "$1" in
  ddl) hit=${EQEXT_DDL_HIT:-} ;;
  google) hit=${EQEXT_GOOGLE_HIT:-} ;;
  *) exit 2 ;;
esac
if cache_enabled && [[ $hit == true ]]; then
  node ci-parts.cjs verify "$1"
  echo "Verified finished binary cache hit: $1"
  if [[ -n ${EQEXT_LOG_DIR:-} ]]; then
    mkdir -p "$EQEXT_LOG_DIR"
    echo "Verified finished binary cache hit: $1" > "$EQEXT_LOG_DIR/$1.log"
  fi
  if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
    echo "- $1: verified finished binary cache hit; Bazel skipped." >> "$GITHUB_STEP_SUMMARY"
  fi
else
  mise run "build:$1"
  node ci-parts.cjs stage "$1"
fi
