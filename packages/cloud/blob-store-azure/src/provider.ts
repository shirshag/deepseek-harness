/**
 * Azure Blob Storage implementation of the {@link BlobStoreProvider} contract.
 * All paths are scoped to the configured prefix, credentials resolve per
 * operation, and every transport failure maps onto the shared error taxonomy.
 * @module @gyaani/dsh-blob-store-azure/provider
 */

import type {
  BlobListRequest,
  BlobListResult,
  BlobReadResult,
  BlobStoreProvider,
  BlobWriteOutcome,
  BlobWriteRequest,
} from '@gyaani/dsh-blob-store'
import { BlobStoreError } from '@gyaani/dsh-blob-store'
import {
  downloadBlob,
  listBlobsPage,
  statBlob,
  uploadBlob,
  type FetchLike,
} from './gateway.ts'
import { directoryPrefix, objectKey, rootRelative } from './paths.ts'

/** Stable registry id of this provider. */
export const AZURE_BLOB_PROVIDER_ID = 'azure-blob'

/** Credential plus endpoint resolution performed once per operation. */
export interface AzureBlobTarget {
  /** Container URL without query. */
  readonly containerUrl: string
  /** SAS credential suffix; empty means no credential resolved. */
  readonly sasToken: string
}

/** Construction options; `resolveTarget` runs per operation so refreshed credentials reach the next call. */
export interface AzureBlobProviderOptions {
  /** Resolve the container endpoint and credential; `undefined` = nothing resolvable. */
  readonly resolveTarget: () => Promise<AzureBlobTarget | undefined>
  /** The configured containment prefix (`''` = whole container). */
  readonly scopePrefix: string
  /** Transport override for tests; defaults to global `fetch`. */
  readonly fetchImpl?: FetchLike
}

/**
 * Registerable provider over one Azure Storage container. Operations fail with
 * `BLOB_CREDENTIAL_MISSING` when no credential is currently resolvable —
 * availability stays synchronous and cannot query the credential store.
 */
export class AzureBlobProvider implements BlobStoreProvider {
  readonly id = AZURE_BLOB_PROVIDER_ID

  private readonly options: AzureBlobProviderOptions
  private readonly fetchImpl: FetchLike

  constructor(options: AzureBlobProviderOptions) {
    this.options = options
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
  }

  /** Always usable: configuration was validated at load, credentials per operation. */
  available(): boolean {
    return true
  }

  /**
   * List one directory level below the configured scope.
   * @param request - directory path, page bound, and continuation token.
   * @param signal - cancellation forwarded to the transport.
   * @returns entries relative to the configured root plus a continuation token when more exist.
   */
  async list(request: BlobListRequest, signal?: AbortSignal): Promise<BlobListResult> {
    const endpoint = await this.requireEndpoint(signal)
    const prefix = directoryPrefix(this.options.scopePrefix, request.path ?? '')
    const page = await listBlobsPage(this.fetchImpl, endpoint, prefix, request.maxResults, request.continuationToken, signal)
    const entries = [
      ...page.blobs.map((blob): BlobListResult['entries'][number] => ({
        kind: 'blob',
        path: rootRelative(this.options.scopePrefix, blob.name),
        ...(blob.contentLength === undefined ? {} : { size: blob.contentLength }),
        ...(blob.etag === undefined ? {} : { etag: blob.etag }),
        ...(blob.lastModified === undefined ? {} : { lastModified: toIso8601(blob.lastModified) }),
      })),
      ...page.prefixes.map((name): BlobListResult['entries'][number] => ({
        kind: 'prefix',
        path: rootRelative(this.options.scopePrefix, name),
      })),
    ]
    return { entries, ...(page.nextMarker === undefined ? {} : { continuationToken: page.nextMarker }) }
  }

  /**
   * Read one blob's full content.
   * @param path - caller path relative to the configured root.
   * @param signal - cancellation forwarded to the transport.
   * @returns stored bytes plus the observed ETag.
   */
  async read(path: string, signal?: AbortSignal): Promise<BlobReadResult> {
    const endpoint = await this.requireEndpoint(signal)
    return downloadBlob(this.fetchImpl, endpoint, objectKey(this.options.scopePrefix, path), signal)
  }

  /**
   * Store one blob's full content. Guarded intents publish with conditional
   * headers; an unconditional write probes existence first so `operation`
   * reports the truth instead of guessing.
   * @param request - destination path, content, and optional write intent.
   * @param signal - cancellation forwarded to the transport.
   * @returns the mutation outcome with the post-write ETag.
   */
  async write(request: BlobWriteRequest, signal?: AbortSignal): Promise<BlobWriteOutcome> {
    const endpoint = await this.requireEndpoint(signal)
    const key = objectKey(this.options.scopePrefix, request.path)
    if (request.intent?.kind === 'createIfAbsent') {
      const { etag } = await uploadBlob(this.fetchImpl, endpoint, key, request.data, { ifNoneMatchStar: true }, signal)
      return { operation: 'create', etag }
    }
    if (request.intent?.kind === 'replaceIfVersion') {
      const { etag } = await uploadBlob(this.fetchImpl, endpoint, key, request.data, { ifMatch: request.intent.etag }, signal)
      return { operation: 'update', etag }
    }
    const existing = await statBlob(this.fetchImpl, endpoint, key, signal)
    const { etag } = await uploadBlob(this.fetchImpl, endpoint, key, request.data, {}, signal)
    return { operation: existing.exists ? 'update' : 'create', etag }
  }

  /** Resolve credentials or fail with `BLOB_CREDENTIAL_MISSING`; cancellation wins first. */
  private async requireEndpoint(signal?: AbortSignal): Promise<AzureBlobTarget> {
    signal?.throwIfAborted()
    const target = await this.options.resolveTarget()
    signal?.throwIfAborted()
    if (target === undefined || target.sasToken === '') {
      throw new BlobStoreError('no Azure Storage SAS credential resolved for this operation', 'BLOB_CREDENTIAL_MISSING')
    }
    return target
  }
}

/** Convert an HTTP-date string to ISO-8601; unparseable dates stay verbatim. */
function toIso8601(httpDate: string): string {
  const parsed = Date.parse(httpDate)
  return Number.isNaN(parsed) ? httpDate : new Date(parsed).toISOString()
}
