/** Workbench access client plugin and public browser contract. */

import type { Context } from '@gyaani/cordis'
import { createBrowserAccessPlatform, WorkbenchAccess, workbenchLoginPath } from './service.ts'
import type {
  EffectiveAccessSnapshot, WorkbenchAccessService, WorkbenchAccessState, WorkbenchConfig,
} from './types.ts'
import { WORKBENCH_POLICIES } from './types.ts'

export type {
  AccessPolicy, EffectiveAccessSnapshot, EffectiveModule, OrganizationMembership,
  TokenSnapshot, WorkbenchAccessService, WorkbenchAccessSource, WorkbenchAccessState,
  WorkbenchClientId, WorkbenchConfig, WorkbenchOrgId, WorkbenchUserId,
} from './types.ts'
export { WORKBENCH_POLICIES, canAccess } from './types.ts'
export {
  createBrowserAccessPlatform, WorkbenchAccess, normalizeEffectiveAccess, resolveApiPath, workbenchLoginPath,
  type WorkbenchAccessPlatform,
} from './service.ts'

declare module '@gyaani/cordis' {
  interface Context {
    /** Build-validated deployment configuration supplied by the Web shell. */
    workbenchConfig: WorkbenchConfig
    /** Browser authentication and effective-access service. */
    workbenchAccess: WorkbenchAccessService
  }
  interface Events {
    /**
     * A refresh persisted replacement token values.
     * @mode emit
     */
    'auth:token-refreshed'(): void
    /**
     * The browser session became unrecoverably unauthorized.
     * @mode emit
     */
    'auth:unauthorized'(): void
  }
}

/** Services required before the access runtime can start. */
export const inject = ['workbenchConfig']

function fixtureSnapshot(): EffectiveAccessSnapshot {
  const module = Object.freeze({ module_code: 'knowledge_base' })
  const permissions = Object.freeze([
    WORKBENCH_POLICIES.dashboard.permission,
    WORKBENCH_POLICIES.knowledgeBase.permission,
  ])
  return Object.freeze({
    userId: 'fixture-user' as EffectiveAccessSnapshot['userId'],
    clientId: 'fixture-client' as EffectiveAccessSnapshot['clientId'],
    organizations: Object.freeze([]),
    roles: Object.freeze([]),
    modules: Object.freeze([module]),
    modulesByCode: Object.freeze({ knowledge_base: module }),
    permissions,
    permissionSet: new Set(permissions),
  })
}

function fixtureService(): WorkbenchAccessService {
  const state: WorkbenchAccessState = Object.freeze({ status: 'ready', access: fixtureSnapshot() })
  return {
    policies: WORKBENCH_POLICIES,
    getSnapshot: () => state,
    subscribe: () => () => {},
    can: policy => state.access.modulesByCode[policy.moduleCode] !== undefined
      && state.access.permissionSet.has(policy.permission),
    requestProtected: async () => { throw new Error('access fixture does not issue protected requests') },
    retryEffectiveAccess: async () => {},
    // The fixture stands in for a signed-in session that no server backs, so
    // there is nothing to discard and nowhere to send the browser.
    signOut: () => {},
    // No server issued this session, so there is no bearer any Host could
    // verify; the fixture wire never reaches one either.
    callerBearer: () => Promise.resolve(undefined),
    activeOrgId: () => undefined,
    whenSettled: () => Promise.resolve(),
  }
}

/**
 * Build the denying service the login route installs.
 *
 * Boot requires every graph entry to activate, and shipped plugins inject `workbenchAccess`,
 * so the login path must provide something. This state authorizes nothing, issues no request,
 * and never redirects, which keeps the form outside the effective-access gate without
 * standing in for a session.
 * @returns an unauthorized service that denies every policy.
 */
function signedOutService(): WorkbenchAccessService {
  const state: WorkbenchAccessState = Object.freeze({ status: 'unauthorized' })
  return {
    policies: WORKBENCH_POLICIES,
    getSnapshot: () => state,
    subscribe: () => () => {},
    can: () => false,
    requestProtected: () => Promise.reject(new Error('workbench access: the login route issues no protected requests')),
    retryEffectiveAccess: () => Promise.resolve(),
    // Already signed out, and the login form is already the current route.
    signOut: () => {},
    // Settled, and settled as having no session: the wire gate reads this and
    // leaves the login form alone instead of reconnect-looping behind it.
    callerBearer: () => Promise.resolve(undefined),
    activeOrgId: () => undefined,
    whenSettled: () => Promise.resolve(),
  }
}

/**
 * Provide the access service and begin token/effective-access bootstrap.
 * @param ctx - Client root context carrying shell configuration.
 */
export function apply(ctx: Context): void {
  const { pathname, search } = location
  if (pathname === workbenchLoginPath(ctx.workbenchConfig.appBasePath)) {
    ctx.provide('workbenchAccess', signedOutService())
    return
  }
  const params = new URLSearchParams(search)
  if (params.has('fixture') || params.has('access-fixture')) {
    ctx.provide('workbenchAccess', fixtureService())
    return
  }
  const browser = createBrowserAccessPlatform()
  const access = new WorkbenchAccess(ctx.workbenchConfig, {
    ...browser,
    dispatch: (name) => {
      browser.dispatch(name)
      ctx.emit(name)
    },
  })
  ctx.provide('workbenchAccess', access)
  ctx.effect(() => access.start(), 'workbench access: browser lifecycle')
}
