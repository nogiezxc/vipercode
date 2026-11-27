import { createEffect, on, onCleanup } from "solid-js"
import { uuid } from "@opencode/util/uuid"
import { useData } from "@/runtime/server/current"
import { usePlatform } from "@/runtime/platform/platform"
import { useWorkspaceLocation } from "@/workspaces/location"
import type { SessionModel } from "./model"

/**
 * Auto-continue.
 *
 * When a provider stops a turn on a usage limit, the egress engine rotates to a fresh
 * exit and the limit clears with it. This module closes the last gap: the session sends
 * its own `continue` once the engine reports the recovery, so the turn keeps going
 * without the user typing anything.
 *
 * The handshake is a timestamp. `session.step.failed` records the failure time; the
 * engine publishes `lastRecovery` with the moment it armed the rotation; a recovery newer
 * than a failure pays for that failure's resend. The engine's phase is watched separately
 * so the prompt leaves only after the rotation has landed — one send, not one per state
 * update while it rotates.
 */
export function createAutoContinue(session: SessionModel) {
  const data = useData()
  const platform = usePlatform()
  const location = useWorkspaceLocation()

  /** sessionID -> failure time; one entry per failed turn, cleared when it is paid. */
  const waiting = new Map<string, number>()
  /** sessionID -> recovery timestamp already consumed, so one recovery sends once. */
  const paid = new Map<string, number>()

  onCleanup(
    location().event.on("session.step.failed", (event) => {
      const type = event.data.error.type
      if (type !== "provider.free-limit" && type !== "provider.go-limit") return
      waiting.set(event.data.sessionID, event.created)
    }),
  )

  // A newer recovery pays the oldest waiter. The session may have been switched away and
  // back while the rotation ran; the event history keeps only the latest, so this
  // re-subscribes nothing and simply answers the current snapshot.
  createEffect(
    on(
      () => platform.egress?.state()?.lastRecovery,
      (recovery) => {
        if (!recovery) return

        for (const [sessionID, failedAt] of [...waiting]) {
          if (recovery.at <= failedAt) continue
          if ((paid.get(sessionID) ?? 0) >= recovery.at) continue
          paid.set(sessionID, recovery.at)
          waiting.delete(sessionID)

          const send = (attempt: number) => {
            const phase = platform.egress?.state()?.phase
            // The engine may still be holding the exit together; hold the prompt with it,
            // up to twenty seconds, then send anyway — the server reconnects on its own.
            if (phase === "rotating" && attempt < 40) {
              setTimeout(() => send(attempt + 1), 500)
              return
            }
            void data.session
              .prompt({ id: uuid(), sessionID, text: "continue", resume: true, delivery: "steer" })
              .catch(() => undefined)
          }
          send(0)
        }
      },
    ),
  )
}
