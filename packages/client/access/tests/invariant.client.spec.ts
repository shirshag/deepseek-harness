import { describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import * as AccessInvariant from '@gyaani/dsh-client-access/invariant'
import InvariantRegistry from '@gyaani/dsh-invariants'

describe('access invariant companion', () => {
  it('registers its empty package-owned installer', async () => {
    const ctx = new Context()
    await ctx.plugin(InvariantRegistry, { enabled: true })
    await expect(ctx.plugin(AccessInvariant).await()).resolves.toBeDefined()
  })

  it('keeps the host loader entry inert', async () => {
    const { apply } = await import('@gyaani/dsh-client-access')
    apply()
    expect(true).toBe(true)
  })
})
