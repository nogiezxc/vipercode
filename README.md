# Vipercode

Provider-agnostic desktop AI client. Nothing preconfigured, multi-lane egress, isolated sessions.

[**Download**](https://github.com/nogiezxc/ViperCode/releases/latest) ·
[Windows](https://github.com/nogiezxc/ViperCode/releases/download/v2.2.18/Vipercode-Setup-2.2.18.exe) ·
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

## Recent changes

- Code Mode agents is a built-in skill again, and prompts now auto-select it (plus one strongly matched catalog skill) when the wording is software work.
- Egress rotation is uncapped by default: `0` attempts keeps registering until a valid exit appears. The IPv6 guard now refuses a reused `/64`, not just a reused full address.
- Context7 MCP (`https://mcp.context7.com/mcp`) and Microsoft Playwright MCP (`@playwright/mcp`) are registered on first run. Both can be edited or removed in the MCP sheet; `VIPERCODE_DISABLE_DEFAULT_MCP=1` skips them.
- Timeline rows, assistant streaming, the send control, and the splash sequence always animate; the shell ignores the OS reduced-motion preference instead of dropping its transitions.
- Settings cards, the sidebar, the inspector, and menus share one rounded radius scale, so the window reads as one glass surface.
- The Windows package drops unused WebGPU shader and SwiftShader DLLs (about 31 MB unpacked).

## Notes

- Builds are unsigned. Verify with `SHA256SUMS.txt`.
- Engine updates ship separately from the desktop shell.
- MIT licensed. Upstream attribution in `NOTICE.md`.
