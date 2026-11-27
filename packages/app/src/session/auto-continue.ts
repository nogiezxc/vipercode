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
 * 1. The egress engine recovers — fresh identity, fresh exit, sidecar restarted — and
 *    publishes `lastRecovery`; the session sends its own `continue` once the engine
 *    reports it. The handshake is a timestamp: a recovery newer than a failure pays for
 *    that failure's resend.
 * 2. If the provider refuses again after an auto-continue went out, the session nudges
 *    the engine for another patch pass and keeps waiting for the next recovery — it
 *    never changes the model to get an answer.
 * 3. If the provider named a reset time, the session resumes by itself then too, even
 *    when nothing else worked.
 */
export function createAutoContinue(session: SessionModel) {
  const data = useData()
  const platform = usePlatform()
  const location = useWorkspaceLocation()

  /** sessionID -> failure time; one entry per failed turn, cleared when it is paid. */
  const waiting = new Map<string, number>()
  /** sessionID -> recovery timestamp already consumed, so one recovery sends once. */
  const paid = new Map<string, number>()
  /** sessionID -> auto-continues already sent; a repeat failure asks for another patch pass. */
  const sent = new Map<string, number>()
  /** sessionID -> last engine nudge, so repeat failures cannot spin the engine. */
  const nudged = new Map<string, number>()
  /** sessionID -> reset-time timer, for limits nothing could clear before the reset. */
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const send = (sessionID: string) => {
    paid.set(sessionID, Date.now())
    waiting.delete(sessionID)
    sent.set(sessionID, (sent.get(sessionID) ?? 0) + 1)
    void data.session
      .prompt({ id: uuid(), sessionID, text: "continue", resume: true, delivery: "steer" })
      .catch(() => undefined)
  }

  onCleanup(
    location().event.on("session.step.failed", (event) => {
      const type = event.data.error.type
      if (type !== "provider.free-limit" && type !== "provider.go-limit") return
      const sessionID = event.data.sessionID
      waiting.set(sessionID, event.created)

      // A recovery already went out and the provider refused again: the model stays, the
      // engine gets a nudge for another patch pass, and the next recovery pays this too.
      if ((sent.get(sessionID) ?? 0) > 0) {
        const now = Date.now()
        if (now - (nudged.get(sessionID) ?? 0) > 90_000) {
          nudged.set(sessionID, now)
          void platform.egress?.rotate(undefined).catch(() => undefined)
        }
        return
      }

      // The provider names the reset; if nothing clears the limit before it, the
      // session still resumes by itself when the allowance returns.
      const retryAfter = event.data.error.retryAfterMs
      if (retryAfter === undefined || timers.has(sessionID) || retryAfter <= 0 || retryAfter > 6 * 3_600_000)
        return

      const timer = setTimeout(() => {
        timers.delete(sessionID)
        if (waiting.has(sessionID)) send(sessionID)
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

          const waitRotation = (rounds: number) => {
            const phase = platform.egress?.state()?.phase
            // The engine may still be holding the exit together; hold the prompt with it,
            // up to twenty seconds, then send anyway — the server reconnects on its own.
            if (phase === "rotating" && rounds < 40) {
              setTimeout(() => waitRotation(rounds + 1), 500)
              return
            }
            send(sessionID)
          }
          waitRotation(0)
        }
      },
    ),
  )

  onCleanup(() => {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  })
}
