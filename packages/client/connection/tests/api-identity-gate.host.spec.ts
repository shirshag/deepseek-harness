/**
 * The authentication chokepoint every `/api` carrier composes.
 *
 * What is asserted here is what a route can and cannot be reached with: that
 * a required identity has no anonymous path around it, that the two refusals
 * stay apart on the wire, and that the verified principal arrives at the
 * proxy as a call-context value rather than anything a payload could carry.
 */

import { PassThrough } from 'node:stream'
import { Context } from '@gyaani/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { ApiProxy, RpcCallContext, ServerResponse } from '@gyaani/dsh-host-apiproxy/api'
import type {
  WorkbenchCredential, WorkbenchIdentityResult, WorkbenchPrincipal,
} from '@gyaani/dsh-workbench-identity/types'
import type { WebRoute, WebServer, WebUpgradeRoute } from '@gyaani/dsh-host-webserver'
import { API_PATH, apply, inject, MUX_EVENTS_PATH } from '../src/index.ts'
import { createApiFetchHandler } from '../src/api-dispatch.ts'
import { ORG_HEADER, SOCKET_BEARER_PREFIX, SOCKET_PROTOCOL } from '../src/wire-credential.ts'

const PRINCIPAL = {
  clientId: 'client-1',
  organizationId: 'org-1',
  userId: 'user-1',
  permissions: new Set<string>(),
  verifiedUntil: 1,
} as unknown as WorkbenchPrincipal

function fakeHttpServer(routes: WebRoute[], upgrades: WebUpgradeRoute[]): WebServer {
  return {
    port: 0,
    register(route: WebRoute) {
      routes.push(route)
      return () => { routes.splice(routes.indexOf(route), 1) }
    },
    registerUpgrade(route: WebUpgradeRoute) {
      upgrades.push(route)
      return () => { upgrades.splice(upgrades.indexOf(route), 1) }
    },
    tapIndex: () => () => {},
  } as unknown as WebServer
}

/** One `session.list` envelope, the cheapest unprivileged route. */
function listRequest(headers: Record<string, string> = {}): Request {
  return new Request(`http://127.0.0.1${API_PATH}/session.list`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ type: 'client-request', rpcId: 'rpc-1', method: 'session.list', payload: {} }),
  })
}

interface Harness {
  readonly fetch: (request: Request) => Promise<Response>
  readonly upgrades: WebUpgradeRoute[]
  readonly seen: RpcCallContext[]
  readonly verify: ReturnType<typeof vi.fn>
  readonly dispose: () => Promise<void>
}

/**
 * Mount the plugin over a recording proxy and an optional identity provider.
 * @param options - whether authentication is required, and what verification answers.
 * @returns the composed handler plus what the routes observed.
 */
async function mount(options: {
  requireAuthenticated?: boolean
  verify?: (credential: WorkbenchCredential) => WorkbenchIdentityResult
} = {}): Promise<Harness> {
  const seen: RpcCallContext[] = []
  const routes: WebRoute[] = []
  const upgrades: WebUpgradeRoute[] = []
  const ctx = new Context()
  ctx.provide('webServer', fakeHttpServer(routes, upgrades))
  ctx.provide('apiProxy', {
    sessions: {
      list: (request: { rpcId: string }, call: RpcCallContext) => {
        seen.push(call)
        return Promise.resolve({ rpcId: request.rpcId, result: { ok: true, value: { sessions: [] } } })
      },
    },
    events: { mux: () => (async function* () { /* no frames before the case ends */ })() },
  } as unknown as ApiProxy)
  const verify = vi.fn((credential: WorkbenchCredential) =>
    Promise.resolve(options.verify?.(credential) ?? { ok: true, principal: PRINCIPAL }))
  if (options.verify !== undefined || options.requireAuthenticated === true) {
    ctx.provide('workbenchIdentity', { verify, forget: () => {} })
  }
  const fiber = ctx.plugin({ inject: [...inject], apply }, {
    trustedHosts: [],
    ...options.requireAuthenticated === undefined ? {} : { requireAuthenticated: options.requireAuthenticated },
  })
  await fiber.await()
  const handler = ctx.connection.apiFetchHandler()
  return {
    fetch: request => handler.fetch(request),
    upgrades,
    seen,
    verify,
    dispose: async () => { await fiber.dispose() },
  }
}

async function errorOf(response: Response): Promise<{ code: string; details: unknown }> {
  const body = await response.json() as ServerResponse
  if (body.result.ok) throw new Error('expected a refusal')
  return body.result.error
}

describe('the /api identity gate', () => {
  it('serves a caller anonymously when no provider is mounted and none is required', async () => {
    const harness = await mount()
    const response = await harness.fetch(listRequest())
    expect((await response.json() as ServerResponse).result.ok).toBe(true)
    expect(harness.seen[0]?.principal).toBeUndefined()
    await harness.dispose()
  })

  it('hands the verified principal to the route as a call-context value', async () => {
    const harness = await mount({ requireAuthenticated: true })
    const response = await harness.fetch(listRequest({
      authorization: 'Bearer token-a',
      [ORG_HEADER]: 'org-1',
    }))
    expect((await response.json() as ServerResponse).result.ok).toBe(true)
    expect(harness.seen[0]?.principal).toBe(PRINCIPAL)
    // The declared organization reaches the provider as a request to resolve,
    // never as something the gate itself honours.
    expect(harness.verify).toHaveBeenCalledWith(
      { bearer: 'token-a', declaredOrganizationId: 'org-1' },
      expect.anything(),
    )
    await harness.dispose()
  })

  it('refuses a call carrying no credential, and the route never runs', async () => {
    const harness = await mount({ requireAuthenticated: true })
    const response = await harness.fetch(listRequest())
    expect(await errorOf(response)).toMatchObject({ code: 'unauthenticated', details: { reason: 'missing' } })
    expect(harness.seen).toHaveLength(0)
    await harness.dispose()
  })

  it('serves an anonymous caller where a provider is mounted but none is required', async () => {
    const harness = await mount({ verify: () => ({ ok: true, principal: PRINCIPAL }) })
    const response = await harness.fetch(listRequest())
    expect((await response.json() as ServerResponse).result.ok).toBe(true)
    expect(harness.seen[0]?.principal).toBeUndefined()
    expect(harness.verify).not.toHaveBeenCalled()
    await harness.dispose()
  })

  it('refuses a rejected credential even where anonymous callers are served', async () => {
    // Not serving this one anonymously is the whole point: a caller that
    // presents something the server refuses has failed to authenticate, which
    // is different from never having claimed an identity at all.
    const harness = await mount({
      verify: () => ({ ok: false, failure: { kind: 'unauthenticated', reason: 'rejected' } }),
    })
    const response = await harness.fetch(listRequest({ authorization: 'Bearer token-a' }))
    expect(await errorOf(response)).toMatchObject({ code: 'unauthenticated', details: { reason: 'rejected' } })
    expect(harness.seen).toHaveLength(0)
    await harness.dispose()
  })

  it('reports an identity outage as retryable, never as a sign-out', async () => {
    const harness = await mount({
      verify: () => ({ ok: false, failure: { kind: 'unavailable', detail: 'ECONNREFUSED' } }),
    })
    expect((await errorOf(await harness.fetch(listRequest({ authorization: 'Bearer token-a' })))).code)
      .toBe('identity-unavailable')
    await harness.dispose()
  })

  it('fails closed when a required provider is gone by the time a request arrives', async () => {
    // The load assertion covers composition; this covers the window where the
    // provider was disposed afterwards (HMR, a failed reload), where serving
    // the call anonymously would be the very hole the setting closes.
    const ctx = new Context()
    ctx.provide('apiProxy', {} as unknown as ApiProxy)
    const handler = createApiFetchHandler(ctx, {
      events: 'stream',
      privilegedTrust: () => true,
      requireAuthenticated: true,
    })
    expect((await errorOf(await handler.fetch(listRequest()))).code).toBe('identity-unavailable')
  })

  it('refuses before the loopback pin, so an unauthenticated caller learns nothing about privileged methods', async () => {
    const harness = await mount({ requireAuthenticated: true })
    const response = await harness.fetch(new Request(`http://harness.example${API_PATH}/credentials.describe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }))
    expect((await errorOf(response)).code).toBe('unauthenticated')
    await harness.dispose()
  })

  it('answers an envelope-less event stream with a status, having nowhere to put an error body', async () => {
    const harness = await mount({ requireAuthenticated: true })
    expect((await harness.fetch(new Request(`http://127.0.0.1${MUX_EVENTS_PATH}`))).status).toBe(401)
    await harness.dispose()
  })

  it('fails the load when authentication is required and nothing can perform it', async () => {
    const ctx = new Context()
    ctx.provide('webServer', fakeHttpServer([], []))
    ctx.provide('apiProxy', {} as unknown as ApiProxy)
    await expect(ctx.plugin({ inject: [...inject], apply }, { requireAuthenticated: true }))
      .rejects.toThrow(/requireAuthenticated needs a workbenchIdentity provider/)
  })
})

describe('the WebSocket downlink identity gate', () => {
  /** Drive one upgrade route and report the raw bytes written to the socket. */
  async function upgrade(harness: Harness, headers: Record<string, string | string[]>): Promise<string> {
    let written = ''
    // A real Duplex, because a passing upgrade is handed to `ws`, which drives
    // the socket itself; a plain object stub would turn the success case into
    // an unhandled rejection instead of a result.
    const socket = Object.assign(new PassThrough(), {
      setTimeout: () => {},
      setNoDelay: () => {},
      setKeepAlive: () => {},
    })
    socket.end = ((chunk?: string) => { written = chunk ?? ''; return socket }) as typeof socket.end
    const route = harness.upgrades[0]
    if (route === undefined) throw new Error('no upgrade route registered')
    void route.handler(
      {
        url: MUX_EVENTS_PATH,
        method: 'GET',
        // A complete handshake, so a passing upgrade reaches `ws` rather than
        // being refused for a reason that has nothing to do with identity.
        headers: {
          host: '127.0.0.1',
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-key': Buffer.alloc(16).toString('base64'),
          'sec-websocket-version': '13',
          ...headers,
        },
      } as never,
      socket,
      Buffer.alloc(0),
    )
    // The gate is a round trip, so the refusal lands a turn after the handler returns.
    await new Promise(resolve => setTimeout(resolve, 0))
    return written
  }

  it('refuses an upgrade carrying no credential when one is required', async () => {
    const harness = await mount({ requireAuthenticated: true })
    expect(await upgrade(harness, {})).toContain('401 Unauthorized')
    await harness.dispose()
  })

  it('refuses a rejected credential', async () => {
    const harness = await mount({
      requireAuthenticated: true,
      verify: () => ({ ok: false, failure: { kind: 'unauthenticated', reason: 'expired' } }),
    })
    const offered = `${SOCKET_PROTOCOL}, ${SOCKET_BEARER_PREFIX}${Buffer.from('token-a').toString('base64url')}`
    expect(await upgrade(harness, { 'sec-websocket-protocol': offered })).toContain('401 Unauthorized')
    await harness.dispose()
  })

  it('reports an identity outage as retryable here too', async () => {
    const harness = await mount({
      requireAuthenticated: true,
      verify: () => ({ ok: false, failure: { kind: 'unavailable', detail: 'down' } }),
    })
    const offered = `${SOCKET_PROTOCOL}, ${SOCKET_BEARER_PREFIX}${Buffer.from('token-a').toString('base64url')}`
    expect(await upgrade(harness, { 'sec-websocket-protocol': offered })).toContain('503')
    await harness.dispose()
  })

  it('refuses an untrusted authority before reading any credential', async () => {
    const harness = await mount({ requireAuthenticated: true })
    expect(await upgrade(harness, { host: 'attacker.example' })).toContain('403 Forbidden')
    expect(harness.verify).not.toHaveBeenCalled()
    await harness.dispose()
  })

  it('lets a verified upgrade through to the downlink', async () => {
    const harness = await mount({ requireAuthenticated: true })
    const offered = `${SOCKET_PROTOCOL}, ${SOCKET_BEARER_PREFIX}${Buffer.from('token-a').toString('base64url')}`
    // Nothing is written to the socket: the downlink took it over instead.
    expect(await upgrade(harness, { 'sec-websocket-protocol': offered })).toBe('')
    expect(harness.verify).toHaveBeenCalledOnce()
    await harness.dispose()
  })

  it('serves an anonymous upgrade where none is required', async () => {
    const harness = await mount()
    expect(await upgrade(harness, {})).toBe('')
    await harness.dispose()
  })
})
