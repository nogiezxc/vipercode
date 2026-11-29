import { For, onMount } from "solid-js"
import { Icon } from "@opencode/ui/icon"
import { useTheme } from "@opencode/ui/theme/context"
import { useSettingsDialog } from "@/settings/command"
import { useLanguage } from "@/runtime/i18n/language"

const schemes = [
  { id: "system", label: "shell.theme.scheme.auto" },
  { id: "light", label: "theme.scheme.light" },
  { id: "dark", label: "theme.scheme.dark" },
] as const

/**
 * The theme engine in one row: the active theme's name and its three color schemes.
 *
 * One theme ships, so there is no catalogue to strip down to swatches: a single dot would be
 * a button that cannot change anything, and the accent it painted was the last colour on an
 * otherwise neutral surface. The name sits in the header instead.
 */
export function VipercodeTheme() {
  const theme = useTheme()
  const openAppearance = useSettingsDialog("appearance")
  const language = useLanguage()

  onMount(() => void theme.loadThemes())

  return (
    <section data-slot="vipercode-theme">
      <header data-slot="vipercode-block-head">
        <span data-slot="vipercode-theme-glyph" aria-hidden="true">
          <Icon name="edit" />
        </span>
        <span>{language.t("shell.theme.title")}</span>
        <span data-slot="vipercode-block-note" data-truncate="" title={theme.name(theme.themeId())}>
          {theme.name(theme.themeId())}
        </span>
        <button
          type="button"
          data-slot="vipercode-icon"
          data-push=""
          title={language.t("shell.theme.open")}
          aria-label={language.t("shell.theme.open")}
          onClick={() => openAppearance()}
        >
          <Icon name="settings-gear" />
        </button>
      </header>

      <div data-slot="vipercode-schemes" role="group" aria-label={language.t("shell.theme.scheme")}>
        <For each={schemes}>
          {(scheme) => (
            <button
              type="button"
              data-slot="vipercode-scheme"
              data-active={theme.colorScheme() === scheme.id ? "" : undefined}
              aria-pressed={theme.colorScheme() === scheme.id}
              onClick={() => theme.setColorScheme(scheme.id)}
            >
              {language.t(scheme.label)}
            </button>
          )}
        </For>
      </div>
    </section>
  )
}
