/**
 * The patch policy.
 *
 * A rotation exists for one reason: put the next request on an exit nobody has refused.
 * That is two decisions, and both are pure — is this address fresh, and what does the
 * provider's answer mean for it. Keeping them out of the engine is what stops a refused
 * address from ever being published, which is the failure that made every rotation look
 * like a success while the app stayed parked behind the same allowance.
 */
import type { ProviderVerdict } from "../../shared/infinite"

/** What a provider answer does to the address it was asked about. */
export type Gate =
  /** Keep it: the provider served a completion, or was never asked. */
  | "accept"
  /** Refuse it: this address is limited and must never be handed back. */
  | "burn"
  /** End the hunt: the allowance is account-scoped, so no new exit can clear it. */
  | "block"
  /** Hold it: the probe could not tell. Keep hunting, publish only as a last resort. */
  | "hold"

/**
 * Read a verdict as a decision about the address.
 *
 * `accountScoped` is the difference between a free allowance the provider counts per
 * address and a workspace cap it counts per account. A limit under a real key is the
 * second kind: burning exits for it destroys the pool and clears nothing, so the hunt
 * stops instead of churning registrations against an allowance no rotation can refill.
 */
export function gateVerdict(verdict: ProviderVerdict | null, accountScoped = false): Gate {
  if (!verdict) return "accept"

  switch (verdict.status) {
    case "ok":
      return "accept"
    case "limited":
      return accountScoped ? "block" : "burn"
    case "unknown":
      return "hold"
  }
}

/**
 * An address is only worth a request when nobody has spent it: not the exit the limit
 * arrived on, not one of the last few published exits, and not one the provider refused.
 */
export function freshExit(input: {
  readonly ip: string
  readonly from: string
  readonly exits: readonly string[]
  readonly burned: ReadonlySet<string>
}): boolean {
  if (!input.ip) return false
  if (input.ip === input.from) return false
  if (input.exits.includes(input.ip)) return false
  return !input.burned.has(input.ip)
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
  return strategy === 2 ? 2 : 1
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
