/**
 * Type surface of the Workbench identity seam: the credential a caller
 * presents, the principal a verified credential resolves to, and the
 * vocabulary of refusals. Types only — no runtime code.
 *
 * @module @gyaani/dsh-workbench-identity/types
 */

import type { WorkbenchClientId, WorkbenchOrgId, WorkbenchUserId } from '@gyaani/dsh-access-envelope/types'

/**
 * One caller's presented credential, valid only for the duration of the
 * `verify` call it is passed to.
 *
 * `bearer` is the caller's live access token. Nothing downstream of `verify`
 * may retain, log, retransmit, or place it in an error's details: a provider
 * that needs a cache key derives one by hashing it.
 */
export interface WorkbenchCredential {
  /** The caller's bearer token, without the `Bearer ` scheme prefix. */
  readonly bearer: string
  /**
   * Organization the caller declares it is acting in. A declared value is a
   * *request*, never a grant: the provider resolves it against the
   * memberships the server returns, and an organization the caller is not a
   * member of is refused rather than honoured.
   */
  readonly declaredOrganizationId?: string
}

/**
 * A verified caller. Every field is derived from the identity server's answer
 * for the presented credential; none is taken from the request.
 */
export interface WorkbenchPrincipal {
  /** Client tenant/account identity. */
  readonly clientId: WorkbenchClientId
  /**
   * Resolved organization. Required: an organization-less token has no scope,
   * so it is refused at verification rather than reaching a consumer as a
   * partial principal.
   */
  readonly organizationId: WorkbenchOrgId
  /** Authenticated user. */
  readonly userId: WorkbenchUserId
  /** Permissions returned for this caller; consumers never interpret role names as grants. */
  readonly permissions: ReadonlySet<string>
  /**
   * Epoch milliseconds after which this verification is stale and must not be
   * reused. It reflects the provider's own freshness bound, not the token's
   * expiry, which is opaque here.
   */
  readonly verifiedUntil: number
}

/** Why a credential did not resolve to a principal. */
export type WorkbenchIdentityFailure =
  | {
    /** The caller is not authenticated; signing in again is the remedy. */
    readonly kind: 'unauthenticated'
    /**
     * `missing` — no credential was presented.
     * `expired` — a previously valid credential is no longer accepted.
     * `rejected` — the server refused the credential, or the declared
     * organization is not one of its memberships. The two collapse
     * deliberately: distinguishing them would tell a caller which
     * organizations exist.
     * `no-organization` — the credential is valid but carries no membership,
     * so it has no scope.
     */
    readonly reason: 'missing' | 'expired' | 'rejected' | 'no-organization'
  }
  | {
    /**
     * Identity could not be established *right now* — the server was
     * unreachable, answered 5xx, or timed out. Distinct from
     * `unauthenticated` because the caller must retry, not sign out.
     */
    readonly kind: 'unavailable'
    /** Operator-facing detail; never contains the credential. */
    readonly detail: string
  }

/** Outcome of one verification. */
export type WorkbenchIdentityResult =
  | { readonly ok: true; readonly principal: WorkbenchPrincipal }
  | { readonly ok: false; readonly failure: WorkbenchIdentityFailure }
