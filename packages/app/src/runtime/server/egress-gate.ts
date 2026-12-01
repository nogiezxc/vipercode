import type { InfiniteState } from "@/egress"

/** A phase where the sidecar is being torn down or rebuilt underneath its socket. */
function busy(phase: string | undefined) {
  return phase === "rotating" || phase === "probing"
}

/** A fetch that failed before any bytes arrived, which a rotation can cause and a retry can fix. */
function refused(error: unknown) {
  if (!(error instanceof Error)) return false
  return /econnrefused|econnreset|enotfound|eai_again|fetch failed|networkerror|load failed/i.test(error.message)
}

function loopback(url: string) {
  try {
    const host = new URL(url).hostname
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"
  } catch {
    return false
  }
}

/**
 * Holds writes until a rotation settles, and retries a socket refusal once the tunnel is back.
 *
 * A rotation restarts the sidecar on the new exit, so a prompt fired mid-rotation can reach a
 * port that is already closed and surface as ECONNREFUSED in the timeline. Reads are left alone
 * (the UI keeps painting), but anything that mutates a session waits for the phase to clear and
 * re-issues a request that was refused, bounded by the same budget.
 */
export function createEgressGate(input: {
  fetch: typeof globalThis.fetch
  state?: () => Pick<InfiniteState, "phase"> | undefined
  /** How long a write may be held while the sidecar settles. */
  holdMs?: number
  /** How long a refused write may keep retrying before the error is handed to the caller. */
  retryMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}) {
  const holdMs = input.holdMs ?? 20_000
  const retryMs = input.retryMs ?? 30_000
  const now = input.now ?? Date.now
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  const settling = async (since: number) => {
    while (busy(input.state?.()?.phase)) {
      if (now() - since >= holdMs) return
      await sleep(200)
    }
  }

  const fetch = Object.assign(async (resource: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(resource, init)
    if (!loopback(request.url)) return input.fetch(request)

    const method = request.method.toUpperCase()
    const write = method !== "GET" && method !== "HEAD" && method !== "OPTIONS"
    const started = now()
    if (write) await settling(started)

    let wait = 300
    for (;;) {
      try {
        return await input.fetch(request.clone())
      } catch (error) {
        if (!refused(error)) throw error
        if (now() - started >= retryMs) throw error
        await sleep(wait)
        wait = Math.min(wait * 2, 2_000)
        await settling(started)
      }
    }
  }, { preconnect: () => {} }) as typeof globalThis.fetch

  return { fetch, settling: () => settling(now()) }
}
