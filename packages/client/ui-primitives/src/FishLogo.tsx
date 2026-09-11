// Gyaani mascot mark. Square, native 24x24; hero usage scales to 34.
//
// A raster, not a vector: the mark is a shaded 3D render, so it cannot ride
// `currentColor` the way a flat glyph would. It is inlined as a data URI rather
// than a file so the same component works under both carriers — the web shell
// serves from an HTTP origin, Electron does not.

import type { IconProps } from './icons/props.ts'

/** Head crop at 96px, palette-quantised; covers 34px at 2x device pixel ratio. */
const MARK = 'data:image/png;base64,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'

/**
 * Render the brand mark.
 * @param props.size - width in px (default 24; height matches width).
 * @param props.className - extra class for layout placement.
 * @returns the logo image (aria-hidden; pair with the wordmark for accessibility).
 */
export function FishLogo({ size = 24, className }: IconProps) {
  return (
    <img
      src={MARK}
      width={size}
      height={size}
      className={className}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  )
}
