/**
 * Right-column preview of one produced file, Claude-style: the details panel
 * renders the bytes the Host reads for it. The component owns only the
 * fetch-and-render lifecycle — the target path, the reader, and the host
 * opener all arrive as props from the details slot's injected face.
 */
import { useEffect, useState } from 'react'
import type { Translate } from '@gyaani/dsh-client-ui-slots'
import type { WorkspaceFileContents } from '@gyaani/dsh-client-runtime/client'
import { FileReadError } from '@gyaani/dsh-client-runtime/client'
import { imageSizeText } from '../image-labels.ts'
import type { ConversationKey } from '../locales.ts'
import css from './FilePreview.module.css'

/** Reader bound by the details slot's inject face. */
export interface FilePreviewReader {
  /**
   * @param path - absolute host-resolvable path.
   * @param signal - aborts the wire request when the panel supersedes it.
   * @returns the file's contents and media type.
   */
  readFile: (path: string, signal?: AbortSignal) => Promise<WorkspaceFileContents>
  /** Open the previewed path with the host OS default application. */
  openFile: (path: string) => void
}

/** One in-flight or settled preview read. */
type PreviewPhase =
  | { kind: 'loading' }
  | { kind: 'ok'; contents: WorkspaceFileContents }
  | { kind: 'error'; message: string }

/**
 * Decode a canonical base64 payload as UTF-8 text.
 * @param base64 - the wire's contentBase64 (no data-URL prefix).
 * @returns the decoded text.
 */
export function decodePreviewText(base64: string): string {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return new TextDecoder().decode(bytes)
}

/**
 * Localize one structured file-read failure from its Host business code.
 * @param t - the conversation-namespace translate.
 * @param error - the structured read failure.
 * @returns the panel's message.
 */
export function previewErrorMessage(t: Translate<ConversationKey>, error: unknown): string {
  if (error instanceof FileReadError) {
    switch (error.rpcError.code) {
      case 'file-not-found': return t('file.previewNotFound')
      case 'file-not-regular': return t('file.previewNotRegular')
      case 'file-too-large': return t('file.previewTooLarge')
      default: break
    }
  }
  return t('file.previewError', { reason: error instanceof Error ? error.message : String(error) })
}

/**
 * Render one file's bytes in the details column.
 * @param props - the target path, the reader, the host opener, and the locale seat.
 * @returns The preview body: a text pane, an image, a PDF frame, or a failure.
 */
export function FilePreview({ path, readFile, openFile, t }: FilePreviewReader & {
  path: string
  t: Translate<ConversationKey>
}) {
  const [phase, setPhase] = useState<PreviewPhase>({ kind: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    setPhase({ kind: 'loading' })
    readFile(path, controller.signal)
      .then((contents) => {
        if (!controller.signal.aborted) setPhase({ kind: 'ok', contents })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setPhase({ kind: 'error', message: previewErrorMessage(t, error) })
      })
    return () => { controller.abort() }
  }, [path, readFile, t])

  if (phase.kind === 'loading') {
    return <div className={css.empty}>{t('file.previewLoading')}</div>
  }
  if (phase.kind === 'error') {
    return (
      <div className={css.error}>
        <div className={css.errorMessage}>{phase.message}</div>
        <button type="button" className={css.openApp} onClick={() => { openFile(path) }}>
          {t('file.previewOpen')}
        </button>
      </div>
    )
  }
  const contents = phase.contents
  const dataUrl = `data:${contents.mediaType};base64,${contents.contentBase64}`
  return (
    <div className={css.root}>
      <div className={css.meta}>
        <span className={css.size}>{imageSizeText(contents.byteLength)}</span>
        <button type="button" className={css.openApp} onClick={() => { openFile(path) }}>
          {t('file.previewOpen')}
        </button>
      </div>
      {contents.mediaType.startsWith('image/')
        ? <img className={css.image} src={dataUrl} alt={t('file.previewAlt')} />
        : contents.mediaType === 'application/pdf'
          ? <iframe className={css.pdf} src={dataUrl} title={t('file.previewAlt')} />
          : contents.mediaType.startsWith('text/')
            || contents.mediaType === 'application/json'
            || contents.mediaType === 'application/xml'
            ? <pre className={css.text}>{decodePreviewText(contents.contentBase64)}</pre>
            : <div className={css.empty}>{t('file.previewUnsupported')}</div>}
    </div>
  )
}
