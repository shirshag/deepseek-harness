// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { DocumentTitle } from '../src/DocumentTitle.tsx'

afterEach(() => {
  cleanup()
  document.title = ''
})

describe('DocumentTitle', () => {
  it('preserves the product title without a durable title and restores it on unmount', () => {
    document.title = 'Gyaani'
    const mounted = render(<DocumentTitle />)
    expect(document.title).toBe('Gyaani')

    mounted.rerender(<DocumentTitle title="First title" />)
    expect(document.title).toBe('First title — Gyaani')

    mounted.rerender(<DocumentTitle title="Revised title" />)
    expect(document.title).toBe('Revised title — Gyaani')

    mounted.rerender(<DocumentTitle />)
    expect(document.title).toBe('Gyaani')
    mounted.unmount()
    expect(document.title).toBe('Gyaani')
  })
})
