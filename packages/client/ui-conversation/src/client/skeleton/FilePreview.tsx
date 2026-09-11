/**
 * Right-column preview of one produced file, Claude-style: the details panel
 * renders the bytes the Host reads for it. The component owns only the
 * fetch-and-render lifecycle — the target path, the reader, and the host
 * opener all arrive as props from the details slot's injected face.
 *
 * Every readable file offers a download, because the browser is not
 * necessarily on the Host machine: a deployment serving this app over the
 * network can open a produced document in the pane and hand the same bytes to
 * the viewer's own download manager, while "open in app" — which acts on the
 * Host — stays behind the loopback gate the details face supplies.
 */
import { useEffect, useMemo, useState } from 'react'
import type { Translate } from '@gyaani/dsh-client-ui-slots'
import type { WorkspaceFileContents } from '@gyaani/dsh-client-runtime/client'
import { FileReadError } from '@gyaani/dsh-client-runtime/client'
import { imageSizeText } from '../image-labels.ts'
import type { ConversationKey } from '../locales.ts'
import { OfficePreview } from './OfficePreview.tsx'
import type { OfficeDocument } from './office-preview.ts'
import { officeKindFor, parseOfficeDocument } from './office-preview.ts'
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
  /**
   * Whether handing a path to the Host's native opener can reach this viewer's
   * screen at all — false whenever the browser is not the Host machine.
   */
  canOpenPath: boolean
}

/** One in-flight or settled preview read. */
type PreviewPhase =
  | { kind: 'loading' }
  | { kind: 'ok'; contents: WorkspaceFileContents }
  | { kind: 'error'; message: string }

/** A parsed Office package, or the reason it could not be parsed. */
type OfficeResult =
  | { ok: true; parsed: OfficeDocument }
  | { ok: false; reason: string }

/** Media types the pane renders as source text. */
const TEXT_MEDIA_TYPES = new Set(['application/json', 'application/xml', 'application/javascript'])

/**
 * Decode a canonical base64 payload into its bytes.
 * @param base64 - the wire's contentBase64 (no data-URL prefix).
 * @returns the decoded bytes.
 */
export function decodePreviewBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/**
 * Decode a canonical base64 payload as UTF-8 text.
 * @param base64 - the wire's contentBase64 (no data-URL prefix).
 * @returns the decoded text.
 */
export function decodePreviewText(base64: string): string {
  return new TextDecoder().decode(decodePreviewBytes(base64))
}

/**
 * Whether the pane shows a file's bytes as source text.
 * @param mediaType - the Host-reported media type.
 * @returns true for text/\* and the JSON/XML/JS application types.
 */
export function isTextPreview(mediaType: string): boolean {
  return mediaType.startsWith('text/') || TEXT_MEDIA_TYPES.has(mediaType)
}

/**
 * A URL the pane can embed and the download action can point at. Object URLs
 * are preferred — a data URL of a multi-megabyte PDF is refused outright by
 * some embedded viewers — with the data URL kept as the fallback for
 * environments (jsdom, older embeddings) that lack `createObjectURL`.
 * @param bytes - the file's decoded bytes.
 * @param contents - the Host read, for its media type and canonical base64.
 * @returns an embeddable URL; blob URLs must be revoked by the caller.
 */
export function previewUrl(bytes: Uint8Array<ArrayBuffer>, contents: WorkspaceFileContents): string {
  if (typeof URL.createObjectURL !== 'function') {
    return `data:${contents.mediaType};base64,${contents.contentBase64}`
  }
  return URL.createObjectURL(new Blob([bytes], { type: contents.mediaType }))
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
 * Parse the bytes as an Office package when the media type claims one.
 * @param mediaType - the Host-reported media type.
 * @param bytes - the file's decoded bytes.
 * @returns the parse outcome, or null when no Office renderer claims the type.
 */
export function officeResult(mediaType: string, bytes: Uint8Array): OfficeResult | null {
  const kind = officeKindFor(mediaType)
  if (kind === null) return null
  try {
    return { ok: true, parsed: parseOfficeDocument(kind, bytes) }
  } catch (error: unknown) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

/** The settled body: the meta row plus whichever renderer claims the bytes. */
function PreviewContents({ contents, path, openFile, canOpenPath, t }: {
  contents: WorkspaceFileContents
  path: string
  openFile: (path: string) => void
  canOpenPath: boolean
  t: Translate<ConversationKey>
}) {
  const bytes = useMemo(() => decodePreviewBytes(contents.contentBase64), [contents])
  const url = useMemo(() => previewUrl(bytes, contents), [bytes, contents])
  const office = useMemo(() => officeResult(contents.mediaType, bytes), [contents, bytes])

  // The blob URL outlives the render that made it and must be released when
  // the panel moves on; the data-URL fallback owns no resource to release.
  useEffect(() => () => {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url)
  }, [url])

  return (
    <div className={css.root}>
      <div className={css.meta}>
        <span className={css.size}>{imageSizeText(contents.byteLength)}</span>
        <span className={css.actions}>
          <a className={css.action} href={url} download={contents.name}>
            {t('file.previewDownload')}
          </a>
          {canOpenPath && (
            <button type="button" className={css.action} onClick={() => { openFile(path) }}>
              {t('file.previewOpen')}
            </button>
          )}
        </span>
      </div>
      {contents.mediaType.startsWith('image/')
        ? <img className={css.image} src={url} alt={t('file.previewAlt')} />
        : contents.mediaType === 'application/pdf'
          ? <iframe className={css.pdf} src={url} title={t('file.previewAlt')} />
          : office !== null
            ? office.ok
              ? <OfficePreview parsed={office.parsed} t={t} />
              : <div className={css.empty}>{t('file.previewDocumentError', { reason: office.reason })}</div>
            // A generated page is a deliverable; showing its source instead of
            // the page is the wrong answer. The empty `sandbox` is load-bearing:
            // this markup was written by a model, so the frame gets no script
            // execution, no same-origin access, and no navigation of the host.
            : contents.mediaType === 'text/html'
              ? <iframe className={css.page} src={url} sandbox="" title={t('file.previewAlt')} />
              : isTextPreview(contents.mediaType)
                ? <pre className={css.text}>{decodePreviewText(contents.contentBase64)}</pre>
                : <div className={css.empty}>{t('file.previewUnsupported')}</div>}
    </div>
  )
}

/**
 * Render one file's bytes in the details column.
 * @param props - the target path, the reader, the host opener, and the locale seat.
 * @returns The preview body: a text pane, an image, a PDF frame, an Office
 * document, or a failure — each settled state offering the file as a download.
 */
export function FilePreview({ path, readFile, openFile, canOpenPath, t }: FilePreviewReader & {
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
        {canOpenPath && (
          <button type="button" className={css.action} onClick={() => { openFile(path) }}>
            {t('file.previewOpen')}
          </button>
        )}
      </div>
    )
  }
  return (
    <PreviewContents
      contents={phase.contents}
      path={path}
      openFile={openFile}
      canOpenPath={canOpenPath}
      t={t}
    />
  )
}
