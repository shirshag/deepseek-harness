/**
 * CloudFilesDialog responsiveness contract, asserted against the CSS text on
 * disk: the breadcrumb trail stays on one scrollable row, the card is bounded
 * by the viewport with a scrollable content column, and rows wrap their
 * trailing action rather than crushing the name.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/CloudFilesDialog.module.css', import.meta.url)), 'utf8')

/** Declarations of one selector rule, keyed by property with whitespace collapsed. */
function declarations(selector: string): Map<string, string> | undefined {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  const found = new Map<string, string>()
  for (const [, selectorList = '', body = ''] of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectorList.split(',').map(value => value.trim()).includes(selector)) continue
    for (const part of body.split(';')) {
      const colon = part.indexOf(':')
      if (colon === -1) continue
      found.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim().replace(/\s+/g, ' '))
    }
  }
  return found.size === 0 ? undefined : found
}

describe('CloudFilesDialog.module.css responsiveness', () => {
  it('keeps the breadcrumb trail on one scrollable row', () => {
    const breadcrumbs = declarations('.breadcrumbs')
    expect(breadcrumbs?.get('flex-wrap')).toBe('nowrap')
    expect(breadcrumbs?.get('overflow-x')).toBe('auto')
    expect(declarations('.breadcrumb')?.get('flex')).toBe('none')
  })

  it('bounds the card to the viewport and scrolls the content column', () => {
    expect(declarations('.dialog')?.get('max-height')).toBe('calc(100vh - 48px)')
    const content = declarations('.content')
    expect(content?.get('overflow-y')).toBe('auto')
    expect(content?.get('min-height')).toBe('0')
  })

  it('sizes the listing against the viewport instead of a fixed height', () => {
    // Declarations merge across the media blocks, so every .list height stays viewport-relative.
    expect(css.match(/max-height: clamp\([^)]*\)/g)?.length).toBe(4)
    expect(css).toContain('max-height: clamp(160px, 42vh, 356px)')
  })

  it('scrolls the staged files inside their card', () => {
    const readyList = declarations('.readyList')
    expect(readyList?.get('overflow-y')).toBe('auto')
    expect(readyList?.get('max-height')).toBe('clamp(140px, 30vh, 260px)')
    expect(readyList?.get('min-height')).toBe('0')
    expect(declarations('.ready')?.get('flex')).toBe('none')
  })

  it('lets a row wrap its trailing action instead of crushing the name', () => {
    expect(declarations('.entry')?.get('flex-wrap')).toBe('wrap')
    expect(declarations('.readyFile')?.get('flex-wrap')).toBe('wrap')
    expect(declarations('.entryName')?.get('flex')).toBe('1 1 150px')
    expect(declarations('.readyName')?.get('flex')).toBe('1 1 150px')
  })
})
