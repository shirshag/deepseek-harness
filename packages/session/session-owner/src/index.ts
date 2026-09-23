/**
 * Session-owner Service Definition (`ctx.sessionOwner`). Resolves who the
 * session being created belongs to, so the durable header can be stamped with
 * a scope the read path can later enforce.
 *
 * This is a seam, not a default. A deployment composes a Provider that knows
 * where its principals come from — a verified request credential, or a fixed
 * identity for a headless run — and a deployment that composes none fails at
 * the first create rather than writing a session nobody owns.
 *
 * @module @gyaani/dsh-session-owner
 */

import { Context, Service } from '@gyaani/cordis'
import type { SessionOwner } from '@gyaani/dsh-session'

export type { SessionOwner } from '@gyaani/dsh-session'

declare module '@gyaani/cordis' {
  interface Context {
    sessionOwner: SessionOwnerResolver
  }
}

/**
 * Resolves the owner to stamp on a session created right now.
 *
 * Deliberately has no "current owner or undefined" form. A caller that cannot
 * name an owner must fail, because the alternative — creating the session
 * anyway — produces a durable row whose scope is a guess.
 */
export abstract class SessionOwnerResolver extends Service {
  constructor(ctx: Context) {
    super(ctx, 'sessionOwner')
  }

  /**
   * The owner for a session created at this moment.
   * @returns the complete owner to stamp.
   * @throws when no principal is bound — never a partial or placeholder owner.
   */
  abstract current(): SessionOwner
}

export default SessionOwnerResolver
