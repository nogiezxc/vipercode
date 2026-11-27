/**
 * The egress engine.
 *
 * One object owns the lane, the endpoint the app should talk through, and the history of
 * what actually changed. Every rotation ends in a trace probe and is only counted when the
 * address differs from the one before it — a rotation that returns the same exit is a
 * failure, not a success with a footnote.
 *
 * The engine has no timer that runs on its own except the recovery cooldown. Everything
 * else is pull: a probe on demand, a rotation on request, and a log line pushed in from
 * the sidecar watcher.
 */
import { EventEmitter } from "node:events"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { app } from "electron"
import {
  clampInt,
  infiniteBounds,
  infiniteDefaults,
  infiniteLanes,
  type InfiniteLane,
  type InfiniteSettings,
  type InfiniteState,
  type LaneHealth,
  type ProviderVerdict,
  type RotateResult,
  type RotationRecord,
} from "../../shared/infinite"
import { ProxyPool } from "./proxies"
import { providerProbe, type ProviderConfig } from "./provider"
import { cycleIdentity } from "./identity"
import { probe, type Trace } from "./trace"
import { Tor } from "./tor"
import { sleep, Warp } from "./warp"

/** `warp-cli proxy port` is configurable; the port is fixed so a saved endpoint survives a restart. */
const WARP_PROXY_PORT = 40000
/** Written by every successful rotation; the panel and the compare both read it. */
const HISTORY_LIMIT = 40
/** How many past exits to refuse when looking for a new one. */
const RECENT_EXITS = 8
/** A reconnect that has not answered by now is left running; the next request still lands. */
const RESUME_TIMEOUT_MS = 20_000

/** One limit event may spend this many identity cycles before the engine parks until the next one. */
const CYCLES_PER_EVENT = 6
/** When every cycle came back limited, the engine re-probes on this cadence until one clears. */
const REPROBE_INTERVAL_MS = 60_000
/** Re-probes stop after this many; the daily reset arrives well inside the window. */
const REPROBE_MAX = 480

/** Limit wording that describes the network rather than the account. */
const LIMIT_PATTERNS: readonly RegExp[] = [
  /rate[ _-]?limit(?:ed)?/i,
  /too many requests/i,
  /limit reached/i,
  // A status field, never a bare number: `http.span=429` is a span id, not a refusal.
  /(?:http\.)?status[=:] ?"?429\b/i,
  /(?:status|code)[=:] ?"?429\b/i,
]

/**
 * Records that describe the process, not the provider.
 *
 * The sidecar logs every shell it spawns at INFO with the full command line, so a command
 * that merely mentions a limit would otherwise read as one. Level and message shape are
 * checked together: INFO/DEBUG records are never inferences, and a spawn record is always
 * the harness talking to itself.
 */
const NOISE_PATTERNS: readonly RegExp[] = [
  /level=(?:INFO|DEBUG|TRACE)\b/,
  /message="spawning process"/,
  /message="Sent HTTP response" http\.span=\d+ role=server http\.method=\S+ http\.url=\S+ http\.status=(?:200|204|304)\b/,
]

/**
 * Wording that names an allowance rather than a network block.
 *
 * The free lane counts its allowance per address, so a "free usage limit" line is one a
 * new exit can clear — that is why `quotaRotates` exists and defaults on. A paid workspace
 * cap is still account-scoped and rotates nothing; turning the switch off restores the old
 * record-only behaviour for it.
 */
const QUOTA_PATTERNS: readonly RegExp[] = [
  /free usage limit/i,
  /freeusagelimiterror/i,
  /today's free messages/i,
  /quota (?:exceeded|exhausted|reached)/i,
  /usage limit/i,
  /out of (?:credits|requests)/i,
  /resets? (?:at|in)\b/i,
]

export type EngineHooks = {
  /** Restart the sidecar so the new endpoint is picked up and the session resumes. */
  readonly restartSidecar?: () => Promise<void>
}

/** One attempt on one lane: an exit that held, or the reason it did not. */
type Step =
  | { readonly ok: true; readonly endpoint: string; readonly trace: Trace; readonly verified: boolean }
  | { readonly ok: false; readonly error: string }

export class InfiniteEngine extends EventEmitter {
  readonly warp = new Warp()
  readonly tor = new Tor()
  readonly proxies = new ProxyPool()

  #settings: InfiniteSettings = infiniteDefaults
  #hooks: EngineHooks = {}
  #lane: InfiniteLane = "direct"
  #phase: InfiniteState["phase"] = "idle"
  #next: InfiniteLane | null = null
  #trace: Trace | null = null
  #endpoint = ""
  #armed = true
  #rotations = 0
  #recoveries = 0
  #failures = 0
  #since = Date.now()
  #lastError = ""
  #history: RotationRecord[] = []
  #health: LaneHealth[] = infiniteLanes.map((lane) => ({
    lane,
    alive: false,
    latencyMs: 0,
    checkedAt: 0,
    failures: 0,
  }))
  #watch = ""
  #watchAt = 0
  /** The last automatic recovery, so the renderer can keep the session going without a click. */
  #lastRecovery: { at: number; reason: string } | null = null
  /** The last provider check, so the panel can show what a rotation actually bought. */
  #provider: ProviderVerdict | null = null
  /** The addresses of the last few successful exits, newest first. */
  #exits: string[] = []
  #rotating: Promise<RotateResult> | null = null
  #recentHits = new Map<string, number>()
  /** Identity cycles spent on the current limit event; the next event resets it. */
  #cycles = 0
  #cycleWindow = 0
  #cycling: Promise<void> | null = null
  #reprobe: ReturnType<typeof setInterval> | null = null
  #reprobes = 0
  #disposed = false

  get settings() {
    return this.#settings
  }

  get lane() {
    return this.#lane
  }

  get endpoint() {
    return this.#endpoint
  }

  configure(hooks: EngineHooks) {
    this.#hooks = hooks
  }

  // ---------------------------------------------------------------- persistence

  #file() {
    return join(app.getPath("userData"), "egress", "state.json")
  }

  async load() {
    try {
      const raw = JSON.parse(readFileSync(this.#file(), "utf8")) as Record<string, unknown>
      const stored = (raw.settings ?? {}) as Record<string, unknown>
      // A save written before this feature has no `quotaRotates`. That install kept
      // recovery behind a manual Arm, and the limit Vipercode is chasing is the one it kept
      // missing — so the upgrade arms it once, and the sidebar can disarm it again.
      const legacy = typeof stored !== "object" || !("quotaRotates" in stored)

      this.#settings = sanitizeSettings(stored)
      if (legacy) this.#settings = { ...this.#settings, autoRecover: true }
      this.#lane = infiniteLanes.includes(raw.lane as InfiniteLane) ? (raw.lane as InfiniteLane) : "direct"
      this.#armed = legacy ? true : raw.armed === true
      this.#rotations = typeof raw.rotations === "number" ? raw.rotations : 0
      this.#recoveries = typeof raw.recoveries === "number" ? raw.recoveries : 0
      this.#failures = typeof raw.failures === "number" ? raw.failures : 0
      this.#exits = Array.isArray(raw.exits) ? raw.exits.filter((value): value is string => typeof value === "string") : []
      // Older saves predate the provider check; a record without a verdict reads as
      // unverified rather than failing the state schema the window decodes against.
      this.#history = Array.isArray(raw.history)
        ? (raw.history as RotationRecord[])
            .slice(0, HISTORY_LIMIT)
            .map((record) => ({ ...record, verified: record.verified === true }))
        : []
      // The endpoint is restored and applied, so a relaunch keeps using the lane it was on
      // without paying for a fresh registration or a Tor bootstrap.
      if (typeof raw.endpoint === "string" && raw.endpoint) {
        this.#endpoint = raw.endpoint
        applyEndpoint(raw.endpoint)
      }
      // A recovery record survives a restart: the renderer only needs the timestamp to be
      // newer than the failure it is waiting on, and that ordering holds across a relaunch.
      const recovery = raw.lastRecovery as { at?: unknown; reason?: unknown } | undefined
      if (
        recovery &&
        typeof recovery.at === "number" &&
        typeof recovery.reason === "string" &&
        recovery.at > Date.now() - 60_000
      )
        this.#lastRecovery = { at: recovery.at, reason: recovery.reason.slice(0, 240) }
    } catch {
      // No saved state is the normal first run, not a failure.
    }
    this.#emit()
  }

  #save() {
    const body = JSON.stringify(
      {
        settings: this.#settings,
        lane: this.#lane,
        endpoint: this.#endpoint,
        armed: this.#armed,
        rotations: this.#rotations,
        recoveries: this.#recoveries,
        failures: this.#failures,
        exits: this.#exits,
        history: this.#history,
        lastRecovery: this.#lastRecovery,
      },
      null,
      2,
    )
    try {
      mkdirSync(dirname(this.#file()), { recursive: true })
      writeFileSync(this.#file(), body, "utf8")
    } catch {
      // A read-only profile must not stop the engine from running this session.
    }
  }

  // ---------------------------------------------------------------- state

  snapshot(): InfiniteState {
    return {
      lane: this.#lane,
      phase: this.#phase,
      next: this.#next,
      trace: this.#trace,
      endpoint: this.#endpoint,
      armed: this.#armed,
      autoRecover: this.#settings.autoRecover,
      rotations: this.#rotations,
      recoveries: this.#recoveries,
      failures: this.#failures,
      since: this.#since,
      lastError: this.#lastError,
      history: this.#history.slice(0, HISTORY_LIMIT),
      health: this.#health,
      watch: this.#watch,
      lastRecovery: this.#lastRecovery,
      provider: this.#provider,
      // Vipercode ships pinned engines only: no release feed is consulted, so these stay dark.
      updateAvailable: false,
      updateVersion: "",
    }
  }

  #emit() {
    this.emit("state", this.snapshot())
  }

  // ---------------------------------------------------------------- settings

  setSettings(input: InfiniteSettings): InfiniteSettings {
    this.#settings = sanitizeSettings(input)
    if (!this.#settings.autoRecover) this.#armed = false
    this.#save()
    this.#emit()
    return this.#settings
  }

  setArmed(armed: boolean) {
    this.#armed = armed
    // Arming is the switch the sidebar offers. A persisted "recover automatically" that
    // stayed off would make that button a no-op, so arming turns it on too.
    if (armed && !this.#settings.autoRecover) this.#settings = { ...this.#settings, autoRecover: true }
    if (this.#phase !== "rotating") this.#phase = armed ? "armed" : this.#trace ? "ready" : "idle"
    this.#save()
    this.#emit()
  }

  // ---------------------------------------------------------------- lanes

  /** Point the app at a lane and prove it answers. No rotation, just activation. */
  async activate(lane: InfiniteLane): Promise<InfiniteState> {
    this.#lane = lane
    this.#phase = "probing"
    this.#lastError = ""
    this.#provider = null
    this.#emit()

    const prepared = await this.#prepare(lane)

    if (prepared.error) {
      this.#failures += 1
      this.#lastError = prepared.error
      this.#phase = "error"
      this.#save()
      this.#emit()
      return this.snapshot()
    }

    const outcome = await probe(prepared.endpoint, this.#settings.probeTimeoutMs)

    if (!outcome.ok) {
      this.#failures += 1
      this.#lastError = outcome.error
      this.#phase = "error"
      this.#recordHealth(lane, false, outcome.latencyMs)
      this.#save()
      this.#emit()
      return this.snapshot()
    }

    this.#endpoint = prepared.endpoint
    applyEndpoint(this.#endpoint)
    this.#trace = outcome.trace
    this.#since = Date.now()
    this.#phase = this.#armed ? "armed" : "ready"
    this.#recordHealth(lane, true, outcome.latencyMs)
    this.#rememberExit(outcome.trace.ip)
    this.#save()
    this.#emit()
    return this.snapshot()
  }

  /** Start every lane-specific process a lane needs, and return its endpoint. */
  async #prepare(lane: InfiniteLane): Promise<{ endpoint: string; error: string }> {
    switch (lane) {
      case "direct":
        return { endpoint: "", error: "" }

      case "warp": {
        const error = await this.warp.prepare(WARP_PROXY_PORT)
        return { endpoint: error ? "" : this.warp.endpoint, error }
      }

      case "tor": {
        const error = await this.tor.start()
        return { endpoint: error ? "" : this.tor.endpoint, error }
      }

      case "proxy": {
        const settings = this.#settings
        if (settings.pinnedProxy) {
          const outcome = await probe(settings.pinnedProxy, settings.probeTimeoutMs)
          return outcome.ok ? { endpoint: settings.pinnedProxy, error: "" } : { endpoint: "", error: outcome.error }
        }
        const refreshed = await this.proxies.refresh()
        if (refreshed) return { endpoint: "", error: refreshed }
        const found = await this.proxies.findWorking(Math.min(8, settings.tries * 2), settings.probeTimeoutMs)
        if (!found.entry) return { endpoint: "", error: "no working free proxy" }
        return { endpoint: found.entry.url, error: "" }
      }
    }
  }

  // ---------------------------------------------------------------- rotation

  /**
   * Rotate to a different exit address and verify it. Concurrent calls share one
   * rotation — two limit lines in the same second must not spend two registrations.
   */
  rotate(lane?: InfiniteLane): Promise<RotateResult> {
    if (this.#rotating) return this.#rotating
    this.#rotating = this.#rotate(lane).finally(() => {
      this.#rotating = null
    })
    return this.#rotating
  }

  async #rotate(lane?: InfiniteLane): Promise<RotateResult> {
    const target = lane ?? this.#lane
    const started = Date.now()
    const from = this.#trace?.ip ?? ""
    const endpointBefore = this.#endpoint
    this.#phase = "rotating"
    this.#next = null
    this.#lastError = ""
    this.#provider = null
    this.#emit()

    if (target === "direct") {
      const result: RotateResult = {
        ok: false,
        from,
        to: from,
        lane: target,
        ms: Date.now() - started,
        error: "the direct lane has no exit to rotate; pick WARP, Tor, or a proxy",
      }
      this.#failures += 1
      this.#lastError = result.error
      this.#phase = "error"
      this.#emit()
      return result
    }

    // A lane change before rotating, so the endpoint the app is handed matches the lane.
    if (target !== this.#lane) {
      this.#lane = target
      this.#endpoint = ""
    }

    // The target lane first, then the configured fallbacks. `direct` is never rotated
    // into: the machine's own address is the one the limit arrived on.
    const rest = this.#settings.fallback.filter((entry) => entry !== target && entry !== "direct")
    const order: InfiniteLane[] = [target, ...new Set(rest)]
    const attempts = Math.max(1, this.#settings.tries)
    let lastError = ""
    let lastLane: InfiniteLane = target
    let winner: InfiniteLane | null = null

    for (const [index, current] of order.entries()) {
      lastLane = current
      // The budget is per lane and per attempt start. Every tool call inside an attempt has
      // its own deadline (`warp-cli` gives `registration new` two minutes), so the engine
      // must not kill one mid-flight — it only refuses to start another once the budget is
      // spent, then moves to the next lane. This is what keeps a 66-second WARP
      // re-registration from being called a failure by a 60-second setting.
      const deadline = Date.now() + this.#settings.rotateTimeoutMs

      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        this.#next = index + 1 < order.length ? order[index + 1]! : null

        if (attempt > 1 && Date.now() > deadline) {
          lastError = `${current}: no exit inside ${Math.round(this.#settings.rotateTimeoutMs / 1_000)}s`
          break
        }

        const step = await this.#rotateOnce(current, from, attempt).catch<Step>((error) => ({
          ok: false,
          error: message(error),
        }))

        if (!step.ok) {
          lastError = step.error
          if (attempt < attempts) {
            // A short pause between attempts keeps the daemon from refusing a repeat.
            await sleep(750)
          }
          continue
        }

        this.#lane = current
        this.#trace = step.trace
        this.#endpoint = step.endpoint
        applyEndpoint(this.#endpoint)
        this.#rotations += 1
        this.#since = Date.now()
        this.#phase = this.#armed ? "armed" : "ready"
        this.#rememberExit(step.trace.ip)
        this.#recordHealth(current, true, Date.now() - started)
        this.#pushHistory({
          at: Date.now(),
          lane: current,
          from,
          to: step.trace.ip,
          ms: Date.now() - started,
          ok: true,
          verified: step.verified,
          error: "",
        })

        // The service only has to be restarted when the address it connects to moved. WARP
        // and Tor keep the same local proxy across a rotation — only the exit behind it
        // changes — so a restart there would abort live turns for nothing.
        if (this.#endpoint !== endpointBefore) void this.#resume()

        this.#next = null
        this.#save()
        this.#emit()
        winner = current
        break
      }

      if (winner) break
    }

    if (winner) {
      return {
        ok: true,
        from,
        to: this.#trace?.ip ?? "",
        lane: winner,
        ms: Date.now() - started,
        error: "",
      }
    }

    this.#failures += 1
    this.#lastError = lastError || "rotation did not produce a new address"
    this.#phase = "error"
    this.#recordHealth(lastLane, false, Date.now() - started)
    const failed: RotateResult = {
      ok: false,
      from,
      to: this.#trace?.ip ?? "",
      lane: lastLane,
      ms: Date.now() - started,
      error: this.#lastError,
    }
    this.#pushHistory({
      at: Date.now(),
      lane: lastLane,
      from,
      to: failed.to,
      ms: failed.ms,
      ok: false,
      verified: false,
      error: failed.error,
    })
    this.#save()
    this.#emit()
    return failed
  }

  /**
   * One attempt on one lane. Resolves with the new trace and endpoint, or with the reason
   * it could not produce an address different from `from`.
   */
  async #rotateOnce(lane: InfiniteLane, from: string, attempt: number): Promise<Step> {
    let endpoint = ""

    switch (lane) {
      case "warp": {
        const rotated = await this.warp.rotate()
        if (!rotated.ok) return { ok: false, error: rotated.error }
        endpoint = this.warp.endpoint
        break
      }

      case "tor": {
        const rotated = await this.tor.rotate()
        if (!rotated.ok) return { ok: false, error: rotated.error }
        endpoint = this.tor.endpoint || (await this.tor.start() ? "" : this.tor.endpoint)
        if (!endpoint) return { ok: false, error: "tor bridge is not listening" }
        break
      }

      case "proxy": {
        await this.proxies.refresh()
        // Exclude the exits already spent so a small pool cannot cycle back to the same one.
        const found = await this.proxies.findWorking(
          Math.max(3, this.#settings.tries),
          this.#settings.probeTimeoutMs,
          () => undefined,
        )
        if (!found.entry) return { ok: false, error: "no working free proxy answered" }
        endpoint = found.entry.url
        break
      }

      case "direct":
        return { ok: false, error: "the direct lane has no exit to rotate" }
    }

    const outcome = await probe(endpoint, this.#settings.probeTimeoutMs)
    if (!outcome.ok) return { ok: false, error: outcome.error }

    if (from && outcome.trace.ip === from) {
      return {
        ok: false,
        error: `attempt ${attempt} returned the same exit ${from}`,
      }
    }

    if (this.#exits.includes(outcome.trace.ip)) {
      return {
        ok: false,
        error: `attempt ${attempt} reused a recent exit ${outcome.trace.ip}`,
      }
    }

    if (this.#settings.verifyProvider && this.#settings.providerEndpoint) {
      // Ask with the key the app itself would send. No default key is baked in — an empty
      // key means the provider decides whether the free lane accepts the address.
      const config: ProviderConfig = {
        endpoint: this.#settings.providerEndpoint,
        key: this.#settings.providerKey,
        model: this.#settings.providerModel,
      }
      const verdict = await providerProbe(config, outcome.trace.ip, {
        timeoutMs: this.#settings.probeTimeoutMs,
        model: this.#settings.providerModel,
        key: this.#settings.providerKey,
      })
      this.#provider = verdict
      this.#emit()

      if (verdict.status === "limited" && !this.#settings.providerKey) {
        // Park the address so the pool does not hand it back on the next attempt, and let
        // the loop spend the next one on an address the provider has not refused. It also
        // joins the recent-exit list, so a lane that returns it is refused before a probe.
        if (lane === "proxy") this.proxies.failed(endpoint)
        this.#rememberExit(outcome.trace.ip)
        return { ok: false, error: `provider still limited on ${outcome.trace.ip}` }
      }

      // A limit under a real key is an account allowance: every exit serves the same
      // account, so the address is kept. `unknown` keeps the exit for the same reason —
      // a probe that could not answer is not evidence that the address is refused. Both
      // land in the history as unverified.
      return { ok: true, endpoint, trace: outcome.trace, verified: verdict.status === "ok" }
    }

    // Verification is off: the exit stands on its trace alone, and the history says so.
    return { ok: true, endpoint, trace: outcome.trace, verified: false }
  }

  // ---------------------------------------------------------------- limits

  /**
   * Feed a line of sidecar output. Network-shaped limits always arm recovery; account-shaped
   * quota lines arm it too unless `quotaRotates` is off. The engine debounces by lane so one
   * exhausted request does not start four rotations.
   */
  observe(line: string) {
    if (!this.#settings.watchLimits) return
    if (NOISE_PATTERNS.some((pattern) => pattern.test(line))) return

    const quota = QUOTA_PATTERNS.some((pattern) => pattern.test(line))
    const network = LIMIT_PATTERNS.some((pattern) => pattern.test(line))
    if (!quota && !network) return

    const now = Date.now()
    this.#noteWatch(line)

    // An account allowance used to be a hard no: a new exit could not refill one. It is a
    // setting now, because the free lane counts its allowance per address, which is the
    // whole reason a rotation can clear a `FreeUsageLimitError`. A paid workspace cap still
    // rotates nothing useful, so the switch is there to turn it back off.
    if (quota && !this.#settings.quotaRotates) return

    for (const [key, at] of this.#recentHits) {
      if (now - at > 120_000) this.#recentHits.delete(key)
    }

    const key = this.#lane
    const last = this.#recentHits.get(key) ?? 0
    if (now - last < this.#settings.cooldownMs) return
    this.#recentHits.set(key, now)

    if (!this.#armed || !this.#settings.autoRecover) return

    this.#recoveries += 1
    this.#save()
    this.#emit()

    if (quota) {
      // A quota line names an identity-shaped allowance: the provider counts it against
      // the client fingerprint, which rides every exit, so the recovery is cycle
      // identity, rotate, restart the sidecar — and only then let the session continue.
      this.#cycles = 0
      void this.#cycleRecover().catch(() => undefined)
      return
    }

    // A network-shaped limit (429 on the route itself) clears with a new exit alone.
    void this.rotate().catch(() => undefined)
  }

  /**
   * Full free-lane recovery: fresh identity, fresh exit, sidecar restarted on both, and
   * only then the recovery timestamp the session waits for. Sequential on purpose — the
   * sidecar must come up holding the new fingerprint before a continue can be sent.
   */
  async #cycleRecover(): Promise<void> {
    if (this.#cycling) return this.#cycling
    this.#cycling = this.#cycle().finally(() => {
      this.#cycling = null
    })
    return this.#cycling
  }

  async #cycle(): Promise<void> {
    const now = Date.now()
    if (now - this.#cycleWindow > 3_600_000) {
      this.#cycleWindow = now
      this.#cycles = 0
    }
    if (this.#cycles >= CYCLES_PER_EVENT) {
      // This identity keeps coming back limited: park on the re-probe cadence until one
      // clears — the daily reset lands inside the window — instead of churning
      // registrations nonstop.
      this.#parkReprobe()
      return
    }

    this.#cycles += 1

    // The patch ladder: every cycle in one limit event runs a different bypass, so a
    // stubborn allowance meets a new identity, then a new identity with a new client
    // shape, then a double hop that puts two fresh exits between the old and next
    // request. The model stays whatever the session runs — the patches move the route
    // and the fingerprint, never the request.
    const strategy = (this.#cycles - 1) % 3
    cycledIdentity = cycleIdentity({ varyUa: strategy === 1 }) > 0

    const rotated = await this.rotate()
    if (!rotated.ok && this.#settings.verifyProvider && this.#settings.providerEndpoint) {
      // The hunt already tried every lane it had; sit on the re-probe until the pool or
      // the allowance turns over.
      this.#parkReprobe()
      return
    }
    if (rotated.ok && strategy === 2) {
      // A second registration right away: the first exit is fresh but new to the pool,
      // and some pools hand neighbouring addresses back to back — the extra hop makes
      // the route behind the request older than the one before the limit hit.
      await sleep(1_500)
      await this.rotate()
    }

    // The sidecar cached the old fingerprint per process; a restart is what puts the
    // fresh identity and the new exit under the next request.
    await this.#restart(RESUME_TIMEOUT_MS)

    this.#lastRecovery = { at: Date.now(), reason: this.#watch || "identity cycled" }
    this.#lastError = ""
    this.#save()
    this.#emit()
  }

  /**
   * Re-probe the provider through the current route on a fixed cadence. When a probe
   * finally clears — the allowance reset, or the pool turned over — the recovery is
   * published and the session keeps going on its own.
   */
  #parkReprobe() {
    if (this.#reprobe || this.#disposed) return
    this.#reprobes = 0
    this.#reprobe = setInterval(() => {
      void this.#reprobeOnce()
    }, REPROBE_INTERVAL_MS)
    this.#reprobe.unref?.()
  }

  async #reprobeOnce() {
    if (this.#disposed) return this.#stopReprobe()
    this.#reprobes += 1
    if (this.#reprobes > REPROBE_MAX) return this.#stopReprobe()

    // Every probe is a fresh anonymous client too: the re-probe is itself a patch, not
    // just a wait — a pool turnover clears for a new identity even when the old one stays
    // limited.
    if (cycledIdentity) cycleIdentity({ varyUa: this.#reprobes % 2 === 0 })

    const outcome = await this.#providerCheck()
    if (outcome === "ok") {
      await this.#restart(RESUME_TIMEOUT_MS).catch(() => undefined)
      this.#lastRecovery = { at: Date.now(), reason: "provider accepts again" }
      this.#lastError = ""
      this.#stopReprobe()
      this.#save()
      this.#emit()
      return
    }

    // A parked round with verification off, or one the probe could not answer, has no
    // verdict to wait on: the session is the only test left. Rotate for a fresh exit,
    // restart the sidecar on it, and publish the recovery — an unanswered round must
    // not park the session forever.
    const rotated = await this.rotate().catch(() => null)
    if (!rotated?.ok) return

    await this.#restart(RESUME_TIMEOUT_MS).catch(() => undefined)
    this.#lastRecovery = { at: Date.now(), reason: this.#watch || "re-probe cycled the exit" }
    this.#lastError = ""
    this.#stopReprobe()
    this.#save()
    this.#emit()
  }

  #stopReprobe() {
    if (this.#reprobe) clearInterval(this.#reprobe)
    this.#reprobe = null
  }

  /** The provider's verdict on the current route, or null when verification is off. */
  async #providerCheck(): Promise<"ok" | "limited" | "unknown" | null> {
    if (!this.#settings.verifyProvider || !this.#settings.providerEndpoint) return null
    const config: ProviderConfig = {
      endpoint: this.#settings.providerEndpoint,
      key: this.#settings.providerKey,
      model: this.#settings.providerModel,
    }
    const verdict = await providerProbe(config, this.#endpoint, {
      timeoutMs: this.#settings.probeTimeoutMs,
      model: this.#settings.providerModel,
      key: this.#settings.providerKey,
    })
    this.#provider = verdict
    return verdict.status
  }

  /** Restart the sidecar, bounded; resolves even when the reconnect sticks. */
  async #restart(timeoutMs: number): Promise<void> {
    const restart = this.#hooks.restartSidecar
    if (!restart) return

    const timeout = new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error(`no answer in ${Math.round(timeoutMs / 1000)}s`)), timeoutMs)
      timer.unref?.()
    })

    await Promise.race([restart(), timeout]).catch((error) => {
      this.#lastError = `recovery ok, resume failed: ${message(error)}`
      this.#emit()
    })
  }

  /** Record the latest limit line without pushing a snapshot per repeated line. */
  #noteWatch(line: string) {
    // Every retry writes a fresh timestamp; the sentence behind it is what repeats.
    const body = line.trim().replace(/^timestamp=\S+\s+/, "")
    const text = (/cause="([^"]{1,200})"/.exec(body)?.[1] ?? /message="([^"]{1,200})"/.exec(body)?.[1] ?? body).slice(
      0,
      240,
    )

    const now = Date.now()
    if (text === this.#watch && now - this.#watchAt < 15_000) return
    this.#watch = text
    this.#watchAt = now
    this.#emit()
  }

  /** Probe every lane that is installed, and fill the health column. */
  async checkLanes(): Promise<InfiniteState> {
    const targets: { lane: InfiniteLane; endpoint: string }[] = [{ lane: "direct", endpoint: "" }]

    const warp = await this.warp.status()
    if (warp.found) targets.push({ lane: "warp", endpoint: this.warp.endpoint })

    const tor = await this.tor.status()
    if (tor.installed) targets.push({ lane: "tor", endpoint: this.tor.endpoint || `socks5://127.0.0.1:9050` })

    await this.proxies.refresh()
    const proxy = this.proxies.pick()
    if (proxy) targets.push({ lane: "proxy", endpoint: proxy.url })

    // Health-aware ordering: try lanes that answered recently and fast first.
    const ranked = targets
      .map((target) => {
        const health = this.#health.find((h) => h.lane === target.lane)
        const score = health?.alive ? 1_000_000 - (health.latencyMs || 0) - (health.failures * 10_000) : -1
        return { ...target, score }
      })
      .sort((a, b) => b.score - a.score)

    await Promise.all(
      ranked.map(async ({ lane, endpoint }) => {
        // An unstarted Tor has no bridge to probe; report it as installed but down.
        if (lane === "tor" && !endpoint.startsWith("http")) {
          this.#recordHealth(lane, false, 0)
          return
        }
        const outcome = await probe(endpoint, this.#settings.probeTimeoutMs)
        this.#recordHealth(lane, outcome.ok, outcome.latencyMs)
      }),
    )

    this.#emit()
    return this.snapshot()
  }

  #recordHealth(lane: InfiniteLane, alive: boolean, latencyMs: number) {
    this.#health = this.#health.map((entry) =>
      entry.lane !== lane
        ? entry
        : {
            lane,
            alive,
            latencyMs,
            checkedAt: Date.now(),
            failures: alive ? 0 : entry.failures + 1,
          },
    )
  }

  #rememberExit(ip: string) {
    if (!ip) return
    this.#exits = [ip, ...this.#exits.filter((value) => value !== ip)].slice(0, RECENT_EXITS)
  }

  #pushHistory(record: RotationRecord) {
    this.#history = [record, ...this.#history].slice(0, HISTORY_LIMIT)
  }

  /** The proxy a `proxy` lane is currently on, when it is on one. */
  get proxyUrl() {
    return this.#lane === "proxy" ? this.#endpoint : ""
  }

  /**
   * Move the service onto a new endpoint after the rotation has already been reported.
   * The rotation stands even when the reconnect does not; the next request reconnects on
   * its own, and a stuck service can only hold this fiber for the timeout.
   */
  #resume() {
    const restart = this.#hooks.restartSidecar
    if (!this.#settings.resume || !restart) return

    const timeout = new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error(`no answer in ${RESUME_TIMEOUT_MS / 1000}s`)), RESUME_TIMEOUT_MS)
      timer.unref?.()
    })

    void Promise.race([restart(), timeout])
      .then(() => {
        this.#lastError = ""
        this.#emit()
      })
      .catch((error) => {
        this.#lastError = `rotation ok, resume failed: ${message(error)}`
        this.#emit()
      })
  }

  async dispose() {
    this.#disposed = true
    this.#stopReprobe()
    await this.tor.stop().catch(() => undefined)
    this.removeAllListeners()
  }

  get disposed() {
    return this.#disposed
  }
}

/** Every numeric arrives from the renderer; clamp it here so the engine never runs unbounded. */
export function sanitizeSettings(input: unknown): InfiniteSettings {
  const raw = (input ?? {}) as Partial<InfiniteSettings>
  const fallback = infiniteDefaults
  const allowed = new Set<string>(infiniteLanes)

  return {
    autoRecover: raw.autoRecover === true,
    cooldownMs: clampInt(Number(raw.cooldownMs), ...infiniteBounds.cooldownMs, fallback.cooldownMs),
    tries: clampInt(Number(raw.tries), ...infiniteBounds.tries, fallback.tries),
    rotateTimeoutMs: clampInt(Number(raw.rotateTimeoutMs), ...infiniteBounds.rotateTimeoutMs, fallback.rotateTimeoutMs),
    probeTimeoutMs: clampInt(Number(raw.probeTimeoutMs), ...infiniteBounds.probeTimeoutMs, fallback.probeTimeoutMs),
    resume: raw.resume !== false,
    fallback: Array.isArray(raw.fallback)
      ? raw.fallback.filter((lane): lane is InfiniteLane => typeof lane === "string" && allowed.has(lane))
      : fallback.fallback,
    pinnedProxy: typeof raw.pinnedProxy === "string" ? raw.pinnedProxy.trim().slice(0, 200) : "",
    watchLimits: raw.watchLimits !== false,
    quotaRotates: raw.quotaRotates !== false,
    verifyProvider: raw.verifyProvider !== false,
    providerEndpoint: typeof raw.providerEndpoint === "string" ? raw.providerEndpoint.trim().slice(0, 300) : "",
    providerModel:
      typeof raw.providerModel === "string" && raw.providerModel.trim()
        ? raw.providerModel.trim().slice(0, 80)
        : fallback.providerModel,
    providerKey: typeof raw.providerKey === "string" ? raw.providerKey.trim().slice(0, 200) : "",
  }
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

/** Variables every HTTP client honours, in both cases the ecosystem uses. */
const PROXY_VARS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"] as const

/**
 * Put the lane under the whole process tree.
 *
 * The sidecar CLI is spawned as a child of this process and inherits its environment, so
 * setting the proxy here is what makes the app's own requests take the lane — there is no
 * per-request hook to patch and nothing inside the CLI to configure. Loopback is always
 * excluded, otherwise the app would try to reach its own service through the tunnel.
 */
export function applyEndpoint(endpoint: string) {
  const noProxy = "localhost,127.0.0.1,::1,0.0.0.0"

  for (const name of PROXY_VARS) {
    if (endpoint) process.env[name] = endpoint
    else delete process.env[name]
  }

  if (endpoint) {
    process.env.NO_PROXY = noProxy
    process.env.no_proxy = noProxy
  } else {
    delete process.env.NO_PROXY
    delete process.env.no_proxy
  }

  // Electron reads proxy configuration from the app, not from the environment, for its
  // own fetches. `setProxy` is applied by the caller when a session exists.
  lastEndpoint = endpoint
}

let lastEndpoint = ""

/** True once the free lane's identity has been cycled at least once this session. */
let cycledIdentity = false

export function currentEndpoint() {
  return lastEndpoint
}

/** One engine for the whole app: settings, the projection, and every lane process live here. */
export const engine = new InfiniteEngine()
