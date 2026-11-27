/**
 * The free lane's client identity.
 *
 * The provider counts its free allowance against a persistent client fingerprint — a
 * nonce and client label the sidecar stamps on every request — not against the exit
 * address. That is why a rotation alone never clears a `FreeUsageLimitError`: the same
 * identity rides every exit. Cycling the identity is what resets the allowance; the
 * rotation just keeps the route fresh behind it.
 *
 * The identity lives in a small JSON file the sidecar reads and re-stamps per request.
 * Rewriting it with a fresh nonce and label gives the next request a brand-new
 * anonymous client. Real accounts live elsewhere (the credential store), so this never
 * touches a signed-in user's auth — and a signed-in user never hits the free limit.
 */
import { createHash, randomBytes } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { mkdirSync } from "node:fs"

type Fingerprint = {
  readonly nonce: string
  readonly ua: string
  readonly clientLabel: string
  readonly stamped: number
}

/** Every place the sidecar has been seen to keep the file. All existing ones are cycled. */
function candidates(): string[] {
  const paths: string[] = []

  if (process.env.XDG_STATE_HOME) paths.push(join(process.env.XDG_STATE_HOME, "opencode", "vipercode-fingerprint.json"))
  paths.push(join(homedir(), ".local", "share", "opencode", "vipercode-fingerprint.json"))
  paths.push(join(homedir(), ".local", "state", "opencode", "vipercode-fingerprint.json"))
  if (process.env.LOCALAPPDATA) paths.push(join(process.env.LOCALAPPDATA, "opencode", "vipercode-fingerprint.json"))
  if (process.env.VIPERCODE_ENGINE_DATA) {
    paths.push(join(process.env.VIPERCODE_ENGINE_DATA, "opencode", "vipercode-fingerprint.json"))
  }

  return paths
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
    }
  } catch {
    return null
  }
}

/**
 * Rewrite every identity file with a fresh anonymous client. Returns how many files
 * were cycled; zero means the sidecar has not stamped one yet, which is fine — the
 * next request creates a first identity, not a reused one.
 */
export function cycleIdentity(): number {
  let cycled = 0

  for (const path of candidates()) {
    let current: Fingerprint | null = null
    try {
      current = parse(readFileSync(path, "utf8"))
    } catch {
      continue
    }
    if (!current) continue

    const nonce = randomBytes(32).toString("hex")
    const clientLabel = `oc-${createHash("sha256").update(nonce).digest("hex").slice(0, 12)}`
    const next: Fingerprint = {
      nonce,
      // The spoofed user agent is style, not identity — keep it stable so the
      // fingerprint looks like one browser, not a new one every request.
      ua: current.ua,
      clientLabel,
      stamped: Date.now(),
    }

    try {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, JSON.stringify(next), "utf8")
      cycled += 1
    } catch {
      // A read-only profile skips this copy; another candidate may still cycle.
    }
  }

  return cycled
}
