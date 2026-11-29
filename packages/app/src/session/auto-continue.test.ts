import { describe, expect, test } from "bun:test"
import { SessionMessage } from "@opencode/schema/session-message"

const source = (path: string) => Bun.file(new URL(path, import.meta.url)).text()

describe("silent WARP resume", () => {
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
