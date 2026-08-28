/**
 * The model-facing `cloud_pull` tool: download one blob or a whole remote
 * directory into the session's staging area so every local tool (read, edit,
 * glob, grep, bash) can work on the copies. Owns schema, caps, formatting, and
 * manifest bookkeeping; transport stays inside `ctx.blobStore`.
 */

import type { Context } from '@gyaani/cordis'
import { defineTool } from '@gyaani/dsh-tools'
import type { GenericCallView } from '@gyaani/dsh-tools'
import type {} from '@gyaani/dsh-system-prompt'
import { pullPath } from './pull.ts'
import {
  normalizeLocalPath,
  readManifest,
  resolveStageRoot,
  writeManifest,
} from './stage.ts'

/** Resolved per-composition pull configuration. */
export interface PullToolOptions {
  /** Absolute staging root override; derived from the session cwd when omitted. */
  readonly stagingDir?: string
  readonly maxObjectBytes: number
  readonly maxFiles: number
  readonly maxTotalBytes: number
}

/** Canonical result DTO for `cloud_pull`. */
export interface PullValue {
  readonly files: readonly { source: string; destination: string }[]
  readonly stageRoot: string
  readonly totalBytes: number
  /** True when the file or byte cap stopped enumeration early. */
  readonly truncated?: boolean
}

/** Validate caller paths and cross-field rules beyond the schema DSL. */
export function parsePullArgs(args: { path: string; destination?: string }): { path: string; destination?: string } {
  if (args.path.trim().length === 0) throw new Error('path must be a non-empty string')
  return args
}

/** Render one pull outcome as text for the model. */
export function formatPullOutput(value: PullValue): string {
  const lines = value.files.map(file => `- ${file.source} → ${file.destination} (${value.stageRoot}/${file.destination})`)
  const parts = [
    `Pulled ${value.files.length} file(s), ${value.totalBytes} bytes total.`,
    ...lines,
    ...(value.truncated === undefined ? [] : ['(Stopped at the configured pull limit; call again or narrow the path for more.)']),
    'Edit the staged copies with the ordinary file tools; push changes back with cloud_push.',
  ]
  return parts.join('\n')
}

/** Pending-call presentation: a read card titled by the requested source. */
export function presentPullCall(args: { path: string }): GenericCallView {
  return { card: 'generic', title: `cloud_pull ${args.path}`, kind: 'read', locations: [{ path: args.path }] }
}

/**
 * Register the `cloud_pull` tool.
 * @param ctx - context whose tools registry receives the registration.
 * @param options - resolved staging location and guard rails.
 */
export function applyPullTool(ctx: Context, options: PullToolOptions): void {
  ctx.tools.register(defineTool({
    name: 'cloud_pull',
    description: 'Download one cloud blob or an entire remote directory into the local workspace staging area (.dsh-cloud) so the ordinary file tools and bash can operate on it.',
    parameters: {
      path: { type: 'string', required: true, description: 'Remote blob path or directory relative to the configured cloud root.' },
      destination: { type: 'string', description: 'Local directory under the staging area to place files in; defaults to mirroring the source layout.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          files: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                source: { type: 'string', required: true },
                destination: { type: 'string', required: true },
              },
            },
          },
          stageRoot: { type: 'string', required: true },
          totalBytes: { type: 'number', required: true },
          truncated: { type: 'boolean' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: formatPullOutput(value) }],
    },
    async execute(args, exec) {
      parsePullArgs(args)
      const stageRoot = resolveStageRoot(options.stagingDir, exec)
      const outcome = await pullPath(
        ctx.blobStore,
        stageRoot,
        args.path,
        args.destination !== undefined ? normalizeLocalPath(args.destination) : undefined,
        {
          maxObjectBytes: options.maxObjectBytes,
          maxFiles: options.maxFiles,
          maxTotalBytes: options.maxTotalBytes,
        },
        exec.signal,
      )
      if (outcome.files.length > 0) {
        const manifest = await readManifest(stageRoot)
        await writeManifest(stageRoot, {
          version: 1,
          entries: { ...manifest.entries, ...outcome.entries },
        })
      }
      return {
        files: outcome.files.map(file => ({ source: file.source, destination: file.destination })),
        stageRoot,
        totalBytes: outcome.totalBytes,
        ...(outcome.truncated === undefined ? {} : { truncated: true }),
      }
    },
    presentCall: presentPullCall,
  }))
}
