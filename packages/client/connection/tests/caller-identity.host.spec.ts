/**
 * Reading the caller identity a request carries, and the vocabulary a refusal
 * reaches the wire in.
 *
 * The cases that matter here are the ones where a wrong answer is silent: a
 * mangled subprotocol token resolving to some other string, a refusal that
 * loses its rpcId and reaches the client as a parse failure, and the
 * unauthenticated/unavailable split that decides whether a browser signs the
 * user out or retries.
 */

import { describe, expect, it } from 'vitest'
import type { ServerResponse } from '@gyaani/dsh-host-apiproxy/api'
import {
  credentialFromHeaders, credentialFromUpgrade, refusalError, refusalResponse,
} from '../src/caller-identity.ts'
import {
  ORG_HEADER, SOCKET_BEARER_PREFIX, SOCKET_ORG_PREFIX, SOCKET_PROTOCOL,
} from '../src/wire-credential.ts'

/** Client-side encoding, repeated here so the two halves are checked against each other. */
function encode(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url')
}

function upgradeHeaders(...tokens: string[]): { 'sec-websocket-protocol': string } {
  return { 'sec-websocket-protocol': tokens.join(', ') }
}

describe('credentialFromHeaders', () => {
  it('reads the bearer and the declared organization', () => {
    expect(credentialFromHeaders(new Headers({
      authorization: 'Bearer token-a',
      [ORG_HEADER]: 'org-1',
    }))).toEqual({ bearer: 'token-a', declaredOrganizationId: 'org-1' })
  })

  it('accepts the scheme in any case, as RFC 7235 requires', () => {
    expect(credentialFromHeaders(new Headers({ authorization: 'bEaReR token-a' }))?.bearer).toBe('token-a')
  })

  it('omits the organization rather than declaring an empty one', () => {
    const credential = credentialFromHeaders(new Headers({ authorization: 'Bearer t', [ORG_HEADER]: '' }))
    expect(credential).toEqual({ bearer: 't' })
    expect(Object.hasOwn(credential as object, 'declaredOrganizationId')).toBe(false)
  })

  it.each([
    ['no authorization header', {}],
    ['a different scheme', { authorization: 'Basic dXNlcjpwYXNz' }],
    ['no scheme separator', { authorization: 'token-a' }],
    // `Headers` strips the trailing whitespace, so this loses its separator
    // and reads as a bare scheme — which is why the reader needs no empty check.
    ['a scheme with nothing after it', { authorization: 'Bearer    ' }],
  ])('presents nothing for %s', (_case, headers: Record<string, string>) => {
    expect(credentialFromHeaders(new Headers(headers))).toBeUndefined()
  })
})

describe('credentialFromUpgrade', () => {
  it('reads a bearer and organization from the subprotocol field', () => {
    expect(credentialFromUpgrade(upgradeHeaders(
      SOCKET_PROTOCOL,
      `${SOCKET_BEARER_PREFIX}${encode('token-a')}`,
      `${SOCKET_ORG_PREFIX}${encode('org-1')}`,
    ))).toEqual({
      offered: true,
      credential: { bearer: 'token-a', declaredOrganizationId: 'org-1' },
    })
  })

  it('reads every token of a repeated header, which Node presents joined', () => {
    expect(credentialFromUpgrade({
      'sec-websocket-protocol': `${SOCKET_PROTOCOL}, ${SOCKET_BEARER_PREFIX}${encode('token-a')}`,
    }).credential?.bearer).toBe('token-a')
  })

  it('reports an offer carrying no credential', () => {
    expect(credentialFromUpgrade(upgradeHeaders(SOCKET_PROTOCOL))).toEqual({ offered: true })
  })

  it.each([
    ['no subprotocol header at all', {}],
    ['an offer without this wire\'s framing token', upgradeHeaders('someone.elses.protocol')],
  ])('reports no offer for %s', (_case, headers: Record<string, string>) => {
    expect(credentialFromUpgrade(headers)).toEqual({ offered: false })
  })

  it('treats a token that does not survive a round trip as absent, never as a different caller', () => {
    // Buffer's base64url decoder ignores characters outside the alphabet, so a
    // mangled token decodes to *something*. Accepting it would resolve one
    // caller's damaged credential to another string entirely.
    const mangled = `${SOCKET_BEARER_PREFIX}${encode('token-a')}!!!`
    expect(credentialFromUpgrade(upgradeHeaders(SOCKET_PROTOCOL, mangled))).toEqual({ offered: true })
  })

  it('keeps the bearer when only the organization token is damaged', () => {
    expect(credentialFromUpgrade(upgradeHeaders(
      SOCKET_PROTOCOL,
      `${SOCKET_BEARER_PREFIX}${encode('token-a')}`,
      `${SOCKET_ORG_PREFIX}****`,
    ))).toEqual({ offered: true, credential: { bearer: 'token-a' } })
  })

  it('treats an empty payload as absent', () => {
    expect(credentialFromUpgrade(upgradeHeaders(SOCKET_PROTOCOL, SOCKET_BEARER_PREFIX)))
      .toEqual({ offered: true })
  })
})

describe('refusalError', () => {
  it('keeps an outage distinct from a refusal, so an outage cannot sign everyone out', () => {
    expect(refusalError({ kind: 'unavailable', detail: 'ECONNREFUSED' }).code).toBe('identity-unavailable')
    expect(refusalError({ kind: 'unauthenticated', reason: 'expired' }).code).toBe('unauthenticated')
  })

  it('carries the reason and nothing about what was presented', () => {
    const error = refusalError({ kind: 'unauthenticated', reason: 'rejected' })
    expect(error.details).toEqual({ reason: 'rejected' })
    expect(JSON.stringify(error)).not.toContain('Bearer')
  })

  it('never repeats the provider detail, which is operator-facing', () => {
    const error = refusalError({ kind: 'unavailable', detail: 'https://admin.example/v1 timed out' })
    expect(JSON.stringify(error)).not.toContain('admin.example')
  })
})

describe('refusalResponse', () => {
  function post(body: unknown): Request {
    return new Request('http://host.invalid/api/session.list', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  it('answers an enveloped call in its own vocabulary, echoing its rpcId', async () => {
    const response = await refusalResponse(
      post({ type: 'client-request', rpcId: 'rpc-7', method: 'session.list', payload: {} }),
      { kind: 'unauthenticated', reason: 'missing' },
    )
    expect(response.status).toBe(200)
    const body = await response.json() as ServerResponse
    expect(body.rpcId).toBe('rpc-7')
    expect(body.result).toMatchObject({
      ok: false,
      error: { code: 'unauthenticated', details: { reason: 'missing' } },
    })
    expect(body.result.ok ? '' : body.result.error.message).toContain('missing')
  })

  it('falls back to the sentinel rather than failing when the envelope is unreadable', async () => {
    const unreadable = new Request('http://host.invalid/api/session.list', { method: 'POST', body: 'not json' })
    const body = await (await refusalResponse(unreadable, { kind: 'unauthenticated', reason: 'rejected' })).json() as ServerResponse
    expect(body.rpcId).toBe('unauthenticated-request')
  })

  it('uses the sentinel when the body parses but carries no string rpcId', async () => {
    const body = await (await refusalResponse(post({ rpcId: 7 }), { kind: 'unauthenticated', reason: 'expired' })).json() as ServerResponse
    expect(body.rpcId).toBe('unauthenticated-request')
  })

  it('leaves the request body intact for a handler that still has to read it', async () => {
    const request = post({ type: 'client-request', rpcId: 'rpc-1', method: 'session.list', payload: {} })
    await refusalResponse(request, { kind: 'unauthenticated', reason: 'missing' })
    expect(request.bodyUsed).toBe(false)
  })

  it.each([
    ['sign in again', { kind: 'unauthenticated', reason: 'missing' } as const, 401],
    ['retry', { kind: 'unavailable', detail: 'down' } as const, 503],
  ])('answers an envelope-less channel with the status meaning %s', async (_case, failure, status) => {
    const stream = new Request('http://host.invalid/api/events.mux')
    expect((await refusalResponse(stream, failure)).status).toBe(status)
  })
})
