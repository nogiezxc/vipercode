import { For, Show } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { Icon } from "@opencode/ui/icon"
import { useCommand } from "@/shell/commands/command"
import { useSettingsDialog } from "@/settings/command"
import { useDialog } from "@opencode/ui/context/dialog"
import { usePlatform } from "@/runtime/platform/platform"
import { useLanguage } from "@/runtime/i18n/language"
import { EgressPanel } from "@/shell/egress/panel"
import { OwlMark } from "./owl"

type RailItem = {
  id: string
  label: string
  icon: string
  run: () => void
  active?: () => boolean
}

/**
 * The rail is the app's spine: the mark, the three verbs that start work, the session
 * queue toggle, and the exit reading. It never collapses, so the window always has a
 * fixed left edge and the queue beside it is free to close.
 */
export function VipercodeRail(props: {
  queueOpen: boolean
  onToggleQueue: () => void
  /** Absent while the window is too narrow to hold the inspector, so the rail never offers a dead control. */
  inspector?: { open: boolean; toggle: () => void }
}) {
  const command = useCommand()
  const platform = usePlatform()
  const openSettings = useSettingsDialog()
  const dialog = useDialog()
  const navigate = useNavigate()
  const language = useLanguage()

  const items = (): RailItem[] => [
    {
      id: "search",
      label: language.t("shell.rail.search"),
      icon: "magnifying-glass",
      run: () => command.trigger("sessions.search"),
    },
  ]

  const phase = () => platform.egress?.state()?.phase ?? "idle"

  return (
    <nav data-slot="vipercode-rail" aria-label={language.t("shell.rail.primary")}>
      <button
        type="button"
        data-slot="vipercode-rail-brand"
        title="Vipercode"
        aria-label="Vipercode"
        onClick={() => navigate("/")}
      >
        <OwlMark size={20} />
        <span data-slot="vipercode-rail-wordmark">Vipercode</span>
      </button>

      <span data-slot="vipercode-rail-rule" aria-hidden="true" />

      <For each={items()}>
        {(item) => (
          <button
            type="button"
            data-slot="vipercode-rail-item"
            data-active={item.active?.() ? "" : undefined}
            title={item.label}
            aria-label={item.label}
            aria-current={item.active?.() ? "page" : undefined}
            onClick={item.run}
          >
            <Icon name={item.icon} />
            <span data-slot="vipercode-rail-label">{item.label}</span>
          </button>
        )}
      </For>

      <button
        type="button"
        data-slot="vipercode-rail-item"
        data-tone="accent"
        title={language.t("shell.rail.new")}
        aria-label={language.t("shell.rail.new")}
        onClick={() => command.trigger("tab.new")}
      >
        <Icon name="plus" />
        <span data-slot="vipercode-rail-label">{language.t("shell.rail.new")}</span>
      </button>

      <div data-slot="vipercode-rail-spacer" />

      <button
        type="button"
        data-slot="vipercode-rail-item"
        data-active={props.queueOpen ? "" : undefined}
        data-rail-toggle=""
        title={props.queueOpen ? language.t("shell.rail.queue.hide") : language.t("shell.rail.queue.show")}
        aria-label={props.queueOpen ? language.t("shell.rail.queue.hide") : language.t("shell.rail.queue.show")}
        aria-pressed={props.queueOpen}
        onClick={props.onToggleQueue}
      >
        <Icon name="sidebar" />
        <span data-slot="vipercode-rail-label">{language.t("shell.sidebar.queue")}</span>
      </button>

      <Show when={props.inspector}>
        {(inspector) => (
          <button
            type="button"
            data-slot="vipercode-rail-item"
            data-active={inspector().open ? "" : undefined}
            data-rail-toggle=""
            data-flip=""
            title={language.t(inspector().open ? "shell.inspector.hide" : "shell.inspector.show")}
            aria-label={language.t(inspector().open ? "shell.inspector.hide" : "shell.inspector.show")}
            aria-pressed={inspector().open}
            onClick={() => inspector().toggle()}
          >
            <Icon name="sidebar" />
            <span data-slot="vipercode-rail-label">Inspector</span>
          </button>
        )}
      </Show>

      <span data-slot="vipercode-rail-rule" aria-hidden="true" />

      <button
        type="button"
        data-slot="vipercode-rail-item"
        data-slot-egress=""
        title={language.t("shell.egress.title")}
        aria-label={language.t("shell.egress.title")}
        onClick={() => void dialog.show(() => <EgressPanel />)}
      >
        <span data-slot="vipercode-rail-phase" data-phase={phase()} aria-hidden="true" />
        <Icon name="sliders" />
        <span data-slot="vipercode-rail-label">{language.t("shell.egress.title")}</span>
      </button>

      <button
        type="button"
        data-slot="vipercode-rail-item"
        title={language.t("shell.rail.settings")}
        aria-label={language.t("shell.rail.settings")}
        onClick={() => openSettings()}
      >
        <Icon name="settings-gear" />
        <span data-slot="vipercode-rail-label">{language.t("shell.rail.settings")}</span>
      </button>
    </nav>
  )
}
