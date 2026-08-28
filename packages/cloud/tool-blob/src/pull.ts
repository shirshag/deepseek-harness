/**
 * The `cloud_pull` implementation: recursive enumeration of one remote
 * directory (or a single-object read), bounded downloads into the local staging
 * area, and manifest updates so later pushes can guard against concurrent cloud
 * changes.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { BlobEntry } from '@gyaani/dsh-blob-store'
import { BlobStoreError } from '@gyaani/dsh-blob-store'
import type { BlobStoreRuntime } from '@gyaani/dsh-blob-store'

/** Download guard rails resolved from plugin configuration. */
export interface PullCaps {
  /** Hard cap on one object's size in bytes; exceeding it fails the pull. */
  readonly maxObjectBytes: number
  /** Hard cap on the file count; exceeding it stops the pull with a truncation flag. */
  readonly maxFiles: number
  /** Stop-and-report bound on total downloaded bytes. */
  readonly maxTotalBytes: number
}

/** One staged file's outcome. */
export interface PulledFile {
  /** Source blob path relative to the provider's configured root. */
  readonly source: string
  /** Local path of the staged copy relative to the staging root. */
  readonly destination: string
  /** Version token observed at pull time, recorded for later guarded pushes. */
  readonly etag: string
}

/** Outcome of one `cloud_pull` execution. */
export interface PullOutcome {
  readonly files: readonly PulledFile[]
  /** Total bytes written across all pulled files. */
  readonly totalBytes: number
  /** Present when the file or byte cap stopped enumeration early. */
  readonly truncated?: true
  /** Manifest entries to merge for every written file. */
  readonly entries: Readonly<Record<string, { blob: string; etag: string; pulledAt: string }>>
}

/**
 * Enumerate every blob below one remote directory, following continuation
 * markers and nested prefixes until exhaustion.
 * @param blobStore - the mounted cloud-storage seam.
 * @param dir - remote directory path (`''` = provider root).
 * @param signal - cancellation forwarded to every listing call.
 * @returns all concrete blob entries below `dir`.
 */
export async function listAllUnder(blobStore: BlobStoreRuntime, dir: string, signal?: AbortSignal): Promise<BlobEntry[]> {
  const blobs: BlobEntry[] = []
  const pending = [stripTrailingSlash(dir)]
  for (;;) {
    const raw = pending.shift()
    if (raw === undefined) break
    const current = stripTrailingSlash(raw)
    let token: string | undefined
    do {
      const page = await blobStore.list({
        ...(current === '' ? {} : { path: current }),
        maxResults: WALK_PAGE_SIZE,
        ...(token !== undefined ? { continuationToken: token } : {}),
      }, signal)
      for (const entry of page.entries) {
        if (entry.kind === 'blob') blobs.push(entry)
        else pending.push(stripTrailingSlash(entry.path))
      }
      token = page.continuationToken
    } while (token !== undefined)
  }
  return blobs
}

/** Page size the walker requests so real listings paginate through tokens. */
export const WALK_PAGE_SIZE = 2

/** One resolved download unit. */
interface Source {
  readonly blob: string
  /** Suffix used when the caller supplies an explicit destination directory. */
  readonly relFromBase: string
  readonly data: Uint8Array
  readonly etag: string
}

/** Manifest payload produced alongside the files. */
export type PullManifest = PullOutcome['entries']

/**
 * Pull one remote blob or whole directory into the staging area. A non-empty
 * path is first read as a single object; `BLOB_NOT_FOUND` falls back to a
 * directory enumeration of that prefix.
 * @param blobStore - the mounted cloud-storage seam.
 * @param stageRoot - absolute local staging root.
 * @param path - remote blob path or directory.
 * @param destination - optional local directory inside the stage root; defaults to mirror the source layout.
 * @param caps - the configured download guard rails.
 * @param signal - cancellation forwarded to every seam call.
 * @returns pulled files, byte total, truncation flag, and manifest entries.
 */
export async function pullPath(
  blobStore: BlobStoreRuntime,
  stageRoot: string,
  path: string,
  destination: string | undefined,
  caps: PullCaps,
  signal?: AbortSignal,
): Promise<PullOutcome> {
  const pulledAt = new Date().toISOString()
  const files: PulledFile[] = []
  const manifestEntries: { [localRel: string]: { blob: string; etag: string; pulledAt: string } } = {}
  let totalBytes = 0

  const requestedDir = stripTrailingSlash(path)
  const sources = await resolveSources(blobStore, requestedDir, signal)
  const destinationDir = normalizeDestination(destination)

  for (const source of sources) {
    if (source.data.byteLength > caps.maxObjectBytes) {
      throw new Error(`object "${source.blob}" is ${source.data.byteLength} bytes, above the ${caps.maxObjectBytes}-byte pull limit`)
    }
    // Default staging mirrors the container layout; an explicit destination
    // relocates every pulled file below that directory instead.
    const localRel = destinationDir === undefined ? source.blob : joinRelative(destinationDir, source.relFromBase)
    await writeStaged(stageRoot, localRel, source.data)
    totalBytes += source.data.byteLength
    manifestEntries[localRel] = { blob: source.blob, etag: source.etag, pulledAt }
    files.push({ source: source.blob, destination: localRel, etag: source.etag })
    if (files.length >= caps.maxFiles || totalBytes > caps.maxTotalBytes) break
  }

  return {
    files,
    totalBytes,
    ...(sources.length > files.length ? { truncated: true as const } : {}),
    entries: manifestEntries,
  }
}

/** Resolve the pull target to either a single object or its full subtree. */
async function resolveSources(blobStore: BlobStoreRuntime, requestedDir: string, signal?: AbortSignal): Promise<Source[]> {
  if (requestedDir !== '') {
    try {
      const read = await blobStore.read(requestedDir, signal)
      return [{ blob: requestedDir, relFromBase: requestedDir.slice(requestedDir.lastIndexOf('/') + 1), data: read.data, etag: read.etag }]
    } catch (error) {
      const notFound = error instanceof BlobStoreError && error.code === 'BLOB_NOT_FOUND'
      if (!notFound) throw error
    }
  }
  // Directory pull (or a miss on the single-object read): enumerate the subtree.
  const tree = await listAllUnder(blobStore, requestedDir, signal)
  const prefix = requestedDir === '' ? '' : `${requestedDir}/`
  const sources: Source[] = []
  for (const entry of tree) {
    const relFromBase = prefix === '' || !entry.path.startsWith(prefix) ? entry.path : entry.path.slice(prefix.length)
    const read = await blobStore.read(entry.path, signal)
    sources.push({ blob: entry.path, relFromBase, data: read.data, etag: read.etag })
  }
  return sources
}

/** Join two slash-relative paths into one normalized relative path. */
function joinRelative(base: string, rel: string): string {
  return [...base.split('/'), ...rel.split('/')].filter(part => part !== '').join('/')
}

async function writeStaged(stageRoot: string, localRel: string, data: Uint8Array): Promise<void> {
  const target = join(stageRoot, ...localRel.split('/'))
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, data)
}

function stripTrailingSlash(path: string): string {
  return path.replace(/\/+$/, '')
}

/** Normalize an optional caller destination into a directory or `undefined`. */
function normalizeDestination(destination: string | undefined): string | undefined {
  if (destination === undefined || destination === '') return undefined
  return stripTrailingSlash(destination)
}
