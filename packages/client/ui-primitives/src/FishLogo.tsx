// Gyaani mark: a G monogram. Native 24x24; hero usage scales to 34.
// Color rides currentColor (wordmark ink).

import type { IconProps } from './icons/props.ts'

/**
 * Render the brand mark.
 * @param props.size - width in px (default 24; height matches width).
 * @param props.className - extra class for layout placement.
 * @returns the logo svg (aria-hidden; pair with the wordmark for accessibility).
 */
export function FishLogo({ size = 24, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        d="M12 2a10 10 0 1 0 7.07 17.07l-2.12-2.12A7 7 0 1 1 12 5c1.9 0 3.62.76 4.88 2L14.7 9.2H22V2h-2.15l-1.78 1.78A9.96 9.96 0 0 0 12 2Zm1.6 8.15h6.9v3.4h-6.9z"
      />
    </svg>
  )
}
