/** Browser dialog for cloud documents available to the active workspace. */

import { useEffect, useMemo, useState } from 'react'
import { Button, IconDownloadOutline16, IconFolderOpen16, IconFolderOpenOutline16, Modal } from '@gyaani/dsh-client-ui-primitives'
import type { CloudEntry, IApiClient, SessionId } from '@gyaani/dsh-client-connection/client'
import css from './CloudFilesDialog.module.css'

interface ReadyCloudFile {
  readonly source: string
  readonly destination: string
  readonly label: string
}

/**
 * Format a byte value for the compact document list.
 * @param bytes - optional provider-reported object size.
 * @returns a compact human-readable value, or undefined when absent.
 */
function formatBytes(bytes: number | undefined): string | undefined {
  if (bytes === undefined) return undefined
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`
  return `${Math.round(bytes / (1024 * 1024) * 10) / 10} MB`
}

/** Return the child label within the current browser directory. */
function entryLabel(path: string, parent: string): string {
  const relative = parent === '' ? path : path.startsWith(`${parent}/`) ? path.slice(parent.length + 1) : path
  return relative.replace(/\/+$/, '')
}

/** Return the final filename segment for a staged relative path. */
function basename(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  const slash = trimmed.lastIndexOf('/')
  return slash === -1 ? trimmed : trimmed.slice(slash + 1)
}

/** One breadcrumb location, or the collapsed marker standing in for hidden ones. */
interface Crumb {
  readonly label: string
  readonly path: string
  /** True for the single marker replacing the hidden middle locations. */
  readonly elided?: boolean
}

/** Locations kept at both ends when a deep path is collapsed: root plus the last two. */
const VISIBLE_CRUMBS = 3

/**
 * Return breadcrumb locations from root through the selected prefix. Deep paths
 * keep the root and the two nearest locations, with one marker standing in for
 * the hidden middle, so the trail stays on one row instead of wrapping.
 */
function breadcrumbs(path: string): readonly Crumb[] {
  const parts = path.replace(/\/+$/, '').split('/').filter(Boolean)
  const all: Crumb[] = [
    { label: 'Knowledge Base', path: '' },
    ...parts.map((part, index) => ({ label: part, path: parts.slice(0, index + 1).join('/') })),
  ]
  if (all.length <= VISIBLE_CRUMBS + 1) return all
  const hidden = all.slice(1, -(VISIBLE_CRUMBS - 1))
  return [
    all[0] as Crumb,
    { label: '…', path: (hidden.at(-1) as Crumb).path, elided: true },
    ...all.slice(-(VISIBLE_CRUMBS - 1)),
  ]
}

/**
 * Render and operate the cloud object browser for one active session.
 * @param props - dialog state, selected session, and shared API client.
 * @returns the cloud browsing modal.
 */
export function CloudFilesDialog({
  open, onClose, sessionId, api, onAddToMessage,
}: {
  open: boolean
  onClose: () => void
  sessionId: SessionId | undefined
  api: Pick<IApiClient, 'cloud'>
  onAddToMessage: (file: ReadyCloudFile) => boolean
}) {
  const [path, setPath] = useState('')
  const [entries, setEntries] = useState<readonly CloudEntry[]>([])
  const [continuationToken, setContinuationToken] = useState<string | undefined>()
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [error, setError] = useState<string | undefined>()
  const [downloading, setDownloading] = useState<string | undefined>()
  const [readyFiles, setReadyFiles] = useState<readonly ReadyCloudFile[]>([])
  const [addedDestinations, setAddedDestinations] = useState<readonly string[]>([])
  const crumbs = useMemo(() => breadcrumbs(path), [path])

  useEffect(() => {
    if (!open) return
    setPath('')
    setEntries([])
    setContinuationToken(undefined)
    setError(undefined)
    setReadyFiles([])
    setAddedDestinations([])
  }, [open, sessionId])

  useEffect(() => {
    if (!open || sessionId === undefined) return
    let cancelled = false
    api.cloud.staged({ sessionId }).then((response) => {
      if (cancelled) return
      const result = response.result
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      setReadyFiles((current) => {
        const staged = result.value.files.map(file => ({ ...file, label: basename(file.destination) }))
        return [...current, ...staged.filter(file => !current.some(candidate => candidate.destination === file.destination))]
      })
    }).catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { cancelled = true }
  }, [api.cloud, open, sessionId])

  useEffect(() => {
    if (!open) return
    if (sessionId === undefined) {
      setPhase('error')
      setError('Open a workspace session before browsing the Knowledge Base.')
      return
    }
    const controller = new AbortController()
    setPhase('loading')
    setError(undefined)
    api.cloud.list({ sessionId, ...(path === '' ? {} : { path }), maxResults: 100 }, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return
        const result = response.result
        if (!result.ok) {
          setPhase('error')
          setError(result.error.message)
          return
        }
        setEntries(result.value.entries)
        setContinuationToken(result.value.continuationToken)
        setPhase('ready')
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return
        setPhase('error')
        setError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => { controller.abort() }
  }, [api.cloud, open, path, sessionId])

  const loadMore = async (): Promise<void> => {
    if (sessionId === undefined || continuationToken === undefined || phase === 'loading') return
    setPhase('loading')
    setError(undefined)
    try {
      const response = await api.cloud.list({
        sessionId,
        ...(path === '' ? {} : { path }),
        maxResults: 100,
        continuationToken,
      })
      const result = response.result
      if (!result.ok) throw new Error(result.error.message)
      setEntries(current => [...current, ...result.value.entries])
      setContinuationToken(result.value.continuationToken)
      setPhase('ready')
    } catch (reason: unknown) {
      setPhase('error')
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const download = async (entry: CloudEntry): Promise<void> => {
    if (sessionId === undefined || entry.kind !== 'blob') return
    setDownloading(entry.path)
    setError(undefined)
    try {
      const response = await api.cloud.download({ sessionId, path: entry.path })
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
      setDownloading(undefined)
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
        {crumbs.map((crumb, index) => (
          <span className={css.breadcrumb} key={crumb.path}>
            {index > 0 && <span className={css.separator}>/</span>}
            <button
              type="button"
              className={css.breadcrumbButton}
              title={crumb.elided === true ? crumb.path : crumb.label}
              {...(crumb.elided === true ? { 'aria-label': `Go to ${crumb.path}` } : {})}
              disabled={crumb.path === path || phase === 'loading'}
              onClick={() => { setPath(crumb.path) }}
            >
              {crumb.label}
            </button>
          </span>
        ))}
      </nav>

      <div className={css.list} aria-live="polite">
        {phase === 'loading' && entries.length === 0 && <div className={css.status}>Loading Knowledge Base files…</div>}
        {error !== undefined && <div className={css.error} role="alert">{error}</div>}
        {phase === 'ready' && entries.length === 0 && <div className={css.empty}>No documents in this folder.</div>}
        {entries.map(entry => entry.kind === 'prefix'
          ? (
            <button
              type="button"
              className={css.entry}
              key={entry.path}
              onClick={() => { setPath(entry.path.replace(/\/+$/, '')) }}
            >
              <IconFolderOpen16 size={18} />
              <span className={css.entryName}>{entryLabel(entry.path, path)}</span>
              <span className={css.entryMeta}>Folder</span>
            </button>
          )
          : (
            <div className={css.entry} key={entry.path}>
              <IconFolderOpenOutline16 size={18} />
              <span className={css.entryName}>{entryLabel(entry.path, path)}</span>
              <span className={css.entryMeta}>{formatBytes(entry.size) ?? 'Document'}</span>
              <Button
                size="sm"
                variant="outline"
                icon={<IconDownloadOutline16 />}
                disabled={downloading !== undefined}
                onClick={() => { void download(entry) }}
              >
                {downloading === entry.path ? 'Downloading…' : 'Download'}
              </Button>
            </div>
          ))}
      </div>

      {continuationToken !== undefined && (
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
