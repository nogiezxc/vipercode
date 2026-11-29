import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { currentIdentity, cycleIdentity } from "./identity"

const isolatedKeys = [
  "VIPERCODE_ENGINE_DATA",
  "XDG_STATE_HOME",
  "LOCALAPPDATA",
  "HOME",
  "USERPROFILE",
] as const

const savedEnv = new Map<string, string | undefined>()
let root = ""

beforeEach(() => {
  root = join(tmpdir(), "vipercode-identity-" + randomUUID())
  for (const key of isolatedKeys) savedEnv.set(key, process.env[key])
  process.env.VIPERCODE_ENGINE_DATA = root
  process.env.XDG_STATE_HOME = join(root, "xdg-state")
  process.env.LOCALAPPDATA = join(root, "localappdata")
  process.env.HOME = root
  process.env.USERPROFILE = root
})

afterEach(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  savedEnv.clear()
  if (root) rmSync(root, { recursive: true, force: true })
  root = ""
})

describe("DeepSeek identity spoof", () => {
  test("a cycle rewrites the client shape and keeps the nonce fresh", () => {
    const dir = join(root, "opencode")
    const file = join(dir, "vipercode-fingerprint.json")
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, JSON.stringify({ nonce: "old", ua: "old-agent", clientLabel: "oc-old", stamped: 1 }))

    expect(cycleIdentity({ deepseek: true })).toBeGreaterThan(0)
    const value = JSON.parse(readFileSync(file, "utf8"))

    expect(value.nonce).not.toBe("old")
    expect(value.clientId).toMatch(/^ds-[0-9a-f]{24}$/)
    expect(value.sessionId).toMatch(/^[0-9a-f-]{36}$/)
    expect(value.threadId).toMatch(/^[0-9a-f-]{36}$/)
    expect(value.requestId).toMatch(/^[0-9a-f-]{36}$/)
    expect(value.xClientName).toBe("vipercode-desktop")
    expect(value.provider).toBe("deepseek")

    const spoof = currentIdentity()
    expect(spoof.clientId).toBe(value.clientId)
    expect(spoof.requestId).not.toBe(value.requestId)
    expect(spoof.provider).toBe("deepseek")
    expect(spoof.orgId).toMatch(/^wrk_[0-9a-f]{24}$/)
    expect(spoof.projectId).toMatch(/^prj_[0-9a-f]{24}$/)
  })

  test("a first cycle creates the file the generated plugin reads", () => {
    const file = join(root, "opencode", "vipercode-fingerprint.json")

    expect(cycleIdentity({ deepseek: true })).toBe(1)
    const value = JSON.parse(readFileSync(file, "utf8"))
    expect(value.clientId).toMatch(/^ds-[0-9a-f]{24}$/)
    expect(value.provider).toBe("deepseek")
  })
})
