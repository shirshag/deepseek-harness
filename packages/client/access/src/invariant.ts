/**
 * Package-owned invariant companion for `@gyaani/dsh-client-access`.
 * @module @gyaani/dsh-client-access/invariant
 */

import type { Context } from '@gyaani/cordis'
import type { InvariantInstaller } from '@gyaani/dsh-invariants'

const PACKAGE_NAME = '@gyaani/dsh-client-access'

/** Cordis companion plugin name. */
export const name = 'client-access-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: the service validates every remote response and owns
 * no relationship that can be inspected without duplicating its state.
 */
const install: InvariantInstaller = () => {}

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
