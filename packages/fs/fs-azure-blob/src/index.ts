/**
 * Public surface of the Azure Blob filesystem backend. Mount
 * {@link AzureBlobFileSystem} through `ctx.plugin(...)` in place of a local or
 * sandboxed backend; the Service mounts itself as `ctx.fs`.
 * @module @gyaani/dsh-fs-azure-blob
 */

export {
  AzureBlobFileSystem,
  Config,
  BLOB_API_VERSION,
  applyLiteral,
  decodeUtf8,
  call,
  requireOk,
  requiredHeader,
  listPrefixFor,
  toKey,
  virtualVersion,
  isDirectChild,
  parseListing,
} from './provider.ts'
export { FsError, FsTargetKey, FsVersion } from '@gyaani/dsh-fs'
export type { BlobTarget, Conditions, FetchLike, RawEntry, RawListing } from './provider.ts'
export type {
  FsDirEntry,
  FsEditOutcome,
  FsEditRequest,
  FsErrorCode,
  FsInfo,
  FsObservation,
  FsPathInfo,
  FsTarget,
  FsWriteIntent,
  FsWriteOutcome,
} from '@gyaani/dsh-fs'

import { AzureBlobFileSystem } from './provider.ts'
export default AzureBlobFileSystem
