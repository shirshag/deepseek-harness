// Configuration a packaged build fixes into itself. The point of the module
// is that a recipient cannot undo the decision by editing a file, so most of
// this is about precedence and about refusing a payload that did not come
// from our own build.

import { describe, expect, it } from 'vitest'
import { applyBakedEnv, BAKEABLE_NAMES, readBakedEnv } from '../src/baked-env.ts'

describe('readBakedEnv', () => {
  it('reads nothing in a developer build, where nothing was baked', () => {
    expect(readBakedEnv(undefined)).toEqual({})
    expect(readBakedEnv('')).toEqual({})
  })

  it('decodes the names a build fixed', () => {
    expect(readBakedEnv('{"MANAGED_MODELS_ONLY":"1"}')).toEqual({ MANAGED_MODELS_ONLY: '1' })
  })

  // A malformed payload can only come from this repository's own build, so it
  // is a broken build. Skipping it would ship a tenant binary that quietly
  // lost its policy — the exact failure this module exists to prevent.
  it.each([
    ['not JSON at all', 'MANAGED_MODELS_ONLY=1', /not valid JSON/u],
    ['a JSON array', '["MANAGED_MODELS_ONLY"]', /not a JSON object/u],
    ['a JSON scalar', '"1"', /not a JSON object/u],
    ['a JSON null', 'null', /not a JSON object/u],
  ])('refuses %s rather than starting without its policy', (_label, payload, message) => {
    expect(() => readBakedEnv(payload)).toThrow(message)
  })

  // The allowlist is what keeps the set of things a binary may silently decide
  // about its own environment small and reviewable.
  it('refuses a name outside the allowlist, naming it', () => {
    expect(() => readBakedEnv('{"PATH":"/tmp"}'))
      .toThrow(/"PATH" is not a bakeable configuration name/u)
  })

  it('refuses a non-string value, which no environment variable can be', () => {
    expect(() => readBakedEnv('{"MANAGED_MODELS_ONLY":1}')).toThrow(/is not a string/u)
  })

  it('allows every name the build side is allowed to collect', () => {
    const payload = JSON.stringify(Object.fromEntries(BAKEABLE_NAMES.map(name => [name, 'x'])))
    expect(Object.keys(readBakedEnv(payload))).toEqual([...BAKEABLE_NAMES])
  })
})

describe('applyBakedEnv', () => {
  it('writes the fixed values and reports their names', () => {
    const env: Record<string, string | undefined> = {}
    expect(applyBakedEnv(env, '{"MANAGED_MODELS_ONLY":"1"}')).toEqual(['MANAGED_MODELS_ONLY'])
    expect(env['MANAGED_MODELS_ONLY']).toBe('1')
  })

  // The whole reason this runs before `loadLayeredEnv`: the inherited layer
  // outranks both `.env` files, so a recipient editing `$DSH_HOME/.env`
  // cannot remove what the build decided.
  it('overwrites an inherited value, so the build decision is not undoable', () => {
    const env: Record<string, string | undefined> = { MANAGED_MODELS_ONLY: '' }
    applyBakedEnv(env, '{"MANAGED_MODELS_ONLY":"1"}')
    expect(env['MANAGED_MODELS_ONLY']).toBe('1')
  })

  it('leaves the environment untouched in a developer build', () => {
    const env: Record<string, string | undefined> = { MANAGED_MODELS_ONLY: 'set-by-the-user' }
    expect(applyBakedEnv(env, undefined)).toEqual([])
    expect(env['MANAGED_MODELS_ONLY']).toBe('set-by-the-user')
  })

  // Names are logged by the caller; values never are. A secret that reaches a
  // log has escaped the binary it was supposed to stay inside.
  it('returns names only, never values', () => {
    const applied = applyBakedEnv({}, '{"MODEL_CONNECTION_SHARED_SECRET":"s3cret"}')
    expect(applied).toEqual(['MODEL_CONNECTION_SHARED_SECRET'])
    expect(JSON.stringify(applied)).not.toContain('s3cret')
  })
})
