/**
 * REST transport for the Azure Blob service with SAS or Shared Key
 * authentication over an injected `fetch`. Every failure maps onto the shared
 * {@link BlobStoreError} taxonomy; caller cancellation wins over transport
 * errors at every await point.
 * @module @gyaani/dsh-blob-store-azure/gateway
 */

import { createHmac } from 'node:crypto'
import { BlobStoreError } from '@gyaani/dsh-blob-store'
import { parseListBlobsResponse, unescapeXml, type RawListPage } from './xml.ts'

/** Version stamp sent with every request; SAS tokens own their own api-version. */
export const AZURE_BLOB_API_VERSION = '2023-11-03'

/** Minimal fetch surface the provider runs on; tests substitute fakes. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/** A Shared Access Signature query credential. */
export interface SasAuthentication {
  /** Authentication discriminator. */
  readonly kind: 'sas'
  /** Credential query suffix. */
  readonly sasToken: string
}

/** An Azure Storage account key used for the Shared Key authorization scheme. */
export interface SharedKeyAuthentication {
  /** Authentication discriminator. */
  readonly kind: 'sharedKey'
  /** Azure Storage account name. */
  readonly accountName: string
  /** Base64-encoded Azure Storage account key. */
  readonly accountKey: string
}

/** Credential accepted by the Azure Blob REST transport. */
export type AzureBlobAuthentication = SasAuthentication | SharedKeyAuthentication

/** Endpoint pieces every request needs: the container URL and credential. */
export interface BlobEndpoint {
  /** Container URL without query, e.g. `https://acct.blob.core.windows.net/container`. */
  readonly containerUrl: string
  /** Credential used for this request. */
  readonly authentication: AzureBlobAuthentication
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
  return appendQuery(endpoint.containerUrl, query, endpoint.authentication)
}

/**
 * Build one authenticated object-request URL.
 * @param endpoint - container URL and credential suffix.
 * @param key - percent-encoded storage key used as the URL path.
 * @returns the complete request URL.
 */
export function objectRequestUrl(endpoint: BlobEndpoint, key: string): string {
  return appendQuery(`${endpoint.containerUrl}/${key}`, '', endpoint.authentication)
}

/** Append service parameters and a SAS credential when that scheme is selected. */
function appendQuery(baseUrl: string, query: string, authentication: AzureBlobAuthentication): string {
  const sasToken = authentication.kind === 'sas' ? withoutQueryMark(authentication.sasToken) : ''
  const parts = [query, sasToken].filter(part => part !== '')
  return parts.length === 0 ? baseUrl : `${baseUrl}?${parts.join('&')}`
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
    headers: authenticatedHeaders(endpoint, 'GET', requestUrl(endpoint, params.toString())),
    signal: signal ?? null,
  }))
  await requireStatus(response, 'list')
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
    headers: authenticatedHeaders(endpoint, 'GET', objectRequestUrl(endpoint, objectQuery(key))),
    signal: signal ?? null,
  }))
  await requireStatus(response, 'read')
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
    headers: authenticatedHeaders(endpoint, 'HEAD', objectRequestUrl(endpoint, objectQuery(key))),
    signal: signal ?? null,
  }))
  if (response.status === 404) return { exists: false }
  await requireStatus(response, 'probe')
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
  const url = objectRequestUrl(endpoint, objectQuery(key))
  const headers = authenticatedHeaders(endpoint, 'PUT', url, {
    'x-ms-blob-type': 'BlockBlob',
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(data.byteLength),
    ...(conditions.ifMatch !== undefined ? { 'If-Match': conditions.ifMatch } : {}),
    ...(conditions.ifNoneMatchStar === true ? { 'If-None-Match': '*' } : {}),
  })
  const response = await perform('write', signal, () => fetchImpl(url, {
    method: 'PUT',
    headers,
    body: data as unknown as BodyInit,
    signal: signal ?? null,
  }))
  await requireStatus(response, 'write')
  return { etag: response.headers.get('ETag') ?? '' }
}

/** Add the Blob API headers and Shared Key authorization when selected. */
function authenticatedHeaders(
  endpoint: BlobEndpoint,
  method: string,
  url: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers = { 'x-ms-version': AZURE_BLOB_API_VERSION, Accept: 'application/xml', ...extra }
  if (endpoint.authentication.kind === 'sas') return headers
  const signedHeaders = { ...headers, 'x-ms-date': new Date().toUTCString() }
  return {
    ...signedHeaders,
    Authorization: sharedKeyAuthorization(endpoint.authentication, method, url, signedHeaders),
  }
}

/**
 * Produce the Azure Blob Shared Key authorization value for an already-dated request.
 * @param authentication - account name and Base64 account key.
 * @param method - uppercase HTTP method.
 * @param url - complete request URL, including service query parameters.
 * @param headers - request headers, including `x-ms-date`.
 * @returns the `SharedKey` authorization value.
 */
export function sharedKeyAuthorization(
  authentication: SharedKeyAuthentication,
  method: string,
  url: string,
  headers: Record<string, string>,
): string {
  const stringToSign = [
    method,
    headerValue(headers, 'Content-Encoding'),
    headerValue(headers, 'Content-Language'),
    contentLengthForSigning(headers),
    headerValue(headers, 'Content-MD5'),
    headerValue(headers, 'Content-Type'),
    headerValue(headers, 'Date'),
    headerValue(headers, 'If-Modified-Since'),
    headerValue(headers, 'If-Match'),
    headerValue(headers, 'If-None-Match'),
    headerValue(headers, 'If-Unmodified-Since'),
    headerValue(headers, 'Range'),
    canonicalizedHeaders(headers),
    canonicalizedResource(authentication.accountName, url),
  ].join('\n')
  const signature = createHmac('sha256', Buffer.from(authentication.accountKey, 'base64'))
    .update(stringToSign, 'utf8')
    .digest('base64')
  return `SharedKey ${authentication.accountName}:${signature}`
}

/** Read a request header independent of its source casing. */
function headerValue(headers: Record<string, string>, name: string): string {
  const found = Object.entries(headers).find(([candidate]) => candidate.toLowerCase() === name.toLowerCase())
  return found?.[1] ?? ''
}

/** Azure signs zero content length as an empty field for the selected API version. */
function contentLengthForSigning(headers: Record<string, string>): string {
  const value = headerValue(headers, 'Content-Length')
  return value === '0' ? '' : value
}

/**
 * Canonicalize every `x-ms-` request header into Azure's signature form. The
 * lines carry no trailing newline: the string-to-sign joins this field with the
 * canonicalized resource, and a trailing newline would add an empty field.
 */
function canonicalizedHeaders(headers: Record<string, string>): string {
  return Object.entries(headers)
    .filter(([name]) => name.toLowerCase().startsWith('x-ms-'))
    .map(([name, value]) => [name.toLowerCase(), value.trim().replace(/\s+/g, ' ')] as const)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => `${name}:${value}`)
    .join('\n')
}

/** Canonicalize the account-qualified resource and sorted query parameters. */
function canonicalizedResource(accountName: string, value: string): string {
  const url = new URL(value)
  const valuesByName = new Map<string, string[]>()
  for (const [name, queryValue] of url.searchParams) {
    const key = name.toLowerCase()
    const values = valuesByName.get(key) ?? []
    values.push(queryValue)
    valuesByName.set(key, values)
  }
  const query = [...valuesByName.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, values]) => `\n${name}:${values.sort().join(',')}`)
    .join('')
  return `/${accountName}${url.pathname}${query}`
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
async function requireStatus(response: Response, operation: string): Promise<void> {
  if (response.ok) return
  const diagnostic = await azureDiagnostic(response)
  const detail = `${operation}: Azure Blob service responded ${response.status} ${response.statusText}.`
    + (diagnostic.azureErrorCode === undefined ? '' : ` Azure error code: ${diagnostic.azureErrorCode}.`)
  const options = { cause: diagnostic }
  if (response.status === 404) throw new BlobStoreError(detail, 'BLOB_NOT_FOUND', options)
  if (response.status === 403) throw new BlobStoreError(detail, 'BLOB_ACCESS_DENIED', options)
  if (response.status === 412) throw new BlobStoreError(detail, 'BLOB_CONFLICT', options)
  throw new BlobStoreError(detail, 'BLOB_PROVIDER_ERROR', options)
}

/** Azure's safe diagnostic fields retained as an error cause for local troubleshooting tools. */
interface AzureDiagnostic {
  /** Stable Azure error code when the response provides one. */
  readonly azureErrorCode?: string
  /** Azure's explanation of an authentication mismatch, when it provides one. */
  readonly authenticationErrorDetail?: string
}

/** Read non-secret Azure error metadata, limiting server-provided text to a diagnostic-sized value. */
async function azureDiagnostic(response: Response): Promise<AzureDiagnostic> {
  const azureErrorCode = response.headers.get('x-ms-error-code') ?? undefined
  if (azureErrorCode !== 'AuthenticationFailed') {
    return azureErrorCode === undefined ? {} : { azureErrorCode }
  }
  const body = await response.text()
  const match = /<AuthenticationErrorDetail>([\s\S]*?)<\/AuthenticationErrorDetail>/.exec(body)
  const authenticationErrorDetail = match?.[1] === undefined ? undefined : unescapeXml(match[1]).trim().slice(0, 4096)
  return {
    azureErrorCode,
    ...(authenticationErrorDetail === undefined || authenticationErrorDetail === '' ? {} : { authenticationErrorDetail }),
  }
}
