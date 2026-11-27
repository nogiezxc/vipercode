/**
 * Cloudflare WARP as an egress lane.
 *
 * A WARP rotation is a fresh registration: delete the current one, register again, put
 * the tunnel in proxy mode and wait for the daemon to report connected. The exit address
 * changes because the registration does — not because anything is spoofed.
 *
 * The call budgets here are deliberately generous where the daemon is slow. A cold
 * `registration new` routinely takes longer than fifteen seconds while the client
 * renegotiates, and killing it mid-flight leaves the registration half-written, which
 * then makes `delete` fail with "Missing registration".
 *
 * WARP is built in: the official client is fetched and installed by the lane itself the
 * first time it is needed, so no external install step exists.
 */
import { closeSync, openSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { run } from "./exec"
import { probe } from "./trace"

/** `registration new` renegotiates keys and reconnects; it is never a quick call. */
const REGISTER_TIMEOUT_MS = 120_000
/** Status and mode switches are local IPC to the daemon and answer immediately. */
const CONTROL_TIMEOUT_MS = 20_000
const CONNECT_TIMEOUT_MS = 60_000

const CANDIDATES = [
  "C:\\Program Files\\Cloudflare\\Cloudflare WARP\\warp-cli.exe",
  "C:\\Program Files (x86)\\Cloudflare\\Cloudflare WARP\\warp-cli.exe",
  "/Applications/Cloudflare WARP.app/Contents/Resources/warp-cli",
  "/opt/homebrew/bin/warp-cli",
  "/usr/local/bin/warp-cli",
  "/usr/bin/warp-cli",
]

/**
 * Built-in WARP: the official client, fetched and installed by the lane itself.
 *
 * The evergreen URLs always serve the latest stable release — Windows an MSI, macOS a
 * pkg. Linux installs through the distro's own package manager, which is how Cloudflare
 * ships there. A bootstrap runs once per process; a refused install is remembered so the
 * lane answers with the reason instead of re-downloading every call.
 */
const DOWNLOAD_URLS = {
  win32: "https://downloads.cloudflareclient.com/v1/download/windows/ga",
  darwin: "https://downloads.cloudflareclient.com/v1/download/macos/ga",
} as const

const DOWNLOAD_TIMEOUT_MS = 600_000
const INSTALL_TIMEOUT_MS = 600_000

export type WarpStatus = {
  readonly found: boolean
  readonly connected: boolean
  readonly detail: string
}

export class Warp {
  #binary: string | null = null
  #resolved = false
  #bootstrapping: Promise<void> | null = null
  #port = 40000
  #rotations = 0

  get port() {
    return this.#port
  }

  /** The local HTTP proxy WARP exposes in proxy mode. */
  get endpoint() {
    return `http://127.0.0.1:${this.#port}`
  }

  async find(): Promise<string | null> {
    if (this.#resolved) return this.#binary

    const found = await this.#scan()
    if (found) {
      this.#resolved = true
      this.#binary = found
      return found
    }

    // The client is missing, not broken: install it once, then look again. Concurrent
    // callers share one bootstrap, and a refused install is remembered by the flag it sets.
    await this.#bootstrap()
    const again = await this.#scan()
    this.#resolved = true
    this.#binary = again
    return again
  }

  async #scan(): Promise<string | null> {
    // Every candidate answers locally, so the probe is one parallel fan, not a serial
    // walk: one missing path no longer gates the others behind its full timeout.
    const results = await Promise.all(
      CANDIDATES.map(async (candidate) => {
        try {
          const result = await run(candidate, ["--version"], { timeoutMs: CONTROL_TIMEOUT_MS })
          return result.code === 0 ? candidate : null
        } catch {
          return null
        }
      }),
    )
    return results.find((candidate): candidate is string => candidate !== null) ?? null
  }

  /** Fetch and install the official client, once per process. Never throws. */
  #bootstrap(): Promise<void> {
    if (!this.#bootstrapping) this.#bootstrapping = bootstrap().catch(() => undefined)
    return this.#bootstrapping
  }

  async #cli(args: readonly string[], timeoutMs: number) {
    const binary = await this.find()
    if (!binary) return { code: 127, stdout: "", stderr: "warp-cli not installed", timedOut: false }
    return run(binary, ["--accept-tos", ...args], { timeoutMs })
  }

  async status(): Promise<WarpStatus> {
    if (!(await this.find())) return { found: false, connected: false, detail: "warp-cli not installed" }

    const result = await this.#cli(["status"], CONTROL_TIMEOUT_MS)
    const text = `${result.stdout}\n${result.stderr}`.trim()
    // "Status update: Connected" on older daemons, "Status: Connected" on newer ones,
    // plain "Connected" on some builds — anything but the word "Disconnected" counts.
    const connected = /(?<!dis)connected/i.test(text)
    return { found: true, connected, detail: text.split(/\r?\n/)[0] ?? "" }
  }

  /**
   * Put the daemon in proxy mode on `port`. Safe to call on every activation: the
   * commands are idempotent and each one is time-bounded on its own. `full` repeats the
   * transport choice; a rotation skips it — re-registration never changes the transport,
   * and that extra daemon round-trip is dead time on the hot path.
   */
  async prepare(port: number, full = true): Promise<string> {
    this.#port = port

    if (full) {
      // MASQUE is the modern transport; the older WireGuard path needs a kernel driver.
      await this.#cli(["tunnel", "protocol", "set", "MASQUE"], CONTROL_TIMEOUT_MS)
    }

    // Mode and port are independent daemon settings; one round-trip instead of two.
    const [mode, portSet] = await Promise.all([
      this.#cli(["mode", "proxy"], CONTROL_TIMEOUT_MS),
      this.#cli(["proxy", "port", String(port)], CONTROL_TIMEOUT_MS),
    ])
    if (mode.code !== 0) return firstLine(mode.stderr) || `mode proxy exited ${mode.code}`
    if (portSet.code !== 0) return firstLine(portSet.stderr) || `proxy port exited ${portSet.code}`

    const connected = await this.#waitConnected(CONNECT_TIMEOUT_MS)
    if (connected) return ""
    await this.#cli(["connect"], CONNECT_TIMEOUT_MS)
    return (await this.#waitConnected(CONNECT_TIMEOUT_MS)) ? "" : "WARP did not report connected"
  }

  async #waitConnected(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    let delay = 150

    while (Date.now() < deadline) {
      const status = await this.status()
      if (status.connected) return true
      await sleep(delay)
      delay = Math.min(1_000, Math.round(delay * 1.5))
    }
    return false
  }

  /**
   * Delete the registration, register again, and wait for the tunnel to come back.
   *
   * `delete` failing with "Missing registration" is not an error — it means the daemon
   * already has no registration, which is the state this call wants. The reverse case,
   * `new` failing because an old registration is "still around", is retried once after
   * a delete, because the daemon's own GC is not synchronous.
   */
  async rotate(passes = 1): Promise<{ ok: boolean; error: string }> {
    if (!(await this.find())) return { ok: false, error: "warp-cli not installed" }

    // A patch can spend more than one registration. The second pass exists because the
    // daemon sometimes hands back a neighbouring address right after releasing one, so the
    // exit the probe would sample is the exit the previous registration just left. Two
    // registrations put a hold on it; the trace still decides whether it moved.
    const rounds = Math.max(1, Math.floor(passes))
    for (let pass = 0; pass < rounds; pass += 1) {
      const failure = await this.#register()
      if (failure) return { ok: false, error: failure }
      if (pass + 1 < rounds) await sleep(1_500)
    }

    this.#rotations += 1

    // Re-registration drops proxy mode, so it is re-applied before anything probes. The
    // transport stays as set; a rotation only re-arms the proxy, not the whole prepare.
    const prepared = await this.prepare(this.#port, false)
    if (prepared) return { ok: false, error: prepared }

    return { ok: true, error: "" }
  }

  /**
   * One delete-and-register cycle. Returns "" on success, the reason otherwise.
   *
   * `delete` failing with "Missing registration" is not an error — the daemon already has
   * no registration, which is the state this call wants. The reverse case, `new` failing
   * because an old registration is "still around", is retried once after a delete, because
   * the daemon's own GC is not synchronous.
   */
  async #register(): Promise<string> {
    // The tunnel owns the exit address, not the registration: three registrations in a row
    // were served the same IP while the connection stayed up. Dropping the tunnel is the only
    // step that actually moves the address, so a rotation starts there.
    await this.#cli(["disconnect"], CONTROL_TIMEOUT_MS)

    const removed = await this.#cli(["registration", "delete"], CONTROL_TIMEOUT_MS)
    if (removed.code !== 0 && !/missing registration/i.test(removed.stderr)) {
      return firstLine(removed.stderr) || `registration delete exited ${removed.code}`
    }

    let registered = await this.#cli(["registration", "new"], REGISTER_TIMEOUT_MS)

    if (registered.code !== 0 && /still around/i.test(registered.stderr)) {
      await this.#cli(["registration", "delete"], CONTROL_TIMEOUT_MS)
      registered = await this.#cli(["registration", "new"], REGISTER_TIMEOUT_MS)
    }

    if (registered.code !== 0) {
      return registered.timedOut
        ? `registration new timed out after ${Math.round(REGISTER_TIMEOUT_MS / 1000)}s`
        : firstLine(registered.stderr) || `registration new exited ${registered.code}`
    }

    // Bring the tunnel back up on the new registration; the proxy is re-armed afterwards
    // because re-registration clears proxy mode.
    await this.#cli(["connect"], CONNECT_TIMEOUT_MS)

    return ""
  }

  /** True when the local proxy answers and the trace says WARP is carrying it. */
  async healthy(timeoutMs: number) {
    const outcome = await probe(this.endpoint, timeoutMs)
    return {
      alive: outcome.ok,
      latencyMs: outcome.latencyMs,
      detail: outcome.ok ? "" : outcome.error,
      trace: outcome.ok ? outcome.trace : null,
    }
  }
}

/**
 * Download the official installer and install it silently.
 *
 * Windows: the MSI answers to `msiexec /qn`. When the process is not elevated, msiexec
 * refuses per-machine installs, so the installer is opened for the user — one UAC
 * consent, still no manual steps beyond clicking Yes.
 *
 * macOS: the pkg installs through `installer`, which needs root, so the whole command
 * runs once through `osascript` with administrator privileges.
 *
 * Linux: the distro's package manager installs `cloudflare-warp` from Cloudflare's
 * repository, which an admin setup usually already has configured. `sudo -n` first, so a
 * passwordless setup never hangs on a prompt; `pkexec` as the visible fallback.
 */
async function bootstrap(): Promise<void> {
  const platform = process.platform

  if (platform === "win32") {
    const file = await download(DOWNLOAD_URLS.win32, "Cloudflare-WARP.msi")
    if (!file) return

    const installed = await run(
      "msiexec",
      ["/i", file, "/qn", "/norestart"],
      { timeoutMs: INSTALL_TIMEOUT_MS },
    )
    if (installed.code === 0) return

    // Not elevated (or the MSI refused a silent run): hand the file to the shell, which
    // asks for consent through UAC and runs the same installer.
    await run("msiexec", ["/i", file, "/passive", "/norestart"], { timeoutMs: INSTALL_TIMEOUT_MS }).catch(
      () => undefined,
    )
    return
  }

  if (platform === "darwin") {
    const file = await download(DOWNLOAD_URLS.darwin, "Cloudflare-WARP.pkg")
    if (!file) return

    await run(
      "osascript",
      ["-e", `do shell script "installer -pkg ${JSON.stringify(file)} -target /" with administrator privileges`],
      { timeoutMs: INSTALL_TIMEOUT_MS },
    )
    return
  }

  if (platform === "linux") {
    const manager = await Promise.all([
      which("apt-get"),
      which("dnf"),
      which("yum"),
      which("zypper"),
    ]).then((found) => found.find(Boolean))
    if (!manager) return

    const name = manager === "apt-get" ? "apt-get" : manager
    const args =
      manager === "apt-get"
        ? ["install", "-y", "cloudflare-warp"]
        : ["install", "-y", "cloudflare-warp"]

    const passwordless = await run("sudo", ["-n", name, ...args], { timeoutMs: INSTALL_TIMEOUT_MS })
    if (passwordless.code === 0) return

    await run("pkexec", [name, ...args], { timeoutMs: INSTALL_TIMEOUT_MS }).catch(() => undefined)
  }
}

/** Stream a URL to a temp file; returns the path, or null when the download did not land. */
async function download(url: string, name: string): Promise<string | null> {
  try {
    const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
    if (!response.ok || !response.body) return null

    const target = join(tmpdir(), `vipercode-${name}`)
    const handle = openSync(target, "w")
    const reader = response.body.getReader()

    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) writeSync(handle, value)
      }
    } finally {
      closeSync(handle)
    }

    return target
  } catch {
    return null
  }
}

async function which(name: string): Promise<string | null> {
  const probe = await run("which", [name], { timeoutMs: 5_000 }).catch(() => null)
  return probe && probe.code === 0 ? name : null
}

function firstLine(value: string) {
  return value.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? ""
}

export function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}
