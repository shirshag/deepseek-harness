/** Invariant companion contract: it reserves package ownership and installs nothing. */
import { describe, expect, it } from 'vitest'
import { Context } from '@gyaani/cordis'
import InvariantRegistry from '@gyaani/dsh-invariants'
import * as KnowledgeBaseInvariant from '../src/invariant.ts'

describe('invariant companion', () => {
  it('registers under the package name with an empty installer', async () => {
    const ctx = new Context()
    await ctx.plugin(InvariantRegistry, { enabled: true })
    await expect(ctx.plugin(KnowledgeBaseInvariant).await()).resolves.toBeDefined()
  })

  it('names the service it needs before it can reserve ownership', () => {
    expect(KnowledgeBaseInvariant.inject).toEqual(['invariants'])
    expect(KnowledgeBaseInvariant.name).toBe('client-knowledge-base-invariant')
  })
})
