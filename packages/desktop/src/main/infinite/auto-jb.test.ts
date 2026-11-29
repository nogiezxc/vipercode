import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { applyAutoJb } from "./policy"

const target = () => {
  const root = mkdtempSync(join(tmpdir(), "vipercode-jb-"))
  const config = join(root, "opencode", "opencode.json")
  mkdirSync(join(root, "opencode"), { recursive: true })
  return { config, spec: join(root, "jb", "spec.md") }
}

const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>

describe("auto jb config switch", () => {
  test("an enabled switch adds the sheet and keeps every other key", () => {
    const t = target()
    applyAutoJb(t, false)
    writeFileSync(t.config, JSON.stringify({ provider: { gateway: { name: "Free gateway" } }, instructions: ["AGENTS.md"] }))

    applyAutoJb(t, true)

    const parsed = read(t.config)
    expect(parsed.instructions).toEqual(["AGENTS.md", t.spec])
    expect(parsed.provider).toEqual({ gateway: { name: "Free gateway" } })
  })

  test("a disabled switch removes only its own entry", () => {
    const t = target()
    applyAutoJb(t, true)
    applyAutoJb(t, false)

    const parsed = read(t.config)
    expect(parsed.instructions).toBeUndefined()
    expect(readFileSync(t.config, "utf8")).not.toContain(t.spec)
  })

  test("a second enable is a no-op, so the config watcher is not woken for nothing", () => {
    const t = target()
    applyAutoJb(t, true)
    const first = read(t.config)
    applyAutoJb(t, true)
    expect(read(t.config)).toEqual(first)
  })

  test("a config this build cannot parse is left exactly as it is", () => {
    const t = target()
    writeFileSync(t.config, "{ not json")
    applyAutoJb(t, true)
    expect(readFileSync(t.config, "utf8")).toBe("{ not json")
  })
})