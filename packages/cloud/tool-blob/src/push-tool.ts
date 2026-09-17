/**
 * The model-facing `cloud_push` tool: store one staged file back to its source
 * blob (guarded by the pull-time version token) or to an explicitly named
 * remote path. Conflicts surface as actionable error results instead of silent
 * overwrites.
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@gyaani/cordis'
import { defineTool } from '@gyaani/dsh-tools'
import type { GenericCallView } from '@gyaani/dsh-tools'
import { BlobStoreError } from '@gyaani/dsh-blob-store'
import type {} from '@gyaani/dsh-system-prompt'
import {
  normalizeLocalPath,
  readManifest,
  resolveStageRoot,
  writeManifest,
} from './stage.ts'
import type { ManifestOrigin } from './stage.ts'

/** Resolved push configuration. */
export interface PushToolOptions {
  /** Absolute staging root override; derived from the session cwd when omitted. */
  readonly stagingDir?: string
}

/** Canonical result DTO for `cloud_push`. */
export interface PushValue {
  /** Remote blob path that received the content. */
  readonly blob: string
  /** `"create"` or `"update"` as reported by the seam. */
  readonly operation: string
  /** Version token after the write; recorded in the manifest for later pushes. */
  readonly etag: string
  /** Byte size of the pushed content. */
  readonly bytes: number
}

/**
 * Validate caller input beyond the schema DSL and resolve the push target:
 * a manifest entry maps the local path to its guarded source; without one, a
 * `remotePath` argument is required.
 * @param args - schema-validated arguments.
 * @param manifestEntries - the staging directory's pull manifest entries.
 * @returns the local relative path, the target blob path, and the intent guard.
 */
export function parsePushArgs(
  args: { path: string; remotePath?: string; force?: boolean },
  manifestEntries: Readonly<Record<string, { blob: string; etag: string; origin?: ManifestOrigin }>>,
): { localRel: string; blobPath: string; guardedEtag: string | undefined } {
  if (args.path.trim().length === 0) throw new Error('path must be a non-empty string')
  const localRel = normalizeLocalPath(args.path)
  const entry = manifestEntries[localRel]
  const remotePath = args.remotePath?.trim()
  if (remotePath === undefined || remotePath === '') {
    if (entry === undefined) {
      throw new Error(`"${args.path}" was not pulled in this staging area; pass remotePath to push it to an explicit cloud path`)
    }
    if (entry.origin === 'knowledge-base') {
      throw new Error(`"${args.path}" came from the Knowledge Base, which this tool cannot write back to; pass remotePath to publish it to an explicit cloud path instead`)
    }
    // Pushing back to the recorded source: the pull-time token guards unless forced.
    return { localRel, blobPath: entry.blob, ...(args.force === true ? { guardedEtag: undefined } : { guardedEtag: entry.etag }) }
  }
  // An explicit destination is a deliberate placement, so it publishes unguarded.
  return { localRel, blobPath: remotePath, guardedEtag: undefined }
}

/** Render one push outcome as text for the model. */
export function formatPushOutput(value: PushValue): string {
  return `${value.operation === 'create' ? 'Created' : 'Updated'} cloud object ${value.blob} (${value.bytes} bytes, version ${value.etag}).`
}

/** Pending-call presentation: a write card titled by the staged file. */
export function presentPushCall(args: { path: string }): GenericCallView {
  return { card: 'generic', title: `cloud_push ${args.path}`, kind: 'read', locations: [{ path: args.path }] }
}

/**
 * Register the `cloud_push` tool.
 * @param ctx - context whose tools registry receives the registration.
 * @param options - resolved staging location.
 */
export function applyPushTool(ctx: Context, options: PushToolOptions): void {
  ctx.tools.register(defineTool({
    name: 'cloud_push',
    description: 'Upload one staged file back to cloud storage. Files pulled with cloud_push detect concurrent remote changes; force:true overwrites unconditionally.',
    parameters: {
      path: { type: 'string', required: true, description: 'Local file path inside the staging area (.dsh-cloud).' },
      remotePath: { type: 'string', description: 'Explicit destination blob path when the file has no pull record.' },
      force: { type: 'boolean', description: 'Overwrite even when the remote changed since the pull.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          blob: { type: 'string', required: true },
          operation: { type: 'string', required: true },
          etag: { type: 'string', required: true },
          bytes: { type: 'number', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: formatPushOutput(value) }],
    },
    async execute(args, exec) {
      const stageRoot = resolveStageRoot(options.stagingDir, exec)
      const manifest = await readManifest(stageRoot)
      const { localRel, blobPath, guardedEtag } = parsePushArgs(args, manifest.entries)
      const absolute = join(stageRoot, ...localRel.split('/').filter(part => part !== ''))
      let data: Uint8Array
      try {
        data = new Uint8Array(await readFile(absolute))
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          throw new Error(`local file "${absolute}" does not exist in the staging area`)
        }
        throw error
      }
      try {
        const outcome = await ctx.blobStore.write(
          {
            path: blobPath,
            data,
            ...(guardedEtag === undefined ? {} : { intent: { kind: 'replaceIfVersion' as const, etag: guardedEtag } }),
          },
          exec.signal,
        )
        await writeManifest(stageRoot, {
          version: 1,
          entries: { ...manifest.entries, [localRel]: { blob: blobPath, etag: outcome.etag, pulledAt: new Date().toISOString() } },
        })
        return { blob: blobPath, operation: outcome.operation, etag: outcome.etag, bytes: data.byteLength }
      } catch (error) {
        if (error instanceof BlobStoreError && error.code === 'BLOB_CONFLICT') {
          throw new Error(`cloud object "${blobPath}" changed since it was pulled; re-run cloud_pull to inspect, or retry with force:true`)
        }
        throw error
      }
    },
    presentCall: presentPushCall,
  }))
}
