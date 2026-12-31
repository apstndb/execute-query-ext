# Follow-up

## Before the first release

- Compare cached and uncached hosted CI on `darwin-arm64`, `linux-amd64` and `linux-arm64` at the same commit.
- Run an optimized build with `EQEXT_OPT=1` before tagging and record Linux runtime library requirements.
- Check repository tag protections (`v0.*`), GHCR package permissions, and intended repository/package visibility.
- Before the first GHCR push, verify how `regctl tag ls` reports an absent package. Only an unambiguous not-found response should allow publication to proceed.
- Cross-check `notices.cjs` against both optimized binaries on each platform, including the JavaCC-generated runtime and the Emulator's patched dependencies.

## First release candidate and release validation

- After the first authorized RC (`v0.YYYYMMRR.0-rc.1`), verify the OIDC Sigstore `packslip` bundle, `mise install` and `mise skills sync`, both Linux container platforms (`linux/amd64`, `linux/arm64`), and the published OCI index digest, and confirm that neither GitHub Latest nor GHCR `latest` changed.
- On the next release with a comparison baseline, check GitHub's generated comparison range against the merged PRs.

## Upstream maintenance and future work

- Revalidate all four patches (including ordinary and mixed CLI/Web modes) when changing `upstream.txt`. When changing `emulator.txt`, recheck JavaCC token offsets, tree spans, and the distinction between syntax and proto conversion errors.
- Keep a parser-mode compatibility check for any newly introduced GoogleSQL parser entry point or token kind.
- Before adding another Web mode, raise or remove the ten-value limit in upstream `GetModesParams`. All ten slots are now used when every checkbox is selected.
- Consider adding a separate raw-byte input control to the Web UI (until then, use CLI stdin `-` or `--sql_file` for byte-exact input).
