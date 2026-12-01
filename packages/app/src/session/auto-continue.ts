import { createEffect, on, onCleanup } from "solid-js"
import { SessionMessage } from "@opencode/schema/session-message"
import { useServerSDK } from "@/runtime/server/client"
import { usePlatform } from "@/runtime/platform/platform"
import { useWorkspaceLocation } from "@/workspaces/location"
import { RECOVERY_ATTEMPT_MAX } from "@/egress"
import type { SessionModel } from "./model"
import {
  beginRecovery,
  clearRecovery,
  finishRecovery,
  updateRecovery,
} from "./recovery-status"

/**
 * Auto-continue.
 *
 * A usage limit is captured in the renderer and handed to WARP on the same event. The
 * renderer starts its own bounded wait immediately, so a slow registration can never leave
 * the session parked behind a dialog or a manual Continue step.
 */
const ROTATION_WAIT_MS = 400
/**
 * How long a resume may wait for the engine to publish a rotation.
 *
 * The old clock ran to `rotateTimeoutMs + 30s` and broke only on a recovery timestamp, which
 * a held exit never stamps: a refused rotation left the session parked on "rotating" for the
 * whole grace period and then sent anyway. The wait now watches the rotation history, which
 * every attempt writes, held or clean, and gives up five seconds after the engine's own
 * rotation budget.
 */
const ROTATION_GRACE_MS = 5_000
/** Ceiling for a scheduled resume; a daily reset is about eight hours away. */
const RESUME_CEILING_MS = 24 * 3_600_000
/** How long the chain rests once its attempts are spent before it re-arms. */
const RETRY_LATER_MS = 5 * 60_000
/**
 * Retry cadence measured from the logs: the free window opens on its own clock, not on a
 * bounce, so most failures are answered faster by resending than by rebuilding the tunnel.
 * Three cheap resends per rotation turned a twenty-rotation hunt into four.
 */
const RETRY_QUICK_MS = 1_200
const ROTATE_EVERY = 4
const LIMIT_TYPE = /^provider\..*-limit$/

/**
 * Admit one resume, trying the durable id first and then an id-less payload.
 *
 * A server that rejects the id itself (400 "Expected a string starting with msg_") refused
 * nothing about the turn, yet the old code counted it as the end of the chain: the session
 * sat on a finished recovery that had never resumed. The second attempt lets the server mint
 * the id, and a refusal of both is reported back so the caller can re-arm.
 */
export async function admitResume(post: (withID: boolean) => Promise<unknown>) {
  let refusal: unknown
  for (const withID of [true, false]) {
    try {
      await post(withID)
      return { admitted: true as const }
    } catch (error) {
      refusal = error
    }
  }
  return { admitted: false as const, refusal }
}

export function createAutoContinue(session: SessionModel) {
  const server = useServerSDK()
  const platform = usePlatform()
  const location = useWorkspaceLocation()

  /** sessionID -> failure time; one entry per failed turn, cleared when it is paid. */
  const waiting = new Map<string, number>()
  /** sessionID -> recovery timestamp already consumed, so one recovery sends once. */
  const paid = new Map<string, number>()
  /** sessionID -> reset-time timer, for limits nothing could clear before the reset. */
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** sessionID -> one active rotation drive. */
  const driving = new Set<string>()
  /** sessionID -> failures since the last tunnel rebuild. */
  const sinceRotate = new Map<string, number>()
  /** sessionID -> auto-continues sent in this failure chain; the shared ceiling is 9,999. */
  const attempts = new Map<string, number>()

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

  /** One line for the recovery status: enough to name the refusal, bounded so it fits. */
  const refusalText = (error: unknown) => {
    if (error instanceof Error && error.message) return error.message.slice(0, 120)
    if (typeof error === "string") return error.slice(0, 120)
    return "the server refused the resume"
  }

  const recovery = () => platform.egress?.state()?.lastRecovery
  /** The last rotation attempt, held or clean; every rotation writes one. */
  const rotatedAt = () => platform.egress?.state()?.history?.[0]?.at ?? 0
  /** The provider's own clock, when the engine has parked identity-scoped limits. */
  const holdUntil = () => platform.egress?.state()?.holdUntil ?? 0

  /**
   * Park the session on the provider's reset clock. A standing account limit is not cleared
   * by a resend or a new WARP exit, so continuing before it expires only burns another turn.
   */
  const parkUntil = (sessionID: string, hold: number) => {
    updateRecovery(sessionID, "waiting", "account limit standing", hold || undefined)
    const previous = timers.get(sessionID)
    if (previous) clearTimeout(previous)
    timers.delete(sessionID)
    // A weekly window is longer than a timer should sleep, so the ceiling re-evaluates the
    // hold instead of leaving the session parked with no timer at all.
    const delay = Math.min(Math.max(hold + 5_000 - Date.now(), 5_000), RESUME_CEILING_MS)
    const timer = setTimeout(() => {
      timers.delete(sessionID)
      attempts.delete(sessionID)
      sinceRotate.delete(sessionID)
      if (waiting.has(sessionID)) send(sessionID)
    }, delay)
    timers.set(sessionID, timer)
  }

  const settle = (sessionID: string) => {
    finishRecovery(sessionID)
    const clear = setTimeout(() => clearRecovery(sessionID), 15_000)
    clear.unref?.()
  }

  const send = (sessionID: string) => {
    if (!waiting.has(sessionID)) return

    paid.set(sessionID, Date.now())
    waiting.delete(sessionID)
    driving.delete(sessionID)

    const used = attempts.get(sessionID) ?? 0
    if (used >= RECOVERY_ATTEMPT_MAX) {
      // The chain is spent, but the allowance on the free lane returns on a rolling clock and
      // can open again inside the session. Park for a few minutes and re-arm the chain instead
      // of ending the recovery on the spot.
      waiting.set(sessionID, Date.now())
      updateRecovery(sessionID, "waiting")
      const previous = timers.get(sessionID)
      if (previous) clearTimeout(previous)
      const timer = setTimeout(() => {
        timers.delete(sessionID)
        attempts.delete(sessionID)
        sinceRotate.delete(sessionID)
        if (waiting.has(sessionID)) send(sessionID)
      }, RETRY_LATER_MS)
      timers.set(sessionID, timer)
      return
    }
    attempts.set(sessionID, used + 1)
    settle(sessionID)

    // A synthetic steer resumes the turn inside the current message. No prompt row,
    // no dialog, no additional user message in the transcript. The id must be a durable
    // message id; a bare uuid fails schema validation and silently drops the resume.
    // A turn that failed before it wrote an answer leaves the model without a task to
    // continue: the resume has to carry the request itself, not the word "continue".
    const pending = session.history.visibleUserMessages?.()
    const last = pending?.at(-1)
    const text =
      (session.history.messages?.() ?? []).some((item) => item.type === "assistant") || !last?.text
        ? "continue"
        : last.text.slice(0, 2_000)
    // The durable id is the first choice: a double send stays idempotent. A server that
    // rejects the id outright (400, as "Expected a string starting with msg_") must not cost
    // the resume, so the second attempt lets the server mint one. If both are refused the
    // waiter is handed back instead of reporting a finished recovery that never resumed.
    const id = SessionMessage.ID.create()
    const post = (withID: boolean) =>
      server.api.session.synthetic({
        ...(withID ? { id } : {}),
        sessionID,
        text,
        resume: true,
        delivery: "steer",
      })
    void (async () => {
      const attempt = await admitResume(post)
      if (attempt.admitted) return
      waiting.set(sessionID, Date.now())
      updateRecovery(sessionID, "waiting", `resume refused: ${refusalText(attempt.refusal)}`)
      const previous = timers.get(sessionID)
      if (previous) clearTimeout(previous)
      const timer = setTimeout(() => {
        timers.delete(sessionID)
        if (waiting.has(sessionID)) send(sessionID)
      }, RETRY_QUICK_MS)
      timer.unref?.()
      timers.set(sessionID, timer)
    })()
  }

  /**
   * Hold the waiter until the engine publishes a WARP exit the provider accepted. A failed
   * registration must not send the original prompt into the same limit; only the rotation
   * deadline (or a provider reset time) releases it without that signal.
   */
  const waitRotation = async (sessionID: string, failedAt: number) => {
    const timeout = platform.egress?.settings()?.rotateTimeoutMs ?? 120_000
    const deadline = failedAt + timeout + ROTATION_GRACE_MS

    while (Date.now() < deadline) {
      if (waiting.get(sessionID) !== failedAt) return

      // The engine parks on a standing account limit instead of rotating. Resending would
      // land on the same allowance, so the reset clock is the only release.
      const hold = holdUntil()
      if (hold > Date.now()) return parkUntil(sessionID, hold)

      // An attempt is enough: the sidecar already restarted on the new exit, and a held one
      // is still a fresh address the app has not tried.
      if (rotatedAt() > failedAt) break

      const landed = recovery()
      if (landed && landed.at > failedAt && (paid.get(sessionID) ?? 0) < landed.at) break

      await sleep(ROTATION_WAIT_MS)
    }
    send(sessionID)
  }

  /**
   * Hand the limit to WARP as a recovery, while the renderer's own clock runs. rotate()
   * joins any rotation already in flight instead of spending a second registration.
   */
  const drive = async (sessionID: string, failedAt: number, free = false) => {
    if (driving.has(sessionID) || waiting.get(sessionID) !== failedAt) return
    driving.add(sessionID)
    try {
      // The refusal from this lane is answered by the window opening, not by the address, so the
      // tunnel is rebuilt once every few failures and the rest are plain resends on the exit the
      // app already holds. Each rebuild costs four seconds and a registration; each resend costs
      // one request.
      const hold = holdUntil()
      if (hold > Date.now()) return parkUntil(sessionID, hold)

      const rounds = (sinceRotate.get(sessionID) ?? 0) + 1
      sinceRotate.set(sessionID, rounds)
      // The free lane is counted per address, so every resend on the same exit is a wasted
      // request. Rotate before the next attempt; the other limit types keep the cheaper cadence.
      if (!free && rounds % ROTATE_EVERY !== 0) {
        // This is a short resend inside a rotation chain, not a parked account limit. Saying
        // "waiting" here put the parked title on screen during every free-limit recovery.
        updateRecovery(sessionID, "rotating")
        await sleep(RETRY_QUICK_MS)
        if (waiting.get(sessionID) === failedAt) send(sessionID)
        return
      }

      updateRecovery(sessionID, "rotating")
      await platform.egress?.rotate("warp", true, sessionID).catch(() => undefined)
      if (waiting.get(sessionID) !== failedAt) return
      const parked = holdUntil()
      if (parked > Date.now()) return parkUntil(sessionID, parked)
      await waitRotation(sessionID, failedAt)
    } finally {
      // Every exit path releases the flag. A chain that ended on a superseded waiter or a
      // parked clock used to leave it set, and one stuck flag silenced every later resume
      // in the session until the view remounted.
      driving.delete(sessionID)
    }
  }

  onCleanup(
    location().event.on("session.step.failed", (event) => {
      const type = event.data.error.type
      if (!LIMIT_TYPE.test(type)) return
      const sessionID = event.data.sessionID
      const retryAfter = event.data.error.retryAfterMs
      waiting.set(sessionID, event.created)

      const previousTimer = timers.get(sessionID)
      if (previousTimer) clearTimeout(previousTimer)
      timers.delete(sessionID)

      const detail = event.data.error.message || type
      const free = type === "provider.free-limit" || /deepseek|FreeUsageLimitError/i.test(detail)
      const provider = free ? "DeepSeek free limit" : type
      beginRecovery(
        sessionID,
        `${provider}: ${detail}`,
        // The free lane counts per internet address. A 15-hour Retry-After is the account
        // window for the same address, not a reason to park: the engine is rotating exits.
        free ? null : retryAfter !== undefined && retryAfter > 0 ? event.created + retryAfter : undefined,
      )

      platform.egress?.observe(type + " " + detail)
      void drive(sessionID, event.created, free)

      // A free-limit reset clock belongs to the address that failed. Scheduling a resume for
      // it would fire hours later on a different exit; the rotation chain owns this case.
      if (free) return
      if (retryAfter === undefined || retryAfter <= 0 || retryAfter > RESUME_CEILING_MS) return
      const timer = setTimeout(() => {
        timers.delete(sessionID)
        attempts.delete(sessionID)
        if (waiting.has(sessionID)) send(sessionID)
      }, retryAfter + 15_000)
      timers.set(sessionID, timer)
    }),
  )

  // A newer recovery pays the oldest waiter, wherever the event history last looked.
  createEffect(
    on(
      () => platform.egress?.state()?.lastRecovery,
      (landed) => {
        if (!landed) return

        for (const [sessionID, failedAt] of [...waiting]) {
          if (landed.at <= failedAt) continue
          if ((paid.get(sessionID) ?? 0) >= landed.at) continue
          updateRecovery(sessionID, "waiting", landed.reason)
          void waitRotation(sessionID, failedAt)
        }
      },
    ),
  )

  onCleanup(() => {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  })
}