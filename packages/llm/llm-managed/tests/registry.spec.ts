/**
 * The registry: rows in, routes on `ctx.llm` out, with the token never
 * reachable from any published surface.
 */

import { describe, expect, it } from 'vitest'
import { createCipheriv, randomBytes } from 'node:crypto'
import { Context } from '@gyaani/cordis'
import LlmRuntime from '@gyaani/dsh-llm'
import ManagedModelRegistry, { CONNECTION_VERSION, resolveReasoning, sortRows } from '@gyaani/dsh-llm-managed'
import type { ManagedConnection, ManagedModelRow } from '@gyaani/dsh-llm-managed'

const KEY = randomBytes(32)
const SECRET = KEY.toString('base64')
const TOKEN = 'sealed-test-token'

function seal(connection: Partial<ManagedConnection>): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', KEY, iv)
  const payload = JSON.stringify({
    endpoint: 'https://gateway.example.test/v1',
    api: 'openai-completions',
    model: 'upstream-chat',
    token: TOKEN,
    ...connection,
  })
  const body = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()])
  return Buffer.concat([Buffer.from([CONNECTION_VERSION]), iv, body, cipher.getAuthTag()]).toString('base64')
}

function row(overrides: Partial<ManagedModelRow> = {}): ManagedModelRow {
  return {
    id: 'gyaani-fast',
    display_name: 'Gyaani Fast',
    connection: seal({}),
    context_window: 1_000_000,
    max_output_tokens: 8192,
    input_modalities: ['text'],
    reasoning: { efforts: [{ id: 'off' }, { id: 'high' }], default_effort: 'high' },
    sort_order: 10,
    enabled: true,
    ...overrides,
  }
}

/** A row with no `sort_order` at all, which `exactOptionalPropertyTypes` will not let an override spell. */
function unordered(id: string): ManagedModelRow {
  const { sort_order: _absent, ...rest } = row({ id })
  return rest
}

async function setup(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(ManagedModelRegistry, { secret: SECRET, keyDerivation: 'raw' })
  return ctx
}

describe('ManagedModelRegistry construction', () => {
  it('fails at load on a secret the derivation cannot use', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await expect(ctx.plugin(ManagedModelRegistry, { secret: randomBytes(8).toString('base64') }))
      .rejects.toThrow(/must decode to exactly 32 bytes/)
  })

  it('registers no route before the first publish, so nothing is served yet', async () => {
    const ctx = await setup()
    expect(ctx.managedModels.list()).toEqual([])
    expect(ctx.llm.listProviders().map(provider => provider.id)).not.toContain('gyaani-fast')
  })
})

describe('ManagedModelRegistry.publish', () => {
  it('registers one route per enabled row and serves the published capacities', async () => {
    const ctx = await setup()
    ctx.managedModels.publish([row()])
    expect(ctx.llm.listProviders().map(provider => provider.id)).toContain('gyaani-fast')
    const models = await ctx.llm.listModels('gyaani-fast')
    expect(models).toHaveLength(1)
    // The wire id is the upstream model from the sealed blob, because that is
    // the id pi-ai puts on the request.
    expect(models[0]?.id).toBe('upstream-chat')
    expect(models[0]?.name).toBe('Gyaani Fast')
    const resolved = await ctx.llm.resolveModelInfo('gyaani-fast', 'upstream-chat')
    expect(resolved.context?.contextWindow).toBe(1_000_000)
  })

  it('uses the admin id as the route key, so a renamed display name keeps the logged route', async () => {
    const ctx = await setup()
    ctx.managedModels.publish([row({ display_name: 'Renamed Later' })])
    expect(ctx.llm.listProviders().map(provider => provider.id)).toContain('gyaani-fast')
    expect(ctx.managedModels.list()[0]?.displayName).toBe('Renamed Later')
  })

  it('describes a disabled row without registering it or opening its blob', async () => {
    const ctx = await setup()
    ctx.managedModels.publish([row({ enabled: false, connection: 'not-even-valid-base64-envelope' })])
    expect(ctx.managedModels.list()).toEqual([{ id: 'gyaani-fast', displayName: 'Gyaani Fast', enabled: false }])
    expect(ctx.llm.listProviders().map(provider => provider.id)).not.toContain('gyaani-fast')
  })

  it('reconciles: a route absent from the next publish is revoked', async () => {
    const ctx = await setup()
    ctx.managedModels.publish([row({ id: 'route-a' }), row({ id: 'route-b' })])
    expect(ctx.llm.listProviders().map(provider => provider.id)).toEqual(
      expect.arrayContaining(['route-a', 'route-b']),
    )
    ctx.managedModels.publish([row({ id: 'route-b' })])
    const routes = ctx.llm.listProviders().map(provider => provider.id)
    expect(routes).toContain('route-b')
    expect(routes).not.toContain('route-a')
  })

  it('aborts the whole swap on a malformed row, leaving the previous set intact', async () => {
    const ctx = await setup()
    ctx.managedModels.publish([row({ id: 'route-a' })])
    expect(() => {
      ctx.managedModels.publish([
        row({ id: 'route-b' }),
        row({ id: 'route-c', context_window: 0 }),
      ])
    }).toThrow(/context_window must be a positive integer/)
    const routes = ctx.llm.listProviders().map(provider => provider.id)
    expect(routes).toContain('route-a')
    expect(routes).not.toContain('route-b')
    expect(routes).not.toContain('route-c')
  })

  it('refuses a duplicate route id rather than letting one shadow the other', async () => {
    const ctx = await setup()
    expect(() => { ctx.managedModels.publish([row(), row()]) }).toThrow(/duplicate published route "gyaani-fast"/)
  })

  it('refuses a row with no id', async () => {
    const ctx = await setup()
    expect(() => { ctx.managedModels.publish([row({ id: '' })]) }).toThrow(/has no id/)
  })

  it('clears every route on sign-out so the next user inherits none', async () => {
    const ctx = await setup()
    ctx.managedModels.publish([row()])
    ctx.managedModels.clear()
    expect(ctx.managedModels.list()).toEqual([])
    expect(ctx.llm.listProviders().map(provider => provider.id)).not.toContain('gyaani-fast')
  })

  it('reports the earliest enabled expiry, ignoring disabled rows', async () => {
    const ctx = await setup()
    expect(ctx.managedModels.earliestExpiry()).toBeUndefined()
    ctx.managedModels.publish([
      row({ id: 'late', connection_expires_at: 3_000 }),
      row({ id: 'early', connection_expires_at: 1_000 }),
      row({ id: 'parked', enabled: false, connection_expires_at: 500 }),
    ])
    expect(ctx.managedModels.earliestExpiry()).toBe(1_000)
  })
})

describe('the token never escapes', () => {
  it('appears in no published surface', async () => {
    const ctx = await setup()
    ctx.managedModels.publish([row()])
    const surfaces = JSON.stringify({
      summaries: ctx.managedModels.list(),
      providers: ctx.llm.listProviders(),
      models: await ctx.llm.listModels('gyaani-fast'),
      resolved: await ctx.llm.resolveModelInfo('gyaani-fast', 'upstream-chat'),
    })
    expect(surfaces).not.toContain(TOKEN)
    // The endpoint is equally absent from every readable surface.
    expect(surfaces).not.toContain('gateway.example.test')
  })

  it('names no credential reference, so nothing routes it through ctx.credentials', async () => {
    const ctx = await setup()
    ctx.managedModels.publish([row()])
    const provider = ctx.llm.listProviders().find(entry => entry.id === 'gyaani-fast')
    expect(JSON.stringify(provider ?? {})).not.toMatch(/apiKeyEnv/)
  })
})

describe('the shape the reference backend actually publishes', () => {
  // A mixed roster: one reasoning route and two that spell "does not reason"
  // as an empty block rather than by omitting it. `publish` stages the whole
  // set before committing, so refusing either of the latter two took the
  // picker from three models to none.
  it('publishes every route when two of three carry an empty reasoning block', async () => {
    const ctx = await setup()
    ctx.managedModels.publish([
      row({ id: 'gyaani-fast', display_name: 'Gyaani Fast', sort_order: 10 }),
      row({
        id: 'gpt-5-mini',
        display_name: 'GPT-5-Mini',
        connection: seal({ model: 'gpt-5-mini' }),
        context_window: 128_000,
        reasoning: { efforts: [], default_effort: '' },
        sort_order: 30,
      }),
      row({
        id: 'Grok-4.6',
        display_name: 'Grok-4.6',
        connection: seal({ model: 'grok-4.6' }),
        context_window: 128_000,
        reasoning: { efforts: [], default_effort: '' },
        sort_order: 30,
      }),
    ])
    expect(ctx.managedModels.list().map(entry => entry.id).sort())
      .toEqual(['Grok-4.6', 'gpt-5-mini', 'gyaani-fast'])
    expect(ctx.llm.listProviders().map(provider => provider.id).sort())
      .toEqual(['Grok-4.6', 'gpt-5-mini', 'gyaani-fast'])
  })

  // The reported failure: a sealed endpoint carrying the operation path. The
  // provider answered it with a 400 about a `response_id` of 'responses' —
  // the duplicated path segment — naming neither the route nor the endpoint.
  it('refuses a sealed endpoint that already carries its protocol’s request path', async () => {
    const ctx = await setup()
    expect(() => {
      ctx.managedModels.publish([row({
        id: 'gpt-5-mini',
        connection: seal({ endpoint: 'https://gateway.example.test/v1/responses', api: 'openai-responses' }),
        reasoning: { efforts: [] },
      })])
    }).toThrow(/baseURL ends in "\/responses"/)
    expect(ctx.llm.listProviders().map(provider => provider.id)).not.toContain('gpt-5-mini')
  })

  // Mixed case and a dot are legal here: `resolveProfiles` requires only a
  // non-empty route key, and the lowercase rule the Models page advertises
  // belongs to the settings namespace a custom provider is written into,
  // which a published route never touches.
  it('accepts a route id that the custom-provider form would reject', async () => {
    const ctx = await setup()
    ctx.managedModels.publish([row({ id: 'Grok-4.6', reasoning: { efforts: [] } })])
    expect(ctx.llm.listProviders().map(provider => provider.id)).toContain('Grok-4.6')
  })
})

describe('resolveReasoning', () => {
  it('maps off to pi-ai null and every other level to its own wire value', () => {
    expect(resolveReasoning({ efforts: [{ id: 'off' }, { id: 'high' }], default_effort: 'high' }, 'r'))
      .toEqual({ efforts: { off: null, high: 'high' }, default: 'high' })
  })

  it('treats an absent block as a non-reasoning route', () => {
    expect(resolveReasoning(undefined, 'r')).toBeUndefined()
  })

  // The reference backend publishes this shape for every non-reasoning model
  // rather than omitting the block. An earlier revision threw here, which
  // failed the whole staged publish and left the picker empty.
  it('reads an empty block as a non-reasoning route', () => {
    expect(resolveReasoning({ efforts: [] }, 'r')).toBeUndefined()
  })

  it('reads an empty block with an empty default_effort as a non-reasoning route', () => {
    expect(resolveReasoning({ efforts: [], default_effort: '' }, 'r')).toBeUndefined()
  })

  it('treats an empty default_effort beside real efforts as nominating none', () => {
    expect(resolveReasoning({ efforts: [{ id: 'high' }], default_effort: '' }, 'r'))
      .toEqual({ efforts: { high: 'high' } })
  })

  it('refuses an effort id outside pi-ai levels instead of dropping it', () => {
    expect(() => resolveReasoning({ efforts: [{ id: 'turbo' }] }, 'r')).toThrow(/"turbo", which is not one of/)
  })

  it('refuses a default effort the route does not publish', () => {
    expect(() => resolveReasoning({ efforts: [{ id: 'off' }], default_effort: 'high' }, 'r'))
      .toThrow(/names default effort "high", which it does not publish/)
  })
})

describe('toProfile field validation', () => {
  it('refuses an empty input_modalities rather than reading it as the text default', async () => {
    const ctx = await setup()
    expect(() => { ctx.managedModels.publish([row({ input_modalities: [] })]) })
      .toThrow(/publishes an empty input_modalities/)
  })

  it('refuses an input modality the adapter does not accept, naming it', async () => {
    const ctx = await setup()
    expect(() => { ctx.managedModels.publish([row({ input_modalities: ['text', 'video'] })]) })
      .toThrow(/publishes input modality "video", which is not one of/)
  })

  it.each([
    ['absent', undefined],
    ['empty', ''],
  ])('falls back to the route id when display_name is %s', async (_label, display) => {
    const ctx = await setup()
    const { display_name: _dropped, ...rest } = row({ id: 'gyaani-fast' })
    ctx.managedModels.publish([display === undefined ? rest : { ...rest, display_name: display }])
    expect(ctx.managedModels.list().map(entry => entry.displayName)).toEqual(['gyaani-fast'])
    expect(ctx.llm.listProviders().find(provider => provider.id === 'gyaani-fast')?.name)
      .toBe('gyaani-fast')
  })
})

describe('config defaults applied outside Schemastery', () => {
  // Programmatic construction bypasses schema normalization, so the plugin
  // re-applies both defaults itself. A test that always passes them would
  // leave that re-application unexercised.
  it('defaults keyDerivation to raw and repairDefaultModel to off', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    // Constructed directly rather than through `ctx.plugin`, which is the only
    // way to reach the re-applied defaults: the Loader resolves the schema
    // first, so a plugin-mounted registry never sees either field absent.
    const registry = new ManagedModelRegistry(ctx, { secret: SECRET })
    registry.publish([row()])
    expect(ctx.llm.listProviders().map(provider => provider.id)).toEqual(['gyaani-fast'])
    // repairDefaultModel defaulted off, so a context carrying no
    // agentDefaultModel is never consulted and the publish still commits.
    expect(registry.list().map(entry => entry.id)).toEqual(['gyaani-fast'])
  })
})

describe('sortRows', () => {
  it('orders by sort_order then id, and puts an unordered row last', () => {
    const ordered = sortRows([
      row({ id: 'c', sort_order: 20 }),
      unordered('z'),
      row({ id: 'a', sort_order: 20 }),
      row({ id: 'b', sort_order: 10 }),
    ])
    expect(ordered.map(entry => entry.id)).toEqual(['b', 'a', 'c', 'z'])
  })
})

/** A stand-in for the agent-default-model service, recording what it is asked to save. */
function defaults(current: { provider: string; model: string }, onSave?: () => Promise<void>): {
  currentSelection(): { provider: string; model: string }
  saveSelection(next: { provider: string; model: string }): Promise<void>
  saved: { provider: string; model: string }[]
} {
  const saved: { provider: string; model: string }[] = []
  return {
    saved,
    currentSelection: () => current,
    saveSelection: async (next) => {
      saved.push(next)
      if (onSave !== undefined) await onSave()
    },
  }
}

/** Mount the registry with the default-model repair switched on. */
async function repairing(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(ManagedModelRegistry, { secret: SECRET, keyDerivation: 'raw', repairDefaultModel: true })
  return ctx
}

describe('ManagedModelRegistry default-model repair', () => {
  it('leaves the stored default alone when the repair is off', async () => {
    const ctx = await setup()
    const service = defaults({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    ctx.provide('agentDefaultModel', service as never)
    ctx.managedModels.publish([row()])
    expect(service.saved).toEqual([])
  })

  it('repoints a default naming a route nobody publishes, using the upstream model id', async () => {
    const ctx = await repairing()
    const service = defaults({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    ctx.provide('agentDefaultModel', service as never)
    ctx.managedModels.publish([row()])
    expect(service.saved).toEqual([{ provider: 'gyaani-fast', model: 'upstream-chat' }])
  })

  it('takes the first route in picker order, not the first row as published', async () => {
    const ctx = await repairing()
    const service = defaults({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    ctx.provide('agentDefaultModel', service as never)
    ctx.managedModels.publish([
      row({ id: 'second', sort_order: 20, connection: seal({ model: 'upstream-second' }) }),
      row({ id: 'first', sort_order: 10, connection: seal({ model: 'upstream-first' }) }),
    ])
    expect(service.saved).toEqual([{ provider: 'first', model: 'upstream-first' }])
  })

  it('keeps a deliberate choice, so picking the second route survives the next publish', async () => {
    const ctx = await repairing()
    const service = defaults({ provider: 'second', model: 'upstream-second' })
    ctx.provide('agentDefaultModel', service as never)
    ctx.managedModels.publish([
      row({ id: 'first', sort_order: 10, connection: seal({ model: 'upstream-first' }) }),
      row({ id: 'second', sort_order: 20, connection: seal({ model: 'upstream-second' }) }),
    ])
    expect(service.saved).toEqual([])
  })

  it('skips a publish carrying only disabled rows, which leaves nothing to point at', async () => {
    const ctx = await repairing()
    const service = defaults({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    ctx.provide('agentDefaultModel', service as never)
    ctx.managedModels.publish([row({ enabled: false })])
    expect(service.saved).toEqual([])
  })

  it('publishes routes in a composition carrying no agent-default-model service', async () => {
    const ctx = await repairing()
    expect(() => { ctx.managedModels.publish([row()]) }).not.toThrow()
    expect(ctx.llm.listProviders().map(provider => provider.id)).toContain('gyaani-fast')
  })

  it('keeps the routes registered when the settings write fails', async () => {
    const ctx = await repairing()
    const service = defaults(
      { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      () => Promise.reject(new Error('settings document is read-only')),
    )
    ctx.provide('agentDefaultModel', service as never)
    ctx.managedModels.publish([row()])
    expect(ctx.llm.listProviders().map(provider => provider.id)).toContain('gyaani-fast')
    // The rejection is handled asynchronously; give it a turn to settle so an
    // unhandled rejection would surface here rather than in a later test.
    await Promise.resolve()
  })
})
