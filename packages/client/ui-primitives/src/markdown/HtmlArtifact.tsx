// HtmlArtifact: a model-authored HTML fence rendered as a live document
// instead of as source. The frame is the security boundary; everything else
// here is chrome around it.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { CodeBlock } from './CodeBlock.tsx'
import { ARTIFACT_MESSAGE, assembleArtifact } from './assemble-artifact.ts'
import css from './HtmlArtifact.module.css'

/**
 * The frame's permissions, and the single most consequential string in this
 * package.
 *
 * `allow-scripts` alone. `allow-same-origin` is absent deliberately and must
 * stay absent: the two together are the documented sandbox escape, and here
 * they would specifically hand model-authored code the Workbench tokens in
 * `localStorage`, the whole `/api` surface (`credentials.*`, `settings.*`,
 * `host.readFile`, every transcript through `session.history`), and — on
 * desktop — `parent.gyaaniDesktop`. Without it the document has an opaque
 * origin and reaches none of that; measured under Electron 44, where
 * `parent.document` and `localStorage` both throw `SecurityError`.
 *
 * Also absent, each closing an egress path: `allow-top-navigation`,
 * `allow-popups`, `allow-forms`, `allow-modals`, `allow-downloads`.
 */
export const ARTIFACT_SANDBOX = 'allow-scripts'

/** Height before the document reports its own, and the floor afterwards. */
const MIN_HEIGHT = 120
/**
 * Ceiling on a self-reported height. The number arrives from inside the
 * frame, so it is model-influenced input: an artifact that claims to be
 * 400000px tall would otherwise push the rest of the conversation off the
 * page. Past this, the artifact scrolls internally.
 */
const MAX_HEIGHT = 900

/** Localized chrome copy; this package is cordis-free, so text arrives by prop. */
export interface HtmlArtifactLabels {
  /** Banner label naming what the block is. */
  readonly artifactLabel?: string | undefined
  /** Switches to the rendered document. */
  readonly previewLabel?: string | undefined
  /** Switches to the source. */
  readonly sourceLabel?: string | undefined
}

export interface HtmlArtifactProps {
  /** The fence body, exactly as the model wrote it. */
  code: string
  /** Fence info string, shown in the banner and used by the source view. */
  lang?: string | undefined
  /** Chrome copy. */
  labels?: HtmlArtifactLabels | undefined
  /** Copy-button labels, forwarded to the source view. */
  copyLabel?: string | undefined
  /** Copy-button confirmation label, forwarded to the source view. */
  copiedLabel?: string | undefined
}

/**
 * Render model-authored HTML as a live, sandboxed document with a source
 * toggle.
 *
 * The caller decides whether an artifact may render at all; by the time this
 * mounts, that decision is made and the message has settled. Nothing here
 * renders mid-stream — a partially written document would execute half a
 * script (see `renderCode` in `render.tsx`).
 * @param props - The fence body and its localized chrome.
 * @returns The artifact card.
 */
export function HtmlArtifact({ code, lang, labels, copyLabel, copiedLabel }: HtmlArtifactProps) {
  const [showSource, setShowSource] = useState(false)
  const [height, setHeight] = useState(MIN_HEIGHT)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const doc = useMemo(() => assembleArtifact(code), [code])

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      // Identity, not origin. A sandboxed frame posts from the opaque origin
      // `"null"`, which every other sandboxed frame on the page also does, so
      // comparing origins would authenticate nothing. The frame's own
      // `contentWindow` is the only thing that names it uniquely.
      if (frameRef.current === null || event.source !== frameRef.current.contentWindow) return
      const data: unknown = event.data
      if (typeof data !== 'object' || data === null) return
      const message = data as { type?: unknown; height?: unknown }
      if (message.type !== ARTIFACT_MESSAGE || typeof message.height !== 'number') return
      if (!Number.isFinite(message.height)) return
      setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(message.height))))
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [])

  const onToggle = useCallback(() => { setShowSource(current => !current) }, [])

  return (
    <div className={clsx(css.artifact, 'md-html-artifact')}>
      <div className={css.bannerWrap}>
        <div className={css.banner}>
          <div className={css.label}>{labels?.artifactLabel ?? lang ?? 'html'}</div>
          <div className={css.action}>
            <button type="button" className={css.toggle} onClick={onToggle}>
              {showSource ? labels?.previewLabel ?? 'Preview' : labels?.sourceLabel ?? 'Code'}
            </button>
          </div>
        </div>
      </div>
      {showSource
        ? <CodeBlock code={code} lang={lang} copyLabel={copyLabel} copiedLabel={copiedLabel} />
        : (
          <iframe
            ref={frameRef}
            className={css.frame}
            style={{ height: `${String(height)}px` }}
            sandbox={ARTIFACT_SANDBOX}
            srcDoc={doc}
            title={labels?.artifactLabel ?? 'html'}
          />
        )}
    </div>
  )
}
