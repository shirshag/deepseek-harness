/**
 * models domain zod schemas (names derived from map keys:
 * modelsPublishRequestSchema / modelsPublishValueSchema / …).
 *
 * The bounds here are transport hygiene, not policy: the host validates the
 * shape so a malformed payload fails as `bad-request` before reaching the
 * registry, and the registry still judges everything the wire cannot — that
 * a sealed blob opens, that an effort id is a real thinking level, that a
 * route key is unique.
 */

import { z } from 'zod'
import type { RequestPayload, ResponseValue } from './rpc-map.ts'
import type { Wire } from './rpc.schema.ts'
import type { PublishedModelRow, PublishedModelView, PublishedReasoning } from './models.ts'

/** Upper bound on one published route set; far above any real roster. */
const MAX_PUBLISHED_MODELS = 256
/** Upper bound on one sealed blob; a route's envelope is ~200 bytes. */
const MAX_CONNECTION_CHARS = 8192

/** One selectable reasoning effort. */
export const publishedReasoningEffortSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().max(200).optional(),
})

/**
 * The reasoning block of one published route.
 *
 * An empty `efforts` list and an empty `default_effort` both pass: the
 * reference backend publishes `{ efforts: [], default_effort: '' }` for every
 * non-reasoning model rather than omitting the block, and the registry reads
 * that as "does not reason". A `min(1)` on `default_effort` refused the whole
 * publish here, at the wire boundary, before the registry could interpret it.
 */
export const publishedReasoningSchema = z.object({
  efforts: z.array(publishedReasoningEffortSchema).max(16),
  default_effort: z.string().max(64).optional(),
}) satisfies z.ZodType<Wire<PublishedReasoning>>

/** One published route as the admin backend spells it. */
export const publishedModelRowSchema = z.object({
  id: z.string().min(1).max(200),
  display_name: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  connection: z.string().min(1).max(MAX_CONNECTION_CHARS),
  connection_expires_at: z.number().int().nonnegative().optional(),
  context_window: z.number().int().positive(),
  max_output_tokens: z.number().int().positive(),
  // Left as a bounded string list rather than an enum: the modality
  // vocabulary lives in the adapter, and the registry rejects an unknown one
  // by name. Enumerating it twice would drift.
  input_modalities: z.array(z.string().min(1).max(32)).max(8).optional(),
  reasoning: publishedReasoningSchema.optional(),
  sort_order: z.number().int().optional(),
  enabled: z.boolean().optional(),
}) satisfies z.ZodType<Wire<PublishedModelRow>>

/** Secret-free view of one registered route. */
export const publishedModelViewSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  enabled: z.boolean(),
  expiresAt: z.number().optional(),
}) satisfies z.ZodType<Wire<PublishedModelView>>

/** models.publish request payload: the one direction a sealed blob crosses this wire. */
export const modelsPublishRequestSchema = z.object({
  models: z.array(publishedModelRowSchema).max(MAX_PUBLISHED_MODELS),
}) satisfies z.ZodType<Wire<RequestPayload<'models.publish'>>>

/** models.publish response value. */
export const modelsPublishValueSchema = z.object({
  models: z.array(publishedModelViewSchema),
}) satisfies z.ZodType<Wire<ResponseValue<'models.publish'>>>

/** models.published request payload. */
export const modelsPublishedRequestSchema = z.object({}) satisfies z.ZodType<Wire<RequestPayload<'models.published'>>>

/** models.published response value. */
export const modelsPublishedValueSchema = z.object({
  models: z.array(publishedModelViewSchema),
}) satisfies z.ZodType<Wire<ResponseValue<'models.published'>>>
