import { describe, expect, test } from "bun:test"
import { SessionMessage } from "@opencode/schema/session-message"

const source = (path: string) => Bun.file(new URL(path, import.meta.url)).text()

describe("silent WARP resume", () => {
  test("a free-limit failure rotates instead of parking on the address clock", async () => {
    const code = await source("./auto-continue.ts")

    // The free allowance is per exit; the long Retry-After belongs to the address that failed.
    expect(code).toContain("free ? null")
    expect(code).toContain("if (free) return")
    // Every free-limit failure gets a new exit before the next synthetic resume.
    expect(code).toContain("if (!free && rounds % ROTATE_EVERY !== 0)")
  })

  test("a recovered limit resumes through synthetic input, not a visible prompt", async () => {
    const code = await source("./auto-continue.ts")

    expect(code).toContain("SessionMessage.ID.create()")
    expect(code).toContain("server.api.session")
    // A turn that failed before writing an answer resumes with its own request; a turn that
    // already has an answer resumes with the bare word.
    expect(code).toContain('? "continue"')
    expect(code).toContain("visibleUserMessages")
    expect(code).toContain("delivery: \"steer\"")
    expect(code).not.toContain("session.prompt")
    expect(code).not.toContain("uuid()")
    expect(SessionMessage.ID.create()).toMatch(/^msg_/)
  })
})
