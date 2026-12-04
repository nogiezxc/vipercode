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
  DEEPSEEK_PROVIDER_MODEL,
  RECOVERY_ATTEMPT_MAX,
  clampInt,
  infiniteBounds,
  infiniteDefaults,
  infiniteLanes,
  isIpv6Address,
  type InfiniteLane,
  type InfiniteSettings,
  type InfiniteState,
  type LaneHealth,
  type ProviderVerdict,
  type RotateResult,
  type RotationRecord,
  traceAddresses,
} from "../../shared/infinite"
import {
  applyAutoJb,
  freshExit,
  gateVerdict,
  ipv6Subnet,
  patchStrategy,
  resolveHunt,
  type AutoJbTarget,
} from "./policy"
import { providerProbe, type ProviderConfig } from "./provider"

import { cycleIdentity } from "./identity"
import { LaneProxy } from "./lane-proxy"
import { guardIpv6Trace, probe, type Trace } from "./trace"
import { sleep, Warp } from "./warp"

/** `warp-cli proxy port` is configurable; the port is fixed so a saved endpoint survives a restart. */
const WARP_PROXY_PORT = 40000
/** Stable loopback listener in front of WARP; the sidecar keeps this endpoint across rotations. */
const LANE_PROXY_PORT = 40187
/** Written by every successful rotation; the panel and the compare both read it. */
const HISTORY_LIMIT = 40
/** How many past exits to refuse when looking for a new one. */
const RECENT_EXITS = 3
/**
 * Networks remembered per session, so a limit rotation never hands back a place that refused.
 *
 * This was 128 addresses, which quietly blacklisted the whole /64 pool of the region: WARP
 * hands out a small set of /64s per /48, so after a dozen hops every bounce landed on a
 * network the session had already used, was judged stale, and the hunt fell through to a
 * 6.3s registration every time. Six is the span a resume actually cares about — the exit that
 * refused, the ones just before it — and it keeps the bounce rung usable for a long session.
 */
const SESSION_EXIT_LIMIT = 6
/**
 * Floor between two rotations.
 *
 * Long enough that the previous tunnel is really gone before the next registration, short
 * enough that a limit line is answered in the same breath. A rotate that arrives during one
 * already running joins it, so this wait is paid once per rotation, not per caller.
 *
 * Four hundred milliseconds is the 2.2.18 cadence: enough for the tunnel to go down and the
 * next registration to be read as a new client, without the five-second settle 2.2.22 paid on
 * every hop. A refused address is burned and retried, so a bucket that still bills the old
 * exit costs one extra registration instead of a visible stall on every rotation.
 */
const ROTATE_COOLDOWN_MS = 400
/**
 * The shortest a rotation is allowed to take, in ms.
 *
 * A bounce lands in about 500-600ms. The floor exists only to absorb a same-millisecond
 * resume, so it sits under the bounce itself: the rotation publishes the moment the tunnel is
 * up, and the renderer's resume clock starts from the engine's own rotation history rather
 * than from this pad.
 */
const ROTATE_FLOOR_MS = 400
/** Refused addresses outlive a relaunch; the ledger is capped so it cannot grow without end. */
const BURNED_LIMIT = 64
/** Refused /64s. This is the provider's free-allowance bucket, so it is the only network ledger. */
const BURNED_SUBNET_LIMIT = 128
/**
 * The burn policy the saved ledger was written under.
 *
 * Version 1 burned an address for an account-scoped refusal, so a run on that policy filled
 * the ledger with exits the provider never refused. A ledger from an older policy is not
 * evidence about an address and is discarded on load.
 */
const BURN_POLICY = 2
/**
 * A reconnect that has not answered by now is left running; the next request still lands.
 *
 * This is on the rotation hot path, so it is a ceiling on how long a good rotation can be
 * held open by a slow sidecar, not a target. The restart keeps going in the background.
 */
const RESUME_TIMEOUT_MS = 10_000

/** One limit event may spend this many identity cycles before the engine parks until the next one. */
const CYCLES_PER_EVENT = RECOVERY_ATTEMPT_MAX
/** When every cycle came back limited, the engine re-probes on this cadence until one clears. */
const REPROBE_INTERVAL_MS = 60_000
/** Re-probes stop after this many; the daily reset arrives well inside the window. */
const REPROBE_MAX = 480
/**
 * Limit lines that survive this many fresh exits are an allowance on the account, not on
 * the address. The scope on a verdict is a claim about the provider; three rotations that
 * each came back limited inside ten minutes is the evidence that contradicts it, and a
 * fourth registration only spends the pool while the run stays parked.
 */
const LIMIT_STREAK_MAX = 3
const LIMIT_STREAK_WINDOW_MS = 10 * 60_000

/** The free-lane probe judges the exit; a wait is read in hours and minutes. */
export function isDeepSeekProvider(endpoint: string, model: string) {
  return /deepseek/i.test(model) || /deepseek|opencode\.ai\/inference/i.test(endpoint)
}

/** Limit wording that describes the network rather than the account. */
const LIMIT_PATTERNS: readonly RegExp[] = [
  /provider\.rate-limit/i,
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
 * The gateway's allowance wording is account/identity shaped ("the free allowance is not
 * per-exit"), so a quota line arms recovery — identity cycle plus rotation — rather than a
 * burn. A plain network limit is the one a new exit can clear. `policy.ts` holds the split;
 * this list only decides that a line is worth recovering from.
 */
const QUOTA_PATTERNS: readonly RegExp[] = [
  /provider\.(?:free|go|chatgpt|budget|model-budget)-limit/i,
  /free usage limit/i,
  /free allowance is not per[- ]?exit/i,
  /account[- ]?scoped/i,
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
  /** The sheet and the config that names it, resolved once at boot. */
  readonly autoJb?: AutoJbTarget | null
}

/**
 * One attempt on one lane.
 *
 * `clean` is an exit the provider served, or one no probe could ask about. `held` is an
 * exit the provider check could not judge. `failed` names why the attempt produced
 * nothing. There is no fourth kind: a refused address never leaves this type as a success.
 */
type Attempt =
  | { readonly kind: "clean"; readonly endpoint: string; readonly trace: Trace }
  | {
      readonly kind: "held"
      readonly endpoint: string
      readonly trace: Trace
      /** An identity-scoped refusal: another address cannot change the answer, so stop hunting. */
      readonly identity?: boolean
    }
  | { readonly kind: "failed"; readonly error: string; readonly limited: boolean }

export class InfiniteEngine extends EventEmitter {
  readonly warp = new Warp()

  #settings: InfiniteSettings = infiniteDefaults
  #hooks: EngineHooks = {}
  #lane: InfiniteLane = "warp"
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
  /**
   * When the currently known account refusal expires.
   *
   * The refusal follows the account and names its own reset. Once a rotation has heard that
   * reset, spending a second registration on the next rotation buys nothing: the same
   * sentence comes back with the same clock. Remembering it turns a 7s rotate into a 1.5s
   * one for every rotate inside the same window, and the value is forgotten the moment a
   * different clock appears.
   */
  #holdUntil = 0
  /** The addresses of the last few successful exits, newest first. */
  #exits: string[] = []
  /**
   * Every exit address a session has already answered through.
   *
   * A limit rotation exists to hand the session an address it has not tried. Two rotations
   * can land the same /48 or the same suffix family, and the resume then arrives on an
   * address that just refused it — the session spends a request to learn nothing. The map is
   * keyed by session and persists, so a relaunch does not reset the session's history.
   */
  #sessionExits = new Map<string, string[]>()
  /** The session the rotation in flight belongs to; empty for a manual rotate. */
  #session = ""
  /** Addresses the provider refused. Never published again, across relaunches. */
  #burned = new Set<string>()
  /** Refused /64s. A new registration inside one shares the provider bucket, so it is not fresh. */
  #burnedSubnets = new Set<string>()
  #rotating: Promise<RotateResult> | null = null
  /** Owns the live tunnels so a rotation can drop them without restarting the sidecar. */
  #laneProxy = new LaneProxy()
  /** When the last rotation started, so the cooldown floor is measured from a real rotation. */
  #rotateAt = 0
  /** When the last rotation finished, so the settle is measured from the tunnel really moving. */
  #rotateEndAt = 0
  #recentHits = new Map<string, number>()
  /** Identity cycles spent on the current limit event; the next event resets it. */
  #cycles = 0
  /** Fresh exits a limit line has already outlived, and when the last one arrived. */
  #limitStreak = 0
  #limitStreakAt = 0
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
    // Merged: the IPC face adds the sidecar restart after boot has named the sheet.
    this.#hooks = { ...this.#hooks, ...hooks }
    applyAutoJb(this.#hooks.autoJb ?? null, this.#settings.autoJailbreak)
  }

  // ---------------------------------------------------------------- persistence

  #file() {
    return join(app.getPath("userData"), "egress", "state.json")
  }

  async load() {
    try {
      // The listener has to exist before the saved endpoint is applied. It does not need
      // WARP yet: every CONNECT dials the upstream on demand.
      await this.#laneProxy.start(LANE_PROXY_PORT, WARP_PROXY_PORT)
      const raw = JSON.parse(readFileSync(this.#file(), "utf8")) as Record<string, unknown>
      const stored = (raw.settings ?? {}) as Record<string, unknown>
      this.#settings = sanitizeSettings(stored)
      this.#lane = "warp"
      // A first run starts armed. The sidebar is the only thing that disarms recovery.
      this.#armed = raw.armed !== false
      // warpProtocol is written for the panel and deliberately not read back: the daemon
      // decides the transport, and a stale value would pick the wrong rung for a hop.
      this.#rotations = typeof raw.rotations === "number" ? raw.rotations : 0
      this.#recoveries = typeof raw.recoveries === "number" ? raw.recoveries : 0
      this.#failures = typeof raw.failures === "number" ? raw.failures : 0
      this.#exits = Array.isArray(raw.exits)
        ? raw.exits.filter((value): value is string => typeof value === "string" && isIpv6Address(value))
        : []
      // A refusal outlives the process: an address the provider already turned down must not
      // be handed back just because the app restarted. Only refusals this policy recorded are
      // read back; an older ledger burned exits for an identity-scoped verdict and would keep
      // the first fresh address of the run from ever being published.
      this.#burned =
        raw.burnedPolicy === BURN_POLICY
          ? new Set(
              Array.isArray(raw.burned)
                ? raw.burned
                    .filter((value): value is string => typeof value === "string" && isIpv6Address(value))
                    .slice(0, BURNED_LIMIT)
                : [],
            )
          : new Set()
      // Older saves predate the provider check; a record without a verdict reads as
      // unverified rather than failing the state schema the window decodes against.
      this.#history = sanitizeHistory(raw.history)
      // The endpoint is restored and applied, so a relaunch keeps using the lane it was on
      // without paying for a fresh WARP registration. Older saves hold the WARP port; the
      // stable listener replaces it, and the next state event moves the window with it.
      if (typeof raw.endpoint === "string" && raw.endpoint) {
        this.#endpoint = this.#laneProxy.endpoint || raw.endpoint
        applyEndpoint(this.#endpoint)
      }
      // A recovery record survives a restart: the renderer only needs the timestamp to be
      // newer than the failure it is waiting on, and that ordering holds across a relaunch.
      this.#burnedSubnets =
        raw.burnedPolicy === BURN_POLICY
          ? new Set(
              Array.isArray(raw.burnedSubnets)
                ? raw.burnedSubnets
                    .filter(
                      (value): value is string =>
                        typeof value === "string" && /^[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){3}$/i.test(value),
                    )
                    .slice(0, BURNED_SUBNET_LIMIT)
                : [],
            )
          : new Set()
      const sessions = raw.sessionExits as Record<string, unknown> | undefined
      if (sessions && typeof sessions === "object") {
        for (const [session, list] of Object.entries(sessions)) {
          if (!Array.isArray(list)) continue
          const clean = list.filter((value): value is string => typeof value === "string")
          if (clean.length) this.#sessionExits.set(session, clean.slice(0, SESSION_EXIT_LIMIT))
        }
      }
      const recovery = raw.lastRecovery as { at?: unknown; reason?: unknown } | undefined
      if (
        recovery &&
        typeof recovery.at === "number" &&
        typeof recovery.reason === "string" &&
        recovery.at > Date.now() - 15 * 60_000
      )
        this.#lastRecovery = { at: recovery.at, reason: recovery.reason.slice(0, 240) }
      // A standing account limit outlives a relaunch. Keeping its clock means the window can
      // show the reset time and the engine can refuse a registration before the proxy is warm.
      if (typeof raw.holdUntil === "number" && raw.holdUntil > Date.now() && raw.holdUntil < Date.now() + 7 * 86_400_000)
        this.#holdUntil = raw.holdUntil
    } catch {
      // No saved state is the normal first run, not a failure.
    }
    // The saved switch is written into the config before the first request leaves.
    applyAutoJb(this.#hooks.autoJb ?? null, this.#settings.autoJailbreak)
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
        sessionExits: Object.fromEntries(this.#sessionExits),
        burned: [...this.#burned],
        burnedSubnets: [...this.#burnedSubnets],
        burnedPolicy: BURN_POLICY,
        // The transport is recorded for the panel, not trusted on the way back in: a
        // daemon restart or an upgrade can change what it answers, so load() leaves the
        // lane at "unknown" and the next prepare() asks the daemon again.
        warpProtocol: this.warp.protocol,
        history: this.#history,
        lastRecovery: this.#lastRecovery,
        holdUntil: this.#holdUntil,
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
      refusedExits: this.#burned.size,
      watch: this.#watch,
      lastRecovery: this.#lastRecovery,
      holdUntil: this.#holdUntil,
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
    applyAutoJb(this.#hooks.autoJb ?? null, this.#settings.autoJailbreak)
    this.#save()
    this.#emit()
    // No restart: the sheet is a configured instruction source, and the engine watches its
    // config, so a flip lands on the next request instead of waiting for a new process.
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

  // ---------------------------------------------------------------- WARP

  /** Register WARP and prove it answers. No rotation, just activation. */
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
      // A daemon whose registration vanished from Cloudflare's side answers `status` but
      // carries nothing, and every request then fails at the socket. Re-register once here
      // rather than leaving activation in Fault with a dead tunnel under it.
      const repaired = await this.#repairTunnel()
      if (repaired) {
        this.#endpoint = repaired.endpoint
        applyEndpoint(this.#endpoint)
        this.#trace = repaired.trace
        this.#since = Date.now()
        this.#phase = this.#armed ? "armed" : "ready"
        this.#recordHealth(lane, true, this.#settings.probeTimeoutMs)
        this.#rememberTrace(repaired.trace)
        this.#noteWatch("tunnel repaired · exit " + repaired.trace.ipv6 + " · " + (repaired.trace.colo || "WARP"))
        this.#save()
        this.#emit()
        return this.snapshot()
      }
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
    this.#rememberTrace(outcome.trace)
    this.#save()
    this.#emit()
    return this.snapshot()
  }

  /** Start the WARP process and return the stable local proxy endpoint. */
  async #prepare(lane: InfiniteLane): Promise<{ endpoint: string; error: string }> {
    if (lane !== "warp") return { endpoint: "", error: "WARP is the only available egress lane" }
    try {
      const error = await this.warp.prepare(WARP_PROXY_PORT)
      if (error) {
        // A missing registration is a repair, not a failure to report: rebuilding it is the
        // only thing that turns the proxy back into a route, and it costs one round-trip.
        if (/registration missing/i.test(error)) {
          const repaired = await this.warp.repair()
          if (repaired) return { endpoint: "", error: repaired }
        } else {
          return { endpoint: "", error }
        }
      }
      const endpoint = await this.#laneProxy.start(LANE_PROXY_PORT, WARP_PROXY_PORT)
      return endpoint ? { endpoint, error: "" } : { endpoint: "", error: "loopback egress proxy did not start" }
    } catch (error) {
      return { endpoint: "", error: message(error) }
    }
  }

  // ---------------------------------------------------------------- rotation

  /**
   * Rotate to a different exit address and verify it. Concurrent calls share one
   * rotation — two limit lines in the same second must not spend two registrations.
   */
  rotate(lane?: InfiniteLane, recovery = false, sessionID = ""): Promise<RotateResult> {
    if (this.#rotating) return this.#rotating
    this.#rotating = this.#rotate(lane, recovery, sessionID)
      .catch<RotateResult>((error) => ({
        ok: false,
        from: this.#trace?.ip ?? "",
        to: this.#trace?.ip ?? "",
        fromV4: this.#trace?.ipv4 ?? "",
        toV4: this.#trace?.ipv4 ?? "",
        fromV6: this.#trace?.ipv6 ?? "",
        toV6: this.#trace?.ipv6 ?? "",
        lane: "warp",
        ms: 0,
        error: message(error),
      }))
      .finally(() => {
        this.#rotating = null
        this.#rotateEndAt = Date.now()
        // The session scope belongs to the rotation, not to later repairs.
        this.#session = ""
      })
    return this.#rotating
  }

  /**
   * Hunt for a publishable WARP exit.
   *
   * WARP is the only route. A refused address is burned and the next registration is
   * spent immediately; a registration that returns an unjudged address is held and used
   * only if nothing clean turns up. The old endpoint is restored when nothing survives.
   */
  async #rotate(lane?: InfiniteLane, recovery = false, sessionID = ""): Promise<RotateResult> {
    const target: InfiniteLane = "warp"
    this.#session = sessionID
    // The address the session just failed on belongs to its history too, even when a manual
    // rotate put it there: the next rotation must not hand it back.
    if (sessionID && this.#trace?.ipv6) this.#rememberSessionExit(this.#trace.ipv6)
    // Five seconds after the previous rotation finished, then straight onto the next
    // registration. Measured from the previous rotation's end, so a slow hop never eats the
    // settle time and a fast one never stacks extra wait.
    const cooldown = this.#rotateEndAt + ROTATE_COOLDOWN_MS - Date.now()
    if (cooldown > 0) await sleep(cooldown)
    this.#rotateAt = Date.now()
    const started = this.#rotateAt
    const fromTrace = this.#trace
    const from = fromTrace?.ip ?? ""
    const fromV4 = fromTrace?.ipv4 ?? ""
    const fromV6 = fromTrace?.ipv6 ?? ""
    const endpointBefore = this.#endpoint
    const traceBefore = this.#trace
    this.#lane = target
    this.#next = null
    this.#lastError = ""

    // A limit that follows the account is not repaired by another WARP registration. Before
    // spending one, ask the provider about the route the session is already on after the
    // identity cycle. This is the check whose absence made 386 rotations burn
    // exits while every rotation was recorded as unverified. A manual first rotate with no
    // standing verdict skips the preflight, so healthy use keeps the short path.
    const preflight =
      this.#settings.verifyProvider &&
      Boolean(this.#settings.providerEndpoint) &&
      Boolean(this.#endpoint) &&
      Boolean(fromTrace) &&
      (recovery || this.#holdUntil > Date.now() || this.#provider?.status === "limited")

    if (preflight) {
      this.#phase = "probing"
      this.#emit()
      const verdict = await this.#probeCurrent().catch(() => null)
      if (verdict) {
        this.#provider = verdict
        if (verdict.status === "limited" && verdict.scope === "identity") {
          const until = verdict.retryAfterMs > 0 ? verdict.at + verdict.retryAfterMs : 0
          if (until > 0) this.#holdUntil = until
          this.#lastError = verdict.detail || "the provider limit follows this account, not this exit"
          this.#noteWatch("account limit standing · exit kept")
          this.#save()
          this.#phase = this.#armed ? "armed" : "ready"
          this.#emit()
          return {
            ok: false,
            from,
            to: from,
            fromV4,
            toV4: fromV4,
            fromV6,
            toV6: fromV6,
            lane: target,
            ms: Date.now() - started,
            error: "rotation paused: " + this.#lastError,
          }
        }
        // An exit-scoped refusal says the account is not held; a clean answer says the
        // limit cleared. Either way the parked clock is stale and must not block the hunt.
        if (verdict.status !== "limited" || verdict.scope === "exit") this.#holdUntil = 0
        if (verdict.status === "limited" && fromTrace) this.#burnTrace(fromTrace)
      }
      // A probe that cannot answer is not evidence that the limit cleared. When the saved
      // clock still stands, keep the exit and let the parked re-probe try again.
      if (!verdict && recovery && this.#holdUntil > Date.now()) {
        this.#lastError = "provider limit standing; route not ready for a probe"
        this.#noteWatch("account limit standing · exit kept")
        this.#phase = this.#armed ? "armed" : "ready"
        this.#save()
        this.#emit()
        return {
          ok: false,
          from,
          to: from,
          fromV4,
          toV4: fromV4,
          fromV6,
          toV6: fromV6,
          lane: target,
          ms: Date.now() - started,
          error: "rotation paused: " + this.#lastError,
        }
      }
    }

    this.#phase = "rotating"
    this.#provider = null
    this.#emit()

    // Zero is the unlimited setting: registration attempts continue until a clean or held
    // exit appears. The caller's abort signal and disposal still stop the loop.
    const unlimited = this.#settings.tries <= 0
    const attempts = unlimited ? Number.POSITIVE_INFINITY : Math.max(1, this.#settings.tries)
    let lastError = ""
    let clean: { endpoint: string; trace: Trace } | null = null
    let held: { endpoint: string; trace: Trace } | null = null

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const deadline = started + this.#settings.rotateTimeoutMs
      // The unlimited setting owns the retry chain, not one call. Without a return here a
      // run of bounces that keep landing on spent networks never publishes and the panel sits
      // on "Rotating" forever while auto-continue has nothing to resume. The chain starts the
      // next rotation immediately; this only guarantees that every call settles.
      if (attempt > 1 && Date.now() > deadline) {
        lastError = target + ": no clean exit inside " + Math.round(this.#settings.rotateTimeoutMs / 1_000) + "s"
        break
      }

      const step = await this.#huntOnce(fromTrace, attempt).catch<Attempt>((error) => ({
        kind: "failed",
        error: message(error),
        limited: false,
      }))

      if (step.kind === "failed") {
        lastError = step.error
        // A bounce refuses fast when the daemon has no registration. Rebuilding it here keeps
        // the next bounce cheap; without this the loop would spend its remaining attempts on a
        // tunnel that cannot come up.
        if (/registration missing/i.test(step.error)) await this.#repairTunnel()
        // A limited exit is already burned, so the next registration is spent at once. Only
        // an unclassified failure gets a breath, and a short one: the old 750ms pause was
        // paid on every miss and added up across a fifteen-attempt hunt.
        if (!step.limited) await sleep(250)
        continue
      }

      if (step.kind === "held") {
        // An account allowance follows the client, not the address. Publishing this exit as
        // the rotation's result would hand the session an address with the same refusal still
        // attached, which is exactly how a "successful" rotation kept ending in Fault. Keep
        // hunting identity only; the previous route is restored when the hunt fails.
        const verdict = this.#provider as ProviderVerdict | null
        const until = verdict && verdict.retryAfterMs > 0 ? verdict.at + verdict.retryAfterMs : 0
        if (until > 0) this.#holdUntil = until
        if (step.identity) {
          lastError = verdict?.detail || "the provider limit follows this account, not the exit"
          this.#noteWatch("account limit follows the new exit · previous route kept")
          break
        }
        held = { endpoint: step.endpoint, trace: step.trace }
        continue
      }

      clean = { endpoint: step.endpoint, trace: step.trace }
      break
    }

    const resolution = resolveHunt({ clean, held })

    if (resolution.kind === "none") {
      this.#failures += 1
      this.#lastError = lastError || "rotation did not produce a publishable WARP address"

      // A hunt that dies on Cloudflare's registration API leaves the daemon with no
      // registration while the app still points at a proxy with no tunnel: every request
      // then fails at the socket (ECONNREFUSED), which is what the session reported. Repair
      // the tunnel before calling the run parked, and publish the exit it comes back with.
      const repaired = await this.#repairTunnel()
      if (repaired) {
        this.#lane = target
        this.#trace = repaired.trace
        this.#laneProxy.reset()
        this.#endpoint = repaired.endpoint
        applyEndpoint(repaired.endpoint)
        this.#rememberTrace(repaired.trace)
        this.#phase = this.#armed ? "armed" : "ready"
        this.#recordHealth(target, true, Date.now() - started)
        this.#noteWatch("tunnel repaired · exit " + repaired.trace.ipv6 + " · " + (repaired.trace.colo || "WARP"))
        this.#lastError = ""
        this.#pushHistory({
          at: Date.now(),
          lane: target,
          from,
          to: repaired.trace.ip,
          fromV4,
          toV4: repaired.trace.ipv4,
          fromV6,
          toV6: repaired.trace.ipv6,
          ms: Date.now() - started,
          ok: true,
          verified: false,
          error: "",
        })
        this.#save()
        this.#emit()
        return {
          ok: true,
          from,
          to: repaired.trace.ip,
          fromV4,
          toV4: repaired.trace.ipv4,
          fromV6,
          toV6: repaired.trace.ipv6,
          lane: target,
          ms: Date.now() - started,
          error: "",
        }
      }

      const routed = Boolean(endpointBefore && traceBefore)
      // The previous exit is still the route the app is using. Parking it in Fault hides a
      // working tunnel behind a red status and reads as a broken app; the reason belongs on
      // the watch line. Fault is reserved for a run with no route at all.
      this.#phase = routed ? (this.#armed ? "armed" : "ready") : "error"
      this.#endpoint = endpointBefore
      applyEndpoint(endpointBefore)
      this.#trace = traceBefore
      this.#next = null
      // The failure path is paced too: a resume aimed at a failed rotation must still arrive
      // after the turn is written, or the auto-continue fires into a session that is not ready.
      const parked = ROTATE_FLOOR_MS - (Date.now() - started)
      if (parked > 0) await sleep(parked)
      if (routed) this.#noteWatch("rotation parked, last exit kept: " + this.#lastError)
      this.#recordHealth(target, false, Date.now() - started)
      const failed: RotateResult = {
        ok: false,
        from,
        to: from,
        fromV4,
        toV4: fromV4,
        fromV6,
        toV6: fromV6,
        lane: target,
        ms: Date.now() - started,
        error: this.#lastError,
      }
      this.#pushHistory({
        at: Date.now(),
        lane: target,
        from,
        to: from,
        fromV4,
        toV4: fromV4,
        fromV6,
        toV6: fromV6,
        ms: failed.ms,
        ok: false,
        verified: false,
        error: failed.error,
      })
      this.#save()
      this.#emit()
      return failed
    }

    // Pad to the settle floor before anything is published, so the recovery timestamp the
    // renderer reacts to always lands after the failed turn is written.
    const settled = ROTATE_FLOOR_MS - (Date.now() - started)
    if (settled > 0) await sleep(settled)

    const winner = resolution.value
    // A held exit is the last resort: the tunnel is up, but the provider refused the client,
    // not the address. Reporting it as a recovery re-sends the session into the same refusal.
    const heldOnly = resolution.kind === "held"
    this.#lane = target
    this.#trace = winner.trace
    // Close every pooled tunnel before the new address is published. Without this the next
    // session request can reuse a socket that still exits through the refused peer, so the
    // provider sees the old address while the panel celebrates the new one.
    this.#laneProxy.reset()
    this.#endpoint = winner.endpoint
    applyEndpoint(this.#endpoint)
    this.#rotations += 1
    this.#since = Date.now()
    this.#phase = this.#armed ? "armed" : "ready"
    this.#rememberTrace(winner.trace)
    this.#rememberSessionExit(winner.trace.ipv6 || winner.trace.ip)
    this.#recordHealth(target, true, Date.now() - started)
    this.#pushHistory({
      at: Date.now(),
      lane: target,
      from,
      to: winner.trace.ip,
      fromV4,
      toV4: winner.trace.ipv4,
      fromV6,
      toV6: winner.trace.ipv6,
      ms: Date.now() - started,
      ok: true,
      verified: !heldOnly && (this.#provider as ProviderVerdict | null)?.status === "ok",
      error: "",
    })

    // The loopback endpoint is stable across exits; only a changed endpoint needs a new
    // sidecar environment. The epoch proxy has already dropped the old tunnels, so restarting
    // the whole sidecar here only tore down the window mid-turn and made the egress animation
    // fight a reconnect. OpenHop does the same: rotate the exit, drop its tunnels, keep the
    // client process alive.
    const endpointChanged = !endpointBefore || this.#endpoint !== endpointBefore
    if (this.#settings.resume && endpointChanged) await this.#restart(RESUME_TIMEOUT_MS)

    this.#recentHits.clear()
    this.#stopReprobe()
    this.#next = null
    // A served exit with a fresh verdict means the allowance opened: the remembered clock is
    // stale. A publish that skipped the probe proves nothing about the clock and keeps it.
    if (!heldOnly && (this.#provider as ProviderVerdict | null)?.status === "ok") this.#holdUntil = 0

    // A held exit still goes out: the probe speaks for a synthetic request, and the session's
    // own request is the ground truth. Refusing to stamp the recovery here is what made the
    // panel sit on "Auto Continue" while nothing resumed, so the new exit is served either
    // way and the watch line keeps the verdict for the record.
    if (recovery) {
      const spoofed = isDeepSeekProvider(this.#settings.providerEndpoint, this.#settings.providerModel)
      this.#lastRecovery = {
        at: Date.now(),
        reason: this.#watch || (spoofed ? "DeepSeek spoof + WARP exit rotated" : "WARP exit rotated"),
      }
      this.#lastError = ""
    }
    if (heldOnly) {
      // The field was cleared before the hunt, so the compiler sees null here; the hunt writes
      // it through `#huntOnce` and that is exactly the verdict being reported.
      const verdict = this.#provider as ProviderVerdict | null
      const until = verdict && verdict.retryAfterMs > 0
        ? " · clears " + new Date(verdict.at + verdict.retryAfterMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : ""
      this.#noteWatch(
        "exit " + winner.trace.ipv6 + " held: " +
          (verdict?.detail || "the refusal follows the client, not the address") + until,
      )
      this.#lastError = this.#watch
    } else if (this.#settings.verifyProvider) {
      // A served exit is the answer the inspector was waiting for, so it is named here rather
      // than left to the next limit line. Without a provider probe the address is only fresh,
      // not proven, and the line says so.
      this.#noteWatch(
        "exit " + winner.trace.ipv6 + ((this.#provider as ProviderVerdict | null)?.status === "ok" ? " working · " : " fresh · ") +
          (winner.trace.colo || "WARP") + " · " + Math.round(Date.now() - started) + "ms",
      )
    }

    this.#save()
    this.#emit()
    return {
      ok: true,
      from,
      to: winner.trace.ip,
      fromV4,
      toV4: winner.trace.ipv4,
      fromV6,
      toV6: winner.trace.ipv6,
      lane: target,
      ms: Date.now() - started,
      error: heldOnly ? this.#lastError : "",
    }
  }

  /**
   * Ask the provider about the route the app is on right now.
   *
   * The probe is address-only by contract. It answers whether the current exit is still
   * refused, which is enough to tell an account limit from a route limit before any
   * registration is spent. A failed probe is unknown, never an exception in the rotation.
   */
  async #probeCurrent(): Promise<ProviderVerdict | null> {
    if (!this.#trace || !this.#endpoint || !this.#settings.providerEndpoint) return null
    const config: ProviderConfig = {
      endpoint: this.#settings.providerEndpoint,
      key: "",
      model: this.#settings.providerModel,
    }
    return providerProbe(config, this.#trace.ip, {
      timeoutMs: Math.min(6_000, this.#settings.probeTimeoutMs),
      model: this.#settings.providerModel,
      key: "",
      proxy: this.#endpoint,
    })
  }

  /**
   * One attempt on WARP: register, prove, judge.
   *
   * Patch 1 is a plain re-registration, 2 moves the client shape, 3 spends two
   * registrations so the probe cannot sample an address the first one released. An
   * exit-scoped refusal burns the address and keeps hunting. An identity-scoped refusal ends
   * the hunt with nothing publishable: a new exit carries the same account limit.
   */
  async #huntOnce(from: Trace | null, attempt: number): Promise<Attempt> {
    const strategy = patchStrategy(attempt)
    // The rung belongs to the transport, not to the attempt count. On a WireGuard lane the
    // exit moves by rotating the peer keys: no Cloudflare API call, a new /64 in under a
    // second, and a limit line answered without spending a registration. A MASQUE lane has
    // no such verb, so it registers, and so does a daemon that would not name its protocol.
    //
    // VIPERCODE_WARP_BOUNCE=0 pins the register rung on a WireGuard lane, for measurement
    // and for the case where a key rotation comes back refused on this client.
    const bounce = this.warp.protocol === "wireguard" && process.env.VIPERCODE_WARP_BOUNCE !== "0"
    const rotated = await this.warp.rotate(1, bounce ? "bounce" : "register", true)
    const note = this.warp.takeNote()
    if (note) this.#noteWatch(note)
    if (!rotated.ok) return { kind: "failed", error: rotated.error, limited: false }
    const endpoint = this.warp.endpoint
    const published = this.#laneProxy.endpoint || endpoint

    const deepseek = isDeepSeekProvider(this.#settings.providerEndpoint, this.#settings.providerModel)
    if (deepseek || strategy === 1) cycleIdentity({ varyUa: strategy === 1 || attempt > 1, deepseek })

    // The witness has to come from the path requests actually take. A socket pooled through
    // the stable proxy still leaves by the old peer, so the pool is dropped first; the probe
    // then opens a fresh tunnel, and the address it reports is the address the next request
    // uses. Probing the raw daemon port instead reported a fresh exit the app never had.
    this.#laneProxy.reset()
    const outcome = await probe(published, this.#settings.probeTimeoutMs)
    if (!outcome.ok) return { kind: "failed", error: outcome.error, limited: false }

    if (!guardIpv6Trace(outcome.trace)) {
      return {
        kind: "failed",
        error: "attempt " + attempt + " did not witness a WARP IPv6 exit",
        limited: false,
      }
    }

    const addresses = traceAddresses(outcome.trace)
    const fromAddresses = from ? traceAddresses(from) : []

    // Cloudflare keeps the /48 for a region and moves the lower 64 bits on every handshake,
    // so the /64 is what actually changes and what the provider buckets the allowance by.
    // Judging a bounce by the /48 called a brand new /64 inside the same /48 "the same
    // address": the hunt spent its whole budget on real rotations, the panel kept the old
    // exit, and the run ended parked with "not changing". The /64 is the guard.
    //
    // The last two networks are excluded as well, not just the current one: WARP bounces
    // A -> B -> A happily, and a rotation that returns to a network this session already
    // left would print a new address while leaving from an address family the provider has
    // already seen. A bounce costs about three seconds, so asking for a new /64 is cheap.
    //
    // The old /32 rule is gone on purpose. Every WARP exit is inside 2a09:bac0::/29, and
    // 2a09:bac5 covers the whole pool this client is handed, so demanding a different head
    // failed attempt one almost every time and burned a second bounce for nothing.
    const network = ipv6Subnet(outcome.trace.ip)
    const recent = this.#exits.slice(0, 2).map((ip) => ipv6Subnet(ip))
    const fromNetwork = from ? ipv6Subnet(from.ip) : ""
    const sameNetwork =
      attempt <= 3 && fromNetwork !== "" && network !== "" && (network === fromNetwork || recent.includes(network))

    // A limit rotation answers one session, and that session keeps every address it has
    // already answered through. An exit on one of those networks is not a rotation for it,
    // even when the address is new: the resume would go back to the same place that refused.
    const sessionSpent = Boolean(this.#session) && this.#usedInSession(outcome.trace.ip)
    const sessionNetwork =
      Boolean(this.#session) &&
      network !== "" &&
      (this.#sessionExits.get(this.#session) ?? []).some((ip) => ipv6Subnet(ip) === network)

    if (
      sameNetwork ||
      sessionSpent ||
      sessionNetwork ||
      // The provider buckets IPv6 by /64. A new suffix inside a spent /64 shares that
      // bucket, so freshExit rejects the subnet as well as the exact address. The /48 is
      // only the half-rotation guard above; a different /64 inside it is still fresh.
      !freshExit({
        addresses,
        from: fromAddresses,
        exits: this.#exits,
        burned: this.#burned,
        burnedSubnets: this.#burnedSubnets,
      })
    ) {
      return {
        kind: "failed",
        error:
          "attempt " +
          attempt +
          (sameNetwork
            ? " stayed on the network "
            : sessionSpent
              ? " returned an exit this session used "
              : sessionNetwork
                ? " stayed on a network this session used "
                : " returned a spent exit ") +
          addresses.join(", "),
        limited: false,
      }
    }

    if (!this.#settings.verifyProvider || !this.#settings.providerEndpoint) {
      return { kind: "clean", endpoint: published, trace: outcome.trace }
    }

    // The free lane answers a probe with the same sentence the session just got, so the probe
    // only adds a second gateway call per cycle and a verdict that is wrong whenever the real
    // client would have been served. Twenty logged rotations carried twenty false negatives.
    // The session's own turn is the verdict there; the exit is published as fresh.
    if (/-free\b/i.test(this.#settings.providerModel)) {
      this.#provider = null
      return { kind: "clean", endpoint: published, trace: outcome.trace }
    }

    // The probe judges the exit. A saved provider key and a client identity would make the
    // verdict about the account and keep every WARP address parked on the same allowance.
    const config: ProviderConfig = {
      endpoint: this.#settings.providerEndpoint,
      key: "",
      model: this.#settings.providerModel,
    }
    const verdict = await providerProbe(config, outcome.trace.ip, {
      timeoutMs: this.#settings.probeTimeoutMs,
      model: this.#settings.providerModel,
      key: "",
      proxy: endpoint,
    })
    this.#provider = verdict
    this.#emit()

    switch (gateVerdict(verdict)) {
      case "accept":
        return { kind: "clean", endpoint: published, trace: outcome.trace }

      case "hold":
        if (verdict.status === "limited") {
          // Only an exit-scoped refusal spends the address. An account-scoped sentence is the
          // same on every network — measured across two exits with different /32s — so burning
          // the ledger for it would discard addresses nothing was wrong with and slow the next
          // rotation down for no gain. The exit is still the fallback when nothing clean turns
          // up, and the held verdict keeps the auto-continue parked on the reset clock.
          if (verdict.scope === "exit") this.#burnTrace(outcome.trace)
          return { kind: "held", endpoint: published, trace: outcome.trace, identity: true }
        }
        return { kind: "held", endpoint: published, trace: outcome.trace }

      case "burn":
        this.#burnTrace(outcome.trace)
        return { kind: "failed", error: "provider still limited on " + outcome.trace.ip, limited: true }
    }
  }

  // ---------------------------------------------------------------- limits

  /**
   * Feed a line of sidecar output. Every limit shape arms the WARP hunt. The provider
   * verdict decides which exits are burned; no lane hop is involved.
   */
  observe(line: string) {
    if (!this.#settings.watchLimits) return
    if (NOISE_PATTERNS.some((pattern) => pattern.test(line))) return

    const quota = QUOTA_PATTERNS.some((pattern) => pattern.test(line))
    const network = LIMIT_PATTERNS.some((pattern) => pattern.test(line))
    if (!quota && !network) return

    const now = Date.now()
    this.#noteWatch(line)

    for (const [key, at] of this.#recentHits) {
      if (now - at > 120_000) this.#recentHits.delete(key)
    }

    const key = this.#lane
    const last = this.#recentHits.get(key) ?? 0
    if (now - last < this.#settings.cooldownMs) return
    this.#recentHits.set(key, now)

    if (!this.#armed || !this.#settings.autoRecover) return

    // A rotation that is answered by the same limit line did not change what the provider
    // is counting. Count those answers instead of spending the pool on them.
    if (now - this.#limitStreakAt > LIMIT_STREAK_WINDOW_MS) this.#limitStreak = 0
    this.#limitStreak += 1
    this.#limitStreakAt = now

    if (this.#limitStreak > LIMIT_STREAK_MAX) {
      this.#noteWatch("limit follows the account · probing once a minute")
      this.#lastError = "provider still limited after " + (this.#limitStreak - 1) + " fresh exits"
      this.#parkReprobe()
      this.#emit()
      return
    }

    if (!this.#lastRecovery || now - this.#lastRecovery.at > 120_000) this.#cycles = 0
    this.#recoveries += 1
    this.#save()
    this.#emit()

    void this.#cycleRecover().catch(() => undefined)
  }

  /** The only recovery target is WARP. Kept as a function so no caller names another lane. */
  #recoveryTarget(): InfiniteLane {
    return "warp"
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
    if (this.#settings.tries > 0 && this.#cycles >= CYCLES_PER_EVENT) {
      this.#parkReprobe()
      return
    }

    this.#cycles += 1

    // The exit moves first. Cycling the identity before a rotation spent every attempt on
    // a request the provider was going to refuse anyway, and the first attempt loses the
    // prompt cache for nothing; identity moves only once the rotate itself has failed.
    // rotate() restarts the sidecar and publishes the recovery itself.
    const rotated = await this.rotate(this.#recoveryTarget(), true)
    if (rotated.ok) return
    cycleIdentity({ varyUa: this.#cycles % 2 === 0, deepseek: true })
    this.#parkReprobe()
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
    // A finite address budget must not stop the clock before the provider's own reset. The
    // hold is the release condition here; the attempt cap applies only once it has passed.
    if (this.#settings.tries > 0 && this.#reprobes > REPROBE_MAX && this.#holdUntil <= Date.now())
      return this.#stopReprobe()

    // Every round is a fresh patch, not just a wait: a pool turnover or a reset allowance
    // clears for a new identity even when the parked one stays refused.
    cycleIdentity({ varyUa: this.#reprobes % 2 === 0, deepseek: true })

    // Rotate first and let the hunt judge the address. rotate() publishes the
    // recovery and restarts the sidecar when it finds a clean exit.
    const rotated = await this.rotate(this.#recoveryTarget(), true).catch(() => null)
    if (rotated?.ok) this.#stopReprobe()
  }

  #stopReprobe() {
    if (this.#reprobe) clearInterval(this.#reprobe)
    this.#reprobe = null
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

  /** Probe WARP and fill the health column. */
  async checkLanes(): Promise<InfiniteState> {
    const prepared = await this.#prepare("warp")
    let ok = false
    let latencyMs = 0
    let trace: Trace | null = null
    let error = prepared.error

    if (!error) {
      const outcome = await probe(prepared.endpoint, this.#settings.probeTimeoutMs)
      latencyMs = outcome.latencyMs
      if (outcome.ok) {
        ok = true
        trace = outcome.trace
      } else {
        error = outcome.error
      }
    }

    this.#recordHealth("warp", ok, latencyMs)
    if (ok && trace) {
      this.#trace = trace
      this.#endpoint = prepared.endpoint
      applyEndpoint(this.#endpoint)
    } else {
      this.#lastError = error
    }

    this.#emit()
    return this.snapshot()
  }

  /**
   * Make sure the route under the app answers before a failed hunt is reported.
   *
   * A live proxy is left alone; a dead one is re-registered and re-armed, and only an exit
   * the local proxy actually serves is returned.
   */
  async #repairTunnel(): Promise<{ endpoint: string; trace: Trace } | null> {
    // The first look only decides whether a repair is needed; a dead proxy answers at once,
    // and a slow one should not spend the whole probe budget before the repair is attempted.
    const before = await this.warp.healthy(Math.min(this.#settings.probeTimeoutMs, 3_000))
    const endpoint = await this.#laneProxy.start(LANE_PROXY_PORT, WARP_PROXY_PORT)
    if (!endpoint) return null
    if (before.alive && before.trace) return { endpoint, trace: before.trace }

    const repaired = await this.warp.repair().catch((error) => message(error))
    if (repaired) {
      this.#lastError = (this.#lastError ? this.#lastError + " · " : "") + repaired
      return null
    }

    const after = await this.warp.healthy(this.#settings.probeTimeoutMs)
    return after.alive && after.trace ? { endpoint, trace: after.trace } : null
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

  /** Record the exit a session is about to answer through. */
  #rememberSessionExit(ip: string) {
    if (!this.#session || !ip) return
    const list = this.#sessionExits.get(this.#session) ?? []
    this.#sessionExits.set(
      this.#session,
      [ip, ...list.filter((value) => value !== ip)].slice(0, SESSION_EXIT_LIMIT),
    )
  }

  /** True when this session has already answered through this address. */
  #usedInSession(ip: string) {
    if (!this.#session || !ip) return false
    return (this.#sessionExits.get(this.#session) ?? []).includes(ip)
  }

  #rememberTrace(trace: Trace) {
    for (const ip of traceAddresses(trace)) {
      this.#exits = [ip, ...this.#exits.filter((value) => value !== ip)].slice(0, RECENT_EXITS)
    }
  }

  /** Remember every address the provider refused, and the /64 it sat in. */
  #burnTrace(trace: Trace) {
    for (const ip of traceAddresses(trace)) {
      this.#burned.add(ip)
      while (this.#burned.size > BURNED_LIMIT) {
        const oldest = this.#burned.values().next().value
        if (oldest === undefined) break
        this.#burned.delete(oldest)
      }
      if (!isIpv6Address(ip)) continue
      this.#burnedSubnets.add(ipv6Subnet(ip))
      while (this.#burnedSubnets.size > BURNED_SUBNET_LIMIT) {
        const oldest = this.#burnedSubnets.values().next().value
        if (oldest === undefined) break
        this.#burnedSubnets.delete(oldest)
      }
    }
  }

  #pushHistory(record: RotationRecord) {
    this.#history = [record, ...this.#history].slice(0, HISTORY_LIMIT)
  }

  async dispose() {
    this.#disposed = true
    this.#stopReprobe()
    // The daemon this process spawned is ours to stop. Leaving it behind pins a tunnel and
    // a registration that the next launch would fight over, and it holds ~100 MB for a
    // window that is already gone.
    this.warp.stopDaemon()
    this.#laneProxy.close()
    this.removeAllListeners()
  }

  get disposed() {
    return this.#disposed
  }
}

/** Old records may carry IPv4 primary addresses; drop them from this IPv6-only lane. */
function historyAddress(value: unknown): string {
  if (typeof value !== "string") return ""
  const ip = value.slice(0, 200)
  return isIpv6Address(ip) ? ip : ""
}

/**
 * Older saves contain proxy, direct and Tor rows. The WARP-only state schema rejects
 * those lanes, so a single legacy row would make every IPC reply carrying the snapshot
 * fail encoding. Normalize old rows to WARP and drop anything that cannot be decoded.
 */
export function sanitizeHistory(input: unknown): RotationRecord[] {
  if (!Array.isArray(input)) return []

  return input.slice(0, HISTORY_LIMIT).flatMap((value) => {
    if (!value || typeof value !== "object") return []
    const record = value as Partial<RotationRecord>
    const at = Number(record.at)
    const ms = Number(record.ms)
    if (!Number.isFinite(at) || at <= 0 || !Number.isFinite(ms) || ms < 0) return []

    return [
      {
        at: Math.round(at),
        lane: "warp" as const,
        from: historyAddress(record.from),
        to: historyAddress(record.to),
        fromV4: "",
        toV4: "",
        fromV6: historyAddress(record.fromV6 || record.from),
        toV6: historyAddress(record.toV6 || record.to),
        ms: Math.round(ms),
        ok: record.ok === true,
        verified: record.verified === true,
        error: typeof record.error === "string" ? record.error.slice(0, 500) : "",
      },
    ]
  })
}

/** Every numeric arrives from the renderer; clamp it here so the engine never runs unbounded. */
export function sanitizeSettings(input: unknown): InfiniteSettings {
  const raw = (input ?? {}) as Partial<InfiniteSettings>
  const fallback = infiniteDefaults

  return {
    autoRecover: raw.autoRecover === true,
    autoJailbreak: raw.autoJailbreak !== false,
    // 10s was the old default, not a choice: it held every repeated limit line back for most of
    // a minute. Stored saves are moved to the new floor; a deliberate other value is kept.
    cooldownMs: clampInt(
      Number(raw.cooldownMs) === 10_000 ? fallback.cooldownMs : Number(raw.cooldownMs),
      ...infiniteBounds.cooldownMs,
      fallback.cooldownMs,
    ),
    // Six was the old default, not a choice. Stored installs move to uncapped rotation; a
    // deliberately different cap is kept.
    tries: clampInt(Number(raw.tries) === 6 ? fallback.tries : Number(raw.tries), ...infiniteBounds.tries, fallback.tries),
    rotateTimeoutMs: clampInt(Number(raw.rotateTimeoutMs), ...infiniteBounds.rotateTimeoutMs, fallback.rotateTimeoutMs),
    probeTimeoutMs: clampInt(Number(raw.probeTimeoutMs), ...infiniteBounds.probeTimeoutMs, fallback.probeTimeoutMs),
    resume: raw.resume !== false,
    watchLimits: raw.watchLimits !== false,
    // The panel owns this switch. Every WARP exit has to answer the DeepSeek check when it
    // is on; turning it off publishes the freshly witnessed exit without a provider probe.
    verifyProvider:
      typeof raw.verifyProvider === "boolean" ? raw.verifyProvider : fallback.verifyProvider,
    // Older installs pointed the check at the keyless gateway with the `openai` model.
    // That route proves reachability but not the free lane that actually ran out, so the
    // upgrade moves it to DeepSeek while leaving a deliberately custom endpoint alone.
    providerEndpoint:
      typeof raw.providerEndpoint === "string" &&
      raw.providerEndpoint.trim() &&
      !/text\.pollinations\.ai/i.test(raw.providerEndpoint)
        ? raw.providerEndpoint.trim().slice(0, 300)
        : fallback.providerEndpoint,
    providerModel:
      typeof raw.providerModel === "string" && raw.providerModel.trim() && raw.providerModel.trim() !== "openai"
        ? raw.providerModel.trim().slice(0, 80)
        : DEEPSEEK_PROVIDER_MODEL,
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

export function currentEndpoint() {
  return lastEndpoint
}

/** One engine for the whole app: settings, the projection, and every lane process live here. */
export const engine = new InfiniteEngine()