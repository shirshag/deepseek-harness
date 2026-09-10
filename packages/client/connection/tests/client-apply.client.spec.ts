/**
 * Connection plugin browser-half apply: ctx.connection handle mounting, mode
 * selection off the page URL, and the single-consumer stream-loop ownership.
 */
import { Context } from '@gyaani/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply, type ConnectionHandle } from '../src/client/index.ts'
import type { RpcMessage } from '../src/client/api.ts'
import { RpcId } from '../src/client/api.ts'
import { FixtureApiClient } from '../src/client/fixture.ts'
import { ElectronApiClient } from '../src/client/electron-api-client.ts'
import { carrierFetch, getElectronDesktopBridge, type ElectronDesktopBridge, type ElectronStreamSinks } from '../src/client/electron-bridge.ts'
import { WebApiClient } from '../src/client/web-api-client.ts'

type Win = { location?: { hostname: string; search: string; origin?: string } }
type WebSocketGlobal = { WebSocket?: typeof WebSocket }
type WindowGlobal = { window?: Window }

/** One recorded unary request plus the sinks of any stream the case opened. */
interface DesktopStub {
  readonly bridge: ElectronDesktopBridge
  readonly seen: { url: string; method: string; body?: Uint8Array }[]
  sinks?: ElectronStreamSinks
  stopped: number
}

/** Publish a narrow `window.gyaaniDesktop` for one case and record its traffic. */
function installDesktopBridge(respond?: (request: { url: string; body?: Uint8Array }) => Uint8Array): DesktopStub {
  const stub: DesktopStub = {
    seen: [],
    stopped: 0,
    bridge: {
      async fetch(request) {
        stub.seen.push({
          url: request.url,
          method: request.method,
          ...(request.body === undefined ? {} : { body: request.body }),
        })
        return {
          status: 200,
          headers: [['content-type', 'application/json']],
          body: respond === undefined ? new Uint8Array() : respond(request),
        }
      },
      async openStream(_path, sinks) {
        stub.sinks = sinks
        return () => { stub.stopped += 1 }
      },
      async bundleUrl(url) { return `gyaani-plugin://bundle/?url=${encodeURIComponent(url)}` },
      async checkForUpdates() { /* the desktop shell owns the update check */ },
      async restartToUpdate() { /* the desktop shell owns the restart */ },
    },
  }
  ;(globalThis as WindowGlobal).window = { gyaaniDesktop: stub.bridge } as unknown as Window
  return stub
}

/** Echo one RPC envelope back as its successful server response. */
function rpcEcho(value: unknown): (request: { body?: Uint8Array }) => Uint8Array {
  return (request) => {
    const envelope = JSON.parse(new TextDecoder().decode(request.body)) as { rpcId: string }
    return new TextEncoder().encode(JSON.stringify({
      type: 'server-response', rpcId: envelope.rpcId, result: { ok: true, value },
    }))
  }
}

const originalWebSocket = globalThis.WebSocket
const originalWindow = (globalThis as WindowGlobal).window
const sockets: FakeWebSocket[] = []

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readonly url: string
  readyState = FakeWebSocket.CONNECTING

  constructor(url: string | URL) {
    super()
    this.url = String(url)
    sockets.push(this)
    queueMicrotask(() => {
      if (this.readyState !== FakeWebSocket.CONNECTING) return
      this.readyState = FakeWebSocket.OPEN
      this.dispatchEvent(new Event('open'))
    })
  }

  close(): void {
    if (this.readyState === FakeWebSocket.CLOSED) return
    this.readyState = FakeWebSocket.CLOSED
    this.dispatchEvent(new Event('close'))
  }

  receive(data: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data }))
  }
}

afterEach(() => {
  delete (globalThis as Win).location
  sockets.length = 0
  if (originalWebSocket === undefined) delete (globalThis as WebSocketGlobal).WebSocket
  else globalThis.WebSocket = originalWebSocket
  if (originalWindow === undefined) delete (globalThis as WindowGlobal).window
  else (globalThis as WindowGlobal).window = originalWindow
})

async function mount(): Promise<ConnectionHandle> {
  const ctx = new Context()
  await ctx.plugin({ apply, inject: [] })
  const handle = ctx.get('connection') as ConnectionHandle | undefined
  if (handle === undefined) throw new Error('ctx.connection not provided')
  return handle
}

describe('connection client apply', () => {
  it('mounts ctx.connection with the real client when no ?fixture switch is present', async () => {
    ;(globalThis as Win).location = { hostname: 'localhost', search: '' }
    const handle = await mount()
    expect(handle.api).toBeInstanceOf(WebApiClient)
    expect(handle.isLoopback).toBe(true)
  })

  it('selects the fixture client under ?fixture (and with no location at all stays real)', async () => {
    ;(globalThis as Win).location = { hostname: '127.0.0.1', search: '?fixture' }
    expect((await mount()).api).toBeInstanceOf(FixtureApiClient)
    delete (globalThis as Win).location
    const handle = await mount()
    expect(handle.api).toBeInstanceOf(WebApiClient)
    expect(handle.isLoopback).toBe(true)
  })

  it('reports non-loopback page authority through the connection handle', async () => {
    ;(globalThis as Win).location = { hostname: '192.0.2.20', search: '' }
    expect((await mount()).isLoopback).toBe(false)
  })

  it('selects the Electron carrier, keeps it loopback-only, and sends RPC through its internal authority', async () => {
    const stub = installDesktopBridge(rpcEcho({ ref: 'goal-1' }))
    ;(globalThis as Win).location = { hostname: 'desktop.invalid', search: '', origin: 'gyaani-app://desktop' }
    const handle = await mount()
    expect(handle.api).toBeInstanceOf(ElectronApiClient)
    expect(handle.isLoopback).toBe(true)
    await expect(handle.rpc.call('/api', 'goals/create', { args: {} }))
      .resolves.toEqual({ ok: true, value: { ref: 'goal-1' } })
    expect(stub.seen[0]?.url).toBe('http://dsh.internal/api/goals/create')
  })

  it('start() hands out one loop, rejects a second consumer, and stop() aborts the streams', async () => {
    ;(globalThis as Win).location = { hostname: 'localhost', search: '?fixture' }
    const handle = await mount()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const descriptions: Array<boolean | undefined> = []
    const stopThrowing = handle.hostDescription.subscribe(() => { throw new Error('subscriber bug') })
    const stopDescription = handle.hostDescription.subscribe(() => {
      descriptions.push(handle.hostDescription.getSnapshot()?.canOpenPath)
    })
    expect(handle.hostDescription.getSnapshot()).toBeUndefined()
    // config omitted: the `config ?? {}` default arm is part of the surface.
    let connected = 0
    const loop = handle.start({ onConnected: () => { connected++ } })
    expect(() => handle.start({})).toThrow(/already owned by another consumer/)
    await vi.waitFor(() => {
      expect(handle.hostDescription.getSnapshot()?.canOpenPath).toBe(true)
    })
    loop.stop() // teardown must not throw; the fixture streams abort quietly
    expect(handle.hostDescription.getSnapshot()).toBeUndefined()
    expect(descriptions).toEqual([true, undefined])
    expect(connected).toBe(1)
    expect(errorSpy).toHaveBeenCalledTimes(2)
    stopThrowing()
    stopDescription()
    errorSpy.mockRestore()
  })

  it('does not announce a generation synchronously stopped by a description subscriber', async () => {
    ;(globalThis as Win).location = { hostname: 'localhost', search: '?fixture' }
    const handle = await mount()
    const owner: { loop?: ReturnType<ConnectionHandle['start']> } = {}
    let sawDescription = false
    const stopDescription = handle.hostDescription.subscribe(() => {
      if (handle.hostDescription.getSnapshot() === undefined) return
      sawDescription = true
      owner.loop?.stop()
    })
    const connected = vi.fn()
    const loop = handle.start({ onConnected: connected })
    owner.loop = loop
    try {
      await vi.waitFor(() => { expect(sawDescription).toBe(true) })
      expect(handle.hostDescription.getSnapshot()).toBeUndefined()
      expect(connected).not.toHaveBeenCalled()
    } finally {
      stopDescription()
      loop.stop()
    }
  })

  it('retracts the host description while reconnecting and republishes the next generation', async () => {
    ;(globalThis as Win).location = { hostname: 'localhost', search: '?fixture' }
    const handle = await mount()
    const descriptions: Array<boolean | undefined> = []
    const reconnectSnapshots: Array<boolean | undefined> = []
    const stopDescription = handle.hostDescription.subscribe(() => {
      descriptions.push(handle.hostDescription.getSnapshot()?.canOpenPath)
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const loop = handle.start({
      onStateChange: (state) => {
        if (state === 'reconnecting') {
          reconnectSnapshots.push(handle.hostDescription.getSnapshot()?.canOpenPath)
        }
      },
    }, { backoffBaseMs: 10, backoffFactor: 1, backoffMaxMs: 10, streamOpenTimeoutMs: 500 })
    try {
      await vi.waitFor(() => {
        expect(handle.hostDescription.getSnapshot()?.canOpenPath).toBe(true)
      })
      const timing = (globalThis as Record<string, unknown>).__fxTiming as
        | { breakStreams(): void }
        | undefined
      if (timing === undefined) throw new Error('fixture timing hooks missing')
      timing.breakStreams()

      await vi.waitFor(() => { expect(reconnectSnapshots).toEqual([undefined]) })
      await vi.waitFor(() => { expect(descriptions).toEqual([true, undefined, true]) })
      expect(handle.hostDescription.getSnapshot()?.canOpenPath).toBe(true)
    } finally {
      stopDescription()
      loop.stop()
      warnSpy.mockRestore()
    }
  })

  it('WebApiClient keeps unary calls and respond on globalThis.fetch', async () => {
    ;(globalThis as Win).location = { hostname: 'localhost', search: '' }
    const handle = await mount()
    const original = globalThis.fetch
    const seen: string[] = []
    globalThis.fetch = (input: URL | RequestInfo) => {
      seen.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      return Promise.resolve(new Response('{}', { status: 200 }))
    }
    try {
      // Schema rejection is fine — the transport hop is the assertion.
      await (handle.api as WebApiClient).host.describe({}).catch(() => undefined)
      await handle.api.respond({
        type: 'client-response',
        rpcId: RpcId('response-over-http'),
        result: { ok: true, value: {} },
      }).catch(() => undefined)
    } finally {
      globalThis.fetch = original
    }
    expect(seen.some(u => u.includes('/api/host.describe'))).toBe(true)
    expect(seen.some(u => u.includes('/api/respond'))).toBe(true)
  })

  it('opens one WebSocket per downlink, parses frames, and aborts both without using fetch', async () => {
    ;(globalThis as Win).location = {
      hostname: 'localhost', search: '', origin: 'http://localhost:3080',
    }
    ;(globalThis as WebSocketGlobal).WebSocket = FakeWebSocket as unknown as typeof WebSocket
    const fetch = vi.spyOn(globalThis, 'fetch')
    const client = (await mount()).api as WebApiClient
    const envelopes: RpcMessage[][] = []
    client.subscribeEnvelopes((batch) => { envelopes.push([...batch]) })
    const opened: string[] = []
    const muxAbort = new AbortController()
    const hostAbort = new AbortController()
    const mux = client.events.mux({}, muxAbort.signal, () => { opened.push('mux') })[Symbol.asyncIterator]()
    const host = client.events.host({}, hostAbort.signal, () => { opened.push('host') })[Symbol.asyncIterator]()
    const muxFrame = mux.next()
    const hostFrame = host.next()
    await vi.waitFor(() => { expect(sockets).toHaveLength(2) })
    expect(sockets.map(socket => socket.url)).toEqual([
      'ws://localhost:3080/api/events.mux',
      'ws://localhost:3080/api/events.host',
    ])
    await vi.waitFor(() => { expect(opened).toEqual(['mux', 'host']) })

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    sockets[0]!.receive(new Uint8Array([1, 2, 3]))
    sockets[1]!.receive(JSON.stringify({ type: 'server-request', rpcId: 'bad', method: 'host/session-status', payload: {} }))
    sockets[0]!.receive(JSON.stringify({
      type: 'server-request',
      rpcId: 'mux-browser',
      method: 'session/subscribed',
      payload: { type: 'session/subscribed', sessionId: 'session-browser', lastSeq: 8 },
    }))
    sockets[1]!.receive(JSON.stringify({
      type: 'server-request',
      rpcId: 'host-browser',
      method: 'host/remote-event',
      payload: { type: 'host/remote-event', event: 'commands/change', args: [] },
    }))
    expect(await muxFrame).toMatchObject({
      value: { rpcId: 'mux-browser', payload: { type: 'session/subscribed', lastSeq: 8 } },
    })
    expect(await hostFrame).toMatchObject({
      value: { rpcId: 'host-browser', payload: { type: 'host/remote-event', event: 'commands/change' } },
    })
    expect(errors).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => { expect(envelopes.flat()).toHaveLength(2) })
    expect(fetch).not.toHaveBeenCalled()

    const muxEnd = mux.next()
    const hostEnd = host.next()
    muxAbort.abort()
    hostAbort.abort()
    await expect(muxEnd).resolves.toMatchObject({ done: true })
    await expect(hostEnd).resolves.toMatchObject({ done: true })
    expect(sockets.every(socket => socket.readyState === FakeWebSocket.CLOSED)).toBe(true)
    errors.mockRestore()
    fetch.mockRestore()
  })

  it('maps an HTTPS page origin to a secure WebSocket URL', async () => {
    ;(globalThis as Win).location = {
      hostname: 'harness.example', search: '', origin: 'https://harness.example',
    }
    ;(globalThis as WebSocketGlobal).WebSocket = FakeWebSocket as unknown as typeof WebSocket
    const client = (await mount()).api
    const abort = new AbortController()
    const iterator = client.events.mux({}, abort.signal)[Symbol.asyncIterator]()
    const pending = iterator.next()
    await vi.waitFor(() => { expect(sockets[0]?.url).toBe('wss://harness.example/api/events.mux') })
    abort.abort()
    await expect(pending).resolves.toMatchObject({ done: true })
  })

  it('closes a WebSocket immediately when its signal was already aborted', async () => {
    ;(globalThis as Win).location = {
      hostname: 'localhost', search: '', origin: 'http://localhost:3080',
    }
    ;(globalThis as WebSocketGlobal).WebSocket = FakeWebSocket as unknown as typeof WebSocket
    const client = (await mount()).api
    const abort = new AbortController()
    abort.abort()
    const iterator = client.events.mux({}, abort.signal)[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toMatchObject({ done: true })
    expect(sockets).toHaveLength(1)
    expect(sockets[0]?.readyState).toBe(FakeWebSocket.CLOSED)
  })

  it('carries RPC calls without requiring secure-context randomUUID', async () => {
    ;(globalThis as Win).location = { hostname: 'localhost', search: '' }
    vi.stubGlobal('crypto', {
      getRandomValues(bytes: Uint8Array) {
        return bytes.fill(0)
      },
    })
    const handle = await mount()
    const original = globalThis.fetch
    const seen: { url: string; body: unknown }[] = []
    globalThis.fetch = async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (typeof init?.body !== 'string') throw new TypeError('expected a JSON string request body')
      const body = JSON.parse(init.body) as { rpcId: string }
      seen.push({ url, body })
      return Response.json({
        type: 'server-response',
        rpcId: body.rpcId,
        result: { ok: true, value: { ref: 'goal-1' } },
      })
    }
    try {
      await expect(handle.rpc.call('/api', 'goals/create', { args: { agentId: 'agent-1' } }))
        .resolves.toEqual({ ok: true, value: { ref: 'goal-1' } })
    } finally {
      globalThis.fetch = original
      vi.unstubAllGlobals()
    }
    expect(seen).toHaveLength(1)
    expect(seen[0]?.url).toBe('http://dsh.internal/api/goals/create')
    expect(seen[0]?.body).toMatchObject({
      type: 'client-request',
      rpcId: '00000000-0000-4000-8000-000000000000',
      method: 'goals/create',
      payload: { args: { agentId: 'agent-1' } },
    })
  })

  it('validates generic RPC transport failures, correlation, and targets', async () => {
    ;(globalThis as Win).location = {
      hostname: 'harness.example', search: '', origin: 'https://harness.example',
    }
    const handle = await mount()
    const original = globalThis.fetch
    const abort = new AbortController()
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('unavailable', { status: 503 }))
    try {
      await expect(handle.rpc.call('/api', 'goals/create', {}, abort.signal))
        .rejects.toThrow('HTTP 503')
      expect(globalThis.fetch).toHaveBeenCalledWith(
        new URL('https://harness.example/api/goals/create'),
        expect.objectContaining({ signal: abort.signal }),
      )

      ;(globalThis as Win).location = { hostname: 'localhost', search: '', origin: 'null' }
      globalThis.fetch = vi.fn().mockResolvedValue(Response.json({
        type: 'server-response',
        rpcId: 'different-rpc',
        result: { ok: true, value: null },
      }))
      await expect(handle.rpc.call('/api', 'goals/create', {})).rejects.toThrow('rpcId mismatch')
      const fetch = vi.mocked(globalThis.fetch)
      expect(fetch.mock.calls[0]?.[0]).toEqual(new URL('http://dsh.internal/api/goals/create'))
      expect(fetch.mock.calls[0]?.[1]).not.toHaveProperty('signal')
    } finally {
      globalThis.fetch = original
    }

    for (const [channel, endpoint] of [
      ['api2', 'goals/create'],
      ['/api/path', 'goals/create'],
      ['/api', ''],
      ['/api', '.'],
      ['/api', '..'],
      ['/api', 'goals//create'],
      ['/api', 'goals/create?unsafe'],
    ] as const) {
      await expect(handle.rpc.call(channel, endpoint, {})).rejects.toThrow('invalid RPC target')
    }
  })

  it('carries Goal Remotes over the same state as the client-only fixture API', async () => {
    ;(globalThis as Win).location = { hostname: 'localhost', search: '?fixture' }
    const handle = await mount()
    const created = await handle.rpc.call('/api', 'goals/create', {
      args: { agentId: 'fx-alpha', request: { objective: 'fixture remote' } },
    })
    expect(created).toMatchObject({ ok: true, value: { ref: { revision: 1 } } })
    if (!created.ok) throw new Error('fixture Goal create failed')
    const ref = (created.value as { ref: { id: string; revision: number } }).ref
    const edited = await handle.rpc.call('/api', 'goals/edit', {
      args: { agentId: 'fx-alpha', ref, request: { objective: 'edited fixture remote' } },
    })
    expect(edited).toMatchObject({ ok: true, value: { objective: 'edited fixture remote', revision: 2 } })
    const editedRef = { id: ref.id, revision: 2 }
    const paused = await handle.rpc.call('/api', 'goals/pause', {
      args: { agentId: 'fx-alpha', ref: editedRef },
    })
    expect(paused).toMatchObject({ ok: true, value: { phase: 'paused', activation: 'disarmed', revision: 3 } })
    const resumed = await handle.rpc.call('/api', 'goals/resume', {
      args: { agentId: 'fx-alpha', ref: { id: ref.id, revision: 3 } },
    })
    expect(resumed).toMatchObject({ ok: true, value: { phase: 'active', activation: 'armed', revision: 4 } })
    const completed = await handle.rpc.call('/api', 'goals/complete', {
      args: { agentId: 'fx-alpha', ref: { id: ref.id, revision: 4 } },
    })
    expect(completed).toMatchObject({ ok: true, value: { phase: 'complete', activation: 'disarmed', revision: 5 } })
    await expect(handle.rpc.call('/api', 'goals/clear', {
      args: { agentId: 'fx-alpha', ref: { id: ref.id, revision: 5 } },
    })).resolves.toEqual({ ok: true, value: { id: ref.id, revision: 6 } })
    await expect(handle.rpc.call('/other', 'goals/create', {})).rejects.toThrow(/channel.*unavailable/)
    await expect(handle.rpc.call('/api', 'unknown/read', { args: { agentId: 'fx-alpha' } }))
      .rejects.toThrow(/endpoint.*unavailable/)
  })
})

/** Reach the carrier's protected transport aspects the way the base class does. */
class ProbeElectronApiClient extends ElectronApiClient {
  probeFetch(input: URL, init?: RequestInit): Promise<Response> {
    return this.doFetch(input, init)
  }

  probeBase(): string {
    return this.resolveBase()
  }
}

/** Read one stream response until it closes or errors. */
async function drain(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (reader === undefined) throw new Error('stream response has no body')
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text
    text += new TextDecoder().decode(value)
  }
}

describe('Electron API carrier', () => {
  it('marshals a unary request across the bridge and rebuilds its response', async () => {
    const stub = installDesktopBridge(() => new TextEncoder().encode('{"ok":true}'))
    const client = new ProbeElectronApiClient()
    const response = await client.probeFetch(new URL('http://dsh.internal/api/session.list'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"payload":{}}',
    })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ ok: true })
    expect(stub.seen[0]?.method).toBe('POST')
    expect(new TextDecoder().decode(stub.seen[0]?.body)).toBe('{"payload":{}}')
  })

  it('sends no body for a GET and pins the internal authority', async () => {
    const stub = installDesktopBridge()
    const client = new ProbeElectronApiClient()
    await client.probeFetch(new URL('http://dsh.internal/api/session.list'))
    expect(stub.seen[0]).toEqual({ url: 'http://dsh.internal/api/session.list', method: 'GET' })
    expect(client.probeBase()).toBe('http://dsh.internal')
  })

  it('refuses to dispatch when the renderer has no bridge', async () => {
    delete (globalThis as WindowGlobal).window
    await expect(new ProbeElectronApiClient().probeFetch(new URL('http://dsh.internal/api/session.list')))
      .rejects.toThrow('Electron bridge is unavailable')
    expect(getElectronDesktopBridge()).toBeUndefined()
  })

  it('turns the stream sinks into a Fetch body and ends with the host', async () => {
    const stub = installDesktopBridge()
    const response = await new ProbeElectronApiClient().probeFetch(new URL('http://dsh.internal/api/events.mux'))
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    stub.sinks?.onChunk(new TextEncoder().encode('data: one\n\n'))
    stub.sinks?.onEnd()
    await expect(drain(response)).resolves.toBe('data: one\n\n')
    // A closed stream ignores late frames instead of enqueueing onto a closed controller.
    expect(() => { stub.sinks?.onChunk(new TextEncoder().encode('late')) }).not.toThrow()
    stub.sinks?.onEnd()
  })

  it('fails the stream body when the host reports an error', async () => {
    const stub = installDesktopBridge()
    const response = await new ProbeElectronApiClient().probeFetch(new URL('http://dsh.internal/api/events.host'))
    stub.sinks?.onError('host stream failed')
    await expect(drain(response)).rejects.toThrow('host stream failed')
    stub.sinks?.onError('ignored after close')
  })

  it('stops the host stream when the caller aborts', async () => {
    const stub = installDesktopBridge()
    const abort = new AbortController()
    const response = await new ProbeElectronApiClient()
      .probeFetch(new URL('http://dsh.internal/api/events.mux'), { signal: abort.signal })
    abort.abort()
    expect(stub.stopped).toBe(1)
    await expect(drain(response)).resolves.toBe('')
  })

  it('stops a stream whose caller aborted before the host answered', async () => {
    const stub = installDesktopBridge()
    const abort = new AbortController()
    abort.abort()
    const response = await new ProbeElectronApiClient()
      .probeFetch(new URL('http://dsh.internal/api/events.mux'), { signal: abort.signal })
    expect(stub.stopped).toBe(1)
    await expect(drain(response)).resolves.toBe('')
  })

  it('stops the host stream when the reader cancels', async () => {
    const stub = installDesktopBridge()
    const response = await new ProbeElectronApiClient().probeFetch(new URL('http://dsh.internal/api/events.mux'))
    await response.body?.cancel()
    expect(stub.stopped).toBe(1)
  })

  it('releases a stream handle that arrives after the caller already aborted', async () => {
    installDesktopBridge()
    const window = (globalThis as WindowGlobal).window as unknown as { gyaaniDesktop: ElectronDesktopBridge }
    let answer: (() => void) | undefined
    let stopped = 0
    window.gyaaniDesktop = {
      ...window.gyaaniDesktop,
      openStream: async () => {
        await new Promise<void>((resolve) => { answer = resolve })
        return () => { stopped += 1 }
      },
    }
    const abort = new AbortController()
    const pending = new ProbeElectronApiClient()
      .probeFetch(new URL('http://dsh.internal/api/events.mux'), { signal: abort.signal })
    // The abort lands while the host is still opening, so there is no handle
    // to stop yet; it must be released the moment it arrives.
    abort.abort()
    answer?.()
    const response = await pending
    expect(stopped).toBe(1)
    await expect(drain(response)).resolves.toBe('')
  })

  it('surfaces a bridge that refuses to open the stream', async () => {
    installDesktopBridge()
    const window = (globalThis as WindowGlobal).window as unknown as { gyaaniDesktop: ElectronDesktopBridge }
    window.gyaaniDesktop = {
      ...window.gyaaniDesktop,
      openStream: () => Promise.reject(new Error('stream path is not allowed')),
    }
    await expect(new ProbeElectronApiClient().probeFetch(new URL('http://dsh.internal/api/events.mux')))
      .rejects.toThrow('stream path is not allowed')
  })

  it('carrierFetch uses the bridge in the shell and browser fetch outside it', async () => {
    const stub = installDesktopBridge(() => new TextEncoder().encode('bridged'))
    await expect((await carrierFetch('http://dsh.internal/api/goals/create', { method: 'POST', body: 'x' })).text())
      .resolves.toBe('bridged')
    expect(stub.seen).toHaveLength(1)

    delete (globalThis as WindowGlobal).window
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('browser'))
    await expect((await carrierFetch('http://dsh.internal/api/goals/create')).text()).resolves.toBe('browser')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    fetchSpy.mockRestore()
  })
})
