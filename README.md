# execute_query_ext

Compare [GoogleSQL](https://github.com/google/googlesql) lexer stages with Spanner Emulator DDL tokens, syntax trees, and protobufs. `execute_query_ext` adds `--mode=lex` and three [DDL modes](#inspect-spanner-ddl) to the upstream CLI and Web UI without replacing `execute_query` on your `PATH`. The bundled `spanner_ddl_inspector` runs the Emulator parser locally.

Different GoogleSQL layers do not see the same tokens. On `SELECT 123.abc`, the generated raw lexer splits `123.abc` into three tokens (`123`, `.`, `abc`), whereas `GetParseTokens` and the parser merge `123.` into a floating-point literal followed by `abc`:

```sh
execute_query_ext --mode=lex --lexer_stage=raw,public,attached 'SELECT 123.abc'
```

| Stage | Layer | Tokens reported for `123.abc` (byte range, kind, image) |
| --- | --- | --- |
| `raw` | Generated `Lexer::Next` | `7:10` `DECIMAL_INTEGER_LITERAL` `123`, `10:11` `DOT` `.`, `11:14` `IDENTIFIER` `abc` |
| `public` | `GetParseTokens` | `7:11` `VALUE` `123.`, `11:14` `IDENTIFIER_OR_KEYWORD` `abc` |
| `attached` | Direct parser token stream | `7:11` `FLOATING_POINT_LITERAL` `123.`, `11:14` `IDENTIFIER` `abc` |

Compare GoogleSQL `2026.12.3` with the [Spanner Emulator DDL inspector](#inspect-spanner-ddl) (`1.5.63`) locally. Neither parser verifies service support or applies schema changes.

## Install the CLI and optional skill

> **Pre-release status:** No release has been published yet. Until the first release is tagged, [build from source](#build-from-source).

Once a version is published, add it to your project's `mise.toml`. The example below targets the planned first release candidate (`0.20261203.0-rc.1`); omit `prerelease = true` for a regular release:

```toml
[tools]
"packslip:github.com/apstndb/execute-query-ext" = { version = "0.20261203.0-rc.1", workflow = "ci.yml", prerelease = true }
```

```sh
mise install
mise exec -- execute_query_ext --version
mise skills sync --dir .agents/skills
```

- The [packslip backend](https://mise.jdx.dev/dev-tools/backends/packslip.html) verifies the Sigstore release signature and archive checksums before installing `execute_query_ext` and `spanner_ddl_inspector` together.
- `mise skills sync` links active tool skills, including [execute-query-ext](skills/execute-query-ext/SKILL.md). Re-run it after changing versions, and do not add a separate skill pin.
- Release archives target `darwin-arm64` (macOS arm64), `linux-amd64`, and `linux-arm64`. The macOS executable is not notarized with an Apple Developer ID; the packslip signature authenticates the release archive.

## Build from source

Building from source requires `mise`, Git, C/C++ platform build tools, a local JDK for JavaCC, and `tzdata` on a target build host (`macos-arm64`, `linux-x64`, or `linux-arm64`). Review and trust `mise.toml` before running tasks. `mise.lock` pins Bazelisk, Node, `actionlint`, Arbitre, `gh`, `regctl`, and `packslip`, but not the JDK.

The build uses two workspaces with Bazel `9.3.2`. [upstream.txt](upstream.txt) pins GoogleSQL `2026.12.3` in `.tmp/upstream`; [emulator.txt](emulator.txt) pins Spanner Emulator `1.5.63` in `.tmp/emulator`. If a pin changes, move the corresponding workspace aside before rebuilding. Changes to `patches/` also require a fresh `.tmp/upstream`. Keep `bin/execute_query_ext` and `bin/spanner_ddl_inspector` together.

```sh
mise install --locked
mise run ci:lint     # Check the workflow with actionlint and Arbitre
mise run ci:preview  # Preview the pull request matrix without running jobs
mise run ci        # Native archive
# Or, on Linux with Docker, run this instead of the command above:
mise run ci-linux  # Native archive and Docker image
# Optional: check normal CLI output against the matching upstream executable.
UPSTREAM_EXECUTE_QUERY=/path/to/execute_query mise run test
```

- Set `JOBS=<N>` to override Bazel build parallelism.
- Set `EQEXT_OPT=1` for an optimized (`-c opt`) local build (tag builds enable `-c opt` automatically).
- `mise run ci` lints the workflow and scripts, runs offline release tests, validates the CLI, Web UI, and reference token corpus, verifies offline packslip signing with a disposable unlogged key, and writes the native archive plus `SHA256SUMS` under `dist/<platform>/`.
- On native Linux hosts with Docker (`docker save --platform` required), `mise run ci-linux` also builds, smoke-tests, and saves a non-root container tarball (`execute_query_ext-<platform>.docker.tar.gz`):

```sh
platform=linux-amd64  # or linux-arm64
cd "dist/$platform"
shasum -a 256 -c SHA256SUMS
docker load -i "execute_query_ext-$platform.docker.tar.gz"
# Substitute the loaded image tag. Publish only to host loopback.
docker run --rm -e EQEXT_LISTEN_ALL=1 -p 127.0.0.1:8080:8080 IMAGE --web
```

See [Releases](#releases) for the GitHub Actions matrix and tag-push publication pipeline.

## Inspect SQL and compare lexer stages

From the repository root after building:

```sh
bin/execute_query_ext --mode=lex 'SELECT 123.abc'
bin/execute_query_ext --mode=lex,parse,analyze,execute --lexer_stage=raw,attached 'SELECT 123.abc'
bin/execute_query_ext --mode=lex --lexer_jsonl --sql_file=sample.sql
bin/execute_query_ext --mode=lex --lexer_stage=public,attached 'SELECT 18446744073709551616'
bin/execute_query_ext --web --port=8080
```

### Lexer options

| Option | Default | Effect |
| --- | --- | --- |
| `--mode=lex` | `execute` if omitted | Inspect the full input before statement splitting. Alone, it does not analyze or execute SQL; combine modes (such as `--mode=lex,parse`) to run the ordinary CLI afterward. |
| `--lexer_stage=raw,attached` | `all` | Run independent probes in the given order. Use exact comma-separated names without spaces, or `all` alone. Does not select `--mode=lex` on its own. |
| `--lexer_jsonl` | off | Emit CLI JSON Lines. Requires `--mode=lex` alone; leave `--output_mode=box` for all lexer modes, including JSON Lines. |
| `--sql_mode` | `query` | Select the direct parser for `attached`: `query` (default; one SQL statement), `expression`, or `script` (multi-statement script). Does not turn standalone token probes into parsers. |

### Where the probes sit in GoogleSQL

The 11 stages are separate reads of the input, not sequential compiler passes. In [GoogleSQL 2026.12.3](https://github.com/google/googlesql/blob/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e/googlesql/parser/googlesql.tm), `raw` calls the generated scanner directly. The other probes use its [`GoogleSqlTokenizer` stream wrapper](https://github.com/google/googlesql/blob/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e/googlesql/parser/tokenizer.cc#L45-L65) (`stream`) and branch from there:

```text
SQL bytes
  `-> Lexer::Next (raw)
        `-> GoogleSqlTokenizer (stream)
              |-- LookaheadTransformer (tokenizer / statement)
              |-- LookaheadTransformer -> public API conversion
              |     |-- public / public_comments
              |     `-- image (tool reconstruction)
              `-- TokenProvider (provider)
                    |-- LookaheadTransformer (standalone_provider / keep)
                    `-- [optional MacroExpander]
                          -> LookaheadTransformer <---- parser state
                          -> TextMapperLexerAdapter (attached)
                          -> parser -> parse tree
```

- [`GetParseTokens`](https://github.com/google/googlesql/blob/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e/googlesql/public/parse_tokens.cc#L249-L292) runs tokenizer-mode lookahead, maps internal kinds to public categories, and converts literal values; the parser does not consume its output. `image` is this tool's reconstruction, not a GoogleSQL parsing step.
- [`ParseInternal`](https://github.com/google/googlesql/blob/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e/googlesql/parser/parser_internal.cc#L588-L620) uses [`TokenProvider`](https://github.com/google/googlesql/blob/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e/googlesql/parser/macros/token_provider.cc#L36-L48) and connects parser state back to `LookaheadTransformer`—for example, [checking whether a type template is open](https://github.com/google/googlesql/blob/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e/googlesql/parser/lookahead_transformer.cc#L1443-L1468). `attached` records successful adapter reads, including tokens requested for lookahead. Its [default parser options](https://github.com/google/googlesql/blob/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e/googlesql/parser/parser.h#L71-L74) disable macro expansion.
- Compare `tokenizer` and `statement` to isolate [lookahead mode](https://github.com/google/googlesql/blob/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e/googlesql/parser/lookahead_transformer.cc#L457-L509), or `statement` and `standalone_provider` to swap the token stream in statement mode. Neither has parser feedback: on `SELECT )`, `statement` ends with `OK`, while `attached` reports a syntax error. Use `keep` (internal) or `public_comments` (public) to retain comments.

Why can `--mode=parse` fail when `attached` succeeds? In default `--sql_mode=query`, `execute_query` [uses `GetParseTokens` to find statement boundaries](https://github.com/google/googlesql/blob/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e/googlesql/tools/execute_query/execute_query_tool.cc#L2202-L2214) [before parsing](https://github.com/google/googlesql/blob/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e/googlesql/tools/execute_query/execute_query_tool.cc#L2285-L2303), rejecting the oversized integer above while the direct parser accepts its syntax. Separately, the [analyzer](https://github.com/google/googlesql/blob/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e/googlesql/tools/execute_query/execute_query_tool.cc#L1173-L1181) resolves names and types against a catalog; a successful parse does not imply successful analysis or execution.

For a concrete example of [parser feedback](https://github.com/google/googlesql/blob/0a80a3b976a6e2e3f892ed615e63ee9c72ea8a3e/googlesql/parser/lookahead_transformer.cc#L946-L953), compare the same two bytes in two contexts:

| Input | `statement` | `attached` |
| --- | --- | --- |
| `SELECT 8 >> 1` | `KW_SHIFT_RIGHT` | `KW_SHIFT_RIGHT` |
| `SELECT CAST(NULL AS ARRAY<STRUCT<x INT64>>)` | `KW_SHIFT_RIGHT` | `GT`, `GT` (two type closers) |

## Inspect Spanner DDL

Clear **Execute** in the Web UI and select **Spanner DDL tokens**, **Spanner DDL tree**, or **Spanner DDL proto**. Select **Lexer** too for a side-by-side comparison. The CLI equivalents are independent modes, not GoogleSQL lexer stages:

```sh
bin/execute_query_ext --mode=lex,spanner_ddl_lex,spanner_ddl_parse,spanner_ddl_proto \
  --lexer_stage=raw 'CREATE TABLE T (K INT64, V STRING(-1)) PRIMARY KEY (K)'
```

| Mode | Local observation | Result for the example |
| --- | --- | --- |
| `spanner_ddl_lex` | JavaCC token manager; whitespace and comments are skipped | One signed integer token at bytes `34:36`; GoogleSQL splits the minus and integer |
| `spanner_ddl_parse` | JJTree syntax tree before conversion | Accepts the length; try `- 1` instead to see a syntax error |
| `spanner_ddl_proto` | Emulator `ParseDDLStatement` including the protobuf builder | Rejects the negative length; try `STRING(1)` for a text-format protobuf |

Pass one statement without a trailing semicolon (up to 1 MiB). DDL modes use the same CLI and Web inputs as GoogleSQL and require the default `--output_mode=box`. GoogleSQL language settings, `--sql_mode`, and `--lexer_stage` do not change how the Emulator parses DDL. The probes need no catalog, credentials, or Emulator server. They do not analyze embedded queries or validate schemas.

Each DDL mode has a 10-second timeout and a 16 MiB output limit, or less if the host imposes a lower file-size limit. A dense token trace can exceed that limit even for input under 1 MiB. Reduce the example if the helper reports a resource-limit error.

## GoogleSQL stage reference

Select stages with `--lexer_stage=<list>` (comma-separated, default `all`):

| Stage(s) | GoogleSQL layer | What it shows |
| --- | --- | --- |
| `raw` | `parser::Lexer::Next` | Raw generated scanner tokens; reports `INVALID_TOKEN` only, without tokenizer override diagnostics. |
| `stream`, `provider` | `GoogleSqlTokenizer`, `macros::TokenProvider` | Base token stream and unexpanded macro token provider before parser lookahead. |
| `tokenizer`, `statement` | `LookaheadTransformer` over `GoogleSqlTokenizer` | Standalone lookahead in `kTokenizer` mode vs. `kStatement` mode (merges tokens such as `123` + `.` into `FLOATING_POINT_LITERAL`). |
| `standalone_provider`, `keep` | `LookaheadTransformer` over `TokenProvider` | Lookahead over `TokenProvider` in `kStatement` mode (`standalone_provider`) and `kTokenizerPreserveComments` mode (`keep`). |
| `public`, `public_comments` | `GetParseTokens` | Public token API without or with comments; also validates literal values (for example, rejecting `18446744073709551616` while `attached` parses it). |
| `image` | `GetParseTokens` (`GetImage`) | Reconstructed SQL string that preserves adjacent tokens and turns each gap between tokens into a single space. |
| `attached` | Direct `ParseStatement` / `ParseExpression` / `ParseScript` | Tokens actually consumed by a separate direct parser run on the original input with the active language options (not a trace of later analyzer calls). Use `--sql_mode=expression` for expressions or `--sql_mode=script` for multi-statement input. |

## Output formats, Web UI, and input fidelity

- **Text output:** Each inspection prints its stage or mode in brackets, the trace, and a final `OK` or `ERROR: <escaped diagnostic>` line. Token rows contain tab-separated `start:end`, `kind`, C-escaped `image`, and lowercase `hex`. The `image` stage shows reconstructed SQL instead. DDL trees show indented nodes and spans; the proto mode prints a text-format `DDLStatement`. Byte ranges are zero-based and half-open `[start, end)`.
- **JSON Lines (`--mode=lex --lexer_jsonl`):** Requires `--mode=lex` alone with the default `box` writer; `--web` is incompatible. Emits token objects (`stage`, `kind`, `start`, `end`, `image`, `hex`, or `sql_escaped` and `hex` for `image`) followed by one status object per stage (`{"stage":...,"ok":true|false,"error":...}`).
- **Probe errors vs. exit status:** With only `lex` or Spanner DDL modes selected, a rejected statement is data (exit status `0`). A lexer can emit error tokens and still report `OK` if scanning finished. Invocation failures such as a missing DDL helper exit non-zero. Adding an ordinary GoogleSQL mode (such as `--mode=lex,parse`) runs it afterward; statement splitting via `GetParseTokens` can still fail even when `attached` succeeds.
- **Byte-exact input:** Use CLI stdin (`-`) or `--sql_file` for byte-exact input. Browser forms may normalize line endings. The upstream Web handler also replaces nonbreaking spaces and bare `0xA0` bytes with spaces, even within UTF-8 sequences such as `à` (`C3 A0`).
- **Web UI (`--web`):** Open http://127.0.0.1:8080/, select **Lexer** or any **Spanner DDL** modes, and clear **Execute** for inspection only. The server binds to `127.0.0.1` by default (`EQEXT_LISTEN_ALL=1` restores upstream all-interface binding; the server is unauthenticated local tooling). Highlight.js assets are bundled offline in the binary with no CDN requests.

See [DESIGN.md](DESIGN.md) for the workspace injection and patch boundary.

## Releases

An Emulator-only update increments the extension revision. Check `--version` for both pinned source revisions; the tag encodes only the GoogleSQL version and extension revision.

> **Maintainer reference:** No stability or backward-compatibility contract applies to `v0` pre-releases or regular releases.

The configured GitHub Actions workflow (`ci.yml`) defines native build jobs for `darwin-arm64` (`macos-15`), `linux-amd64` (`ubuntu-24.04`), and `linux-arm64` (`ubuntu-24.04-arm`), cancelling superseded pull-request runs and retaining build artifacts for seven days. Both `ci` and `ci-linux` run `ci:lint` (`actionlint` plus Arbitre's `pedantic` profile). Pull requests, pushes to `main`, and manual dispatches only build and test; only a matching `v0.*` tag push to `apstndb/execute-query-ext` can run the publication job after all three platform builds pass.

Release tags follow `v0.YYYYMMRR.N`, encoding the pinned GoogleSQL version in `upstream.txt` with zero-padded month and release numbers followed by the extension revision (for example, `v0.20261203.0` for GoogleSQL `2026.12.3`). Pre-releases append `-alpha.N`, `-beta.N`, or `-rc.N` (`N >= 1`), ordered `alpha < beta < rc < regular` within the same revision.

```sh
mise run release:preview -- v0.20261203.0-rc.1  # Targets and notes
mise run release:notes -- v0.20261203.0-rc.1    # Markdown body only
```

Both commands run offline with installed tools. For the planned initial RC (`v0.20261203.0-rc.1`) and initial regular release (`v0.20261203.0`), offline previews assume no prior release baseline and show placeholders for the OCI index digest; at publication, the first release without a baseline in each track uses built-in highlights, while later pre-releases compare against the previous published release and regular releases compare against the previous regular release (drafts are never comparison baselines).

- `mise run release:test`: exercises offline archive verification, OCI index assembly, tag ordering, and simulated publication.
- `mise run release:prepare`: verifies unmerged CI artifacts downloaded under `artifacts/execute-query-ext-<platform>/` (checksums, `GOOGLESQL_COMMIT`, `EMULATOR_COMMIT`, `VERSION`, bundled `SKILL.md`, and Linux OCI platforms) and stages release assets in `dist/release-*/` without network calls.
- `mise run release:publish` (tag job only): runs `prepare`, rejects duplicate tags and rollbacks across GitHub Releases and GHCR, signs the three native archives via Sigstore OIDC (`packslip.sigstore.json`), verifies the OIDC bundle, creates a draft GitHub release with the archives, `packslip.sigstore.json`, and combined `SHA256SUMS`, pushes the multi-platform OCI index (for example, `ghcr.io/apstndb/execute-query-ext:0.20261203.0`), re-verifies the remote tag SHA and digest, and publishes the draft. Only regular releases update GitHub Latest and GHCR `latest`; pre-releases such as `v0.20261203.0-rc.1` publish only their versioned tag.

Cross-service publication is not atomic. If interrupted, inspect the draft release, uploaded assets, and GHCR digests before recovering; never retag a published version, and if only the `:latest` promotion failed, copy the verified release digest separately.
