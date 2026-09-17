/**
 * Staging for one browser-selected Knowledge Base document. The Workbench
 * credential exists only in the browser, so the browser resolves a read-only,
 * time-limited storage URL and the host fetches the bytes with that URL alone.
 * Nothing here accepts a Workbench token. The URL arrives over the wire, so it
 * is validated against a configured host allowlist and a read-only signature
 * before any request leaves the host.
 * @module @gyaani/dsh-tool-blob/signed-url
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { normalizeLocalPath } from './stage.ts'

/** Staging subdirectory separating Knowledge Base documents from mirrored blob paths. */
export const KNOWLEDGE_BASE_DIRNAME = 'kb'

/** Characters a staged file name cannot carry on every supported platform. */
const HOSTILE_FILENAME_CHARS = /[<>:"|?*]/g

/**
 * Report whether a segment carries a control character, which no staged path
 * may contain.
 * @param value - candidate path segment.
 * @returns true when any code unit is a C0 control or DEL.
 */
function hasControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) as number
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/** Minimal `fetch` face this module needs, so callers can supply a transport. */
export type FetchLike = (input: URL, init: RequestInit) => Promise<Response>

/** Identity and location of one Knowledge Base document to stage. */
export interface SignedUrlStageRequest {
  /** Read-only signed storage URL resolved by the browser. */
  readonly url: string
  /** Knowledge base owning the document. */
  readonly kbId: string
  /** Document id, unique within the knowledge base. */
  readonly docId: string
  /** Original document file name. */
  readonly fileName: string
}

/** Guard rails applied to one signed-URL fetch. */
export interface SignedUrlCaps {
  /** Hard cap on the fetched object's size in bytes. */
  readonly maxObjectBytes: number
  /** Host patterns the URL may target; a leading `*.` matches one or more labels. */
  readonly allowedHosts: readonly string[]
  /** Transport used for the storage request. */
  readonly fetchImpl: FetchLike
}

/** Outcome of staging one signed URL. */
export interface SignedUrlStaged {
  /** Storage location the bytes came from, with the signature query removed. */
  readonly source: string
  /** Staged path relative to the staging root. */
  readonly destination: string
  /** Version token reported by storage, or the empty string when it reported none. */
  readonly etag: string
  /** Bytes written. */
  readonly totalBytes: number
}

/**
 * Match one host against an allowlist pattern set.
 * @param host - lower-case hostname from the parsed URL.
 * @param patterns - exact hostnames, or `*.suffix` wildcards matching at least one leading label.
 * @returns true when any pattern admits the host.
 */
function hostAllowed(host: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => {
    const lowered = pattern.toLowerCase()
    if (!lowered.startsWith('*.')) return lowered === host
    const suffix = lowered.slice(1)
    return host.endsWith(suffix) && host.length > suffix.length
  })
}

/**
 * Validate a wire-supplied storage URL as a read-only, unexpired, allowlisted
 * signed URL. This is the guard that keeps the staging RPC from becoming a
 * general-purpose request proxy.
 * @param raw - the URL exactly as the browser supplied it.
 * @param allowedHosts - configured host allowlist.
 * @param now - current epoch milliseconds, compared against the `se` expiry.
 * @returns the parsed URL.
 * @throws Error naming the first rule the URL fails.
 */
export function assertSignedReadUrl(raw: string, allowedHosts: readonly string[], now: number): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('signed storage URL is not a valid absolute URL')
  }
  if (url.protocol !== 'https:') throw new Error(`signed storage URL must use https, received "${url.protocol}"`)
  if (url.username !== '' || url.password !== '') throw new Error('signed storage URL must not carry credentials')
  if (!hostAllowed(url.hostname, allowedHosts)) {
    throw new Error(`signed storage URL host "${url.hostname}" is not in the configured allowlist`)
  }
  if (url.searchParams.get('sig') === null) throw new Error('signed storage URL must carry a "sig" signature parameter')
  const permissions = url.searchParams.get('sp')
  if (permissions !== 'r') {
    throw new Error(`signed storage URL must grant read-only access, received sp="${permissions ?? ''}"`)
  }
  const expiry = url.searchParams.get('se')
  const expiresAt = expiry === null ? Number.NaN : Date.parse(expiry)
  if (Number.isNaN(expiresAt)) throw new Error('signed storage URL must carry a parsable "se" expiry')
  if (expiresAt <= now) throw new Error('signed storage URL expired before the download started')
  return url
}

/**
 * Accept one identifier as a single staged-path segment.
 * @param subject - field name used in the failure message.
 * @param value - candidate segment.
 * @returns the segment unchanged.
 * @throws Error when the value could escape or corrupt the staging path.
 */
function assertPathSegment(subject: string, value: string): string {
  if (value === '' || value === '.' || value === '..' || value.includes('/') || value.includes('\\') || hasControlChar(value)) {
    throw new Error(`knowledge base ${subject} "${value}" is not a usable path segment`)
  }
  return value
}

/**
 * Reduce a document file name to one portable staged file name. Characters no
 * Windows path may hold become `_`; the mapping is fixed so the same document
 * always stages to the same destination.
 * @param fileName - document file name as the Knowledge Base reports it.
 * @returns the staged file name.
 */
function stagedFileName(fileName: string): string {
  return assertPathSegment('document file name', fileName).replace(HOSTILE_FILENAME_CHARS, '_')
}

/**
 * Build the staged destination for one Knowledge Base document. Two documents
 * in one knowledge base may share a file name, so the document id is part of
 * the path; it is a directory rather than a name prefix so the staged file
 * keeps its original name in the model-visible reference.
 * @param request - the document's knowledge base id, document id, and file name.
 * @returns the destination relative to the staging root.
 */
export function signedUrlDestination(request: Pick<SignedUrlStageRequest, 'kbId' | 'docId' | 'fileName'>): string {
  return normalizeLocalPath([
    KNOWLEDGE_BASE_DIRNAME,
    assertPathSegment('knowledge base id', request.kbId),
    assertPathSegment('document id', request.docId),
    stagedFileName(request.fileName),
  ].join('/'))
}

/**
 * Read one response body, stopping as soon as it exceeds the cap rather than
 * buffering an unbounded download.
 * @param response - the storage response.
 * @param maxObjectBytes - hard byte cap.
 * @returns the complete body.
 * @throws Error when the declared or observed length exceeds the cap.
 */
async function readCapped(response: Response, maxObjectBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxObjectBytes) {
    await response.body?.cancel()
    throw new Error(`knowledge base document is ${declared} bytes, above the ${maxObjectBytes}-byte staging limit`)
  }
  const reader = response.body?.getReader()
  if (reader === undefined) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxObjectBytes) {
      await reader.cancel()
      throw new Error(`knowledge base document exceeds the ${maxObjectBytes}-byte staging limit`)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/**
 * Fetch one signed storage URL and write it into the staging area.
 * @param stageRoot - absolute staging root for the session workspace.
 * @param request - the document identity and its signed URL.
 * @param caps - size cap, host allowlist, and transport.
 * @param signal - cancellation forwarded to the storage request.
 * @returns the staged file's source, destination, version token, and size.
 * @throws Error when validation fails, the request fails, or the body exceeds the cap.
 */
export async function stageSignedUrl(
  stageRoot: string,
  request: SignedUrlStageRequest,
  caps: SignedUrlCaps,
  signal?: AbortSignal,
): Promise<SignedUrlStaged> {
  const url = assertSignedReadUrl(request.url, caps.allowedHosts, Date.now())
  const destination = signedUrlDestination(request)
  const response = await caps.fetchImpl(url, {
    redirect: 'error',
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`knowledge base document download failed with HTTP ${response.status}`)
  }
  const data = await readCapped(response, caps.maxObjectBytes)
  const target = join(stageRoot, ...destination.split('/'))
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, data)
  return {
    source: `${url.origin}${url.pathname}`,
    destination,
    etag: response.headers.get('etag') ?? '',
    totalBytes: data.byteLength,
  }
}
