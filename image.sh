#!/usr/bin/env bash
set -euo pipefail
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) platform=linux-amd64 ;;
  Linux-aarch64) platform=linux-arm64 ;;
  *) echo "The image task requires a native Linux build" >&2; exit 1 ;;
esac

stage=".tmp/package/$platform"
out="dist/$platform"
image="execute-query-ext:ci-$(git -C .tmp/upstream rev-parse HEAD)-$platform"
docker build --file Dockerfile --tag "$image" "$stage"
docker run --rm --network none "$image" > .tmp/container-version.txt
cmp "$stage/VERSION" .tmp/container-version.txt

# Compare the packaged entrypoint with the tested executable, including SQL execution.
args=(--mode=lex,execute --lexer_stage=raw,attached 'SELECT 123.abc')
bin/execute_query_ext "${args[@]}" > .tmp/native.txt
docker run --rm --network none "$image" "${args[@]}" > .tmp/container.txt
cmp .tmp/native.txt .tmp/container.txt
docker run --rm --network none "$image" --mode=spanner_ddl_proto 'DROP TABLE T' > .tmp/container-ddl.txt
grep -Fq 'drop_table' .tmp/container-ddl.txt

# Bind only to host loopback. The server must accept traffic on the container interface.
cid=$(docker run -d --rm -e EQEXT_LISTEN_ALL=1 -p 127.0.0.1::8080 "$image" --web --port=8080)
cleanup() { docker stop -t 2 "$cid" >/dev/null || true; }
trap cleanup EXIT
addr=$(docker port "$cid" 8080/tcp)
# Docker can accept a connection and reset it before the Web server is ready.
# This probe only executes SELECT 1, so retrying the POST is safe.
curl -fsS --retry 10 --retry-all-errors --max-time 10 --retry-max-time 30 \
  --data-urlencode 'query=SELECT 1' -d 'sql_mode=query&mode=lex&mode=execute' \
  "http://$addr/" -o .tmp/container.html
grep -Fq '<summary>attached</summary>' .tmp/container.html
grep -Fq 'class="output executed"' .tmp/container.html
cleanup
trap - EXIT

archive="execute_query_ext-$platform.docker.tar.gz"
docker save --platform "linux/${platform#linux-}" "$image" | gzip -1 > "$out/$archive"
cd "$out"
shasum -a 256 "$archive" >> SHA256SUMS
shasum -a 256 -c SHA256SUMS
