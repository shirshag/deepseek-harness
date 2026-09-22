import { memo, useMemo } from 'react'
import type { ChatNodeViewProps, TurnTailOwnerProps } from '../contract/slots.ts'
import { AssistantMarkdown } from './AssistantMarkdown.tsx'

/** Streaming, settled, and interrupted Assistant states share one keyed renderer instance. */
export const AssistantNodeView = memo(function AssistantNodeView({
  node, useTurnData, openFile, previewFile, loadImage, fileMentions, t,
  htmlArtifacts = false,
}: ChatNodeViewProps<'assistant-step'> & {
  /** Deployment policy; see {@link bindAssistantNodeView}. */
  htmlArtifacts?: boolean
}) {
  const data = node.data
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const tail = useTurnData('turn-tail')
  const owner = useMemo<TurnTailOwnerProps | undefined>(() => {
    if (turn?.status !== 'closed' || data.finalNode === undefined) return undefined
    if (tail?.closing?.finalNode.seq !== data.finalNode.seq) return undefined
    return { turn, seq: data.finalNode.seq, openFile, previewFile }
  }, [data.finalNode, openFile, previewFile, tail, turn])
  const mentions = useMemo(
    () => owner === undefined ? undefined : fileMentions(owner),
    [fileMentions, owner],
  )
  return (
    <AssistantMarkdown
      blocks={data.blocks}
      streaming={data.status === 'running'}
      interrupted={data.status === 'interrupted'}
      loadImage={loadImage}
      mentions={mentions}
      t={t}
      htmlArtifacts={htmlArtifacts}
    />
  )
})

/**
 * Bind the deployment's artifact policy into the keyed renderer.
 *
 * The flag is deployment configuration, not per-node state, so it is closed
 * over at registration rather than threaded through the slot's owner
 * currency — which would put a composition concern into the contract every
 * chat-node renderer shares. Called once per mount, so the returned component
 * keeps one identity and React reconciles instead of remounting.
 * @param htmlArtifacts - render `html` fences as live sandboxed documents.
 * @returns The keyed `assistant-step` renderer for this composition.
 */
export function bindAssistantNodeView(
  htmlArtifacts: boolean,
): (props: ChatNodeViewProps<'assistant-step'>) => React.ReactElement {
  return function BoundAssistantNodeView(props: ChatNodeViewProps<'assistant-step'>) {
    return <AssistantNodeView {...props} htmlArtifacts={htmlArtifacts} />
  }
}
