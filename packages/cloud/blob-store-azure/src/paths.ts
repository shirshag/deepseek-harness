/**
 * Path validation and scope containment for the Azure Blob provider. Caller
 * paths are relative to the configured root (container root or `prefix` scope);
 * storage keys are the real object names inside the container. Containment is a
 * security invariant: a caller path can never escape the configured prefix.
 * @module @gyaani/dsh-blob-store-azure/paths
 */

import { BlobStoreError } from '@gyaani/dsh-blob-store'

/** Split a slash-separated path into its non-empty segments. */
function segments(path: string): string[] {
  return path.split('/').filter(segment => segment !== '')
}

/**
 * Validate one caller-relative path and map it onto its container storage key
 * under `scopePrefix`.
 * @param scopePrefix - the configured containment prefix (`''` = whole container).
 * @param path - caller path relative to the configured root.
 * @returns the storage key of the target object.
 * @throws BlobStoreError `BLOB_INVALID_PATH` for backslashes, `.`/`..` segments,
 * or an empty result — an escaping or self-empty path is rejected, never cleaned up.
 */
export function objectKey(scopePrefix: string, path: string): string {
  const callerParts = validate(path)
  if (callerParts.length === 0) throw invalid('Blob path must not be empty.')
  return [...segments(scopePrefix), ...callerParts].join('/')
}

/**
 * Validate one caller-relative directory and map it onto a listing prefix under
 * `scopePrefix`. Unlike {@link objectKey}, the empty path is the valid root.
 * @param scopePrefix - the configured containment prefix (`''` = whole container).
 * @param path - caller directory relative to the configured root.
 * @returns the storage prefix to list, ending with `/` unless it is empty.
 */
export function directoryPrefix(scopePrefix: string, path: string): string {
  const parts = [...segments(scopePrefix), ...validate(path)]
  if (parts.length === 0) return ''
  return `${parts.join('/')}/`
}

/**
 * Project a backend-reported blob or prefix name back onto a caller-relative
 * path. A name outside the configured scope indicates a provider defect (the
 * service returned data the configuration cannot address) and fails loud
 * instead of leaking out-of-scope entries.
 * @param scopePrefix - the configured containment prefix (`''` = whole container).
 * @param name - backend-reported full name inside the container.
 * @returns the same name expressed relative to the configured root.
 * @throws BlobStoreError `BLOB_PROVIDER_ERROR` when the name escapes the scope.
 */
export function rootRelative(scopePrefix: string, name: string): string {
  const scopeParts = segments(scopePrefix)
  if (scopeParts.length === 0) return name
  const scopeKey = `${scopeParts.join('/')}/`
  if (!name.startsWith(scopeKey)) {
    throw new BlobStoreError(`listed entry "${name}" escaped the configured prefix "${scopeKey}"`, 'BLOB_PROVIDER_ERROR')
  }
  return name.slice(scopeKey.length)
}

/** Validate one caller path segment list; throws on traversal and separators. */
function validate(path: string): string[] {
  if (path.includes('\\')) throw invalid(`Blob path "${path}" must use "/" separators.`)
  const parts = segments(path)
  for (const part of parts) {
    if (part === '.' || part === '..') throw invalid(`Blob path "${path}" must not contain "." or ".." segments.`)
  }
  return parts
}

/** Build the single invalid-path error every rejection raises. */
function invalid(message: string): BlobStoreError {
  return new BlobStoreError(message, 'BLOB_INVALID_PATH')
}
