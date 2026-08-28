/** Enterprise palette aliases, asserted from their stylesheet source. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/styles/design-platform.css', import.meta.url)), 'utf8')

describe('enterprise palette', () => {
  it('uses blue for primary actions and business-state emphasis in both color schemes', () => {
    for (const property of [
      '--dsw-alias-brand-primary',
      '--dsw-alias-button-info-fill',
      '--dsw-alias-state-business-primary',
    ]) {
      expect(css.match(new RegExp(`${property}: var\\(--dsw-static-enterprise-blue-(?:400|500)\\)`, 'g')))
        .toHaveLength(2)
    }
  })

  it('defines the complete navy sidebar palette in both color schemes', () => {
    for (const property of [
      '--dsw-specific-sidebar-fill',
      '--dsw-specific-sidebar-border',
      '--dsw-specific-sidebar-control-fill',
      '--dsw-specific-sidebar-control-hover',
      '--dsw-specific-sidebar-label-primary',
      '--dsw-specific-sidebar-label-secondary',
      '--dsw-specific-sidebar-label-tertiary',
    ]) {
      expect(css.match(new RegExp(`${property}:`, 'g'))).toHaveLength(2)
    }
  })
})
