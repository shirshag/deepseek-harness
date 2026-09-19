/**
 * The access-driven publish trigger: when a route set is published, when it is
 * revoked, and what a transient access state must not do to it.
 */

import { describe, expect, it, vi } from 'vitest'
import { startAutoRefresh } from '@gyaani/dsh-client-managed-models/client'
import type { AutoRefreshAccessSource } from '@gyaani/dsh-client-managed-models/client'
import type { ManagedModelEntry, ManagedModelsService } from '@gyaani/dsh-client-managed-models/client'

type State = { readonly status: string }

/** An access source whose state the test replaces by hand. */
function access(initial: State): AutoRefreshAccessSource & {
  set(next: State): void
  listeners: number
} {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    get listeners() {
      return listeners.size
    },
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next) {
      state = next
      for (const listener of [...listeners]) listener()
    },
  }
}

/** A provider recording the calls the trigger makes. */
function models(overrides: Partial<ManagedModelsService> = {}): ManagedModelsService & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    entries: (): readonly ManagedModelEntry[] => [],
    refresh: vi.fn(async () => {
      calls.push('refresh')
      return []
    }),
    signOut: vi.fn(async () => {
      calls.push('signOut')
    }),
    ...overrides,
  }
}

describe('startAutoRefresh', () => {
  it('publishes immediately when the session is already ready at mount', async () => {
    const service = models()
    const dispose = startAutoRefresh(access({ status: 'ready' }), service, () => {})
    await vi.waitFor(() => { expect(service.calls).toEqual(['refresh']) })
    dispose()
  })

  it('publishes when a loading session becomes ready', async () => {
    const source = access({ status: 'loading' })
    const service = models()
    const dispose = startAutoRefresh(source, service, () => {})
    expect(service.calls).toEqual([])
    source.set({ status: 'ready' })
    await vi.waitFor(() => { expect(service.calls).toEqual(['refresh']) })
    dispose()
  })

  it('republishes for a different ready session, so a user switch cannot inherit routes', async () => {
    const source = access({ status: 'ready' })
    const service = models()
    const dispose = startAutoRefresh(source, service, () => {})
    await vi.waitFor(() => { expect(service.calls).toEqual(['refresh']) })
    source.set({ status: 'ready' })
    await vi.waitFor(() => { expect(service.calls).toEqual(['refresh', 'refresh']) })
    dispose()
  })

  it('does not republish when the same ready state is re-announced', async () => {
    const source = access({ status: 'loading' })
    const service = models()
    const ready = { status: 'ready' }
    const dispose = startAutoRefresh(source, service, () => {})
    source.set(ready)
    source.set(ready)
    await vi.waitFor(() => { expect(service.calls).toEqual(['refresh']) })
    dispose()
  })

  it('revokes the route set when the session becomes unauthorized', async () => {
    const source = access({ status: 'ready' })
    const service = models()
    const dispose = startAutoRefresh(source, service, () => {})
    await vi.waitFor(() => { expect(service.calls).toEqual(['refresh']) })
    source.set({ status: 'unauthorized' })
    await vi.waitFor(() => { expect(service.calls).toEqual(['refresh', 'signOut']) })
    dispose()
  })

  it('does not revoke when nothing was ever published', async () => {
    const source = access({ status: 'loading' })
    const service = models()
    const dispose = startAutoRefresh(source, service, () => {})
    source.set({ status: 'unauthorized' })
    await Promise.resolve()
    expect(service.calls).toEqual([])
    dispose()
  })

  it('keeps the routes registered through a retryable error, which the access service resolves', async () => {
    const source = access({ status: 'ready' })
    const service = models()
    const dispose = startAutoRefresh(source, service, () => {})
    await vi.waitFor(() => { expect(service.calls).toEqual(['refresh']) })
    source.set({ status: 'retryable-error' })
    await Promise.resolve()
    expect(service.calls).toEqual(['refresh'])
    dispose()
  })

  it('reports a failed publish instead of throwing, and republishes on the next session', async () => {
    const source = access({ status: 'ready' })
    const failure = new Error('host refused')
    const service = models({ refresh: vi.fn(() => Promise.reject(failure)) })
    const errors: unknown[] = []
    const dispose = startAutoRefresh(source, service, error => errors.push(error))
    await vi.waitFor(() => { expect(errors).toEqual([failure]) })
    source.set({ status: 'ready' })
    await vi.waitFor(() => { expect(errors).toEqual([failure, failure]) })
    dispose()
  })

  it('revokes after an in-flight publish rather than racing it', async () => {
    const source = access({ status: 'loading' })
    const order: string[] = []
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const service = models({
      refresh: vi.fn(async () => {
        await gate
        order.push('refresh')
        return []
      }),
      signOut: vi.fn(async () => {
        order.push('signOut')
      }),
    })
    const dispose = startAutoRefresh(source, service, () => {})
    source.set({ status: 'ready' })
    source.set({ status: 'unauthorized' })
    release()
    await vi.waitFor(() => { expect(order).toEqual(['refresh', 'signOut']) })
    dispose()
  })

  it('unsubscribes on dispose and abandons work still queued', async () => {
    const source = access({ status: 'loading' })
    const service = models()
    const dispose = startAutoRefresh(source, service, () => {})
    expect(source.listeners).toBe(1)
    source.set({ status: 'ready' })
    dispose()
    await Promise.resolve()
    await Promise.resolve()
    expect(service.calls).toEqual([])
    expect(source.listeners).toBe(0)
    // A state change after dispose reaches nothing at all.
    source.set({ status: 'unauthorized' })
    expect(service.calls).toEqual([])
  })

  it('aborts the in-flight request on dispose', async () => {
    const signals: (AbortSignal | undefined)[] = []
    const service = models({
      refresh: vi.fn(async (signal?: AbortSignal) => {
        signals.push(signal)
        return []
      }),
    })
    const dispose = startAutoRefresh(access({ status: 'ready' }), service, () => {})
    await vi.waitFor(() => { expect(signals).toHaveLength(1) })
    expect(signals[0]?.aborted).toBe(false)
    dispose()
    expect(signals[0]?.aborted).toBe(true)
  })
})
