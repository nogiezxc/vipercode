import type { JSX } from "solid-js"

/**
 * The Vipercode mark.
 *
 * One angular viper on a faceted tile, drawn on a 256 grid so every size lands on whole
 * pixels. `tone="mono"` drops the tile and renders the bare snake in the current colour,
 * which is what the titlebar and the installer icon want; `tone="brand"` keeps the venom
 * gradient on its dark tile.
 *
 * The geometry is deliberately sharp: the strike pose is three straight segments joined
 * hard, so at 16px the body still reads and at 128px the coil reads as a strike. Filled
 * polygons everywhere except the body ribbon, which is one heavy stroke with hard joins
 * so it stays crisp at fractional device pixel ratios.
 */

/** The strike: tail low-left, two hard coils, head high-right. */
const VIPER_BODY =
  "M46 212 L146 188 L100 122 L188 72"

export function OwlMark(props: { size?: number; tone?: "brand" | "mono"; class?: string }) {
  const size = () => props.size ?? 24
  const mono = () => props.tone === "mono"

  if (mono()) {
    return (
      <svg
        viewBox="0 0 256 256"
        width={size()}
        height={size()}
        class={props.class}
        role="img"
        aria-label="Vipercode"
        data-slot="owl-mark"
        data-tone="mono"
      >
        <path d={VIPER_BODY} fill="none" stroke="currentColor" stroke-width="30" stroke-linejoin="round" stroke-linecap="round" />
        <path d="M168 52 L228 62 L184 98 Z" fill="currentColor" />
        <path d="M228 62 L248 48 L240 62 L252 66 Z" fill="currentColor" />
      </svg>
    )
  }

  return (
    <svg
      viewBox="0 0 256 256"
      width={size()}
      height={size()}
      class={props.class}
      role="img"
      aria-label="Vipercode"
      data-slot="owl-mark"
      data-tone={props.tone ?? "brand"}
    >
      {/* Tile: rounded square, split into two facets so the mark reads as a cut gem. */}
      <path
        d="M72 16 H184 A56 56 0 0 1 240 72 V184 A56 56 0 0 1 184 240 H72 A56 56 0 0 1 16 184 V72 A56 56 0 0 1 72 16 Z"
        fill="#0c130a"
      />
      <path d="M128 16 H72 A56 56 0 0 0 16 72 V184 A56 56 0 0 0 72 240 H128 Z" fill="#142010" opacity="0.9" />
      {/* The strike: venom gradient, one heavy ribbon with hard round joins. */}
      <path
        d={VIPER_BODY}
        fill="none"
        stroke="url(#owl-mark-fill)"
        stroke-width="30"
        stroke-linejoin="round"
        stroke-linecap="round"
      />
      {/* Head: a wedge aimed at the top-right corner, with a slit eye. */}
      <path d="M168 52 L228 62 L184 98 Z" fill="url(#owl-mark-head)" />
      <path d="M212 66 L224 68 L216 76 Z" fill="#0c130a" />
      {/* Forked tongue, two thin wedges off the snout. */}
      <path d="M228 62 L252 46 L242 63 Z" fill="#e02416" />
      <path d="M228 62 L252 74 L240 70 Z" fill="#e02416" />
      <defs>
        <linearGradient id="owl-mark-fill" x1="46" y1="212" x2="188" y2="72" gradientUnits="userSpaceOnUse">
          <stop offset="0" stop-color="#3d6b2a" />
          <stop offset="0.55" stop-color="#6fae3c" />
          <stop offset="1" stop-color="#a4e05a" />
        </linearGradient>
        <linearGradient id="owl-mark-head" x1="168" y1="52" x2="228" y2="62" gradientUnits="userSpaceOnUse">
          <stop offset="0" stop-color="#8fd44a" />
          <stop offset="1" stop-color="#c4f074" />
        </linearGradient>
      </defs>
    </svg>
  )
}

/** The eyes alone, for a working indicator that is not a spinner. */
export function OwlEyes(props: { size?: number; class?: string }) {
  const size = () => props.size ?? 16

  return (
    <svg
      viewBox="0 0 64 32"
      width={size() * 2}
      height={size()}
      class={props.class}
      aria-hidden="true"
      data-slot="owl-eyes"
    >
      <path d="M22 6 L8 18 L22 30 L22 23 L16 18 L22 13 Z" fill="currentColor" />
      <path d="M42 6 L56 18 L42 30 L42 23 L48 18 L42 13 Z" fill="currentColor" />
    </svg>
  )
}

/**
 * The send glyph: two upward chevrons, the strike repeated.
 *
 * Every chat app ships an arrow in this seat; the pair is what makes the composer
 * read as this app at a glance. Filled polygons, not strokes, so it stays crisp at 16px.
 */
export function OwlSend(props: { size?: number; class?: string }) {
  const size = () => props.size ?? 16

  return (
    <svg
      viewBox="0 0 24 24"
      width={size()}
      height={size()}
      class={props.class}
      fill="currentColor"
      aria-hidden="true"
      data-slot="owl-send"
    >
      <path d="M4.5 14 L8 10.5 L11.5 14 L11.5 11.8 L8 8.3 L4.5 11.8 Z" />
      <path d="M12.5 14 L16 10.5 L19.5 14 L19.5 11.8 L16 8.3 L12.5 11.8 Z" />
    </svg>
  )
}

/**
 * Mark plus wordmark, for the sidebar header and the About panel.
 *
 * The wordmark is set, not drawn: one weight, wide tracking, uppercase. Drawing it as
 * paths would freeze the typeface for every future size; setting it means the same string
 * can shrink to 11px in the titlebar without a second asset.
 */
export function OwlLockup(props: { size?: number; class?: string }): JSX.Element {
  const size = () => props.size ?? 22

  return (
    <span class={props.class} data-slot="owl-lockup" style={{ display: "inline-flex", "align-items": "center", gap: "8px" }}>
      <OwlMark size={size()} />
      <span
        style={{
          "font-family": "var(--owl-font-display)",
          "font-size": `${Math.round(size() * 0.66)}px`,
          "font-weight": "700",
          "letter-spacing": "0.14em",
          "text-transform": "uppercase",
          "line-height": "1",
          color: "currentColor",
        }}
      >
        Vipercode
      </span>
    </span>
  )
}
