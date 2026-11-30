import { describe, expect, test } from "bun:test"
import type { ProviderVerdict } from "../../shared/infinite"
import { freshExit, gateVerdict, patchPasses, patchStrategy, resolveHunt } from "./policy"

function verdict(
  status: ProviderVerdict["status"],
  retryAfterMs = 0,
  detail = "",
  scope: ProviderVerdict["scope"] = "exit",
): ProviderVerdict {
  return { status, scope, ip: "2606:4700:4700::9", model: "viper", code: status === "ok" ? 200 : 429, at: 1, detail, retryAfterMs }
}

describe("gateVerdict", () => {
  test("a served completion is accepted", () => {
    expect(gateVerdict(verdict("ok"))).toBe("accept")
  })

  test("no check at all is an accept, not a hold", () => {
    expect(gateVerdict(null)).toBe("accept")
  })

  test("an exit-scoped refusal is burned so it is never published", () => {
    expect(gateVerdict(verdict("limited"))).toBe("burn")
  })

  test("an exit-scoped limit with a short window still burns the exit", () => {
    expect(gateVerdict(verdict("limited", 30_000))).toBe("burn")
  })

  test("an exit-scoped limit keeps burning across a long window", () => {
    // A plain 429 names the route that asked; the next registration gets its own allowance.
    expect(gateVerdict(verdict("limited", 59_536_000))).toBe("burn")
  })

  test("the free usage cap burns the exit and keeps the hunt moving", () => {
    // OpenHop verified the same lane: a fresh WARP address gets its own free messages.
    expect(gateVerdict(verdict("limited", 59_536_000, "FreeUsageLimitError", "exit"))).toBe("burn")
  })

  test("an account-scoped refusal holds the exit instead of burning it", () => {
    // The pool is the thing a burn spends, and an allowance that follows the client is
    // cleared by the identity cycle, not by the next address. Burning here parked every
    // recovery in Fault with the pool spent and the same refusal still standing.
    expect(
      gateVerdict(verdict("limited", 30_000, "the free allowance is not per-exit", "identity")),
    ).toBe("hold")
    expect(gateVerdict(verdict("limited", 0, "this is an account-scoped limit", "identity"))).toBe("hold")
  })

  test("an account-scoped refusal with no window still holds", () => {
    expect(gateVerdict(verdict("limited", 0, "GoUsageLimitError", "identity"))).toBe("hold")
  })

  test("an answer that named nothing is held, not accepted and not burned", () => {
    expect(gateVerdict(verdict("unknown"))).toBe("hold")
  })
})

describe("freshExit", () => {
  const base = {
    from: ["198.51.100.1", "2606:4700:4700:1::1"],
    exits: ["198.51.100.2", "2606:4700:4700:2::2"],
    burned: new Set(["198.51.100.3", "2606:4700:4700:3::3"]),
    burnedSubnets: new Set(["2606:4700:4700:4"]),
  }

  test("an unseen IPv6 exit passes", () => {
    expect(freshExit({ ...base, addresses: ["2606:4700:4700:7::7"] })).toBe(true)
  })

  test("an IPv4 witness is ignored", () => {
    expect(freshExit({ ...base, addresses: ["198.51.100.1", "2606:4700:4700:7::7"] })).toBe(true)
  })

  test("a reused IPv6 address disqualifies the exit", () => {
    expect(freshExit({ ...base, addresses: ["2606:4700:4700:1::1"] })).toBe(false)
  })

  test("a recently published IPv6 address is spent", () => {
    expect(freshExit({ ...base, addresses: ["2606:4700:4700:2::2"] })).toBe(false)
  })

  test("a refused IPv6 address is never fresh again", () => {
    expect(freshExit({ ...base, addresses: ["2606:4700:4700:3::3"] })).toBe(false)
  })

  test("a new address inside a spent /64 is not fresh", () => {
    expect(freshExit({ ...base, addresses: ["2606:4700:4700:1::99"] })).toBe(false)
  })

  test("a refused /64 is spent even when the address is new", () => {
    expect(freshExit({ ...base, addresses: ["2606:4700:4700:4::9"] })).toBe(false)
  })

  test("a different /64 inside a used /48 is still fresh", () => {
    // WARP keeps the /48 for a region and moves the /64. The provider's bucket is the /64,
    // so rejecting the whole /48 would throw away every address the next bounce can produce.
    expect(freshExit({ ...base, addresses: ["2606:4700:4700:5::9"] })).toBe(true)
  })

  test("an empty address set is not an exit", () => {
    expect(freshExit({ ...base, addresses: [] })).toBe(false)
  })

  test("an IPv4-only witness set is not an exit", () => {
    expect(freshExit({ ...base, addresses: ["198.51.100.9"] })).toBe(false)
  })
})

describe("patch ladder", () => {
  test("attempts cycle three shapes and repeat", () => {
    expect([1, 2, 3, 4, 5, 6].map(patchStrategy)).toEqual([0, 1, 2, 0, 1, 2])
  })

  test("every shape spends exactly one registration", () => {
    expect([0, 1, 2].map(patchPasses)).toEqual([1, 1, 1])
  })

  test("a zero or negative attempt still names a real shape", () => {
    expect(patchStrategy(0)).toBe(0)
    expect(patchStrategy(-4)).toBe(0)
  })
})

describe("resolveHunt", () => {
  test("a clean exit always wins over a held one", () => {
    expect(resolveHunt({ clean: "a", held: "b" })).toEqual({ kind: "clean", value: "a" })
  })

  test("a held exit is published when nothing clean turned up", () => {
    expect(resolveHunt({ clean: null, held: "b" })).toEqual({ kind: "held", value: "b" })
  })

  test("nothing at all is a failure the caller must handle", () => {
    expect(resolveHunt({ clean: null, held: null })).toEqual({ kind: "none" })
  })
})
