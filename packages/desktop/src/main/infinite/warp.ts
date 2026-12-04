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
import { spawn, type ChildProcess } from "node:child_process"
import { closeSync, existsSync, openSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { run, type RunResult } from "./exec"
import { probe } from "./trace"

/**
 * `registration new` renegotiates keys and reconnects; it is never a quick call, but it is
 * also not a two-minute one. At 120s a single stuck registration could outlast the whole
 * rotation budget on its own, so the ceiling now sits inside a normal rotation window.
 */
const REGISTER_TIMEOUT_MS = 35_000
/** Status and mode switches are local IPC to the daemon and answer immediately. */
const CONTROL_TIMEOUT_MS = 20_000
/**
 * How long to wait for the tunnel to report connected after `connect` is issued.
 *
 * This used to be 60s, and `prepare` spent it *before* asking the daemon to connect at
 * all: a freshly registered client is disconnected by definition, so every rotation
 * burned the full minute waiting for a state nothing had requested yet. The wait now
 * starts after the connect, and a healthy MASQUE handshake lands well inside this.
 */
const CONNECT_TIMEOUT_MS = 25_000
/**
 * A bounce handshake is a reconnect on an existing registration, not a fresh negotiation.
 * When it has not settled in this long the tunnel is not coming back on its own, and the
 * rotation falls through to a registration instead of holding the panel on "rotating".
 */
/**
 * A quick hop skips the key rotation and endpoint reset, so the handshake is a plain
 * reconnect: measured at 0.4s here, against 2.7s for the full bounce. The shorter budget
 * only has to cover a reconnect that is already in progress.
 */
const QUICK_CONNECT_TIMEOUT_MS = 2_500
const BOUNCE_CONNECT_TIMEOUT_MS = 3_000

/**
 * Which transport the daemon is actually tunnelling over. The rung is chosen from this,
 * not from an attempt index: a WireGuard lane moves its exit by rotating keys, a MASQUE
 * lane only moves it by registering again, and a daemon that will not say which is which
 * is treated as MASQUE because a register always works and a bounce never clears a limit.
 */
export type LaneProtocol = "wireguard" | "masque" | "unknown"

/** A failure the caller can branch on without reading prose. */
export type WarpFailure =
  | { readonly kind: "registration-missing" }
  | { readonly kind: "text"; readonly message: string }

/** Cloudflare sometimes answers registration new with this transient daemon/API fault. */
export function isWarpApiFailure(text: string) {
  return /failed to (?:communicate with|contact) the warp api/i.test(text)
}

/**
 * Where the client that ships with this build lives.
 *
 * The installer carries Cloudflare's own warp-cli.exe and warp-svc.exe under
 * extraResources, so a rotation never depends on the machine having WARP installed — and
 * never opens a UAC prompt mid-session. A dev checkout resolves the same folder through
 * the workspace or an explicit override.
 */
function bundleDirectories(): string[] {
  const candidates = [
    process.env.VIPERCODE_WARP_DIR,
    join(process.resourcesPath ?? "", "warp"),
    join(process.cwd(), "packages", "desktop", "resources", "warp"),
    join(process.cwd(), "resources", "warp"),
  ]
  return candidates.filter((candidate): candidate is string => !!candidate && existsSync(candidate))
}

const CANDIDATES = [
  ...bundleDirectories().map((directory) => join(directory, "warp-cli.exe")),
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
  #daemon: ChildProcess | null = null
  #daemonDeadline = 0
  #protocol: LaneProtocol = "unknown"
  #tos = true
  #note = ""

  get port() {
    return this.#port
  }

  /** The transport resolved at prepare time. Cached for the process; never sniffed per hop. */
  get protocol(): LaneProtocol {
    return this.#protocol
  }

  /** The last thing worth saying on the watch line, cleared by whoever reads it. */
  takeNote() {
    const note = this.#note
    this.#note = ""
    return note
  }

  /** The local HTTP proxy WARP exposes in proxy mode. */
  get endpoint() {
    return `http://127.0.0.1:${this.#port}`
  }

  /**
   * Resolve the client, and never cache a miss. A failed bootstrap used to pin the
   * binary to null for the life of the process, so installing the client afterwards
   * still left the lane answering "warp-cli not installed" until a restart. Only a real
   * binary is cached; a miss waits for the installer to land, at 200ms, for two minutes.
   */
  async find(): Promise<string | null> {
    if (this.#resolved) return this.#binary

    const found = await this.#scan()
    if (found) {
      this.#resolved = true
      this.#binary = found
      return found
    }

    // The client is missing, not broken: install it once, then look again. Concurrent
    // callers share one bootstrap.
    await this.#bootstrap()

    const deadline = Date.now() + 120_000
    for (;;) {
      const again = await this.#scan()
      if (again) {
        this.#resolved = true
        this.#binary = again
        return again
      }
      if (Date.now() >= deadline) return null
      await sleep(200)
    }
  }

  async #scan(): Promise<string | null> {
    // Every candidate answers locally, so the probe is one parallel fan, not a serial
    // walk: one missing path no longer gates the others behind its full timeout.
    // A path that is not on disk cannot answer, so the 200ms install poll costs one
    // existsSync per candidate instead of one process spawn.
    const present = CANDIDATES.filter((candidate) => existsSync(candidate))
    const results = await Promise.all(
      present.map(async (candidate) => {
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

  /**
   * Start the daemon this build ships when nothing is answering.
   *
   * A packaged app runs the client from extraResources, so there is no Windows service to
   * fall back on: if warp-svc is not running, every verb answers 'Unable to connect to the
   * CloudflareWARP service' and the lane can never rotate. The daemon is spawned once and
   * reused for the life of the process; a daemon that answers is never replaced, because
   * killing it mid-handshake is what leaves a half-written registration behind.
   */
  async #ensureDaemon(): Promise<void> {
    if (process.platform !== "win32") return
    if (this.#daemon && !this.#daemon.killed) return
    if (Date.now() < this.#daemonDeadline) return

    const directory = bundleDirectories()[0]
    if (!directory) return
    const service = join(directory, "warp-svc.exe")
    if (!existsSync(service)) return

    const binary = await this.find()
    if (!binary) return

    const status = await run(binary, ["--accept-tos", "status"], { timeoutMs: CONTROL_TIMEOUT_MS })
    if (status.code === 0) {
      // A daemon that answers — ours or the machine's own — is left alone for a minute so a
      // rotation is not paying a status round trip before every verb.
      this.#daemonDeadline = Date.now() + 60_000
      return
    }

    // Only a missing service is ours to fix. Any other failure is a real answer from a
    // daemon that is up, and spawning a second one would fight it for the registration.
    const detail = status.stdout + " " + status.stderr
    if (!/unable to connect|service|1056|1060|not running|rpc/i.test(detail)) return
    // A failed start is not retried on every verb; the lockout keeps a broken binary from
    // turning each rotation into a process spawn storm.
    this.#daemonDeadline = Date.now() + 30_000

    try {
      const child = spawn(service, [], { cwd: directory, windowsHide: true, stdio: "ignore" })
      child.once("exit", () => {
        if (this.#daemon === child) this.#daemon = null
      })
      this.#daemon = child
    } catch {
      return
    }

    const deadline = Date.now() + 8_000
    while (Date.now() < deadline) {
      const again = await run(binary, ["--accept-tos", "status"], { timeoutMs: CONTROL_TIMEOUT_MS })
      if (again.code === 0) {
        this.#daemonDeadline = 0
        return
      }
      await sleep(150)
    }
  }

  /** Stop the daemon this process started. An installed service is never touched. */
  stopDaemon() {
    const child = this.#daemon
    if (!child) return
    this.#daemon = null
    try {
      child.kill()
    } catch {}
  }

  /**
   * One daemon control verb, retried once when the deadline fired.
   *
   * `mode proxy` and `proxy port` answer from local IPC, but a daemon in the middle of a
   * MASQUE handshake can hold the request past the budget. The first call times out, the
   * verb is idempotent, so a single retry with a longer deadline recovers it instead of
   * failing the rotation.
   */
  async #control(args: readonly string[]) {
    const first = await this.#cli(args, CONTROL_TIMEOUT_MS)
    if (!first.timedOut) return first
    return this.#cli(args, CONTROL_TIMEOUT_MS * 3)
  }

  /** A control verb that failed for a reason, in words the panel can show. */
  #controlFailure(verb: string, result: RunResult) {
    if (result.timedOut) return `the WARP daemon did not answer "${verb}" in time`
    return firstLine(result.stderr) || firstLine(result.stdout) || `warp-cli refused "${verb}" (exit ${result.code})`
  }

  async #cli(args: readonly string[], timeoutMs: number) {
    const binary = await this.find()
    if (!binary) return { code: 127, stdout: "", stderr: "warp-cli not installed", timedOut: false }
    // The first call after a cold boot pays one status round-trip; the next minute of calls
    // returns on the deadline check without touching the service again.
    if (!this.#daemon && Date.now() >= this.#daemonDeadline) await this.#ensureDaemon().catch(() => undefined)
    // `--accept-tos` is only meaningful until the daemon has recorded the consent, and
    // it is one more token to parse on every verb. It is dropped after the first verb
    // that succeeds.
    const argv = this.#tos ? ["--accept-tos", ...args] : args
    const result = await run(binary, argv, { timeoutMs })
    if (result.code === 0) this.#tos = false
    // A dead service is retried on the next verb instead of waiting out the minute.
    if (/unable to connect|1056|1060|not running/i.test(result.stdout + result.stderr)) this.#daemonDeadline = 0
    return result
  }

  async status(): Promise<WarpStatus> {
    if (!(await this.find())) return { found: false, connected: false, detail: "warp-cli not installed" }

    const result = await this.#cli(["status"], CONTROL_TIMEOUT_MS)
    const text = `${result.stdout}\n${result.stderr}`.trim()
    // "Status update: Connected" on older daemons, "Status: Connected" on newer ones,
    // plain "Connected" on some builds — anything but the word "Disconnected" counts.
    const connected = /(?<!dis)connected/i.test(text)
    // The reason lives on the third line — `Status update: Unable` / `Reason: Registration
    // Missing due to: Does not exist in API`. Keeping only the first line hid the word
    // "registration" from every caller that checks for it, so a daemon that could never
    // connect was waited on for the full connect budget instead of being repaired.
    return { found: true, connected, detail: text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join(" · ") }
  }

  /**
   * Decide the transport once, then never ask again in this process.
   *
   * WireGuard is the fast rung: `tunnel rotate-keys` renegotiates the peer session on the
   * existing registration, so Cloudflare hands back a new exit with no API call at all.
   * MASQUE has no such verb, so its lane registers. The choice is made from the daemon's
   * own readback, not from a guess about the platform.
   */
  async ensureProtocol(): Promise<string> {
    const forced = process.env.VIPERCODE_WARP_PROTOCOL?.trim().toLowerCase()

    if (forced === "wireguard" || forced === "masque") {
      this.#protocol = forced
      return ""
    }

    if (this.#protocol !== "unknown") return ""
    if (!(await this.find())) return "warp-cli not installed"

    let first = ""
    const wireguard = await this.#control(["tunnel", "protocol", "set", "WireGuard"])
    if (wireguard.code !== 0) first = this.#controlFailure("tunnel protocol set WireGuard", wireguard)
    if ((await this.#readProtocol()) === "wireguard") {
      this.#protocol = "wireguard"
      return ""
    }

    const masque = await this.#control(["tunnel", "protocol", "set", "MASQUE"])
    if (masque.code !== 0 && !first) first = this.#controlFailure("tunnel protocol set MASQUE", masque)
    if ((await this.#readProtocol()) === "masque") {
      this.#protocol = "masque"
      return ""
    }

    this.#protocol = "unknown"
    return first || "WARP did not report a protocol"
  }

  async #readProtocol(): Promise<LaneProtocol> {
    const read = await this.#cli(["tunnel", "protocol"], CONTROL_TIMEOUT_MS)
    const text = `${read.stdout} ${read.stderr}`.toLowerCase()
    if (/wireguard/.test(text)) return "wireguard"
    if (/masque/.test(text)) return "masque"
    return "unknown"
  }

  /**
   * Put the daemon in proxy mode on `port`. Safe to call on every activation: the commands
   * are idempotent and each one is time-bounded on its own. `full` settles the transport
   * first; a rotation skips that, since the protocol is cached for the process.
   */
  async prepare(port: number, full = true): Promise<string> {
    this.#port = port

    // The transport is settled once per process. A WireGuard lane moves its exit by
    // rotating keys; a MASQUE lane by registering. Re-reading the protocol on every
    // activation was a daemon round-trip that never changed its answer.
    if (full) await this.ensureProtocol()

    // Mode then port, not both at once. The daemon serializes its own verbs, and a rotation
    // that arrives while it is renegotiating the tunnel made the second call miss the control
    // budget and surface as "mode proxy exited 124". Two round-trips cost ~100ms; a missed
    // proxy mode costs a whole rotation.
    const mode = await this.#control(["mode", "proxy"])
    if (mode.code !== 0) return this.#controlFailure("mode proxy", mode)
    const portSet = await this.#control(["proxy", "port", String(port)])
    if (portSet.code !== 0) return this.#controlFailure("proxy port", portSet)

    // One cheap status read decides whether a connect is needed at all. Waiting first was
    // the old shape and it stalled every fresh registration for the whole connect budget.
    const now = await this.status()
    if (now.connected) return ""
    // A daemon with no registration cannot connect, and waiting out the connect budget for
    // it is a straight twenty-five seconds of "rotating". Answer at once; the caller repairs.
    if (/registration/i.test(now.detail)) return "registration missing"
    await this.#cli(["connect"], CONNECT_TIMEOUT_MS)
    return (await this.#waitConnected(CONNECT_TIMEOUT_MS)) ? "" : "WARP did not report connected"
  }

  /**
   * Drop the tunnel and raise it again. The registration is untouched: no Cloudflare API
   * call is made, so this works during a registration outage and costs about half a second.
   *
   * The status preflight is what keeps a broken daemon cheap. When the registration is gone
   * ("Registration Missing due to: Does not exist in API") a `connect` can never succeed, and
   * waiting out the connect budget for it is the thirty-second stall the panel used to show.
   * The caller gets the reason in one local round-trip and repairs instead.
   */
  async bounce(deep = true): Promise<{ ok: boolean; error: string; failure?: WarpFailure }> {
    if (!(await this.find())) return { ok: false, error: "warp-cli not installed" }
    const before = await this.status()
    if (!before.connected && /registration/i.test(before.detail)) {
      return { ok: false, error: "registration missing", failure: { kind: "registration-missing" } }
    }

    // The WireGuard rung: rotate the peer keys and clear any pinned endpoint, then
    // reconnect. The registration is untouched, so no WARP API call is made; Cloudflare
    // negotiates a new peer session and hands back a fresh IPv6 exit.
    if (deep) {
      const keys = await this.#cli(["tunnel", "rotate-keys"], CONTROL_TIMEOUT_MS)

      if (keys.code !== 0) {
        // A daemon that refuses the key rotation still holds a working registration.
        // One register is a cheaper answer than a dead hop, and the lane stays WireGuard
        // so the next line rotates keys again.
        this.#note = "wg rotate-keys refused, fell back to register"
        const failure = await this.#register()
        if (failure) return { ok: false, error: failure, failure: { kind: "text", message: failure } }
        this.#rotations += 1
        void this.prepare(this.#port, false).then((error) => {
          if (error) this.#note = error
        })
        return { ok: true, error: "" }
      }

      await this.#cli(["tunnel", "endpoint", "reset"], CONTROL_TIMEOUT_MS)
    }

    await this.#cli(["disconnect"], CONTROL_TIMEOUT_MS)
    const connected = await this.#cli(["connect"], CONNECT_TIMEOUT_MS)
    if (connected.code !== 0) return { ok: false, error: firstLine(connected.stderr) || `connect exited ${connected.code}` }
    const budget = deep ? BOUNCE_CONNECT_TIMEOUT_MS : QUICK_CONNECT_TIMEOUT_MS
    if (!(await this.#waitConnected(budget))) {
      return { ok: false, error: "WARP did not report connected after a bounce" }
    }

    this.#rotations += 1
    // A connected tunnel is a successful hop. The proxy is already armed from the last
    // prepare, so re-asserting it runs behind the caller's probe: an error here is a note
    // on the watch line, not a reason to throw the hop away and register again.
    void this.prepare(this.#port, false).then((error) => {
      if (error) this.#note = error
    })
    return { ok: true, error: "" }
  }

  async #waitConnected(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    // A reconnect lands in a couple of hundred milliseconds; the first poll is 50ms so
    // the edge is found on the poll it happens, and the backoff caps at 250ms so a slow
    // handshake never costs more than a quarter second of blindness.
    let delay = 50

    while (Date.now() < deadline) {
      const status = await this.status()
      if (status.connected) return true
      await sleep(delay)
      // A MASQUE handshake settles in a couple of seconds; polling every 100ms early and
      // capping at 400ms finds that edge roughly twice as fast as the old 1s ceiling.
      delay = Math.min(250, Math.round(delay * 1.35))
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
  async rotate(
    passes = 1,
    kind: "bounce" | "register" = "register",
    deep = true,
  ): Promise<{ ok: boolean; error: string }> {
    if (!(await this.find())) return { ok: false, error: "warp-cli not installed" }

    // A bounce never touches the WARP API, so Cloudflare's registration fault cannot strand
    // the tunnel, and it moves the exit in well under a second. It is the whole rotation.
    if (kind === "bounce") return this.bounce(deep)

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
  /**
   * Retry Cloudflare's registration fault before giving up on this pass.
   *
   * The fault is on Cloudflare's side and clears on its own schedule: two retries inside a
   * second or two were not enough, and each give-up left the daemon with no registration at
   * all, which is the state that parked the app on a dead exit. Four attempts with a growing
   * pause ride out a short outage; the whole ladder is still bounded by the rotation budget.
   */
  async #registerNew() {
    let registered = await this.#cli(["registration", "new"], REGISTER_TIMEOUT_MS)
    for (
      let retry = 1;
      retry <= 3 && registered.code !== 0 && isWarpApiFailure(registered.stdout + "\n" + registered.stderr);
      retry += 1
    ) {
      await sleep(500)
      // A retry after a timeout must not orphan the device the previous attempt may have
      // created: delete first, every time, not only before the first pass.
      await this.#cli(["registration", "delete"], CONTROL_TIMEOUT_MS)
      registered = await this.#cli(["registration", "new"], REGISTER_TIMEOUT_MS)
    }
    return registered
  }

  /**
   * Bring a broken daemon back: drop whatever registration survived, register once more and
   * re-arm the proxy.
   *
   * `status` answering "Registration Missing due to: Does not exist in API" means the local
   * daemon and Cloudflare disagree, and every request through the tunnel then fails at the
   * socket. Re-registering is the only repair that does not need a service restart.
   */
  async repair(): Promise<string> {
    if (!(await this.find())) return "warp-cli not installed"
    // A repair re-negotiates the tunnel, so it is the one place the transport is read
    // again after a daemon restart put it back to its default.
    await this.ensureProtocol()
    await this.#cli(["disconnect"], CONTROL_TIMEOUT_MS)
    await this.#cli(["registration", "delete"], CONTROL_TIMEOUT_MS)
    const registered = await this.#registerNew()
    if (registered.code !== 0) {
      return registered.timedOut
        ? `registration new timed out after ${Math.round(REGISTER_TIMEOUT_MS / 1000)}s`
        : firstLine(registered.stderr) || `registration new exited ${registered.code}`
    }
    this.#rotations += 1
    return this.prepare(this.#port, true)
  }

  async #register(): Promise<string> {
    // The tunnel owns the exit address, not the registration: three registrations in a row
    // were served the same IP while the connection stayed up. Dropping the tunnel is the only
    // step that actually moves the address, so a rotation starts there.
    await this.#cli(["disconnect"], CONTROL_TIMEOUT_MS)

    const removed = await this.#cli(["registration", "delete"], CONTROL_TIMEOUT_MS)
    if (removed.code !== 0 && !/missing registration/i.test(removed.stderr)) {
      return firstLine(removed.stderr) || `registration delete exited ${removed.code}`
    }

    let registered = await this.#registerNew()

    if (registered.code !== 0 && /still around/i.test(registered.stderr)) {
      await this.#cli(["registration", "delete"], CONTROL_TIMEOUT_MS)
      registered = await this.#registerNew()
    }

    if (registered.code !== 0) {
      return registered.timedOut
        ? `registration new timed out after ${Math.round(REGISTER_TIMEOUT_MS / 1000)}s`
        : firstLine(registered.stderr) || `registration new exited ${registered.code}`
    }

    // prepare() brings the tunnel back and re-arms proxy mode. A second connect here
    // only adds a daemon round-trip on the recovery hot path.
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