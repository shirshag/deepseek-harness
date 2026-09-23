/**
 * Shared type surface of the Workbench effective-access envelope: the identity
 * brands and the normalized response shape. Types only — no runtime code, no
 * DOM, no `node:`, and no Cordis `Context` merge, so the browser shell, the
 * browser access plugin, and the Host identity provider can all read exactly
 * one declaration of these values.
 *
 * @module @gyaani/dsh-access-envelope/types
 */

import type { Branded } from '@gyaani/dsh-brand'

/** Workbench user identifier returned by effective access. */
export type WorkbenchUserId = Branded<'WorkbenchUserId'>
/** Workbench client identifier returned by effective access. */
export type WorkbenchClientId = Branded<'WorkbenchClientId'>
/** Organization identifier returned by an effective-access membership. */
export type WorkbenchOrgId = Branded<'WorkbenchOrgId'>

/** Organization membership retained from effective access. */
export interface OrganizationMembership {
  /** Stable organization identity. */
  org_id: WorkbenchOrgId
  /** Membership classification; `primary` wins the fallback selection. */
  membership_type: string
  /** Additional server fields retained for consumers without granting authority. */
  readonly [key: string]: unknown
}

/** Workbench module retained from effective access. */
export interface EffectiveModule {
  /** Stable module policy key. */
  module_code: string
  /** Additional server fields retained for presentation consumers. */
  readonly [key: string]: unknown
}

/** Authenticated access data normalized from `/v1/access/effective`. */
export interface EffectiveAccessSnapshot {
  /** Authenticated user. */
  userId: WorkbenchUserId
  /** Client tenant/account identity. */
  clientId: WorkbenchClientId
  /** Returned organization memberships in server order. */
  organizations: readonly OrganizationMembership[]
  /** Persisted valid membership, otherwise primary, otherwise first. */
  activeOrganization?: OrganizationMembership
  /** Returned role codes; policies never interpret them as grants. */
  roles: readonly string[]
  /** Returned modules in server order. */
  modules: readonly EffectiveModule[]
  /** Modules indexed by `module_code`. */
  modulesByCode: Readonly<Record<string, EffectiveModule>>
  /** Returned permissions in server order. */
  permissions: readonly string[]
  /** Membership-optimized permission view over the same returned values. */
  permissionSet: ReadonlySet<string>
}
