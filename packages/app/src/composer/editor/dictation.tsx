import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { IconButton } from "@opencode/ui/icon-button"
import { Tooltip } from "@opencode/ui/tooltip"
import { usePlatform } from "@/runtime/platform/platform"
import type { ComposerEditorModel } from "./interaction"

/**
 * Press-to-talk beside Send.
 *
 * A quick press starts listening and leaves it running; another press stops it. Holding the button
 * stops when the pointer lifts. Interim hypotheses replace the text they added, so the box shows the
 * sentence forming and the final utterance stays in front of the cursor. Nothing is ever sent.
 */
export function ComposerEditorDictation(props: { controller: ComposerEditorModel }) {
  const platform = usePlatform()
  const [listening, setListening] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>(undefined)
  let interim = ""
  let startedAt = 0
  let startedHere = false
  let stopOnLift = false

  const replaceInterim = (text: string, final: boolean) => {
    if (interim) props.controller.command({ type: "draft.removeTextBefore", value: interim })
    const insert = final ? `${text.trim()} ` : text
    props.controller.command({ type: "draft.addText", value: insert })
    interim = final ? "" : text
  }

  onMount(() => {
    const speech = platform.speech

    if (!speech) return

    const stop = speech.onChange((event) => {
      if (event.error) {
        setError(event.error)
        setListening(false)

        return
      }

      if (event.listening !== undefined) setListening(event.listening)

      if (event.text) replaceInterim(event.text, event.final === true)
    })

    onCleanup(stop)
  })

  const start = () => {
    const speech = platform.speech

    if (!speech) return
    setError(undefined)
    setListening(true)
    props.controller.restoreFocus()
    void speech.start().catch((cause) => {
      setListening(false)
      setError(cause instanceof Error ? cause.message : String(cause))
    })
  }

  const stop = () => {
    const speech = platform.speech

    if (!speech) return
    setListening(false)
    void speech.stop().catch(() => undefined)
    props.controller.restoreFocus()
  }

  const down = (event: PointerEvent) => {
    event.preventDefault()

    if (listening()) {
      // A second tap ends the run without inserting anything else.
      stopOnLift = true

      return
    }

    stopOnLift = false
    startedHere = true
    startedAt = Date.now()
    start()
  }

  const up = () => {
    if (stopOnLift) {
      stopOnLift = false
      stop()

      return
    }

    // A press held like a walkie-talkie records only while held; a quick tap keeps listening.
    if (startedHere && Date.now() - startedAt > 400) stop()
    startedHere = false
  }

  const leave = () => {
    if (startedHere && Date.now() - startedAt > 400) stop()
    startedHere = false
  }

  return (
    <Show when={platform.speech}>
      <Tooltip
        placement="top"
        value={error() ?? (listening() ? "Listening - press again to stop" : "Dictate with the local engine")}
      >
        <IconButton
          data-action="composer-dictation"
          data-listening={listening() ? "true" : "false"}
          type="button"
          size="small"
          variant="ghost"
          class="size-8 rounded-full p-0 transition-colors duration-150"
          classList={{
            "text-v2-state-fg-danger": listening(),
            "bg-v2-state-bg-danger": listening(),
          }}
          aria-label={listening() ? "Stop dictation" : "Start dictation"}
          aria-pressed={listening()}
          onPointerDown={down}
          onPointerUp={up}
          onPointerLeave={leave}
          icon={<Microphone active={listening()} />}
        />
      </Tooltip>
    </Show>
  )
}

function Microphone(props: { active: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.9"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="2.5" width="6" height="11" rx="3" />
      <path d="M5.5 10.5v.5a6.5 6.5 0 0 0 13 0v-.5" />
      <path d="M12 17.5v4" />
      <path d="M8.5 21.5h7" />
      {props.active ? <circle cx="12" cy="8" r="1.5" fill="currentColor" stroke="none" /> : null}
    </svg>
  )
}