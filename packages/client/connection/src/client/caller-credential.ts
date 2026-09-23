/**
 * How the browser names its caller on the harness wire: headers for the HTTP
 * legs, WebSocket subprotocol tokens for the downlinks, and a settlement gate
 * the connection loop waits on.
 *
 * Deliberately an interface the wire plugin is handed rather than a direct
 * read of the access service: the Electron, loopback and `?fixture` graphs
 * mount no access service at all, and a hard dependency would make the wire
 * refuse to compose there.
 */

import { ORG_HEADER, SOCKET_BEARER_PREFIX, SOCKET_ORG_PREFIX } from '../wire-credential.ts'

export { SOCKET_PROTOCOL } from '../wire-credential.ts'

/** The caller identity one browser tab presents to the Host. */
export interface CallerCredential {
  /**
   * Headers naming the caller for one upstream call.
   * @returns the headers, or none when this tab has no session.
   */
  headers(): Promise<Record<string, string>>
  /**
   * The same identity encoded as WebSocket subprotocol tokens, because a
   * browser cannot set headers on a WebSocket open.
   * @returns the tokens to offer, or none when this tab has no session.
   */
  socketProtocols(): Promise<string[]>
  /**
   * Settlement of this tab's sign-in state, in either direction.
   * @returns a promise resolving once the answer is known.
   */
  ready(): Promise<void>
}

/**
 * Encode one credential component as an RFC 6455 subprotocol token.
 *
 * base64url rather than base64: `=` is not a legal token character, so the
 * padding is stripped rather than sent and quietly rejected by the browser's
 * own header serializer. The remaining alphabet is entirely token-legal.
 * @param value - the component to encode.
 * @returns the unpadded base64url form.
 */
export function encodeSocketToken(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

/**
 * Build the wire credential over a lazily read access service.
 *
 * The service is read per call, never captured: the wire outlives any one
 * sign-in, and a captured reference would keep serving a signed-out tab's
 * last bearer.
 * @param source - reads the current access service, or undefined when none is mounted.
 * @returns the credential the carrier presents.
 */
export function createCallerCredential(source: () => CallerAccess | undefined): CallerCredential {
  const parts = async (): Promise<{ bearer: string; org?: string } | undefined> => {
    const access = source()
    if (access === undefined) return undefined
    const bearer = await access.callerBearer()
    if (bearer === undefined) return undefined
    const org = access.activeOrgId()
    return { bearer, ...org === undefined ? {} : { org } }
  }
  return {
    headers: async () => {
      const resolved = await parts()
      if (resolved === undefined) return {}
      return {
        authorization: `Bearer ${resolved.bearer}`,
        ...resolved.org === undefined ? {} : { [ORG_HEADER]: resolved.org },
      }
    },
    socketProtocols: async () => {
      const resolved = await parts()
      if (resolved === undefined) return []
      return [
        `${SOCKET_BEARER_PREFIX}${encodeSocketToken(resolved.bearer)}`,
        ...resolved.org === undefined ? [] : [`${SOCKET_ORG_PREFIX}${encodeSocketToken(resolved.org)}`],
      ]
    },
    ready: async () => { await source()?.whenSettled() },
  }
}

/**
 * The part of the access service this wire reads. Structural, so the
 * connection package takes no dependency on the access plugin: a graph that
 * mounts no access service supplies nothing and the wire stays anonymous.
 */
export interface CallerAccess {
  /** The bearer for one call, refreshed when stale; undefined when no session remains. */
  callerBearer(): Promise<string | undefined>
  /** The organization this tab declares it is acting in. */
  activeOrgId(): string | undefined
  /** Settlement of this tab's sign-in state. */
  whenSettled(): Promise<void>
}
