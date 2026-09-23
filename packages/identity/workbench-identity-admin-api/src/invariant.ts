/**
 * Package-owned invariant companion for `@gyaani/dsh-workbench-identity-admin-api`.
 * @module @gyaani/dsh-workbench-identity-admin-api/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@gyaani/cordis'
import type { InvariantInstaller } from '@gyaani/dsh-invariants'

const PACKAGE_NAME = '@gyaani/dsh-workbench-identity-admin-api'

/** Cordis companion plugin name. */
export const name = 'workbench-identity-admin-api-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: the provider's only mutable relation is a private
 * verification cache whose entries are bounded and time-limited, and a
 * companion cannot observe it without holding credentials it must never be
 * given. Its bounds are enforced by unit tests.
 */
const install: InvariantInstaller = () => {}

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
