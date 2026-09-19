/**
 * Package-owned invariant companion for `@gyaani/dsh-client-managed-models`.
 * @module @gyaani/dsh-client-managed-models/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@gyaani/cordis'
import type { InvariantInstaller } from '@gyaani/dsh-invariants'

const PACKAGE_NAME = '@gyaani/dsh-client-managed-models'

/** Cordis companion plugin name. */
export const name = 'client-managed-models-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: this plugin owns no cross-plugin mutable state and
 * emits no events. Its one piece of state is a cache of signed URLs whose
 * validity is a property of each URL rather than of any relationship this
 * package could observe; its expiry and single-flight behavior are asserted
 * directly by this package's specs.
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
