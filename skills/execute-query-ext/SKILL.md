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

   Record the effective settings with `execute_query_ext --show_language_options` and the same language flags, without SQL. Disabling features does not disable optional keyword reservations. To compare with a parser that reserves none, try `--enabled_language_features=NONE --reserved_keywords=NONE`. Use `--reserved_keywords=NONE,+QUALIFY` to isolate one difference.

2. **Select and interpret stages:**
   - `raw`: generated `Lexer::Next` tokens (splits `123.abc` into `123`, `.`, `abc`, whereas `attached` sees `123.` and `abc`).
   - `public` / `public_comments`: `GetParseTokens` without or with comments; also validates literals (rejects `18446744073709551616` while `attached` parses it—neither proves evaluation will succeed).
   - `attached`: tokens consumed by a separate direct parser on the original bytes. Use `--sql_mode=expression` for expressions or `--sql_mode=script` for multiple statements; a parse error may stop early.
   - `image`: `GetImage()` reconstruction preserving adjacency and replacing each gap between tokens with one space (not original source text).
   - **Compare all layers:** omit `--lexer_stage` to inspect all 11 stages; compare `stream` vs. `provider`, then `tokenizer` / `statement` / `standalone_provider` / `keep` vs. `attached`.

3. **Verify JSONL status and byte spans:**
   - Compare zero-based, half-open `[start, end)` byte offsets and `hex`, not character columns or C-escaped `image`.
   - Use `--lexer_jsonl` with `--mode=lex` alone. Check process exit `0` **and** each stage's final `ok` boolean: a stage rejection is data (`ok: false`), whereas a missing status record is inconclusive.
   - For independent inputs, send one JSON object per line (2 MiB maximum) with exactly one string `id` (up to 256 bytes) and one `sql_base64` (standard padded base64, up to 1 MiB decoded). Match `begin` and `end` by one-based frame number. An `invalid_request` ends that frame without a `begin`. Offsets restart for each input.
   - `--lexer_ranges` omits text, hex and diagnostics, but IDs, token kinds and sizes remain visible. Use opaque IDs. The `image` stage returns only status in this mode.
   - Use `--inspection_jsonl` with parse or DDL modes, not execution. Check each stage's final `ok`, not just the exit code. In query mode, `GetParseTokens` can stop splitting after a literal error, so later statements may be missing even with a final `ok: false`.

```sh
printf '%s\n' '{"id":"one","sql_base64":"U0VMRUNUIDE="}' | \
  execute_query_ext --mode=lex --lexer_jsonl --lexer_ranges --input_format=jsonl --lexer_stage=public -
execute_query_ext --mode=parse --inspection_jsonl 'SELECT 1; SELECT ; SELECT 2;'
```

4. **For Spanner DDL**, keep `spanner_ddl_inspector` beside `execute_query_ext`. Pass one statement without a trailing semicolon (up to 1 MiB). Use the default `--output_mode=box` and omit `--lexer_jsonl`. The JavaCC scanner, JJTree parser and `DDLStatement` builder are separate `--mode` values, not GoogleSQL lexer stages. In this example, `STRING(-1)` parses but fails protobuf conversion. Compare with `STRING(- 1)` and `STRING(1)`.
   - A timeout (10 seconds) or trace size failure (at most 16 MiB per mode) is not a syntax rejection. Retry with a smaller example.

```sh
execute_query_ext --mode=lex,spanner_ddl_lex,spanner_ddl_parse,spanner_ddl_proto \
  --lexer_stage=raw 'CREATE TABLE T (K INT64, V STRING(-1)) PRIMARY KEY (K)'
```

5. **Report the evidence:** Give both pinned versions, flags, the first differing stage or mode, and any safe diagnostic. For tokens, include kind and byte range; include `hex` only when available and safe to share. For trees, give the node and byte range; for protobufs, the relevant field and value. Distinguish local observations from actual schema updates or query execution. Cite independent runtime evidence or mark service behavior unverified.
