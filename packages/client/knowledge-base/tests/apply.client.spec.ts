/**
 * Registration contract: the plugin provides `ctx.knowledgeBase` over the
 * Workbench access service and withdraws it when the registration collapses.
 */
import { describe, expect, it, vi } from 'vitest'
import { PAGE_SIZE, SIGNED_URL_SKEW_MS, apply, inject } from '../src/client/index.ts'
import { apply as hostApply } from '../src/index.ts'

/** A context double recording the one effect the plugin installs. */
function context() {
  const provided: Record<string, unknown> = {}
  const dispose = vi.fn()
  const ctx = {
    workbenchAccess: { getSnapshot: () => ({ status: 'loading' }), subscribe: () => () => {}, requestProtected: async () => new Response('{}') },
    reflect: {
      provide: vi.fn((name: string, value: unknown) => {
        provided[name] = value
        return dispose
      }),
    },
    effect: vi.fn((install: () => () => void) => { install() }),
  }
  return { ctx, provided, dispose }
}

describe('knowledge base plugin', () => {
  it('requires only the Workbench access service', () => {
    expect(inject).toEqual(['workbenchAccess'])
  })

  it('provides the Knowledge Base service', () => {
    const { ctx, provided } = context()
    apply(ctx as never)
    expect(ctx.effect).toHaveBeenCalledWith(expect.any(Function), 'knowledge-base: service registration')
    expect(provided.knowledgeBase).toBeDefined()
    expect((provided.knowledgeBase as { tenant: () => unknown }).tenant()).toBeUndefined()
  })

  it('keeps the page size and skew window fixed', () => {
    expect(PAGE_SIZE).toBe(50)
    expect(SIGNED_URL_SKEW_MS).toBe(60_000)
  })

  it('adds no host-side behavior', () => {
    expect(() => { hostApply() }).not.toThrow()
  })
})
