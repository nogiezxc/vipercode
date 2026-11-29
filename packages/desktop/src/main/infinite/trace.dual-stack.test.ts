import { describe, expect, test } from "bun:test"
import { classifyIp, guardIpv6Trace, mergeTraces, parseTrace } from "./trace"

describe("ipv6-only egress trace", () => {
  test("Cloudflare IPv4 metadata plus the IPv6 witness become one IPv6 exit", () => {
    const primary = parseTrace("ip=104.28.194.195\nloc=US\ncolo=SFO\nwarp=on", 1)
    const ipv6 = parseTrace("2606:4700:4700::1", 1)
    const merged = mergeTraces(primary, ipv6, 1)

    expect(merged?.ip).toBe("2606:4700:4700::1")
    expect(merged?.ipv4).toBe("")
    expect(merged?.ipv6).toBe("2606:4700:4700::1")
    expect(merged?.loc).toBe("US")
    expect(merged?.colo).toBe("SFO")
    expect(merged?.warp).toBe("on")
    expect(guardIpv6Trace(merged!)).toBe(true)
  })

  test("a Cloudflare IPv6 answer is accepted when WARP proves the tunnel", () => {
    const primary = parseTrace("ip=2606:4700:4700::2\nloc=US\ncolo=LAX\nwarp=on", 1)
    const ipv6 = parseTrace("2606:4700:4700::2", 1)
    const merged = mergeTraces(primary, ipv6, 1)

    expect(merged?.ip).toBe("2606:4700:4700::2")
    expect(merged?.ipv4).toBe("")
    expect(merged?.warp).toBe("on")
  })

  test("an IPv4 answer alone is never published", () => {
    const primary = parseTrace("ip=198.51.100.10\nloc=US\nwarp=on", 1)
    expect(mergeTraces(primary, null, 1)).toBeNull()
  })

  test("IPv4-mapped IPv6 is normalized before the guard rejects it", () => {
    expect(classifyIp("::ffff:198.51.100.10")).toBe("ipv4")
    expect(parseTrace("::ffff:198.51.100.10", 1)?.ip).toBe("198.51.100.10")
    expect(mergeTraces(parseTrace("ip=::ffff:198.51.100.10\nwarp=on", 1), null, 1)).toBeNull()
  })

  test("a witness without WARP proof is refused", () => {
    const primary = parseTrace("ip=2606:4700:4700::3\nwarp=off", 1)
    const ipv6 = parseTrace("2606:4700:4700::3", 1)
    expect(mergeTraces(primary, ipv6, 1)).toBeNull()
  })

  test("no witness means no trace", () => {
    expect(mergeTraces(null, null, 1)).toBeNull()
  })

  test("a non-global address never becomes an exit", () => {
    for (const ip of ["fc00::1", "fd12:3456:789a::1", "fe80::1", "::1", "ff02::1", "2001:db8::5"]) {
      const primary = parseTrace(`ip=${ip}\nwarp=on`, 1)
      expect(mergeTraces(primary, parseTrace(ip, 1), 1)).toBeNull()
    }
  })

  test("the guard rejects a global address published as an IPv4 exit", () => {
    const trace = parseTrace("2606:4700:4700::9", 1)!
    expect(guardIpv6Trace({ ...trace, ipv4: "198.51.100.10" })).toBe(false)
    expect(guardIpv6Trace({ ...trace, ip: "" })).toBe(false)
  })
})
