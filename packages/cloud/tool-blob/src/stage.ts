/**
 * Local staging area for pulled cloud files plus the pull manifest that maps
 * each staged file back to its source blob and pull-time version token. The
 * manifest lives inside the staging directory, so it survives across turns and
 * sessions without extra session-log state; pushes consume it to guard remote
 * writes against concurrent cloud changes.
 * @module @gyaani/dsh-tool-blob/stage
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolExecution } from '@gyaani/dsh-tools'

/** Fixed directory name created inside the session workspace. */
export const STAGING_DIRNAME = '.dsh-cloud'

/** Manifest file stored at the staging root. */
export const MANIFEST_FILENAME = 'manifest.json'

/**
 * Which store a staged file came from. Only `blob-store` entries carry a `blob`
 * that `ctx.blobStore` can address, so only they may be pushed back; a
 * `knowledge-base` entry's `blob` is a storage URL reached through a signed URL
 * the host cannot re-mint. Absent means `blob-store`, so manifests written
 * before this field stay readable.
 */
export type ManifestOrigin = 'blob-store' | 'knowledge-base'

/** One staged file's reverse mapping, recorded at pull time. */
export interface ManifestEntry {
  /** Source blob path relative to the provider's configured root. */
  readonly blob: string
  /** Version token observed when the file was pulled or last pushed. */
  readonly etag: string
  /** ISO-8601 timestamp of the pull or push that recorded this entry. */
  readonly pulledAt: string
  /** Store this file came from; absent means `blob-store`. */
  readonly origin?: ManifestOrigin
}

/** Durable mapping from staged local paths to their cloud sources. */
export interface Manifest {
  readonly version: 1
  readonly entries: Readonly<Record<string, ManifestEntry>>
}

/** An empty manifest for a fresh staging directory. */
export function emptyManifest(): Manifest {
  return { version: 1, entries: {} }
}

/**
 * Resolve the staging root for one call: an explicitly configured absolute
 * directory wins; otherwise the caller's session workspace hosts `.dsh-cloud`.
 * @param configuredDir - the plugin's `stagingDir` config, when present.
 * @param exec - the tool execution supplying the optional agent session cwd.
 * @returns the absolute staging-root path.
 * @throws Error when neither a configured directory nor an agent cwd applies.
 */
export function resolveStageRoot(configuredDir: string | undefined, exec: ToolExecution): string {
  return resolveStageRootForWorkspace(configuredDir, exec.agent?.session.header.cwd)
}

/**
 * Resolve the staging root for one session workspace without depending on a
 * model-tool execution object.
 * @param configuredDir - the plugin's optional absolute staging root.
 * @param cwd - session workspace directory, when known.
 * @returns the absolute staging-root path.
 * @throws Error when no configured or session workspace directory is available.
 */
export function resolveStageRootForWorkspace(configuredDir: string | undefined, cwd: string | undefined): string {
  if (configuredDir !== undefined && configuredDir !== '') return configuredDir
  if (cwd !== undefined && cwd !== '') return join(cwd, STAGING_DIRNAME)
  throw new Error('cloud tools need either the tool-blob `stagingDir` config or a calling agent with a session workspace')
}

/** Read the manifest, tolerating a missing file on first use. */
export async function readManifest(stageRoot: string): Promise<Manifest> {
  try {
    return JSON.parse(await readFile(join(stageRoot, MANIFEST_FILENAME), 'utf8')) as Manifest
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return emptyManifest()
    throw error
  }
}

/** Persist the manifest after ensuring the staging directory exists. */
export async function writeManifest(stageRoot: string, manifest: Manifest): Promise<void> {
  await mkdir(stageRoot, { recursive: true })
  await writeFile(join(stageRoot, MANIFEST_FILENAME), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

/**
 * Validate one caller-supplied local path relative to the staging root.
 * Rejects backslashes and `.`/`..` segments so a push can never target outside
 * the staging directory.
 * @param path - caller path, absolute-inside-staging style (`''` = the root).
 * @returns the normalized relative path joined onto the stage root by callers.
 */
export function normalizeLocalPath(path: string): string {
  if (path.includes('\\')) throw new Error(`local path "${path}" must use "/" separators`)
  const parts = path.split('/').filter(part => part !== '')
  for (const part of parts) {
    if (part === '.' || part === '..') throw new Error(`local path "${path}" must not contain "." or ".." segments`)
  }
  return parts.join('/')
}
