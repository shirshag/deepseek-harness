import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@gyaani/cordis'
import { credentialRef } from '@gyaani/dsh-credentials'
import LocalCredentialProvider from '@gyaani/dsh-credentials-local'
import { createLaunchEnvironmentSnapshot } from '@gyaani/dsh-launch-environment'
import WebRuntime from '@gyaani/dsh-web'
import * as tavilyPlugin from '@gyaani/dsh-web-search-tavily'
import {
  mapTavilyResponse,
  mapTavilyResult,
  TAVILY_PROVIDER_ID,
  TavilySearchProvider,
} from '@gyaani/dsh-web-search-tavily'
import type { TavilySearchProviderOptions } from '@gyaani/dsh-web-search-tavily'

const optionsWithoutKey: TavilySearchProviderOptions = {
  baseURL: 'https://api.tavily.test',
  searchDepth: 'basic',
  chunksPerSource: 3,
  topic: 'general',
  includeAnswer: false,
}

const options: TavilySearchProviderOptions = {
  ...optionsWithoutKey,
  apiKey: 'tvly-key',
}

const provider = (resolved: TavilySearchProviderOptions): TavilySearchProvider =>
  new TavilySearchProvider(() => resolved)

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Tavily result mapping', () => {
  it('maps ranked result fields and omits empty optional values', () => {
    expect(mapTavilyResult({
      url: 'https://a.test',
      title: 'A',
      content: 'Relevant excerpt',
      published_date: '2026-08-19',
    })).toEqual({
      url: 'https://a.test',
      title: 'A',
      snippet: 'Relevant excerpt',
      publishedAt: '2026-08-19',
    })
    expect(mapTavilyResult({ url: 'https://b.test', title: '', content: null }))
      .toEqual({ url: 'https://b.test' })
  })

  it('drops entries without a URL', () => {
    expect(mapTavilyResult({ url: '' })).toBeUndefined()
  })

  it('maps an optional answer and filters invalid sources', () => {
    expect(mapTavilyResponse({
      answer: 'Summary',
      results: [{ url: 'https://a.test', content: 'A' }, { url: '' }],
    })).toEqual({
      content: 'Summary',
      sources: [{ url: 'https://a.test', snippet: 'A' }],
      truncated: false,
    })
  })

  it('omits empty answers and non-string optional source fields', () => {
    expect(mapTavilyResponse({ answer: '', results: [{ url: 'https://a.test', title: null }] }))
      .toEqual({ sources: [{ url: 'https://a.test' }], truncated: false })
    expect(mapTavilyResponse({ answer: null, results: [] }))
      .toEqual({ sources: [], truncated: false })
    expect(mapTavilyResult({ url: 1 as never })).toBeUndefined()
  })
})

describe('Tavily provider availability', () => {
  it('requires a key path and valid resolved options', () => {
    expect(provider(optionsWithoutKey).available()).toBe(false)
    expect(provider(options).available()).toBe(true)
    expect(provider({ ...optionsWithoutKey, apiKey: '', resolveApiKey: async () => 'key' }).available()).toBe(true)
    expect(provider({ ...options, baseURL: 'not a url' }).available()).toBe(false)
    expect(provider({ ...options, chunksPerSource: 0 }).available()).toBe(false)
    expect(provider({ ...options, chunksPerSource: 1.5 }).available()).toBe(false)
    expect(provider({ ...options, chunksPerSource: 4 }).available()).toBe(false)
  })

  it('accepts every Tavily depth and topic and rejects unknown values', () => {
    for (const searchDepth of ['advanced', 'basic', 'fast', 'ultra-fast'] as const) {
      expect(provider({ ...options, searchDepth }).available()).toBe(true)
    }
    for (const topic of ['general', 'news', 'finance'] as const) {
      expect(provider({ ...options, topic }).available()).toBe(true)
    }
    expect(provider({ ...options, searchDepth: 'slow' as never }).available()).toBe(false)
    expect(provider({ ...options, topic: 'sports' as never }).available()).toBe(false)
  })
})

describe('Tavily request mapping', () => {
  it('sends Bearer auth and provider controls to POST /search', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ results: [] }))
    vi.stubGlobal('fetch', fetchMock)
    await new TavilySearchProvider(() => ({
      ...options,
      searchDepth: 'advanced',
      chunksPerSource: 2,
      topic: 'news',
      includeAnswer: true,
    })).search({ query: 'Gyaani', maxResults: 8 })

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.tavily.test/search')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tvly-key')
    expect(JSON.parse(init.body as string)).toEqual({
      query: 'Gyaani',
      search_depth: 'advanced',
      chunks_per_source: 2,
      max_results: 8,
      topic: 'news',
      include_answer: true,
      include_raw_content: false,
      include_images: false,
    })
  })

  it('caps the wire result count at Tavily maximum', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ results: [] }))
    vi.stubGlobal('fetch', fetchMock)
    await new TavilySearchProvider(() => options).search({ query: 'q', maxResults: 99 })
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(init.body as string)).toMatchObject({ max_results: 20 })
  })

  it('uses Tavily default result count and forwards the abort signal', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ results: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    await provider(options).search({ query: 'q' }, controller.signal)
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.signal).toBe(controller.signal)
    expect(JSON.parse(init.body as string)).toMatchObject({ max_results: 5 })
  })

  it('resolves a fresh credential for each operation', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ results: [] }))
    vi.stubGlobal('fetch', fetchMock)
    let key = 'first'
    const provider = new TavilySearchProvider(() => ({
      ...optionsWithoutKey,
      resolveApiKey: () => Promise.resolve(key),
    }))
    await provider.search({ query: 'one' })
    key = 'second'
    await provider.search({ query: 'two' })
    const calls = fetchMock.mock.calls as unknown as Array<[RequestInfo | URL, RequestInit]>
    expect(calls.map(([, init]) => (init.headers as Record<string, string>).authorization))
      .toEqual(['Bearer first', 'Bearer second'])
  })

  it('resolves a credential under an active cancellation signal', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ results: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    await provider({
      ...optionsWithoutKey,
      resolveApiKey: async () => 'resolved-key',
    }).search({ query: 'q' }, controller.signal)
    const [, init] = fetchMock.mock.calls[0] as unknown as [RequestInfo | URL, RequestInit]
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer resolved-key')
  })
})

describe('Tavily error handling', () => {
  it('reports a missing credential', async () => {
    const provider = new TavilySearchProvider(() => ({
      ...optionsWithoutKey,
      resolveApiKey: () => Promise.resolve(undefined),
      apiKeyEnv: 'TAVILY_API_KEY' as never,
    }))
    await expect(provider.search({ query: 'q' })).rejects.toThrow(expect.objectContaining({
      code: 'WEB_PROVIDER_CREDENTIAL_MISSING',
      message: expect.stringContaining('TAVILY_API_KEY'),
    }))
  })

  it('uses the default credential reference when no resolver exists', async () => {
    await expect(provider(optionsWithoutKey).search({ query: 'q' }))
      .rejects.toThrow('Tavily search has no API key for "TAVILY_API_KEY"')
  })

  it('rejects before credential resolution when already aborted', async () => {
    const resolveApiKey = vi.fn(async () => 'late-key')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    controller.abort(new Error('caller stopped'))
    await expect(provider({ ...optionsWithoutKey, resolveApiKey }).search({ query: 'q' }, controller.signal))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
    expect(resolveApiKey).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('aborts while credential resolution remains pending', async () => {
    const resolveApiKey = vi.fn(() => new Promise<string>(() => {}))
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const search = provider({ ...optionsWithoutKey, resolveApiKey }).search({ query: 'q' }, controller.signal)
    controller.abort(new Error('deadline'))
    await expect(search).rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
    expect(resolveApiKey).toHaveBeenCalledOnce()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps credential backend failure with and without a signal', async () => {
    const failed = { ...optionsWithoutKey, resolveApiKey: () => Promise.reject(new Error('backend failed')) }
    await expect(provider(failed).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({
        code: 'WEB_PROVIDER_ERROR',
        message: 'Tavily credential resolution failed: Error: backend failed',
      }))
    const controller = new AbortController()
    await expect(provider(failed).search({ query: 'q' }, controller.signal))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_ERROR' }))
  })

  it('observes cancellation triggered synchronously by credential resolution', async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(provider({
      ...optionsWithoutKey,
      resolveApiKey: () => {
        controller.abort(new Error('resolver cancelled caller'))
        return Promise.resolve('unused-key')
      },
    }).search({ query: 'q' }, controller.signal))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("uses Tavily's structured HTTP error", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ detail: { error: 'bad key' } }, { status: 401 })))
    await expect(new TavilySearchProvider(() => options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_ERROR', message: 'bad key' }))
  })

  it('handles string and empty JSON error details', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ detail: 'bad request' }, { status: 400 })))
    await expect(provider(options).search({ query: 'q' })).rejects.toThrow('bad request')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ detail: { error: '' } }, { status: 500 })))
    await expect(provider(options).search({ query: 'q' }))
      .rejects.toThrow('Tavily API error (HTTP 500)')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, { status: 429 })))
    await expect(provider(options).search({ query: 'q' }))
      .rejects.toThrow('Tavily API error (HTTP 429)')
  })

  it('keeps the HTTP status when the error body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('gateway down', { status: 502 })))
    await expect(new TavilySearchProvider(() => options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ message: 'Tavily API error (HTTP 502)' }))
  })

  it('maps network failure, invalid success bodies, and cancellation', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('offline'))))
    await expect(new TavilySearchProvider(() => options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_ERROR' }))

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ results: {} })))
    await expect(new TavilySearchProvider(() => options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ message: expect.stringContaining('unprocessable') }))

    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new DOMException('aborted', 'AbortError'))))
    await expect(new TavilySearchProvider(() => options).search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
  })

  it('surfaces custom-signal cancellation during fetch and body parsing', async () => {
    const fetchController = new AbortController()
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(new Error('custom abort')) }, { once: true })
      })))
    const searching = provider(options).search({ query: 'q' }, fetchController.signal)
    fetchController.abort(new Error('timeout'))
    await expect(searching).rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))

    for (const ok of [true, false]) {
      const parseController = new AbortController()
      const response = {
        ok,
        status: ok ? 200 : 500,
        json: () => {
          parseController.abort(new Error('body timeout'))
          return Promise.reject(new Error('custom parse abort'))
        },
      }
      vi.stubGlobal('fetch', vi.fn(async () => response as unknown as Response))
      await expect(provider(options).search({ query: 'q' }, parseController.signal))
        .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
    }
  })

  it('surfaces conventional aborts during success and error body parsing', async () => {
    for (const ok of [true, false]) {
      const response = {
        ok,
        status: ok ? 200 : 500,
        json: () => Promise.reject(new DOMException('aborted', 'AbortError')),
      }
      vi.stubGlobal('fetch', vi.fn(async () => response as unknown as Response))
      await expect(provider(options).search({ query: 'q' }))
        .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
    }
  })
})

describe('web-search-tavily plugin registration', () => {
  it('registers and disposes the provider', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ results: [] })))
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: TAVILY_PROVIDER_ID })
    const fiber = await ctx.plugin(tavilyPlugin, { apiKey: 'tvly-key' })
    await expect(ctx.web.search({ query: 'q' })).resolves.toMatchObject({ sources: [] })
    await fiber.dispose()
    await expect(ctx.web.search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' }))
  })

  it('has the namespace-plugin export form', () => {
    expect('default' in tavilyPlugin).toBe(false)
  })

  it('falls back to launch environment credentials and provider defaults', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ results: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    ctx.provide('launchEnvironment', createLaunchEnvironmentSnapshot([{
      source: 'process',
      values: { TAVILY_API_KEY: 'env-key' },
    }]))
    await ctx.plugin(WebRuntime, { searchProvider: TAVILY_PROVIDER_ID })
    await ctx.plugin(tavilyPlugin, {})
    await ctx.web.search({ query: 'q' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.tavily.com/search')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer env-key')
    expect(JSON.parse(init.body as string)).toMatchObject({
      search_depth: 'basic',
      chunks_per_source: 3,
      topic: 'general',
      include_answer: false,
    })
    await ctx.fiber.dispose()
  })

  it('fills provider defaults when direct apply receives an unresolved config object', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ results: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: TAVILY_PROVIDER_ID })
    tavilyPlugin.apply(ctx, { apiKey: 'literal-key' })
    await ctx.web.search({ query: 'q' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.tavily.com/search')
    expect(JSON.parse(init.body as string)).toMatchObject({
      search_depth: 'basic',
      chunks_per_source: 3,
      topic: 'general',
      include_answer: false,
    })
    await ctx.fiber.dispose()
  })

  it('treats an empty launch-environment credential as missing', async () => {
    const ctx = new Context()
    ctx.provide('launchEnvironment', createLaunchEnvironmentSnapshot([{
      source: 'process',
      values: { TAVILY_API_KEY: '' },
    }]))
    await ctx.plugin(WebRuntime, { searchProvider: TAVILY_PROVIDER_ID })
    await ctx.plugin(tavilyPlugin, { apiKey: '' })
    await expect(ctx.web.search({ query: 'q' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CREDENTIAL_MISSING' }))
    await ctx.fiber.dispose()
  })

  it('resolves stored and rotated credentials for successive searches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-tavily-credentials-'))
    const fetchMock = vi.fn(async () => jsonResponse({ results: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = new Context()
    try {
      ctx.provide('launchEnvironment', createLaunchEnvironmentSnapshot([]))
      await ctx.plugin(WebRuntime, { searchProvider: TAVILY_PROVIDER_ID })
      await ctx.plugin(LocalCredentialProvider, { path: join(dir, '.credentials.yaml'), watch: false })
      await ctx.plugin(tavilyPlugin, {})
      await expect(ctx.web.search({ query: 'missing' }))
        .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CREDENTIAL_MISSING' }))
      const ref = credentialRef('TAVILY_API_KEY')
      await ctx.credentials.set(ref, 'stored-key')
      await ctx.web.search({ query: 'stored' })
      await ctx.credentials.set(ref, 'rotated-key')
      await ctx.web.search({ query: 'rotated' })
      const calls = fetchMock.mock.calls as unknown as Array<[RequestInfo | URL, RequestInit]>
      expect(calls.map(([, init]) =>
        (init.headers as Record<string, string>).authorization))
        .toEqual(['Bearer stored-key', 'Bearer rotated-key'])
    } finally {
      await ctx.fiber.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
