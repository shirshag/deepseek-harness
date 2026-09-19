/**
 * models domain contract: the one direction admin-supplied model routes
 * cross into the host.
 *
 * The asymmetry here is the whole design. The browser holds the Workbench
 * bearer token and fetches `GET /v1/model-list`, so it is the only tier that
 * can read the route list at all; the host holds the decryption secret, so it
 * is the only tier that can open a route's sealed connection. `models.publish`
 * is the bridge: rows in, nothing sensitive back.
 *
 * Reads are structurally secret-free by the same rule the credentials domain
 * follows — a published-route view has no slot for an endpoint or a token, so
 * no future field can leak one by accident. The `connection` blob travels in
 * exactly one direction, and the browser forwards it verbatim without ever
 * being able to open it.
 */

import type { RpcRequest, RpcResponse } from './rpc.ts'

/** One selectable reasoning effort, as the admin backend publishes it. */
export interface PublishedReasoningEffort {
  /** Effort id; also the wire value sent to the endpoint. */
  id: string
  /** Label for the picker; defaults to the id. */
  name?: string
}

/** The reasoning block of one published route. */
export interface PublishedReasoning {
  /** Selectable efforts in picker order. */
  efforts: PublishedReasoningEffort[]
  /** Effort used when a request names none; must appear in `efforts`. */
  default_effort?: string
}

/**
 * One row of the admin model list, in the backend's own snake_case so the
 * browser forwards what it received rather than translating it.
 */
export interface PublishedModelRow {
  /** Stable route key; the harness registers it and the session log records it. */
  id: string
  /** Name shown in the picker. */
  display_name?: string
  /** One-line description shown beside the name. */
  description?: string
  /** The sealed endpoint/protocol/model/token envelope, base64. Opaque to the browser. */
  connection: string
  /** Epoch milliseconds after which `connection` stops working. */
  connection_expires_at?: number
  /** Combined request-and-response capacity. Required: nothing else sizes an admin route. */
  context_window: number
  /** Output capability. Required for the same reason. */
  max_output_tokens: number
  /** Request modalities the endpoint accepts; defaults to text. */
  input_modalities?: string[]
  /** Selectable reasoning efforts; absent on a non-reasoning route. */
  reasoning?: PublishedReasoning
  /** Picker ordering; lower sorts first. */
  sort_order?: number
  /** `false` publishes the route as present but unselectable. */
  enabled?: boolean
}

/** Wire view of one accepted route. No endpoint, no token, by construction. */
export interface PublishedModelView {
  /** The route key. */
  id: string
  /** Resolved display name. */
  displayName: string
  /** Whether the route is registered and selectable. */
  enabled: boolean
  /** Epoch milliseconds the sealed connection expires, when the backend said. */
  expiresAt?: number
}

/** models-domain unary methods (the map keys models.* of RpcMethodMap). */
export interface ModelsApi {
  /**
   * Replace the whole admin-supplied route set.
   *
   * All-or-nothing: a row the host cannot decrypt or express fails the call
   * with `models-rejected`, carrying the registry's own reason verbatim, and
   * leaves the previous route set registered — so a single bad row cannot
   * strand a picker that already has routes. A *first* publish has no previous
   * set to fall back on, which is the case where one bad row does leave the
   * picker empty. Publishing an empty list revokes every route, which is also
   * the sign-out path.
   *
   * `bad-request` is a different layer and never comes from the registry: it
   * is the wire-schema parse refusing a malformed payload before this method
   * is reached.
   *
   * Rejected with `models-unavailable` when the deployment mounts no managed
   * route registry — a non-tenant build, where the method is meaningless.
   */
  publish(request: RpcRequest<{ models: PublishedModelRow[] }>): Promise<RpcResponse<{ models: PublishedModelView[] }>>

  /**
   * Describe the currently registered routes without changing them. The same
   * secret-free view `publish` returns, for a client reconciling after a
   * reload.
   */
  published(request: RpcRequest<{}>): Promise<RpcResponse<{ models: PublishedModelView[] }>>
}
