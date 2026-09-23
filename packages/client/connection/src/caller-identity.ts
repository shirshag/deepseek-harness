/**
 * Host-side reading of the caller identity a request carries, and the single
 * vocabulary in which an identity refusal reaches the wire.
 *
 * Reading stops here. The bearer is turned into a `WorkbenchCredential` for
 * one `verify` call and is never stored, logged, echoed, or placed in an
 * error's details — a refusal names only why, never what was presented.
 */

import type { IncomingHttpHeaders } from 'node:http'
import { RpcId, type RpcError, type ServerResponse } from '@gyaani/dsh-host-apiproxy/api'
import type { WorkbenchCredential, WorkbenchIdentityFailure } from '@gyaani/dsh-workbench-identity/types'
import { ORG_HEADER, SOCKET_BEARER_PREFIX, SOCKET_ORG_PREFIX, SOCKET_PROTOCOL } from './wire-credential.ts'

/**
 * Sentinel rpcId for a refusal whose request envelope was never read. Fixed
 * and documented as wire contract, exactly like the handler's own
 * invalid-request sentinel: the response must still parse as a ServerResponse
 * or the client reports a parse failure instead of the refusal.
 */
const UNREAD_REQUEST_RPC_ID = RpcId('unauthenticated-request')

/** Scheme prefix of an `Authorization: Bearer <token>` header, matched case-insensitively per RFC 7235. */
const BEARER_SCHEME = 'bearer'

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.length === 0 ? undefined : value
}

/**
 * Read one HTTP request's presented credential.
 * @param headers - the request's headers.
 * @returns the credential, or undefined when no bearer was presented.
 */
export function credentialFromHeaders(headers: Headers): WorkbenchCredential | undefined {
  const authorization = headers.get('authorization')
  if (authorization === null) return undefined
  const separator = authorization.indexOf(' ')
  if (separator === -1 || authorization.slice(0, separator).toLowerCase() !== BEARER_SCHEME) return undefined
  // No empty check on the token: `Headers` strips leading and trailing HTTP
  // whitespace, so a value still holding a space separator necessarily has a
  // non-whitespace character after it. A scheme with nothing following it
  // loses its separator and is refused by the check above.
  const bearer = authorization.slice(separator + 1).trim()
  const declared = nonEmpty(headers.get(ORG_HEADER) ?? undefined)
  return { bearer, ...declared === undefined ? {} : { declaredOrganizationId: declared } }
}

/**
 * Decode one subprotocol token's payload.
 *
 * `Buffer` accepts base64url and ignores characters outside the alphabet, so
 * a value that does not survive a round trip is treated as absent rather than
 * as a different credential: a mangled token must never resolve to some other
 * caller's identity.
 */
function decodeToken(token: string): string | undefined {
  const decoded = Buffer.from(token, 'base64url').toString('utf8')
  if (decoded.length === 0) return undefined
  return Buffer.from(decoded, 'utf8').toString('base64url') === token ? decoded : undefined
}

/** What one WebSocket upgrade offered in its subprotocol field. */
export interface UpgradeCredential {
  /** Whether the client offered this wire's framing token at all. */
  readonly offered: boolean
  /** The presented credential, when the offer carried one. */
  readonly credential?: WorkbenchCredential
}

/**
 * Read a WebSocket upgrade's presented credential.
 *
 * A browser cannot set headers on a WebSocket open, so the credential rides
 * the subprotocol field — the one part of the handshake script can fill.
 * @param headers - the upgrade request's headers.
 * @returns what the offer carried.
 */
export function credentialFromUpgrade(headers: IncomingHttpHeaders): UpgradeCredential {
  // Node joins repeated headers with ", " for everything but the few it types
  // as arrays, and this is not one of them — so a single string is the only
  // shape that arrives, and splitting it recovers every offered token.
  const header = headers['sec-websocket-protocol']
  if (header === undefined) return { offered: false }
  const tokens = header.split(',').map(entry => entry.trim()).filter(entry => entry.length > 0)
  if (!tokens.includes(SOCKET_PROTOCOL)) return { offered: false }
  const bearerToken = tokens.find(entry => entry.startsWith(SOCKET_BEARER_PREFIX))
  if (bearerToken === undefined) return { offered: true }
  const bearer = decodeToken(bearerToken.slice(SOCKET_BEARER_PREFIX.length))
  if (bearer === undefined) return { offered: true }
  const orgToken = tokens.find(entry => entry.startsWith(SOCKET_ORG_PREFIX))
  const declared = orgToken === undefined ? undefined : decodeToken(orgToken.slice(SOCKET_ORG_PREFIX.length))
  return {
    offered: true,
    credential: { bearer, ...declared === undefined ? {} : { declaredOrganizationId: declared } },
  }
}

/**
 * Translate an identity refusal into the wire's error vocabulary.
 *
 * The two codes stay apart on purpose: a client signs the user out on
 * `unauthenticated` and retries on `identity-unavailable`, so collapsing them
 * would turn one identity-server outage into a mass sign-out. Neither
 * carries the credential, and `rejected` deliberately does not say whether
 * the token or the declared organization was the problem — telling them apart
 * would make the response a directory of which organizations exist.
 * @param failure - the provider's refusal.
 * @returns the error body to send.
 */
export function refusalError(failure: WorkbenchIdentityFailure): RpcError {
  if (failure.kind === 'unavailable') {
    return {
      code: 'identity-unavailable',
      message: 'the identity server could not be reached; retry',
      details: {},
    }
  }
  return {
    code: 'unauthenticated',
    message: `caller identity was not established (${failure.reason})`,
    details: { reason: failure.reason },
  }
}

/** HTTP status for a refusal on a channel that carries no RPC envelope. */
function refusalStatus(failure: WorkbenchIdentityFailure): number {
  return failure.kind === 'unavailable' ? 503 : 401
}

/**
 * Salvage the rpcId of the request being refused, so the client can correlate
 * the refusal with the call it made. Best effort by construction: the body is
 * read from a clone, and anything unreadable falls back to the sentinel
 * rather than failing the refusal.
 */
async function salvageRpcId(request: Request): Promise<RpcId> {
  try {
    const body: unknown = await request.clone().json()
    const raw = (body as { rpcId?: unknown } | null)?.rpcId
    return typeof raw === 'string' ? RpcId(raw) : UNREAD_REQUEST_RPC_ID
  } catch {
    return UNREAD_REQUEST_RPC_ID
  }
}

/**
 * Build the response refusing one request for want of an identity.
 *
 * An enveloped call is answered in its own vocabulary — 200 plus a
 * ServerResponse carrying the error code — because a bare HTTP status would
 * reach the client as an opaque transport failure and lose the very
 * distinction between "sign in again" and "retry" that the two codes exist
 * to carry. Channels with no envelope (the event streams, the export
 * download) have nowhere to put one and answer with the status instead.
 * @param request - the request being refused.
 * @param failure - why identity was not established.
 * @returns the refusal response.
 */
export async function refusalResponse(request: Request, failure: WorkbenchIdentityFailure): Promise<Response> {
  const error = refusalError(failure)
  if (request.method !== 'POST') return new Response(error.message, { status: refusalStatus(failure) })
  const body: ServerResponse = {
    type: 'server-response',
    rpcId: await salvageRpcId(request),
    result: { ok: false, error },
  }
  return Response.json(body)
}
