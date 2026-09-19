/**
 * Row validation and the row-to-profile mapping: one published admin row
 * becomes one pi-ai provider profile carrying exactly one model.
 *
 * Every check here is loud. A published route the harness cannot express is a
 * misconfiguration on the admin side, and the user's only symptom would
 * otherwise be a model missing from the picker with no reason given
 * anywhere.
 * @module @gyaani/dsh-llm-managed/rows
 */

import { MODALITIES, THINKING_LEVELS } from '@gyaani/dsh-llm-pi-ai'
import type {
  ModelThinkingLevel,
  PiAiModality,
  PiAiProviderProfile,
  PiAiReasoningEfforts,
} from '@gyaani/dsh-llm-pi-ai'
import type { ManagedConnection } from './connection.ts'
import type { ManagedModelRow, ManagedReasoning, ManagedReasoningEffort } from './types.ts'

/** Levels as a lookup, so an unknown effort id is rejected by name. */
const LEVELS = new Set<string>(THINKING_LEVELS)
/** Modalities as a lookup, for the same reason. */
const MODALITY_SET = new Set<string>(MODALITIES)

/** Reject a non-positive or fractional capacity, naming the route and field. */
function requirePositiveInteger(value: unknown, id: string, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`llm-managed: route "${id}" ${field} must be a positive integer`)
  }
  return value
}

/**
 * Translate the published reasoning block into pi-ai's effort dict.
 *
 * `off` maps to `null`, pi-ai's spelling for "this level is the absence of a
 * reasoning parameter"; every other level sends its own id as the wire value,
 * which is what the contract means by an effort id the endpoint accepts.
 *
 * An **empty** block — `{ efforts: [], default_effort: '' }` — reads as a
 * non-reasoning route, identically to an absent one. An earlier revision
 * refused it, on the theory that a block with nothing in it was a truncated
 * one. The reference Gyaani Admin backend then turned out to emit exactly
 * that shape for every non-reasoning model, and because `publish` stages the
 * whole route set before committing, one such row failed the entire publish
 * and the user saw no models at all. An empty list is not ambiguous about
 * what it means, and the loud-failure rule is for routes the harness cannot
 * express, not for ones it can express as "does not reason".
 * @param reasoning - the published block, or `undefined` for a non-reasoning route.
 * @param id - route key, for error messages.
 * @returns the effort dict and default level, or `undefined` when the route does not reason.
 */
export function resolveReasoning(
  reasoning: ManagedReasoning | undefined,
  id: string,
): { efforts: PiAiReasoningEfforts; default?: ModelThinkingLevel } | undefined {
  if (reasoning === undefined) return undefined
  // Read through the declared type rather than `Array.isArray`, which widens
  // a readonly list to `any[]` and loses every member's type.
  const published: readonly ManagedReasoningEffort[] = reasoning.efforts
  if (published.length === 0) return undefined
  const efforts: PiAiReasoningEfforts = {}
  for (const effort of published) {
    if (!LEVELS.has(effort.id)) {
      throw new Error(
        `llm-managed: route "${id}" publishes reasoning effort "${effort.id}",`
        + ` which is not one of ${THINKING_LEVELS.join(', ')}`,
      )
    }
    const level = effort.id as ModelThinkingLevel
    efforts[level] = level === 'off' ? null : level
  }
  // The backend spells "no default" as an empty string rather than by omitting
  // the field, so both mean the same thing here. `''` is never a valid level,
  // so accepting it costs no real default.
  const configured = reasoning.default_effort
  if (configured === undefined || configured === '') return { efforts }
  if (!(configured in efforts)) {
    throw new Error(
      `llm-managed: route "${id}" names default effort "${configured}", which it does not publish as an effort`,
    )
  }
  return { efforts, default: configured as ModelThinkingLevel }
}

/** Validate the published modality list, or `undefined` to take pi-ai's text default. */
function resolveModalities(input: readonly string[] | undefined, id: string): PiAiModality[] | undefined {
  if (input === undefined) return undefined
  if (input.length === 0) {
    throw new Error(
      `llm-managed: route "${id}" publishes an empty input_modalities;`
      + ' omit the field to accept text, since a route accepting nothing could serve no request',
    )
  }
  const declared: PiAiModality[] = []
  for (const modality of input) {
    if (!MODALITY_SET.has(modality)) {
      throw new Error(
        `llm-managed: route "${id}" publishes input modality "${modality}",`
        + ` which is not one of ${MODALITIES.join(', ')}`,
      )
    }
    declared.push(modality as PiAiModality)
  }
  return declared
}

/**
 * Build the pi-ai profile for one published route.
 *
 * The route carries exactly one model, whose id is the upstream model from
 * the sealed blob because that is the id pi-ai puts on the wire. The route
 * key stays the admin's stable `id`, so the session log records the admin's
 * identifier rather than the upstream one.
 *
 * No `apiKeyEnv` is set. Naming a credential reference would send the token
 * through `ctx.credentials`, whose only production provider writes to disk;
 * the registry resolves it from memory instead.
 * @param row - the published row, already known to be enabled.
 * @param connection - the opened sealed connection for that row.
 * @returns the profile to hand `resolveProfiles`.
 */
export function toProfile(row: ManagedModelRow, connection: ManagedConnection): PiAiProviderProfile {
  const displayName = row.display_name !== undefined && row.display_name.length > 0 ? row.display_name : row.id
  const contextWindow = requirePositiveInteger(row.context_window, row.id, 'context_window')
  const maxTokens = requirePositiveInteger(row.max_output_tokens, row.id, 'max_output_tokens')
  const reasoning = resolveReasoning(row.reasoning, row.id)
  const input = resolveModalities(row.input_modalities, row.id)
  return {
    displayName,
    api: connection.api,
    baseURL: connection.endpoint,
    ...reasoning?.default === undefined ? {} : { reasoning: reasoning.default },
    models: [{
      id: connection.model,
      name: displayName,
      contextWindow,
      maxTokens,
      ...input === undefined ? {} : { input },
      // `false` is pi-ai's explicit "does not reason", which is what an absent
      // or empty published block means. Leaving it unset would inherit whatever
      // the installed catalog happens to say about a same-named model.
      reasoningEfforts: reasoning === undefined ? false : reasoning.efforts,
    }],
  }
}

/** Route keys in the order the picker should show them: `sort_order`, then id. */
export function sortRows(rows: readonly ManagedModelRow[]): ManagedModelRow[] {
  return [...rows].sort((left, right) => {
    const leftOrder = left.sort_order ?? Number.MAX_SAFE_INTEGER
    const rightOrder = right.sort_order ?? Number.MAX_SAFE_INTEGER
    return leftOrder === rightOrder ? left.id.localeCompare(right.id) : leftOrder - rightOrder
  })
}
