import { describe, expect, test } from "bun:test"
import { isIpv6Address, traceAddresses } from "./egress"

describe("ipv6-only egress contract", () => {
  test("only the IPv6 address identifies an exit", () => {
    expect(
      traceAddresses({ ip: "2606:4700:4700::1", ipv4: "198.51.100.10", ipv6: "2606:4700:4700::1" }),
    ).toEqual(["2606:4700:4700::1"])
  })

  test("IPv4-mapped addresses do not count as IPv6 exits", () => {
    expect(isIpv6Address("2606:4700:4700::1")).toBe(true)
    expect(isIpv6Address("198.51.100.10")).toBe(false)
    expect(isIpv6Address("::ffff:198.51.100.10")).toBe(false)
  })

  test("an exit with no IPv6 witness has no addresses", () => {
    expect(traceAddresses({ ip: "198.51.100.10", ipv4: "198.51.100.10", ipv6: "" })).toEqual([])
  })
})
