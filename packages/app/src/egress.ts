/**
 * The egress contract, shared by the main process and the renderer.
 *
 * This module is re-exported by the desktop shared package. WARP is the only route in this
 * build. There are no direct, Tor, or proxy lanes and no lane fallback. Addresses on this
 * lane are IPv6 only; `ipv4` stays in the schema for old state but is never populated.
 */

export const infiniteLanes = ["warp"] as const

/** How the app reaches the network. There is one route. */
export type InfiniteLane = (typeof infiniteLanes)[number]

/** The lanes the panel offers. Kept as a list so the shared schema has a stable shape. */
export const infiniteUiLanes = ["warp"] as const satisfies readonly InfiniteLane[]

/** What the engine is doing right now. */
export type InfinitePhase = "idle" | "probing" | "rotating" | "ready" | "armed" | "error"

/** One fetch of the egress trace: who the far end thinks we are. */
export type EgressTrace = {
  /** Primary witness, kept for old panels and provider labels. */
  readonly ip: string
  /** Legacy field. Always empty here: IPv4 witnesses never name this exit. */
  readonly ipv4: string
  /** The published exit. This lane rotates IPv6 addresses only. */
  readonly ipv6: string
  readonly loc: string
  readonly colo: string
  readonly warp: string
  readonly at: number
}

/**
 * Parse the eight hextets of an IPv6 address, or undefined when the text is not one.
 *
 * Strict on purpose: one `::`, 1-4 hex digits per group, no zone id, no dotted quad,
 * and a group count that only works out when the compression is legal. An address this
 * function cannot read is never published as an exit.
 */
export function parseIpv6(ip: string): number[] | undefined {
  const value = ip.trim().replace(/^\[|\]$/g, "").toLowerCase()
  if (!value.includes(":") || value.includes("%") || value.includes(".")) return undefined
  if (!/^[0-9a-f:]+$/.test(value)) return undefined

  const halves = value.split("::")
  if (halves.length > 2) return undefined

  const groups = (part: string) => {
    if (part === "") return [] as string[]
    const items = part.split(":")
    if (items.some((item) => !/^[0-9a-f]{1,4}$/.test(item))) return undefined
    return items
  }

  const head = groups(halves[0])
  const tail = halves.length === 2 ? groups(halves[1]) : []
  if (!head || !tail) return undefined

  const total = head.length + tail.length
  if (halves.length === 1 ? total !== 8 : total >= 8) return undefined

  const all = [...head, ...Array(8 - total).fill("0"), ...tail]
  return all.map((group) => Number.parseInt(group, 16))
}

/**
 * True only for a syntactically real IPv6 address. IPv4-mapped and dotted forms are not
 * this lane, and neither is a zone-scoped link-local string.
 */
export function isIpv6Address(ip: string): boolean {
  return parseIpv6(ip) !== undefined
}

const inPrefix = (value: number[], prefix: number[], bits: number) => {
  let remaining = bits
  for (let index = 0; index < 8 && remaining > 0; index += 1) {
    const width = Math.min(16, remaining)
    const mask = width === 16 ? 0xffff : (0xffff << (16 - width)) & 0xffff
    if ((value[index] & mask) !== (prefix[index] & mask)) return false
    remaining -= width
  }
  return true
}

const prefix = (text: string) => parseIpv6(text)!

/**
 * A global unicast address is the only thing a rotation may adopt.
 *
 * Rejected: unspecified, loopback, ULA (fc00::/7), link-local (fe80::/10),
 * site-local (fec0::/10), multicast (ff00::/8), documentation (2001:db8::/32),
 * 6to4 (2002::/16), Teredo (2001::/32), benchmarking (2001:2::/48), the deprecated
 * and v2 ORCHID blocks (2001:10::/28, 2001:20::/28) and NAT64 (64:ff9b::/96). None of
 * those can be an exit a provider sees, and a ULA in the ledger would burn a private range.
 */
export function isGlobalIpv6(ip: string): boolean {
  const value = parseIpv6(ip)
  if (!value) return false
  if (value.every((group) => group === 0)) return false
  if (inPrefix(value, prefix("::1"), 128)) return false
  if (inPrefix(value, prefix("fc00::"), 7)) return false
  if (inPrefix(value, prefix("fe80::"), 10)) return false
  if (inPrefix(value, prefix("fec0::"), 10)) return false
  if (inPrefix(value, prefix("ff00::"), 8)) return false
  if (inPrefix(value, prefix("2001:db8::"), 32)) return false
  if (inPrefix(value, prefix("2002::"), 16)) return false
  if (inPrefix(value, prefix("2001::"), 32)) return false
  if (inPrefix(value, prefix("2001:2::"), 48)) return false
  if (inPrefix(value, prefix("2001:10::"), 28)) return false
  if (inPrefix(value, prefix("2001:20::"), 28)) return false
  if (inPrefix(value, prefix("64:ff9b::"), 96)) return false
  return inPrefix(value, prefix("2000::"), 3)
}

/** The network an address belongs to, as the /48 WARP keeps for a region. */
export function ipv6Network(ip: string): string {
  const value = parseIpv6(ip)
  if (!value) return ""
  return value
    .slice(0, 3)
    .map((group) => group.toString(16))
    .join(":")
}

/**
 * The /64 a provider usually rate-limits. WARP moves the lower 64 bits per registration,
 * so two addresses in one /64 share a provider bucket even when the full address differs.
 */
export function ipv6Subnet(ip: string): string {
  const value = parseIpv6(ip)
  if (!value) return ""
  return value
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")
}

/** Every address that identifies this exit. This build publishes IPv6 only. */
export function traceAddresses(trace: Pick<EgressTrace, "ip" | "ipv4" | "ipv6">): string[] {
  return [...new Set([trace.ipv6, trace.ip].map((ip) => ip.trim()).filter(isIpv6Address))]
}

/** A single rotation, kept so the panel can show what actually happened. */
export type RotationRecord = {
  readonly at: number
  readonly lane: InfiniteLane
  readonly from: string
  readonly to: string
  readonly fromV4: string
  readonly toV4: string
  readonly fromV6: string
  readonly toV6: string
  readonly ms: number
  readonly ok: boolean
  readonly verified: boolean
  readonly error: string
}

/** A per-lane health reading. The list has one entry for WARP. */
export type LaneHealth = {
  readonly lane: InfiniteLane
  readonly alive: boolean
  readonly latencyMs: number
  readonly checkedAt: number
  readonly failures: number
}

/**
 * Who a refusal belongs to.
 *
 * `exit` is a decision about the address that asked and the only one a rotation can clear.
 * `identity` is an allowance carried by the client fingerprint or the account, so a new
 * WARP address rides into the same refusal. Burning an address for an identity verdict
 * spends the pool and never recovers; the engine holds the exit and moves the identity.
 */
export type ProviderScope = "exit" | "identity"

/** What the provider said about the exit address, when the engine asked it. */
export type ProviderVerdict = {
  readonly status: "ok" | "limited" | "unknown"
  readonly scope: ProviderScope
  readonly ip: string
  readonly model: string
  readonly code: number
  readonly at: number
  readonly detail: string
  /** Milliseconds parsed from `Retry-After`; 0 when the provider named no window. */
  readonly retryAfterMs: number
}

/**
 * The maximum number of visible recovery attempts shown in the session status.
 *
 * The visible counter is no longer a stopping condition. Rotation runs until it finds a
 * publishable exit; this ceiling only keeps an absurd stored value from overflowing the
 * status label and the settings field.
 */
export const RECOVERY_ATTEMPT_MAX = 9_999

/** The provider check is pinned to DeepSeek: the free lane is the one that runs out first. */
export const DEEPSEEK_PROVIDER_ENDPOINT = "https://opencode.ai/inference/openai/v1/chat/completions"
export const DEEPSEEK_PROVIDER_MODEL = "deepseek-v4.1-flash-free"

/** The whole engine state, sent whole on every change. */
export type InfiniteState = {
  readonly lane: InfiniteLane
  readonly phase: InfinitePhase
  readonly next: InfiniteLane | null
  readonly trace: EgressTrace | null
  readonly endpoint: string
  readonly armed: boolean
  readonly autoRecover: boolean
  readonly rotations: number
  readonly recoveries: number
  readonly failures: number
  readonly since: number
  readonly lastError: string
  readonly history: readonly RotationRecord[]
  readonly health: readonly LaneHealth[]
  readonly refusedExits: number
  readonly watch: string
  readonly lastRecovery: { readonly at: number; readonly reason: string } | null
  /**
   * When the provider's own refusal clock runs out, in epoch ms; 0 when nothing is parked.
   *
   * A free-allowance refusal follows the account, not the exit, so the renderer has to know
   * the clock the engine already parsed. Without it every resume is a wasted request against
   * a window that cannot clear before the reset.
   */
  readonly holdUntil: number
  readonly provider: ProviderVerdict | null
  readonly updateAvailable: boolean
  readonly updateVersion: string
}

/** What the engine needs to know to run. Every value is bounded at the edge. */
export type InfiniteSettings = {
  readonly autoRecover: boolean
  /** Appendix the opt-in instruction sheet to every session request. */
  readonly autoJailbreak: boolean
  readonly cooldownMs: number
  readonly tries: number
  readonly rotateTimeoutMs: number
  readonly probeTimeoutMs: number
  readonly resume: boolean
  readonly watchLimits: boolean
  readonly verifyProvider: boolean
  readonly providerEndpoint: string
  readonly providerModel: string
  readonly providerKey: string
}

export const infiniteDefaults: InfiniteSettings = {
  autoRecover: true,
  autoJailbreak: true,
  // The engine already paces itself: a hop starts the moment the previous one settles, and
  // the retry ladder is bounded by rotateTimeoutMs. A standing cooldown only added dead time.
  cooldownMs: 0,
  // Zero is the unlimited setting, and the rotation budget is what bounds the hunt: a
  // reconnect, two full bounces and one registration all fit inside it. A healthy network
  // leaves on the first rung in well under a second.
  tries: 0,
  // A ceiling for a bad network, not the normal duration: the rungs are 0.8s, 3.4s, 3.4s and
  // 4.7s on this bench, so a hunt that has to walk the whole ladder still lands inside it.
  rotateTimeoutMs: 15_000,
  // The trace probe is two HTTPS requests through the tunnel. One second measured fine here
  // and fails on a slow line, which read as 'no WARP IPv6 exit' on a tunnel that was healthy.
  probeTimeoutMs: 4_000,
  resume: true,
  watchLimits: true,
  verifyProvider: true,
  providerEndpoint: DEEPSEEK_PROVIDER_ENDPOINT,
  providerModel: DEEPSEEK_PROVIDER_MODEL,
  providerKey: "",
}

/** Bounds for every numeric setting, so a hand-edited config cannot wedge the engine. */
export const infiniteBounds = {
  cooldownMs: [0, 600_000],
  tries: [0, RECOVERY_ATTEMPT_MAX],
  rotateTimeoutMs: [5_000, 300_000],
  probeTimeoutMs: [500, 60_000],
} as const satisfies Record<string, readonly [number, number]>

/** What a rotation reports back to the caller. */
export type RotateResult = {
  readonly ok: boolean
  readonly from: string
  readonly to: string
  readonly fromV4: string
  readonly toV4: string
  readonly fromV6: string
  readonly toV6: string
  readonly lane: InfiniteLane
  readonly ms: number
  readonly error: string
}

export function clampInt(value: number, low: number, high: number, fallback: number) {
  if (!Number.isFinite(value)) return fallback
  return Math.min(high, Math.max(low, Math.round(value)))
}

export function laneLabel(lane: InfiniteLane) {
  return lane === "warp" ? "WARP" : "WARP"
}

/** The shortest honest description of a phase, for the status pill. */
export function phaseLabel(state: Pick<InfiniteState, "phase" | "lane" | "armed">) {
  switch (state.phase) {
    case "idle":
      return "Idle"
    case "probing":
      return "Checking"
    case "rotating":
      return "Rotating"
    case "ready":
      return "Active"
    case "armed":
      return state.armed ? "Armed" : "Active"
    case "error":
      return "Fault"
  }
}
