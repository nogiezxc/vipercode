import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { createMediaQuery } from "@solid-primitives/media"
import type { SessionInfo } from "@opencode/client/promise"
import { Icon } from "@opencode/ui/icon"
import { useCommand } from "@/shell/commands/command"
import { OwlMark } from "./owl"
import { useCurrentRoute } from "@/shell/state/layout"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { mergeHomeSessionIndex } from "@/home/sessions/index"
import { listClosedTabs } from "@/shell/tabs/closed"
import { sessionIDHasOpenTab, tabKey, useTabs, type Tab } from "@/shell/tabs/tabs"
import { sessionTabTitle } from "@/shell/titlebar/tab-title"
import { useLanguage } from "@/runtime/i18n/language"
import { VipercodeEgress } from "./egress-block"
import { VipercodeTheme } from "./theme-block"
import "./vipercode.css"
import "./owl-tokens.css"

type Scope = "all" | "session" | "draft"

const SCOPES: { id: Scope; label: string }[] = [
  { id: "all", label: "shell.sidebar.filter.all" },
  { id: "session", label: "shell.sidebar.filter.sessions" },
  { id: "draft", label: "shell.sidebar.filter.drafts" },
]

/**
 * The queue.
 *
 * Every open tab is a row in a ledger: an ordinal, a state dot, the title, and the
 * close seat. Newest first, because the row the composer is about to write into is the
 * one the eye wants at the top. A scope select narrows the ledger without a second
 * surface, and the recent card reopens what was just closed.
 */
export function VipercodeSidebar() {
  const tabs = useTabs()
  const route = useCurrentRoute()
  const language = useLanguage()
  const global = useGlobal()
  const navigate = useNavigate()
  const command = useCommand()

  const [scope, setScope] = createSignal<Scope>("all")
  const narrow = createMediaQuery("(max-width: 860px)")
  const compact = createMediaQuery("(max-width: 1180px)")

  // Below 860px the inspector retires first; the queue stays, because it is the only
  // list of open work the window has.
  const all = createMemo(() => tabs.store.slice().reverse())
  const rows = createMemo(() => (scope() === "all" ? all() : all().filter((tab) => tab.type === scope())))
  const recent = createMemo(() => listClosedTabs(tabs.closed, tabs.store).slice(0, 4))

  // The ledger only knows the tabs this window opened. Sessions from earlier runs live in
  // the engine's store, so they get their own card — otherwise closing the app looks like
  // losing everything.
  const primary = createMemo(() => global.servers.list()[0])
  const [fetched, setFetched] = createSignal<SessionInfo[]>([])

  // session.list scopes to one directory, so history is gathered per project the app has
  // used — the same paging Home does — instead of only the directory this tab lives in.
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
    if (scope() === "draft") return []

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
      <div data-slot="vipercode-sidebar-head">
        <button
          type="button"
          data-slot="vipercode-brand"
          title="Vipercode"
          aria-label="Vipercode"
          onClick={() => navigate("/")}
        >
          <OwlMark size={18} tone="mono" />
          <span data-slot="vipercode-brand-word">Vipercode</span>
        </button>
      </div>

      <button
        type="button"
        data-slot="vipercode-new"
        title={language.t("shell.rail.new")}
        onClick={() => command.trigger("tab.new")}
      >
        <Icon name="plus" />
        <span>{language.t("shell.rail.new")}</span>
      </button>

      <div data-slot="vipercode-scope" role="tablist" aria-label={language.t("shell.sidebar.filter")}>
        <For each={SCOPES}>
          {(entry) => (
            <button
              type="button"
              role="tab"
              data-slot="vipercode-scope-tab"
              data-active={scope() === entry.id ? "" : undefined}
              aria-selected={scope() === entry.id}
              onClick={() => setScope(entry.id)}
            >
              {language.t(entry.label)}
            </button>
          )}
        </For>
      </div>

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

      <div data-slot="vipercode-cards">
        <Show when={compact()}>
          <VipercodeEgress />
          <VipercodeTheme />
        </Show>

        <Show when={history().length > 0}>
          <section data-slot="vipercode-recent" data-kind="history">
            <header data-slot="vipercode-block-head">
              <Icon name="reset" />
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
                  <Icon name="arrow-right" />
                </button>
              )}
            </For>
          </section>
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
