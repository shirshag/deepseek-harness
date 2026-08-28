// Gyaani wordmark: product name in currentColor. Native 92x24.

import type { IconProps } from './icons/props.ts'

/**
 * Render the full brand wordmark.
 * @param props.size - height in px (default 24; width keeps the 92:24 ratio).
 * @param props.className - extra class for layout placement.
 * @returns the wordmark svg (aria-hidden decorative brand art).
 */
export function BrandWordmark({ size = 24, className }: IconProps) {
  return (
    <svg
      width={(size * 92) / 24}
      height={size}
      className={className}
      viewBox="0 0 92 24"
      fill="none"
      aria-hidden="true"
    >
      <text
        x="0"
        y="18"
        fill="currentColor"
        fontFamily="ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif"
        fontSize="18"
        fontWeight="650"
        letterSpacing="-0.04em"
      >
        Gyaani
      </text>
    </svg>
  )
}
