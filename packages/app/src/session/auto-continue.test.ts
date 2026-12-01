import { describe, expect, test } from "bun:test"
import { SessionMessage } from "@opencode/schema/session-message"
import { admitResume } from "./auto-continue"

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

  test("an id the server rejects is retried without one, and the resume still lands", async () => {
    const sent: boolean[] = []
    const result = await admitResume(async (withID) => {
      sent.push(withID)
      if (withID) throw new Error('Expected a string starting with "msg_" at ["id"]')
      return { ok: true }
    })

    expect(result.admitted).toBe(true)
    expect(sent).toEqual([true, false])
  })

  test("a resume refused twice reports the refusal instead of claiming success", async () => {
    const failure = new Error("session not found")
    const result = await admitResume(async () => {
      throw failure
    })

    expect(result.admitted).toBe(false)
    expect(result.refusal).toBe(failure)
  })

  test("a refused resume is retried without the id and re-armed, never reported as done", async () => {
    const code = await source("./auto-continue.ts")

    // The server answered 400 "Expected a string starting with msg_" to two resumes in the
    // log, and the chain called itself finished on the spot. Both attempts, then a re-arm.
    expect(code).toContain("for (const withID of [true, false])")
    expect(code).toContain("withID ? { id } : {}")
    expect(code).toContain("admitResume(post)")
    expect(code).toContain("refusalText(attempt.refusal)")
    expect(code).toContain("resume refused: ")
  })

  test("every drive exit path releases the flag, so one finished chain cannot silence the next", async () => {
    const code = await source("./auto-continue.ts")

    // A superseded waiter returned without a send, leaving `driving` set: every later failure
    // in that session was ignored until the view remounted.
    expect(code).toContain("} finally {")
    expect(code).toContain("driving.delete(sessionID)")
    expect(code.match(/driving\.delete\(sessionID\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
  })
})
