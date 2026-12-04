import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import type { SessionInfo } from "@opencode/client/promise"
import { Icon } from "@opencode/ui/icon"
import { useCommand } from "@/shell/commands/command"
import { useSettingsDialog } from "@/settings/command"
import { useCurrentRoute } from "@/shell/state/layout"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { mergeHomeSessionIndex } from "@/home/sessions/index"
import { sessionIDHasOpenTab, tabKey, useTabs, type Tab } from "@/shell/tabs/tabs"
import { sessionTabTitle } from "@/shell/titlebar/tab-title"
import { useLanguage } from "@/runtime/i18n/language"
import { VipercodeEgress } from "./egress-block"
import { VipercodeTheme } from "./theme-block"
import "./vipercode.css"
import "./owl-tokens.css"

/**
 * The left column.
 *
 * Two ways to start work, then one ledger: the tabs this window owns, newest first, and
 * the sessions the engine remembers underneath. Settings closes the column. Nothing here
 * repeats a control that already lives in the top bar.
 */
export function VipercodeSidebar() {
  const tabs = useTabs()
  const route = useCurrentRoute()
  const language = useLanguage()
  const global = useGlobal()
  const command = useCommand()
  const openSettings = useSettingsDialog()

  const all = createMemo(() => tabs.store.slice().reverse())

  // The ledger only knows the tabs this window opened. Sessions from earlier runs live in
  // the engine store, so they get their own section — otherwise closing the app looks like
  // losing everything.
  const primary = createMemo(() => global.servers.list()[0])
  const [fetched, setFetched] = createSignal<SessionInfo[]>([])

  createEffect(() => {
    const conn = primary()
    if (!conn) return
    const ctx = global.serverCtx(ServerConnection.key(conn))
    if (!ctx) return

    const directories = [...new Set(ctx.projects.list().map((project) => project.worktree))].slice(0, 12)
    if (directories.length === 0) return

    const controller = new AbortController()
    void Promise.allSettled(
      directories.map((directory) =>
        ctx.sdk.api.session.list(
          { directory, limit: 64, order: "desc" as const, parentID: null },
          { signal: controller.signal },
        ),
      ),
    ).then((results) => {
      if (controller.signal.aborted) return
      setFetched(results.flatMap((result) => (result.status === "fulfilled" ? result.value.data : [])))
    })
    onCleanup(() => controller.abort())
  })

  const history = createMemo(() => {
    const conn = primary()
    if (!conn) return []
    const key = ServerConnection.key(conn)
    const ctx = global.serverCtx(key)
    if (!ctx) return []

    return ctx.data.session
      .apply(mergeHomeSessionIndex(fetched(), ctx.data.session.list()))
      .filter((session) => !sessionIDHasOpenTab(tabs.store, key, session.id))
      .slice(0, 6)
      .map((session) => ({ key, session }))
  })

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
        <button
          type="button"
          data-slot="vipercode-new"
          onClick={() => command.trigger("tab.new")}
        >
          <Icon name="plus" />
          <span>{language.t("shell.rail.new")}</span>
        </button>
        <button
          type="button"
          data-slot="vipercode-history"
          onClick={() => command.trigger("sessions.search")}
        >
          <Icon name="magnifying-glass" />
          <span>{language.t("shell.rail.search")}</span>
        </button>
      </nav>

      <header data-slot="vipercode-section">
        <span>Conversations</span>
        <span data-slot="vipercode-count">{all().length}</span>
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
        <Show when={all().length === 0}>
          <p data-slot="vipercode-empty">{language.t("shell.sidebar.empty")}</p>
        </Show>
      </div>

      <div data-slot="vipercode-cards">
        <VipercodeEgress />
        <VipercodeTheme />

        <Show when={history().length > 0}>
          <section data-slot="vipercode-recent" data-kind="history">
            <header data-slot="vipercode-block-head">
              <span>History</span>
              <span data-slot="vipercode-count">{history().length}</span>
            </header>
            <For each={history()}>
              {(entry) => (
                <button
                  type="button"
                  data-slot="vipercode-recent-row"
                  title={sessionTabTitle(entry.session.title, language.t("shell.session.untitled"))}
                  onClick={() => tabs.select(tabs.addSessionTab({ server: entry.key, sessionId: entry.session.id }))}
                >
                  <span data-slot="vipercode-recent-title">
                    {sessionTabTitle(entry.session.title, language.t("shell.session.untitled"))}
                  </span>
                </button>
              )}
            </For>
          </section>
        </Show>
      </div>

      <div data-slot="vipercode-sidebar-bottom">
        <button
          type="button"
          data-slot="vipercode-settings"
          onClick={() => openSettings()}
        >
          <Icon name="settings-gear" />
          <span>{language.t("shell.rail.settings")}</span>
        </button>
      </div>
    </aside>
  )
}
