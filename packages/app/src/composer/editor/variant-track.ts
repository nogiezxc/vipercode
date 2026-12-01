import { createSignal, type JSX } from "solid-js"

// The track is a range input that looks like a switch: press anywhere and the knob jumps to
// that level, then drag and it follows the finger. Ratios are measured against the inset the
// CSS gives the fill, so the knob lands under the pointer at both ends.

export const VARIANT_TRACK_INSET = 10

function indexAt(event: PointerEvent & { currentTarget: HTMLElement }, count: number, inset: number) {
  const rect = event.currentTarget.getBoundingClientRect()
  const usable = Math.max(1, rect.width - inset * 2)
  const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left - inset) / usable))
  return Math.round(ratio * Math.max(0, count - 1))
}

export function createVariantDrag(props: {
  count: () => number
  inset?: number
  onPreview: (index: number) => void
  onCommit: (index: number) => void
}): Pick<JSX.HTMLAttributes<HTMLDivElement>, "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel"> {
  const [dragging, setDragging] = createSignal(false)
  let index = 0

  const apply = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    index = indexAt(event, props.count(), props.inset ?? VARIANT_TRACK_INSET)
    props.onPreview(index)
  }

  return {
    onPointerDown: (event) => {
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      setDragging(true)
      apply(event)
    },
    onPointerMove: (event) => {
      if (dragging()) apply(event)
    },
    onPointerUp: () => {
      if (!dragging()) return
      setDragging(false)
      props.onCommit(index)
    },
    onPointerCancel: () => setDragging(false),
  }
}
