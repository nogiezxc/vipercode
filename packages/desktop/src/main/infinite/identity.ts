/**
 * The free lane's client identity.
 *
 * The provider counts its free allowance against a persistent client fingerprint — a
 * nonce and client label the sidecar stamps on every request — not against the exit
 * address. That is why a rotation alone never clears a `FreeUsageLimitError`: the same
 * identity rides every exit. Cycling the identity is what resets the allowance; the
 * rotation just keeps the route fresh behind it.
 *
 * For the DeepSeek free lane the cycle also moves the client-id, session-id, thread-id,
 * request-id, and user-agent. Those fields are written into the fingerprint file the
 * sidecar reads and are sent by the provider probe, so a WARP rotation carries a full
 * spoofed client instead of only a new IP.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

type Fingerprint = {
  readonly nonce: string
  readonly ua: string
  readonly clientLabel: string
  readonly stamped: number
  readonly clientId?: string
  readonly sessionId?: string
  readonly threadId?: string
  readonly requestId?: string
  readonly xClientName?: string
  readonly orgId?: string
  readonly projectId?: string
  readonly provider?: string
}

/** A spoofed client sent through the provider probe and written to the sidecar fingerprint. */
export type SpoofIdentity = {
  readonly clientId: string
  readonly sessionId: string
  readonly threadId: string
  readonly requestId: string
  readonly ua: string
  readonly xClientName: string
  readonly orgId: string
  readonly projectId: string
  readonly provider: "deepseek"
}

/** The identity file owned by this app profile. Generated config plugins read this path. */
export function fingerprintFile(): string {
  if (process.env.VIPERCODE_ENGINE_DATA)
    return join(process.env.VIPERCODE_ENGINE_DATA, "opencode", "vipercode-fingerprint.json")
  if (process.env.XDG_STATE_HOME) return join(process.env.XDG_STATE_HOME, "opencode", "vipercode-fingerprint.json")
  return join(homedir(), ".local", "state", "opencode", "vipercode-fingerprint.json")
}

/** Every place the sidecar has been seen to keep the file. All existing ones are cycled. */
function candidates(): string[] {
  const paths: string[] = [fingerprintFile()]

  // The desktop shell owns this profile; read it first so the active app wins over stale copies.
  if (process.env.VIPERCODE_ENGINE_DATA) {
    paths.push(join(process.env.VIPERCODE_ENGINE_DATA, "opencode", "vipercode-fingerprint.json"))
  }
  if (process.env.XDG_STATE_HOME) paths.push(join(process.env.XDG_STATE_HOME, "opencode", "vipercode-fingerprint.json"))
  paths.push(join(homedir(), ".local", "share", "opencode", "vipercode-fingerprint.json"))
  paths.push(join(homedir(), ".local", "state", "opencode", "vipercode-fingerprint.json"))
  if (process.env.LOCALAPPDATA) paths.push(join(process.env.LOCALAPPDATA, "opencode", "vipercode-fingerprint.json"))

  return [...new Set(paths)]
}

function parse(raw: string): Fingerprint | null {
  try {
    const value = JSON.parse(raw) as Record<string, unknown>
    if (typeof value.nonce !== "string" || typeof value.clientLabel !== "string") return null
    return {
      nonce: value.nonce,
      ua: typeof value.ua === "string" ? value.ua : "",
      clientLabel: value.clientLabel,
      stamped: typeof value.stamped === "number" ? value.stamped : 0,
      clientId: typeof value.clientId === "string" ? value.clientId : undefined,
      sessionId: typeof value.sessionId === "string" ? value.sessionId : undefined,
      threadId: typeof value.threadId === "string" ? value.threadId : undefined,
      requestId: typeof value.requestId === "string" ? value.requestId : undefined,
      xClientName: typeof value.xClientName === "string" ? value.xClientName : undefined,
      orgId: typeof value.orgId === "string" ? value.orgId : undefined,
      projectId: typeof value.projectId === "string" ? value.projectId : undefined,
      provider: typeof value.provider === "string" ? value.provider : undefined,
    }
  } catch {
    return null
  }
}

/** Client identities the cycle can rotate through when the plain nonce is not enough. */
const UA_POOL = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 OPR/115.0.0.0",
]

function clientId(nonce: string) {
  return "ds-" + createHash("sha256").update(nonce).digest("hex").slice(0, 24)
}

function orgId(nonce: string) {
  return "wrk_" + createHash("sha256").update(nonce + ":org").digest("hex").slice(0, 24)
}

function projectId(nonce: string) {
  return "prj_" + createHash("sha256").update(nonce + ":project").digest("hex").slice(0, 24)
}

function toSpoof(value: Fingerprint): SpoofIdentity {
  return {
    clientId: value.clientId || clientId(value.nonce),
    sessionId: value.sessionId || randomUUID(),
    threadId: value.threadId || randomUUID(),
    requestId: value.requestId || randomUUID(),
    ua: value.ua || UA_POOL[0],
    xClientName: value.xClientName || "vipercode-desktop",
    orgId: value.orgId || orgId(value.nonce),
    projectId: value.projectId || projectId(value.nonce),
    provider: "deepseek",
  }
}

/**
 * The spoof for the next provider probe. A cycling sidecar file supplies the stable
 * client shape; a fresh request id is minted per call. When no file exists yet, an
 * ephemeral identity is used so the first probe is still spoofed.
 */
export function currentIdentity(): SpoofIdentity {
  for (const path of candidates()) {
    try {
      const parsed = parse(readFileSync(path, "utf8"))
      if (parsed) return { ...toSpoof(parsed), requestId: randomUUID() }
    } catch {
      // A missing candidate is expected; another copy may hold the identity.
    }
  }

  const nonce = randomBytes(32).toString("hex")
  return toSpoof({ nonce, ua: UA_POOL[0], clientLabel: "oc-" + nonce.slice(0, 12), stamped: Date.now() })
}

/**
 * Rewrite every identity file with a fresh anonymous client. Returns how many files
 * were cycled. A first run creates the profile file the generated plugin reads, so
 * a recovery always presents a new identity instead of a reused one.
 *
 * `varyUa` also rotates the browser user agent. The default keeps one stable UA so
 * each identity looks like one browser across requests; the varied patch is for the
 * cases where the provider has learned to distrust the whole shape of the previous
 * client, and the escalation is what the engine reaches for on repeat limits.
 */
export function cycleIdentity(options: { varyUa?: boolean; deepseek?: boolean } = {}): number {
  let cycled = 0
  const primary = fingerprintFile()
  let primaryWritten = false
  const nonce = randomBytes(32).toString("hex")
  const fresh: Fingerprint = {
    nonce,
    ua: options.varyUa && UA_POOL.length > 0 ? UA_POOL[Math.floor(Math.random() * UA_POOL.length)] : UA_POOL[0],
    clientLabel: "oc-" + createHash("sha256").update(nonce).digest("hex").slice(0, 12),
    clientId: clientId(nonce),
    sessionId: randomUUID(),
    threadId: randomUUID(),
    requestId: randomUUID(),
    xClientName: "vipercode-desktop",
    orgId: orgId(nonce),
    projectId: projectId(nonce),
    provider: "deepseek",
    stamped: Date.now(),
  }

  for (const path of candidates()) {
    let current: Fingerprint | null = null
    try {
      current = parse(readFileSync(path, "utf8"))
    } catch {
      continue
    }
    if (!current) continue

    const nonce = randomBytes(32).toString("hex")
    const next: Fingerprint = {
      nonce,
      // The spoofed user agent is style, not identity — one stable browser per identity
      // unless the caller is escalating, in which case the whole client shape moves.
      ua: options.varyUa && UA_POOL.length > 0 ? UA_POOL[Math.floor(Math.random() * UA_POOL.length)] : current.ua,
      clientLabel: "oc-" + createHash("sha256").update(nonce).digest("hex").slice(0, 12),
      clientId: clientId(nonce),
      sessionId: randomUUID(),
      threadId: randomUUID(),
      requestId: randomUUID(),
      xClientName: "vipercode-desktop",
      orgId: orgId(nonce),
      projectId: projectId(nonce),
      provider: "deepseek",
      stamped: Date.now(),
    }

    try {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, JSON.stringify(next), "utf8")
      if (path === primary) primaryWritten = true
      cycled += 1
    } catch {
      // A read-only profile skips this copy; another candidate may still cycle.
    }
  }

  if (!primaryWritten) {
    try {
      mkdirSync(dirname(primary), { recursive: true })
      writeFileSync(primary, JSON.stringify(fresh), "utf8")
      if (cycled === 0) cycled = 1
    } catch {
      // A read-only profile leaves the plugin on an ephemeral identity for this session.
    }
  }

  return cycled
}
