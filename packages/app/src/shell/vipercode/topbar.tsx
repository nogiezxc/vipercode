import { Show, createMemo, createSignal } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { Icon } from "@opencode/ui/icon"
import { useSettingsDialog } from "@/settings/command"
import { useDialog } from "@opencode/ui/context/dialog"
import { usePlatform } from "@/runtime/platform/platform"
import { useLanguage } from "@/runtime/i18n/language"
import { EgressPanel } from "@/shell/egress/panel"
import { OwlMark } from "./owl"

/**
 * The one bar across the top of the window.
 *
 * Left: the queue toggle and the mark, which is also the way home. Right: the exit the
 * requests take, the rotation switch, the inspector toggle and settings. The window
 * controls live in the titlebar overlay, so the bar keeps its right edge clear instead of
 * letting a toggle sit underneath the close button.
 */
export function VipercodeTopbar(props: {
  queueOpen: boolean
  onToggleQueue: () => void
  /** Absent while the window is too narrow to hold the inspector. */
  inspector?: { open: boolean; toggle: () => void }
}) {
  const platform = usePlatform()
  const openSettings = useSettingsDialog()
  const dialog = useDialog()
  const language = useLanguage()
  const navigate = useNavigate()
  const [busy, setBusy] = createSignal(false)

  const engine = () => platform.egress
  const state = () => engine()?.state()
  const phase = createMemo(() => state()?.phase ?? "idle")
  const live = createMemo(() => ["ready", "armed"].includes(phase()))
  const rotating = createMemo(() => busy() || phase() === "rotating" || phase() === "probing")
  // The bar shows the tail of the exit, not the whole address: the panel is where the full
  // IPv6 belongs, and 39 characters would push every control off the bar.
  const exit = createMemo(() => {
    const value = state()?.trace?.ipv6 || state()?.trace?.ip || ""
    return value.length > 18 ? "\u2026" + value.slice(-17) : value
  })

  const rotate = async () => {
    if (rotating()) return

    setBusy(true)
    try {
      await engine()?.rotate("warp")
    } finally {
      setBusy(false)
    }
  }

  return (
    <header data-slot="vipercode-topbar">
      <button
        type="button"
        data-slot="vipercode-icon"
        data-square=""
        data-active={props.queueOpen ? "" : undefined}
        title={language.t("shell.sidebar.queue")}
        aria-label={language.t("shell.sidebar.queue")}
        aria-pressed={props.queueOpen}
        onClick={props.onToggleQueue}
      >
        <Icon name="menu" />
      </button>

      <button
        type="button"
        data-slot="vipercode-topbar-brand"
        title="Vipercode"
        onClick={() => navigate("/")}
      >
        <OwlMark size={16} tone="mono" />
        <span data-slot="vipercode-topbar-brand-word">Vipercode</span>
      </button>

      <span data-slot="vipercode-topbar-gap" aria-hidden="true" />

      <button
        type="button"
        data-slot="vipercode-topbar-exit"
        data-live={live() ? "" : undefined}
        data-phase={phase()}
        title={language.t("shell.egress.open")}
        onClick={() => void dialog.show(() => <EgressPanel />)}
      >
        <span data-slot="vipercode-phase-dot" data-phase={phase()} aria-hidden="true" />
        <span data-slot="vipercode-topbar-exit-label">WARP</span>
        <span data-slot="vipercode-topbar-exit-ip">{exit() || "waiting"}</span>
      </button>

      <button
        type="button"
        data-slot="vipercode-topbar-rotate"
        data-rotating={rotating() ? "" : undefined}
        disabled={rotating() || !engine() || !state()}
        title={language.t("shell.egress.rotateHint")}
        onClick={() => void rotate()}
      >
        {language.t("shell.egress.rotate")}
      </button>

      <Show when={props.inspector}>
        <button
          type="button"
          data-slot="vipercode-icon"
          data-square=""
          data-active={props.inspector?.open ? "" : undefined}
          title={props.inspector?.open ? language.t("shell.inspector.hide") : language.t("shell.inspector.show")}
          aria-label={props.inspector?.open ? language.t("shell.inspector.hide") : language.t("shell.inspector.show")}
          aria-pressed={props.inspector?.open}
          onClick={() => props.inspector?.toggle()}
        >
          <Icon name="sidebar" />
        </button>
      </Show>

      <button
        type="button"
        data-slot="vipercode-icon"
        data-square=""
        title={language.t("shell.rail.settings")}
        aria-label={language.t("shell.rail.settings")}
        onClick={() => openSettings()}
      >
        <Icon name="settings-gear" />
      </button>
    </header>
  )
}
