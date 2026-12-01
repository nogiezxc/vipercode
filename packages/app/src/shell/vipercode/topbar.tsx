import { For, Show, createMemo } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { Icon } from "@opencode/ui/icon"
import { useCommand } from "@/shell/commands/command"
import { useSettingsDialog } from "@/settings/command"
import { useDialog } from "@opencode/ui/context/dialog"
import { usePlatform } from "@/runtime/platform/platform"
import { useLanguage } from "@/runtime/i18n/language"
import { EgressPanel } from "@/shell/egress/panel"
import { OwlMark } from "./owl"

/**
 * The one bar across the top of the window.
 *
 * Swiss and flat: the mark, the search field, the single blue action, and a group of
 * quiet toggles on the right. Nothing floats, nothing stacks — the chrome is a ruled
 * line, not a set of cards, so the plane below it stays the loudest thing on screen.
 */
export function VipercodeTopbar(props: {
  queueOpen: boolean
  onToggleQueue: () => void
  /** Absent while the window is too narrow to hold the inspector. */
  inspector?: { open: boolean; toggle: () => void }
}) {
  const command = useCommand()
  const platform = usePlatform()
  const openSettings = useSettingsDialog()
  const dialog = useDialog()
  const navigate = useNavigate()
  const language = useLanguage()

  const phase = createMemo(() => platform.egress?.state()?.phase ?? "idle")
  const plugged = createMemo(() => ["ready", "armed"].includes(phase()))

  const items = createMemo(() => [
    {
      id: "queue",
      label: language.t("shell.sidebar.queue"),
      icon: "sidebar",
      active: props.queueOpen,
      run: props.onToggleQueue,
    },
    ...(props.inspector
      ? [
          {
            id: "inspector",
            label: props.inspector.open ? language.t("shell.inspector.hide") : language.t("shell.inspector.show"),
            icon: "sidebar",
            active: props.inspector.open,
            run: () => props.inspector?.toggle(),
          },
        ]
      : []),
    {
      id: "egress",
      label: language.t("shell.egress.title"),
      icon: "sliders",
      active: false,
      run: () => void dialog.show(() => <EgressPanel />),
    },
    {
      id: "settings",
      label: language.t("shell.rail.settings"),
      icon: "settings-gear",
      active: false,
      run: () => openSettings(),
    },
  ])

  return (
    <header data-slot="vipercode-topbar">
      <button
        type="button"
        data-slot="vipercode-topbar-brand"
        title="Vipercode"
        aria-label="Vipercode"
        onClick={() => navigate("/")}
      >
        <OwlMark size={16} tone="mono" />
        <span data-slot="vipercode-topbar-wordmark">VIPERCODE</span>
      </button>

      <button
        type="button"
        data-slot="vipercode-topbar-search"
        title={language.t("shell.rail.search")}
        onClick={() => command.trigger("sessions.search")}
      >
        <Icon name="magnifying-glass" />
        <span>{language.t("shell.rail.search")}</span>
      </button>

      <button
        type="button"
        data-slot="vipercode-topbar-new"
        title={language.t("shell.rail.new")}
        onClick={() => command.trigger("tab.new")}
      >
        <Icon name="plus" />
        <span>{language.t("shell.rail.new")}</span>
      </button>

      <span data-slot="vipercode-topbar-gap" aria-hidden="true" />

      <nav data-slot="vipercode-topbar-items" aria-label={language.t("shell.rail.primary")}>
        <For each={items()}>
          {(item) => (
            <button
              type="button"
              data-slot="vipercode-topbar-item"
              data-active={item.active ? "" : undefined}
              aria-pressed={item.active}
              title={item.label}
              onClick={item.run}
            >
              <Icon name={item.icon} />
              <span>{item.label}</span>
              <Show when={item.id === "egress"}>
                <span data-slot="vipercode-topbar-phase" data-phase={phase()} data-live={plugged() ? "" : undefined} aria-hidden="true" />
              </Show>
            </button>
          )}
        </For>
      </nav>
    </header>
  )
}
