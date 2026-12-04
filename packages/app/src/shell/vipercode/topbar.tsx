import { Show, createMemo, createSignal } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { Icon } from "@opencode/ui/icon"
import { useSettingsDialog } from "@/settings/command"
import { useDialog } from "@opencode/ui/context/dialog"
import { usePlatform } from "@/runtime/platform/platform"
import { useLanguage } from "@/runtime/i18n/language"
import { EgressPanel } from "@/shell/egress/panel"
import { OwlMark } from "./owl"

/** Four squares, the way the reference draws its home control. No catalog glyph fits. */
function GridIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <rect x="1.75" y="1.75" width="4" height="4" rx="1" stroke="currentColor" />
      <rect x="8.25" y="1.75" width="4" height="4" rx="1" stroke="currentColor" />
      <rect x="1.75" y="8.25" width="4" height="4" rx="1" stroke="currentColor" />
      <rect x="8.25" y="8.25" width="4" height="4" rx="1" stroke="currentColor" />
    </svg>
  )
}

/**
 * The one bar across the top of the window, laid out like the reference: queue toggle, the
 * wordmark, a separator, Home, then the exit readout, Rotate, the armed switch and the
 * inspector toggle. The window controls own the far right, so the bar reserves that corner
 * instead of letting a control sit under the close button.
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
  const armed = createMemo(() => state()?.armed ?? false)
  const rotating = createMemo(() => busy() || phase() === "rotating" || phase() === "probing")
  // The bar shows the head of the exit and elides the rest, the way the reference does: the
  // full 39 characters belong in the panel, not on a single line of chrome.
  const exit = createMemo(() => {
    const value = state()?.trace?.ipv6 || state()?.trace?.ip || ""
    return value.length > 24 ? value.slice(0, 24) + "\u2026" : value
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
        data-slot="vipercode-topbar-menu"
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
        <OwlMark size={15} tone="mono" />
        <span data-slot="vipercode-topbar-brand-word">Vipercode</span>
      </button>

      <span data-slot="vipercode-topbar-rule" aria-hidden="true" />

      <button type="button" data-slot="vipercode-topbar-home" title="Home" onClick={() => navigate("/")}>
        <GridIcon />
        <span>Home</span>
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
        <Icon name="refresh" />
        <span>{language.t("shell.egress.rotate")}</span>
      </button>

      <button
        type="button"
        data-slot="vipercode-topbar-arm"
        data-armed={armed() ? "" : undefined}
        aria-pressed={armed()}
        title={language.t("shell.egress.armHint")}
        disabled={!engine() || !state()}
        onClick={() => void engine()?.arm(!armed())}
      >
        {language.t(armed() ? "shell.egress.armed" : "shell.egress.arm")}
      </button>

      <Show when={props.inspector}>
        <button
          type="button"
          data-slot="vipercode-topbar-icon"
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
        data-slot="vipercode-topbar-icon"
        title={language.t("shell.rail.settings")}
        aria-label={language.t("shell.rail.settings")}
        onClick={() => openSettings()}
      >
        <Icon name="settings-gear" />
      </button>
    </header>
  )
}
