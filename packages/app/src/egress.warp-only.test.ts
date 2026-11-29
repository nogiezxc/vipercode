import { describe, expect, test } from "bun:test"
import {
  RECOVERY_ATTEMPT_MAX,
  infiniteDefaults,
  infiniteLanes,
  infiniteUiLanes,
} from "./egress"

describe("WARP-only egress contract", () => {
  test("only WARP is a lane", () => {
    expect([...infiniteLanes]).toEqual(["warp"])
    expect([...infiniteUiLanes]).toEqual(["warp"])
  })

  test("recovery rotates without an address cap by default", () => {
    expect(RECOVERY_ATTEMPT_MAX).toBe(9_999)
    expect(infiniteDefaults.tries).toBe(0)
  })

  test("settings carry no legacy lane fields", () => {
    const keys = Object.keys(infiniteDefaults)
    expect(keys).not.toContain("fallback")
    expect(keys).not.toContain("pinnedProxy")
    expect(keys).not.toContain("bypassWarpOnLimit")
    expect(keys).not.toContain("quotaRotates")
  })
})
