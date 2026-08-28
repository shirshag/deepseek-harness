/**
 * The model-facing `cloud_ls` tool: one directory level of the mounted cloud
 * store. Execution goes through `ctx.blobStore`; this module owns only the
 * schema, argument clamps, and formatting.
 */

import type { Context } from '@gyaani/cordis'
import { defineTool } from '@gyaani/dsh-tools'
import type { GenericCallView } from '@gyaani/dsh-tools'
import type {} from '@gyaani/dsh-system-prompt'

/** Hard clamp on the caller-supplied page size; the product owns context bounds. */
export const LS_MAX_RESULTS = 1000

/** Canonical result DTO for `cloud_ls` (schema-inferred shape the renderer receives). */
export interface LsValue {
  readonly entries: readonly {
    /** `"blob"` or `"prefix"` as declared by the seam. */
    readonly kind: string
    readonly path: string
    readonly size?: number
    readonly etag?: string
    readonly lastModified?: string
  }[]
  readonly continuationToken?: string
}

/** Accept and clamp the arguments schema-validated `cloud_ls` receives. */
export interface LsArgs {
  readonly path?: string
  readonly maxResults?: number
  readonly continuationToken?: string
}

/**
 * Validate value constraints the schema DSL cannot express: a non-negative
 * `maxResults` within the hard clamp.
 * @param args - schema-validated arguments.
 * @returns the accepted arguments with the clamp applied.
 */
export function parseLsArgs(args: LsArgs): LsArgs {
  if (args.maxResults !== undefined && (!Number.isInteger(args.maxResults) || args.maxResults < 1 || args.maxResults > LS_MAX_RESULTS)) {
    throw new Error(`maxResults must be an integer from 1 through ${LS_MAX_RESULTS}`)
  }
  return args
}

/** Render one listing page as text for the model. */
export function formatLsOutput(value: LsValue): string {
  if (value.entries.length === 0) return 'No entries at this location.'
  const lines = value.entries.map((entry) => {
    if (entry.kind === 'prefix') return `- ${entry.path} (directory)`
    const meta: string[] = []
    if (entry.size !== undefined) meta.push(`${entry.size} bytes`)
    if (entry.lastModified !== undefined) meta.push(entry.lastModified)
    const suffix = meta.length > 0 ? ` — ${meta.join(', ')}` : ''
    return `- ${entry.path}${suffix}`
  })
  const parts = [lines.join('\n')]
  if (value.continuationToken !== undefined) {
    parts.push(`More entries exist. Pass continuationToken: ${JSON.stringify(value.continuationToken)} to fetch the next page.`)
  }
  return parts.join('\n\n')
}

/** Pending-call presentation: a discovery card titled by the requested directory. */
export function presentLsCall(args: { path?: string }): GenericCallView {
  return { card: 'generic', title: `cloud_ls ${args.path ?? '/'}`, kind: 'search', rawInput: args.path ?? '/' }
}

/**
 * Register the `cloud_ls` tool.
 * @param ctx - context whose tools registry receives the registration.
 */
export function applyLsTool(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'cloud_ls',
    description: 'List one directory level of the mounted cloud object storage. Returns blob entries with sizes and subdirectory prefixes.',
    parameters: {
      path: { type: 'string', description: 'Directory to list relative to the configured root. Omit for the root.' },
      maxResults: { type: 'number', description: `Page bound, 1 through ${LS_MAX_RESULTS}.` },
      continuationToken: { type: 'string', description: 'Token from a previous page when more entries exist.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          entries: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: { type: 'string', required: true },
                path: { type: 'string', required: true },
                size: { type: 'number' },
                etag: { type: 'string' },
                lastModified: { type: 'string' },
              },
            },
          },
          continuationToken: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: formatLsOutput(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const input = parseLsArgs(args)
      const page = await ctx.blobStore.list(
        {
          ...(input.path !== undefined ? { path: input.path } : {}),
          ...(input.maxResults !== undefined ? { maxResults: input.maxResults } : {}),
          ...(input.continuationToken !== undefined ? { continuationToken: input.continuationToken } : {}),
        },
        exec.signal,
      )
      return {
        entries: page.entries.map(entry => ({
          kind: entry.kind,
          path: entry.path,
          ...(entry.size !== undefined ? { size: entry.size } : {}),
          ...(entry.etag !== undefined ? { etag: entry.etag } : {}),
          ...(entry.lastModified !== undefined ? { lastModified: entry.lastModified } : {}),
        })),
        ...(page.continuationToken !== undefined ? { continuationToken: page.continuationToken } : {}),
      }
    },
    presentCall: presentLsCall,
  }))
}
