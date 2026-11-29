import { describe, expect, test } from "bun:test"

const source = (path: string) => Bun.file(new URL(path, import.meta.url)).text()

describe("session limit UI ownership", () => {
  test("the timeline no longer mounts a top recovery banner", async () => {
    const timeline = await source("./timeline/message-timeline.tsx")
    expect(timeline).not.toContain("SessionRecoveryBanner")
    expect(timeline).not.toContain("session-recovery-banner")
    expect(timeline).toContain("recoveryStatus(sessionID())")
  })

  test("the composer mounts no recovery tray", async () => {
    const region = await source("./composer/region.tsx")
    const inline = await source("./recovery-inline.tsx")

    expect(region).not.toContain("SessionRecoveryTray")
    expect(region).not.toContain("SessionRecoveryBanner")
    expect(inline.match(/data-component="session-recovery-status"/g)?.length).toBe(1)
    expect(inline).not.toContain("DeepSeek")
    expect(inline).toContain("session.recovery.title")
  })
})
