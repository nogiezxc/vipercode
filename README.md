# Vipercode

Provider-agnostic desktop AI client. Nothing preconfigured, multi-lane egress, isolated sessions.

[**Download**](https://github.com/nogiezxc/ViperCode/releases/latest) ·
[Windows](https://github.com/nogiezxc/ViperCode/releases/download/v2.2.9/Vipercode-Setup-2.2.9.exe) ·
[All releases](https://github.com/nogiezxc/ViperCode/releases)

Experimental builds: [VIPERCODE-EXPERIMENTAL](https://github.com/nogiezxc/VIPERCODE-EXPERIMENTAL).

## Install

Windows 10/11 x64: run the installer. Builds are unsigned, so SmartScreen may ask for confirmation. Check the file against `SHA256SUMS.txt` from the release.

## Build

Requires Bun 1.4.4+.

```bash
bun install
bun run --cwd packages/desktop build
bun run --cwd packages/desktop pack
```

Artifacts land in `dist/desktop`.

## Layout

- `packages/desktop` — Electron shell
- `packages/app` — UI
- `packages/core` — engine
- `packages/cli` — CLI sidecar
- `install` — installer script
- `docs` — architecture and release notes

## Notes

- Builds are unsigned. Verify with `SHA256SUMS.txt`.
- Engine updates ship separately from the desktop shell.
- MIT licensed. Upstream attribution in `NOTICE.md`.
