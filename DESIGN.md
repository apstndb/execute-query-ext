# Build and integration boundary

## Workspace and upstream pin

- GoogleSQL `2026.12.3` at [0a80a3b9](https://github.com/google/googlesql/tree/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e) (`upstream.txt`, Bazel `9.3.2`) remains the Bazel workspace root so upstream module overrides, C++ toolchains, ICU data, and Web assets are reused without editing `MODULE.bazel` or global Bazel configuration.
- `build.sh` clones the pinned tag into `.tmp/upstream`, verifies both the commit SHA and `.bazelversion` against `upstream.txt`, validates the applied patch set through an isolated Git index (`.tmp/verify-index`), and mounts `extension/` via `--inject_repository=eqext=.../extension` (`@//` labels in `extension/BUILD.bazel` resolve back to the GoogleSQL root).

## Patch set and observation model

- [Visibility](patches/01-visibility.patch): preserves existing visibility lists and grants `@eqext//:__pkg__` access only to four internal parser targets (`tm_lexer`, `parser`, `tokenizer`, `lookahead_transformer`) plus `googlesql/parser/macros:token_provider`.
- [Integration](patches/02-integration.patch): registers `ToolMode::kLex` (`--mode=lex`), `--lexer_stage`, and `--lexer_jsonl` before statement splitting; records tokens yielded by `TextMapperLexerAdapter` through a scoped `thread_local` RAII observer (`extension/lex_observer.h`) safe across concurrent Web worker threads and nested parses; restricts default `--web` binding to `127.0.0.1` (`EQEXT_LISTEN_ALL=1` restores all-interface binding); and routes CLI and HTML traces through `ExecuteQueryWriter` and `ExecuteQueryWebWriter`.
- [Inspector](extension/lexer.cc): runs each requested stage independently without global tokenizers or stream redirection, emitting zero-based half-open `[start, end)` byte spans alongside C-escaped images and lossless hex. Stage rejections are recorded as data rather than suppressing later stages; macro expansion, catalogs, statement splitting, and query execution stay upstream responsibilities.
- [Distribution](patches/03-distribution.patch): wires `kExtensionVersion` (`ext_version.h`) into `--version` and swaps `page_template.html` for `offline_template.html`, which `assets.cjs` builds from SHA-512-pinned Highlight.js `10.7.3` `data:` URLs. Match upstream to preserve the syntax tree spans used for hover highlighting. Re-test normal and mixed modes whenever rebasing the patches.

## CLI-only probes

- [CLI options](patches/05-cli.patch) separates reservable keywords from feature selection and exposes the effective language options. [ReadRequests](extension/requests.cc) bounds each JSONL frame before decoding it, then sends each accepted input through the lexer independently. Streaming rows avoids buffering the entire trace, but individual GoogleSQL stages can still materialize tokens. Ranges-only output omits token text, not IDs or structural information.
- [Structured outcomes](patches/06-outcomes.patch) reports parse roots and stage status without executing SQL. Query mode retains the upstream statement splitter: a tokenization error can prevent later statements from reaching the parser. DDL modes inspect the original unsplit input. Rejection is a result; output failures must fail the command.

## Emulator DDL boundary

- [Emulator 1.5.63](https://github.com/GoogleCloudPlatform/cloud-spanner-emulator/tree/660a58a8d0f9f8440386bed475271fce0301d9cf) depends on its own [patched GoogleSQL 2026.11.3](https://github.com/GoogleCloudPlatform/cloud-spanner-emulator/blob/660a58a8d0f9f8440386bed475271fce0301d9cf/MODULE.bazel#L235-L245). Linking both dependency graphs into one binary risks symbol and protobuf registration conflicts. [build-ddl.sh](build-ddl.sh) checks the pin in `emulator.txt`, copies [ddl/](ddl/) into a new package in the disposable Emulator workspace and builds just the inspector. No Emulator server is needed.
- [DDL integration](patches/04-spanner-ddl.patch) passes the unsplit statement to [InspectDDL](extension/ddl.cc) for each selected mode. It resolves the helper next to the real executable and uses anonymous files and `posix_spawn`, never a shell. The parent limits input to 1 MiB; each child has a 10-second alarm and a 16 MiB output file limit.
- [Three independent probes](ddl/main.cc) expose the JavaCC token manager, the JJTree tree before conversion, and the Emulator's `ParseDDLStatement` result. The root span ends at input size because JavaCC's EOF offset may point into the last token. A rejected statement is trace data; a failed helper is a tool error. None of these probes checks managed Spanner support.

## Packaging and release trust boundary

- Only pushes to main populate CI caches. Non-tag builds can reuse an exact-match DDL inspector and its dependency license, GoogleSQL Bazel actions, and downloaded archives. Use `disable_cache` for a clean workflow comparison. Tag builds (including prereleases) skip cache restore and save, rebuild both binaries and disable both Bazel caches.

- Every native archive bundles both executables, licenses, generated third-party notices (`notices.cjs`), `VERSION`, `GOOGLESQL_COMMIT`, `EMULATOR_COMMIT`, and the matching [skill](skills/execute-query-ext/SKILL.md). The signed `packslip` resource points into the archive (`archive:skills/execute-query-ext`), never to a mutable Git branch.
- CI build jobs test `packslip` signing offline with unlogged disposable keys (`packslip.test.cjs`). Only the tag-push job in the [Release pipeline](README.md#releases) holds write and OIDC permissions: it verifies and stages same-run CI artifacts locally without rebuilding (`release.cjs`), signs with GitHub Actions OIDC, and updates GitHub Latest and GHCR `latest` only on regular `v0` releases.
