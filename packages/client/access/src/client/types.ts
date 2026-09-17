/** Public types for Workbench configuration, effective access, and policies. */

import type { Branded } from '@gyaani/dsh-brand'

/** Workbench user identifier returned by effective access. */
export type WorkbenchUserId = Branded<'WorkbenchUserId'>
/** Workbench client identifier returned by effective access. */
export type WorkbenchClientId = Branded<'WorkbenchClientId'>
/** Organization identifier returned by an effective-access membership. */
export type WorkbenchOrgId = Branded<'WorkbenchOrgId'>

/** Build-validated deployment values supplied by the Web shell. */
export interface WorkbenchConfig {
  /** Absolute API prefix without a trailing slash. */
  apiRoot: string
  /** Absolute Super Admin destination used after authentication loss. */
  mainAppUrl: string
  /** Normalized application mount path with leading and trailing slashes. */
  appBasePath: string
}

/** Tokens hydrated from same-origin browser storage. */
export interface TokenSnapshot {
  /** Bearer token for protected Workbench API requests. */
  accessToken?: string
  /** Token used only as the refresh request body. */
  refreshToken?: string
  /** Access-token expiry as epoch milliseconds. */
  expiresAt?: number
}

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

/** One module-plus-permission authorization rule. */
export interface AccessPolicy {
  /** Required module code. */
  moduleCode: string
  /** Required feature permission. */
  permission: string
}

/** Workbench policies used by the first navigation integration. */
export const WORKBENCH_POLICIES = Object.freeze({
  dashboard: Object.freeze({
    moduleCode: 'knowledge_base',
    permission: 'knowledge_base:kb.dashboard.read',
  }),
  knowledgeBase: Object.freeze({
    moduleCode: 'knowledge_base',
    permission: 'knowledge_base:kb.read',
  }),
} satisfies Record<string, AccessPolicy>)

/** Effective-access bootstrap and reload state. */
export type WorkbenchAccessState =
  | { status: 'loading' }
  | { status: 'ready'; access: EffectiveAccessSnapshot }
  | { status: 'retryable-error'; message: string }
  | { status: 'unauthorized' }

/** Minimal observable consumed by React through `useSyncExternalStore`. */
export interface WorkbenchAccessSource {
  /** Return the cached immutable state reference. */
  getSnapshot(): WorkbenchAccessState
  /** Subscribe to state replacement. */
  subscribe(listener: () => void): () => void
}

/** Public Workbench authentication and authorization service. */
export interface WorkbenchAccessService extends WorkbenchAccessSource {
  /** Central navigation policies shared without cross-plugin value imports. */
  readonly policies: typeof WORKBENCH_POLICIES
  /**
   * Call one protected API path with proactive refresh and one reactive retry.
   * @param path - Root-relative path beneath the configured API prefix.
   * @param init - Standard fetch options; caller-supplied authorization and cookie headers are discarded.
   * @returns the final HTTP response.
   */
  requestProtected(path: string, init?: RequestInit): Promise<Response>
  /**
   * Rehydrate tokens and reload effective access, replacing protected UI with a loading state meanwhile.
   * @returns settlement of this reload attempt; failures are published as state.
   */
  retryEffectiveAccess(): Promise<void>
  /**
   * Evaluate a module-plus-permission policy against the current ready snapshot.
   * @param policy - Required module and permission.
   * @returns true only when both are present.
   */
  can(policy: AccessPolicy): boolean
  /**
   * End the session at the user's request: discard the stored tokens, tell the
   * other tabs sharing this origin, and return to the login route. Identical in
   * effect to a server-rejected session, because the outcome the user asked for
   * is the same one an expiry produces.
   */
  signOut(): void
}

/**
 * Evaluate a policy without interpreting role names.
 * @param access - Effective-access data returned by the server.
 * @param policy - Required module and permission.
 * @returns true only when both policy fields are granted.
 */
export function canAccess(access: EffectiveAccessSnapshot, policy: AccessPolicy): boolean {
  return access.modulesByCode[policy.moduleCode] !== undefined
    && access.permissionSet.has(policy.permission)
}
