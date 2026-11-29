import { describe, expect, test } from "bun:test"
import { RECOVERY_ATTEMPT_MAX } from "@/egress"
import {
  beginRecovery,
  clearRecovery,
  finishRecovery,
  recoveryStatus,
  updateRecovery,
} from "./recovery-status"

describe("session recovery status", () => {
  test("counts attempts inside one limit chain", () => {
    clearRecovery("s1")
    beginRecovery("s1", "rate limited")
    expect(recoveryStatus("s1")?.attempt).toBe(1)
    expect(recoveryStatus("s1")?.phase).toBe("rotating")

    beginRecovery("s1", "rate limited")
    expect(recoveryStatus("s1")?.attempt).toBe(2)
  })

  test("caps the visible attempt at the shared maximum", () => {
    clearRecovery("s2")
    for (let i = 0; i < RECOVERY_ATTEMPT_MAX + 5; i += 1) beginRecovery("s2", "limited")
    expect(recoveryStatus("s2")?.attempt).toBe(RECOVERY_ATTEMPT_MAX)
  })

  test("keeps the attempt while the phase changes", () => {
    clearRecovery("s3")
    beginRecovery("s3", "limited")
    beginRecovery("s3", "limited")
    updateRecovery("s3", "waiting", "new exit accepted")
    expect(recoveryStatus("s3")?.attempt).toBe(2)
    expect(recoveryStatus("s3")?.phase).toBe("waiting")
  })

  test("finishes then clears the tray", () => {
    clearRecovery("s4")
    beginRecovery("s4", "limited")
    finishRecovery("s4")
    expect(recoveryStatus("s4")?.phase).toBe("done")
    clearRecovery("s4")
    expect(recoveryStatus("s4")).toBeUndefined()
  })
})
