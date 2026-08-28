import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@gyaani/cordis'
import type { Fiber } from '@gyaani/cordis'
import { SettingsProvider } from '@gyaani/dsh-settings'
import type { SettingsNamespace } from '@gyaani/dsh-settings'
import WebRuntime from '@gyaani/dsh-web'
import * as tavilyPlugin from '@gyaani/dsh-web-search-tavily'
import { WEB_SEARCH_TAVILY_SETTINGS_NAMESPACE } from '@gyaani/dsh-web-search-tavily'

class MemorySettings extends SettingsProvider {
  doc: Record<string, unknown> = {}

  get writable(): boolean {
    return true
  }

  protected load(): Promise<Record<string, unknown>> {
    return Promise.resolve(structuredClone(this.doc))
  }

  protected persist(ns: SettingsNamespace, section: Record<string, unknown>): Promise<void> {
    this.doc = { ...this.doc, [ns]: structuredClone(section) }
    return Promise.resolve()
  }
}

async function boot(): Promise<{ ctx: Context; settingsFiber: Fiber; pluginFiber: Fiber }> {
  const ctx = new Context()
  await ctx.plugin(WebRuntime, { searchProvider: 'tavily' })
  const settingsFiber = ctx.plugin(MemorySettings)
  await settingsFiber.await()
  const pluginFiber = ctx.plugin(tavilyPlugin, {
    apiKey: 'tvly-key',
    baseURL: 'https://entry.tavily.test',
  })
  await pluginFiber.await()
  return { ctx, settingsFiber, pluginFiber }
}

function jsonResponse(): Response {
  return new Response(JSON.stringify({ results: [] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

async function searchOnce(ctx: Context): Promise<{ url: string; body: Record<string, unknown> }> {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(jsonResponse()))
  fetchSpy.mockClear()
  await ctx.web.search({ query: 'anything' })
  const [url, init] = fetchSpy.mock.calls.at(-1) as unknown as [string, RequestInit]
  return { url, body: JSON.parse(init.body as string) as Record<string, unknown> }
}

describe('web-search-tavily settings section', () => {
  it('serves saved settings to the next search without re-registering', async () => {
    const bench = await boot()
    expect((await searchOnce(bench.ctx)).url).toContain('https://entry.tavily.test')
    await bench.ctx.settings.update(WEB_SEARCH_TAVILY_SETTINGS_NAMESPACE, {
      baseURL: 'https://saved.tavily.test',
      searchDepth: 'fast',
    })
    const next = await searchOnce(bench.ctx)
    expect(next.url).toContain('https://saved.tavily.test')
    expect(next.body).toMatchObject({ search_depth: 'fast' })
    await bench.ctx.fiber.dispose()
  })

  it('redacts the literal key from every described layer', async () => {
    const bench = await boot()
    await bench.ctx.settings.update(WEB_SEARCH_TAVILY_SETTINGS_NAMESPACE, { apiKey: 'tvly-secret' })
    const [descriptor] = bench.ctx.settings.describe({ redactSecrets: true })
      .filter(row => String(row.ns) === 'web-search-tavily')
    expect(JSON.stringify(descriptor)).not.toContain('tvly-secret')
    expect(descriptor?.secrets).toEqual([{ path: ['apiKey'], set: true }])
    await bench.ctx.fiber.dispose()
  })

  it('falls back to composition settings when the settings provider detaches', async () => {
    const bench = await boot()
    await bench.ctx.settings.update(WEB_SEARCH_TAVILY_SETTINGS_NAMESPACE, {
      baseURL: 'https://saved.tavily.test',
    })
    expect((await searchOnce(bench.ctx)).url).toContain('https://saved.tavily.test')
    await bench.settingsFiber.dispose()
    expect((await searchOnce(bench.ctx)).url).toContain('https://entry.tavily.test')
    await bench.ctx.fiber.dispose()
  })

  it('releases the namespace when the plugin unloads', async () => {
    const bench = await boot()
    expect(bench.ctx.settings.describe().map(row => String(row.ns))).toContain('web-search-tavily')
    await bench.pluginFiber.dispose()
    expect(bench.ctx.settings.describe().map(row => String(row.ns))).not.toContain('web-search-tavily')
    await bench.ctx.fiber.dispose()
  })
})
