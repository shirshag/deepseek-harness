/** Public types for Workbench configuration, effective access, and policies. */

import type { EffectiveAccessSnapshot } from '@gyaani/dsh-access-envelope/types'

/**
 * Identity brands and the effective-access response shape are defined once in
 * `@gyaani/dsh-access-envelope`, which the Host identity provider reads too.
 * They are re-exported here so this plugin's public surface is unchanged: a
 * second nominal `WorkbenchUserId` is exactly what branding exists to prevent.
 */
export type {
  EffectiveAccessSnapshot, EffectiveModule, OrganizationMembership,
  WorkbenchClientId, WorkbenchOrgId, WorkbenchUserId,
} from '@gyaani/dsh-access-envelope/types'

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
  /**
   * The bearer the Host should verify for one call, refreshed when it is
   * inside the expiry window.
   *
   * Deliberately non-redirecting, unlike `requestProtected`: this runs on the
   * harness wire, where every unary call and stream open would otherwise be
   * able to navigate the page away mid-prompt. Losing the session is reported
   * by returning `undefined`, and the Host's own refusal is what drives the
   * user back to the login route.
   * @returns the access token, or undefined when no usable session remains.
   */
  callerBearer(): Promise<string | undefined>
  /**
   * The organization this tab is acting in, as the Host should be told.
   *
   * A *declaration*, never a grant: the Host resolves it against the
   * memberships the identity server returns and refuses one the caller does
   * not hold, so a tampered value cannot widen a scope.
   * @returns the active organization id, or undefined before access is ready.
   */
  activeOrgId(): string | undefined
  /**
   * Settlement of the current bootstrap: resolves once this tab knows whether
   * it has a session, in either direction.
   *
   * The wire waits on this before connecting, so a signed-out browser shows
   * the login route instead of reconnect-looping against refusals.
   * @returns a promise resolving when the access state leaves `loading`.
   */
  whenSettled(): Promise<void>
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
