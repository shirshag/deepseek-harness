/**
 * Service Definition for the Workbench identity seam (`ctx.workbenchIdentity`):
 * turning a credential a caller presented into a verified principal.
 *
 * The Host cannot read a Workbench token — it is opaque, and nothing in this
 * repository decodes a claim from it. Identity is therefore established by
 * *asking* the identity server, and this seam is the one place that happens.
 * Consumers receive a `WorkbenchPrincipal` or a reason they did not, and map
 * the reason onto their own refusal vocabulary.
 *
 * Verification failures are **returned, not thrown**. A wire layer owes a
 * caller a different answer for "your credential was refused" than for "the
 * identity server is down", and an exception channel collapses the two into
 * one `catch`. A thrown error from `verify` therefore means a programming
 * fault, never a rejected caller.
 *
 * @module @gyaani/dsh-workbench-identity
 */

import { Context, Service } from '@gyaani/cordis'
import type {
  WorkbenchCredential, WorkbenchIdentityFailure, WorkbenchIdentityResult, WorkbenchPrincipal,
} from './types.ts'

export type {
  WorkbenchCredential, WorkbenchIdentityFailure, WorkbenchIdentityResult, WorkbenchPrincipal,
} from './types.ts'
export type { WorkbenchClientId, WorkbenchOrgId, WorkbenchUserId } from '@gyaani/dsh-access-envelope/types'

declare module '@gyaani/cordis' {
  interface Context {
    workbenchIdentity: WorkbenchIdentity
  }
}

/**
 * Build the refusal result for a failure.
 * @param failure - Why the credential did not resolve.
 * @returns the frozen unsuccessful result.
 */
export function identityRefused(failure: WorkbenchIdentityFailure): WorkbenchIdentityResult {
  return Object.freeze({ ok: false as const, failure: Object.freeze(failure) })
}

/**
 * Build the success result for a principal.
 * @param principal - The verified caller.
 * @returns the frozen successful result.
 */
export function identityVerified(principal: WorkbenchPrincipal): WorkbenchIdentityResult {
  return Object.freeze({ ok: true as const, principal: Object.freeze(principal) })
}

/**
 * Abstract Workbench identity service.
 *
 * One seam-wide rule binds every provider: the presented `bearer` is
 * transient. It may be sent to the identity server and hashed for a cache
 * key, and must appear in no retained structure, no log line, and no returned
 * failure detail — a provider that leaks it turns every diagnostic surface
 * into a credential store.
 */
export abstract class WorkbenchIdentity extends Service {
  constructor(ctx: Context) {
    super(ctx, 'workbenchIdentity')
  }

  /**
   * Verify one presented credential.
   *
   * Providers may serve a result from a freshness-bounded cache; consumers
   * must not cache across operations themselves, so that a revoked credential
   * stops working within the provider's own bound rather than a consumer's.
   * @param credential - The caller's bearer and declared organization.
   * @param signal - Abort for the caller's request; aborting rejects rather than returning a failure.
   * @returns the verified principal, or the reason it was refused.
   */
  abstract verify(credential: WorkbenchCredential, signal?: AbortSignal): Promise<WorkbenchIdentityResult>

  /**
   * Drop any retained verification for one credential, so the next `verify`
   * asks the server again. Called at sign-out, where continuing to serve a
   * cached principal for a token the user just discarded would keep a
   * signed-out session working until the cache expired.
   * @param bearer - The credential to forget; forgetting an unknown one is a no-op.
   */
  abstract forget(bearer: string): void
}

export default WorkbenchIdentity
