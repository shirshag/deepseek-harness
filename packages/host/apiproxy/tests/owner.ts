/**
 * The principals the api-proxy suites act as.
 *
 * Every route resolves its scope through `callerOwner`, which prefers the
 * verified principal on the call and otherwise asks the composed `sessionOwner`
 * provider. A suite that never names an owner would therefore be exercising the
 * loud-failure path rather than the route, so the fixtures below supply one.
 *
 * @module @gyaani/dsh-api-proxy/tests/owner
 */

import { OwnerClientId, OwnerOrgId, OwnerUserId } from '@gyaani/dsh-session'
import type { SessionOwner } from '@gyaani/dsh-session'

/** The principal the suites create, read and list as. */
export const PROXY_OWNER: SessionOwner = {
  clientId: OwnerClientId('proxy-client'),
  organizationId: OwnerOrgId('proxy-org'),
  userId: OwnerUserId('proxy-user'),
}

/**
 * A second principal, differing from {@link PROXY_OWNER} in all three parts.
 * Isolation cases must name a genuinely different scope: one constant reused on
 * both sides would make the refusal assertions pass without refusing anything.
 */
export const OTHER_PROXY_OWNER: SessionOwner = {
  clientId: OwnerClientId('proxy-other-client'),
  organizationId: OwnerOrgId('proxy-other-org'),
  userId: OwnerUserId('proxy-other-user'),
}

/** {@link PROXY_OWNER} in the shape `session-owner-fixed` takes as Config. */
export const PROXY_OWNER_CONFIG = {
  clientId: PROXY_OWNER.clientId,
  organizationId: PROXY_OWNER.organizationId,
  userId: PROXY_OWNER.userId,
}
