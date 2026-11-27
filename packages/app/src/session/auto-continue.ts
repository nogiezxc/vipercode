import { createEffect, on, onCleanup } from "solid-js"
import { uuid } from "@opencode/util/uuid"
import { useData } from "@/runtime/server/current"
import { useServerSDK } from "@/runtime/server/client"
import { usePlatform } from "@/runtime/platform/platform"
import { useWorkspaceLocation } from "@/workspaces/location"
import type { SessionModel } from "./model"

/**
 * Auto-continue.
 *
 * When a provider stops a turn on a usage limit, this module keeps the session going
 * without a click, in escalating stages:
 *
 * 1. The egress engine recovers — fresh identity, fresh exit, sidecar restarted — and
 *    publishes `lastRecovery`; the session sends its own `continue` once the engine
 *    reports it. The handshake is a timestamp: a recovery newer than a failure pays for
 *    that failure's resend.
 * 2. If the same session fails again after an auto-continue already went out, the
 *    recovery path is exhausted for that model: the session switches itself to another
 *    free model with allowance and continues on it.
 * 3. If the provider named a reset time, the session resumes by itself then too, even
 *    when nothing else worked.
 */
export function createAutoContinue(session: SessionModel) {
  const data = useData()
  const platform = usePlatform()
  const location = useWorkspaceLocation()
  const server = useServerSDK()

  /** sessionID -> failure time; one entry per failed turn, cleared when it is paid. */
  const waiting = new Map<string, number>()
  /** sessionID -> recovery timestamp already consumed, so one recovery sends once. */
  const paid = new Map<string, number>()
  /** sessionID -> auto-continues already sent; a repeat failure escalates to a model switch. */
  const sent = new Map<string, number>()
  /** sessionID -> reset-time timer, for limits nothing could clear before the reset. */
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  /** The models this session has already burned, newest first. */
  const burned = new Map<string, string[]>()

  /** Free models of the opencode lane — the ones a usage limit actually gates. */
  const freeModels = () => {
    const directory = session.data.info()?.location?.directory
    const list = data.location.model.list(directory ? { directory } : undefined) ?? []

    return list.filter(
      (model) =>
        model.providerID === "opencode" &&
        model.enabled &&
        model.status !== "deprecated" &&
        (!model.cost || model.cost.every((tier) => tier.input === 0)),
    )
  }

  const pickModel = (sessionID: string) => {
    const tried = burned.get(sessionID) ?? []
    return freeModels().filter((model) => !tried.includes(`${model.providerID}:${model.id}`))[0]
  }
  void pickModel

  const send = (sessionID: string) => {
    paid.set(sessionID, Date.now())
    waiting.delete(sessionID)
    sent.set(sessionID, (sent.get(sessionID) ?? 0) + 1)
    void data.session
      .prompt({ id: uuid(), sessionID, text: "continue", resume: true, delivery: "steer" })
      .catch(() => undefined)
  }

  const switchAndSend = (sessionID: string) => {
    const info = session.data.info()
    const current = info?.model
    const tried = new Set(burned.get(sessionID) ?? [])
    if (current) tried.add(`${current.providerID}:${current.id}`)
    burned.set(sessionID, [...tried])

    const model = freeModels().find((candidate) => !tried.has(`${candidate.providerID}:${candidate.id}`))
    if (!model) {
      // Every free model this session could reach is burned; the reset timer is left.
      return false
    }

    burned.set(sessionID, [...tried, `${model.providerID}:${model.id}`])
    void server.api.session.switchModel({
      sessionID,
      model: { id: model.id, providerID: model.providerID },
    })
      .catch(() => undefined)
      .then(() => send(sessionID))
    return true
  }

  onCleanup(
    location().event.on("session.step.failed", (event) => {
      const type = event.data.error.type
      if (type !== "provider.free-limit" && type !== "provider.go-limit") return
      const sessionID = event.data.sessionID
      waiting.set(sessionID, event.created)

      // A recovery already went out and the provider refused again: switch the model and
      // keep going on whatever free model still answers.
      if ((sent.get(sessionID) ?? 0) > 0) {
        void switchAndSend(sessionID)
        return
      }

      // The provider names the reset; if nothing clears the limit before it, the
      // session still resumes by itself when the allowance returns.
      const retryAfter = event.data.error.retryAfterMs
      if (
        retryAfter === undefined ||
        timers.has(sessionID) ||
        retryAfter <= 0 ||
        retryAfter > 6 * 3_600_000
      )
        return

      const timer = setTimeout(() => {
        timers.delete(sessionID)
        if (!waiting.has(sessionID)) return
        void switchAndSend(sessionID)
        if (waiting.has(sessionID)) send(sessionID)
      }, retryAfter + 30_000)
      timers.set(sessionID, timer)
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
