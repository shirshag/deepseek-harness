/**
 * How the browser names its caller: the headers on the HTTP legs, the
 * subprotocol tokens on the downlinks, and the settlement gate the connection
 * loop waits on.
 *
 * The encoding is checked against the Host's own decoder rather than against a
 * fixed string, because the two halves live in separate typecheck programs and
 * a drift between them is invisible until a real sign-in fails.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { AbstractApiClient } from '@gyaani/dsh-host-apiproxy/client'
import { createCallerCredential, encodeSocketToken, type CallerAccess } from '../src/client/caller-credential.ts'
import { ORG_HEADER, SOCKET_BEARER_PREFIX, SOCKET_ORG_PREFIX, SOCKET_PROTOCOL } from '../src/wire-credential.ts'
import { WebApiClient } from '../src/client/web-api-client.ts'

type WebSocketGlobal = { WebSocket?: typeof WebSocket }
type Win = { location?: { origin: string } }

const originalWebSocket = globalThis.WebSocket
const originalFetch = globalThis.fetch

afterEach(() => {
  if (originalWebSocket === undefined) delete (globalThis as WebSocketGlobal).WebSocket
  else globalThis.WebSocket = originalWebSocket
  globalThis.fetch = originalFetch
  delete (globalThis as Win).location
})

/** Answer one client-request envelope successfully, echoing its minted rpcId. */
function echo(body: string): Response {
  const { rpcId } = JSON.parse(body) as { rpcId: string }
  return Response.json({ type: 'server-response', rpcId, result: { ok: true, value: { items: [] } } })
}

/** An access service standing in for one signed-in (or signed-out) tab. */
function access(overrides: Partial<CallerAccess> = {}): CallerAccess {
  return {
    callerBearer: async () => 'token-a',
    activeOrgId: () => 'org-1',
    whenSettled: async () => {},
    ...overrides,
  }
}

describe('createCallerCredential', () => {
  it('names the caller and the organization it declares', async () => {
    const credential = createCallerCredential(() => access())
    expect(await credential.headers()).toEqual({
      authorization: 'Bearer token-a',
      [ORG_HEADER]: 'org-1',
    })
  })

  it('omits the organization rather than declaring an empty one', async () => {
    const credential = createCallerCredential(() => access({ activeOrgId: () => undefined }))
    expect(await credential.headers()).toEqual({ authorization: 'Bearer token-a' })
  })

  it.each([
    ['no access service is mounted', undefined],
    ['the tab has no session', access({ callerBearer: async () => undefined })],
  ])('names nobody when %s', async (_case, service: CallerAccess | undefined) => {
    const credential = createCallerCredential(() => service)
    expect(await credential.headers()).toEqual({})
    expect(await credential.socketProtocols()).toEqual([])
  })

  it('reads the service per call, so a sign-in after boot is picked up', async () => {
    const mounted: { service?: CallerAccess } = {}
    const credential = createCallerCredential(() => mounted.service)
    expect(await credential.headers()).toEqual({})
    mounted.service = access()
    expect(await credential.headers()).toMatchObject({ authorization: 'Bearer token-a' })
  })

  it('encodes both components as subprotocol tokens the Host decodes back', async () => {
    const credential = createCallerCredential(() => access())
    const [bearerToken, orgToken] = await credential.socketProtocols()
    expect(Buffer.from(bearerToken?.slice(SOCKET_BEARER_PREFIX.length) ?? '', 'base64url').toString()).toBe('token-a')
    expect(Buffer.from(orgToken?.slice(SOCKET_ORG_PREFIX.length) ?? '', 'base64url').toString()).toBe('org-1')
  })

  it('offers only the bearer token when no organization is declared', async () => {
    const credential = createCallerCredential(() => access({ activeOrgId: () => undefined }))
    expect(await credential.socketProtocols()).toHaveLength(1)
  })

  it('waits on the service settling, and resolves when none is mounted', async () => {
    const whenSettled = vi.fn(async () => {})
    await createCallerCredential(() => access({ whenSettled })).ready()
    expect(whenSettled).toHaveBeenCalledOnce()
    await expect(createCallerCredential(() => undefined).ready()).resolves.toBeUndefined()
  })
})

describe('encodeSocketToken', () => {
  it('produces only characters an RFC 6455 subprotocol token may contain', () => {
    // `=` is the one base64 character a browser's own header serializer
    // rejects, so a padded encoding fails at the handshake, not at the Host.
    const token = encodeSocketToken('a'.repeat(10))
    expect(token).not.toContain('=')
    expect(token).toMatch(/^[A-Za-z0-9\-_]+$/)
  })

  it('round-trips a token whose base64 form would carry the substituted characters', () => {
    // `+` and `/` appear in standard base64 and are not token-legal; the
    // base64url alphabet replaces them, and the Host reverses the same map.
    const value = 'ÿþýü?~'
    expect(Buffer.from(encodeSocketToken(value), 'base64url').toString('utf8')).toBe(value)
  })

  it('round-trips a non-ASCII value through UTF-8 rather than mangling it', () => {
    expect(Buffer.from(encodeSocketToken('用户-ü'), 'base64url').toString('utf8')).toBe('用户-ü')
  })
})

describe('WebApiClient', () => {
  it('attaches the caller headers to a unary POST without displacing the protocol header', async () => {
    const seen: Request[] = []
    globalThis.fetch = (async (input: URL, init?: RequestInit) => {
      const request = new Request(input, init)
      seen.push(request)
      return echo(await request.clone().text())
    }) as unknown as typeof fetch
    // A credential that also tries to set content-type: the protocol header is
    // applied last precisely so an identity aspect can never turn a JSON POST
    // into one the Host's cross-site media-type fence would judge differently.
    const client = new WebApiClient({
      headers: async () => ({ authorization: 'Bearer token-a', 'content-type': 'text/plain' }),
      socketProtocols: async () => [],
      ready: async () => {},
    })
    await client.sessions.list({})
    expect(seen[0]?.headers.get('authorization')).toBe('Bearer token-a')
    expect(seen[0]?.headers.get('content-type')).toBe('application/json')
  })

  it('sends no identity headers at all when the graph mounts no access service', async () => {
    const seen: Request[] = []
    globalThis.fetch = (async (input: URL, init?: RequestInit) => {
      const request = new Request(input, init)
      seen.push(request)
      return echo(await request.clone().text())
    }) as unknown as typeof fetch
    await new WebApiClient().sessions.list({})
    expect(seen[0]?.headers.get('authorization')).toBeNull()
  })

  it('offers the framing token and the credential on a downlink open', async () => {
    const opened: { url: string; protocols?: string | string[] }[] = []
    class RecordingSocket extends EventTarget {
      static readonly CONNECTING = 0
      static readonly OPEN = 1
      static readonly CLOSED = 3
      readyState = RecordingSocket.CLOSED
      constructor(url: string | URL, protocols?: string | string[]) {
        super()
        opened.push({ url: String(url), ...protocols === undefined ? {} : { protocols } })
        queueMicrotask(() => { this.dispatchEvent(new Event('close')) })
      }
      close(): void { /* already closed for this case */ }
    }
    ;(globalThis as WebSocketGlobal).WebSocket = RecordingSocket as unknown as typeof WebSocket
    ;(globalThis as Win).location = { origin: 'http://harness.example' }
    const client = new WebApiClient(createCallerCredential(() => access()))
    for await (const _frame of client.events.mux({}, new AbortController().signal)) break
    expect(opened[0]?.protocols).toEqual([
      SOCKET_PROTOCOL,
      `${SOCKET_BEARER_PREFIX}${encodeSocketToken('token-a')}`,
      `${SOCKET_ORG_PREFIX}${encodeSocketToken('org-1')}`,
    ])
  })

  it('negotiates no subprotocol at all for a tab with no session', async () => {
    const opened: { protocols?: string | string[] }[] = []
    class RecordingSocket extends EventTarget {
      static readonly CONNECTING = 0
      static readonly OPEN = 1
      static readonly CLOSED = 3
      readyState = RecordingSocket.CLOSED
      constructor(_url: string | URL, protocols?: string | string[]) {
        super()
        opened.push(protocols === undefined ? {} : { protocols })
        queueMicrotask(() => { this.dispatchEvent(new Event('close')) })
      }
      close(): void { /* already closed for this case */ }
    }
    ;(globalThis as WebSocketGlobal).WebSocket = RecordingSocket as unknown as typeof WebSocket
    ;(globalThis as Win).location = { origin: 'http://harness.example' }
    const client = new WebApiClient()
    for await (const _frame of client.events.host({}, new AbortController().signal)) break
    expect(opened[0]).toEqual({})
  })
})

describe('AbstractApiClient.callerHeaders', () => {
  it('names nobody by default, so an in-process or IPC carrier sends no identity', async () => {
    class Probe extends AbstractApiClient {
      readonly sent: (Record<string, string> | undefined)[] = []
      protected doFetch(_input: URL, init?: RequestInit): Promise<Response> {
        this.sent.push(init?.headers as Record<string, string> | undefined)
        return Promise.resolve(echo(typeof init?.body === 'string' ? init.body : ''))
      }
    }
    const probe = new Probe()
    await probe.sessions.list({})
    expect(probe.sent[0]).toEqual({ 'content-type': 'application/json' })
  })
})
