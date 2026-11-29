import { describe, expect, test } from "bun:test"
import { isWarpApiFailure } from "./warp"

describe("WARP registration faults", () => {
  test("the Cloudflare API fault is recognized", () => {
    expect(isWarpApiFailure("Error: Failed to communicate with the WARP API")).toBe(true)
    expect(isWarpApiFailure("Error: Failed to contact the WARP API")).toBe(true)
  })

  test("an ordinary CLI error is not retried as an API fault", () => {
    expect(isWarpApiFailure("Error: Missing registration")).toBe(false)
  })
})
