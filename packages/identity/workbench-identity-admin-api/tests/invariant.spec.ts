import { describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import InvariantRegistry from '@gyaani/dsh-invariants'
import * as Companion from '@gyaani/dsh-workbench-identity-admin-api/invariant'

describe('invariant companion', () => {
  it('registers the package ownership with an empty installer', async () => {
    const ctx = new Context()
    await ctx.plugin(InvariantRegistry, { enabled: true })
    await expect(ctx.plugin(Companion).await()).resolves.toBeDefined()
  })

  it('names the companion plugin', () => {
    expect(Companion.name).toBe('workbench-identity-admin-api-invariant')
  })
})
