import { For, Show, createMemo, createSignal } from "solid-js"
import { createMediaQuery } from "@solid-primitives/media"
import { Icon } from "@opencode/ui/icon"
import { useCommand } from "@/shell/commands/command"
import { useCurrentRoute } from "@/shell/state/layout"
import { listClosedTabs } from "@/shell/tabs/closed"
import { tabKey, useTabs, type Tab } from "@/shell/tabs/tabs"
import { sessionTabTitle } from "@/shell/titlebar/tab-title"
import { useLanguage } from "@/runtime/i18n/language"
import { VipercodeEgress } from "./egress-block"
import { VipercodeTheme } from "./theme-block"
import { OwlMark } from "./owl"
import "./vipercode.css"
import "./owl-tokens.css"

type Scope = "all" | "session" | "draft"

/**
 * The queue.
 *
 * Every open tab is a row in a ledger: an ordinal, a state dot, the title, and the
 * close seat. Newest first, because the row the composer is about to write into is the
 * one the eye wants at the top. A scope select narrows the ledger without a second
 * surface, and the recent card reopens what was just closed.
 */
export function VipercodeSidebar() {
  // The build channel, not a fixed word: a release build carries no channel badge at all.
  const channel = import.meta.env.VITE_OPENCODE_CHANNEL ?? "dev"
  const tabs = useTabs()
  const command = useCommand()
  const route = useCurrentRoute()
  const language = useLanguage()

  const [open, setOpen] = createSignal(true)
  const [scope, setScope] = createSignal<Scope>("all")
  const narrow = createMediaQuery("(max-width: 860px)")
  const compact = createMediaQuery("(max-width: 1180px)")

  // Below 860px the inspector retires first; the queue stays, because it is the only
  // list of open work the window has.
  const all = createMemo(() => tabs.store.slice().reverse())
  const rows = createMemo(() => (scope() === "all" ? all() : all().filter((tab) => tab.type === scope())))
  const recent = createMemo(() => listClosedTabs(tabs.closed, tabs.store).slice(0, 4))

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
      <header data-slot="vipercode-head">
        <span data-slot="vipercode-logo">
          <OwlMark size={20} />
        </span>
        <span data-slot="vipercode-wordmark">Vipercode</span>
        <Show when={channel !== "prod"}>
          <span data-slot="vipercode-beta">
            {language.t(channel === "beta" ? "shell.channel.beta" : "shell.channel.dev")}
          </span>
        </Show>
      </header>

      <div data-slot="vipercode-actions">
        <button type="button" data-slot="vipercode-new" onClick={() => command.trigger("tab.new")}>
          <Icon name="plus" />
          <span>{language.t("shell.sidebar.new")}</span>
        </button>
        <button type="button" data-slot="vipercode-search" onClick={() => command.trigger("sessions.search")}>
          <Icon name="magnifying-glass" />
          <span>{language.t("shell.sidebar.search")}</span>
          <kbd>{command.keybind("sessions.search")}</kbd>
        </button>
      </div>

      <div data-slot="vipercode-section-head">
        <button
          type="button"
          data-slot="vipercode-section-grow"
          data-open={open() ? "" : undefined}
          onClick={() => setOpen(!open())}
        >
          <Icon name="chevron-down" />
          <span>{language.t("shell.sidebar.queue")}</span>
        </button>
        <span data-slot="vipercode-count" title={language.t("shell.sidebar.filter")}>
          {rows().length}
        </span>
        <span data-slot="vipercode-select">
          <select
            aria-label={language.t("shell.sidebar.filter")}
            value={scope()}
            onChange={(event) => setScope(event.currentTarget.value as Scope)}
          >
            <option value="all">{language.t("shell.sidebar.filter.all")}</option>
            <option value="session">{language.t("shell.sidebar.filter.sessions")}</option>
            <option value="draft">{language.t("shell.sidebar.filter.drafts")}</option>
          </select>
          <Icon name="chevron-down" />
        </span>
      </div>

      <Show when={open()}>
        <div data-slot="vipercode-sessions">
          <For each={rows()}>
            {(tab, index) => (
              <div
                data-slot="vipercode-row"
                data-active={active(tab) ? "" : undefined}
                data-owl-talon={active(tab) ? "" : undefined}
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
                <span data-slot="vipercode-row-index" aria-hidden="true">
                  {String(index() + 1).padStart(2, "0")}
                </span>
                <span data-slot="vipercode-row-dot" data-active={active(tab) ? "" : undefined} aria-hidden="true" />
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
          <Show when={rows().length === 0}>
            <p data-slot="vipercode-empty">{language.t("shell.sidebar.empty")}</p>
          </Show>
        </div>
      </Show>

      <div data-slot="vipercode-cards">
        <Show when={compact()}>
          <VipercodeEgress />
          <VipercodeTheme />
        </Show>

        <section data-slot="vipercode-recent">
          <header data-slot="vipercode-block-head">
            <Icon name="arrow-undo-down" />
            <span>{language.t("shell.sidebar.recentTitle")}</span>
            <span data-slot="vipercode-count">{tabs.closed.length}</span>
          </header>
          <Show
            when={recent().length > 0}
            fallback={<p data-slot="vipercode-recent-empty">{language.t("shell.sidebar.recentEmpty")}</p>}
          >
            <For each={recent()}>
              {(entry) => (
                <button
                  type="button"
                  data-slot="vipercode-recent-row"
                  title={language.t("shell.sidebar.reopen")}
                  onClick={() => tabs.reopenClosedTab(entry.tab)}
                >
                  <span data-slot="vipercode-recent-title">
                    {sessionTabTitle(
                      entry.info?.title,
                      language.t("shell.session.untitled"),
                    )}
                  </span>
                  <Icon name="arrow-right" />
                </button>
              )}
            </For>
          </Show>
        </section>
      </div>

      <div data-slot="vipercode-sidebar-bottom">
        <span data-slot="vipercode-queue-foot">
          <span>{narrow() ? "" : language.plural("shell.sidebar.open", all().length)}</span>
          <span data-mono="">{language.plural("shell.sidebar.recent", tabs.closed.length)}</span>
        </span>
      </div>
    </aside>
  )
}
