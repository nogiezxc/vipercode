import { Show } from "solid-js"
import { Loader } from "@opencode/ui/loader"
import { useLanguage } from "@/runtime/i18n/language"
import { recoveryStatus } from "./recovery-status"

/** The one live limit status, rendered under the last message in the timeline. */
export function SessionRecoveryInline(props: { sessionID: string | undefined }) {
  const language = useLanguage()

  const status = () => recoveryStatus(props.sessionID)
  const current = () => {
    const value = status()
    return value && value.phase !== "done" ? value : undefined
  }

  // The clock the wait is aimed at, in the reader's own locale. A reset window is the only
  // honest thing to show while nothing is moving: "rotating" would claim work that cannot
  // clear an account allowance.
  const clock = (at: number) =>
    new Intl.DateTimeFormat(language.intl(), { timeStyle: "short" }).format(at)

  return (
    <Show when={current()}>
      {(value) => (
        <div
          data-component="session-recovery-status"
          data-phase={value().phase}
          role="status"
          aria-live="polite"
          class="flex min-w-0 items-center gap-2 text-[12px] leading-[var(--line-height-compact)] text-v2-text-text-muted [font-variant-numeric:tabular-nums]"
        >
          <Loader width={12} height={12} class="shrink-0" />
          <span class="shrink-0 font-[530] text-v2-text-text-base">
            {language.t(value().phase === "waiting" ? "session.recovery.parked" : "session.recovery.title")}
          </span>
          <Show when={value().phase === "waiting"}>
            <span class="truncate text-v2-text-text-faint">
              {value().resetAt
                ? language.t("session.recovery.reset", { time: clock(value().resetAt!) })
                : language.t("session.recovery.waiting")}
            </span>
          </Show>
        </div>
      )}
    </Show>
  )
}
