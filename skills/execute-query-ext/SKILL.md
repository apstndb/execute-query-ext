---
name: execute-query-ext
description: Compare GoogleSQL tokenization, GetParseTokens, parser input and Spanner Emulator DDL tokens, syntax trees and protobufs with execute_query_ext. Use for local lexer or parser discrepancies, not to establish database service support.
---

# Compare GoogleSQL lexer stages and Spanner Emulator DDL

1. **Pin the environment and minimal control:** Record `execute_query_ext --version`. Pair one minimal input with a single-boundary control (for example, `123.abc` vs. `123. abc`) while holding `--product_mode`, `--enabled_language_features`, and `--sql_mode` fixed. Pass exact bytes via stdin (`-`) or `--sql_file=PATH` when CR/LF or non-ASCII bytes matter. Treat SQL inputs and traces as potentially sensitive.

```sh
execute_query_ext --mode=lex --lexer_stage=raw,public,attached 'SELECT 123.abc'
execute_query_ext --mode=lex --lexer_stage=public,attached --lexer_jsonl 'SELECT 18446744073709551616'
```

2. **Select and interpret stages:**
   - `raw`: generated `Lexer::Next` tokens (splits `123.abc` into `123`, `.`, `abc`, whereas `attached` sees `123.` and `abc`).
   - `public` / `public_comments`: `GetParseTokens` without or with comments; also validates literals (rejects `18446744073709551616` while `attached` parses it—neither proves evaluation will succeed).
   - `attached`: tokens consumed by a separate direct parser on the original bytes. Use `--sql_mode=expression` for expressions or `--sql_mode=script` for multiple statements; a parse error may stop early.
   - `image`: `GetImage()` reconstruction preserving adjacency and replacing each gap between tokens with one space (not original source text).
   - **Compare all layers:** omit `--lexer_stage` to inspect all 11 stages; compare `stream` vs. `provider`, then `tokenizer` / `statement` / `standalone_provider` / `keep` vs. `attached`.

3. **Verify JSONL status and byte spans:**
   - Compare zero-based, half-open `[start, end)` byte offsets and `hex`, not character columns or C-escaped `image`.
   - Use `--lexer_jsonl` with `--mode=lex` alone. Check process exit `0` **and** each stage's final `ok` boolean: a stage rejection is data (`ok: false`), whereas a missing status record is inconclusive.
   - When diagnosing statement splitting, run `--mode=parse` separately because ordinary CLI modes split statements via `GetParseTokens` and can fail before reaching the parser.

4. **For Spanner DDL**, keep `spanner_ddl_inspector` beside `execute_query_ext`. Pass one statement without a trailing semicolon (up to 1 MiB). Use the default `--output_mode=box` and omit `--lexer_jsonl`. The JavaCC scanner, JJTree parser and `DDLStatement` builder are separate `--mode` values, not GoogleSQL lexer stages. In this example, `STRING(-1)` parses but fails protobuf conversion. Compare with `STRING(- 1)` and `STRING(1)`.
   - A timeout (10 seconds) or trace size failure (at most 16 MiB per mode) is not a syntax rejection. Retry with a smaller example.

```sh
execute_query_ext --mode=lex,spanner_ddl_lex,spanner_ddl_parse,spanner_ddl_proto \
  --lexer_stage=raw 'CREATE TABLE T (K INT64, V STRING(-1)) PRIMARY KEY (K)'
```

5. **Report the evidence:** Give both pinned versions, flags, the first differing stage or mode, and any diagnostic. For tokens, include kind, byte range and `hex`; for trees, the node and byte range; for protobufs, the relevant field and value. Distinguish local observations from actual schema updates or query execution. Cite independent runtime evidence or mark service behavior unverified.
