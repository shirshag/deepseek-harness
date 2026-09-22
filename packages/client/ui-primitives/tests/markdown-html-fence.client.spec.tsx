// @vitest-environment jsdom
// The fence route: which ```html fences become live artifacts and which stay
// source. Three things decide it — the owner's policy flag, whether the
// message has settled, and the fence language. The frame's own isolation is
// pinned in html-artifact.spec.tsx.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

// This file is about which fences become artifacts, never about token
// colors. Left real, the `html` fences below would pull the lazy `html`
// grammar into the shiki singleton, which outlives this file — and
// code-block.spec asserts that each lazy grammar is absent on first touch.
// Stubbing keeps that assertion honest instead of making it order-dependent.
vi.mock('../src/markdown/highlight.ts', () => ({
  highlightToHtml: () => undefined,
  grammarLoadCount: () => 0,
  subscribeGrammarLoaded: () => () => {},
}))

import { MarkdownText } from '../src/markdown/MarkdownText.tsx'

afterEach(cleanup)

const FENCE = '```html\n<p id="artifact">hi</p>\n```'

/** Render one markdown source and report whether it produced an artifact frame. */
function framed(node: React.ReactElement): boolean {
  render(node)
  return document.querySelector('iframe') !== null
}

describe('an html fence with artifacts enabled', () => {
  it('renders as a live document once the message has settled', () => {
    expect(framed(<MarkdownText text={FENCE} htmlArtifacts />)).toBe(true)
  })

  it('renders an svg fence the same way', () => {
    expect(framed(<MarkdownText text={'```svg\n<svg></svg>\n```'} htmlArtifacts />)).toBe(true)
  })

  // Load-bearing: a fence is still growing mid-stream, so framing it would
  // execute half a script and re-execute it on every chunk. The settled pass
  // is the only one whose source is final. This mirrors the gate the `math`
  // arm already uses.
  it('stays source while the message is still streaming', () => {
    expect(framed(<MarkdownText text={FENCE} htmlArtifacts streaming />)).toBe(false)
  })

  it('leaves other languages alone', () => {
    expect(framed(<MarkdownText text={'```ts\nconst x = 1\n```'} htmlArtifacts />)).toBe(false)
  })
})

describe('the kill switch', () => {
  // The flag is deployment policy. Off, nothing model-authored executes, and
  // the fence is an ordinary highlighted code block.
  it('renders the fence as source when artifacts are off', () => {
    expect(framed(<MarkdownText text={FENCE} htmlArtifacts={false} />)).toBe(false)
  })

  // ui-primitives is a pure atom several surfaces consume; executing
  // model-authored script is not a default any of them should inherit
  // silently. The owner has to ask.
  it('defaults to off when the owner says nothing', () => {
    expect(framed(<MarkdownText text={FENCE} />)).toBe(false)
  })

  it('still renders the fence content as text when off', () => {
    const view = render(<MarkdownText text={FENCE} />)
    expect(view.container.textContent).toContain('<p id="artifact">hi</p>')
  })
})
