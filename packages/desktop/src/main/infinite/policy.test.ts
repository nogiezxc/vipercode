import { describe, expect, test } from "bun:test"
import type { ProviderVerdict } from "../../shared/infinite"
import { freshExit, gateVerdict, patchPasses, patchStrategy, resolveHunt } from "./policy"

function verdict(status: ProviderVerdict["status"]): ProviderVerdict {
  return { status, ip: "203.0.113.9", model: "viper", code: status === "ok" ? 200 : 429, at: 1, detail: "" }
}

describe("gateVerdict", () => {
  test("a served completion is accepted", () => {
    expect(gateVerdict(verdict("ok"))).toBe("accept")
  })

  test("no check at all is an accept, not a hold", () => {
    expect(gateVerdict(null)).toBe("accept")
  })

  test("a refused address is burned so it is never published", () => {
    expect(gateVerdict(verdict("limited"))).toBe("burn")
  })

  test("a limit under a real key blocks the hunt instead of burning exits", () => {
    expect(gateVerdict(verdict("limited"), true)).toBe("block")
  })

  test("an answer that named nothing is held, not accepted and not burned", () => {
    expect(gateVerdict(verdict("unknown"))).toBe("hold")
  })
})

describe("freshExit", () => {
  const base = { from: "198.51.100.1", exits: ["198.51.100.2"], burned: new Set(["198.51.100.3"]) }

  test("an unseen address passes", () => {
    expect(freshExit({ ...base, ip: "203.0.113.7" })).toBe(true)
  })

  test("the exit the limit arrived on is never fresh", () => {
    expect(freshExit({ ...base, ip: "198.51.100.1" })).toBe(false)
  })

  test("a recently published exit is spent", () => {
    expect(freshExit({ ...base, ip: "198.51.100.2" })).toBe(false)
  })

  test("a refused exit is never fresh again", () => {
    expect(freshExit({ ...base, ip: "198.51.100.3" })).toBe(false)
  })

  test("an empty address is not an address", () => {
    expect(freshExit({ ...base, ip: "" })).toBe(false)
  })
})

describe("patch ladder", () => {
  test("attempts cycle three shapes and repeat", () => {
    expect([1, 2, 3, 4, 5, 6].map(patchStrategy)).toEqual([0, 1, 2, 0, 1, 2])
  })

  test("only the third shape spends a second registration", () => {
    expect([0, 1, 2].map(patchPasses)).toEqual([1, 1, 2])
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
