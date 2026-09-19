/**
 * Exclusive mode over a real Loader tree: the guard expression the web-app
 * bundle puts on the other adapter rows, evaluated by the Loader rather than
 * asserted on the YAML text.
 *
 * This is the assertion the user-visible complaint maps to — "the picker shows
 * every other model too". A model is in the picker exactly when its route is
 * in `ctx.llm`'s adapter map, so `listProviders()` after boot is the same
 * question the rendered picker asks.
 *
 * Rows delegate to the source plugins through file-URL shims: the Loader
 * imports through Node's resolver, which would otherwise pull each workspace
 * package's built `lib/` and make this a gate over the artifact plane.
 */

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createCipheriv, randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import Loader from '@gyaani/cordis-plugin-loader'
import Include from '@gyaani/cordis-plugin-include'
import LlmRuntime from '@gyaani/dsh-llm'
import ManagedModelRegistry, { CONNECTION_VERSION } from '@gyaani/dsh-llm-managed'
import type { ManagedModelRow } from '@gyaani/dsh-llm-managed'

const KEY = randomBytes(32)
const SECRET = KEY.toString('base64')
/** The environment variable the web-app bundle's guard expression reads. */
const SWITCH = 'MANAGED_MODELS_ONLY'

const disposers: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose()
  delete process.env.MANAGED_MODELS_ONLY
})

/** Seal one connection with the test key, the same envelope the backend writes. */
function seal(model: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', KEY, iv)
  const payload = JSON.stringify({
    endpoint: 'https://gateway.example.test/v1',
    api: 'openai-completions',
    model,
    token: 'sealed-test-token',
  })
  const body = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()])
  return Buffer.concat([Buffer.from([CONNECTION_VERSION]), iv, body, cipher.getAuthTag()]).toString('base64')
}

/** One published route, the shape `/v1/model-list` returns. */
const PUBLISHED: ManagedModelRow = {
  id: 'gyaani-fast',
  display_name: 'Gyaani Fast',
  connection: seal('upstream-chat'),
  context_window: 1_000_000,
  max_output_tokens: 8192,
}

/**
 * Boot a composition carrying the managed registry plus one stand-in for the
 * adapters a plain build mounts, guarded exactly as the bundle guards them.
 * @param exclusive - whether the switch is set for this boot.
 * @returns the route ids `ctx.llm` serves, which is what the picker renders.
 */
async function bootRoutes(exclusive: boolean): Promise<string[]> {
  if (exclusive) process.env[SWITCH] = '1'
  const dir = mkdtempSync(join(tmpdir(), 'dsh-managed-exclusive-'))
  const globals = globalThis as unknown as { __managedExclusive: { llm: unknown; managed: unknown } }
  globals.__managedExclusive = { llm: LlmRuntime, managed: ManagedModelRegistry }

  writeFileSync(join(dir, 'llm.mjs'), 'export default globalThis.__managedExclusive.llm\n')
  writeFileSync(join(dir, 'managed.mjs'), 'export default globalThis.__managedExclusive.managed\n')
  // Stands in for llm-deepseek: an adapter that registers its route at load
  // whether or not a key is present, which is why its models reach the picker
  // in a plain build.
  writeFileSync(join(dir, 'other-adapter.mjs'), `
export const name = 'other-adapter'
export const inject = ['llm']
export function apply(ctx) {
  ctx.llm.registerAdapter(['deepseek-official'], {
    providerInfo: () => ({ id: 'deepseek-official', name: 'DeepSeek' }),
    providerRetryPolicy: () => undefined,
    listModels: () => [{ provider: 'deepseek-official', id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' }],
    resolveModel: (provider, model) => ({ provider, id: model, name: model }),
    stream: () => { throw new Error('not dialled in this test') },
  })
}
`)
  writeFileSync(join(dir, 'cordis.yml'), [
    '- id: llm',
    `  name: ${pathToFileURL(join(dir, 'llm.mjs')).href}`,
    '- id: llm-deepseek',
    `  name: ${pathToFileURL(join(dir, 'other-adapter.mjs')).href}`,
    `  disabled: !!js "!!process.env.${SWITCH}"`,
    '- id: llm-managed',
    `  name: ${pathToFileURL(join(dir, 'managed.mjs')).href}`,
    '  config:',
    `    secret: ${SECRET}`,
    '    keyDerivation: raw',
    `    repairDefaultModel: !!js "!!process.env.${SWITCH}"`,
    '',
  ].join('\n'))

  const ctx = new Context()
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(join(dir, 'cordis.yml')).href } })
  await ctx.loader.await()
  disposers.push(async () => { await ctx.fiber.dispose() })

  ctx.managedModels.publish([PUBLISHED])
  return ctx.llm.listProviders().map(provider => provider.id)
}

describe('managed-models exclusive mode over a real composition', () => {
  it('serves the admin route beside the built-in adapter when the switch is unset', async () => {
    expect(await bootRoutes(false)).toEqual(expect.arrayContaining(['deepseek-official', 'gyaani-fast']))
  })

  it('serves only the admin routes when the switch is set', async () => {
    expect(await bootRoutes(true)).toEqual(['gyaani-fast'])
  })
})
