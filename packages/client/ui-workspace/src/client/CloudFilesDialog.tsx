/** Browser dialog for Knowledge Base documents available to the active workspace. */

import { useEffect, useMemo, useState } from 'react'
import { Button, IconDownloadOutline16, IconFolderOpen16, IconFolderOpenOutline16, Modal } from '@gyaani/dsh-client-ui-primitives'
import type { IApiClient, SessionId } from '@gyaani/dsh-client-connection/client'
import type {
  KnowledgeBaseId,
  KnowledgeBaseService,
  KnowledgeDocument,
  KnowledgeTenant,
} from '@gyaani/dsh-client-knowledge-base/client'
import css from './CloudFilesDialog.module.css'

interface ReadyCloudFile {
  readonly source: string
  readonly destination: string
  readonly label: string
}

/**
 * Where the browser currently is. The API exposes exactly two levels —
 * knowledge bases, then their documents — so this is a closed pair rather than
 * a path that could nest further.
 */
type Location =
  | { readonly kind: 'root' }
  | { readonly kind: 'base'; readonly id: KnowledgeBaseId; readonly name: string }

/** One row in the browser list. */
type Entry =
  | { readonly kind: 'base'; readonly id: KnowledgeBaseId; readonly label: string; readonly meta: string }
  | { readonly kind: 'document'; readonly document: KnowledgeDocument; readonly label: string; readonly meta: string }

/** Return the final filename segment for a staged relative path. */
function basename(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  const slash = trimmed.lastIndexOf('/')
  return slash === -1 ? trimmed : trimmed.slice(slash + 1)
}

/**
 * Summarize one knowledge base's ingestion progress for the meta column. The
 * API reports no storage size at either listing level, so document counts are
 * the honest thing to show in its place.
 * @param ingested - documents that finished ingestion.
 * @param total - documents registered in the knowledge base.
 * @returns the meta text.
 */
function baseMeta(ingested: number, total: number): string {
  if (total === 0) return 'Empty'
  return `${String(ingested)}/${String(total)} ready`
}

/**
 * Describe one document for the meta column: its type, plus its ingestion state
 * while that state still matters to the reader.
 * @param document - the listed document.
 * @returns the meta text.
 */
function documentMeta(document: KnowledgeDocument): string {
  const type = document.fileType === '' ? 'Document' : document.fileType.replace(/^\./, '').toUpperCase()
  return document.ingestionStatus === 'ingested' || document.ingestionStatus === ''
    ? type
    : `${type} · ${document.ingestionStatus.replace(/_/g, ' ')}`
}

/**
 * Render and operate the Knowledge Base browser for one active session.
 *
 * Listing runs in the browser, because only the browser holds the Workbench
 * session credential. Staging runs on the host, because only the host can write
 * the session workspace the agent reads from. The read-only signed URL is what
 * crosses between them: the browser resolves it and hands the host that URL
 * alone, so the credential never leaves this process.
 * @param props - dialog state, selected session, shared API client, and Knowledge Base reads.
 * @returns the Knowledge Base browsing modal.
 */
export function CloudFilesDialog({
  open, onClose, sessionId, api, knowledgeBase, onAddToMessage,
}: {
  open: boolean
  onClose: () => void
  sessionId: SessionId | undefined
  api: Pick<IApiClient, 'cloud'>
  knowledgeBase: KnowledgeBaseService
  onAddToMessage: (file: ReadyCloudFile) => boolean
}) {
  const [location, setLocation] = useState<Location>({ kind: 'root' })
  const [entries, setEntries] = useState<readonly Entry[]>([])
  const [nextPage, setNextPage] = useState<number | undefined>()
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [error, setError] = useState<string | undefined>()
  const [staging, setStaging] = useState<string | undefined>()
  const [readyFiles, setReadyFiles] = useState<readonly ReadyCloudFile[]>([])
  const [addedDestinations, setAddedDestinations] = useState<readonly string[]>([])
  const [tenant, setTenant] = useState<KnowledgeTenant | undefined>(() => knowledgeBase.tenant())
  /**
   * Whether this session can stage at all. Read from the staged-list call,
   * which answers an empty list where staging is mounted and fails where it is
   * not — so the browser learns the capability without a probe of its own.
   */
  const [stagingReadable, setStagingReadable] = useState(true)
  /** The document whose signed URL is being resolved for a browser download. */
  const [downloading, setDownloading] = useState<string | undefined>(undefined)

  const clientId = tenant?.clientId
  const orgId = tenant?.orgId
  const scope = useMemo<KnowledgeTenant | undefined>(
    () => (clientId === undefined || orgId === undefined ? undefined : { clientId, orgId }),
    [clientId, orgId],
  )

  useEffect(() => {
    setTenant(knowledgeBase.tenant())
    return knowledgeBase.subscribe(() => { setTenant(knowledgeBase.tenant()) })
  }, [knowledgeBase])

  useEffect(() => {
    if (!open) return
    setLocation({ kind: 'root' })
    setEntries([])
    setNextPage(undefined)
    setError(undefined)
    setReadyFiles([])
    setAddedDestinations([])
    setStagingReadable(true)
  }, [open, sessionId])

  useEffect(() => {
    if (!open || sessionId === undefined) return
    let cancelled = false
    // Failing to read what is already staged must not blank the browser. The
    // document list beside it is browser-side HTTP against the admin API and
    // shares nothing with this call, so a failure here means only that the
    // "available in this workspace" lane stays empty. It used to set the
    // dialog-wide error, which put a red banner over a working list — and
    // because the listing effect clears that error synchronously while this
    // one lands later, the banner won and stayed.
    const swallow = (): void => { if (!cancelled) setStagingReadable(false) }
    api.cloud.staged({ sessionId }).then((response) => {
      if (cancelled) return
      const result = response.result
      if (!result.ok) {
        swallow()
        return
      }
      setReadyFiles((current) => {
        const staged = result.value.files.map(file => ({ ...file, label: basename(file.destination) }))
        return [...current, ...staged.filter(file => !current.some(candidate => candidate.destination === file.destination))]
      })
    }).catch(swallow)
    return () => { cancelled = true }
  }, [api.cloud, open, sessionId])

  useEffect(() => {
    if (!open) return
    if (sessionId === undefined) {
      setPhase('error')
      setError('Open a workspace session before browsing the Knowledge Base.')
      return
    }
    if (scope === undefined) {
      setPhase('loading')
      setError(undefined)
      return
    }
    const controller = new AbortController()
    setPhase('loading')
    setError(undefined)
    const page = location.kind === 'root'
      ? knowledgeBase.listBases({ tenant: scope, page: 1 }, controller.signal).then(result => ({
        entries: result.items.map((base): Entry => ({
          kind: 'base', id: base.id, label: base.name, meta: baseMeta(base.ingestedDocuments, base.totalDocuments),
        })),
        nextPage: result.nextPage,
      }))
      : knowledgeBase.listDocuments({ tenant: scope, kbId: location.id, page: 1 }, controller.signal).then(result => ({
        entries: result.items.map((document): Entry => ({
          kind: 'document', document, label: document.fileName, meta: documentMeta(document),
        })),
        nextPage: result.nextPage,
      }))
    page.then((result) => {
      if (controller.signal.aborted) return
      setEntries(result.entries)
      setNextPage(result.nextPage)
      setPhase('ready')
    }).catch((reason: unknown) => {
      if (controller.signal.aborted) return
      setPhase('error')
      setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { controller.abort() }
  }, [knowledgeBase, location, open, scope, sessionId])

  const loadMore = async (): Promise<void> => {
    if (scope === undefined || nextPage === undefined || phase === 'loading') return
    setPhase('loading')
    setError(undefined)
    try {
      const result = location.kind === 'root'
        ? await knowledgeBase.listBases({ tenant: scope, page: nextPage })
          .then(page => ({
            entries: page.items.map((base): Entry => ({
              kind: 'base' as const, id: base.id, label: base.name, meta: baseMeta(base.ingestedDocuments, base.totalDocuments),
            })),
            nextPage: page.nextPage,
          }))
        : await knowledgeBase.listDocuments({ tenant: scope, kbId: location.id, page: nextPage })
          .then(page => ({
            entries: page.items.map((document): Entry => ({
              kind: 'document' as const, document, label: document.fileName, meta: documentMeta(document),
            })),
            nextPage: page.nextPage,
          }))
      setEntries(current => [...current, ...result.entries])
      setNextPage(result.nextPage)
      setPhase('ready')
    } catch (reason: unknown) {
      setPhase('error')
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  /**
   * Hand the document to the person, not to the agent.
   *
   * The signed URL is resolved in the browser and the bytes never reach the
   * host, so this works under every agent preset — including the ones that
   * mount no staging seam. That is the whole point: a reader who only wants
   * the file should not need the agent's workspace to exist.
   *
   * Opened rather than fetched, because the storage account's CORS policy is
   * not ours to rely on. In the desktop shell the main process routes an
   * https: target to the system browser through its existing window-open
   * fence, so the file lands in the usual downloads folder either way.
   * @param entry - the document to hand over.
   */
  const saveToDevice = async (entry: KnowledgeDocument): Promise<void> => {
    setDownloading(entry.id)
    try {
      const url = await knowledgeBase.signedUrl({ blobUrl: entry.blobUrl })
      window.open(url, '_blank', 'noopener,noreferrer')
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setDownloading(undefined)
    }
  }

  const download = async (document: KnowledgeDocument): Promise<void> => {
    if (sessionId === undefined) return
    setStaging(document.id)
    setError(undefined)
    try {
      const url = await knowledgeBase.signedUrl({ blobUrl: document.blobUrl })
      const response = await api.cloud.stageSignedUrl({
        sessionId,
        url,
        kbId: document.knowledgeBaseId,
        docId: document.id,
        fileName: document.fileName,
      })
      const result = response.result
      if (!result.ok) throw new Error(result.error.message)
      setReadyFiles((current) => {
        const next = [...current]
        for (const file of result.value.files) {
          if (next.some(candidate => candidate.destination === file.destination)) continue
          next.push({ ...file, label: basename(file.destination) })
        }
        return next
      })
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setStaging(undefined)
    }
  }

  const addToMessage = (file: ReadyCloudFile): void => {
    if (onAddToMessage(file)) {
      setAddedDestinations(current => current.includes(file.destination)
        ? current
        : [...current, file.destination])
      return
    }
    setError('The file could not be added to the current message.')
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Knowledge Base"
      closeLabel="Close Knowledge Base"
      description="Browse your connected storage and bring documents into this workspace."
      className={css.dialog ?? ''}
      contentClassName={css.content ?? ''}
      footer={<Button variant="outline" onClick={onClose}>Done</Button>}
    >
      <nav className={css.breadcrumbs} aria-label="Knowledge Base path">
        <span className={css.breadcrumb}>
          <button
            type="button"
            className={css.breadcrumbButton}
            title="Knowledge Base"
            disabled={location.kind === 'root' || phase === 'loading'}
            onClick={() => { setLocation({ kind: 'root' }) }}
          >
            Knowledge Base
          </button>
        </span>
        {location.kind === 'base' && (
          <span className={css.breadcrumb}>
            <span className={css.separator}>/</span>
            <button type="button" className={css.breadcrumbButton} title={location.name} disabled>
              {location.name}
            </button>
          </span>
        )}
      </nav>

      <div className={css.list} aria-live="polite">
        {phase === 'loading' && entries.length === 0 && <div className={css.status}>Loading Knowledge Base files…</div>}
        {error !== undefined && <div className={css.error} role="alert">{error}</div>}
        {phase === 'ready' && entries.length === 0 && <div className={css.empty}>No documents in this folder.</div>}
        {entries.map(entry => entry.kind === 'base'
          ? (
            <button
              type="button"
              className={css.entry}
              key={entry.id}
              onClick={() => { setLocation({ kind: 'base', id: entry.id, name: entry.label }) }}
            >
              <IconFolderOpen16 size={18} />
              <span className={css.entryName}>{entry.label}</span>
              <span className={css.entryMeta}>{entry.meta}</span>
            </button>
          )
          : (
            <div className={css.entry} key={entry.document.id}>
              <IconFolderOpenOutline16 size={18} />
              <span className={css.entryName}>{entry.label}</span>
              <span className={css.entryMeta}>{entry.meta}</span>
              <Button
                size="sm"
                variant="outline"
                icon={<IconDownloadOutline16 />}
                disabled={downloading !== undefined}
                title="Save the document to this device"
                onClick={() => { void saveToDevice(entry.document) }}
              >
                {downloading === entry.document.id ? 'Opening…' : 'Download'}
              </Button>
              {/* Staging is a different act from downloading: it puts the
                  bytes where the AGENT can read them. Offered only where the
                  session mounts the seam, so a preset without it shows the
                  download alone rather than a control that always fails. */}
              {stagingReadable && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={staging !== undefined}
                  title="Copy into this session's workspace so the agent can read it"
                  onClick={() => { void download(entry.document) }}
                >
                  {staging === entry.document.id ? 'Adding…' : 'Add to workspace'}
                </Button>
              )}
            </div>
          ))}
      </div>

      {nextPage !== undefined && (
        <Button variant="ghost" className={css.more} disabled={phase === 'loading'} onClick={() => { void loadMore() }}>
          {phase === 'loading' ? 'Loading…' : 'Load more'}
        </Button>
      )}
      {readyFiles.length > 0 && (
        <section className={css.ready} aria-label="Ready Knowledge Base files">
          <div className={css.readyHeading}>
            <span>Available in this workspace</span>
            <span>Downloaded files stay available after you close this dialog.</span>
          </div>
          <div className={css.readyList}>
            {readyFiles.map((file) => {
              const added = addedDestinations.includes(file.destination)
              return (
                <div className={css.readyFile} key={file.destination}>
                  <IconFolderOpenOutline16 size={18} />
                  <span className={css.readyName}>{file.label}</span>
                  <Button
                    size="sm"
                    variant={added ? 'outline' : 'primary'}
                    disabled={added}
                    onClick={() => { addToMessage(file) }}
                  >
                    {added ? 'Added to message' : 'Use in chat'}
                  </Button>
                </div>
              )
            })}
          </div>
        </section>
      )}
    </Modal>
  )
}
