# Vipercode

Provider-agnostic desktop AI client. Nothing preconfigured, multi-lane egress, isolated sessions.

[**Download**](https://github.com/nogiezxc/ViperCode/releases/latest) ·
[Windows](https://github.com/nogiezxc/ViperCode/releases/download/v2.2.20/Vipercode-Setup-2.2.20.exe) ·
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

- Code Mode agents is a built-in skill, and prompts auto-select it plus up to two strongly matched catalog skills. The skill now documents the real split: file tools are direct calls, and only catalog/MCP tools go inside `execute`.
- Egress treats the free usage cap as per exit, the way OpenHop verified it: a fresh WARP IPv6 address gets its own free messages, so a refused exit is burned and the hunt continues without a rotation ceiling until a working one appears. Only an explicit account, workspace, Go or budget cap pauses the lane.
- A successful rotation reuses the stable WARP proxy endpoint instead of restarting the sidecar, so the window, transitions and auto-continue stay live while the exit changes underneath them. Snapshots are coalesced in both processes and the status is one fixed-height line.
- Egress remains uncapped at `0` attempts for exit-scoped refusals. The IPv6 guard refuses a reused `/64`, not just a reused full address.
- Context7 MCP (`https://mcp.context7.com/mcp`) and Microsoft Playwright MCP (`@playwright/mcp`) are registered on first run. Both can be edited or removed in the MCP sheet; `VIPERCODE_DISABLE_DEFAULT_MCP=1` skips them.
- Timeline rows, assistant streaming, the send control, and the splash sequence always animate; the shell ignores the OS reduced-motion preference instead of dropping its transitions.
- Settings cards, the sidebar, the inspector, and menus share one rounded radius scale, so the window reads as one glass surface.
- The Windows package drops unused WebGPU shader and SwiftShader DLLs (about 31 MB unpacked).

## Notes

- Builds are unsigned. Verify with `SHA256SUMS.txt`.
- Engine updates ship separately from the desktop shell.
- MIT licensed. Upstream attribution in `NOTICE.md`.
