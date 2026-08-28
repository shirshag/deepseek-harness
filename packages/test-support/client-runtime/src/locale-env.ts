/**
 * Browser-language pin for specs that assert localized copy. The product
 * opens in English; this helper also sets `__DSH_USE_BROWSER_LOCALE` so a
 * pinned `navigator` is honored, matching the Chinese copy those specs
 * assert.
 */
import { afterEach, beforeEach } from 'vitest'

/**
 * Pin `navigator.languages`/`navigator.language` for every test in the
 * calling file (or describe block), restoring the environment's own values
 * afterwards. Call at suite level, like the other vitest hooks.
 * @param primary - most preferred BCP 47 tag; also becomes `navigator.language`.
 * @param rest - further tags in preference order.
 */
export function usePinnedBrowserLanguages(primary: string, ...rest: string[]): void {
  beforeEach(() => {
    Object.defineProperty(navigator, 'languages', { value: [primary, ...rest], configurable: true })
    Object.defineProperty(navigator, 'language', { value: primary, configurable: true })
    Object.defineProperty(window, '__DSH_USE_BROWSER_LOCALE', { value: true, configurable: true })
  })
  afterEach(() => {
    // Deleting the own properties uncovers the environment's own accessors
    // again (Navigator declares both readonly, hence the erased receiver).
    const own = navigator as unknown as Record<string, unknown>
    delete own.languages
    delete own.language
    delete (window as unknown as Record<string, unknown>).__DSH_USE_BROWSER_LOCALE
  })
}
