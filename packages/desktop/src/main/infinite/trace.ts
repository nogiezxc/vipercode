/**
 * Who the far end sees. This build rotates one address family only: IPv6. Every rotation
 * ends here with an IPv6 exit or a failure that says why. Cloudflare proves the tunnel,
 * the IPv6 witness names the address, and IPv4 witnesses never reach the engine.
 */
import { isGlobalIpv6 } from "../../shared/infinite"
import { run } from "./exec"

export type Trace = {
  readonly ip: string
  readonly ipv4: string
  readonly ipv6: string
  readonly loc: string
  readonly colo: string
  readonly warp: string
  readonly at: number
}

export type ProbeOutcome =
  | { readonly ok: true; readonly trace: Trace; readonly latencyMs: number }
  | { readonly ok: false; readonly error: string; readonly latencyMs: number }

/**
 * Cloudflare is the authority for the tunnel and the metadata. It can answer over IPv4;
 * that address is never published. The IPv6 witness names the exit this build rotates.
 * A probe is accepted only when Cloudflare says `warp=on` and the IPv6 witness returns a
 * usable address.
 */
const PRIMARY_TRACE_URL = "https://www.cloudflare.com/cdn-cgi/trace"
const IPV6_TRACE_URL = "https://ipv6.icanhazip.com"
/** A hung witness must not outlast the primary it supports. */
const WITNESS_TIMEOUT_MS = 3_000
/** No WARP proof, no publishable exit. */
const REQUIRED_WARP = "on"

/** Node itself, for the direct lane: no proxy, no curl, no dependency. */
async function fetchTrace(url: string, timeoutMs: number, proxy: string): Promise<string> {
  if (proxy) return fetchViaCurl(url, timeoutMs, proxy)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { "user-agent": "vipercode/1.0 (+egress probe)", accept: "*/*" },
      // A proxy would defeat the whole point of a direct probe.
      cache: "no-store",
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.text()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * curl is the one HTTP client guaranteed present on Windows 10+ and it speaks both
 * the WARP local proxy without a dispatcher, which is why this probe lives here.
 */
async function fetchViaCurl(url: string, timeoutMs: number, proxy: string): Promise<string> {
  const seconds = Math.max(1, Math.round(timeoutMs / 1000))
  const result = await run(
    process.platform === "win32" ? "curl.exe" : "curl",
    [
      "--silent",
      "--show-error",
      "--fail",
      "--location",
      "--max-time",
      String(seconds),
      "--noproxy",
      "",
      "--proxy",
      proxy,
      "--user-agent",
      "vipercode/1.0 (+egress probe)",
      url,
    ],
    { timeoutMs: timeoutMs + 2_000 },
  )

  if (result.code !== 0) {
    const reason = result.timedOut ? "timed out" : result.stderr.trim() || `curl exit ${result.code}`
    throw new Error(reason)
  }
  return result.stdout
}

function normalizeIp(ip: string) {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip)
  return mapped ? mapped[1] : ip
}

/** Classify an address once, at the boundary, so every family slot agrees. */
export function classifyIp(ip: string): "ipv4" | "ipv6" | "" {
  const value = normalizeIp(ip.trim())
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) {
    const parts = value.split(".").map(Number)
    if (parts.every((part) => part >= 0 && part <= 255)) return "ipv4"
  }
  if (value.includes(":") && /^[0-9a-fA-F:.]+$/.test(value)) return "ipv6"
  return ""
}

function traceForIp(
  ip: string,
  now: number,
  fields: { loc?: string; colo?: string; warp?: string } = {},
): Trace | null {
  const value = normalizeIp(ip.trim())
  const family = classifyIp(value)
  if (!family) return null
  return {
    ip: value,
    ipv4: family === "ipv4" ? value : "",
    ipv6: family === "ipv6" ? value : "",
    loc: fields.loc ?? "",
    colo: fields.colo ?? "",
    warp: fields.warp ?? "unknown",
    at: now,
  }
}
/** Parse either structured trace format or a bare address line. */
export function parseTrace(body: string, now = Date.now()): Trace | null {
  const text = body.trim()

  if (text.startsWith("{")) {
    try {
      const json = JSON.parse(text) as Record<string, unknown>
      if (json.status && json.status !== "success") return null
      const ip = typeof json.query === "string" ? json.query : ""
      return traceForIp(ip, now, { loc: typeof json.countryCode === "string" ? json.countryCode : "" })
    } catch {
      return null
    }
  }

  if (!text.includes("=")) return traceForIp(text, now)

  const fields = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const index = line.indexOf("=")
    if (index <= 0) continue
    fields.set(line.slice(0, index).trim(), line.slice(index + 1).trim())
  }

  return traceForIp(fields.get("ip") ?? "", now, {
    loc: fields.get("loc") ?? "",
    colo: fields.get("colo") ?? "",
    warp: fields.get("warp") ?? "unknown",
  })
}

/**
 * Fail closed unless the witness is a global unicast IPv6 exit, witnessed through WARP.
 *
 * Syntax alone let a ULA or a link-local address count as an exit and enter the burned
 * ledger, where it spent a private range that a later rotation could never leave. The
 * global check is the boundary: only an address a provider can actually see is adopted.
 */
export function guardIpv6Trace(trace: Trace): boolean {
  return (
    classifyIp(trace.ip) === "ipv6" &&
    isGlobalIpv6(trace.ip) &&
    trace.ip === trace.ipv6 &&
    trace.ipv4 === "" &&
    trace.warp === REQUIRED_WARP
  )
}

/** Keep only the IPv6 witness. Cloudflare supplies tunnel proof and location, never the address. */
export function mergeTraces(primary: Trace | null, ipv6: Trace | null, now = Date.now()): Trace | null {
  if (!primary || primary.warp !== REQUIRED_WARP) return null

  const candidate = [ipv6, primary].find(
    (trace): trace is Trace => trace !== null && classifyIp(trace.ip) === "ipv6",
  )
  if (!candidate) return null

  const merged: Trace = {
    ip: candidate.ip,
    ipv4: "",
    ipv6: candidate.ip,
    loc: primary.loc,
    colo: primary.colo,
    warp: primary.warp,
    at: now,
  }
  return guardIpv6Trace(merged) ? merged : null
}

/** Probe one endpoint through one proxy. `proxy` is empty for a direct route. */
export async function probe(proxy: string, timeoutMs: number): Promise<ProbeOutcome> {
  const started = Date.now()

  // Both witnesses are asked at once. Cloudflare proves the tunnel; the IPv6 witness names
  // the exit. An IPv4 answer from Cloudflare is metadata only and never becomes the address.
  const [primary, ipv6] = await Promise.all([
    readTrace(PRIMARY_TRACE_URL, timeoutMs, proxy),
    readTrace(IPV6_TRACE_URL, Math.min(timeoutMs, WITNESS_TIMEOUT_MS), proxy),
  ])

  const trace = mergeTraces(primary, ipv6, started)
  if (!trace) return { ok: false, error: "no IPv6 WARP witness answered", latencyMs: Date.now() - started }
  return { ok: true, trace, latencyMs: Date.now() - started }
}

/** One endpoint, one answer: the trace, or null when it did not land. */
async function readTrace(url: string, timeoutMs: number, proxy: string): Promise<Trace | null> {
  try {
    return parseTrace(await fetchTrace(url, timeoutMs, proxy))
  } catch {
    return null
  }
}

