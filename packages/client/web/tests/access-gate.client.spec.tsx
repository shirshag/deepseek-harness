// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AccessGate } from '../src/AccessGate.tsx'
import { WORKBENCH_POLICIES, type WorkbenchAccessService, type WorkbenchAccessState } from '@gyaani/dsh-client-access/client'

afterEach(cleanup)

function access(initial: WorkbenchAccessState) {
  let state = initial
  const listeners = new Set<() => void>()
  const retryEffectiveAccess = vi.fn(async () => {})
  return {
    service: {
      getSnapshot: () => state,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      retryEffectiveAccess,
      policies: WORKBENCH_POLICIES,
      can: () => false,
      requestProtected: async () => new Response(),
      signOut: () => {},
      // The gate renders from the snapshot alone; the wire members are here
      // to satisfy the contract, and a stub that served a bearer would let a
      // gate regression reach the wire unnoticed.
      callerBearer: async () => undefined,
      activeOrgId: () => undefined,
      whenSettled: async () => {},
    } satisfies WorkbenchAccessService,
    set(next: WorkbenchAccessState) {
      state = next
      for (const listener of listeners) listener()
    },
    retryEffectiveAccess,
  }
}

describe('AccessGate', () => {
  it('withholds protected UI while loading or unauthorized', () => {
    const loading = access({ status: 'loading' })
    const view = render(<AccessGate access={loading.service}><div>protected</div></AccessGate>)
    expect(screen.queryByText('protected')).toBeNull()
    expect(screen.getByText('Verifying Workbench access…')).toBeTruthy()
    loading.set({ status: 'unauthorized' })
    expect(screen.queryByText('protected')).toBeNull()
    view.unmount()
  })

  it('renders the retry state and delegates retry', () => {
    const failed = access({ status: 'retryable-error', message: 'Service unavailable' })
    render(<AccessGate access={failed.service}><div>protected</div></AccessGate>)
    expect(screen.getByRole('alert').textContent).toContain('Service unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(failed.retryEffectiveAccess).toHaveBeenCalledOnce()
  })

  it('renders protected UI only for a ready snapshot', () => {
    const ready = access({ status: 'ready', access: {} as never })
    render(<AccessGate access={ready.service}><div>protected</div></AccessGate>)
    expect(screen.getByText('protected')).toBeTruthy()
  })
})
