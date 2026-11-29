import { describe, expect, test } from "bun:test"
import { verifyBundledChannel, versionChannel } from "../../../script/engine-contract"

// A preview engine registers under its own channel name and database, so a bundle whose
// channel differs from the desktop frees the window from ever finding it. That mismatch is
// what left the packaged app on its splash screen.
describe("bundled engine channel", () => {
  test("reads the channel out of a preview version", () => {
    expect(versionChannel("0.0.0-dev-202611281145")).toBe("dev")
    expect(versionChannel("0.0.0-main-202611281126")).toBe("main")
    expect(versionChannel("0.0.0-my-branch-202611281145")).toBe("my-branch")
  })

  test("treats a published release as compatible with every channel", () => {
    expect(versionChannel("2.2.15")).toBeUndefined()
    expect(verifyBundledChannel("dev", "2.2.15")).toEqual({ ok: true })
    expect(verifyBundledChannel("dev", undefined)).toEqual({ ok: true })
  })

  test("accepts a match and refuses a preview engine built on another branch", () => {
    expect(verifyBundledChannel("dev", "0.0.0-dev-202611281145")).toEqual({ ok: true })
    expect(verifyBundledChannel("dev", "0.0.0-main-202611281126")).toEqual({
      ok: false,
      version: "0.0.0-main-202611281126",
      actual: "main",
    })
  })
})
