# Follow-up

## Release checks

- Run an optimized build with `EQEXT_OPT=1` before tagging. Check the runtime requirements in `release.cjs` against both executables on each platform, especially after runner updates.
- Check repository tag protections (`v0.*`), GHCR package permissions, and intended repository/package visibility.
- Cross-check `notices.cjs` against both optimized binaries on each platform, including the JavaCC-generated runtime and the Emulator's patched dependencies.
- Verify the published Sigstore `packslip` bundle, `mise install`, `mise skills sync`, both Linux container platforms and the OCI index digest. Only regular releases should update GitHub Latest and GHCR `latest`.
- When a comparison baseline exists, check GitHub's generated comparison range against the merged PRs.

## Upstream maintenance and future work

- Revalidate all patches under `patches/` (including ordinary and mixed CLI/Web modes) when changing `upstream.txt`. When changing `emulator.txt`, recheck JavaCC token offsets, tree spans, and the distinction between syntax and proto conversion errors.
- Keep a parser-mode compatibility check for any newly introduced GoogleSQL parser entry point or token kind.
- Before adding another Web mode, raise or remove the ten-value limit in upstream `GetModesParams`. All ten slots are now used when every checkbox is selected.
- Consider adding a separate raw-byte input control to the Web UI (until then, use CLI stdin `-` or `--sql_file` for byte-exact input).
