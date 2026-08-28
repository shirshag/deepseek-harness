/**
 * REST transport for the Azure Blob service ("Shared Key"-free SAS
 * authentication) over an injected `fetch`. Every failure maps onto the shared
 * {@link BlobStoreError} taxonomy; caller cancellation wins over transport
 * errors at every await point.
 * @module @gyaani/dsh-blob-store-azure/gateway
 */

import { BlobStoreError } from '@gyaani/dsh-blob-store'
import { parseListBlobsResponse, type RawListPage } from './xml.ts'

/** Version stamp sent with every request; SAS tokens own their own api-version. */
export const AZURE_BLOB_API_VERSION = '2023-11-03'

/** Minimal fetch surface the provider runs on; tests substitute fakes. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/** Endpoint pieces every request needs: the container URL plus its credential suffix. */
export interface BlobEndpoint {
  /** Container URL without query, e.g. `https://acct.blob.core.windows.net/container`. */
  readonly containerUrl: string
  /** Credential query suffix (`''` never occurs: the provider requires a SAS). */
  readonly sasToken: string
}

/** HTTP freshness conditions mapped onto `If-Match` / `If-None-Match` headers. */
export interface BlobHttpConditions {
  /** Serve only when the stored ETag equals this value (`replaceIfVersion`). */
  readonly ifMatch?: string
  /** Serve only when no object exists (`createIfAbsent`). */
  readonly ifNoneMatchStar?: boolean
}

/**
 * Build one authenticated container-request URL.
 * @param endpoint - container URL and credential suffix.
 * @param query - extra query parameters without the leading `?`.
 * @returns the complete request URL.
 */
export function requestUrl(endpoint: BlobEndpoint, query: string): string {
  if (query === '') return `${endpoint.containerUrl}?${withoutQueryMark(endpoint.sasToken)}`
  return `${endpoint.containerUrl}?${query}&${withoutQueryMark(endpoint.sasToken)}`
}

/**
 * Build one authenticated object-request URL.
 * @param endpoint - container URL and credential suffix.
 * @param key - percent-encoded storage key used as the URL path.
 * @returns the complete request URL.
 */
export function objectRequestUrl(endpoint: BlobEndpoint, key: string): string {
  return `${endpoint.containerUrl}/${key}?${withoutQueryMark(endpoint.sasToken)}`
}

/** Strip one leading `?` from a SAS token so callers can join it uniformly. */
function withoutQueryMark(sasToken: string): string {
  return sasToken.startsWith('?') ? sasToken.slice(1) : sasToken
}

/**
 * List one page of blobs and prefixes below `prefix`.
 * @param fetchImpl - the transport.
 * @param endpoint - container URL and credential suffix.
 * @param prefix - storage prefix to list (`''` = whole container).
 * @param maxResults - optional page bound forwarded as `maxresults`.
 * @param marker - optional continuation marker forwarded as `marker`.
 * @param signal - cancellation forwarded to the transport.
 * @returns the parsed listing page.
 */
export async function listBlobsPage(
  fetchImpl: FetchLike,
  endpoint: BlobEndpoint,
  prefix: string,
  maxResults: number | undefined,
  marker: string | undefined,
  signal?: AbortSignal,
): Promise<RawListPage> {
  const params = new URLSearchParams({
    restype: 'container',
    comp: 'list',
    delimiter: '/',
    ...(prefix !== '' ? { prefix } : {}),
    ...(maxResults !== undefined ? { maxresults: String(maxResults) } : {}),
    ...(marker !== undefined ? { marker } : {}),
  })
  const response = await perform('list', signal, () => fetchImpl(requestUrl(endpoint, params.toString()), {
    method: 'GET',
    headers: azureHeaders(),
    signal: signal ?? null,
  }))
  requireStatus(response, 'list')
  return parseListBlobsResponse(await response.text())
}

/**
 * Read one blob's full content.
 * @param fetchImpl - the transport.
 * @param endpoint - container URL and credential suffix.
 * @param key - storage key of the object.
 * @param signal - cancellation forwarded to the transport.
 * @returns exact stored bytes plus the observed ETag.
 */
export async function downloadBlob(
  fetchImpl: FetchLike,
  endpoint: BlobEndpoint,
  key: string,
  signal?: AbortSignal,
): Promise<{ data: Uint8Array; etag: string }> {
  const response = await perform('read', signal, () => fetchImpl(objectRequestUrl(endpoint, objectQuery(key)), {
    method: 'GET',
    headers: azureHeaders(),
    signal: signal ?? null,
  }))
  requireStatus(response, 'read')
  return { data: new Uint8Array(await response.arrayBuffer()), etag: response.headers.get('ETag') ?? '' }
}

/**
 * Probe one blob's existence and current ETag without transferring content.
 * @param fetchImpl - the transport.
 * @param endpoint - container URL and credential suffix.
 * @param key - storage key of the object.
 * @param signal - cancellation forwarded to the transport.
 * @returns existence with the ETag when present.
 */
export async function statBlob(
  fetchImpl: FetchLike,
  endpoint: BlobEndpoint,
  key: string,
  signal?: AbortSignal,
): Promise<{ exists: boolean; etag?: string }> {
  const response = await perform('probe', signal, () => fetchImpl(objectRequestUrl(endpoint, objectQuery(key)), {
    method: 'HEAD',
    headers: azureHeaders(),
    signal: signal ?? null,
  }))
  if (response.status === 404) return { exists: false }
  requireStatus(response, 'probe')
  const etag = response.headers.get('ETag')
  return { exists: true, ...(etag !== null ? { etag } : {}) }
}

/**
 * Store one blob's full content as a block blob.
 * @param fetchImpl - the transport.
 * @param endpoint - container URL and credential suffix.
 * @param key - storage key of the object.
 * @param data - full content to store.
 * @param conditions - optional freshness conditions; omitted = unconditional.
 * @param signal - cancellation forwarded to the transport.
 * @returns the post-write ETag.
 */
export async function uploadBlob(
  fetchImpl: FetchLike,
  endpoint: BlobEndpoint,
  key: string,
  data: Uint8Array,
  conditions: BlobHttpConditions,
  signal?: AbortSignal,
): Promise<{ etag: string }> {
  const headers: Record<string, string> = {
    ...azureHeaders(),
    'x-ms-blob-type': 'BlockBlob',
    'Content-Type': 'application/octet-stream',
    ...(conditions.ifMatch !== undefined ? { 'If-Match': conditions.ifMatch } : {}),
    ...(conditions.ifNoneMatchStar === true ? { 'If-None-Match': '*' } : {}),
  }
  const response = await perform('write', signal, () => fetchImpl(objectRequestUrl(endpoint, objectQuery(key)), {
    method: 'PUT',
    headers,
    body: data as unknown as BodyInit,
    signal: signal ?? null,
  }))
  requireStatus(response, 'write')
  return { etag: response.headers.get('ETag') ?? '' }
}

/** Version and type headers every request carries. */
function azureHeaders(): Record<string, string> {
  return { 'x-ms-version': AZURE_BLOB_API_VERSION, Accept: 'application/xml' }
}

/**
 * Percent-encode one object key for path use. Each segment is encoded
 * separately so `/` separators survive.
 */
function objectQuery(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/')
}

/** Run one transport call with cancellation precedence over transport failures. */
async function perform(operation: string, signal: AbortSignal | undefined, action: () => Promise<Response>): Promise<Response> {
  signal?.throwIfAborted()
  try {
    return await action()
  } catch (error) {
    signal?.throwIfAborted()
    throw new BlobStoreError(`Azure Blob ${operation} request failed.`, 'BLOB_PROVIDER_ERROR', { cause: error })
  }
}

/** Map a non-success status onto the shared error taxonomy. */
function requireStatus(response: Response, operation: string): void {
  if (response.ok) return
  const detail = `${operation}: Azure Blob service responded ${response.status} ${response.statusText}.`
  if (response.status === 404) throw new BlobStoreError(detail, 'BLOB_NOT_FOUND')
  if (response.status === 403) throw new BlobStoreError(detail, 'BLOB_ACCESS_DENIED')
  if (response.status === 412) throw new BlobStoreError(detail, 'BLOB_CONFLICT')
  throw new BlobStoreError(detail, 'BLOB_PROVIDER_ERROR')
}
