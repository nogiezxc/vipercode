import { onCleanup, onMount } from "solid-js"
import "./splash.css"

const FIRST_LAUNCH_DRAW_MS = 900

/**
 * The one startup surface.
 *
 * The renderer's HTML shell paints the same wordmark before this component exists, so the
 * hand-off between the two is invisible: same mark, same corner, same running line. The old
 * owl and the outlined first-launch variant were two extra screens for the same wait.
 */
export function LoadingSplash(props: {
  drawingPaused: boolean
  onDrawStart: () => void
  onDrawEnd: () => void
}) {
  onMount(() => {
    if (!props.drawingPaused) return

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
    props.onDrawStart()

    if (motion.matches) {
      props.onDrawEnd()
      return
    }

    // The reveal is a fixed-length sequence. The timer owns the end so the splash
    // cannot strand startup on a focus or animation event that never fires.
    const timer = window.setTimeout(() => props.onDrawEnd(), FIRST_LAUNCH_DRAW_MS)
    onCleanup(() => window.clearTimeout(timer))
  })

  return (
    <div data-component="startup-splash">
      <div class="vipercode-splash-mark">
        <span class="vipercode-splash-word">VIPERCODE</span>
        <span class="vipercode-splash-line" />
      </div>
    </div>
  )
}
