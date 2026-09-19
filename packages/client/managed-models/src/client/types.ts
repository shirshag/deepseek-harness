/**
 * Browser-tier types for admin-supplied model routes.
 * @module @gyaani/dsh-client-managed-models/client/types
 */

import type { PublishedModelView } from '@gyaani/dsh-api-remotes/client'

/** One route's allowance, for display only. Nothing in the harness gates on it. */
export interface ModelUsage {
  /** Route key, the same id the model list publishes. */
  id: string
  /** Tokens allowed this period. */
  tokenLimit: number
  /** Tokens spent this period. */
  usedTokens: number
  /** Authoritative remainder, computed server-side and never derived here. */
  remainingTokens: number
  /** ISO timestamp the period ends, when the backend published one. */
  periodEnd?: string
}

/** One selectable route joined with its allowance, ready for the picker. */
export interface ManagedModelEntry {
  /** Route key. */
  id: string
  /** Name shown in the picker. */
  displayName: string
  /** Whether the host registered it. */
  enabled: boolean
  /** Epoch milliseconds the sealed connection expires. */
  expiresAt?: number
  /**
   * The allowance for this route, when usage published one. A route with no
   * usage row shows no figure: the absence is reported honestly rather than
   * invented as a zero, which would read as "exhausted".
   */
  usage?: ModelUsage
}

/** Browser-tier service surface. */
export interface ManagedModelsService {
  /** Routes last accepted by the host, joined with usage. */
  entries(): readonly ManagedModelEntry[]
  /** Re-fetch both endpoints and publish the result to the host. */
  refresh(signal?: AbortSignal): Promise<readonly PublishedModelView[]>
  /** Revoke every route: the sign-out path. */
  signOut(): Promise<void>
}
