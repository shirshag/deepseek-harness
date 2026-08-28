/**
 * Vocabulary for the cloud object-storage capability seam (`ctx.blobStore`): the
 * list/read/write request and result shapes, the guarded write intent, and the
 * typed error taxonomy. Paths are container-relative blob keys with `/`
 * separators; providers own any mapping onto their backend's native naming.
 * @module @gyaani/dsh-blob-store/types
 */

import { HarnessError } from '@gyaani/dsh-llm'

/** One entry of a directory-style listing: a concrete blob or a one-level prefix below it. */
export interface BlobEntry {
  /** Whether this entry is a concrete blob or a common-prefix "directory". */
  readonly kind: 'blob' | 'prefix'
  /**
   * Full path relative to the container root. Blob entries name the object;
   * prefix entries end with `/`.
   */
  readonly path: string
  /** Byte size of the stored object; reported for blobs when the backend exposes it. */
  readonly size?: number
  /** Opaque backend version token; reported for blobs when available (Azure: the ETag). */
  readonly etag?: string
  /** Last modification time as an ISO-8601 string, when the backend reports one. */
  readonly lastModified?: string
}

/** Request one directory-style listing page. */
export interface BlobListRequest {
  /** Directory to list, relative to the container root. Omitted or empty lists the root. */
  readonly path?: string
  /** Upper bound on returned entries for this page. Omitted = provider default. */
  readonly maxResults?: number
  /** Continuation token from a previous page's {@link BlobListResult.continuationToken}. */
  readonly continuationToken?: string
}

/** One page of a directory-style listing. */
export interface BlobListResult {
  /** Entries at the requested level: concrete blobs plus one-level prefixes. */
  readonly entries: readonly BlobEntry[]
  /** Token to pass as {@link BlobListRequest.continuationToken} for the next page, when more exist. */
  readonly continuationToken?: string
}

/** Result of reading one blob's full content. */
export interface BlobReadResult {
  /** Exact stored bytes. */
  readonly data: Uint8Array
  /** Backend version token observed at read time, usable as a later replace guard. */
  readonly etag: string
}

/**
 * Guarded write intent, mirroring the filesystem seam's freshness guards.
 * `createIfAbsent` rejects an existing object; `replaceIfVersion` rejects when
 * the stored version no longer matches `etag`. Omitting the intent from a
 * write means unconditional create-or-overwrite, not a third union arm.
 */
export type BlobWriteIntent =
  | { readonly kind: 'createIfAbsent' }
  | { kind: 'replaceIfVersion'; etag: string }

/** Request to store one blob's full content. */
export interface BlobWriteRequest {
  /** Container-relative destination path. */
  readonly path: string
  /** Full content to store. */
  readonly data: Uint8Array
  /** Freshness guard; omitted = unconditional create-or-overwrite. */
  readonly intent?: BlobWriteIntent
}

/** Outcome of a full-object write. */
export interface BlobWriteOutcome {
  /** Whether the write created a new object or replaced an existing one. */
  readonly operation: 'create' | 'update'
  /** Backend version token of the object after the write. */
  readonly etag: string
}

/**
 * A cloud object-storage backend. Registered with
 * `ctx.blobStore.registerProvider`. `id` is a stable string, unique within the
 * registry. Providers enforce path validity and their own containment scope;
 * credential resolution happens per operation so refreshed credentials reach
 * the next call.
 */
export interface BlobStoreProvider {
  readonly id: string
  /** Cheap local usability check; must not make network calls. */
  available(): boolean
  /** List one directory level; honor `signal` for cancellation. */
  list(request: BlobListRequest, signal?: AbortSignal): Promise<BlobListResult>
  /** Read one blob's full content; honor `signal` for cancellation. */
  read(path: string, signal?: AbortSignal): Promise<BlobReadResult>
  /** Store one blob's full content; honor `signal` for cancellation. */
  write(request: BlobWriteRequest, signal?: AbortSignal): Promise<BlobWriteOutcome>
}

/**
 * Stable, machine-routable codes for object-storage failures, covering both
 * seam-level selection failures and provider-reported operation outcomes.
 * Carried on {@link BlobStoreError}; tool execution exposes `{ name, code }`
 * on error results so retry/UI layers branch without parsing messages.
 */
export type BlobErrorCode =
  | 'BLOB_DUPLICATE_PROVIDER'
  | 'BLOB_PROVIDER_CONFIGURED_MISSING'
  | 'BLOB_PROVIDER_CONFIGURED_UNAVAILABLE'
  | 'BLOB_PROVIDER_AMBIGUOUS'
  | 'BLOB_PROVIDER_UNAVAILABLE'
  | 'BLOB_NOT_FOUND'
  | 'BLOB_CONFLICT'
  | 'BLOB_ACCESS_DENIED'
  | 'BLOB_INVALID_PATH'
  | 'BLOB_CREDENTIAL_MISSING'
  | 'BLOB_ABORTED'
  | 'BLOB_PROVIDER_ERROR'

/**
 * Typed blob-store error. Extends {@link HarnessError} so it carries a stable
 * {@link BlobErrorCode} and chains `cause`. `dsh-blob-store` owns this
 * vocabulary so the seam and every provider raise the same codes instead of
 * inventing message strings.
 */
export class BlobStoreError extends HarnessError {
  override readonly code: BlobErrorCode

  constructor(message: string, code: BlobErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.code = code
  }
}
