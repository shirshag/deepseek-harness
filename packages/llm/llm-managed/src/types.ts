/**
 * Wire and public types for admin-supplied model routes.
 * @module @gyaani/dsh-llm-managed/types
 */

/** One selectable reasoning effort as the admin backend publishes it. */
export interface ManagedReasoningEffort {
  /**
   * The effort's id. It is both the harness thinking level and the wire value
   * sent to the endpoint, so it must be one of pi-ai's levels — `off`,
   * `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. Anything else is
   * refused rather than dropped, because silently discarding an effort would
   * present the user a model that reasons less than the admin configured.
   */
  id: string
  /** Label shown in the picker; defaults to the id. */
  name?: string
}

/**
 * The reasoning block of one published route.
 *
 * An empty block — `{ efforts: [], default_effort: '' }` — declares a
 * non-reasoning route, identically to omitting the block. The reference
 * backend publishes that shape rather than omitting the field.
 */
export interface ManagedReasoning {
  /** Selectable efforts, in the order the picker should show them; empty means the route does not reason. */
  efforts: readonly ManagedReasoningEffort[]
  /** Effort used when a request names none. Must appear in {@link efforts}; `''` means none is nominated. */
  default_effort?: string
}

/**
 * One row of `GET /v1/model-list`, in the backend's own snake_case. The
 * browser forwards these verbatim; only `connection` is opaque to it.
 */
export interface ManagedModelRow {
  /**
   * Stable route key. The harness registers it as the provider route and the
   * session log records it, so a session's logged selection is replayed
   * against it — it must never change for a given model, however much
   * `display_name` does.
   */
  id: string
  /** Name shown in the picker. */
  display_name?: string
  /** One-line description shown beside the name. */
  description?: string
  /** The sealed `endpoint`/`api`/`model`/`token` envelope, base64. */
  connection: string
  /** Epoch milliseconds after which `connection` stops working. */
  connection_expires_at?: number
  /** Combined request-and-response capacity, required: nothing else sizes an admin route. */
  context_window: number
  /** Output capability, required for the same reason. */
  max_output_tokens: number
  /**
   * Request modalities the endpoint accepts; defaults to text. Carried as
   * plain strings because this is what the backend published, not what the
   * adapter accepts: the registry validates each value against the adapter's
   * own vocabulary and refuses an unknown one by name. Narrowing here would
   * put a second copy of that vocabulary in the wire type, to drift.
   */
  input_modalities?: readonly string[]
  /** Selectable reasoning efforts; absent, or present but empty, on a non-reasoning route. */
  reasoning?: ManagedReasoning
  /** Picker ordering; lower sorts first. */
  sort_order?: number
  /** `false` publishes the model as present but unselectable. */
  enabled?: boolean
}

/**
 * What the registry will say about a published route. Structurally
 * secret-free: there is no slot for the endpoint or the token, so no caller
 * can read one back out and no future field can leak one by accident.
 */
export interface ManagedModelSummary {
  /** The route key. */
  id: string
  /** Resolved display name. */
  displayName: string
  /** Whether the route is currently registered and selectable. */
  enabled: boolean
  /** Epoch milliseconds the sealed connection expires, when the backend said. */
  expiresAt?: number
}
