/**
 * Fixed session-owner Provider. Serves every deployment that writes sessions
 * without a request credential to derive them from — headless runs, the ACP
 * server, examples, snapshot fixtures — by taking the owner from configuration.
 *
 * The values are required Config fields with no defaults on purpose. A constant
 * built into the code would be an anonymous scope by another name: every such
 * deployment would share one partition, and nothing would say so out loud.
 *
 * @module @gyaani/dsh-session-owner-fixed
 */

import { Context } from '@gyaani/cordis'
import z from '@gyaani/schemastery'
import { OwnerClientId, OwnerOrgId, OwnerUserId, type SessionOwner } from '@gyaani/dsh-session'
import { SessionOwnerResolver } from '@gyaani/dsh-session-owner'

/** Plugin configuration. */
export interface Config {
  /** The client id every session created by this deployment is stamped with. */
  clientId: string
  /** The organization id every session created by this deployment is stamped with. */
  organizationId: string
  /** The user id every session created by this deployment is stamped with. */
  userId: string
}

/** Serves one configured owner for every session this deployment creates. */
export class FixedSessionOwner extends SessionOwnerResolver {
  static Config: z<Config> = z.object({
    clientId: z.string().required(),
    organizationId: z.string().required(),
    userId: z.string().required(),
  })

  private readonly owner: SessionOwner

  constructor(ctx: Context, public config: Config) {
    super(ctx)
    // Validated here as well as in the schema: a programmatic wrapper can
    // construct this without schemastery, and an empty part would be stamped
    // into durable rows that no read path could match.
    for (const part of ['clientId', 'organizationId', 'userId'] as const) {
      if (typeof config[part] !== 'string' || config[part].length === 0) {
        throw new Error(`session-owner-fixed: ${part} must be a non-empty string`)
      }
    }
    this.owner = Object.freeze({
      clientId: OwnerClientId(config.clientId),
      organizationId: OwnerOrgId(config.organizationId),
      userId: OwnerUserId(config.userId),
    })
  }

  /** The configured owner. Constant for the process's lifetime. */
  current(): SessionOwner {
    return this.owner
  }
}

export default FixedSessionOwner
