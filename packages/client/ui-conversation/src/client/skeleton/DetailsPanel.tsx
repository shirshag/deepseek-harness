// DetailsPanel: close button + the selected call's args and
// result — args as JSON, the result raw except for a terminal-card call, whose
// Output section is the command's terminal card. Reads the
// selection from the shared chat
// store (conversation writes, this panel reads — the cross-registration
// share the store seat exists for) and derives the call material from the
// session snapshot — no data of its own.

import { Fragment, useEffect, useState } from 'react'
import { CodeBlock } from '@gyaani/dsh-client-ui-primitives'
import { shallowEqual } from '@gyaani/dsh-client-runtime/client'
import type { ConversationSnapshot, RunningToolCall, ToolCallBlock, ToolResultNode } from '@gyaani/dsh-client-runtime/client'
import type { CloudStagedFile } from '@gyaani/dsh-client-connection/client'
import type { TodoItem } from '@gyaani/dsh-tool-todo/client'
import type { DetailsSlotProps } from '../contract/slots.ts'
import { findToolCall } from '../chat/tool-node-reader.ts'
import { ContextMeter } from './ContextMeter.tsx'
import { FilePreview } from './FilePreview.tsx'
import css from './DetailsPanel.module.css'

/** Full props composed by reference from the contract (automatic shares & injected share). */
export type DetailsPanelProps = DetailsSlotProps

/**
 * Selected call material: the call's display name and args plus the frozen
 * block slice it came from. `block` is a snapshot-cached reference, so the
 * wrapper stays shallow-equal across unrelated snapshot frames; the settled /
 * running split is read off it with the `'kind' in block` discrimination
 * instead of duplicated as flags.
 */
interface CallMaterial {
  name: string
  argsRaw: string | null
  block: ToolCallBlock
}

/** Material of a settled result node (native call or run_code sub-dispatch). */
function settledMaterial(node: ToolResultNode, callId: string): CallMaterial {
  return { name: node.call?.name ?? callId, argsRaw: node.call?.argsRaw ?? null, block: node }
}

/** Material of an in-flight call (native call or run_code sub-dispatch). */
function runningMaterial(call: RunningToolCall): CallMaterial {
  return { name: call.name, argsRaw: call.argsRaw, block: call }
}

function materialFor(s: ConversationSnapshot, callId: string): CallMaterial | null {
  const found = findToolCall(s, callId)
  if (found === undefined) return null
  return 'kind' in found ? settledMaterial(found, callId) : runningMaterial(found)
}

function pretty(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    // Not JSON (streaming fragment or plain text): show verbatim.
    return raw
  }
}

/** Flatten a settled result for the no-ui-tool fallback. */
function rawResultText(block: ToolCallBlock): string {
  if (!('kind' in block)) return ''
  const parts = block.content.map(item => item.type === 'text' ? item.text : JSON.stringify(item, null, 2))
  if (parts.length === 0 && block.error !== undefined) parts.push(`${block.error.name}: ${block.error.code}`)
  return parts.join('\n')
}

/** Trailing path segment for the preview title. */
function previewTitle(path: string): string {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return at === -1 ? path : path.slice(at + 1)
}

/** Return the user-facing filename without exposing the staging directory. */
function fileLabel(destination: string): string {
  const slash = destination.lastIndexOf('/')
  return slash === -1 ? destination : destination.slice(slash + 1)
}

/** Workspace file list backed by the durable cloud staging manifest. */
function WorkspaceFiles({
  listWorkspaceFiles, openFile, useWorkspaceFileInChat,
}: {
  listWorkspaceFiles: () => Promise<readonly CloudStagedFile[]>
  openFile: (path: string) => void
  useWorkspaceFileInChat: (label: string, destination: string) => boolean
}) {
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [files, setFiles] = useState<readonly CloudStagedFile[]>([])
  const [addedDestinations, setAddedDestinations] = useState<readonly string[]>([])

  useEffect(() => {
    let cancelled = false
    listWorkspaceFiles().then((next) => {
      if (cancelled) return
      setFiles([...next].sort((a, b) => a.destination.localeCompare(b.destination)))
      setPhase('ready')
    }).catch(() => {
      if (!cancelled) setPhase('error')
    })
    return () => { cancelled = true }
  }, [listWorkspaceFiles])

  if (phase === 'loading') return <div className={css.muted}>Loading files…</div>
  if (phase === 'error') return <div className={css.fileError} role="alert">Workspace files could not be loaded.</div>
  if (files.length === 0) return <div className={css.muted}>No downloaded files are available yet.</div>
  return (
    <ul className={css.fileList}>
      {files.map(file => (
        <li key={file.destination}>
          <div className={css.file} title={file.destination}>
            <span className={css.fileName}>{fileLabel(file.destination)}</span>
            <span className={css.fileActions}>
              <button
                className={css.fileAction}
                type="button"
                disabled={addedDestinations.includes(file.destination)}
                onClick={() => {
                  if (!useWorkspaceFileInChat(fileLabel(file.destination), file.destination)) return
                  setAddedDestinations(current => current.includes(file.destination)
                    ? current
                    : [...current, file.destination])
                }}
              >
                {addedDestinations.includes(file.destination) ? 'Added to message' : 'Use in chat'}
              </button>
              <button
                className={css.fileAction}
                type="button"
                onClick={() => { openFile(`.dsh-cloud/${file.destination}`) }}
              >
                Open
              </button>
            </span>
          </div>
        </li>
      ))}
    </ul>
  )
}

/** Return the compact status copy shown at the top of the workspace panel. */
function progressLabel(todos: readonly TodoItem[]): string {
  if (todos.length === 0) return 'No active checklist'
  const complete = todos.filter(todo => todo.status === 'completed').length
  return `${complete} of ${todos.length} tasks complete`
}

/** Workspace overview displayed when no tool output or file preview is selected. */
function WorkspaceOverview({
  todos, sessionCwd, openFile, listWorkspaceFiles, useWorkspaceFileInChat, useProjection, t,
}: {
  todos: readonly TodoItem[]
  sessionCwd: string | undefined
  openFile: (path: string) => void
  listWorkspaceFiles: () => Promise<readonly CloudStagedFile[]>
  useWorkspaceFileInChat: (label: string, destination: string) => boolean
  useProjection: DetailsSlotProps['useProjection']
  t: DetailsSlotProps['t']
}) {
  return (
    <div className={css.overview}>
      <section className={css.overviewSection} aria-labelledby="workspace-progress">
        <div className={css.overviewLabel} id="workspace-progress">Progress</div>
        <div className={css.progressSummary}>{progressLabel(todos)}</div>
        {todos.length > 0 && (
          <ul className={css.todoList}>
            {todos.map(todo => (
              <li className={css.todo} data-status={todo.status} key={todo.content}>
                <span className={css.todoMark} aria-hidden />
                <span>{todo.content}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className={css.overviewSection} aria-labelledby="workspace-folder">
        <div className={css.overviewLabel} id="workspace-folder">Working folder</div>
        {sessionCwd === undefined
          ? <div className={css.muted}>No workspace folder is available for this session.</div>
          : (
            <button className={css.folder} type="button" onClick={() => { openFile(sessionCwd) }}>
              <span className={css.folderPath}>{sessionCwd}</span>
              <span className={css.folderAction}>Open</span>
            </button>
          )}
      </section>
      <section className={css.overviewSection} aria-labelledby="workspace-files">
        <div className={css.overviewLabel} id="workspace-files">Files in workspace</div>
        <WorkspaceFiles
          listWorkspaceFiles={listWorkspaceFiles}
          openFile={openFile}
          useWorkspaceFileInChat={useWorkspaceFileInChat}
        />
      </section>
      <section className={css.overviewSection} aria-labelledby="workspace-context">
        <div className={css.overviewLabel} id="workspace-context">Token meter</div>
        <ContextMeter useProjection={useProjection} t={t} variant="panel" />
      </section>
    </div>
  )
}

export function DetailsPanel({
  useSession,
  useSessions,
  useProjection,
  sessionId,
  useStore,
  renderSlot,
  closeDetails,
  readFile,
  openFile,
  canOpenPath,
  listWorkspaceFiles,
  useWorkspaceFileInChat,
  t,
}: DetailsPanelProps) {
  const selection = useStore(s => s.selection)
  const previewFile = useStore(s => s.previewFile)
  // Session workspace root: an omitted or relative terminal cwd resolves
  // against it, which the pure presenter cannot see.
  const sessionCwd = useSessions(list => list.byId[sessionId]?.cwd)
  const todos = useProjection('todos') ?? []
  const callId = selection?.callId
  // materialFor builds a fresh wrapper; shallowEqual short-circuits on its
  // stable members (result node reference rides the snapshot's structural sharing).
  const material = useSession(
    s => (callId === undefined ? null : materialFor(s, callId)),
    (a, b) => shallowEqual(a, b))

  return (
    <div className={css.root}>
      <div className={css.header}>
        <div className={css.title}>
          {previewFile !== null
            ? previewTitle(previewFile)
            : selection === null ? 'Workspace' : material?.name ?? selection.toolName ?? t('details.title')}
        </div>
        <button
          type="button" className={css.close} aria-label={t('details.close')}
          onClick={() => { closeDetails() }}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <div className={css.body}>
        {previewFile !== null
          ? (
            <FilePreview
              path={previewFile}
              readFile={readFile}
              openFile={openFile}
              canOpenPath={canOpenPath}
              t={t}
            />
          )
          : selection === null || callId === undefined
            ? <WorkspaceOverview
              todos={todos}
              sessionCwd={sessionCwd}
              openFile={openFile}
              listWorkspaceFiles={listWorkspaceFiles}
              useWorkspaceFileInChat={useWorkspaceFileInChat}
              useProjection={useProjection}
              t={t}
            />
            : material === null
              ? <div className={css.empty}>{t('details.notInWindow')}</div>
              : (
                <>
                  {material.argsRaw !== null && (
                    <section className={css.section}>
                      <div className={css.sectionLabel}>{t('details.input')}</div>
                      <CodeBlock code={pretty(material.argsRaw)} lang="json" copyLabel={t('copy')} copiedLabel={t('copied')} />
                    </section>
                  )}
                  <section className={css.section}>
                    <div className={css.sectionLabel}>{t('details.output')}</div>
                    {/* Keyed by the selected call: the body owns per-call view
                        state (the terminal card's expand and copy), which React
                        would otherwise carry into the next selection because the
                        panel does not unmount between calls. */}
                    <Fragment key={callId}>
                      {renderSlot('conversation.details.tool', { block: material.block, cwd: sessionCwd }, {
                        fallback: 'kind' in material.block
                          ? (
                            <pre className={css.code} data-error={material.block.isError || undefined}>
                              {rawResultText(material.block)}
                            </pre>
                          )
                          : <div className={css.empty}>{t('details.running')}</div>,
                      })}
                    </Fragment>
                  </section>
                </>
              )}
      </div>
    </div>
  )
}
