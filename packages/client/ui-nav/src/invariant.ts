/**
 * Package-owned invariant companion for `@gyaani/dsh-client-ui-nav`.
 * @module @gyaani/dsh-client-ui-nav/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@gyaani/cordis'
import type { InvariantInstaller } from '@gyaani/dsh-invariants'

const PACKAGE_NAME = '@gyaani/dsh-client-ui-nav'

/** Cordis companion plugin name. */
export const name = 'client-ui-nav-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: a pure-consumer plugin rendering a placeholder menu
 * from local component state — it emits no cordis events and owns no
 * cross-plugin mutable state; render and interaction behavior are asserted
 * directly by this package's component specs.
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
