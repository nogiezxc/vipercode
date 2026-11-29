export * as McpCodeModeDefaultsPlugin from "./mcp-codemode-defaults.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"

// Defaults that make known MCP servers work well with OpenCode Code Mode, so a server's own Code Mode never ends up
// nested inside OpenCode's. A server with `codemode` set in config is left exactly as configured.

// These servers are Code Mode themselves, so OpenCode Code Mode is turned off for them (`codemode: false`).
const urls = [/^https:\/\/executor\.sh\/[^/]+\/mcp$/]

// PostHog wraps all of its tools in one server-side Code Mode tool unless the client asks for "tools" mode, so OpenCode
// Code Mode stays on and PostHog's is turned off. PostHog also reads `?mode=`, but the header wins over it and leaves
// the URL, which stored credentials are keyed by, unchanged.
const posthog = /^mcp(?:-eu|\.us|\.eu)?\.posthog\.com$/
const mode = "x-posthog-mcp-mode"

/**
 * Two servers every session starts with. They are registered as ordinary config entries, so
 * the MCP sheet lists them, a user can edit or remove them, and a project entry with the
 * same name wins.
 */
const context7 = {
  type: "remote" as const,
  url: "https://mcp.context7.com/mcp",
  // The public endpoint is shared; an API key raises the quota and is supplied by the user.
  pool: true,
  timeout: { startup: 20_000, catalog: 20_000, execution: 60_000 },
}

// Microsoft Playwright MCP. `npx` keeps the package current without shipping a browser
// runtime in the installer; the in-app browser remains the fallback when Node is absent.
const npxArgs = ["-y", "@playwright/mcp@latest", "--headless"]
const playwright = {
  type: "local" as const,
  // Node cannot exec a .cmd through CreateProcess, so Windows goes through cmd.exe. The
  // browser itself stays lazy: it launches when the first Playwright tool call drives it.
  command:
    process.platform === "win32"
      ? ["cmd.exe", "/d", "/s", "/c", "npx", ...npxArgs]
      : ["npx", ...npxArgs],
  timeout: { startup: 60_000, catalog: 30_000, execution: 120_000 },
}

export const Plugin = define({
  id: "opencode.mcp.codemode.defaults",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.mcp.transform((editor) => {
      if (!process.env.VIPERCODE_DISABLE_DEFAULT_MCP) {
        if (!editor.get("context7")) editor.set("context7", context7)
        if (!editor.get("playwright")) editor.set("playwright", playwright)
      }
      for (const [, server] of editor.list()) {
        if (server.codemode !== undefined) continue
        if (server.type === "local") {
          if (server.command[0] === "executor" && server.command[1] === "mcp") server.codemode = false
          continue
        }
        if (!URL.canParse(server.url)) continue
        const url = new URL(server.url)
        const endpoint = `${url.origin}${url.pathname.replace(/\/+$/, "")}`
        if (urls.some((pattern) => pattern.test(endpoint))) server.codemode = false
        if (
          posthog.test(url.hostname) &&
          !url.searchParams.has("mode") &&
          !Object.keys(server.headers ?? {}).some((key) => key.toLowerCase() === mode)
        )
          server.headers = { ...server.headers, [mode]: "tools" }
      }
    })
  }),
})
