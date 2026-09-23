/**
 * Cloud workspace domain contract. Browser requests are routed through the
 * active session's preset realm; no storage credential enters the browser.
 */

import type { SessionId } from '@gyaani/dsh-session/types'
import type { RpcCallContext, RpcRequest, RpcResponse } from './rpc.ts'

/** One cloud directory entry safe to render in the workspace browser. */
export interface CloudEntry {
  /** Whether the entry is a blob or a directory-style prefix. */
  readonly kind: 'blob' | 'prefix'
  /** Path relative to the configured cloud root. */
  readonly path: string
  /** Object byte size, when the provider reports it. */
  readonly size?: number
  /** Object modification instant, when the provider reports it. */
  readonly lastModified?: string
}

/** One cloud file already downloaded into the session workspace. */
export interface CloudStagedFile {
  /** Source blob path relative to the configured cloud root. */
  readonly source: string
  /** Local path relative to `.dsh-cloud` in the session workspace. */
  readonly destination: string
}

/** Cloud files methods exposed to the browser. */
export interface CloudApi {
  /**
   * List cloud files already staged in the active session workspace.
   *
   * A session whose agent preset mounts no staging seam answers with an empty
   * list rather than an error: nothing can have been staged there, which is a
   * fact about the session and not a failure of the call. That keeps this
   * read off the preset's critical path — the Knowledge Base browser and the
   * details panel's workspace-file list both call it while doing work that
   * needs no seam. `stageSignedUrl`, which writes, still refuses.
   * @param request - session whose workspace owns the staging directory.
   * @returns durable staged files, including downloads from earlier browser
   * sessions; empty when this session mounts no staging.
   */
  staged(request: RpcRequest<{ sessionId: SessionId }>, call?: RpcCallContext): Promise<RpcResponse<{ files: CloudStagedFile[] }>>

  /**
   * List one directory level for the active session's configured cloud store.
   * @param request - session, directory, page bound, and continuation token.
   * @param signal - cancellation forwarded to the provider.
   * @returns visible cloud entries and an optional next-page token.
   */
  list(request: RpcRequest<{
    sessionId: SessionId
    path?: string
    maxResults?: number
    continuationToken?: string
  }>, call?: RpcCallContext): Promise<RpcResponse<{ entries: CloudEntry[]; continuationToken?: string }>>

  /**
   * Download a cloud object into the session workspace's `.dsh-cloud` area.
   * @param request - session and cloud-relative path.
   * @param signal - cancellation forwarded to cloud operations.
   * @returns staged relative paths and transfer metadata.
   */
  download(request: RpcRequest<{ sessionId: SessionId; path: string }>, call?: RpcCallContext): Promise<RpcResponse<{
    files: { source: string; destination: string }[]
    totalBytes: number
    truncated?: boolean
  }>>

  /**
   * Stage one Knowledge Base document into the session workspace's
   * `.dsh-cloud` area from a read-only signed storage URL. The Workbench
   * credential never leaves the browser, so the browser resolves the signed URL
   * and the host fetches the bytes with that URL alone; the host validates it
   * against the configured storage-host allowlist before requesting it.
   * @param request - session, signed URL, and the document identity that fixes the staged path.
   * @param signal - cancellation forwarded to the storage request.
   * @returns the staged relative path and transfer metadata.
   */
  stageSignedUrl(request: RpcRequest<{
    sessionId: SessionId
    url: string
    kbId: string
    docId: string
    fileName: string
  }>, call?: RpcCallContext): Promise<RpcResponse<{
    files: { source: string; destination: string }[]
    totalBytes: number
  }>>
}
