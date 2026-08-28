/**
 * Package-owned invariant companion for `@gyaani/dsh-fs-azure-blob`.
 * @module @gyaani/dsh-fs-azure-blob/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@gyaani/cordis'
import type { InvariantInstaller } from '@gyaani/dsh-invariants'

const PACKAGE_NAME = '@gyaani/dsh-fs-azure-blob'

/** Cordis companion plugin name. */
export const name = 'fs-azure-blob-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: mapping, guards, and text semantics are pinned by the
 * provider suites over the faked transport; the backend publishes no
 * independent observation stream beyond the seam's own events.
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
