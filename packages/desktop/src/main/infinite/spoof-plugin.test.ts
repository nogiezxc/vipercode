import { describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DEFAULT_TARGET_PATTERN, SPOOF_PLUGIN_SOURCE, ensureSpoofPlugin, spoofPluginDir } from "./spoof-plugin"

describe("DeepSeek request-path plugin", () => {
  test("patches real CLI requests through http.request", () => {
    expect(SPOOF_PLUGIN_SOURCE).toContain('ctx.session.hook("http.request"')
    expect(SPOOF_PLUGIN_SOURCE).toContain('headers.set("client-id", clientId)')
    expect(SPOOF_PLUGIN_SOURCE).toContain('headers.set("x-client-request-id", requestId)')
    expect(SPOOF_PLUGIN_SOURCE).toContain('headers.set("x-session-affinity", sessionId)')
    expect(SPOOF_PLUGIN_SOURCE).toContain('headers.set("x-opencode-client", clientId)')
    expect(SPOOF_PLUGIN_SOURCE).toContain('headers.set("x-org-id", orgId)')
    expect(SPOOF_PLUGIN_SOURCE).toContain('headers.set("x-opencode-project", projectId)')
    expect(SPOOF_PLUGIN_SOURCE).toContain("body.promptCacheKey = sessionId")
    expect(SPOOF_PLUGIN_SOURCE).toContain("event.request = new Request(request.url, init)")
    expect(DEFAULT_TARGET_PATTERN).toContain("opencode")
    expect(new RegExp(DEFAULT_TARGET_PATTERN, "i").test("https://opencode.ai/inference/openai/v1/chat/completions")).toBe(true)
  })

  test("ensureSpoofPlugin replaces a stale target pattern", () => {
    const root = mkdtempSync(join(tmpdir(), "vipercode-plugin-test-"))
    try {
      mkdirSync(join(root, "opencode"), { recursive: true })
      const config = join(root, "opencode", "opencode.json")
      writeFileSync(
        config,
        JSON.stringify({ plugins: [{ package: spoofPluginDir(root), options: { targetPattern: "opencode\\\\.ai" } }] }),
      )
      ensureSpoofPlugin(root)
      const parsed = JSON.parse(readFileSync(config, "utf8"))
      expect(parsed.plugins[0].options.targetPattern).toBe(DEFAULT_TARGET_PATTERN)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("the generated hook rewrites a real CLI request", async () => {
    const file = join(tmpdir(), "vipercode-spoof-test-" + randomUUID() + ".json")
    writeFileSync(
      file,
      JSON.stringify({
        clientId: "ds-test",
        sessionId: "ses-test",
        threadId: "thr-test",
        ua: "ua-test",
        orgId: "wrk-test",
        projectId: "prj-test",
      }),
    )
    const identityFile = () => file
    const mod = await import(
      "data:text/javascript;base64," + Buffer.from(SPOOF_PLUGIN_SOURCE).toString("base64")
    )
    const hooks: Array<(event: { request: Request }) => Promise<void>> = []
    await mod.default.setup({
      options: { identityFile: identityFile(), targetPattern: DEFAULT_TARGET_PATTERN },
      session: { hook: async (_name: string, fn: (event: { request: Request }) => Promise<void>) => hooks.push(fn) },
    })

    const event = {
      request: new Request("https://opencode.ai/inference/openai/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", "x-opencode-client": "old" },
        body: JSON.stringify({ model: "deepseek-v4.1-flash-free", promptCacheKey: "old" }),
      }),
    }
    await hooks[0](event)

    const headers = Object.fromEntries(event.request.headers.entries())
    expect(headers["x-opencode-client"]).not.toBe("old")
    expect(headers["x-session-affinity"]).toBeTruthy()
    expect(headers["x-opencode-project"]).toBeTruthy()
    expect(JSON.parse(await event.request.text()).prompt_cache_key).toBeTruthy()
  })
})
