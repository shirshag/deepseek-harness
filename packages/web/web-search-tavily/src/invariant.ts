/**
 * Package-owned invariant companion for `@gyaani/dsh-web-search-tavily`.
 * @module @gyaani/dsh-web-search-tavily/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@gyaani/cordis'
import type { InvariantInstaller } from '@gyaani/dsh-invariants'

const PACKAGE_NAME = '@gyaani/dsh-web-search-tavily'

/** Cordis companion plugin name. */
export const name = 'web-search-tavily-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/** No runtime invariant: the web seam owns provider registration and selection. */
const install: InvariantInstaller = () => {}

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
