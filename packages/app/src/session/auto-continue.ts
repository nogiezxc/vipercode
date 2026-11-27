import { createEffect, on, onCleanup } from "solid-js"
import { uuid } from "@opencode/util/uuid"
import { useData } from "@/runtime/server/current"
import { usePlatform } from "@/runtime/platform/platform"
import { useWorkspaceLocation } from "@/workspaces/location"
import type { SessionModel } from "./model"

/**
 * Auto-continue.
 *
 * When a provider stops a turn on a usage limit, the session keeps going without a
 * click, on the model the user chose:
 *
 * 1. The limit is fed straight to the egress engine, which cycles a fresh identity and
 *    rotates a new WARP exit, restarts the sidecar on both, and publishes `lastRecovery`;
 *    the session sends its own `continue` once the engine reports it. The handshake is a
 *    timestamp: a recovery newer than a failure pays for that failure's resend.
 * 2. The engine's own log watcher is one more way the limit reaches it, never the only
 *    way: if no recovery lands inside the wait window, the session drives the recovery
 *    itself — it asks the engine for a rotation, waits for it to settle, and continues
 *    the turn on whatever exit is live. The provider, not the click, decides.
 * 3. If the provider refuses again after an auto-continue went out, the session feeds the
 *    engine the new refusal and keeps waiting for the next recovery — it never changes
 *    the model to get an answer.
 * 4. If the provider named a reset time, the session resumes by itself then too, even
 *    when nothing else worked.
 */

/** How long a failure waits for the engine's recovery before the session drives one. */
const DRIVE_WAIT_MS = 25_000
/** A running rotation holds the prompt up to this long before the session sends anyway. */
const ROTATION_WAIT_ROUNDS = 40
const ROTATION_WAIT_MS = 500

export function createAutoContinue(session: SessionModel) {
  const data = useData()
  const platform = usePlatform()
  const location = useWorkspaceLocation()

  /** sessionID -> failure time; one entry per failed turn, cleared when it is paid. */
  const waiting = new Map<string, number>()
  /** sessionID -> recovery timestamp already consumed, so one recovery sends once. */
  const paid = new Map<string, number>()
  /** sessionID -> auto-continues already sent; a repeat failure feeds the engine again. */
  const sent = new Map<string, number>()
  /** sessionID -> reset-time timer, for limits nothing could clear before the reset. */
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** sessionID -> fallback drive, armed the moment the failure lands. */
  const drives = new Map<string, ReturnType<typeof setTimeout>>()

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

  const phase = () => platform.egress?.state()?.phase
  const recovery = () => platform.egress?.state()?.lastRecovery

  const waitRotation = (sessionID: string, rounds = 0) => {
    if (!waiting.has(sessionID)) return
    // The engine may still be holding the exit together; hold the prompt with it, then
    // send anyway — the server reconnects on its own.
    if (phase() === "rotating" && rounds < ROTATION_WAIT_ROUNDS) {
      setTimeout(() => waitRotation(sessionID, rounds + 1), ROTATION_WAIT_MS)
      return
    }
    send(sessionID)
  }

  const send = (sessionID: string) => {
    if (!waiting.has(sessionID)) return
    paid.set(sessionID, Date.now())
    waiting.delete(sessionID)
    sent.set(sessionID, (sent.get(sessionID) ?? 0) + 1)
    void data.session
      .prompt({ id: uuid(), sessionID, text: "continue", resume: true, delivery: "steer" })
      .catch(() => undefined)
  }

  /**
   * The fallback: the engine's recovery never published inside the wait window, so the
   * session asks for the rotation itself and continues on the exit it produced. A
   * rotation already running is joined, not double-spun.
   */
  const drive = (sessionID: string, failedAt: number) => {
    if (!waiting.has(sessionID)) return
    const state = platform.egress
    if (!state) return

    void (async () => {
      let rounds = 0
      while (phase() === "rotating" && rounds < ROTATION_WAIT_ROUNDS) {
        await sleep(ROTATION_WAIT_MS)
        rounds += 1
      }
      if (!waiting.has(sessionID)) return

      const landed = recovery()
      if (landed && landed.at > failedAt && (paid.get(sessionID) ?? 0) < landed.at) {
        waitRotation(sessionID)
        return
      }

      await state.rotate(undefined).catch(() => undefined)
      waitRotation(sessionID)
    })()
  }

  /** Arm the fallback drive for a fresh failure. One drive per session at a time. */
  const armDrive = (sessionID: string, failedAt: number) => {
    if (drives.has(sessionID)) return
    const timer = setTimeout(() => {
      drives.delete(sessionID)
      drive(sessionID, failedAt)
    }, DRIVE_WAIT_MS)
    drives.set(sessionID, timer)
  }

  onCleanup(
    location().event.on("session.step.failed", (event) => {
      const type = event.data.error.type
      if (type !== "provider.free-limit" && type !== "provider.go-limit") return
      const sessionID = event.data.sessionID
      waiting.set(sessionID, event.created)

      // The limit reaches the engine here, not only through the sidecar log it tails:
      // the renderer saw the refusal as an event, so it hands the engine the same words
      // and lets the engine arm its cycle — identity, exit, restart, recovery.
      const line = event.data.error.message
      if (line) platform.egress?.observe(line)

      armDrive(sessionID, event.created)

      // The provider names the reset; if nothing clears the limit before it, the
      // session still resumes by itself when the allowance returns.
      const retryAfter = event.data.error.retryAfterMs
      if (retryAfter === undefined || timers.has(sessionID) || retryAfter <= 0 || retryAfter > 6 * 3_600_000)
        return

      const timer = setTimeout(() => {
        timers.delete(sessionID)
        if (waiting.has(sessionID)) {
          drives.delete(sessionID)
          send(sessionID)
        }
      }, retryAfter + 30_000)
      timers.set(sessionID, timer)
    }),
  )

  // A newer recovery pays the oldest waiter. The session may have been switched away and
  // back while the patch ran; the event history keeps only the latest, so this
  // re-subscribes nothing and simply answers the current snapshot.
  createEffect(
    on(
      () => platform.egress?.state()?.lastRecovery,
      (recovery) => {
        if (!recovery) return

        for (const [sessionID, failedAt] of [...waiting]) {
          if (recovery.at <= failedAt) continue
          if ((paid.get(sessionID) ?? 0) >= recovery.at) continue

          const drive = drives.get(sessionID)
          if (drive) {
            clearTimeout(drive)
            drives.delete(sessionID)
          }
          waitRotation(sessionID)
        }
      },
    ),
  )

  onCleanup(() => {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    for (const timer of drives.values()) clearTimeout(timer)
    drives.clear()
  })
}
