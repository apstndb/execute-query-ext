# execute_query_ext

Keep the GoogleSQL extension and Emulator DDL helper in separate Bazel workspaces and processes.
Do not edit a user's upstream clones, install into PATH, or commit generated files.
Run `mise run ci` for the native archive or `mise run ci-linux` for both archives on Linux with Docker.
Keep build logic in mise tasks. Regenerate mise.lock with `mise lock --platform linux-x64,linux-arm64,macos-arm64`.
Keep traces per request, before statement splitting. Keep byte offsets zero-based and end-exclusive.
Use loopback only for Web tests and stop the test server on exit.
