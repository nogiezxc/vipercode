/**
 * The patch policy.
 *
 * A rotation exists for one reason: put the next request on an exit nobody has refused.
 * That is two decisions, and both are pure — is this address fresh, and what does the
 * provider's answer mean for it. Keeping them out of the engine is what stops a refused
 * address from ever being published, which is the failure that made every rotation look
 * like a success while the app stayed parked behind the same allowance.
 */
import { dirname } from "node:path"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { ipv6Network, ipv6Subnet, isGlobalIpv6, type ProviderVerdict } from "../../shared/infinite"

export { ipv6Subnet }

/** What a provider answer does to the address it was asked about. */
export type Gate =
  /** Keep it: the provider served a completion, or was never asked. */
  | "accept"
  /** Refuse it: this address is limited and must never be handed back. */
  | "burn"
  /** Hold it: the probe could not tell. Keep hunting, publish only as a last resort. */
  | "hold"

/**
 * Read a verdict as a decision about the address.
 *
 * Only a refusal that names the exit is a fact about the exit. The gateway's own wording
 * (`FreeUsageLimitError`, the Go and workspace caps, "the free allowance is not per-exit")
 * describes an allowance carried by the client fingerprint, and `identity.ts` is the thing
 * that moves it. Burning an address for that verdict spends the pool, clears nothing, and
 * ends every hunt in Fault with the same refusal still standing — the failure this policy
 * exists to prevent. An identity-scoped refusal therefore holds the exit: it is published
 * when nothing clean turned up, and the identity cycle is what actually recovers.
 *
 * A plain rate limit names no identity, so the exit owns it and it burns. A long Retry-After
 * stays on the verdict for diagnostics only; it never ends the hunt.
 */
export function gateVerdict(verdict: ProviderVerdict | null): Gate {
  if (!verdict) return "accept"

  switch (verdict.status) {
    case "ok":
      return "accept"
    case "limited":
      return verdict.scope === "identity" ? "hold" : "burn"
    case "unknown":
      return "hold"
  }
}

/**
 * An exit is only worth a request when its IPv6 address is unspent: not the one the limit
 * arrived on, not a recent published exit, and not a provider refusal. IPv4 witnesses are
 * ignored here; they cannot name an exit in this lane.
 */
export function freshExit(input: {
  readonly addresses: readonly string[]
  readonly from: readonly string[]
  readonly exits: readonly string[]
  readonly burned: ReadonlySet<string>
  readonly burnedPrefixes?: ReadonlySet<string>
  readonly burnedSubnets?: ReadonlySet<string>
}): boolean {
  // A private, link-local or documentation address is not an exit. Filtering here keeps
  // the engine from rotating onto an address no provider could ever have seen.
  const addresses = input.addresses.filter(isGlobalIpv6)
  if (addresses.length === 0) return false
  const subnet = (ip: string) => ipv6Subnet(ip)
  const sharesSubnet = (ip: string, other: readonly string[]) =>
    other.some((value) => subnet(value) !== "" && subnet(value) === subnet(ip))
  return addresses.every(
    (ip) =>
      !input.from.includes(ip) &&
      !input.exits.includes(ip) &&
      !sharesSubnet(ip, input.from) &&
      !sharesSubnet(ip, input.exits) &&
      !input.burned.has(ip) &&
      !input.burnedPrefixes?.has(ipv6Prefix(ip)) &&
      !input.burnedSubnets?.has(ipv6Subnet(ip)),
  )
}

/**
 * The network an address belongs to, as Cloudflare hands it out.
 *
 * WARP moves the lower 64 bits on every registration but keeps the /48 for a region, so a
 * refused exit says something about its /48 as well as itself. The ledger burns both; a
 * fresh registration that lands back in a refused network is not fresh.
 */
export function ipv6Prefix(address: string): string {
  return ipv6Network(address)
}

/** Where the opt-in sheet lives and what has to name it for the engine to read it. */
export type AutoJbTarget = { readonly config: string; readonly spec: string }

/**
 * Add or remove the sheet from the engine's `instructions` list.
 *
 * The sheet is a configured instruction source, not an environment variable: the engine
 * watches its config, so a flip lands on the next request even when the service was
 * adopted from an earlier launch. Only that one entry is touched, every other source and
 * key keeps its value, and a config this build cannot parse is left exactly as it is.
 */
export function applyAutoJb(target: AutoJbTarget | null, enabled: boolean) {
  if (!target) return
  // A missing config is a fresh profile and gets one written; a config this build cannot
  // parse belongs to the operator and is left untouched.
  let text = ""
  try {
    text = readFileSync(target.config, "utf8").trim()
  } catch {
    text = ""
  }
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      return
    }
  }
  const existing = Array.isArray(parsed.instructions)
    ? parsed.instructions.filter((item): item is string => typeof item === "string")
    : []
  const kept = existing.filter((item) => item !== target.spec)
  const next = enabled ? [...kept, target.spec] : kept
  if (next.length === existing.length && next.every((item, index) => item === existing[index])) return
  if (next.length) parsed.instructions = next
  else delete parsed.instructions
  try {
    mkdirSync(dirname(target.config), { recursive: true })
    writeFileSync(target.config, JSON.stringify(parsed, null, 2), "utf8")
  } catch {
    // A read-only profile leaves the switch where it was; the next boot retries.
  }
}

/** How many patch shapes the ladder cycles through. */
export const PATCH_COUNT = 3

/**
 * The patch a given attempt runs. Attempt 1 is the plain shape; 2 moves the client
 * behind it; 3 spends two registrations so the probe cannot sample a released address.
 */
export function patchStrategy(attempt: number): number {
  const index = Math.max(0, Math.floor(attempt) - 1)
  return index % PATCH_COUNT
}

/** Registrations one patch spends before the exit is probed. */
export function patchPasses(strategy: number): number {
  // One registration per attempt keeps the recovery loop short. The identity and the
  // provider verdict move with each attempt, so a second release buys nothing here.
  return 1
}

/** What the hunt publishes once its budget is spent. */
export type HuntResolution<T> =
  | { readonly kind: "clean"; readonly value: T }
  | { readonly kind: "held"; readonly value: T }
  | { readonly kind: "none" }

/**
 * Pick what the hunt publishes.
 *
 * A held address beats an error: an unproven exit is still an exit, and the alternative is
 * leaving the app on the route that already failed. It never beats a clean one, and a
 * refused address never reaches this function at all.
 */
export function resolveHunt<T>(input: { readonly clean?: T | null; readonly held?: T | null }): HuntResolution<T> {
  if (input.clean != null) return { kind: "clean", value: input.clean }
  if (input.held != null) return { kind: "held", value: input.held }
  return { kind: "none" }
}
