/**
 * Resolving the session owner one `/api` call acts as.
 *
 * Every owner-scoped read in this proxy starts here, so that what authorizes a
 * call is decided in one place rather than per route. Two sources, in order,
 * and no third:
 *
 * 1. the verified principal the carrier attached to the call -- the only
 *    source in a deployment serving signed-in users;
 * 2. the deployment's own configured owner, for a composition that mounts no
 *    identity provider at all (headless, ACP, desktop, examples).
 *
 * There is deliberately no anonymous fallback. A composition with neither a
 * principal nor a configured owner fails loudly at the first scoped call: an
 * unowned read would either match every stored session or none, and both are
 * worse than a refusal naming what is missing.
 *
 * @module dsh-apiproxy/caller-owner
 */

import type { Context } from '@gyaani/cordis'
import { OwnerClientId, OwnerOrgId, OwnerUserId, type SessionOwner } from '@gyaani/dsh-session'
import type {} from '@gyaani/dsh-session-owner'
import type { WorkbenchPrincipal } from '@gyaani/dsh-workbench-identity'
import type { RpcCallContext } from './api/rpc.ts'

/**
 * The durable owner a verified principal acts as.
 *
 * The three parts are re-branded rather than passed through: they are the same
 * strings, but a `WorkbenchUserId` and an `OwnerUserId` are distinct types on
 * purpose, so that a durable row can never be stamped from an unverified
 * source that merely happens to have the same shape.
 * @param principal - the caller the carrier verified.
 * @returns the owner its sessions are stamped and scoped with.
 */
export function ownerFromPrincipal(principal: WorkbenchPrincipal): SessionOwner {
  return {
    clientId: OwnerClientId(principal.clientId),
    organizationId: OwnerOrgId(principal.organizationId),
    userId: OwnerUserId(principal.userId),
  }
}

/**
 * The owner one `/api` call is authorized as.
 * @param ctx - Host Context carrying the optional owner provider.
 * @param call - the per-call context, carrying the verified principal when the
 * carrier mounts an identity provider.
 * @returns the owner every scoped read and write in this call uses.
 */
export function callerOwner(ctx: Context, call?: RpcCallContext): SessionOwner {
  if (call?.principal !== undefined) return ownerFromPrincipal(call.principal)
  const resolver = ctx.get('sessionOwner')
  if (resolver === undefined) {
    throw new Error(
      'api proxy: this call carries no verified principal and the composition mounts no '
      + 'sessionOwner provider (compose @gyaani/dsh-session-owner-fixed, or an identity provider)',
    )
  }
  return resolver.current()
}
