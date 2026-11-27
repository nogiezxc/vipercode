import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js"
import { Option, Schema } from "effect"
import type { SessionStepFailed } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Loader } from "@opencode/ui/loader"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { useWorkspaceLocation } from "@/workspaces/location"
import { isFreeModel } from "@/providers/models/models"
import type { ModelSelection } from "@/providers/models/selection"
import { formatLimitReset } from "../usage-exceeded-dialogs"
import { BRAND } from "@/runtime/brand"
import { Grow } from "./spring-height"

// The provider names the workspace and the limit (5 hour, weekly or monthly) in its usage refusal.
const decodeGoLimitBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      metadata: Schema.Struct({ workspace: Schema.optional(Schema.String), limitName: Schema.optional(Schema.String) }),
    }),
  ),
)

type GoLimit = { name?: string; reset?: string; link: string }

function goLimit(locale: string, event: SessionStepFailed): GoLimit {
  const metadata = Option.getOrUndefined(decodeGoLimitBody(event.data.error.response?.body))?.metadata

  return {
    name: metadata?.limitName,
    reset: formatLimitReset(locale, event.created, event.data.error.retryAfterMs),
    // The client links only to its own documentation; a provider's own console belongs in its add-on entry.
    link: BRAND.docs,
  }
}

type Tray = { kind: "recovering" } | { kind: "limit"; value: GoLimit }

// A tray that grows out from under the composer, like the queue panel, when a provider reports a usage limit:
// when it resets, and where the client's own documentation lives. With the auto-recovery engine armed it shows the
// recovering status instead: the session keeps going on its own, so there is nothing for the user to click.
export function SessionGoLimitTray(props: {
  sessionID: string | undefined
  selection: () => ModelSelection | undefined
}) {
  const language = useLanguage()
  const platform = usePlatform()
  const location = useWorkspaceLocation()
  const [limit, setLimit] = createSignal<GoLimit>()
  // The auto-continue state: a limit reached the session while the engine is recovering
  // it. Not an error row — a status line, so the user sees the app is on it.
  const [recovering, setRecovering] = createSignal(false)

  const model = createMemo(() => {
    const current = props.selection()?.current()

    return current && `${current.provider.id}:${current.id}`
  })

  // The engine that recovers by itself is the tray's job done better: when it is armed
  // and watching, the session keeps going on its own, so the limit never reaches the user.
  const autoContinue = createMemo(() => {
    const state = platform.egress?.state()
    const settings = platform.egress?.settings()

    return !!(state?.armed && settings?.autoRecover && settings?.watchLimits && settings?.quotaRotates)
  })

  createEffect(on(model, () => setLimit(undefined), { defer: true }))

  onCleanup(
    location().event.on("session.step.failed", (event) => {
      if (!props.sessionID || event.data.sessionID !== props.sessionID) return

      if (event.data.error.type === "provider.go-limit") setLimit(goLimit(language.locale(), event))
      if (event.data.error.type === "provider.free-limit" || event.data.error.type === "provider.go-limit")
        setRecovering(autoContinue())
    }),
  )

  // The next step means the recovery paid: the limit line and the status line both rest.
  onCleanup(
    location().event.on("session.step.started", (event) => {
      if (event.data.sessionID === props.sessionID) {
        setLimit(undefined)
        setRecovering(false)
      }
    }),
  )

  const freeModel = () => props.selection()?.list().find(isFreeModel)

  const switchToFree = () => {
    const model = freeModel()

    if (!model) return
    props.selection()?.set({ providerID: model.provider.id, modelID: model.id }, { recent: true })
    setLimit(undefined)
  }

  return (
    <Grow
      when={
        recovering()
          ? ({ kind: "recovering" as const } as Tray)
          : limit()
            ? ({ kind: "limit" as const, value: limit() } as Tray)
            : undefined
      }
      fade
      class="relative z-0"
    >
      {(current) =>
        current.kind === "recovering" ? (
          <div
            data-component="session-limit-recovering"
            role="status"
            class="relative z-0 -mb-3 flex items-center gap-2.5 rounded-xl bg-v2-background-bg-base ps-3 pe-3 pt-1.5 pb-[18px] shadow-[inset_0_0_0_0.5px_var(--v2-border-border-base)]"
          >
            <Loader width={14} height={14} class="shrink-0 text-v2-text-text-muted" />
            <div class="min-w-0 flex-1 truncate text-[13px] font-[440] leading-[var(--line-height-compact)] text-v2-text-text-muted">
              <span class="font-[530] text-v2-text-text-base">{language.t("session.goLimit.recoveringTitle")}</span>{" "}
              {language.t("session.goLimit.recoveringBody")}
            </div>
          </div>
        ) : (
          <div
            data-component="session-go-limit-tray"
            role="status"
            class="relative z-0 -mb-3 flex items-center gap-2.5 rounded-xl bg-v2-background-bg-base ps-3 pe-1.5 pt-1.5 pb-[18px] shadow-[inset_0_0_0_0.5px_var(--v2-border-border-base)]"
          >
            <div class="min-w-0 flex-1 truncate text-[13px] font-[440] leading-[var(--line-height-compact)] text-v2-text-text-muted [font-variant-numeric:tabular-nums]">
              <span class="font-[530] text-v2-text-text-base">
                {current.value?.name
                  ? language.t("session.goLimit.titleNamed", { name: current.value?.name })
                  : language.t("session.goLimit.title")}
              </span>
              <Show when={current.value?.reset}>
                {(time) => <> {language.t("session.goLimit.reset", { time: time() })}</>}
              </Show>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <Button
                data-action="session-go-limit-extra-usage"
                type="button"
                size="small"
                variant={freeModel() ? "ghost-faint" : "contrast"}
                class="![font-weight:530]"
                onClick={() => platform.openExternal(current.value?.link ?? BRAND.docs)}
              >
                {language.t("session.goLimit.extraUsage")}
              </Button>
              <Show when={freeModel()}>
                <Button
                  data-action="session-go-limit-free"
                  type="button"
                  size="small"
                  variant="contrast"
                  class="![font-weight:530]"
                  onClick={switchToFree}
                >
                  {language.t("session.goLimit.switchFree")}
                </Button>
              </Show>
              <IconButton
                data-action="session-go-limit-dismiss"
                type="button"
                size="small"
                variant="ghost-muted"
                icon={<Icon name="outline-xmark" />}
                aria-label={language.t("common.dismiss")}
                onClick={() => setLimit(undefined)}
              />
            </div>
          </div>
        )
      }
    </Grow>
  )
}
