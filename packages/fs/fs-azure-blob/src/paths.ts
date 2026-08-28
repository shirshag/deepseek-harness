/**
 * Caller-path validation and containment for the blob filesystem backend. The
 * execution world is the configured scope prefix; caller-relative paths map
 * onto container keys below it and never escape.
 * @module @gyaani/dsh-fs-azure-blob/paths
 */

import { FsError } from '@gyaani/dsh-fs'

/** Split on slashes dropping empties. */
function parts(path: string): string[] {
  return path.split('/').filter(part => part !== '')
}

/**
 * Map one caller path onto its storage key below `scopePrefix`, resolving
 * relative paths against `cwd` (both relative to the scope root).
 * @param scopePrefix - configured containment prefix (`''` = whole container).
 * @param cwd - default base for relative caller paths (`''` = scope root).
 * @param path - the caller path (leading `/` tolerated).
 * @returns the storage key of the object or directory prefix (no trailing slash).
 */
export function toKey(scopePrefix: string, cwd: string | undefined, path: string): string {
  const scopeParts = parts(scopePrefix)
  const callerParts = validate(path)
  const base = cwd === undefined || cwd === '' ? [] : validated(cwd)
  return [...scopeParts, ...base, ...callerParts].join('/')
}

function validate(path: string): string[] {
  if (path.includes('\\')) throw invalid(`"${path}" must use "/" separators`)
  const segments = parts(path)
  for (const segment of segments) {
    if (segment === '..') throw new FsError(`"${path}" escapes the mounted cloud workspace`, 'FS_SANDBOX_DENIED')
    if (segment === '.') throw invalid(`"${path}" must not contain "." segments`)
  }
  return segments
}

function validated(path: string): string[] {
  if (path.includes('\\')) throw invalid('cwd must use "/" separators')
  return parts(path)
}

/** True when one storage key sits directly inside the directory prefix (`''` = scope root). */
export function isDirectChild(dirPrefix: string, key: string): boolean {
  if (!key.startsWith(dirPrefix)) return false
  return !key.slice(dirPrefix.length).includes('/')
}

/** Common-prefix form for listing: trailing slash except at the scope root. */
export function listPrefixFor(key: string): string {
  return key === '' ? '' : `${key}/`
}

/** Build a deterministic synthetic version token for virtual directories. */
export function virtualVersion(key: string): string {
  return `virtual:${key}`
}

function invalid(message: string): FsError {
  return new FsError(message, 'FS_NOT_FOUND')
}
