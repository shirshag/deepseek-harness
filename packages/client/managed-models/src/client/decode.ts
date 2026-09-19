/**
 * Decoding for the two admin model endpoints.
 *
 * Strict by intention, and in one specific direction: every field the harness
 * *acts* on is checked here, and the sealed `connection` blob is checked only
 * for being a non-empty string, because the browser cannot open it and must
 * forward it byte for byte. Validating what it cannot read would be theatre;
 * validating what it forwards blindly would be worse.
 * @module @gyaani/dsh-client-managed-models/client/decode
 */

import type { PublishedModelRow, PublishedReasoning } from '@gyaani/dsh-api-remotes/client'
import type { ModelUsage } from './types.ts'

/** Unwrap the `{ success, message, data }` envelope both endpoints share. */
function envelope(body: unknown, endpoint: string): Record<string, unknown> {
  if (typeof body !== 'object' || body === null) {
    throw new Error(`managed-models: ${endpoint} did not answer with a JSON object`)
  }
  const outer = body as { success?: unknown; data?: unknown; message?: unknown }
  // `success` must be literally true, the same rule the access client applies:
  // a falsy-but-present body is an error report, not a payload.
  if (outer.success !== true) {
    const message = typeof outer.message === 'string' ? outer.message : 'no message'
    throw new Error(`managed-models: ${endpoint} reported failure: ${message}`)
  }
  if (typeof outer.data !== 'object' || outer.data === null) {
    throw new Error(`managed-models: ${endpoint} answered without a data object`)
  }
  return outer.data as Record<string, unknown>
}

/** Pull the `models` array out of a decoded envelope. */
function models(data: Record<string, unknown>, endpoint: string): readonly unknown[] {
  const list = data.models
  if (!Array.isArray(list)) throw new Error(`managed-models: ${endpoint} answered without a models array`)
  return list
}

/** A required non-empty string field. */
function text(source: Record<string, unknown>, field: string, endpoint: string): string {
  const value = source[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`managed-models: ${endpoint} returned a row with no usable "${field}"`)
  }
  return value
}

/** A required positive integer field. */
function count(source: Record<string, unknown>, field: string, id: string): number {
  const value = source[field]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`managed-models: route "${id}" has no usable "${field}"`)
  }
  return value
}

/** An optional finite number, or `undefined`. */
function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** An optional non-empty string, or `undefined`. */
function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * Decode `GET /v1/model-list` into the rows the host is handed.
 *
 * Rows are forwarded in the backend's own snake_case: translating here would
 * put a second spelling of the contract in the browser, and the host would
 * then have to translate back to validate. One spelling, one place.
 * @param body - the parsed response body.
 * @returns rows ready to publish.
 */
export function decodeModelList(body: unknown): PublishedModelRow[] {
  return models(envelope(body, '/v1/model-list'), '/v1/model-list').map((entry) => {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error('managed-models: /v1/model-list returned a non-object row')
    }
    const source = entry as Record<string, unknown>
    const id = text(source, 'id', '/v1/model-list')
    const reasoning = source.reasoning
    return {
      id,
      connection: text(source, 'connection', '/v1/model-list'),
      context_window: count(source, 'context_window', id),
      max_output_tokens: count(source, 'max_output_tokens', id),
      ...optionalText(source.display_name) === undefined ? {} : { display_name: source.display_name as string },
      ...optionalText(source.description) === undefined ? {} : { description: source.description as string },
      ...optionalNumber(source.connection_expires_at) === undefined
        ? {}
        : { connection_expires_at: source.connection_expires_at as number },
      ...Array.isArray(source.input_modalities)
        ? { input_modalities: source.input_modalities.filter((value): value is string => typeof value === 'string') }
        : {},
      ...typeof reasoning === 'object' && reasoning !== null
        ? { reasoning: decodeReasoning(reasoning as Record<string, unknown>, id) }
        : {},
      ...optionalNumber(source.sort_order) === undefined ? {} : { sort_order: source.sort_order as number },
      ...typeof source.enabled === 'boolean' ? { enabled: source.enabled } : {},
    }
  })
}

/** Decode one route's reasoning block. */
function decodeReasoning(source: Record<string, unknown>, id: string): PublishedReasoning {
  const efforts = source.efforts
  if (!Array.isArray(efforts)) {
    throw new Error(`managed-models: route "${id}" has a reasoning block with no efforts array`)
  }
  return {
    efforts: efforts.map((entry) => {
      if (typeof entry !== 'object' || entry === null) {
        throw new Error(`managed-models: route "${id}" has a non-object reasoning effort`)
      }
      const effort = entry as Record<string, unknown>
      return {
        id: text(effort, 'id', `/v1/model-list route "${id}"`),
        ...optionalText(effort.name) === undefined ? {} : { name: effort.name as string },
      }
    }),
    ...optionalText(source.default_effort) === undefined
      ? {}
      : { default_effort: source.default_effort as string },
  }
}

/**
 * Decode `GET /v1/model-usage`.
 *
 * `remaining_tokens` is taken as published rather than derived from the other
 * two: it is computed server-side and is the authoritative figure, and a
 * locally recomputed number would disagree with the admin console the moment
 * the backend changes how it counts.
 * @param body - the parsed response body.
 * @returns usage rows keyed by the same route id the model list uses.
 */
export function decodeModelUsage(body: unknown): ModelUsage[] {
  return models(envelope(body, '/v1/model-usage'), '/v1/model-usage').map((entry) => {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error('managed-models: /v1/model-usage returned a non-object row')
    }
    const source = entry as Record<string, unknown>
    return {
      id: text(source, 'id', '/v1/model-usage'),
      tokenLimit: optionalNumber(source.token_limit) ?? 0,
      usedTokens: optionalNumber(source.used_tokens) ?? 0,
      remainingTokens: optionalNumber(source.remaining_tokens) ?? 0,
      ...optionalText(source.period_end) === undefined ? {} : { periodEnd: source.period_end as string },
    }
  })
}
