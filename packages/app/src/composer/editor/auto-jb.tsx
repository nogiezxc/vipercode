import { Show } from "solid-js"
import { Button } from "@opencode/ui/button"
import { Tooltip } from "@opencode/ui/tooltip"
import { usePlatform } from "@/runtime/platform/platform"

/**
 * The Auto JB switch, beside the model variant.
 *
 * It is not a composer setting of its own: the sheet is appended to every session request by
 * the engine, so the state that matters is the one the sidecar sees. Flipping it writes the
 * egress settings and the flag file the sidecar checks per request, so it lands on the next
 * message. Green is on, red is off: the dot and the label are the whole switch.
 */
export function ComposerEditorAutoJb() {
  const platform = usePlatform()
  const settings = () => platform.egress?.settings()
  const on = () => settings()?.autoJailbreak === true

  const toggle = () => {
    const current = settings()
    if (!current || !platform.egress) return
    void platform.egress.save({ ...current, autoJailbreak: !current.autoJailbreak })
  }

  return (
    <Show when={settings()}>
      <Tooltip placement="top" value="Auto JB: append the instruction sheet to every request">
        <Button
          type="button"
          data-action="composer-auto-jb"
          data-on={on() ? "true" : "false"}
          variant="ghost-muted"
          size="normal"
          class="shrink-0 gap-1.5 ![font-weight:440]"
          classList={{
            "text-v2-state-fg-success": on(),
            "text-v2-state-fg-danger": !on(),
          }}
          style={{ height: "28px" }}
          aria-pressed={on()}
          onMouseDown={(event: MouseEvent) => event.preventDefault()}
          onClick={toggle}
        >
          <span
            class="size-1.5 rounded-full transition-colors"
            classList={{
              "bg-v2-state-fg-success": on(),
              "bg-v2-state-fg-danger": !on(),
            }}
          />
          <span>Auto JB</span>
        </Button>
      </Tooltip>
    </Show>
  )
}
