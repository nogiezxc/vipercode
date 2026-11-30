import { createSignal } from "solid-js"
import { RECOVERY_ATTEMPT_MAX } from "@/egress"

export type RecoveryPhase = "rotating" | "waiting" | "done"

export type RecoveryStatus = {
  readonly attempt: number
  readonly startedAt: number
  readonly updatedAt: number
  readonly phase: RecoveryPhase
  readonly detail: string
  readonly resetAt: number | undefined
}

const [statuses, setStatuses] = createSignal<Readonly<Record<string, RecoveryStatus>>>({})

const ACTIVE_WINDOW = 15 * 60_000

/** One live status per session; the timeline tail is its only reader. */
export function recoveryStatus(sessionID: string | undefined) {
  if (!sessionID) return undefined
  const value = statuses()[sessionID]
  if (!value || Date.now() - value.updatedAt > ACTIVE_WINDOW) return undefined
  return value
}

export function beginRecovery(sessionID: string, detail: string, resetAt?: number | null) {
  const now = Date.now()
  setStatuses((current) => {
    const previous = current[sessionID]
    const sameEvent = previous && previous.phase !== "done" && now - previous.startedAt < ACTIVE_WINDOW
    const attempt = sameEvent ? Math.min(RECOVERY_ATTEMPT_MAX, previous.attempt + 1) : 1

    return {
      ...current,
      [sessionID]: {
        attempt,
        startedAt: sameEvent ? previous.startedAt : now,
        updatedAt: now,
        phase: "rotating",
        detail: detail.slice(0, 240),
        resetAt: resetAt === null ? undefined : (resetAt ?? (sameEvent ? previous.resetAt : undefined)),
      },
    }
  })
}

export function updateRecovery(
  sessionID: string,
  phase: Exclude<RecoveryPhase, "done">,
  detail?: string,
  resetAt?: number,
) {
  const now = Date.now()
  setStatuses((current) => {
    const previous = current[sessionID]
    if (!previous || previous.phase === "done") return current
    return {
      ...current,
      [sessionID]: {
        ...previous,
        updatedAt: now,
        phase,
        detail: detail ? detail.slice(0, 240) : previous.detail,
        resetAt: resetAt ?? previous.resetAt,
      },
    }
  })
}

export function finishRecovery(sessionID: string) {
  setStatuses((current) => {
    const previous = current[sessionID]
    if (!previous) return current
    return { ...current, [sessionID]: { ...previous, updatedAt: Date.now(), phase: "done" } }
  })
}

export function clearRecovery(sessionID: string) {
  setStatuses((current) => {
    if (!current[sessionID]) return current
    const next = { ...current }
    delete next[sessionID]
    return next
  })
}
