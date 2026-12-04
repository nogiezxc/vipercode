import { For, createMemo } from "solid-js"
import { Icon } from "@opencode/ui/icon"
import { useCommand } from "@/shell/commands/command"
import { useSettingsDialog } from "@/settings/command"
import { useCurrentRoute } from "@/shell/state/layout"
import { tabKey, useTabs, type Tab } from "@/shell/tabs/tabs"
import { sessionTabTitle } from "@/shell/titlebar/tab-title"
import { useLanguage } from "@/runtime/i18n/language"
import "./vipercode.css"
import "./owl-tokens.css"

/**
 * The left column, arranged the way the reference arranges it: two ways to start work at
 * the top, a Projects and a Conversations header, the session rows, and Settings at the
 * foot. The exit readout and its controls live in the top bar, so nothing here repeats them.
 */
export function VipercodeSidebar() {
  const tabs = useTabs()
  const route = useCurrentRoute()
  const language = useLanguage()
  const command = useCommand()
  const openSettings = useSettingsDialog()

  const all = createMemo(() => tabs.store.slice().reverse())

  const active = (tab: Tab) => {
    const current = route()

    if (tab.type === "draft") return current.type === "draft" && current.draftID === tab.draftID

    return current.type === "session" && current.sessionId === tab.sessionId
  }

  const label = (tab: Tab) =>
    sessionTabTitle(
      tabs.info[tabKey(tab)]?.title,
      language.t(tab.type === "draft" ? "command.session.new" : "shell.session.untitled"),
    )

  const select = (tab: Tab) => tabs.select(tab)

  const close = (tab: Tab) => {
    const index = tabs.store.findIndex((item) => tabKey(item) === tabKey(tab))

    if (index !== -1) tabs.closeTab(index)
  }

  return (
    <aside data-slot="vipercode-sidebar">
      <nav data-slot="vipercode-nav">
        <button type="button" data-slot="vipercode-new" onClick={() => command.trigger("tab.new")}>
          <Icon name="plus" />
          <span data-slot="vipercode-nav-label">{language.t("shell.rail.new")}</span>
          <Icon name="sidebar" />
        </button>
        <button
          type="button"
          data-slot="vipercode-history"
          onClick={() => command.trigger("sessions.search")}
        >
          <Icon name="magnifying-glass" />
          <span data-slot="vipercode-nav-label">{language.t("shell.rail.search")}</span>
        </button>
      </nav>

      <header data-slot="vipercode-section">
        <span>Projects</span>
        <button
          type="button"
          data-slot="vipercode-section-add"
          title="New session in a project"
          aria-label="New session in a project"
          onClick={() => command.trigger("tab.new")}
        >
          <Icon name="plus" />
        </button>
      </header>

      <header data-slot="vipercode-section">
        <span>Conversations</span>
        <button
          type="button"
          data-slot="vipercode-section-add"
          title={language.t("shell.rail.new")}
          aria-label={language.t("shell.rail.new")}
          onClick={() => command.trigger("tab.new")}
        >
          <Icon name="plus" />
        </button>
      </header>

      <div data-slot="vipercode-sessions">
        <For each={all()}>
          {(tab) => (
            <div
              data-slot="vipercode-row"
              data-active={active(tab) ? "" : undefined}
              role="button"
              tabindex="0"
              aria-current={active(tab) ? "page" : undefined}
              onClick={() => select(tab)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return
                event.preventDefault()
                select(tab)
              }}
            >
              <span data-slot="vipercode-row-title" title={label(tab)}>
                {label(tab)}
              </span>
              <button
                type="button"
                data-slot="vipercode-row-close"
                title={language.t("shell.sidebar.closeTitle")}
                aria-label={language.t("shell.sidebar.close", { title: label(tab) })}
                onClick={(event) => {
                  event.stopPropagation()
                  close(tab)
                }}
              >
                <Icon name="xmark-small" />
              </button>
            </div>
          )}
        </For>
      </div>

      <div data-slot="vipercode-sidebar-bottom">
        <button type="button" data-slot="vipercode-settings" onClick={() => openSettings()}>
          <Icon name="settings-gear" />
          <span>{language.t("shell.rail.settings")}</span>
        </button>
      </div>
    </aside>
  )
}
