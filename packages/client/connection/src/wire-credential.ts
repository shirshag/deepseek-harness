/**
 * The names by which a caller's identity travels on this wire, shared by the
 * browser that offers them and the Host that reads them.
 *
 * Constants only, with no runtime dependency of any kind: the browser carrier
 * and the Host bridge are separate typecheck programs within this package —
 * the same reason `api-path.ts` exists — and a value either side could not
 * load would put the wire's two halves out of step silently.
 */

/** Subprotocol naming this wire's framing; the Host echoes exactly this value and no other. */
export const SOCKET_PROTOCOL = 'dsh.v1'

/** Prefix of the subprotocol token carrying the caller's bearer, base64url-encoded. */
export const SOCKET_BEARER_PREFIX = 'dsh.bearer.'

/** Prefix of the subprotocol token carrying the caller's declared organization, base64url-encoded. */
export const SOCKET_ORG_PREFIX = 'dsh.org.'

/**
 * Header carrying the organization a caller declares it is acting in.
 *
 * A declaration, never a grant: the Host resolves it against the memberships
 * the identity server returns for the presented bearer, so a forged value
 * buys nothing.
 */
export const ORG_HEADER = 'x-dsh-org-id'
