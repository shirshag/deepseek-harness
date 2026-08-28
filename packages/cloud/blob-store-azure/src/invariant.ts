/**
 * Package-owned invariant companion for `@gyaani/dsh-blob-store-azure`.
 * @module @gyaani/dsh-blob-store-azure/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@gyaani/cordis'
import type { InvariantInstaller } from '@gyaani/dsh-invariants'

const PACKAGE_NAME = '@gyaani/dsh-blob-store-azure'

/** Cordis companion plugin name. */
export const name = 'blob-store-azure-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: transport and credential behavior are pinned by the
 * provider suites; the provider publishes no independent observation stream.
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
