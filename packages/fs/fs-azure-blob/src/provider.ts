/**
 * Azure Blob Storage implementation of `ctx.fs`. One container subtree is the
 * execution world: caller paths map onto storage keys below the configured
 * prefix, ETags serve as freshness tokens, virtual directories are synthesized
 * from delimiter listings, and writes publish with conditional headers. There
 * is no co-located subprocess world here — see this package's README before
 * composing it alongside bash.
 * @module @gyaani/dsh-fs-azure-blob
 */

import { Context } from '@gyaani/cordis'
import z from '@gyaani/schemastery'
import type {} from '@gyaani/dsh-launch-environment'
import { credentialRef } from '@gyaani/dsh-credentials'
import { launchEnvironmentOf } from '@gyaani/dsh-launch-environment'
import { FileSystem, FsError, FsTargetKey, FsVersion } from '@gyaani/dsh-fs'
import type {
  FsDirEntry,
  FsEditOutcome,
  FsEditRequest,
  FsErrorCode,
  FsInfo,
  FsPathInfo,
  FsTarget,
  FsWriteIntent,
  FsWriteOutcome,
} from '@gyaani/dsh-fs'
import type { SandboxExecutionPolicy } from '@gyaani/dsh-sandbox'
import { call, requireOk, requiredHeader, type Conditions, type FetchLike } from './transport.ts'
import { listPrefixFor, toKey, virtualVersion } from './paths.ts'

export { BLOB_API_VERSION } from './transport.ts'
export { isDirectChild, listPrefixFor, toKey, virtualVersion } from './paths.ts'
export { call, requireOk, requiredHeader, type BlobTarget, type Conditions, type FetchLike } from './transport.ts'

const BINARY_SAMPLE_BYTES = 8192
/** Chars per streamed chunk after decoding. */
const STREAM_CHUNK_CHARS = 65_536

/** Plugin configuration. */
/* jscpd:ignore-start */
export interface Config {
  /** Target container inside the storage account. */
  containerName: string
  /** Service endpoint, e.g. `https://acct.blob.core.windows.net`; required together with {@link sasTokenEnv}. */
  accountUrl?: string
  /** Literal connection string; prefer {@link connectionStringEnv}. Secret-role configuration. */
  connectionString?: string
  /** Credential reference holding a connection string or account SAS string. */
  connectionStringEnv?: string
  /** Credential reference holding a bare SAS token, combined with {@link accountUrl}. */
  sasTokenEnv?: string
  /** Containment prefix under which every path lives (`''` = whole container). */
  prefix?: string
}

export const Config: z<Config> = z.object({
  containerName: z.string(),
  accountUrl: z.string(),
  connectionString: z.string().role('secret'),
  connectionStringEnv: z.string().role('credential-ref').default('AZURE_STORAGE_CONNECTION_STRING'),
  sasTokenEnv: z.string().role('credential-ref').default('AZURE_STORAGE_SAS_TOKEN'),
  prefix: z.string(),
})
/* jscpd:ignore-end */

/** Per-operation endpoint pieces resolved from credentials. */
interface Endpoint {
  readonly containerUrl: string
  readonly sasToken: string
}

/**
 * The blob-backed filesystem backend. Mount it in place of `dsh-fs-local` (and
 * of `dsh-fs-sandbox`): containment IS the configured prefix, so the per-call
 * sandbox policy arguments are accepted and deliberately ignored.
 */
export class AzureBlobFileSystem extends FileSystem {
  private readonly config: Config
  private readonly scope: string
  private readonly fetchImpl: FetchLike

  constructor(ctx: Context, config: Config, overrideFetch?: FetchLike) {
    super(ctx)
    this.config = config
    this.scope = trimSlashes(config.prefix ?? '')
    this.fetchImpl = overrideFetch ?? globalThis.fetch.bind(globalThis)
  }

  async resolve(path: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<FsTarget> {
    await Promise.resolve() // keeps the async signature honest for future I/O-capable backends
    const trimmed = path.replace(/\/+$/, '')
    const key = toKey(this.scope, opts?.cwd ?? '', trimmed)
    if (key === '') throw new FsError('cannot resolve the workspace root itself', 'FS_NOT_FOUND')
    return { targetKey: FsTargetKey(key), displayPath: key.slice(this.scope === '' ? 0 : this.scope.length + 1) }
  }

  processPath(target: FsTarget): string {
    return `blob:///${this.config.containerName}/${String(target.targetKey)}`
  }

  fileUrl(target: FsTarget): string {
    return `blob:${this.config.containerName}/${encodeKey(String(target.targetKey))}`
  }

  contains(parent: FsTarget, child: FsTarget): boolean {
    const parentKey = String(parent.targetKey)
    const childKey = String(child.targetKey)
    return childKey === parentKey || childKey.startsWith(`${parentKey}/`)
  }

  async stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined> {
    const endpoint = await this.endpoint(signal)
    const response = await call(this.fetchImpl, endpoint, 'HEAD', encodeKey(String(target.targetKey)), '', { signal })
    if (response.status === 404) {
      // A "directory" exists when at least one blob lives below its prefix;
      // HEAD cannot see virtual containers, so probe with a one-entry listing.
      const children = await this.listLevel(endpoint, String(target.targetKey), signal)
      if (children.length > 0) {
        return { version: FsVersion(virtualVersion(String(target.targetKey))), type: 'directory' }
      }
      return undefined
    }
    requireOk(response, target.displayPath, 'FS_STALE_VERSION')
    const etag = requiredHeader(response, 'ETag', target.displayPath)
    const length = requiredHeader(response, 'Content-Length', target.displayPath)
    return {
      version: FsVersion(etag),
      type: 'file',
      size: Number(length),
    }
  }

  async lstat(path: string, opts?: { cwd?: string }, signal?: AbortSignal): Promise<FsPathInfo | undefined> {
    const resolvedOpts: { cwd?: string; signal?: AbortSignal } = {}
    if (opts?.cwd !== undefined) resolvedOpts.cwd = opts.cwd
    if (signal !== undefined) resolvedOpts.signal = signal
    const resolved = await this.resolve(path, resolvedOpts)
    const info = await this.stat(resolved, signal)
    if (info === undefined) return undefined
    const infoOut: FsPathInfo = { version: info.version, type: info.type }
    if (info.size !== undefined) infoOut.size = info.size
    return infoOut
  }

  async readText(target: FsTarget, signal?: AbortSignal): Promise<string> {
    const data = await this.readBytes(target, signal, Number.MAX_SAFE_INTEGER)
    return decodeUtf8(data, target.displayPath)
  }

  async streamText(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>> {
    const whole = decodeUtf8(await this.readBytes(target, signal, Number.MAX_SAFE_INTEGER), target.displayPath)
    async function* chunks(decoded: string): AsyncGenerator<string> {
      for (let offset = 0; offset < decoded.length; offset += STREAM_CHUNK_CHARS) {
        // Cooperative hop between chunks keeps long transfers cancellable.
        await Promise.resolve()
        yield decoded.slice(offset, offset + STREAM_CHUNK_CHARS)
      }
    }
    return chunks(whole)
  }

  async readBytes(target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array> {
    const endpoint = await this.endpoint(signal)
    const response = await call(this.fetchImpl, endpoint, 'GET', encodeKey(String(target.targetKey)), '', { signal })
    requireOk(response, target.displayPath, 'FS_STALE_VERSION')
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > maxBytes) {
      throw new FsError(`"${target.displayPath}" exceeds the ${maxBytes}-byte read limit`, 'FS_TOO_LARGE')
    }
    return bytes
  }

  async listDir(target: FsTarget, signal?: AbortSignal): Promise<FsDirEntry[]> {
    const endpoint = await this.endpoint(signal)
    // A directory target carries the FULL storage key (the scope itself when
    // the deployment confines); callers owning pseudo-roots pass it verbatim.
    const page = await this.listing(endpoint, listPrefixFor(String(target.targetKey)), signal)
    return page.entries
      .map(entry => this.projectChild(entry, String(target.targetKey)))
      .sort((left, right) => left.name.localeCompare(right.name))
  }

  async writeText(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    _sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteOutcome> {
    const endpoint = await this.endpoint(signal)
    const head = await this.head(endpoint, target, signal)
    if (head.type === 'directory') {
      // Virtual directories exist as soon as blobs live below their prefix;
      // writing through one would shadow the subtree.
      throw new FsError(`"${target.displayPath}" is a directory`, 'FS_NOT_DIRECTORY')
    }
    if (expected?.kind === 'createIfAbsent' && head.exists) {
      throw new FsError(`"${target.displayPath}" already exists`, 'FS_NOT_OBSERVED')
    }
    if (expected?.kind === 'replaceIfVersion' && (!head.exists || head.etag !== expected.version)) {
      throw new FsError(`"${target.displayPath}": file changed since it was read`, 'FS_STALE_VERSION')
    }
    let conditions: Conditions | undefined
    if (expected?.kind === 'createIfAbsent') conditions = { ifNoneMatchStar: true }
    else if (expected?.kind === 'replaceIfVersion') conditions = { ifMatch: String(expected.version) }
    // Capture the overwrite-diff basis after the guards; a non-text prior file
    // declines it, and a create never has one.
    const basis = head.exists ? tryDecode(await this.download(endpoint, target, signal), target.displayPath) : null
    const written = await this.upload(endpoint, target, encodeUtf8(content), conditions, signal, 'FS_STALE_VERSION')
    return {
      operation: head.exists ? 'update' : 'create',
      version: FsVersion(written),
      before: basis === null ? null : lfNormalize(basis),
      after: lfNormalize(content),
    }
  }

  async editText(
    target: FsTarget,
    edit: FsEditRequest,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    _sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    const endpoint = await this.endpoint(signal)
    return this.withLock(String(target.targetKey), async () => {
      // Stale guard BEFORE matching, mirroring the local backend's ordering.
      const head = await this.head(endpoint, target, signal)
      if (!head.exists || head.type !== 'file') {
        throw new FsError(`"${target.displayPath}": file changed since it was read`, 'FS_STALE_VERSION')
      }
      if (expected !== undefined && head.etag !== expected.version) {
        throw new FsError(`"${target.displayPath}": file changed since it was read`, 'FS_STALE_VERSION')
      }
      const bytes = await this.download(endpoint, target, signal)
      const original = decodeUtf8(bytes, target.displayPath)
      const content = applyLiteral(original, edit.oldString, edit.newString, edit.replaceAll, target.displayPath)
      const written = await this.upload(endpoint, target, encodeUtf8(content), { ifMatch: head.etag }, signal, 'FS_STALE_VERSION')
      return { version: FsVersion(written), before: lfNormalize(original), after: lfNormalize(content) }
    })
  }

  /** Resolve one call's container URL plus SAS credential. */
  private async endpoint(signal?: AbortSignal): Promise<Endpoint> {
    signal?.throwIfAborted()
    const literal = nonEmpty(this.config.connectionString)
    const fromEnv = await resolveRef(this.ctx, this.config.connectionStringEnv ?? 'AZURE_STORAGE_CONNECTION_STRING')
    const connectionString = literal ?? fromEnv
    if (connectionString !== undefined) {
      const endpointValue = field(connectionString, 'BlobEndpoint')
      const signature = field(connectionString, 'SharedAccessSignature')
      if (endpointValue !== undefined && signature !== undefined) {
        return { containerUrl: `${endpointValue}/${this.config.containerName}`, sasToken: signature.startsWith('?') ? signature : `?${signature}` }
      }
    }
    const accountUrl = nonEmpty(this.config.accountUrl)
    if (accountUrl !== undefined) {
      const token = await resolveRef(this.ctx, this.config.sasTokenEnv ?? 'AZURE_STORAGE_SAS_TOKEN')
      if (token !== undefined) return { containerUrl: `${accountUrl}/${this.config.containerName}`, sasToken: `?${token}` }
    }
    throw new FsError('no Azure Storage SAS credential resolved for this filesystem', 'FS_PERMISSION_DENIED')
  }

  /** HEAD presence probe with virtual-directory detection via one listing. */
  private async head(endpoint: Endpoint, target: FsTarget, signal?: AbortSignal): Promise<{ exists: boolean; type: 'file' | 'directory'; etag: string; size?: number }> {
    const key = String(target.targetKey)
    const response = await call(this.fetchImpl, endpoint, 'HEAD', encodeKey(key), '', { signal })
    if (response.status === 404) {
      // HEAD cannot see virtual "directories"; children imply one exists. A
      // childless miss stays an absent FILE path so writes may create it.
      const level = await this.listLevel(endpoint, key, signal)
      if (level.length > 0) return { exists: true, type: 'directory', etag: virtualVersion(key) }
      return { exists: false, type: 'file', etag: '' }
    }
    requireOk(response, target.displayPath, 'FS_STALE_VERSION')
    return { exists: true, type: 'file', etag: requiredHeader(response, 'ETag', target.displayPath), size: Number(requiredHeader(response, 'Content-Length', target.displayPath)) }
  }

  /** One delimiter listing page below the given directory key. */
  private async listLevel(endpoint: Endpoint, dirKey: string, signal?: AbortSignal): Promise<FsDirEntry[]> {
    const page = await this.listing(endpoint, listPrefixFor(dirKey), signal)
    const projected = page.entries.map(entry => this.projectChild(entry, dirKey))
    return projected.sort((left, right) => left.name.localeCompare(right.name))
  }

  /** Fetch and parse one raw listing page. */
  private async listing(endpoint: Endpoint, prefix: string, signal?: AbortSignal): Promise<RawListing> {
    const response = await call(
      this.fetchImpl,
      endpoint,
      'GET',
      '',
      new URLSearchParams({ restype: 'container', comp: 'list', delimiter: '/', prefix }).toString(),
      { signal },
    )
    requireOk(response, prefix, 'FS_STALE_VERSION')
    return parseListing(await response.text())
  }

  private projectChild(entry: RawEntry, dirKey: string): FsDirEntry {
    if (entry.kind === 'prefix') {
      const name = entry.path.slice(dirKey === '' ? 0 : dirKey.length + 1, -1)
      const childPath = entry.path.replace(/\/+$/, '')
      return {
        name,
        type: 'directory',
        target: { targetKey: FsTargetKey(childPath), displayPath: childPath },
        version: FsVersion(virtualVersion(childPath)),
      }
    }
    const name = entry.path.slice(dirKey === '' ? 0 : dirKey.length + 1)
    return {
      name,
      type: 'file',
      target: { targetKey: FsTargetKey(entry.path), displayPath: entry.path },
      version: FsVersion(entry.etag),
      size: entry.size,
    }
  }

  private async download(endpoint: Endpoint, target: FsTarget, signal?: AbortSignal): Promise<Uint8Array> {
    const response = await call(this.fetchImpl, endpoint, 'GET', encodeKey(String(target.targetKey)), '', { signal })
    requireOk(response, target.displayPath, 'FS_STALE_VERSION')
    return new Uint8Array(await response.arrayBuffer())
  }

  private async upload(
    endpoint: Endpoint,
    target: FsTarget,
    data: Uint8Array,
    conditions: Conditions | undefined,
    signal: AbortSignal | undefined,
    conflictCode: FsErrorCode,
  ): Promise<string> {
    const response = await call(this.fetchImpl, endpoint, 'PUT', encodeKey(String(target.targetKey)), '', {
      body: data,
      ...(conditions !== undefined ? { conditions } : {}),
      signal,
    })
    requireOk(response, target.displayPath, conflictCode)
    return requiredHeader(response, 'ETag', target.displayPath)
  }

  /** Serialize read→match→write critical sections per storage key. */
  private withLock<T>(key: string, body: () => Promise<T>): Promise<T> {
    const previous = locks.get(key) ?? Promise.resolve()
    const run = previous.then(body)
    locks.set(key, run.then(() => undefined, () => undefined))
    return run
  }
}

/** Per-key edit critical sections. */
const locks = new Map<string, Promise<void>>()

/** One listing entry before scope-relative projection. */
export type RawEntry =
  | { readonly kind: 'blob'; readonly path: string; readonly size: number; readonly etag: string; readonly lastModified?: string }
  | { readonly kind: 'prefix'; readonly path: string }

/** Parsed listing page: direct children only. */
export interface RawListing {
  readonly entries: readonly RawEntry[]
}

/**
 * Parse one `List Blobs` response body into raw entries. Azure's blob and
 * prefix elements never nest inside each other, so a tag-splitting walk covers
 * every well-formed response without general XML parsing.
 * @param xml - raw response body.
 * @returns direct-child blob and prefix entries.
 */
export function parseListing(xml: string): RawListing {
  const entries: RawEntry[] = []
  let open: 'Blob' | 'BlobPrefix' | undefined
  let inner = ''
  for (const segment of xml.split(/(<Blob>|<\/Blob>|<BlobPrefix>|<\/BlobPrefix>)/)) {
    if (open === undefined) {
      if (segment === '<Blob>') { open = 'Blob'; inner = '' }
      else if (segment === '<BlobPrefix>') { open = 'BlobPrefix'; inner = '' }
      continue
    }
    if (segment === `</${open}>`) {
      entries.push(open === 'Blob' ? blobEntry(inner) : { kind: 'prefix', path: trailingSlash(decodeEntities(inner)) })
      open = undefined
      continue
    }
    inner += segment
  }
  return { entries }
}

/** Decode the predefined entities plus `&amp;` last, so escapes round-trip. */
function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** Guarantee exactly one trailing slash on prefix names. */
function trailingSlash(name: string): string {
  return name.endsWith('/') ? name : `${name}/`
}

/**
 * Parse a numeric Content-Length value.
 * @param raw - raw element text.
 * @returns the byte size.
 * @throws FsError `FS_IO_ERROR` when the value is not a digit sequence.
 */
function parseSize(raw: string): number {
  if (!/^\d+$/.test(raw)) throw new FsError('Azure Blob listing: <Content-Length> is not numeric', 'FS_IO_ERROR')
  return Number(raw)
}

/** Project one `<Blob>` inner region onto its metadata; Azure reports all fields for blobs. */
function blobEntry(inner: string): RawEntry {
  const name = required(inner, 'Name', 'Azure Blob listing')
  const lengthText = required(inner, 'Content-Length', 'Azure Blob listing')
  const etag = required(inner, 'Etag', 'Azure Blob listing')
  const lastModified = fieldOf(inner, 'Last-Modified')
  const size = parseSize(lengthText)
  return {
    kind: 'blob',
    path: name,
    size,
    etag,
    ...(lastModified !== undefined ? { lastModified } : {}),
  }
}

/** Extract one optional element's decoded text. */
function fieldOf(block: string, tag: string): string | undefined {
  const opening = `<${tag}>`
  const start = block.indexOf(opening)
  if (start === -1) return undefined
  const closer = `</${tag}>`
  const end = block.indexOf(closer, start)
  if (end === -1) return undefined
  return decodeEntities(block.slice(start + opening.length, end))
}

/** Extract one required element or fail loud — a missing Name is a service defect. */
function required(block: string, tag: string, context: string): string {
  const value = fieldOf(block, tag)
  if (value === undefined) throw new FsError(`${context}: <${tag}> element is missing`, 'FS_IO_ERROR')
  return value
}

/** Non-empty string or `undefined`. */
function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value !== '' ? value : undefined
}

/** One named `key=value;` field out of a connection string. */
function field(connectionString: string, name: string): string | undefined {
  for (const part of connectionString.split(';')) {
    const equals = part.indexOf('=')
    if (equals !== -1 && part.slice(0, equals).trim() === name) {
      const value = part.slice(equals + 1).trim()
      if (value !== '') return value
    }
  }
  return undefined
}

/** Resolve one credential reference through the seam, else the launch environment. */
async function resolveRef(ctx: Context, envName: string): Promise<string | undefined> {
  if (envName === '') return undefined
  const credentials = ctx.get('credentials')
  if (credentials !== undefined) {
    const resolved = await credentials.resolve(credentialRef(envName))
    return resolved?.value
  }
  const ambient = launchEnvironmentOf(ctx).get(envName)
  return ambient !== undefined && ambient.value.length > 0 ? ambient.value : undefined
}

/** Strip leading/trailing slashes. */
function trimSlashes(path: string): string {
  return path.replace(/^\/+|\/+$/g, '')
}

/** Percent-encode each key segment, preserving separators. */
function encodeKey(key: string): string {
  return key.split('/').map(encodeURIComponent).join('/')
}

/** Encode caller text into UTF-8 bytes. */
function encodeUtf8(content: string): Uint8Array {
  return new TextEncoder().encode(content)
}

/**
 * Decode stored bytes as UTF-8 text, rejecting binary content.
 * @throws FsError `FS_NOT_TEXT` for NUL bytes in the leading sample or invalid UTF-8.
 */
export function decodeUtf8(bytes: Uint8Array, displayPath: string): string {
  for (const byte of bytes.slice(0, BINARY_SAMPLE_BYTES)) {
    if (byte === 0) throw new FsError(`"${displayPath}" is not UTF-8 text`, 'FS_NOT_TEXT')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch (error) {
    throw new FsError(`"${displayPath}" is not valid UTF-8`, 'FS_NOT_TEXT', { cause: error })
  }
}

/** Decode attempt that reports failure instead of throwing (`writeText` basis capture). */
function tryDecode(bytes: Uint8Array, displayPath: string): string | null {
  try {
    return decodeUtf8(bytes, displayPath)
  } catch {
    return null
  }
}

/** Normalize CRLF/CR to LF — the outcome-level diff basis both write paths share. */
function lfNormalize(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/**
 * Apply one literal replacement with the seam's ambiguity semantics.
 * @throws FsError `FS_EDIT_NOT_FOUND` when nothing matches, `FS_AMBIGUOUS_EDIT` for multiple matches without `replaceAll`.
 */
export function applyLiteral(content: string, oldString: string, newString: string, replaceAll: boolean, displayPath: string): string {
  if (oldString === '') throw new FsError(`"${displayPath}": literal must be non-empty`, 'FS_EDIT_NOT_FOUND')
  let count = 0
  let cursor = 0
  for (;;) {
    const at = content.indexOf(oldString, cursor)
    if (at === -1) break
    count += 1
    cursor = at + oldString.length
  }
  if (count === 0) throw new FsError(`"${displayPath}": literal "${oldString}" not found`, 'FS_EDIT_NOT_FOUND')
  if (count > 1 && !replaceAll) {
    throw new FsError(`"${displayPath}": literal matches ${count} locations; pass replaceAll to replace every match`, 'FS_AMBIGUOUS_EDIT')
  }
  return count > 1 ? content.split(oldString).join(newString) : content.replace(oldString, () => newString)
}
