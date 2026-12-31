# Sourced by both Bazel builds. Local builds keep their normal Bazel defaults.
run_bazel() {
  local part=$1
  shift
  if [[ -n ${EQEXT_LOG_DIR:-} ]]; then
    node "$root/build-log.cjs" "$part" bazelisk "$@"
  else
    bazelisk "$@"
  fi
}

cache_enabled() {
  [[ ${EQEXT_CACHE:-} == true && ${GITHUB_REF:-} != refs/tags/* && ${EQEXT_OPT:-0} != 1 ]]
}

configure_cache() {
  if cache_enabled; then
    flags+=(--repository_cache="$root/.tmp/ci-cache/repo")
    if [[ $1 == google ]]; then
      flags+=(--disk_cache="$root/.tmp/ci-cache/disk" --experimental_disk_cache_gc_max_size=6G)
    fi
  elif [[ ${EQEXT_CACHE:-} == false || ${GITHUB_REF:-} == refs/tags/* || ${EQEXT_OPT:-0} == 1 ]]; then
    flags+=(--disk_cache= --repository_cache=)
  fi
}
