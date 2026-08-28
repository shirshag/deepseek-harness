/**
 * Blob-service REST transport for the filesystem backend: one generic
 * `call()` returning parsed bodies plus status handling, over an injected
 * fetch. Failure statuses become typed {@link FsError}s here so provider code
 * only branches on outcomes.
 * @module @gyaani/dsh-fs-azure-blob/transport
 */

import { FsError } from '@gyaani/dsh-fs'
import type { FsErrorCode } from '@gyaani/dsh-fs'

/** Version header every request carries. */
export const BLOB_API_VERSION = '2023-11-03'

/** Minimal fetch surface; tests substitute fakes. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/** Endpoint pieces: container base URL plus credential query suffix. */
export interface BlobTarget {
  /** Container URL without query or trailing slash. */
  readonly containerUrl: string
  /** Credential suffix, always non-empty at call time. */
  readonly sasToken: string
}

/** Non-success status → seam error code. */
const STATUS_CODES: Readonly<Record<number, FsErrorCode>> = {
  404: 'FS_NOT_FOUND',
  403: 'FS_PERMISSION_DENIED',
  412: 'FS_STALE_VERSION',
}

/**
 * Execute one blob-service request.
 * @param fetchImpl - the transport.
 * @param target - container endpoint plus credential suffix.
 * @param method - HTTP verb.
 * @param urlPath - percent-encoded object path appended to the container URL (`''` = container itself).
 * @param extraQuery - additional query parameters without a leading `?`.
 * @param init - request-body/call settings supplied by the caller.
 * @returns the raw response on any status; body consumption stays with the caller.
 */
export async function call(
  fetchImpl: FetchLike,
  target: BlobTarget,
  method: 'GET' | 'HEAD' | 'PUT',
  urlPath: string,
  extraQuery: string,
  init: { body?: Uint8Array; conditions?: Conditions; signal?: AbortSignal | undefined },
): Promise<Response> {
  init.signal?.throwIfAborted()
  const headers: Record<string, string> = { 'x-ms-version': BLOB_API_VERSION }
  if (method === 'PUT') {
    headers['x-ms-blob-type'] = 'BlockBlob'
    headers['Content-Type'] = 'application/octet-stream'
    if (init.conditions?.ifMatch !== undefined) headers['If-Match'] = init.conditions.ifMatch
    if (init.conditions?.ifNoneMatchStar === true) headers['If-None-Match'] = '*'
  }
  const sasBare = target.sasToken.startsWith('?') ? target.sasToken.slice(1) : target.sasToken
  const locator = urlPath === ''
    ? target.containerUrl + '?' + extraQuery + '&' + sasBare
    : target.containerUrl + '/' + urlPath + '?' + sasBare
  try {
    return await fetchImpl(locator, {
      method,
      headers,
      ...(init.body !== undefined ? { body: init.body as unknown as BodyInit } : {}),
      ...(init.signal !== undefined ? { signal: init.signal } : {}),
    })
  } catch (error) {
    init.signal?.throwIfAborted()
    throw new FsError(`Azure Blob request failed (${method}).`, 'FS_IO_ERROR', { cause: error })
  }
}

/**
 * Require a successful response or translate the failure into the seam taxonomy.
 * @param response - the raw response.
 * @param displayPath - caller-facing name for error messages.
 * @param conflictCode - the code a 412 precondition failure reports, when the
 *   operation distinguishes conflict flavors (`writeText` maps create-guard vs
 *   replace-guard differently).
 */
export function requireOk(response: Response, displayPath: string, conflictCode?: FsErrorCode): void {
  if (response.ok) return
  const code = response.status === 412 && conflictCode !== undefined ? conflictCode : STATUS_CODES[response.status] ?? 'FS_IO_ERROR'
  throw new FsError(`"${displayPath}": Azure Blob service responded ${response.status}.`, code)
}

/**
 * Require one response header, treating its absence as an I/O defect.
 * @param response - the raw response.
 * @param name - header to read.
 * @param displayPath - caller-facing name for error messages.
 * @returns the header value.
 */
export function requiredHeader(response: Response, name: string, displayPath: string): string {
  const value = response.headers.get(name)
  if (value === null || value === '') throw new FsError(`"${displayPath}": ${name} missing from service response`, 'FS_IO_ERROR')
  return value
}

/** Attach freshness preconditions to a write. */
export interface Conditions {
  /** Publish only when the stored ETag equals this value. */
  readonly ifMatch?: string
  /** Publish only when no object exists yet. */
  readonly ifNoneMatchStar?: boolean
}
