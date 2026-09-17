/** Cloud workspace domain schemas for the fetch carrier. */

import { z } from 'zod'
import type { RequestPayload, ResponseValue } from './rpc-map.ts'
import type { Wire } from './rpc.schema.ts'
import { sessionIdSchema } from './sessions.schema.ts'
import type { CloudEntry } from './cloud.ts'

/** Cloud listing entry sent to the browser. */
export const cloudEntrySchema = z.object({
  kind: z.union([z.literal('blob'), z.literal('prefix')]),
  path: z.string(),
  size: z.number().optional(),
  lastModified: z.string().optional(),
}) satisfies z.ZodType<Wire<CloudEntry>>

/** cloud.list request. */
export const cloudListRequestSchema = z.object({
  sessionId: sessionIdSchema,
  path: z.string().optional(),
  maxResults: z.number().int().min(1).max(500).optional(),
  continuationToken: z.string().optional(),
}) satisfies z.ZodType<Wire<RequestPayload<'cloud.list'>>>

/** cloud.list response. */
export const cloudListValueSchema = z.object({
  entries: z.array(cloudEntrySchema),
  continuationToken: z.string().optional(),
}) satisfies z.ZodType<Wire<ResponseValue<'cloud.list'>>>

/** cloud.download request. */
export const cloudDownloadRequestSchema = z.object({
  sessionId: sessionIdSchema,
  path: z.string().min(1),
}) satisfies z.ZodType<Wire<RequestPayload<'cloud.download'>>>

/** cloud.download response. */
export const cloudDownloadValueSchema = z.object({
  files: z.array(z.object({ source: z.string(), destination: z.string() })),
  totalBytes: z.number(),
  truncated: z.boolean().optional(),
}) satisfies z.ZodType<Wire<ResponseValue<'cloud.download'>>>

/** cloud.staged request. */
export const cloudStagedRequestSchema = z.object({
  sessionId: sessionIdSchema,
}) satisfies z.ZodType<Wire<RequestPayload<'cloud.staged'>>>

/** cloud.staged response. */
export const cloudStagedValueSchema = z.object({
  files: z.array(z.object({ source: z.string(), destination: z.string() })),
}) satisfies z.ZodType<Wire<ResponseValue<'cloud.staged'>>>

/**
 * cloud.stageSignedUrl request. The bounds here only keep absurd values off the
 * wire; the host separately validates the URL against its storage-host
 * allowlist, since a signed URL is a bearer capability.
 */
export const cloudStageSignedUrlRequestSchema = z.object({
  sessionId: sessionIdSchema,
  url: z.string().min(1).max(4096),
  kbId: z.string().min(1).max(256),
  docId: z.string().min(1).max(256),
  fileName: z.string().min(1).max(256),
}) satisfies z.ZodType<Wire<RequestPayload<'cloud.stageSignedUrl'>>>

/** cloud.stageSignedUrl response. */
export const cloudStageSignedUrlValueSchema = z.object({
  files: z.array(z.object({ source: z.string(), destination: z.string() })),
  totalBytes: z.number(),
}) satisfies z.ZodType<Wire<ResponseValue<'cloud.stageSignedUrl'>>>
