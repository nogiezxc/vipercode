import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js"

export type SkillDetection = {
  readonly id: string
  readonly name: string
  readonly department: string
  readonly description: string
  readonly score: number
  readonly reasons: ReadonlyArray<string>
  readonly selected: boolean
}

/**
 * Ranks skills against the draft as it is typed.
 *
 * The ranking comes from the server's deterministic detector, never from a model,
 * so a stale or hallucinated name cannot reach the composer. Requests are debounced
 * and aborted: only the newest draft's answer is ever applied.
 */
export function createSkillDetection(input: {
  text: Accessor<string>
  directory: Accessor<string>
  request: (
    input: { text: string; directory: string },
    options: { signal: AbortSignal },
  ) => Promise<{ data: ReadonlyArray<SkillDetection> }>
  delay?: number
}) {
  const [detections, setDetections] = createSignal<ReadonlyArray<SkillDetection>>([])
  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | undefined

  const clear = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    controller?.abort()
    controller = undefined
  }

  onCleanup(clear)

  createEffect(
    on(
      [input.text, input.directory],
      ([text, directory]) => {
        clear()
        const trimmed = text.trim()
        // Short drafts are almost all stopwords; the detector would return noise.
        if (trimmed.length < 8) {
          setDetections([])
          return
        }
        timer = setTimeout(() => {
          const current = new AbortController()
          controller = current
          void input
            .request({ text: trimmed, directory }, { signal: current.signal })
            .then((result) => {
              if (!current.signal.aborted) setDetections(result.data)
            })
            .catch(() => {
              if (!current.signal.aborted) setDetections([])
            })
        }, input.delay ?? 250)
      },
      { defer: true },
    ),
  )

  return { detections }
}
