// @vitest-environment jsdom
// HtmlArtifact and the document it frames. The isolation is the feature, so
// most of this file is about what the frame is NOT allowed to be: the sandbox
// token set, the policy inside the document, and who is believed when a
// height arrives. The fence route that decides whether an artifact renders at
// all lives in markdown.spec.tsx alongside the rest of the markdown family.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

// The source toggle mounts CodeBlock with an `html` fence language, which
// would pull the lazy `html` grammar into the shiki singleton — module state
// that outlives this file, and that code-block.spec asserts is absent on
// first touch. This file is about isolation, not token colors, so the
// highlighter is stubbed rather than left to leak across files.
vi.mock('../src/markdown/highlight.ts', () => ({
  highlightToHtml: () => undefined,
  grammarLoadCount: () => 0,
  subscribeGrammarLoaded: () => () => {},
}))

import { ARTIFACT_SANDBOX, HtmlArtifact } from '../src/markdown/HtmlArtifact.tsx'
import { ARTIFACT_CSP, ARTIFACT_MESSAGE, assembleArtifact } from '../src/markdown/assemble-artifact.ts'

afterEach(cleanup)

/** The rendered frame, failing loud rather than returning null into an assertion. */
function frame(): HTMLIFrameElement {
  const found = document.querySelector('iframe')
  if (found === null) throw new Error('no artifact frame rendered')
  return found
}

describe('the sandbox token set', () => {
  // This is the single load-bearing assertion in the package. `allow-scripts`
  // together with `allow-same-origin` is the documented sandbox escape, and
  // here it would specifically hand model-authored code the Workbench tokens
  // in localStorage, the whole /api surface (credentials.*, settings.*,
  // host.readFile, every transcript via session.history) and, on desktop,
  // parent.gyaaniDesktop. Someone will one day add it to fix a rendering
  // bug. This test is what stops them.
  it('never grants allow-same-origin, which would undo the whole isolation', () => {
    expect(ARTIFACT_SANDBOX).not.toContain('allow-same-origin')
    render(<HtmlArtifact code="<p>hi</p>" />)
    expect(frame().getAttribute('sandbox')).not.toContain('allow-same-origin')
  })

  it('grants scripts and nothing else', () => {
    render(<HtmlArtifact code="<p>hi</p>" />)
    expect(frame().getAttribute('sandbox')).toBe('allow-scripts')
  })

  it.each([
    ['allow-top-navigation'],
    ['allow-popups'],
    ['allow-forms'],
    ['allow-modals'],
    ['allow-downloads'],
    ['allow-pointer-lock'],
    ['allow-presentation'],
  ])('withholds %s, closing that egress path', (token) => {
    expect(ARTIFACT_SANDBOX).not.toContain(token)
  })
})

describe('the assembled document', () => {
  it('carries the policy before any model content', () => {
    const doc = assembleArtifact('<p>model</p>')
    expect(doc).toContain(ARTIFACT_CSP)
    const policy = doc.indexOf('Content-Security-Policy')
    const model = doc.indexOf('<p>model</p>')
    expect(policy).toBeGreaterThan(-1)
    expect(model).toBeGreaterThan(-1)
    expect(policy).toBeLessThan(model)
  })

  it('forbids the network, which is the whole no-egress decision', () => {
    expect(ARTIFACT_CSP).toContain("connect-src 'none'")
    expect(ARTIFACT_CSP).toContain("default-src 'none'")
  })

  it('admits no remote image host, so there is no pixel beacon', () => {
    // `img-src` names only inline schemes; a remote URL would be a GET the
    // artifact controls, with the data in its query string.
    expect(ARTIFACT_CSP).toContain('img-src data: blob:')
    expect(ARTIFACT_CSP).not.toMatch(/img-src[^;]*https?:/u)
  })

  it('installs the storage shim before the model script can run', () => {
    // Opaque-origin localStorage throws SecurityError, and an uncaught throw
    // abandons the rest of the script — the failure this repo has already
    // measured as invisible.
    const doc = assembleArtifact('<script>localStorage.getItem("x")</script>')
    const shim = doc.indexOf('sessionStorage')
    const model = doc.indexOf('localStorage.getItem("x")')
    // Assert presence before ordering: a missing shim makes indexOf return
    // -1, which would satisfy a bare `toBeLessThan` and pass for the exact
    // reason the test exists to catch.
    expect(shim).toBeGreaterThan(-1)
    expect(model).toBeGreaterThan(-1)
    expect(shim).toBeLessThan(model)
  })

  it('keeps a model CSP outside head, where the browser ignores it', () => {
    // A model that writes a whole document has its <head> flattened into the
    // body, so its own policy never competes with ours. Several policies
    // would combine restrictively anyway — it could tighten, never loosen.
    const doc = assembleArtifact(
      '<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body>x</body></html>',
    )
    expect(doc.indexOf('default-src *')).toBeGreaterThan(doc.indexOf('</head>'))
    expect(doc).toContain(ARTIFACT_CSP)
  })

  it('places the model markup verbatim, fragment or whole document', () => {
    expect(assembleArtifact('<p>a & b</p>')).toContain('<p>a & b</p>')
  })

  // A standalone page habitually sets `min-height:100vh`, which in a
  // self-sizing frame resolves against the height we last set — so the
  // document can never measure shorter than it is, and anything below it
  // makes every pass taller than the last. The reset has to land after the
  // model's styles to win on order.
  it('frees the document from viewport sizing, after the model styles', () => {
    const doc = assembleArtifact('<style>body{min-height:100vh}</style><p>model</p>')
    const model = doc.indexOf('min-height:100vh}')
    const reset = doc.indexOf('min-height:0!important')
    expect(model).toBeGreaterThan(-1)
    expect(reset).toBeGreaterThan(-1)
    expect(reset).toBeGreaterThan(model)
  })

  it('measures from the end of the body, so the document is complete first', () => {
    const doc = assembleArtifact('<p>model</p>')
    const model = doc.indexOf('<p>model</p>')
    const reporter = doc.indexOf('ResizeObserver')
    expect(model).toBeGreaterThan(-1)
    expect(reporter).toBeGreaterThan(model)
  })

  // The storage shim keeps its place in <head>: it has to beat the model's
  // first inline script, which the reporter does not.
  it('still installs the storage shim ahead of the model, in head', () => {
    const doc = assembleArtifact('<p>model</p>')
    expect(doc.indexOf('sessionStorage')).toBeLessThan(doc.indexOf('</head>'))
  })
})

describe('the height report', () => {
  /** Post a height as if from `source`, and let the listener run. */
  function post(source: unknown, data: unknown): void {
    const event = new MessageEvent('message', { data })
    Object.defineProperty(event, 'source', { value: source })
    act(() => { window.dispatchEvent(event) })
  }

  it('believes the frame it rendered', () => {
    render(<HtmlArtifact code="<p>hi</p>" />)
    const el = frame()
    post(el.contentWindow, { type: ARTIFACT_MESSAGE, height: 400 })
    expect(el.style.height).toBe('400px')
  })

  // Origin proves nothing here: every sandboxed frame on the page posts from
  // the opaque origin "null", so a second artifact could resize this one.
  // Identity is the only thing that names a frame.
  it('ignores a height from any other window', () => {
    render(<HtmlArtifact code="<p>hi</p>" />)
    const el = frame()
    post({}, { type: ARTIFACT_MESSAGE, height: 400 })
    expect(el.style.height).toBe('120px')
  })

  it.each([
    ['an unrelated message type', { type: 'something-else', height: 400 }],
    ['a non-numeric height', { type: ARTIFACT_MESSAGE, height: '400' }],
    ['a non-finite height', { type: ARTIFACT_MESSAGE, height: Number.POSITIVE_INFINITY }],
    ['a non-object payload', 'just a string'],
    ['a null payload', null],
  ])('ignores %s', (_label, data) => {
    render(<HtmlArtifact code="<p>hi</p>" />)
    const el = frame()
    post(el.contentWindow, data)
    expect(el.style.height).toBe('120px')
  })

  // The number comes from inside the frame, so it is model-influenced input.
  // Unclamped, an artifact claiming to be 400000px tall pushes the rest of
  // the conversation off the page.
  it('clamps a height the document inflates', () => {
    render(<HtmlArtifact code="<p>hi</p>" />)
    const el = frame()
    post(el.contentWindow, { type: ARTIFACT_MESSAGE, height: 400000 })
    expect(el.style.height).toBe('900px')
  })

  it('clamps a height the document deflates to nothing', () => {
    render(<HtmlArtifact code="<p>hi</p>" />)
    const el = frame()
    post(el.contentWindow, { type: ARTIFACT_MESSAGE, height: 1 })
    expect(el.style.height).toBe('120px')
  })

  it('stops listening once unmounted', () => {
    const remove = vi.spyOn(window, 'removeEventListener')
    const view = render(<HtmlArtifact code="<p>hi</p>" />)
    view.unmount()
    expect(remove).toHaveBeenCalledWith('message', expect.any(Function))
    remove.mockRestore()
  })
})

describe('the chrome', () => {
  it('shows the source on demand and returns to the document', () => {
    render(
      <HtmlArtifact code="<p>hi</p>" lang="html" labels={{ sourceLabel: 'Code', previewLabel: 'Preview' }} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Code' }))
    expect(document.querySelector('iframe')).toBeNull()
    expect(screen.getByText(/hi/u)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    expect(document.querySelector('iframe')).not.toBeNull()
  })

  // The banner is the only chrome the document cannot paint over, because the
  // app draws it outside the frame. It is what keeps a misleading artifact
  // from passing as application UI, which is the one residual risk the
  // sandbox cannot close.
  it('keeps the banner visible while the document is shown', () => {
    render(<HtmlArtifact code="<p>hi</p>" labels={{ artifactLabel: 'HTML artifact' }} />)
    expect(screen.getByText('HTML artifact')).toBeTruthy()
    expect(document.querySelector('iframe')).not.toBeNull()
  })

  it('falls back to the fence language, then to html, when copy is absent', () => {
    const view = render(<HtmlArtifact code="<p>hi</p>" lang="svg" />)
    expect(screen.getByText('svg')).toBeTruthy()
    view.rerender(<HtmlArtifact code="<p>hi</p>" />)
    expect(screen.getByText('html')).toBeTruthy()
    // Both toggle labels have their own fallback, so both arms are walked:
    // an owner that passes no copy still gets a usable control.
    const toggle = screen.getByRole('button', { name: 'Code' })
    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: 'Preview' })).toBeTruthy()
  })
})
