/**
 * Package-owned invariant companion for `@gyaani/dsh-workbench-identity`.
 * @module @gyaani/dsh-workbench-identity/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@gyaani/cordis'
import type { InvariantInstaller } from '@gyaani/dsh-invariants'

const PACKAGE_NAME = '@gyaani/dsh-workbench-identity'

/** Cordis companion plugin name. */
export const name = 'workbench-identity-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: this Definition owns no runtime data of its own —
 * it declares the seam and carries no state; the provider package owns the
 * cache relation a companion could check.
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
