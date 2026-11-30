import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js"
import { Icon } from "@opencode/ui/icon"
import { Loader } from "@opencode/ui/loader"
import { useDialog } from "@opencode/ui/context/dialog"
import { usePlatform } from "@/runtime/platform/platform"
import { useLanguage } from "@/runtime/i18n/language"
import { phaseLabel } from "@/egress"
import { EgressPanel } from "@/shell/egress/panel"

/**
 * The sidebar's WARP readout. There is one route in this build, so the lane switch is gone:
 * the block shows the current exit, the phase, and the two controls that do work.
 */
export function VipercodeEgress() {
  const platform = usePlatform()
  const dialog = useDialog()
  const language = useLanguage()
  const [busy, setBusy] = createSignal(false)
  const [started, setStarted] = createSignal(0)
  const [tick, setTick] = createSignal(0)
  const [now, setNow] = createSignal(Date.now())

  const engine = () => platform.egress
  const state = () => engine()?.state()
  const working = () => state()?.phase === "probing" || state()?.phase === "rotating"
  const elapsed = () => (started() ? Math.max(0, Math.floor((tick() - started()) / 1000)) : 0)

  // The limit clock belongs to the provider, not to the rotation. Keep a slow wall clock so
  // the line disappears when the account window actually clears, not on the next engine emit.
  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    onCleanup(() => clearInterval(timer))
  })

  const limitAt = () => state()?.holdUntil ?? 0
  const limitClock = () =>
    new Date(limitAt()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  const limited = () => Boolean(limitAt() > now()) || state()?.provider?.status === "limited"
  const limitText = () =>
    limitAt() > now() ? "Paused · limit clears " + limitClock() : "Paused · account limit"

  // One fixed-height line for every notice. The old three conditional paragraphs changed the
  // section's height while the engine rotated, so the sidebar and inspector below it jumped
  // on each phase change. Priority: a real error, then the account limit, then the watch line.
  const notice = () => {
    const current = state()
    if (!current) return undefined
    if (current.phase === "error" && current.lastError)
      return { text: current.lastError, tone: "error", title: current.lastError }
    if (limited())
      return {
        text: limitText(),
        tone: "limit",
        title: current.provider?.detail || "A new exit cannot clear an account-scoped limit.",
      }
    if (current.watch) return { text: current.watch, tone: "watch", title: current.watch }
    if (current.provider?.status === "ok") return { text: "Provider verified on this exit", tone: "ok" }
    if (current.phase === "probing" || current.phase === "rotating") return { text: "Hunting a new exit", tone: "watch" }
    if (current.trace) return { text: "Exit stable · " + (current.trace.colo || "WARP"), tone: "idle" }
    return { text: "Waiting for the WARP route", tone: "idle" }
  }

  createEffect(() => {
    if (!working()) {
      setStarted(0)
      return
    }

    if (!started()) {
      setStarted(Date.now())
      setTick(Date.now())
    }

    const timer = setInterval(() => setTick(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })

  const rotate = async () => {
    if (busy()) return

    setBusy(true)
    try {
      await engine()?.rotate("warp")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section data-slot="vipercode-egress" data-phase={state()?.phase ?? "idle"}>
        <header data-slot="vipercode-block-head">
          <span data-slot="vipercode-phase-dot" data-phase={state()?.phase ?? "idle"} aria-hidden="true" />
          <span>{language.t("shell.egress.title")}</span>
          <span data-slot="vipercode-block-note" data-truncate="">
            {!engine()
              ? "not connected"
              : state()
                ? phaseLabel(state()!)
                : language.t("shell.egress.loading")}
            {working() && elapsed() > 0 ? " " + elapsed() + "s" : ""}
          </span>
          <button
            type="button"
            data-slot="vipercode-icon"
            data-push=""
            title={language.t("shell.egress.open")}
            aria-label={language.t("shell.egress.open")}
            disabled={!engine()}
            onClick={() => void dialog.show(() => <EgressPanel />)}
          >
            <Icon name="sliders" />
          </button>
        </header>

        <div data-slot="vipercode-egress-trace">
          <Show
            when={state()?.trace}
            fallback={
              <span data-slot="vipercode-egress-ip" data-muted="">
                {language.t("shell.egress.empty")}
              </span>
            }
          >
            {(trace) => (
              <>
                <span
                  data-slot="vipercode-egress-ip"
                  title={`IPv6 ${trace().ipv6 || "unknown"}`}
                >
                  {trace().ipv6 || trace().ip}
                </span>
                <Show when={trace().loc}>
                  <span data-slot="vipercode-egress-loc">{trace().loc}</span>
                </Show>
              </>
            )}
          </Show>
        </div>

        <div data-slot="vipercode-egress-actions">
          <button
            type="button"
            data-slot="vipercode-rotate"
            disabled={busy() || working() || !state() || !engine()}
            title={language.t("shell.egress.rotateHint")}
            onClick={() => void rotate()}
          >
            <Show when={busy() || working()} fallback={<Icon name="refresh" />}>
              <Loader width={12} height={12} />
            </Show>
            <span>{language.t("shell.egress.rotate")}</span>
          </button>
          <button
            type="button"
            data-slot="vipercode-arm"
            data-armed={state()?.armed ? "" : undefined}
            aria-pressed={state()?.armed ?? false}
            title={language.t("shell.egress.armHint")}
            disabled={!engine() || !state()}
            onClick={() => void engine()?.arm(!state()?.armed)}
          >
            <Icon name="lock" />
            <span>{language.t(state()?.armed ? "shell.egress.armed" : "shell.egress.arm")}</span>
          </button>
        </div>

        <p
          data-slot="vipercode-egress-status"
          data-tone={notice()?.tone ?? "idle"}
          title={notice()?.title ?? ""}
        >
          {notice()?.text ?? "\u00a0"}
        </p>
    </section>
  )
}
