import { describe, expect, test } from "bun:test"

describe("DeepSeek recovery wiring", () => {
  test("recovery cycles a fresh client shape without binding the egress probe to it", async () => {
    const engine = await Bun.file(new URL("./engine.ts", import.meta.url)).text()

    expect(engine).toContain("isDeepSeekProvider")
    expect(engine).toContain("cycleIdentity({ varyUa: strategy === 1, deepseek: true })")
    expect(engine).toContain("cycleIdentity({ varyUa: this.#reprobes % 2 === 0, deepseek: true })")
    expect(engine).not.toContain("spoof:")
    expect(engine).not.toContain("currentIdentity")
  })

  test("the provider probe leaves through the candidate WARP proxy with no account key", async () => {
    const engine = await Bun.file(new URL("./engine.ts", import.meta.url)).text()
    expect(engine).toContain("proxy: endpoint,")
    expect(engine).toContain("key: \"\",")
  })

  test("the generated plugin is installed at engine boot", async () => {
    const boot = await Bun.file(new URL("./boot.ts", import.meta.url)).text()
    expect(boot).toContain('import { ensureSpoofPlugin } from "./spoof-plugin"')
    expect(boot).toContain("ensureSpoofPlugin(configHome())")
  })
})
