/**
 * Workspace-facing cloud transfer service. It shares the model tool's
 * configured staging location, transfer caps, and manifest bookkeeping so a
 * file fetched from the browser remains safe to edit and later push.
 */

import type { BlobListRequest, BlobListResult, BlobStoreRuntime } from '@gyaani/dsh-blob-store'
import { pullPath } from './pull.ts'
import { readManifest, resolveStageRootForWorkspace, writeManifest } from './stage.ts'
import { stageSignedUrl } from './signed-url.ts'
import type { FetchLike, SignedUrlStageRequest } from './signed-url.ts'
import type { PullCaps } from './pull.ts'

/** Resolved browser-transfer configuration owned by the cloud tool consumer. */
export interface CloudWorkspaceOptions extends PullCaps {
  /** Absolute staging root override; otherwise the session workspace owns `.dsh-cloud`. */
  readonly stagingDir?: string
  /** Host patterns a browser-supplied signed storage URL may target. */
  readonly signedUrlHosts: readonly string[]
  /** Transport for signed storage requests; the global `fetch` when omitted. */
  readonly fetchImpl?: FetchLike
}

/** Values returned after staging one browser-selected cloud path. */
export interface CloudWorkspaceDownload {
  /** Files written under the shared staging root. */
  readonly files: readonly { source: string; destination: string }[]
  /** Total transferred bytes. */
  readonly totalBytes: number
  /** Present when configured pull limits stopped a directory download early. */
  readonly truncated?: true
}

/** One persisted file already staged for a session workspace. */
export interface CloudWorkspaceStagedFile {
  /** Source blob path relative to the configured cloud root. */
  readonly source: string
  /** Local path relative to the `.dsh-cloud` staging root. */
  readonly destination: string
}

/**
 * Browser-safe companion to the cloud tools. The host API resolves this from
 * an agent's preset realm, so an unconfigured session cannot access storage.
 */
export class CloudWorkspaceService {
  constructor(
    private readonly blobStore: BlobStoreRuntime,
    private readonly options: CloudWorkspaceOptions,
  ) {}

  /**
   * Read one directory-level listing through the selected cloud provider.
   * @param request - relative directory path, page bound, and continuation token.
   * @param signal - cancellation signal forwarded to the provider.
   * @returns one cloud listing page.
   */
  list(request: BlobListRequest, signal?: AbortSignal): Promise<BlobListResult> {
    return this.blobStore.list(request, signal)
  }

  /**
   * Recover the durable staged-file index for one session workspace.
   * @param cwd - active session workspace directory.
   * @returns cloud sources and local destinations recorded by completed pulls.
   */
  async staged(cwd: string | undefined): Promise<readonly CloudWorkspaceStagedFile[]> {
    const stageRoot = resolveStageRootForWorkspace(this.options.stagingDir, cwd)
    const manifest = await readManifest(stageRoot)
    return Object.entries(manifest.entries).map(([destination, entry]) => ({ source: entry.blob, destination }))
  }

  /**
   * Stage a blob (or directory) in the session's workspace and record its
   * version tokens in the shared push manifest.
   * @param cwd - active session workspace directory.
   * @param path - cloud-relative object path selected in the browser.
   * @param signal - cancellation signal forwarded to cloud operations.
   * @returns the staged files and transfer summary.
   */
  async download(cwd: string | undefined, path: string, signal?: AbortSignal): Promise<CloudWorkspaceDownload> {
    if (path.trim() === '') throw new Error('cloud download requires a non-empty path')
    const stageRoot = resolveStageRootForWorkspace(this.options.stagingDir, cwd)
    const outcome = await pullPath(this.blobStore, stageRoot, path, undefined, this.options, signal)
    if (outcome.files.length > 0) {
      const manifest = await readManifest(stageRoot)
      await writeManifest(stageRoot, {
        version: 1,
        entries: { ...manifest.entries, ...outcome.entries },
      })
    }
    return {
      files: outcome.files.map(file => ({ source: file.source, destination: file.destination })),
      totalBytes: outcome.totalBytes,
      ...(outcome.truncated === undefined ? {} : { truncated: true }),
    }
  }

  /**
   * Stage one Knowledge Base document from the read-only signed URL the browser
   * resolved, and record it in the shared manifest so it survives reopening the
   * session. The entry is marked `knowledge-base`, which `cloud_push` refuses:
   * the host holds no credential that could write the document back.
   * @param cwd - active session workspace directory.
   * @param request - document identity and its signed storage URL.
   * @param signal - cancellation signal forwarded to the storage request.
   * @returns the staged file and transfer summary.
   */
  async stageSignedUrl(
    cwd: string | undefined,
    request: SignedUrlStageRequest,
    signal?: AbortSignal,
  ): Promise<CloudWorkspaceDownload> {
    const stageRoot = resolveStageRootForWorkspace(this.options.stagingDir, cwd)
    const staged = await stageSignedUrl(stageRoot, request, {
      maxObjectBytes: this.options.maxObjectBytes,
      allowedHosts: this.options.signedUrlHosts,
      fetchImpl: this.options.fetchImpl ?? globalThis.fetch.bind(globalThis),
    }, signal)
    const manifest = await readManifest(stageRoot)
    await writeManifest(stageRoot, {
      version: 1,
      entries: {
        ...manifest.entries,
        [staged.destination]: {
          blob: staged.source,
          etag: staged.etag,
          pulledAt: new Date().toISOString(),
          origin: 'knowledge-base',
        },
      },
    })
    return {
      files: [{ source: staged.source, destination: staged.destination }],
      totalBytes: staged.totalBytes,
    }
  }
}

declare module '@gyaani/cordis' {
  interface Context {
    /** Browser transfer service supplied by the mounted cloud tool consumer. */
    cloudWorkspace: CloudWorkspaceService
  }
}
